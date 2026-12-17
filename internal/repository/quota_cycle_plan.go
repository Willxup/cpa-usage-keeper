package repository

import (
	"context"
	"errors"
	"slices"
	"strings"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository/dto"

	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

var ErrInvalidQuotaCyclePlan = errors.New("invalid quota cycle plan")

// 历史展示和订阅估值共用相同的套餐来源。撤销人工指定后仍可使用原始快照。
func quotaCyclePlan(cycle entities.QuotaCycle) dto.QuotaCyclePlan {
	result := dto.QuotaCyclePlan{Mixed: cycle.SubscriptionPlanMixed}
	if cycle.SubscriptionPlan != nil {
		// 旧周期可能保留上游别名；只规范化读出的值，不回写原始快照。
		if plan := subscriptionPlanKey(cycle.Provider, *cycle.SubscriptionPlan); plan != "" {
			result.Automatic = &plan
		}
	}
	if cycle.SubscriptionPlanOverride != nil {
		result.Plan = cycle.SubscriptionPlanOverride
		result.Overridden = true
	} else if !result.Mixed {
		result.Plan = result.Automatic
	}
	return result
}

// SetQuotaCyclePlan 在同一个写事务里核对活跃凭证与周期归属。nil 清除人工值。
func SetQuotaCyclePlan(ctx context.Context, db *gorm.DB, authIndex string, cycleID int64, plan *string) (dto.QuotaCyclePlan, error) {
	authIndex = strings.TrimSpace(authIndex)
	if authIndex == "" || cycleID <= 0 {
		return dto.QuotaCyclePlan{}, ErrInvalidQuotaCyclePlan
	}
	var cycle entities.QuotaCycle
	err := db.WithContext(ctx).Clauses(dbresolver.Write).Transaction(func(tx *gorm.DB) error {
		identity, err := GetActiveCredentialUsageIdentityByAuthIndex(ctx, tx, authIndex)
		if err != nil {
			return err
		}
		spec, ok := dto.LookupQuotaHistoryProvider(identity.Type)
		if !ok || len(spec.SubscriptionPlanOptions) == 0 || (plan != nil && !slices.Contains(spec.SubscriptionPlanOptions, *plan)) {
			return ErrInvalidQuotaCyclePlan
		}
		if err := tx.Select("id, provider, subscription_plan, subscription_plan_mixed").
			Where("id = ? AND provider = ? AND auth_index = ? AND quota_key IN ?", cycleID, spec.Provider, authIndex, dto.AllowedQuotaKeys(spec.Provider)).
			Take(&cycle).Error; err != nil {
			return err
		}
		// 只写这一列，不触碰采样时间、边界版本和费用重算状态。
		cycle.SubscriptionPlanOverride = plan
		return tx.Model(&cycle).UpdateColumn("subscription_plan_override", plan).Error
	})
	if err != nil {
		return dto.QuotaCyclePlan{}, err
	}
	return quotaCyclePlan(cycle), nil
}
