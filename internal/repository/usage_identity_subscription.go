package repository

import (
	"context"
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

func subscriptionIdentityQuery(db *gorm.DB, identity entities.UsageIdentity, provider string) *gorm.DB {
	query := db.Model(&entities.UsageIdentity{}).
		Where("id = ? AND auth_type = ? AND identity = ? AND LOWER(TRIM(type)) = ? AND is_deleted = ?", identity.ID, entities.UsageIdentityAuthTypeCredential, identity.Identity, provider, false)
	if provider == "codex" && trimOptionalString(identity.AccountID) != nil {
		query = query.Where("account_id = ?", *identity.AccountID)
	}
	return query
}

// UpdateUsageIdentitySubscription 在套餐变化时同步标记本次响应未覆盖的活跃窗口。
func UpdateUsageIdentitySubscription(ctx context.Context, db *gorm.DB, identity entities.UsageIdentity, subscription dto.SubscriptionInfo, observedAt time.Time, windows []dto.CodexMainQuotaObservation) error {
	change := dto.QuotaSubscriptionObservation{Plan: subscription.Plan, ObservedAt: observedAt, Windows: windows}
	return saveObservedSubscription(ctx, db, identity, subscription, []dto.QuotaSubscriptionObservation{change}, false)
}

// UpdateCodexHeaderSubscription 只持久化最后一次套餐，保留中间换档对估值资格的影响。
func UpdateCodexHeaderSubscription(ctx context.Context, db *gorm.DB, identity entities.UsageIdentity, changes []dto.QuotaSubscriptionObservation) error {
	if len(changes) == 0 {
		return nil
	}
	plan := changes[len(changes)-1].Plan
	if len(changes) == 1 && identity.SubscriptionPlan != nil && subscriptionPlanKey("codex", *identity.SubscriptionPlan) == plan {
		return nil
	}
	return saveObservedSubscription(ctx, db, identity, dto.SubscriptionInfo{Provider: "codex", Plan: plan}, changes, true)
}

func saveObservedSubscription(ctx context.Context, db *gorm.DB, identity entities.UsageIdentity, subscription dto.SubscriptionInfo, changes []dto.QuotaSubscriptionObservation, header bool) error {
	provider := subscription.Provider
	return db.WithContext(ctx).Clauses(dbresolver.Write).Transaction(func(tx *gorm.DB) error {
		query := subscriptionIdentityQuery(tx, identity, provider)
		if header {
			// 迟到的 Header 不能覆盖更新的周期或在途已换档的身份。
			at := timeutil.FormatSortableStorageTime(changes[len(changes)-1].ObservedAt)
			newer := tx.Model(&entities.QuotaCycle{}).Select("1").
				Where("provider = ? AND auth_index = ? AND last_observed_at > ?", provider, identity.Identity, at)
			query = query.Where(map[string]any{"subscription_plan": identity.SubscriptionPlan}).Where("NOT EXISTS (?)", newer)
		}
		result := query.Updates(map[string]any{
			"subscription_plan":      subscription.Plan,
			"subscription_tier_id":   trimOptionalString(&subscription.TierID),
			"subscription_tier_name": trimOptionalString(&subscription.TierName),
		})
		if result.Error != nil || result.RowsAffected == 0 || !slices.Contains(subscriptionQuotaProviders, provider) {
			return result.Error
		}
		// 相邻相同套餐在采集时已经合并，首份响应可能只是确认原套餐。
		if old := UsageIdentitySubscriptionPlan(identity, provider); old == "" || old == changes[0].Plan {
			changes = changes[1:]
		}
		if len(changes) == 0 {
			return nil
		}
		return markMixedSubscriptionCycles(tx, provider, identity.Identity, changes)
	})
}

// 只在实际换档时查询一次账号当前窗口。提前重置后旧周期的 reset_at 仍可能在未来，
// 因此与 loadCurrentQuotaCycle 一样按各额度键最后一次观察确定当前周期。
func markMixedSubscriptionCycles(tx *gorm.DB, provider, authIndex string, changes []dto.QuotaSubscriptionObservation) error {
	latest := tx.Table("quota_cycles AS recent").Select("recent.id").
		Where("recent.provider = quota_cycles.provider AND recent.auth_index = quota_cycles.auth_index AND recent.quota_key = quota_cycles.quota_key").
		Order("recent.last_observed_at DESC, recent.id DESC").Limit(1)
	first := timeutil.FormatSortableStorageTime(changes[0].ObservedAt)
	last := timeutil.FormatSortableStorageTime(changes[len(changes)-1].ObservedAt)
	var open []entities.QuotaCycle
	if err := tx.Select("id, quota_key, window_seconds, reset_at, last_observed_at, subscription_plan").
		Where("provider = ? AND auth_index = ? AND last_observed_at <= ? AND reset_at > ?", provider, authIndex, last, first).
		Where("subscription_plan IS NOT NULL AND subscription_plan_mixed = ?", false).
		Where("id = (?)", latest).Find(&open).Error; err != nil {
		return err
	}
	var mixed []int64
	for _, cycle := range open {
		plan := subscriptionPlanKey(provider, *cycle.SubscriptionPlan)
		for _, change := range changes {
			if plan == change.Plan || cycle.LastObservedAt.After(change.ObservedAt) || !cycle.ResetAt.After(change.ObservedAt) {
				continue
			}
			// 仅缺席的活跃窗口和本次仍在原周期的窗口受影响。新的 reset 有独立快照。
			index := slices.IndexFunc(change.Windows, func(w dto.CodexMainQuotaObservation) bool { return w.QuotaKey == cycle.QuotaKey })
			if index == -1 || quotaCycleMatchesObservation(cycle, change.Windows[index]) {
				mixed = append(mixed, cycle.ID)
				break
			}
		}
	}
	if len(mixed) == 0 {
		return nil
	}
	return tx.Model(&entities.QuotaCycle{}).Where("id IN ?", mixed).Update("subscription_plan_mixed", true).Error
}

// UsageIdentitySubscriptionPlan 只读取本地凭证，兼容 Codex 旧 plan_type。
func UsageIdentitySubscriptionPlan(identity entities.UsageIdentity, provider string) string {
	plan := trimOptionalString(identity.SubscriptionPlan)
	if provider == "codex" && plan == nil {
		plan = identity.PlanType
	}
	if plan == nil {
		return ""
	}
	return subscriptionPlanKey(provider, *plan)
}

// 身份、缓存和周期统一按渠道比较机器值。只有 Codex 的 pro 表示 pro-20x。
func subscriptionPlanKey(provider, plan string) string {
	if provider == "codex" {
		return helper.NormalizeCodexSubscriptionPlan(plan)
	}
	return strings.ToLower(strings.TrimSpace(plan))
}
