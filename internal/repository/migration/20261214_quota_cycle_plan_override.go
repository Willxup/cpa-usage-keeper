package migration

import (
	"cpa-usage-keeper/internal/entities"

	"gorm.io/gorm"
)

// 不回填历史周期。NULL 表示使用采样时记录的套餐。
func addQuotaCyclePlanOverrideMigration(tx *gorm.DB) error {
	cycle := &entities.QuotaCycle{}
	if tx.Migrator().HasColumn(cycle, "SubscriptionPlanOverride") {
		return nil
	}
	return tx.Migrator().AddColumn(cycle, "SubscriptionPlanOverride")
}
