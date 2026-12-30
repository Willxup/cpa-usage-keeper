package quota

import (
	"context"
	"slices"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	repositorydto "cpa-usage-keeper/internal/repository/dto"

	"gorm.io/gorm"
)

const (
	// codexQuotaHistoryFlushInterval 是首条数据入队后、固定本批队列边界前的一分钟默认等待时长。
	codexQuotaHistoryFlushInterval = time.Minute
	// codexQuotaHistoryQueueSize 限制 usage 热路径最多持有的不可变快照指针数量。
	codexQuotaHistoryQueueSize = 1024
	// codexQuotaHistoryDatabaseTimeout 同时限制身份确认、状态恢复、正常 flush 与 shutdown flush。
	codexQuotaHistoryDatabaseTimeout = 2 * time.Second
	// codexQuotaHistoryResetTolerance 统一容忍上游直接时刻和倒计时推算时刻的两分钟漂移。
	codexQuotaHistoryResetTolerance = 120 * time.Second
)

// codexQuotaHistoryInput 是独立 runner 的有界队列元素；Header 与可信主动查询分别进入自己的 channel。
type codexQuotaHistoryInput struct {
	// Snapshot 是 usage Header 构造阶段唯一分配的只读快照指针；runner 取出 observation 后立即释放。
	Snapshot *UsageHeaderSnapshot
	// Observations 是主动查询成功后构造的最多两条主额度事实；该切片所有权随入队转交 runner。
	Observations []repositorydto.CodexMainQuotaObservation
	// PreviousPlan 是主动查询开始时本地已知的套餐，供本批更早到达的 Header 使用。
	PreviousPlan string
	// IdentityVerified 表示主动查询入口已确认对应 provider 的活跃 Credential；Header 来源固定为 false 并批量回查。
	IdentityVerified bool
	// Source 决定 Header/可信队列分流、同账号角色 Header 替代、校准权限与失败日志，不写入数据库。
	Source RefreshSource
}

// codexQuotaHistoryCandidate 是 runner 从完整快照提取后的最小处理单元，不再持有 Header/cache 投影。
type codexQuotaHistoryCandidate struct {
	// Observation 保存单个 Primary/Secondary 状态，不包含 token、cost 或 Header。
	Observation repositorydto.CodexMainQuotaObservation
	// 单窗口主动刷新换档时，另一个排队中的窗口也可能受影响。
	SingleWindow bool
	PreviousPlan string
	// IdentityVerified 区分主动查询已验证来源和仍需批量验证的 Header 来源。
	IdentityVerified bool
	// Source 只参与运行期队列分流、百分比纠错与重置时刻可信度判断，不写入通用历史表。
	Source RefreshSource
	// SupersededHeaders 暂存本批被该可信候选覆盖的待处理 Header；若可信候选被未启动周期门禁拒绝则回放，避免丢失真实下降。
	SupersededHeaders []codexQuotaHistoryCandidate
}

// codexQuotaHistoryStateKey 以 provider、账号和额度键隔离当前周期比较缓存。
type codexQuotaHistoryStateKey struct {
	Provider string
	QuotaKey string
	// AuthIndex 是 CPA OAuth Credential 稳定账号键。
	AuthIndex string
	// WindowRole 只允许 primary/secondary；额度键由 provider 与角色映射得出。
	WindowRole string
}

// codexQuotaHistoryCurrentState 是数据库恢复或 runner 接受后的当前周期单调比较状态。
type codexQuotaHistoryCurrentState struct {
	// Found 表示已经存在可比较的当前周期；false 允许下一份 observation 建立基线。
	Found bool
	// WindowSeconds 是当前周期的上游原始秒数，参与周期身份比较。
	WindowSeconds int64
	// ResetAtSource 标识周期结束时刻来自上游直接返回，还是根据倒计时推算。
	ResetAtSource string
	// ResetAt 是当前周期结束时刻；倒计时推算值只允许在有界容差内合并。
	ResetAt time.Time
	// HasTail 表示当前周期已经接受至少一个整数百分比状态。
	HasTail bool
	// RemainingPercent 是当前周期已接受的最低整数剩余百分比，范围 0–100。
	RemainingPercent int
	// LastObservedAt 是最近一份被接受 observation 的真实观察 instant。
	LastObservedAt time.Time
	// LastMaterializedAt 是本进程最近成功写入该账号角色的墙钟时间，只用于五分钟稳定采样。
	LastMaterializedAt time.Time
	// LastTouchedAt 记录最近一次访问该账号缓存的墙钟时间，仅用于长期闲置条目淘汰。
	LastTouchedAt time.Time
	// PendingIndex 指向 pending 切片中可继续合并的当前尾段；-1 表示尾段已落库或尚不存在。
	PendingIndex int
}

