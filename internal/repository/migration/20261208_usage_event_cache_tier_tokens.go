package migration

import (
	"fmt"

	"cpa-usage-keeper/internal/entities"
	"gorm.io/gorm"
)

func addUsageEventCacheTierTokensMigration(tx *gorm.DB) error {
	// 只增可空列，既不推断历史分档，也不触及历史金额。
	for _, table := range []struct {
		model any
		name  string
	}{
		{&entities.UsageEvent{}, "usage_events"},
		{&entities.UsageEventArchive{}, "usage_events_archive"},
	} {
		if !tx.Migrator().HasTable(table.model) {
			continue
		}
		for _, column := range []struct{ name, field string }{
			{"cache_creation_short_tokens", "CacheCreationShortTokens"},
			{"cache_creation_long_tokens", "CacheCreationLongTokens"},
		} {
			if tx.Migrator().HasColumn(table.model, column.name) {
				continue
			}
			if err := tx.Migrator().AddColumn(table.model, column.field); err != nil {
				return fmt.Errorf("add %s.%s column: %w", table.name, column.name, err)
			}
		}
	}
	return nil
}
