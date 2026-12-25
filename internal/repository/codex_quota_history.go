package repository

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	repositorydto "cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/timeutil"

	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

const (
	codexQuotaHistoryWriteBatchSize = 32
	// 所有上游重置时间统一使用固定两分钟容差，避免直接时刻的秒级漂移拆分周期。
	codexQuotaResetTolerance = 120 * time.Second
)

// WriteCodexMainQuotaObservations 把 Codex/Claude 主窗口 observation 规范化后写入通用额度历史父子表。
func WriteCodexMainQuotaObservations(ctx context.Context, db *gorm.DB, observations []repositorydto.CodexMainQuotaObservation) error {
	if db == nil {
		return fmt.Errorf("write codex quota history: database is nil")
	}
	if len(observations) == 0 {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}

	normalized := make([]repositorydto.CodexMainQuotaObservation, len(observations))
	for index, observation := range observations {
		validated, err := normalizeCodexMainQuotaObservation(observation)
		if err != nil {
			return fmt.Errorf("validate codex quota observation %d: %w", index, err)
		}
		normalized[index] = validated
	}

	for start := 0; start < len(normalized); start += codexQuotaHistoryWriteBatchSize {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("write codex quota history: %w", err)
		}
		end := min(start+codexQuotaHistoryWriteBatchSize, len(normalized))
		batch := normalized[start:end]
		// 周期定位、稳定边界升级、尾段比较和父子写入必须共享同一个 writer 事务。
		err := db.WithContext(ctx).Clauses(dbresolver.Write).Transaction(func(tx *gorm.DB) error {
			for _, observation := range batch {
				if err := applyCodexMainQuotaObservation(tx, observation); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return fmt.Errorf("write codex quota history batch %d-%d: %w", start, end, err)
		}
	}
	return nil
}

// LoadLatestCodexQuotaHistoryState 从通用表恢复一个 Codex 主窗口的最新周期和尾段。
func LoadLatestCodexQuotaHistoryState(ctx context.Context, db *gorm.DB, authIndex string, windowRole string) (repositorydto.CodexQuotaHistoryState, error) {
	return LoadLatestQuotaHistoryState(ctx, db, "codex", authIndex, windowRole)
}

func LoadLatestQuotaHistoryState(ctx context.Context, db *gorm.DB, provider string, authIndex string, windowRole string) (repositorydto.CodexQuotaHistoryState, error) {
	state := repositorydto.CodexQuotaHistoryState{}
	if db == nil {
		return state, fmt.Errorf("load codex quota history state: database is nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	authIndex = strings.TrimSpace(authIndex)
	if authIndex == "" {
		return state, fmt.Errorf("load codex quota history state: auth_index is required")
	}
	windowRole = strings.ToLower(strings.TrimSpace(windowRole))
	provider = strings.ToLower(strings.TrimSpace(provider))
	quotaKey, ok := repositorydto.QuotaWindowKey(provider, windowRole)
	if !ok {
		return state, fmt.Errorf("load codex quota history state: invalid window role %q", windowRole)
	}

	var cycle entities.QuotaCycle
	err := db.WithContext(ctx).Clauses(dbresolver.Write).
		Where("provider = ? AND auth_index = ? AND quota_key = ?", provider, authIndex, quotaKey).
		Order("last_observed_at DESC, id DESC").
		Take(&cycle).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return state, nil
	}
	if err != nil {
		return state, fmt.Errorf("load latest quota cycle: %w", err)
	}

	state = repositorydto.CodexQuotaHistoryState{
		Found:         true,
		WindowSeconds: cycle.WindowSeconds,
		ResetAtSource: string(cycle.ResetAtSource),
		ResetAt:       cycle.ResetAt,
	}
	var tail entities.QuotaPercentSegment
	err = db.WithContext(ctx).Clauses(dbresolver.Write).
		Where("cycle_id = ?", cycle.ID).
		Order("first_observed_at DESC, id DESC").
		Take(&tail).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return state, nil
	}
	if err != nil {
		return repositorydto.CodexQuotaHistoryState{}, fmt.Errorf("load latest quota percent segment: %w", err)
	}
	state.HasTail = true
	state.TailRemainingPercent = tail.RemainingPercent
	state.TailLastObservedAt = tail.LastObservedAt
	return state, nil
}

func normalizeCodexMainQuotaObservation(observation repositorydto.CodexMainQuotaObservation) (repositorydto.CodexMainQuotaObservation, error) {
	observation.Provider = strings.ToLower(strings.TrimSpace(observation.Provider))
	if observation.Provider == "" {
		observation.Provider = "codex"
	}
	observation.AuthIndex = strings.TrimSpace(observation.AuthIndex)
	if observation.AuthIndex == "" {
		return observation, fmt.Errorf("auth_index is required")
	}
	observation.WindowRole = strings.ToLower(strings.TrimSpace(observation.WindowRole))
	quotaKey, ok := repositorydto.QuotaWindowKey(observation.Provider, observation.WindowRole)
	if !ok {
		return observation, fmt.Errorf("invalid window role %q", observation.WindowRole)
	}
	if observation.QuotaKey != "" && observation.QuotaKey != quotaKey {
		return observation, fmt.Errorf("quota key does not match provider and role")
	}
	observation.QuotaKey = quotaKey
	if slices.Contains(subscriptionQuotaProviders, observation.Provider) {
		observation.SubscriptionPlan = subscriptionPlanKey(observation.Provider, observation.SubscriptionPlan)
	} else {
		observation.SubscriptionPlan = ""
		observation.SubscriptionPlanMixed = false
	}
	if observation.WindowSeconds <= 0 {
		return observation, fmt.Errorf("window seconds must be positive")
	}
	if observation.WindowSeconds > math.MaxInt64/int64(time.Second) {
		return observation, fmt.Errorf("window seconds exceed time duration range")
	}
	observation.ResetAtSource = strings.ToLower(strings.TrimSpace(observation.ResetAtSource))
	if observation.ResetAtSource != string(entities.QuotaResetAtSourceAbsolute) && observation.ResetAtSource != string(entities.QuotaResetAtSourceRelative) {
		return observation, fmt.Errorf("invalid reset source %q", observation.ResetAtSource)
	}
	if observation.ResetAt.IsZero() {
		return observation, fmt.Errorf("reset_at is required")
	}
	if observation.RemainingPercent < 0 || observation.RemainingPercent > 100 {
		return observation, fmt.Errorf("remaining percent must be between 0 and 100")
	}
	if observation.ObservationCount < 1 {
		return observation, fmt.Errorf("observation count must be positive")
	}
	if observation.FirstObservedAt.IsZero() || observation.LastObservedAt.IsZero() {
		return observation, fmt.Errorf("observation time is required")
	}
	if observation.FirstObservedAt.After(observation.LastObservedAt) {
		return observation, fmt.Errorf("first observed time is after last observed time")
	}
	observation.ResetAt = timeutil.NormalizeStorageTime(observation.ResetAt)
	observation.FirstObservedAt = timeutil.NormalizeStorageTime(observation.FirstObservedAt)
	observation.LastObservedAt = timeutil.NormalizeStorageTime(observation.LastObservedAt)
	return observation, nil
}

func applyCodexMainQuotaObservation(tx *gorm.DB, observation repositorydto.CodexMainQuotaObservation) error {
	quotaKey := observation.QuotaKey
	latestCycle, latestFound, err := loadCurrentQuotaCycle(tx, observation.Provider, observation.AuthIndex, quotaKey)
	if err != nil {
		return err
	}
	// 正常连续观察直接复用最近父行，只保留原来的一次查询。
	cycle := latestCycle
	found := latestFound && quotaCycleMatchesObservation(latestCycle, observation)
	if latestFound && !found {
		// 只有窗口绕行或 reset 变化时才回查旧父行；Weekly 经 5h 绕行后由这里复用原周期。
		cycle, found, err = loadMatchingQuotaCycle(tx, observation.Provider, observation.AuthIndex, quotaKey, observation.WindowSeconds, observation.ResetAt)
		if err != nil {
			return err
		}
	}
	if latestFound && observation.LastObservedAt.Before(latestCycle.LastObservedAt) {
		// 无论能否匹配旧父行，真实观察时间更旧的迟到事实都不能反向切换当前周期。
		return nil
	}
	if found && latestFound && cycle.ID != latestCycle.ID && cycle.WindowSeconds == latestCycle.WindowSeconds {
		// 同一种窗口已经进入更新 reset 时，不能仅因迟到数据匹配旧父行而回写；跨窗口恢复才允许复用。
		return nil
	}
	if !found && latestFound && latestCycle.WindowSeconds == observation.WindowSeconds && observation.ResetAt.Before(latestCycle.ResetAt) {
		// 同窗口没有落入容差且 reset 更早，只可能属于已经结束的旧周期。
		return nil
	}

	created := false
	reusedEarlierCycle := false
	if !found {
		// 非 Header 的 0% 已用主动刷新仅在同批真实 Header 证明新周期已启动、且不存在未到期的同窗口时长周期时才允许建周期。
		if observation.NonHeaderZeroUsage && (!observation.HeaderStarted || (latestFound && latestCycle.WindowSeconds == observation.WindowSeconds && latestCycle.ResetAt.After(observation.FirstObservedAt))) {
			return nil
		}
		cycle = newQuotaCycle(observation, quotaKey)
		plan := observation.SubscriptionPlan
		// 三个订阅估值渠道已经在采集或批量身份校验时取值。其余渠道保留原来的快照行为。
		if !slices.Contains(subscriptionQuotaProviders, observation.Provider) {
			var identity entities.UsageIdentity
			if err := tx.Select("subscription_plan, plan_type").
				Where("auth_type = ? AND identity = ? AND LOWER(TRIM(type)) = ? AND is_deleted = ?", entities.UsageIdentityAuthTypeCredential, observation.AuthIndex, observation.Provider, false).
				Limit(1).Find(&identity).Error; err != nil {
				return fmt.Errorf("read quota cycle subscription: %w", err)
			}
			plan = UsageIdentitySubscriptionPlan(identity, observation.Provider)
		}
		if plan != "" {
			cycle.SubscriptionPlan = &plan
		}
		cycle.SubscriptionPlanMixed = observation.SubscriptionPlanMixed
		if err := tx.Create(&cycle).Error; err != nil {
			return fmt.Errorf("create quota cycle: %w", err)
		}
		if err := markOverlappingSiblingQuotaCyclesDirty(tx, cycle.Provider, cycle.AuthIndex, quotaKey, cycle.ID, cycle.WindowStartedAt); err != nil {
			return fmt.Errorf("mark sibling quota cycles dirty on create: %w", err)
		}
		created = true
	} else {
		// 旧 observation 不能只凭可信来源身份反向校准已经推进的当前周期。
		if observation.LastObservedAt.Before(cycle.LastObservedAt) {
			return nil
		}
		// 套餐只影响估值资格。保留首个快照和原始百分比，不把未知历史补成当前套餐。
		if !cycle.SubscriptionPlanMixed && (observation.SubscriptionPlanMixed ||
			(cycle.SubscriptionPlan != nil && observation.SubscriptionPlan != "" &&
				subscriptionPlanKey(cycle.Provider, *cycle.SubscriptionPlan) != observation.SubscriptionPlan)) {
			if err := tx.Model(&cycle).Update("subscription_plan_mixed", true).Error; err != nil {
				return fmt.Errorf("mark mixed quota cycle: %w", err)
			}
		}
		reusedEarlierCycle = latestFound && cycle.ID != latestCycle.ID
		if err := upgradeQuotaCycleBoundary(tx, &cycle, observation); err != nil {
			return err
		}
	}

	var tail entities.QuotaPercentSegment
	err = tx.Where("cycle_id = ?", cycle.ID).
		Order("first_observed_at DESC, id DESC").
		Take(&tail).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		segment := newQuotaPercentSegment(cycle.ID, observation)
		if err := tx.Create(&segment).Error; err != nil {
			return fmt.Errorf("create first quota percent segment: %w", err)
		}
		if !created {
			if err := markQuotaCycleBoundaryDirty(tx, cycle.ID); err != nil {
				return fmt.Errorf("mark quota cycle dirty on first segment: %w", err)
			}
			if reusedEarlierCycle {
				if err := markOverlappingSiblingQuotaCyclesDirty(tx, cycle.Provider, cycle.AuthIndex, quotaKey, cycle.ID, cycle.WindowStartedAt); err != nil {
					return fmt.Errorf("mark sibling quota cycles dirty on reuse: %w", err)
				}
			}
			return updateQuotaCycleObservedTimes(tx, cycle, observation)
		}
		return nil
	}
	if err != nil {
		return fmt.Errorf("load quota percent tail: %w", err)
	}

	if observation.LastObservedAt.Before(tail.LastObservedAt) {
		return nil
	}
	if observation.Authoritative && observation.RemainingPercent > tail.RemainingPercent {
		// A full weekly refill can leave the provider's scheduled reset unchanged.
		// Only split at a fresh zero-usage reading, outside normal reset jitter.
		if (cycle.Provider == "claude" || cycle.Provider == "codex") && cycle.WindowSeconds == subscriptionQuotaWeekSeconds &&
			tail.RemainingPercent == 0 && observation.ZeroUsage && observation.RemainingPercent == 100 &&
			observation.FirstObservedAt.After(cycle.LastObservedAt) && observation.FirstObservedAt.After(cycle.WindowStartedAt) &&
			observation.FirstObservedAt.Before(cycle.ResetAt.Add(-codexQuotaResetTolerance)) {
			return splitWeeklyQuotaRefill(tx, cycle, observation)
		}
		if err := correctQuotaPercentTail(tx, cycle, observation); err != nil {
			return err
		}
		if reusedEarlierCycle {
			if err := markOverlappingSiblingQuotaCyclesDirty(tx, cycle.Provider, cycle.AuthIndex, quotaKey, cycle.ID, cycle.WindowStartedAt); err != nil {
				return fmt.Errorf("mark sibling quota cycles dirty on tail correction reuse: %w", err)
			}
		}
		return nil
	}
	if observation.LastObservedAt.Equal(tail.LastObservedAt) {
		if observation.RemainingPercent != tail.RemainingPercent {
			logrus.WithFields(logrus.Fields{
				"auth_index":       observation.AuthIndex,
				"quota_key":        quotaKey,
				"cycle_id":         cycle.ID,
				"last_observed_at": observation.LastObservedAt,
			}).Warn("quota history observation conflicts at the same timestamp")
		}
		return nil
	}
	if !observation.FirstObservedAt.After(tail.LastObservedAt) {
		logrus.WithFields(logrus.Fields{
			"auth_index": observation.AuthIndex,
			"quota_key":  quotaKey,
			"cycle_id":   cycle.ID,
		}).Warn("quota history overlapping observation ignored")
		return nil
	}
	if observation.RemainingPercent > tail.RemainingPercent {
		return nil
	}

	segmentAdded := false
	if observation.RemainingPercent == tail.RemainingPercent {
		updates := map[string]any{
			"last_observed_at":  timeutil.FormatSortableStorageTime(observation.LastObservedAt),
			"observation_count": gorm.Expr("observation_count + ?", observation.ObservationCount),
			"updated_at":        timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now())),
		}
		if err := tx.Model(&entities.QuotaPercentSegment{}).Where("id = ?", tail.ID).Updates(updates).Error; err != nil {
			return fmt.Errorf("update quota percent segment: %w", err)
		}
	} else {
		segment := newQuotaPercentSegment(cycle.ID, observation)
		if err := tx.Create(&segment).Error; err != nil {
			return fmt.Errorf("create quota percent segment: %w", err)
		}
		segmentAdded = true
	}
	if segmentAdded || reusedEarlierCycle {
		if err := markQuotaCycleBoundaryDirty(tx, cycle.ID); err != nil {
			return fmt.Errorf("mark quota cycle dirty on segment update: %w", err)
		}
	}
	if reusedEarlierCycle {
		if err := markOverlappingSiblingQuotaCyclesDirty(tx, cycle.Provider, cycle.AuthIndex, quotaKey, cycle.ID, cycle.WindowStartedAt); err != nil {
			return fmt.Errorf("mark sibling quota cycles dirty on reuse: %w", err)
		}
	}
	return updateQuotaCycleObservedTimes(tx, cycle, observation)
}