// codexQuotaHistoryWriter 抽象 repository 写入，字段注入仅供定向失败测试使用。
type codexQuotaHistoryWriter func(context.Context, *gorm.DB, []repositorydto.CodexMainQuotaObservation) error

// codexQuotaHistoryLoader 抽象 writer 状态恢复，保证缓存失效后数据库仍是最终事实。
type codexQuotaHistoryLoader func(context.Context, *gorm.DB, string, string, string) (repositorydto.CodexQuotaHistoryState, error)

// codexQuotaHistoryIdentityLister 批量读取活跃 Credential，Header observation 只有通过后才能进入状态机。
type codexQuotaHistoryIdentityLister func(context.Context, *gorm.DB, []string) ([]entities.UsageIdentity, error)

// newCodexQuotaHistoryTimer 创建一次性 flush timer；返回 stop 函数便于 shutdown 释放资源。
func newCodexQuotaHistoryTimer(delay time.Duration) (<-chan time.Time, func()) {
	timer := time.NewTimer(delay)
	return timer.C, func() { timer.Stop() }
}

// takeQueuedCodexQuotaHistoryInputs 在生产者短锁下固定两条来源队列的本批数量，并清除对应通知。
func (s *Service) takeQueuedCodexQuotaHistoryInputs(includeHeader bool, includeTrusted bool) []codexQuotaHistoryInput {
	s.codexQuotaHistoryMu.Lock()
	headerCount := 0
	trustedCount := 0
	if includeHeader {
		headerCount = len(s.codexQuotaHistoryHeaderQueue)
		select {
		case <-s.codexQuotaHistoryHeaderWake:
		default:
		}
	}
	if includeTrusted {
		trustedCount = len(s.codexQuotaHistoryTrustedQueue)
		select {
		case <-s.codexQuotaHistoryTrustedWake:
		default:
		}
	}
	s.codexQuotaHistoryMu.Unlock()

	// 锁外只读取已经固定的数量，避免 usage 生产者等待 runner 搬运最多 1024 条 Header。
	inputs := make([]codexQuotaHistoryInput, 0, headerCount+trustedCount)
	for range headerCount {
		inputs = append(inputs, <-s.codexQuotaHistoryHeaderQueue)
	}
	for range trustedCount {
		inputs = append(inputs, <-s.codexQuotaHistoryTrustedQueue)
	}
	return inputs
}

