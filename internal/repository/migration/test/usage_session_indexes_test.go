package test

import (
	"path/filepath"
	"strings"
	"testing"

	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/migration"
)

func TestUsageSessionIndexesFreshAndUpgrade(t *testing.T) {
	for _, upgrade := range []bool{false, true} {
		t.Run(map[bool]string{false: "fresh", true: "upgrade"}[upgrade], func(t *testing.T) {
			db, err := repository.OpenDatabase(config.Config{SQLitePath: filepath.Join(t.TempDir(), "sessions.db")})
			if err != nil {
				t.Fatal(err)
			}
			defer closeOpenedDatabase(t, db)
			indexes := map[string][]string{
				"idx_usage_events_session_lookup": {"api_group_key", "session_id", "timestamp", "id"},
				"idx_usage_events_session_parent": {"api_group_key", "parent_session_id", "session_id"},
			}
			if upgrade {
				for name := range indexes {
					if err := db.Migrator().DropIndex(&entities.UsageEvent{}, name); err != nil {
						t.Fatal(err)
					}
				}
				if err := db.Exec("DELETE FROM schema_migrations WHERE version = ?", "20261216_usage_session_indexes").Error; err != nil {
					t.Fatal(err)
				}
				if err := migration.Run(db); err != nil {
					t.Fatal(err)
				}
			}
			for name, want := range indexes {
				var columns []struct{ Name string }
				if err := db.Raw("PRAGMA index_info(" + name + ")").Scan(&columns).Error; err != nil {
					t.Fatal(err)
				}
				var got []string
				for _, col := range columns {
					got = append(got, col.Name)
				}
				if strings.Join(got, ",") != strings.Join(want, ",") {
					t.Fatalf("%s columns = %v, want %v", name, got, want)
				}
				if db.Migrator().HasIndex(&entities.UsageEventArchive{}, name) {
					t.Fatalf("unexpected archive index %s", name)
				}
			}
		})
	}
}
