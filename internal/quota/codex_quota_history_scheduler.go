package quota

import (
	"context"
	"math"
	"slices"
	"sort"
	"strings"
	"time"

	"cpa-usage-keeper/internal/repository"
	repositorydto "cpa-usage-keeper/internal/repository/dto"

	"github.com/sirupsen/logrus"
)

const (
	// codexQuotaHistoryHeartbeatInterval 让稳定百分比的写入频率与 Header/request 数量脱钩。
	codexQuotaHistoryHeartbeatInterval = 5 * time.Minute
)

var (
	// codexQuotaHistoryStateIdleTTL 淘汰长期无新观测且无待写稳定尾段的内存缓存，下次命中自动从 DB 恢复。
	codexQuotaHistoryStateIdleTTL = 7 * 24 * time.Hour
	// codexQuotaHistoryStateMaxEntries 限制 runner 内存状态上限，避免账号长期更替导致无界增长。
	codexQuotaHistoryStateMaxEntries = 2048
)

// codexQuotaHistoryDeferredStable 只保存一个账号角色尚未物化的最新稳定尾段。
type codexQuotaHistoryDeferredStable struct {
	// Observation 合并相同整数百分比的首尾观察时间与次数。
	Observation repositorydto.CodexMainQuotaObservation
	// Immediate 表示可信校准或 reset 边界升级不能等待稳定心跳。
	Immediate bool
}

// codexQuotaHistoryRunnerState 由唯一 runner goroutine 串行持有，每批写入后清理闲置状态。
type codexQuotaHistoryRunnerState struct {
	// Current 保存每个账号角色最近接受的周期和百分比，用于减少重复数据库恢复。
	Current map[codexQuotaHistoryStateKey]codexQuotaHistoryCurrentState
	// Stable 每个账号角色最多一条，保存五分钟内尚未写入的相同百分比累计。
	Stable map[codexQuotaHistoryStateKey]codexQuotaHistoryDeferredStable
}

// codexQuotaHistoryCohortKey 标识同一账号在同一次 Header/额度响应中返回的主窗口集合。
type codexQuotaHistoryCohortKey struct {
	Provider       string
	AuthIndex      string
	LastObservedAt time.Time
}

func newCodexQuotaHistoryRunnerState() codexQuotaHistoryRunnerState {
	return codexQuotaHistoryRunnerState{
		Current: make(map[codexQuotaHistoryStateKey]codexQuotaHistoryCurrentState),
		Stable:  make(map[codexQuotaHistoryStateKey]codexQuotaHistoryDeferredStable),
	}
}

// runCodexQuotaHistoryRunner 串行处理一分钟 Header 窗口；可信主动查询仍立即触发同一条路径。
func (s *Service) runCodexQuotaHistoryRunner() {
	// done 只能由 runner 关闭，App 才能在数据库关闭前确认 history 已经停止。
	defer close(s.codexQuotaHistoryDoneCh)
	state := newCodexQuotaHistoryRunnerState()

	for {
		select {
		case request := <-s.codexQuotaHistoryDelete:
			s.deleteCodexQuotaHistoryCycle(&state, request)
		case <-s.codexQuotaHistoryHeaderWake:
			// 队列和 wake 必须在生产者同一把短锁下观察，避免把并发新数据误判为空通知。
			s.codexQuotaHistoryMu.Lock()
			headerQueued := len(s.codexQuotaHistoryHeaderQueue) > 0
			s.codexQuotaHistoryMu.Unlock()
			if !headerQueued {
				continue
			}
			// 第一条 Header 固定开启一分钟窗口，后续 Header 只进入同一个有界队列。
			timerC, stopTimer := s.codexQuotaHistoryNewTimer(s.codexQuotaHistoryFlushInterval)
		waitForHeader:
			for {
				select {
				case request := <-s.codexQuotaHistoryDelete:
					// 删除只清匹配数据，保留其他 Header 原有的一分钟等待窗口。
					s.deleteCodexQuotaHistoryCycle(&state, request)
				case <-timerC:
					stopTimer()
					// 一分钟到点后固定本批输入，后续 Header 自然进入下一批。
					s.processPreferredCodexQuotaHistoryInputs(&state, false)
					break waitForHeader
				case <-s.codexQuotaHistoryTrustedWake:
					stopTimer()
					// 可信查询跳过 Header 等待，并覆盖同账号角色的待处理 Header。
					s.processPreferredCodexQuotaHistoryInputs(&state, false)
					break waitForHeader
				case <-s.codexQuotaHistoryStopCh:
					stopTimer()
					// shutdown 只尽力处理已经接收的数据，不等待剩余的一分钟窗口。
					s.processPreferredCodexQuotaHistoryInputs(&state, true)
					return
				}
			}
		case <-s.codexQuotaHistoryTrustedWake:
			// 空闲 runner 收到可信事实时立即处理，不创建 Header timer。
			s.processPreferredCodexQuotaHistoryInputs(&state, false)
		case <-s.codexQuotaHistoryStopCh:
			// 即使队列为空，shutdown 也会尽力物化内存中的稳定尾段。
			s.processPreferredCodexQuotaHistoryInputs(&state, true)
			return
		}
	}
}

