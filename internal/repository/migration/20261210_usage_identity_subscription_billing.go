package migration

import (
	"fmt"

	"cpa-usage-keeper/internal/entities"
	"gorm.io/gorm"
)

func addUsageIdentitySubscriptionBillingMigration(tx *gorm.DB) error {
	if !tx.Migrator().HasTable(&entities.UsageIdentity{}) {
		return nil
	}
	// 只增 nullable 列；旧身份保持“未设置订阅信息”，不改写已有行。
	for _, field := range []string{
		"SubscriptionBillingAutoRenew",
		"SubscriptionBillingInterval",
		"SubscriptionBillingIntervalCount",
		"SubscriptionBillingAnchorDay",
		"SubscriptionBillingPeriodEnd",
		"SubscriptionBillingLastRenewedAt",
		"SubscriptionBillingLastRenewedBy",
	} {
		if tx.Migrator().HasColumn(&entities.UsageIdentity{}, field) {
			continue
		}
		if err := tx.Migrator().AddColumn(&entities.UsageIdentity{}, field); err != nil {
			return fmt.Errorf("add usage identity subscription billing field %s: %w", field, err)
		}
	}
	return nil
}