// loadMatchingQuotaCycle 在同账号角色和窗口内选择 reset 距离最近的已有父行，支持周期恢复复用。
func loadMatchingQuotaCycle(tx *gorm.DB, provider string, authIndex string, quotaKey string, windowSeconds int64, resetAt time.Time) (entities.QuotaCycle, bool, error) {
	// reset 查询边界与写入状态机共用固定两分钟容差，避免两处周期身份规则漂移。
	resetLower := timeutil.FormatSortableStorageTime(resetAt.Add(-codexQuotaResetTolerance))
	resetUpper := timeutil.FormatSortableStorageTime(resetAt.Add(codexQuotaResetTolerance))
	var candidates []entities.QuotaCycle
	err := tx.Where(
		"provider = ? AND auth_index = ? AND quota_key = ? AND window_seconds = ? AND reset_at >= ? AND reset_at <= ?",
		provider, authIndex, quotaKey, windowSeconds, resetLower, resetUpper,
	).Order("last_observed_at DESC, id DESC").Find(&candidates).Error
	if err != nil {
		return entities.QuotaCycle{}, false, fmt.Errorf("load matching quota cycle: %w", err)
	}
	selected, found := closestMatchingQuotaCycle(candidates, windowSeconds, resetAt)
	return selected, found, nil
}