// splitPreferredCodexQuotaHistoryCandidates 仅丢弃被同周期可信事实替代的 Header 候选；
// 若同周期队列内存在真实 Header，说明服务端窗口已启动，主动候选清零 ZeroUsage 以继承建周期。
func splitPreferredCodexQuotaHistoryCandidates(candidates []codexQuotaHistoryCandidate) ([]codexQuotaHistoryCandidate, []codexQuotaHistoryCandidate) {
	trusted := make([]codexQuotaHistoryCandidate, 0, len(candidates))
	trustedByKey := make(map[codexQuotaHistoryStateKey][]int)
	for _, candidate := range candidates {
		if !codexQuotaHistorySourceIsAuthoritative(candidate.Source) {
			continue
		}
		trustedIndex := len(trusted)
		trusted = append(trusted, candidate)
		key := codexQuotaHistoryCandidateStateKey(candidate)
		if key.AuthIndex != "" && key.QuotaKey != "" {
			trustedByKey[key] = append(trustedByKey[key], trustedIndex)
		}
	}
	if len(trusted) == 0 {
		return nil, candidates
	}

	remainingHeaders := make([]codexQuotaHistoryCandidate, 0, len(candidates)-len(trusted))
	for _, candidate := range candidates {
		if codexQuotaHistorySourceIsAuthoritative(candidate.Source) {
			continue
		}
		// 可信查询仅覆盖与之同周期且观察时刻不晚于自身的待处理候选，避免误删上一周期尾端 Header 或附属请求等待期间新到达的真实 Header。
		key := codexQuotaHistoryCandidateStateKey(candidate)
		matchedTrustedIndex := -1
		for _, trustedIndex := range trustedByKey[key] {
			if !codexQuotaHistoryObservationsSameCycle(trusted[trustedIndex].Observation, candidate.Observation) {
				continue
			}
			if trusted[trustedIndex].Observation.LastObservedAt.Before(candidate.Observation.LastObservedAt) {
				continue
			}
			matchedTrustedIndex = trustedIndex
			if candidate.Source == RefreshSourceUsageHeader {
				trusted[trustedIndex].Observation.HeaderStarted = true
			}
		}
		if matchedTrustedIndex >= 0 {
			trusted[matchedTrustedIndex].SupersededHeaders = append(trusted[matchedTrustedIndex].SupersededHeaders, candidate)
			continue
		}
		remainingHeaders = append(remainingHeaders, candidate)
	}
	// 可信查询只替代百分比。按观察顺序保留该周期最早的套餐和期间发生的任何变化。
	for i := range trusted {
		current := &trusted[i].Observation
		for _, header := range slices.Backward(trusted[i].SupersededHeaders) {
			if header.Source == RefreshSourceUsageHeader && header.Observation.SubscriptionPlan != "" {
				earlier := header.Observation
				mergeQuotaObservationPlan(&earlier, *current)
				current.SubscriptionPlan = earlier.SubscriptionPlan
				current.SubscriptionPlanMixed = earlier.SubscriptionPlanMixed
			}
		}
	}
	return trusted, remainingHeaders
}

// 合并已规范化的同周期套餐。缺字段不是变更，已观察到的冲突不能被随后换回原套餐抹去。
func mergeQuotaObservationPlan(dst *repositorydto.CodexMainQuotaObservation, src repositorydto.CodexMainQuotaObservation) {
	if dst.SubscriptionPlan == "" {
		dst.SubscriptionPlan = src.SubscriptionPlan
	}
	dst.SubscriptionPlanMixed = dst.SubscriptionPlanMixed || src.SubscriptionPlanMixed ||
		(src.SubscriptionPlan != "" && dst.SubscriptionPlan != src.SubscriptionPlan)
}

// codexQuotaHistoryObservationsSameCycle 用窗口秒数和固定两分钟容差判断两条观测是否属于同一周期。
func codexQuotaHistoryObservationsSameCycle(left repositorydto.CodexMainQuotaObservation, right repositorydto.CodexMainQuotaObservation) bool {
	if left.WindowSeconds <= 0 || left.WindowSeconds != right.WindowSeconds {
		return false
	}
	if left.ResetAt.IsZero() || right.ResetAt.IsZero() {
		return false
	}
	return codexQuotaHistoryTimeDistance(left.ResetAt, right.ResetAt) <= codexQuotaHistoryResetTolerance
}

// codexQuotaHistoryCandidateStateKey 统一规范 runner 分流与状态缓存使用的账号角色键。
func codexQuotaHistoryCandidateStateKey(candidate codexQuotaHistoryCandidate) codexQuotaHistoryStateKey {
	provider := strings.ToLower(strings.TrimSpace(candidate.Observation.Provider))
	if provider == "" {
		provider = "codex"
	}
	role := strings.ToLower(strings.TrimSpace(candidate.Observation.WindowRole))
	spec, ok := repositorydto.QuotaWindowSpecByRole(provider, role)
	quotaKey := ""
	if ok && (candidate.Observation.QuotaKey == "" || candidate.Observation.QuotaKey == spec.QuotaKey) {
		quotaKey = spec.QuotaKey
	}
	return codexQuotaHistoryStateKey{
		Provider:   provider,
		QuotaKey:   quotaKey,
		AuthIndex:  strings.TrimSpace(candidate.Observation.AuthIndex),
		WindowRole: role,
	}
}

