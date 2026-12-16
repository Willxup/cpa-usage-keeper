package test

import (
	"testing"

	"cpa-usage-keeper/internal/repository/migration"
)

func TestTieredCacheWritePricingMigrationAddsNullableColumns(t *testing.T) {
	const version = "20261208_tiered_cache_write_pricing"
	db := openUnmigratedTestDatabase(t)
	if err := db.Exec(`CREATE TABLE model_price_settings (id INTEGER PRIMARY KEY, pricing_style TEXT, cache_creation_price_per1_m REAL)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO model_price_settings VALUES (1, 'claude', 3.75), (2, 'openai', 5)`).Error; err != nil {
		t.Fatal(err)
	}
	runOnlyMigration(t, db, version)
	columns, err := db.Migrator().ColumnTypes("model_price_settings")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"cache_creation_long_price_per1_m", "cache_write_default_tier"} {
		found := false
		for _, column := range columns {
			if column.Name() == name {
				found = true
				if nullable, ok := column.Nullable(); !ok || !nullable {
					t.Fatalf("%s is not nullable", name)
				}
				if value, ok := column.DefaultValue(); ok {
					t.Fatalf("%s has default %q", name, value)
				}
			}
		}
		if !found {
			t.Fatalf("missing %s", name)
		}
	}
	var rows []struct {
		Style string   `gorm:"column:pricing_style"`
		Price float64  `gorm:"column:cache_creation_price_per1_m"`
		Long  *float64 `gorm:"column:cache_creation_long_price_per1_m"`
		Tier  *string  `gorm:"column:cache_write_default_tier"`
	}
	if err := db.Table("model_price_settings").Order("id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0].Price != 3.75 || rows[0].Long != nil || rows[0].Tier == nil || *rows[0].Tier != "short" || rows[1].Price != 5 || rows[1].Long != nil || rows[1].Tier != nil {
		t.Fatalf("unexpected rows: %+v", rows)
	}
}

func TestTieredCacheWritePricingMigrationPreservesPricesAndSelections(t *testing.T) {
	const version = "20261208_tiered_cache_write_pricing"
	db := openUnmigratedTestDatabase(t)
	for _, query := range []string{
		`CREATE TABLE model_price_settings (id INTEGER PRIMARY KEY, pricing_style TEXT, cache_creation_price_per1_m REAL, cache_creation_long_price_per1_m REAL, cache_write_default_tier TEXT)`,
		`INSERT INTO model_price_settings VALUES (1, 'claude', 3.75, NULL, NULL), (2, 'claude', 2, 4, 'long'), (3, 'openai', 5, NULL, NULL), (4, 'openai', 2.5, 5, 'long')`,
	} {
		if err := db.Exec(query).Error; err != nil {
			t.Fatal(err)
		}
	}
	runOnlyMigration(t, db, version)
	for attempt := 0; attempt < 2; attempt++ {
		var rows []struct {
			ID    int
			Price float64  `gorm:"column:cache_creation_price_per1_m"`
			Long  *float64 `gorm:"column:cache_creation_long_price_per1_m"`
			Tier  *string  `gorm:"column:cache_write_default_tier"`
		}
		if err := db.Table("model_price_settings").Order("id").Find(&rows).Error; err != nil {
			t.Fatal(err)
		}
		if len(rows) != 4 || rows[0].Price != 3.75 || rows[0].Long != nil || rows[0].Tier == nil || *rows[0].Tier != "short" ||
			rows[1].Price != 2 || rows[1].Long == nil || *rows[1].Long != 4 || rows[1].Tier == nil || *rows[1].Tier != "long" ||
			rows[2].Price != 5 || rows[2].Long != nil || rows[2].Tier != nil ||
			rows[3].Price != 2.5 || rows[3].Long == nil || *rows[3].Long != 5 || rows[3].Tier == nil || *rows[3].Tier != "long" {
			t.Fatalf("unexpected migrated pricing: %+v", rows)
		}
		if err := db.Table("schema_migrations").Where("version = ?", version).Delete(nil).Error; err != nil {
			t.Fatal(err)
		}
		if err := migration.Run(db); err != nil {
			t.Fatal(err)
		}
	}
}