func quotaCycleMatchesObservation(cycle entities.QuotaCycle, observation repositorydto.CodexMainQuotaObservation) bool {
	return cycle.WindowSeconds == observation.WindowSeconds && quotaResetTimesMatch(cycle.ResetAt, observation.ResetAt)
}

// closestMatchingQuotaCycle 的输入按观察时间、ID 倒序排列，等距离时继续优先最新行。
func closestMatchingQuotaCycle(candidates []entities.QuotaCycle, windowSeconds int64, resetAt time.Time) (entities.QuotaCycle, bool) {
	// 正常只有一个候选；若历史抖动曾产生多个父行，则复用 reset 距离本次事实最近的一行。
	var selected entities.QuotaCycle
	var selectedDistance time.Duration
	for _, candidate := range candidates {
		if candidate.WindowSeconds != windowSeconds || !quotaResetTimesMatch(candidate.ResetAt, resetAt) {
			continue
		}
		distance := candidate.ResetAt.Sub(resetAt)
		if distance < 0 {
			distance = -distance
		}
		if selected.ID == 0 || distance < selectedDistance {
			selected = candidate
			selectedDistance = distance
		}
	}
	return selected, selected.ID != 0
}

func splitWeeklyQuotaRefill(tx *gorm.DB, cycle entities.QuotaCycle, observation repositorydto.CodexMainQuotaObservation) error {
	next := newQuotaCycle(observation, cycle.QuotaKey)
	next.WindowStartedAt = observation.FirstObservedAt
	next.ResetAt, next.ResetAtSource = cycle.ResetAt, cycle.ResetAtSource
	next.SubscriptionPlan = cycle.SubscriptionPlan
	next.SubscriptionPlanOverride = cycle.SubscriptionPlanOverride
	next.SubscriptionPlanMixed = cycle.SubscriptionPlanMixed

	// Release the unique scheduled reset before inserting its continuation.
	if err := tx.Model(&cycle).Update("reset_at", timeutil.FormatSortableStorageTime(next.WindowStartedAt)).Error; err != nil {
		return fmt.Errorf("close exhausted quota cycle: %w", err)
	}
	if err := markQuotaCycleBoundaryDirty(tx, cycle.ID); err != nil {
		return err
	}
	if err := tx.Create(&next).Error; err != nil {
		return fmt.Errorf("create refilled quota cycle: %w", err)
	}
	segment := newQuotaPercentSegment(next.ID, observation)
	if err := tx.Create(&segment).Error; err != nil {
		return fmt.Errorf("record weekly refill: %w", err)
	}
	return nil
}

