package migration

import (
	"fmt"

	"cpa-usage-keeper/internal/entities"

	"gorm.io/gorm"
)

func addSubscriptionQuotaFieldsMigration(tx *gorm.DB) error {
	for _, entry := range []struct {
		model  any
		fields []string
	}{
		{&entities.UsageIdentity{}, []string{"SubscriptionPlan", "SubscriptionTierID", "SubscriptionTierName"}},
		{&entities.QuotaCycle{}, []string{"SubscriptionPlan"}},
	} {
		for _, field := range entry.fields {
			if tx.Migrator().HasColumn(entry.model, field) {
				continue
			}
			if err := tx.Migrator().AddColumn(entry.model, field); err != nil {
				return fmt.Errorf("add %T.%s column: %w", entry.model, field, err)
			}
		}
	}
	return nil
}
