package migration

import (
	"fmt"

	"cpa-usage-keeper/internal/entities"
	"gorm.io/gorm"
)

func addTieredCacheWritePricingMigration(tx *gorm.DB) error {
	model := &entities.ModelPriceSetting{}
	if !tx.Migrator().HasTable(model) {
		return nil
	}
	for _, column := range []struct{ name, field string }{
		{"cache_creation_long_price_per1_m", "CacheWriteLongPricePer1M"},
		{"cache_write_default_tier", "CacheWriteDefaultTier"},
	} {
		if !tx.Migrator().HasColumn(model, column.name) {
			if err := tx.Migrator().AddColumn(model, column.field); err != nil {
				return fmt.Errorf("add model_price_settings.%s: %w", column.name, err)
			}
		}
	}
	// 仅初始化存量 Claude 默认档位为 short；存量 OpenAI 保持 NULL（关闭分层），不推导长档单价。
	return tx.Model(model).Where("pricing_style = ? AND cache_write_default_tier IS NULL", entities.ModelPricingStyleClaude).
		UpdateColumn("cache_write_default_tier", entities.CacheWriteTierShort).Error
}