// processPreferredCodexQuotaHistoryInputs 固定当前队列，并用一次 writer 调用处理可信事实与未被覆盖的 Header。
func (s *Service) processPreferredCodexQuotaHistoryInputs(state *codexQuotaHistoryRunnerState, shutdown bool) {
	// 取得队列后所有状态只由当前 goroutine 持有，生产者可以立即继续投递下一分钟的数据。
	inputs := s.takeQueuedCodexQuotaHistoryInputs(true, true)
	// Redis inbox 与主动查询的完成顺序不等于观察时间。先按真实时间确认身份和套餐，再替代同周期的百分比。
	candidates := codexQuotaHistoryCandidates(inputs)
	sortCodexQuotaHistoryCandidates(candidates)
	now := time.Now()
	candidates = s.verifyCodexQuotaHistoryCandidates(state, candidates, now)
	trusted, headers := splitPreferredCodexQuotaHistoryCandidates(candidates)
	preferred := append(trusted, headers...)
	if len(trusted) > 0 && len(headers) > 0 {
		sortCodexQuotaHistoryCandidates(preferred)
	}
	s.processCodexQuotaHistoryCandidateBatch(state, preferred, now, shutdown)
}

// processCodexQuotaHistoryCandidateBatch 完成单调合并和一次低频物化。
func (s *Service) processCodexQuotaHistoryCandidateBatch(state *codexQuotaHistoryRunnerState, verified []codexQuotaHistoryCandidate, now time.Time, flushAllStable bool) {
	materializedCohorts := make(map[codexQuotaHistoryCohortKey]struct{})
	sourceCandidates := verified
	pending := make([]repositorydto.CodexMainQuotaObservation, 0, len(verified))
	for _, candidate := range verified {
		materialized, rejected := s.mergeCodexQuotaHistoryObservation(state, &pending, candidate)
		if materialized {
			materializedCohorts[codexQuotaHistoryCandidateCohortKey(candidate)] = struct{}{}
		}
		if rejected && len(candidate.SupersededHeaders) > 0 {
			// 可信替代项被未启动/跨周期门禁拒绝时回放其暂存的已验证 Header，防止真实下降样本随被拒替代项一并丢失。
			replayed := candidate.SupersededHeaders
			for _, fallback := range replayed {
				if fbMaterialized, _ := s.mergeCodexQuotaHistoryObservation(state, &pending, fallback); fbMaterialized {
					materializedCohorts[codexQuotaHistoryCandidateCohortKey(fallback)] = struct{}{}
				}
			}
			sourceCandidates = append(sourceCandidates, replayed...)
		}
	}

	// 任一窗口在本批发生变化时，同一 Header 中仍处于稳定降频的另一窗口也必须一起物化。
	for key, deferred := range state.Stable {
		cohort := codexQuotaHistoryCohortKey{Provider: key.Provider, AuthIndex: key.AuthIndex, LastObservedAt: deferred.Observation.LastObservedAt}
		if _, materialized := materializedCohorts[cohort]; materialized {
			deferred.Immediate = true
			state.Stable[key] = deferred
		}
	}

	// 每次 runner 被唤醒都顺带收集已经到五分钟的稳定尾段；shutdown 则收集全部尾段。
	stableKeys := s.appendDueCodexQuotaHistoryStable(state, &pending, now, flushAllStable)
	s.flushCodexQuotaHistory(state, pending, stableKeys, codexQuotaHistoryCandidateSourceSummary(sourceCandidates), now)
	// 物化后按墙钟活跃时间清理过期或超限的非稳定缓存条目，不影响历史时间戳语义。
	pruneCodexQuotaHistoryCurrentState(state, now, codexQuotaHistoryStateIdleTTL, codexQuotaHistoryStateMaxEntries)
}

