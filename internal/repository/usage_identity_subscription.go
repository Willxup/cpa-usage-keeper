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

// UpdateUsageIdentitySubscription 只保存主动查询的套餐，换档时一并处理未上报的活跃窗口。
func UpdateUsageIdentitySubscription(ctx context.Context, db *gorm.DB, identity entities.UsageIdentity, subscription dto.SubscriptionInfo, observedAt time.Time, windows []dto.CodexMainQuotaObservation) error {
	provider := subscription.Provider
	return db.WithContext(ctx).Clauses(dbresolver.Write).Transaction(func(tx *gorm.DB) error {
		query := tx.Model(&entities.UsageIdentity{}).
			Where("id = ? AND auth_type = ? AND identity = ? AND LOWER(TRIM(type)) = ? AND is_deleted = ?", identity.ID, entities.UsageIdentityAuthTypeCredential, identity.Identity, provider, false)
		if provider == "codex" && trimOptionalString(identity.AccountID) != nil {
			query = query.Where("account_id = ?", *identity.AccountID)
		}
		result := query.Updates(map[string]any{
			"subscription_plan":      subscription.Plan,
			"subscription_tier_id":   trimOptionalString(&subscription.TierID),
			"subscription_tier_name": trimOptionalString(&subscription.TierName),
		})
		if result.Error != nil || result.RowsAffected == 0 || !slices.Contains(subscriptionQuotaProviders, provider) {
			return result.Error
		}
		if old := UsageIdentitySubscriptionPlan(identity, provider); old == "" || old == subscription.Plan {
			return nil
		}
		return markMixedSubscriptionCycles(tx, identity.Identity, subscription, observedAt, windows)
	})
}

// 提前重置后旧周期的 reset_at 仍可能在未来，按各额度键最后一次观察确定当前周期。
func markMixedSubscriptionCycles(tx *gorm.DB, authIndex string, subscription dto.SubscriptionInfo, observedAt time.Time, windows []dto.CodexMainQuotaObservation) error {
	latest := tx.Table("quota_cycles AS recent").Select("recent.id").
		Where("recent.provider = quota_cycles.provider AND recent.auth_index = quota_cycles.auth_index AND recent.quota_key = quota_cycles.quota_key").
		Order("recent.last_observed_at DESC, recent.id DESC").Limit(1)
	at := timeutil.FormatSortableStorageTime(observedAt)
	var open []entities.QuotaCycle
	if err := tx.Select("id, quota_key, window_seconds, reset_at, subscription_plan").
		Where("provider = ? AND auth_index = ? AND last_observed_at <= ? AND reset_at > ?", subscription.Provider, authIndex, at, at).
		Where("subscription_plan IS NOT NULL AND subscription_plan_mixed = ?", false).
		Where("id = (?)", latest).Find(&open).Error; err != nil {
		return err
	}
	var mixed []int64
	for _, cycle := range open {
		if subscriptionPlanKey(subscription.Provider, *cycle.SubscriptionPlan) == subscription.Plan {
			continue
		}
		// 仅缺席的活跃窗口和本次仍在原周期的窗口受影响。新的 reset 有独立快照。
		index := slices.IndexFunc(windows, func(w dto.CodexMainQuotaObservation) bool { return w.QuotaKey == cycle.QuotaKey })
		if index == -1 || quotaCycleMatchesObservation(cycle, windows[index]) {
			mixed = append(mixed, cycle.ID)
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
