package test

import (
	"testing"

	"cpa-usage-keeper/internal/repository/migration"
)

func TestUsageIdentitySubscriptionBillingMigrationPreservesLegacyRows(t *testing.T) {
	db := openUnmigratedTestDatabase(t)
	for _, statement := range []string{
		`CREATE TABLE usage_identities (id INTEGER PRIMARY KEY, identity TEXT, alias TEXT, total_requests INTEGER)`,
		`INSERT INTO usage_identities VALUES (1, 'auth-1', 'local alias', 42)`,
		`CREATE TRIGGER guard_identity BEFORE UPDATE ON usage_identities BEGIN SELECT RAISE(ABORT, 'legacy row rewrite'); END`,
	} {
		if err := db.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
	const version = "20261210_usage_identity_subscription_billing"
	runOnlyMigration(t, db, version)
	var count int64
	if err := db.Raw(`SELECT count(*) FROM usage_identities WHERE id = 1 AND identity = 'auth-1' AND alias = 'local alias' AND total_requests = 42
		AND subscription_billing_auto_renew IS NULL AND subscription_billing_interval IS NULL AND subscription_billing_interval_count IS NULL
		AND subscription_billing_anchor_day IS NULL AND subscription_billing_period_end IS NULL
		AND subscription_billing_last_renewed_at IS NULL AND subscription_billing_last_renewed_by IS NULL`).Scan(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatal("legacy values changed or subscription billing fields did not default to NULL")
	}
	// 删除版本记录后重跑，已存在的列必须被跳过。
	if err := db.Exec("DELETE FROM schema_migrations WHERE version = ?", version).Error; err != nil {
		t.Fatal(err)
	}
	if err := migration.Run(db); err != nil {
		t.Fatalf("rerun migration: %v", err)
	}
}