// pruneCodexQuotaHistoryCurrentState 只基于墙钟活跃时间淘汰不在 Stable 队列中的闲置条目。
func pruneCodexQuotaHistoryCurrentState(state *codexQuotaHistoryRunnerState, now time.Time, idleTTL time.Duration, maxEntries int) {
	if state == nil || len(state.Current) == 0 {
		return
	}
	if idleTTL > 0 {
		for key, current := range state.Current {
			if _, hasStable := state.Stable[key]; hasStable {
				continue
			}
			if !current.LastTouchedAt.IsZero() && now.Sub(current.LastTouchedAt) > idleTTL {
				delete(state.Current, key)
			}
		}
	}
	if maxEntries <= 0 || len(state.Current) <= maxEntries {
		return
	}
	type evictCandidate struct {
		key       codexQuotaHistoryStateKey
		touchedAt time.Time
	}
	candidates := make([]evictCandidate, 0, len(state.Current))
	for key, current := range state.Current {
		if _, hasStable := state.Stable[key]; hasStable {
			continue
		}
		candidates = append(candidates, evictCandidate{key: key, touchedAt: current.LastTouchedAt})
	}
	sort.Slice(candidates, func(left, right int) bool {
		if !candidates[left].touchedAt.Equal(candidates[right].touchedAt) {
			return candidates[left].touchedAt.Before(candidates[right].touchedAt)
		}
		if candidates[left].key.Provider != candidates[right].key.Provider {
			return candidates[left].key.Provider < candidates[right].key.Provider
		}
		if candidates[left].key.AuthIndex != candidates[right].key.AuthIndex {
			return candidates[left].key.AuthIndex < candidates[right].key.AuthIndex
		}
		return candidates[left].key.WindowRole < candidates[right].key.WindowRole
	})
	excess := len(state.Current) - maxEntries
	for index := 0; index < len(candidates) && excess > 0; index++ {
		delete(state.Current, candidates[index].key)
		excess--
	}
}

// codexQuotaHistoryCandidateCohortKey 用账号和观察时刻关联同一次响应里的 Primary/Secondary。
func codexQuotaHistoryCandidateCohortKey(candidate codexQuotaHistoryCandidate) codexQuotaHistoryCohortKey {
	key := codexQuotaHistoryCandidateStateKey(candidate)
	return codexQuotaHistoryCohortKey{
		Provider:       key.Provider,
		AuthIndex:      key.AuthIndex,
		LastObservedAt: candidate.Observation.LastObservedAt,
	}
}

// sortCodexQuotaHistoryCandidates 保证同账号角色严格按真实观察时间进入单调状态机。
func sortCodexQuotaHistoryCandidates(candidates []codexQuotaHistoryCandidate) {
	sort.SliceStable(candidates, func(left int, right int) bool {
		return candidates[left].Observation.LastObservedAt.Before(candidates[right].Observation.LastObservedAt)
	})
}

// quotaHeaderAccount 的状态只在本批有效。两个 Header 渠道都只采集账号的主、次窗口。
type quotaHeaderAccount struct {
	provider           string
	plan               string
	primary, secondary *repositorydto.CodexMainQuotaObservation
}

func (a *quotaHeaderAccount) observe(candidate *codexQuotaHistoryCandidate) {
	observation := &candidate.Observation
	// 单窗口响应也能证明同一账号另一个尚未落库的窗口发生了换档。
	// 两个窗口都返回时，由各自的周期边界判断，避免误标提前重置的旧周期。
	other := a.primary
	if observation.WindowRole == "primary" {
		other, a.primary = a.secondary, observation
	} else {
		a.secondary = observation
	}
	if !candidate.IdentityVerified {
		observation.SubscriptionPlan = a.plan
		return
	}
	if observation.SubscriptionPlan == "" || !codexQuotaHistorySourceIsAuthoritative(candidate.Source) {
		return
	}
	if candidate.SingleWindow && other != nil && other.ResetAt.After(observation.LastObservedAt) &&
		other.SubscriptionPlan != "" && other.SubscriptionPlan != observation.SubscriptionPlan {
		other.SubscriptionPlanMixed = true
	}
	// 主动查询已保存新套餐，同批后续 Header 从此时起用新值。
	a.plan = observation.SubscriptionPlan
}

