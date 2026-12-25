package migration

import (
	"cpa-usage-keeper/internal/entities"

	"gorm.io/gorm"
)

func addKeyCredentialPermissions(tx *gorm.DB) error {
	key := &entities.CPAAPIKey{}
	for _, field := range []string{"CanViewIdentityDetail", "CanRefreshQuota"} {
		if !tx.Migrator().HasColumn(key, field) {
			if err := tx.Migrator().AddColumn(key, field); err != nil {
				return err
			}
		}
	}
	return nil
}