func correctQuotaPercentTail(tx *gorm.DB, cycle entities.QuotaCycle, observation repositorydto.CodexMainQuotaObservation) error {
	// 单调不升不变量证明所有低于可信值的段都是错误后缀；一次集合删除可覆盖连续多个错误 Header 值。
	deleted := tx.Where("cycle_id = ? AND remaining_percent < ?", cycle.ID, observation.RemainingPercent).
		Delete(&entities.QuotaPercentSegment{})
	if deleted.Error != nil {
		return fmt.Errorf("delete corrected quota percent tail: %w", deleted.Error)
	}

	// 周期内百分比唯一键意味着可信值可能早已出现；存在时延长该段，不存在时建立新的当前基线。
	var target entities.QuotaPercentSegment
	err := tx.Where("cycle_id = ? AND remaining_percent = ?", cycle.ID, observation.RemainingPercent).Take(&target).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		target = newQuotaPercentSegment(cycle.ID, observation)
		if err := tx.Create(&target).Error; err != nil {
			return fmt.Errorf("create corrected quota percent segment: %w", err)
		}
	} else if err != nil {
		return fmt.Errorf("load corrected quota percent segment: %w", err)
	} else {
		updates := map[string]any{
			"last_observed_at":  timeutil.FormatSortableStorageTime(observation.LastObservedAt),
			"observation_count": gorm.Expr("observation_count + ?", observation.ObservationCount),
			"updated_at":        timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now())),
		}
		if err := tx.Model(&entities.QuotaPercentSegment{}).Where("id = ?", target.ID).Updates(updates).Error; err != nil {
			return fmt.Errorf("update corrected quota percent segment: %w", err)
		}
	}

	logrus.WithFields(logrus.Fields{
		"auth_index":            observation.AuthIndex,
		"cycle_id":              cycle.ID,
		"remaining_percent":     observation.RemainingPercent,
		"removed_segment_count": deleted.RowsAffected,
	}).Debug("quota history percent tail corrected by authoritative observation")
	if err := markQuotaCycleBoundaryDirty(tx, cycle.ID); err != nil {
		return fmt.Errorf("mark quota cycle dirty on tail correction: %w", err)
	}
	return updateQuotaCycleObservedTimes(tx, cycle, observation)
}

