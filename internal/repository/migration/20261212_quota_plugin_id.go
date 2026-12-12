package migration

import (
	"cpa-usage-keeper/internal/entities"

	"gorm.io/gorm"
)

// 旧凭证在下一次元数据同步时获得插件能力，不从 provider 反推。
func addQuotaPluginIDMigration(tx *gorm.DB) error {
	identity := &entities.UsageIdentity{}
	if tx.Migrator().HasColumn(identity, "QuotaPluginID") {
		return nil
	}
	return tx.Migrator().AddColumn(identity, "QuotaPluginID")
}