// loadQuotaHeaderAccounts 批量确认 Header 的凭证类型，主动查询已经在 Check 中确认身份。
func (s *Service) loadQuotaHeaderAccounts(candidates []codexQuotaHistoryCandidate) map[string]*quotaHeaderAccount {
	authIndexes := make([]string, 0)
	seen := make(map[string]bool)
	for _, candidate := range candidates {
		auth := strings.TrimSpace(candidate.Observation.AuthIndex)
		if !candidate.IdentityVerified && auth != "" && !seen[auth] {
			seen[auth] = true
			authIndexes = append(authIndexes, auth)
		}
	}
	if len(authIndexes) == 0 {
		return nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), codexQuotaHistoryDatabaseTimeout)
	defer cancel()
	identities, err := s.codexQuotaHistoryListIdentities(ctx, s.db, authIndexes)
	if err != nil {
		logrus.WithError(err).Warn("codex quota history identity verification failed")
		identities = nil
	}
	// 复用批量查询得到的身份，避免每个新周期再发一次本地查询。
	accounts := make(map[string]*quotaHeaderAccount, len(identities))
	for _, identity := range identities {
		provider := normalizeIdentityType(identity.Type)
		accounts[strings.TrimSpace(identity.Identity)] = &quotaHeaderAccount{
			provider: provider, plan: repository.UsageIdentitySubscriptionPlan(identity, provider),
		}
	}
	// 批量确认身份时，主动查询已写入新套餐。先还原本批最早一次主动查询前的本地值，
	// 再正序应用各次响应，避免把尚在排队的旧 Header 标成新套餐。
	for _, candidate := range slices.Backward(candidates) {
		if candidate.IdentityVerified && codexQuotaHistorySourceIsAuthoritative(candidate.Source) && candidate.Observation.SubscriptionPlan != "" {
			if account := accounts[candidate.Observation.AuthIndex]; account != nil && account.provider == candidate.Observation.Provider {
				account.plan = candidate.PreviousPlan
			}
		}
	}

	return accounts
}

// 先恢复各窗口的最近观察时间，防止重启后重放的旧 Header 参与本批套餐合并。
// 与百分比合并共用同一份状态，恢复失败的窗口只在下一批重试。
func (s *Service) verifyCodexQuotaHistoryCandidates(state *codexQuotaHistoryRunnerState, candidates []codexQuotaHistoryCandidate, now time.Time) []codexQuotaHistoryCandidate {
	accounts := s.loadQuotaHeaderAccounts(candidates)
	failed := make(map[codexQuotaHistoryStateKey]bool)
	verified := candidates[:0]
	for _, candidate := range candidates {
		key := codexQuotaHistoryCandidateStateKey(candidate)
		account := accounts[key.AuthIndex]
		if key.AuthIndex == "" || key.QuotaKey == "" || failed[key] {
			continue
		}
		if !candidate.IdentityVerified && (account == nil || account.provider != key.Provider) {
			continue
		}
		current, loaded := state.Current[key]
		if !loaded {
			recovered, err := s.loadCodexQuotaHistoryCurrentState(key)
			if err != nil {
				failed[key] = true
				logrus.WithError(err).WithFields(logrus.Fields{
					"auth_index": key.AuthIndex, "window_role": key.WindowRole,
				}).Warn("codex quota history state recovery failed")
				continue
			}
			current = recovered
			// 已有尾段视为刚确认，避免重启后立刻产生无意义的稳定写入。
			if current.Found && current.HasTail {
				current.LastMaterializedAt = now
			}
		}
		current.LastTouchedAt = now
		state.Current[key] = current
		if !candidate.IdentityVerified && current.HasTail && candidate.Observation.LastObservedAt.Before(current.LastObservedAt) {
			continue
		}
		verified = append(verified, candidate)
		if account != nil && account.provider == key.Provider {
			account.observe(&verified[len(verified)-1])
		}
	}
	return verified
}

