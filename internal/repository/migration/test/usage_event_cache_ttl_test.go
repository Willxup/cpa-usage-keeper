package test

import (
	"testing"

	"cpa-usage-keeper/internal/repository/migration"
)

func TestUsageEventCacheTierMigrationKeepsHistoricalValues(t *testing.T) {
	const version = "20261208_usage_event_cache_tier_tokens"
	db := openUnmigratedTestDatabase(t)
	for _, table := range []string{"usage_events", "usage_events_archive"} {
		for _, statement := range []string{
			"CREATE TABLE " + table + " (id INTEGER PRIMARY KEY, cost_usd REAL, cost_available NUMERIC)",
			"INSERT INTO " + table + " VALUES (1, 1.25, 1)",
			"CREATE TRIGGER guard_" + table + " BEFORE UPDATE ON " + table + " BEGIN SELECT RAISE(ABORT, 'do not rewrite history'); END",
		} {
			if err := db.Exec(statement).Error; err != nil {
				t.Fatalf("seed %s: %v", table, err)
			}
		}
	}
	runOnlyMigration(t, db, version)
	for _, table := range []string{"usage_events", "usage_events_archive"} {
		var row struct {
			CostUSD               *float64
			CostAvailable         *bool
			CacheCreationShortTokens *int64 `gorm:"column:cache_creation_short_tokens"`
			CacheCreationLongTokens  *int64 `gorm:"column:cache_creation_long_tokens"`
		}
		if err := db.Table(table).Take(&row).Error; err != nil {
			t.Fatal(err)
		}
		if row.CostUSD == nil || *row.CostUSD != 1.25 || row.CostAvailable == nil || !*row.CostAvailable || row.CacheCreationShortTokens != nil || row.CacheCreationLongTokens != nil {
			t.Fatalf("%s row changed: %+v", table, row)
		}
	}
	if err := db.Table("schema_migrations").Where("version = ?", version).Delete(nil).Error; err != nil {
		t.Fatal(err)
	}
	if err := migration.Run(db); err != nil {
		t.Fatalf("rerun migration: %v", err)
	}
}
