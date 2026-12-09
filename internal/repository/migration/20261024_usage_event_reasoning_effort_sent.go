package migration

import (
	"fmt"

	"cpa-usage-keeper/internal/entities"
	"gorm.io/gorm"
)

func addUsageEventReasoningEffortSentMigration(tx *gorm.DB) error {
	// 旧事件没有网关实际下发的推理强度证据，保持空值，不从 reasoning_effort 推断回填。
	for _, table := range []struct {
		model any
		name  string
	}{
		{model: &entities.UsageEvent{}, name: "usage_events"},
		{model: &entities.UsageEventArchive{}, name: "usage_events_archive"},
	} {
		if !tx.Migrator().HasTable(table.model) || tx.Migrator().HasColumn(table.model, "reasoning_effort_sent") {
			continue
		}
		if err := tx.Migrator().AddColumn(table.model, "ReasoningEffortSent"); err != nil {
			return fmt.Errorf("add %s.reasoning_effort_sent column: %w", table.name, err)
		}
	}
	return nil
}
