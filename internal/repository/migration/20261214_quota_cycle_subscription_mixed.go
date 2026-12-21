package migration

import (
	"cpa-usage-keeper/internal/entities"

	"gorm.io/gorm"
)

func addQuotaCycleSubscriptionMixedMigration(tx *gorm.DB) error {
	cycle := &entities.QuotaCycle{}
	if tx.Migrator().HasColumn(cycle, "SubscriptionPlanMixed") {
		return nil
	}
	return tx.Migrator().AddColumn(cycle, "SubscriptionPlanMixed")
}
