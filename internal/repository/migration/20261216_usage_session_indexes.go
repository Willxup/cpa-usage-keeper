package migration

import (
	"fmt"

	"cpa-usage-keeper/internal/entities"
	"gorm.io/gorm"
)

// 两个索引分别支持同调用方的成员读取和逐层后代查询；时间选根沿用既有索引。
func addUsageSessionIndexesMigration(tx *gorm.DB) error {
	if !tx.Migrator().HasTable(&entities.UsageEvent{}) {
		return nil
	}
	for _, name := range []string{"idx_usage_events_session_lookup", "idx_usage_events_session_parent"} {
		if !tx.Migrator().HasIndex(&entities.UsageEvent{}, name) {
			if err := tx.Migrator().CreateIndex(&entities.UsageEvent{}, name); err != nil {
				return fmt.Errorf("create %s: %w", name, err)
			}
		}
	}
	return nil
}