func loadCurrentQuotaCycle(tx *gorm.DB, provider string, authIndex string, quotaKey string) (entities.QuotaCycle, bool, error) {
	var cycle entities.QuotaCycle
	err := tx.Where("provider = ? AND auth_index = ? AND quota_key = ?", provider, authIndex, quotaKey).
		Order("last_observed_at DESC, id DESC").
		Take(&cycle).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return cycle, false, nil
	}
	if err != nil {
		return cycle, false, fmt.Errorf("load current quota cycle: %w", err)
	}
	return cycle, true, nil
}

func quotaResetTimesMatch(left time.Time, right time.Time) bool {
	distance := left.Sub(right)
	if distance < 0 {
		distance = -distance
	}
	return distance <= codexQuotaResetTolerance
}

func newQuotaCycle(observation repositorydto.CodexMainQuotaObservation, quotaKey string) entities.QuotaCycle {
	now := timeutil.NormalizeStorageTime(time.Now())
	return entities.QuotaCycle{
		Provider:        observation.Provider,
		AuthIndex:       observation.AuthIndex,
		QuotaKey:        quotaKey,
		WindowSeconds:   observation.WindowSeconds,
		ResetAtSource:   entities.QuotaResetAtSource(observation.ResetAtSource),
		WindowStartedAt: observation.ResetAt.Add(-time.Duration(observation.WindowSeconds) * time.Second),
		ResetAt:         observation.ResetAt,
		FirstObservedAt: observation.FirstObservedAt,
		LastObservedAt:  observation.LastObservedAt,
		BoundaryVersion: 1,
		DirtyVersion:    1,
		Dirty:           true,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
}

func newQuotaPercentSegment(cycleID int64, observation repositorydto.CodexMainQuotaObservation) entities.QuotaPercentSegment {
	now := timeutil.NormalizeStorageTime(time.Now())
	return entities.QuotaPercentSegment{
		CycleID:          cycleID,
		RemainingPercent: observation.RemainingPercent,
		FirstObservedAt:  observation.FirstObservedAt,
		LastObservedAt:   observation.LastObservedAt,
		ObservationCount: observation.ObservationCount,
		CreatedAt:        now,
		UpdatedAt:        now,
	}
}

func upgradeQuotaCycleBoundary(tx *gorm.DB, cycle *entities.QuotaCycle, observation repositorydto.CodexMainQuotaObservation) error {
	// 可信来源可替换已有边界（0% 已用主动刷新不平移已有 absolute 边界）；普通 Header 与 0% 刷新仍允许把 relative 首次升级为 absolute。
	trustedCalibration := observation.Authoritative && !observation.NonHeaderZeroUsage &&
		(cycle.ResetAtSource != entities.QuotaResetAtSource(observation.ResetAtSource) || !cycle.ResetAt.Equal(observation.ResetAt))
	directUpgrade := cycle.ResetAtSource == entities.QuotaResetAtSourceRelative && observation.ResetAtSource == string(entities.QuotaResetAtSourceAbsolute)
	if !trustedCalibration && !directUpgrade {
		return nil
	}
	oldStart := cycle.WindowStartedAt
	duration := time.Duration(observation.WindowSeconds) * time.Second
	newStart := observation.ResetAt.Add(-duration)
	// A shortened week starts at the observed refill even if the deadline drifts.
	if cycle.WindowSeconds == subscriptionQuotaWeekSeconds && cycle.ResetAt.Sub(oldStart) < duration {
		newStart = oldStart
	}
	updates := map[string]any{
		"reset_at_source":   observation.ResetAtSource,
		"reset_at":          timeutil.FormatSortableStorageTime(observation.ResetAt),
		"window_started_at": timeutil.FormatSortableStorageTime(newStart),
		"dirty":             true,
		"boundary_version":  gorm.Expr("boundary_version + 1"),
		"dirty_version":     gorm.Expr("dirty_version + 1"),
		"updated_at":        timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now())),
	}
	if err := tx.Model(&entities.QuotaCycle{}).Where("id = ?", cycle.ID).Updates(updates).Error; err != nil {
		return fmt.Errorf("upgrade quota cycle boundary: %w", err)
	}
	cycle.ResetAtSource = entities.QuotaResetAtSource(observation.ResetAtSource)
	cycle.ResetAt = observation.ResetAt
	cycle.WindowStartedAt = newStart
	cycle.Dirty = true
	cycle.BoundaryVersion++
	cycle.DirtyVersion++
	minStart := oldStart
	if newStart.Before(minStart) {
		minStart = newStart
	}
	if err := markOverlappingSiblingQuotaCyclesDirty(tx, cycle.Provider, cycle.AuthIndex, cycle.QuotaKey, cycle.ID, minStart); err != nil {
		return fmt.Errorf("mark sibling quota cycles dirty on boundary upgrade: %w", err)
	}
	return nil
}