// mergeCodexQuotaHistoryObservation 把一条 observation 合并为语义变化或单个稳定尾段。
// rejectedReplacement 标识该观测因未满足新周期或切窗门禁而未被当前周期接受。
func (s *Service) mergeCodexQuotaHistoryObservation(state *codexQuotaHistoryRunnerState, pending *[]repositorydto.CodexMainQuotaObservation, candidate codexQuotaHistoryCandidate) (bool, bool) {
	observation := candidate.Observation
	key := codexQuotaHistoryCandidateStateKey(candidate)
	observation.AuthIndex = key.AuthIndex
	observation.WindowRole = key.WindowRole
	observation.Provider = key.Provider
	observation.QuotaKey = key.QuotaKey
	observation.Authoritative = codexQuotaHistorySourceIsAuthoritative(candidate.Source)
	isNonHeaderZero := candidate.Source != RefreshSourceUsageHeader && observation.ZeroUsage
	observation.NonHeaderZeroUsage = isNonHeaderZero
	// 内部 DTO 必须满足基本范围与时间顺序，异常值不能推进内存状态。
	if observation.WindowSeconds <= 0 || observation.WindowSeconds > math.MaxInt64/int64(time.Second) ||
		observation.ResetAt.IsZero() || observation.RemainingPercent < 0 || observation.RemainingPercent > 100 ||
		observation.ObservationCount < 1 || observation.FirstObservedAt.IsZero() || observation.LastObservedAt.IsZero() ||
		observation.FirstObservedAt.After(observation.LastObservedAt) {
		return false, true
	}

	current := state.Current[key]

	if !current.Found {
		// 主动查询返回 0% 已用且尚无已有周期时，仅当同批真实 Header 已证明窗口启动才允许建首个周期。
		if isNonHeaderZero && !observation.HeaderStarted {
			return false, true
		}
	}

	if current.Found {
		// 窗口变化代表角色切换；同批存在真实 Header 证明新窗口已启动时允许提前切窗（如未到期的 Weekly 切到 5h）。
		if current.WindowSeconds != observation.WindowSeconds {
			if isNonHeaderZero && !observation.HeaderStarted {
				return false, true
			}
			if current.HasTail && observation.LastObservedAt.Before(current.LastObservedAt) {
				return false, true
			}
			s.appendDeferredCodexQuotaHistoryStable(state, key, pending)
			s.appendCodexQuotaHistoryChange(state, key, &current, pending, observation)
			return true, false
		}

		sameCycle := codexQuotaHistorySameCycle(current, observation)
		if !sameCycle {
			// 已有未到期周期存在时，即使同批有轻微抖动的 Header，0% 主动刷新也不得越过两分钟锚点拆出新空周期并截短原周期。
			if isNonHeaderZero && (!observation.HeaderStarted || current.ResetAt.After(observation.FirstObservedAt)) {
				return false, true
			}
			// 同窗口只有时间向前且 reset 不倒退时才能建立下一周期。
			if (current.HasTail && observation.LastObservedAt.Before(current.LastObservedAt)) || observation.ResetAt.Before(current.ResetAt) {
				return false, true
			}
			s.appendDeferredCodexQuotaHistoryStable(state, key, pending)
			s.appendCodexQuotaHistoryChange(state, key, &current, pending, observation)
			return true, false
		}

		// 同周期乱序事实不能反向推进百分比或 reset 边界。
		if current.HasTail && observation.LastObservedAt.Before(current.LastObservedAt) {
			return false, false
		}
		// 已确认属于同一周期。即便普通 Header 的剩余百分比回升被丢弃，换档证据仍然有效。
		if current.PendingIndex >= 0 && current.PendingIndex < len(*pending) {
			mergeQuotaObservationPlan(&(*pending)[current.PendingIndex], observation)
		}
		boundaryUpgraded := current.ResetAtSource == "relative" && observation.ResetAtSource == "absolute"
		trustedCalibration := observation.Authoritative && !isNonHeaderZero &&
			(current.ResetAtSource != observation.ResetAtSource || !current.ResetAt.Equal(observation.ResetAt))
		boundaryUpdated := boundaryUpgraded || trustedCalibration
		if boundaryUpdated {
			current.ResetAtSource = observation.ResetAtSource
			current.ResetAt = observation.ResetAt
		} else {
			// 未触发边界升级或校准的同周期观测统一沿用当前锁定边界，防止未采纳的 Header 抖动时间在跨批合并时借主动刷新标记落库。
			observation.ResetAtSource = current.ResetAtSource
			observation.ResetAt = current.ResetAt
		}

		// 可信专门额度查询允许纠正错误低尾段；普通 Header 回升仍直接忽略。
		if current.HasTail && observation.RemainingPercent > current.RemainingPercent && observation.Authoritative {
			s.appendDeferredCodexQuotaHistoryStable(state, key, pending)
			s.appendCodexQuotaHistoryChange(state, key, &current, pending, observation)
			return true, false
		}
		if current.HasTail && observation.LastObservedAt.Equal(current.LastObservedAt) {
			if observation.RemainingPercent != current.RemainingPercent {
				logrus.WithFields(logrus.Fields{
					"auth_index":       key.AuthIndex,
					"window_role":      key.WindowRole,
					"last_observed_at": observation.LastObservedAt,
				}).Warn("codex quota history observation conflicts at the same timestamp")
			}
			// reset 校准仍需立即交给 repository；相同时间的百分比冲突不会改变当前尾段。
			if boundaryUpdated {
				// 先物化此前累计的稳定尾段，再应用同一时刻的边界校准，避免后续被 repository 视为重叠旧数据。
				s.appendDeferredCodexQuotaHistoryStable(state, key, pending)
				if current.PendingIndex >= 0 && current.PendingIndex < len(*pending) {
					// 尚未落库的同一尾段直接原地升级；后续同值观察会继续合并到这条 absolute 事实。
					calibrated := &(*pending)[current.PendingIndex]
					calibrated.ResetAtSource = observation.ResetAtSource
					calibrated.ResetAt = observation.ResetAt
					calibrated.ObservationCount += observation.ObservationCount
					calibrated.Authoritative = calibrated.Authoritative || observation.Authoritative
					calibrated.NonHeaderZeroUsage = calibrated.NonHeaderZeroUsage && observation.NonHeaderZeroUsage
				} else {
					// 已落库尾段无法原地修改；追加校准后必须让 PendingIndex 指向它，不能再引用旧 relative 条目。
					observation.RemainingPercent = current.RemainingPercent
					*pending = append(*pending, observation)
					current.PendingIndex = len(*pending) - 1
				}
				state.Current[key] = current
				return true, false
			}
			return false, false
		}
		if current.HasTail && observation.RemainingPercent > current.RemainingPercent {
			return false, false
		}
		if current.HasTail && observation.RemainingPercent == current.RemainingPercent {
			// 新状态已在本批 pending 时直接合并；否则只保留一个五分钟稳定尾段。
			materialized := false
			if current.PendingIndex >= 0 && current.PendingIndex < len(*pending) {
				merged := &(*pending)[current.PendingIndex]
				if boundaryUpdated {
					merged.ResetAtSource = observation.ResetAtSource
					merged.ResetAt = observation.ResetAt
				}
				merged.LastObservedAt = observation.LastObservedAt
				merged.ObservationCount += observation.ObservationCount
				merged.Authoritative = merged.Authoritative || observation.Authoritative
				merged.NonHeaderZeroUsage = merged.NonHeaderZeroUsage && observation.NonHeaderZeroUsage
				materialized = true
			} else {
				s.mergeDeferredCodexQuotaHistoryStable(state, key, observation, boundaryUpdated || (observation.Authoritative && !observation.NonHeaderZeroUsage))
			}
			current.LastObservedAt = observation.LastObservedAt
			state.Current[key] = current
			return materialized, false
		}
	}

	// 空状态、空尾段或同周期真实下降都是语义变化，必须在本批立即写入。
	s.appendDeferredCodexQuotaHistoryStable(state, key, pending)
	s.appendCodexQuotaHistoryChange(state, key, &current, pending, observation)
	return true, false
}

