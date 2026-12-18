package repository

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/timeutil"

	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

const (
	subscriptionQuotaAuthIndexBatchSize = 500
	subscriptionQuotaCycleIDBatchSize   = 500
	subscriptionQuotaWeekSeconds        = 7 * 24 * 60 * 60
)

var subscriptionQuotaProviders = []string{"codex", "claude", "antigravity"}

// 付费套餐按 Analysis 展示顺序从高档到低档排列。
var subscriptionQuotaPaidPlans = map[string][]string{
	"codex":       {"pro-50x", "pro-20x", "pro-10x", "business", "team", "plus", "go"},
	"claude":      {"max-20x", "max-5x", "max", "team", "pro"},
	"antigravity": {"ultra", "ultra-lite", "pro"},
}

type subscriptionQuotaPeriod struct {
	cycle entities.QuotaCycle
	codexQuotaEfficiencyCyclePeriod
}

type subscriptionQuotaPoolPeriods struct {
	spec    dto.QuotaWindowSpec
	periods []subscriptionQuotaPeriod
}

// BuildSubscriptionQuotaAnalysis 在同一个只读快照内读取身份、限额周期和已存子段统计。
func BuildSubscriptionQuotaAnalysis(ctx context.Context, db *gorm.DB, now time.Time, cachedSubscriptions map[string]dto.SubscriptionInfo) (dto.SubscriptionQuotaAnalysis, error) {
	if now.IsZero() {
		now = time.Now()
	}
	now = timeutil.NormalizeStorageTime(now)
	result := dto.SubscriptionQuotaAnalysis{GeneratedAt: now, Timezone: time.Local.String(), Items: []dto.SubscriptionQuotaAccount{}}
	if db == nil {
		return result, fmt.Errorf("build subscription quota analysis: database is nil")
	}
	err := db.WithContext(ctx).Clauses(dbresolver.Read).Transaction(func(tx *gorm.DB) error {
		var identities []entities.UsageIdentity
		if err := tx.Select("id, auth_type, identity, name, alias, type, provider, plan_type, subscription_plan, subscription_tier_id, subscription_tier_name").
			Where("auth_type = ? AND is_deleted = ? AND (disabled IS NULL OR disabled = ?) AND LOWER(TRIM(type)) IN ?",
				entities.UsageIdentityAuthTypeCredential, false, false, subscriptionQuotaProviders).
			Order("id ASC").Find(&identities).Error; err != nil {
			return fmt.Errorf("list subscription quota identities: %w", err)
		}
		subscriptions := make(map[string]dto.SubscriptionInfo, len(identities))
		authIndexes := make([]string, 0, len(identities))
		for _, identity := range identities {
			provider := strings.ToLower(strings.TrimSpace(identity.Type))
			subscription := dto.SubscriptionInfo{Provider: provider, Plan: UsageIdentitySubscriptionPlan(identity, provider)}
			if tierID := trimOptionalString(identity.SubscriptionTierID); tierID != nil {
				subscription.TierID = *tierID
			}
			if tierName := trimOptionalString(identity.SubscriptionTierName); tierName != nil {
				subscription.TierName = *tierName
			}
			if cached, ok := cachedSubscriptions[identity.Identity]; subscription.Plan == "" && ok && cached.Provider == provider {
				subscription = cached
				subscription.Plan = subscriptionPlanKey(provider, cached.Plan)
			}
			if slices.Contains(subscriptionQuotaPaidPlans[provider], subscription.Plan) {
				authIndexes = append(authIndexes, identity.Identity)
				subscriptions[identity.Identity] = subscription
			}
		}
		if len(authIndexes) == 0 {
			return nil
		}

		poolsByAuthIndex, cycleIDs, err := selectSubscriptionQuotaPeriods(tx, now, authIndexes, subscriptions)
		if err != nil {
			return err
		}
		segmentsByCycle, err := loadSubscriptionQuotaSegments(tx, cycleIDs)
		if err != nil {
			return err
		}
		for _, identity := range identities {
			subscription, ok := subscriptions[identity.Identity]
			if !ok {
				continue
			}
			// 新套餐可能暂时没有可估值的周周期。保留账号和月费，空池明确返回 []。
			selectedPools := poolsByAuthIndex[identity.Identity]
			slices.SortFunc(selectedPools, func(a, b *subscriptionQuotaPoolPeriods) int { return cmp.Compare(a.spec.Order, b.spec.Order) })
			pools := make([]dto.SubscriptionQuotaPool, 0, len(selectedPools))
			for _, pool := range selectedPools {
				pools = append(pools, summarizeSubscriptionQuotaPool(pool, segmentsByCycle))
			}
			result.Items = append(result.Items, dto.SubscriptionQuotaAccount{
				IdentityID: identity.ID, DisplayName: helper.UsageIdentityDisplayName(identity),
				Provider: subscription.Provider, Subscription: subscription, Pools: pools,
			})
		}
		return nil
	}, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return result, err
	}
	slices.SortFunc(result.Items, compareSubscriptionQuotaAccounts)
	return result, nil
}