// codexQuotaHistoryCandidates 复制最小 observation，并让输入批次退出作用域后释放完整快照引用。
func codexQuotaHistoryCandidates(inputs []codexQuotaHistoryInput) []codexQuotaHistoryCandidate {
	// 每个输入最多两个主窗口，容量上限避免正常 Primary/Secondary 批次重复扩容。
	candidates := make([]codexQuotaHistoryCandidate, 0, len(inputs)*2)
	for index := range inputs {
		input := inputs[index]
		windows := input.Observations
		if input.Snapshot != nil {
			// Header 快照只能走未验证分支，复制 DTO 值后不再保存 snapshot 指针。
			windows = input.Snapshot.MainQuotaObservations
		}
		for _, observation := range windows {
			candidates = append(candidates, codexQuotaHistoryCandidate{
				Observation:      observation,
				SingleWindow:     len(windows) == 1,
				PreviousPlan:     input.PreviousPlan,
				IdentityVerified: input.Snapshot == nil && input.IdentityVerified,
				Source:           input.Source,
			})
		}
		// 显式清空局部引用，便于长批次处理期间尽早解除完整快照可达性。
		inputs[index].Snapshot = nil
		inputs[index].Observations = nil
	}
	return candidates
}

// codexQuotaHistorySourceIsAuthoritative 只信任实际调用专门额度接口且低频执行的三种刷新入口。
func codexQuotaHistorySourceIsAuthoritative(source RefreshSource) bool {
	switch source {
	case RefreshSourceManual, RefreshSourceScheduled, RefreshSourceInspection:
		return true
	default:
		return false
	}
}

// loadCodexQuotaHistoryCurrentState 使用有界 writer 读取恢复一个账号角色的当前周期和尾段。
func (s *Service) loadCodexQuotaHistoryCurrentState(key codexQuotaHistoryStateKey) (codexQuotaHistoryCurrentState, error) {
	ctx, cancel := context.WithTimeout(context.Background(), codexQuotaHistoryDatabaseTimeout)
	defer cancel()
	recovered, err := s.codexQuotaHistoryLoad(ctx, s.db, key.Provider, key.AuthIndex, key.WindowRole)
	if err != nil {
		return codexQuotaHistoryCurrentState{}, err
	}
	if !recovered.Found {
		return codexQuotaHistoryCurrentState{PendingIndex: -1}, nil
	}
	return codexQuotaHistoryCurrentState{
		Found:            true,
		WindowSeconds:    recovered.WindowSeconds,
		ResetAtSource:    recovered.ResetAtSource,
		ResetAt:          recovered.ResetAt,
		HasTail:          recovered.HasTail,
		RemainingPercent: recovered.TailRemainingPercent,
		LastObservedAt:   recovered.TailLastObservedAt,
		PendingIndex:     -1,
	}, nil
}

// codexQuotaHistoryStateFromObservation 建立新周期或空缓存的首个当前状态。
func codexQuotaHistoryStateFromObservation(observation repositorydto.CodexMainQuotaObservation) codexQuotaHistoryCurrentState {
	return codexQuotaHistoryCurrentState{
		Found:            true,
		WindowSeconds:    observation.WindowSeconds,
		ResetAtSource:    observation.ResetAtSource,
		ResetAt:          observation.ResetAt,
		HasTail:          true,
		RemainingPercent: observation.RemainingPercent,
		LastObservedAt:   observation.LastObservedAt,
		PendingIndex:     -1,
	}
}

// codexQuotaHistorySameCycle 用固定两分钟容差判断 observation 是否属于内存当前周期。
func codexQuotaHistorySameCycle(state codexQuotaHistoryCurrentState, observation repositorydto.CodexMainQuotaObservation) bool {
	if state.WindowSeconds != observation.WindowSeconds {
		return false
	}
	return codexQuotaHistoryTimeDistance(state.ResetAt, observation.ResetAt) <= codexQuotaHistoryResetTolerance
}

// codexQuotaHistoryTimeDistance 返回两个 instant 的非负绝对距离。
func codexQuotaHistoryTimeDistance(left time.Time, right time.Time) time.Duration {
	distance := left.Sub(right)
	if distance < 0 {
		return -distance
	}
	return distance
}

