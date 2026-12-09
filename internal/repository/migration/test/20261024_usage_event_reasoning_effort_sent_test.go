package test

import (
	"testing"

	"cpa-usage-keeper/internal/repository/migration"
)

const reasoningEffortSentMigrationVersion = "20261024_usage_event_reasoning_effort_sent"

func TestReasoningEffortSentMigrationAddsDefaultedColumnToHotAndArchive(t *testing.T) {
	db := openUnmigratedTestDatabase(t)
	for _, table := range []string{"usage_events", "usage_events_archive"} {
		for _, statement := range []string{
			"CREATE TABLE " + table + " (id INTEGER PRIMARY KEY, reasoning_effort TEXT)",
			"INSERT INTO " + table + " (id, reasoning_effort) VALUES (1, 'medium')",
		} {
			if err := db.Exec(statement).Error; err != nil {
				t.Fatal(err)
			}
		}
	}

	runOnlyMigration(t, db, reasoningEffortSentMigrationVersion)

	for _, table := range []string{"usage_events", "usage_events_archive"} {
		if !db.Migrator().HasColumn(table, "reasoning_effort_sent") {
			t.Fatalf("expected %s.reasoning_effort_sent column", table)
		}
		var row struct {
			ReasoningEffort     string
			ReasoningEffortSent string
		}
		if err := db.Table(table).Take(&row).Error; err != nil {
			t.Fatal(err)
		}
		if row.ReasoningEffort != "medium" || row.ReasoningEffortSent != "" {
			t.Fatalf("migration changed historical effort evidence in %s: %+v", table, row)
		}
		if err := db.Table(table).Where("id = 1").Update("reasoning_effort_sent", "high").Error; err != nil {
			t.Fatal(err)
		}
	}

	if err := db.Table("schema_migrations").Where("version = ?", reasoningEffortSentMigrationVersion).Delete(nil).Error; err != nil {
		t.Fatal(err)
	}
	if err := migration.Run(db); err != nil {
		t.Fatalf("rerun migration: %v", err)
	}
	for _, table := range []string{"usage_events", "usage_events_archive"} {
		var sent string
		if err := db.Table(table).Where("id = 1").Pluck("reasoning_effort_sent", &sent).Error; err != nil {
			t.Fatal(err)
		}
		if sent != "high" {
			t.Fatalf("rerun lost recorded sent effort in %s: %q", table, sent)
		}
	}
}

func TestReasoningEffortSentMigrationSkipsMissingTables(t *testing.T) {
	db := openUnmigratedTestDatabase(t)
	runOnlyMigration(t, db, reasoningEffortSentMigrationVersion)
	for _, table := range []string{"usage_events", "usage_events_archive"} {
		if db.Migrator().HasTable(table) {
			t.Fatalf("migration unexpectedly created %s", table)
		}
	}
}