func selectSubscriptionQuotaPeriods(tx *gorm.DB, now time.Time, authIndexes []string, subscriptions map[string]dto.SubscriptionInfo) (map[string][]*subscriptionQuotaPoolPeriods, []int64, error) {
	type roleKey struct{ provider, authIndex, role string }
	cyclesByRole := make(map[roleKey][]entities.QuotaCycle)
	rangeStart := QuotaHistoryRangeStart(now)
	cutoff := timeutil.FormatSortableStorageTime(rangeStart)
	end := timeutil.FormatSortableStorageTime(now)
	for batch := range slices.Chunk(authIndexes, subscriptionQuotaAuthIndexBatchSize) {
		var cycles []entities.QuotaCycle
		if err := tx.Select("id, provider, auth_index, quota_key, window_seconds, window_started_at, reset_at, last_observed_at, subscription_plan, subscription_plan_override, subscription_plan_mixed, usage_ready, cost_stale").
			Where("provider IN ? AND auth_index IN ? AND reset_at >= ? AND window_started_at < ?", subscriptionQuotaProviders, batch, cutoff, end).
			Order("reset_at DESC, id DESC").Find(&cycles).Error; err != nil {
			return nil, nil, fmt.Errorf("list subscription quota cycles: %w", err)
		}
		for _, cycle := range cycles {
			if subscriptions[cycle.AuthIndex].Provider != cycle.Provider {
				continue
			}
			if spec, ok := dto.QuotaWindowSpecByKey(cycle.Provider, cycle.QuotaKey); ok {
				key := roleKey{cycle.Provider, cycle.AuthIndex, spec.WindowRole}
				cyclesByRole[key] = append(cyclesByRole[key], cycle)
			}
		}
	}

	// 同角色的所有周期先确定有效边界，再按套餐和周窗口筛选、分池。
	poolsByAuthIndex := make(map[string][]*subscriptionQuotaPoolPeriods)
	for key, cycles := range cyclesByRole {
		spec, _ := dto.QuotaWindowSpecByRole(key.provider, key.role)
		if key.provider != "antigravity" {
			spec = dto.QuotaWindowSpec{}
		}
		periods := buildCodexQuotaEfficiencyCyclePeriods(cycles, latestCodexQuotaEfficiencyCycleID(cycles), now)
		for _, cycle := range cycles {
			period := periods[cycle.ID]
			if cycle.WindowSeconds != subscriptionQuotaWeekSeconds || !period.inHistory(rangeStart, now) {
				continue
			}
			// 按历史中展示的生效套餐匹配，人工指定可以纠正未标记或混合的整周。
			if plan := quotaCyclePlan(cycle).Plan; plan == nil || *plan != subscriptions[key.authIndex].Plan {
				continue
			}
			pools := poolsByAuthIndex[key.authIndex]
			poolIndex := slices.IndexFunc(pools, func(pool *subscriptionQuotaPoolPeriods) bool { return pool.spec.GroupKey == spec.GroupKey })
			if poolIndex == -1 {
				poolIndex = len(pools)
				pools = append(pools, &subscriptionQuotaPoolPeriods{spec: spec})
				poolsByAuthIndex[key.authIndex] = pools
			}
			pool := pools[poolIndex]
			pool.periods = append(pool.periods, subscriptionQuotaPeriod{cycle: cycle, codexQuotaEfficiencyCyclePeriod: period})
		}
	}

	var cycleIDs []int64
	for _, pools := range poolsByAuthIndex {
		for _, pool := range pools {
			slices.SortFunc(pool.periods, func(a, b subscriptionQuotaPeriod) int {
				if a.current != b.current {
					if a.current {
						return -1
					}
					return 1
				}
				if order := b.end.Compare(a.end); order != 0 {
					return order
				}
				return cmp.Compare(b.cycle.ID, a.cycle.ID)
			})
			selected := pool.periods[:0]
			currentCount, completedCount := 0, 0
			for _, period := range pool.periods {
				if period.current {
					if currentCount == 1 {
						continue
					}
					currentCount++
				} else {
					if completedCount == 4 {
						break
					}
					completedCount++
				}
				selected = append(selected, period)
				cycleIDs = append(cycleIDs, period.cycle.ID)
			}
			pool.periods = selected
		}
	}
	return poolsByAuthIndex, cycleIDs, nil
}