// tryAppendCodexQuotaHistorySnapshot 把同一不可变 Header 快照指针非阻塞投递到独立 history 队列。
func (s *Service) tryAppendCodexQuotaHistorySnapshot(snapshot *UsageHeaderSnapshot) bool {
	if snapshot == nil || len(snapshot.MainQuotaObservations) == 0 {
		return true
	}
	return s.tryAppendCodexQuotaHistoryInput(codexQuotaHistoryInput{
		Snapshot: snapshot,
		Source:   RefreshSourceUsageHeader,
	})
}

// tryAppendCodexQuotaHistoryObservations 投递主动查询已经验证身份的主额度 observation 切片。
func (s *Service) tryAppendCodexQuotaHistoryObservations(observations []repositorydto.CodexMainQuotaObservation, source RefreshSource, previousPlan string) bool {
	if len(observations) == 0 {
		return true
	}
	return s.tryAppendCodexQuotaHistoryInput(codexQuotaHistoryInput{
		Observations:     observations,
		PreviousPlan:     previousPlan,
		IdentityVerified: true,
		Source:           source,
	})
}

func refreshSourceLogValue(source RefreshSource) string {
	value := strings.TrimSpace(string(source))
	if value == "" {
		return "direct_check"
	}
	return value
}

// tryAppendCodexQuotaHistoryInput 在短锁内同时检查关闭状态和执行非阻塞发送，避免 send/stop 竞态。
func (s *Service) tryAppendCodexQuotaHistoryInput(input codexQuotaHistoryInput) bool {
	if s == nil {
		return false
	}
	s.codexQuotaHistoryMu.Lock()
	defer s.codexQuotaHistoryMu.Unlock()
	if s.codexQuotaHistoryClosing {
		return false
	}
	queue := s.codexQuotaHistoryHeaderQueue
	wake := s.codexQuotaHistoryHeaderWake
	authoritative := codexQuotaHistorySourceIsAuthoritative(input.Source)
	if authoritative {
		queue = s.codexQuotaHistoryTrustedQueue
		wake = s.codexQuotaHistoryTrustedWake
	}
	accepted := false
	if authoritative {
		// 可信主动查询保持原有低频独立队列语义；本次只调整 Header 溢出策略。
		select {
		case queue <- input:
			accepted = true
		default:
		}
	} else {
		// Header 队列满时直接丢队头并保留后到数据；真实观察时间排序由 runner 批次统一完成。
		accepted = tryAppendCodexQuotaHistoryHeaderInput(queue, input)
	}
	if !accepted {
		return false
	}
	// 两条通知都只表达“对应队列非空”；可信通知无等待，Header 通知开启一分钟窗口。
	select {
	case wake <- struct{}{}:
	default:
	}
	return true
}

// tryAppendCodexQuotaHistoryHeaderInput 在调用方锁内 O(1) 写入；满载时 FIFO 淘汰一个队头。
func tryAppendCodexQuotaHistoryHeaderInput(queue chan codexQuotaHistoryInput, input codexQuotaHistoryInput) bool {
	if cap(queue) == 0 {
		return false
	}
	select {
	case queue <- input:
		return true
	default:
	}
	// runner 可能已经在首次发送失败后取走队头；此时无需再丢第二条。
	select {
	case <-queue:
	default:
	}
	// 所有生产者由同一把锁串行化，runner 只会继续取数据，因此这里仍是非阻塞 O(1) 发送。
	select {
	case queue <- input:
		return true
	default:
		return false
	}
}

// stopCodexQuotaHistoryRunner 封住新投递并等待 runner 完成最后一次 best-effort 处理。
func (s *Service) stopCodexQuotaHistoryRunner() {
	if s == nil {
		return
	}
	s.codexQuotaHistoryCloseOnce.Do(func() {
		// 关闭标记和 stop channel 在同一临界区发布，生产者不会向已停止 runner 遗留新元素。
		s.codexQuotaHistoryMu.Lock()
		s.codexQuotaHistoryClosing = true
		close(s.codexQuotaHistoryStopCh)
		s.codexQuotaHistoryMu.Unlock()
	})
	<-s.codexQuotaHistoryDoneCh
}