// appendCodexQuotaHistoryChange 把新周期、真实下降或可信纠错追加到本批，并推进当前比较状态。
func (s *Service) appendCodexQuotaHistoryChange(state *codexQuotaHistoryRunnerState, key codexQuotaHistoryStateKey, current *codexQuotaHistoryCurrentState, pending *[]repositorydto.CodexMainQuotaObservation, observation repositorydto.CodexMainQuotaObservation) {
	touchedAt := current.LastTouchedAt
	*pending = append(*pending, observation)
	if !current.Found || current.WindowSeconds != observation.WindowSeconds || !codexQuotaHistorySameCycle(*current, observation) {
		*current = codexQuotaHistoryStateFromObservation(observation)
		current.LastTouchedAt = touchedAt
	} else {
		current.HasTail = true
		current.RemainingPercent = observation.RemainingPercent
		current.LastObservedAt = observation.LastObservedAt
		current.ResetAtSource = observation.ResetAtSource
		current.ResetAt = observation.ResetAt
	}
	current.PendingIndex = len(*pending) - 1
	state.Current[key] = *current
}

// mergeDeferredCodexQuotaHistoryStable 合并同一整数百分比，不创建额外 timer 或每账号缓存队列。
func (s *Service) mergeDeferredCodexQuotaHistoryStable(state *codexQuotaHistoryRunnerState, key codexQuotaHistoryStateKey, observation repositorydto.CodexMainQuotaObservation, immediate bool) {
	deferred, exists := state.Stable[key]
	if !exists {
		state.Stable[key] = codexQuotaHistoryDeferredStable{Observation: observation, Immediate: immediate}
		return
	}
	// 第一观察时间保持不变；最后时间、累计次数和最终 reset 校准向前推进。
	mergeQuotaObservationPlan(&deferred.Observation, observation)
	deferred.Observation.LastObservedAt = observation.LastObservedAt
	deferred.Observation.ObservationCount += observation.ObservationCount
	deferred.Observation.Authoritative = deferred.Observation.Authoritative || observation.Authoritative
	deferred.Observation.NonHeaderZeroUsage = deferred.Observation.NonHeaderZeroUsage && observation.NonHeaderZeroUsage
	if (observation.Authoritative && !observation.NonHeaderZeroUsage) || (deferred.Observation.ResetAtSource == "relative" && observation.ResetAtSource == "absolute") {
		deferred.Observation.ResetAtSource = observation.ResetAtSource
		deferred.Observation.ResetAt = observation.ResetAt
	}
	deferred.Immediate = deferred.Immediate || immediate
	state.Stable[key] = deferred
}