func loadSubscriptionQuotaSegments(tx *gorm.DB, cycleIDs []int64) (map[int64][]codexQuotaEfficiencySegmentRow, error) {
	byCycle := make(map[int64][]codexQuotaEfficiencySegmentRow, len(cycleIDs))
	for batch := range slices.Chunk(cycleIDs, subscriptionQuotaCycleIDBatchSize) {
		// 与限额历史使用同一种时间解码，绕开 DATETIME 列的驱动自动转换。
		var segments []codexQuotaEfficiencySegmentRow
		if err := tx.Table("quota_percent_segments").
			Select(`id, cycle_id, remaining_percent, +first_observed_at AS first_observed_at, +last_observed_at AS last_observed_at, observation_count,
				transition_requests, transition_total_tokens, transition_cost_usd, transition_unavailable_cost_count, transition_usage_ready`).
			Where("cycle_id IN ?", batch).
			Order("quota_percent_segments.cycle_id ASC, quota_percent_segments.first_observed_at ASC, quota_percent_segments.id ASC").
			Find(&segments).Error; err != nil {
			return nil, fmt.Errorf("list subscription quota percent segments: %w", err)
		}
		for _, segment := range segments {
			byCycle[segment.CycleID] = append(byCycle[segment.CycleID], segment)
		}
	}
	return byCycle, nil
}

type subscriptionQuotaTotals struct {
	points      int
	requests    int64
	tokens      int64
	costUSD     float64
	missingCost bool
}

func (totals subscriptionQuotaTotals) metrics(ready, stale bool) dto.SubscriptionQuotaMetrics {
	metrics := dto.SubscriptionQuotaMetrics{
		UsageReady: ready, CostStale: stale, SettledPoints: totals.points,
	}
	if totals.points > 0 && totals.requests > 0 && totals.tokens > 0 {
		tokensPerPoint := float64(totals.tokens) / float64(totals.points)
		metrics.TokensPerPoint = &tokensPerPoint
		if !stale {
			costPerPoint := totals.costUSD / float64(totals.points)
			metrics.CostPerPointUSD = &costPerPoint
		}
	}
	metrics.CostIncomplete = !stale && totals.missingCost && metrics.CostPerPointUSD != nil
	return metrics
}