// markQuotaCycleBoundaryDirty 在当前写事务内把指定周期标脏并递增边界与脏代际版本。
func markQuotaCycleBoundaryDirty(tx *gorm.DB, cycleID int64) error {
	if cycleID <= 0 {
		return nil
	}
	return tx.Model(&entities.QuotaCycle{}).
		Where("id = ?", cycleID).
		Updates(map[string]any{
			"dirty":            true,
			"boundary_version": gorm.Expr("boundary_version + 1"),
			"dirty_version":    gorm.Expr("dirty_version + 1"),
			"updated_at":       timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now())),
		}).Error
}

// markOverlappingSiblingQuotaCyclesDirty 标记同账号同角色中有效右边界可能受影响的周期。
func markOverlappingSiblingQuotaCyclesDirty(tx *gorm.DB, provider, authIndex, quotaKey string, excludeCycleID int64, minResetAfter time.Time) error {
	query := tx.Model(&entities.QuotaCycle{}).
		Where("provider = ? AND auth_index = ? AND quota_key = ? AND reset_at > ?",
			provider, authIndex, quotaKey, timeutil.FormatSortableStorageTime(minResetAfter))
	if excludeCycleID > 0 {
		query = query.Where("id <> ?", excludeCycleID)
	}
	return query.Updates(map[string]any{
		"dirty":            true,
		"boundary_version": gorm.Expr("boundary_version + 1"),
		"dirty_version":    gorm.Expr("dirty_version + 1"),
		"updated_at":       timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now())),
	}).Error
}

func updateQuotaCycleObservedTimes(tx *gorm.DB, cycle entities.QuotaCycle, observation repositorydto.CodexMainQuotaObservation) error {
	firstObservedAt := cycle.FirstObservedAt
	if firstObservedAt.IsZero() || observation.FirstObservedAt.Before(firstObservedAt) {
		firstObservedAt = observation.FirstObservedAt
	}
	updates := map[string]any{
		"first_observed_at": timeutil.FormatSortableStorageTime(firstObservedAt),
		"last_observed_at":  timeutil.FormatSortableStorageTime(observation.LastObservedAt),
		"updated_at":        timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(time.Now())),
	}
	if err := tx.Model(&entities.QuotaCycle{}).Where("id = ?", cycle.ID).Updates(updates).Error; err != nil {
		return fmt.Errorf("update quota cycle observed times: %w", err)
	}
	return nil
}