// appendDeferredCodexQuotaHistoryStable 在后续语义变化前先写旧稳定尾段，保持真实观察顺序。
func (s *Service) appendDeferredCodexQuotaHistoryStable(state *codexQuotaHistoryRunnerState, key codexQuotaHistoryStateKey, pending *[]repositorydto.CodexMainQuotaObservation) {
	deferred, exists := state.Stable[key]
	if !exists {
		return
	}
	*pending = append(*pending, deferred.Observation)
	delete(state.Stable, key)
}

// appendDueCodexQuotaHistoryStable 收集到期尾段；没有新 Header 时无需为了心跳单独唤醒数据库。
func (s *Service) appendDueCodexQuotaHistoryStable(state *codexQuotaHistoryRunnerState, pending *[]repositorydto.CodexMainQuotaObservation, now time.Time, all bool) []codexQuotaHistoryStateKey {
	dueCohorts := make(map[codexQuotaHistoryCohortKey]struct{})
	for key, deferred := range state.Stable {
		current := state.Current[key]
		due := deferred.Immediate || current.LastMaterializedAt.IsZero() || !now.Before(current.LastMaterializedAt.Add(s.codexQuotaHistoryHeartbeatInterval))
		if all || due {
			dueCohorts[codexQuotaHistoryCohortKey{Provider: key.Provider, AuthIndex: key.AuthIndex, LastObservedAt: deferred.Observation.LastObservedAt}] = struct{}{}
		}
	}
	// 一个窗口到期或被标记立即写入时，把同一响应中存在的另一个主窗口一起收集。
	keys := make([]codexQuotaHistoryStateKey, 0)
	for key, deferred := range state.Stable {
		cohort := codexQuotaHistoryCohortKey{Provider: key.Provider, AuthIndex: key.AuthIndex, LastObservedAt: deferred.Observation.LastObservedAt}
		if _, due := dueCohorts[cohort]; due {
			keys = append(keys, key)
		}
	}
	// map 遍历无序；渠道、账号和角色排序让测试、日志与 repository 输入保持稳定。
	sort.Slice(keys, func(left int, right int) bool {
		if keys[left].Provider != keys[right].Provider {
			return keys[left].Provider < keys[right].Provider
		}
		if keys[left].AuthIndex != keys[right].AuthIndex {
			return keys[left].AuthIndex < keys[right].AuthIndex
		}
		return keys[left].WindowRole < keys[right].WindowRole
	})
	for _, key := range keys {
		*pending = append(*pending, state.Stable[key].Observation)
	}
	return keys
}