func summarizeSubscriptionQuotaPool(selected *subscriptionQuotaPoolPeriods, segmentsByCycle map[int64][]codexQuotaEfficiencySegmentRow) dto.SubscriptionQuotaPool {
	pool := dto.SubscriptionQuotaPool{
		GroupKey: selected.spec.GroupKey, GroupLabel: selected.spec.GroupLabel,
		Cycles: make([]dto.SubscriptionQuotaCycle, 0, len(selected.periods)),
	}
	var totals subscriptionQuotaTotals
	var completedUsed, completedCount int
	var ready, stale bool
	for _, period := range selected.periods {
		cycle := period.cycle
		item := dto.SubscriptionQuotaCycle{
			ID: cycle.ID, Status: "completed", ResetAt: cycle.ResetAt,
			EffectiveStartedAt: period.start, EffectiveEndedAt: period.end,
		}
		segments := segmentsByCycle[cycle.ID]
		_, lastRemaining, _ := quotaCyclePercentSummary(segments)
		if lastRemaining != nil {
			used := 100 - *lastRemaining
			item.UsedPercent = &used
		}
		if period.current {
			item.Status = "current"
			pool.CurrentUsedPercent = item.UsedPercent
		} else if item.UsedPercent != nil {
			completedUsed += *item.UsedPercent
			completedCount++
		}
		// 子段统计已经按有效周期边界结算，只累加已就绪的百分比下降段。
		var settled subscriptionQuotaTotals
		for i := 1; i < len(segments); i++ {
			segment := segments[i]
			points := segments[i-1].RemainingPercent - segment.RemainingPercent
			if points <= 0 || !segment.TransitionUsageReady {
				continue
			}
			settled.points += points
			settled.requests += segment.TransitionRequests
			settled.tokens += segment.TransitionTotalTokens
			settled.costUSD += segment.TransitionCostUSD
			settled.missingCost = settled.missingCost || segment.TransitionUnavailableCostCount > 0
		}
		item.SubscriptionQuotaMetrics = settled.metrics(cycle.UsageReady, cycle.CostStale)
		pool.Cycles = append(pool.Cycles, item)
		totals.points += settled.points
		totals.requests += settled.requests
		totals.tokens += settled.tokens
		totals.costUSD += settled.costUSD
		totals.missingCost = totals.missingCost || settled.missingCost
		ready = ready || cycle.UsageReady
		stale = stale || cycle.CostStale
	}
	pool.SubscriptionQuotaMetrics = totals.metrics(ready, stale)
	pool.SettledTokens = totals.tokens
	if !stale {
		pool.SettledCostUSD = totals.costUSD
	}
	if completedCount > 0 {
		avg := float64(completedUsed) / float64(completedCount)
		pool.AvgUsedPercent = &avg
	}
	return pool
}

func compareSubscriptionQuotaAccounts(a, b dto.SubscriptionQuotaAccount) int {
	if a.Provider != b.Provider {
		return cmp.Compare(slices.Index(subscriptionQuotaProviders, a.Provider), slices.Index(subscriptionQuotaProviders, b.Provider))
	}
	if a.Subscription.Plan != b.Subscription.Plan {
		plans := subscriptionQuotaPaidPlans[a.Provider]
		return cmp.Compare(slices.Index(plans, a.Subscription.Plan), slices.Index(plans, b.Subscription.Plan))
	}
	accountCost := func(account dto.SubscriptionQuotaAccount) (float64, bool) {
		var total float64
		var available bool
		for _, pool := range account.Pools {
			// 与页面一致，任一池价格过期时整号暂无估值。
			if pool.CostStale {
				return 0, false
			}
			if pool.CostPerPointUSD != nil {
				total += *pool.CostPerPointUSD
				available = true
			}
		}
		return total, available
	}
	aCost, aAvailable := accountCost(a)
	bCost, bAvailable := accountCost(b)
	if aAvailable != bAvailable {
		if aAvailable {
			return -1
		}
		return 1
	}
	if order := cmp.Compare(bCost, aCost); order != 0 {
		return order
	}
	if order := cmp.Compare(a.DisplayName, b.DisplayName); order != 0 {
		return order
	}
	return cmp.Compare(a.IdentityID, b.IdentityID)
}