// codexQuotaHistoryCandidateSourceSummary 为失败日志生成稳定、去重的来源列表。
func codexQuotaHistoryCandidateSourceSummary(candidates []codexQuotaHistoryCandidate) string {
	sourceSet := make(map[string]struct{}, len(candidates))
	for _, candidate := range candidates {
		sourceSet[refreshSourceLogValue(candidate.Source)] = struct{}{}
	}
	sources := make([]string, 0, len(sourceSet))
	for source := range sourceSet {
		sources = append(sources, source)
	}
	sort.Strings(sources)
	return strings.Join(sources, ",")
}

// flushCodexQuotaHistory 用一次两秒 writer 调用物化本批；失败时丢弃本批并让下一份输入重新恢复数据库事实。
func (s *Service) flushCodexQuotaHistory(state *codexQuotaHistoryRunnerState, pending []repositorydto.CodexMainQuotaObservation, stableKeys []codexQuotaHistoryStateKey, sources string, now time.Time) {
	if len(pending) == 0 {
		return
	}
	// 同账号角色必须按观察时间进入 repository；不同账号仅使用稳定排序便于诊断。
	sort.SliceStable(pending, func(left int, right int) bool {
		if pending[left].Provider != pending[right].Provider {
			return pending[left].Provider < pending[right].Provider
		}
		if pending[left].AuthIndex != pending[right].AuthIndex {
			return pending[left].AuthIndex < pending[right].AuthIndex
		}
		if pending[left].WindowRole != pending[right].WindowRole {
			return pending[left].WindowRole < pending[right].WindowRole
		}
		return pending[left].FirstObservedAt.Before(pending[right].FirstObservedAt)
	})

	ctx, cancel := context.WithTimeout(context.Background(), codexQuotaHistoryDatabaseTimeout)
	err := s.codexQuotaHistoryWrite(ctx, s.db, pending)
	cancel()
	if err != nil {
		logrus.WithError(err).WithFields(logrus.Fields{
			"observation_count": len(pending),
			"sources":           sources,
		}).Warn("codex quota history flush failed")
		// history 是低优先级采样：失败允许形成缺口，但不能用未提交内存状态继续推断。
		for _, observation := range pending {
			key := codexQuotaHistoryCandidateStateKey(codexQuotaHistoryCandidate{Observation: observation})
			delete(state.Current, key)
			delete(state.Stable, key)
		}
		// WriteCodexMainQuotaObservations 按 32 条子批提交；若后续子批失败，已提交的前序子批仍需唤醒汇总。
		if len(pending) > 32 && s.quotaHistoryChangeNotifier != nil {
			s.quotaHistoryChangeNotifier.NotifyQuotaHistoryChanged()
		}
		return
	}

	// 成功后稳定尾段才可从内存删除；语义变化也同步刷新五分钟物化时钟。
	for _, key := range stableKeys {
		delete(state.Stable, key)
	}
	for _, observation := range pending {
		key := codexQuotaHistoryCandidateStateKey(codexQuotaHistoryCandidate{Observation: observation})
		current, exists := state.Current[key]
		if !exists {
			continue
		}
		current.LastMaterializedAt = now
		current.LastTouchedAt = now
		current.PendingIndex = -1
		state.Current[key] = current
	}
	// 本批其它状态也不能继续引用已经释放的 pending 切片。
	for key, current := range state.Current {
		current.PendingIndex = -1
		state.Current[key] = current
	}
	if s.quotaHistoryChangeNotifier != nil {
		s.quotaHistoryChangeNotifier.NotifyQuotaHistoryChanged()
	}
}
