package repository

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"slices"

	"cpa-usage-keeper/internal/entities"

	"gorm.io/gorm"
)

var ErrCredentialAccessConflict = errors.New("credential access changed")

type CredentialAccess struct {
	IdentityIDs     []int64
	CanViewDetail   bool
	CanRefreshQuota bool
}

// 授权弹窗只需要比较账号是否变化，不回传上游账号 ID。
type CredentialAccount struct {
	Name        string `json:"name"`
	AccountHash string `json:"accountHash,omitempty"`
}

func CredentialAccountSnapshot(row entities.UsageIdentity) CredentialAccount {
	account := CredentialAccount{Name: row.Name}
	if id := trimOptionalString(row.AccountID); id != nil {
		sum := sha256.Sum256([]byte(*id))
		account.AccountHash = hex.EncodeToString(sum[:])
	}
	return account
}

type CredentialAccessSummary struct {
	Count int
	Types []string
}

func nativeKey(db *gorm.DB, keyID int64) (entities.CPAAPIKey, error) {
	var key entities.CPAAPIKey
	err := db.Where("id = ? AND source_type = ? AND is_deleted = ?", keyID, entities.CPAAPIKeySourceNative, false).First(&key).Error
	return key, err
}

// 先限制授权集合再做分页、分组或限额读取；无关联时子查询自然返回空集。
func grantedCredentials(db *gorm.DB, keyID int64) *gorm.DB {
	ids := db.Session(&gorm.Session{NewDB: true}).Model(&entities.CPAAPIKeyIdentity{}).Select("usage_identity_id").Where("cpa_api_key_id = ?", keyID)
	return db.Where("auth_type = ? AND is_deleted = ? AND id IN (?)", entities.UsageIdentityAuthTypeCredential, false, ids)
}

func HasGrantedCredentials(db *gorm.DB, keyID int64) (bool, error) {
	var count int64
	err := grantedCredentials(db, keyID).Model(&entities.UsageIdentity{}).Count(&count).Error
	return count > 0, err
}

// 日聚合与错误事件只存 auth_index；已删除的另一种身份也可能留下历史。
func GrantedCredential(db *gorm.DB, keyID, id int64, requireUniqueIndex bool) (entities.UsageIdentity, error) {
	var file entities.UsageIdentity
	if err := grantedCredentials(db, keyID).Where("id = ?", id).First(&file).Error; err != nil {
		return file, err
	}
	if requireUniqueIndex {
		var count int64
		if err := db.Model(&entities.UsageIdentity{}).Where("identity = ? AND auth_type <> ?", file.Identity, file.AuthType).Count(&count).Error; err != nil {
			return file, err
		}
		if count > 0 {
			return file, ErrCredentialAccessConflict
		}
	}
	return file, nil
}

func GrantedQuotaTargets(db *gorm.DB, keyID int64, indexes []string) ([]entities.UsageIdentity, error) {
	var files []entities.UsageIdentity
	err := grantedCredentials(db, keyID).Where("identity IN ?", indexes).Find(&files).Error
	return files, err
}

func CredentialSummaries(db *gorm.DB) (map[int64]CredentialAccessSummary, error) {
	var rows []struct {
		KeyID int64
		Type  string
		Count int
	}
	err := db.Model(&entities.CPAAPIKeyIdentity{}).Joins("JOIN usage_identities AS u ON u.id = usage_identity_id").
		Where("u.auth_type = ? AND u.is_deleted = ?", entities.UsageIdentityAuthTypeCredential, false).
		Select("cpa_api_key_id AS key_id, u.type, COUNT(*) AS count").Group("cpa_api_key_id, u.type").Order("u.type").Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	result := make(map[int64]CredentialAccessSummary)
	for _, row := range rows {
		v := result[row.KeyID]
		v.Count += row.Count
		v.Types = append(v.Types, row.Type)
		result[row.KeyID] = v
	}
	return result, nil
}

func CredentialOptions(db *gorm.DB) ([]entities.UsageIdentity, error) {
	var rows []entities.UsageIdentity
	err := db.Select("id, name, account_id, alias, type, file_name, disabled").Where("auth_type = ? AND is_deleted = ?", entities.UsageIdentityAuthTypeCredential, false).Order("type, name, id").Find(&rows).Error
	return rows, err
}

func GetCredentialAccess(db *gorm.DB, keyID int64) (CredentialAccess, error) {
	key, err := nativeKey(db, keyID)
	if err != nil {
		return CredentialAccess{}, err
	}
	access := CredentialAccess{CanViewDetail: key.CanViewIdentityDetail, CanRefreshQuota: key.CanRefreshQuota}
	err = grantedCredentials(db, keyID).Model(&entities.UsageIdentity{}).Order("id").Pluck("id", &access.IdentityIDs).Error
	return access, err
}

// 原授权换号时同步已撤权；新增授权还需核对打开弹窗时的账号，避免同索引换号后误授权。
func ReplaceCredentialAccess(db *gorm.DB, keyID int64, expected, next CredentialAccess, accounts map[int64]CredentialAccount) error {
	return db.Transaction(func(tx *gorm.DB) error {
		current, err := GetCredentialAccess(tx, keyID)
		if err != nil {
			return err
		}
		if current.CanViewDetail != expected.CanViewDetail || current.CanRefreshQuota != expected.CanRefreshQuota || !slices.Equal(current.IdentityIDs, expected.IdentityIDs) {
			return ErrCredentialAccessConflict
		}
		const selectBatch = 500
		grants := make([]entities.CPAAPIKeyIdentity, 0, len(next.IdentityIDs))
		for batch := range slices.Chunk(next.IdentityIDs, selectBatch) {
			var rows []entities.UsageIdentity
			if err := tx.Select("id, name, account_id").Where("id IN ? AND auth_type = ? AND is_deleted = ?", batch, entities.UsageIdentityAuthTypeCredential, false).Find(&rows).Error; err != nil {
				return err
			}
			if len(rows) != len(batch) {
				return ErrCredentialAccessConflict
			}
			for _, row := range rows {
				if _, granted := slices.BinarySearch(current.IdentityIDs, row.ID); !granted {
					before, ok := accounts[row.ID]
					after := CredentialAccountSnapshot(row)
					if !ok || accountFieldChanged(before.Name, after.Name) || accountFieldChanged(before.AccountHash, after.AccountHash) {
						return ErrCredentialAccessConflict
					}
				}
				grants = append(grants, entities.CPAAPIKeyIdentity{CPAAPIKeyID: keyID, UsageIdentityID: row.ID})
			}
		}
		files := tx.Model(&entities.UsageIdentity{}).Select("id").Where("auth_type = ?", entities.UsageIdentityAuthTypeCredential)
		if err := tx.Where("cpa_api_key_id = ? AND usage_identity_id IN (?)", keyID, files).Delete(&entities.CPAAPIKeyIdentity{}).Error; err != nil {
			return err
		}
		if len(grants) != 0 {
			if err := tx.CreateInBatches(&grants, insertBatchSize(entities.CPAAPIKeyIdentity{})).Error; err != nil {
				return err
			}
		}
		return tx.Model(&entities.CPAAPIKey{}).Where("id = ?", keyID).UpdateColumns(map[string]any{
			"can_view_identity_detail": len(grants) != 0 && next.CanViewDetail,
			"can_refresh_quota":        len(grants) != 0 && next.CanRefreshQuota,
		}).Error
	})
}

func clearIdentityGrants(tx *gorm.DB, ids []int64) error {
	// 未授权的文件发生变化时，不对 Key 表发起空更新。
	var affected []int64
	if err := tx.Model(&entities.CPAAPIKeyIdentity{}).Where("usage_identity_id IN ?", ids).
		Distinct().Pluck("cpa_api_key_id", &affected).Error; err != nil || len(affected) == 0 {
		return err
	}
	if err := tx.Where("usage_identity_id IN ?", ids).Delete(&entities.CPAAPIKeyIdentity{}).Error; err != nil {
		return err
	}
	// 一份文件可能共享给大量 Key；仅关闭失去最后一份文件的 Key 的开关。
	for batch := range slices.Chunk(affected, 500) {
		remaining := tx.Model(&entities.CPAAPIKeyIdentity{}).Select("1").Where("cpa_api_key_id = cpa_api_keys.id")
		if err := tx.Model(&entities.CPAAPIKey{}).Where("id IN ? AND NOT EXISTS (?)", batch, remaining).UpdateColumns(map[string]any{
			"can_view_identity_detail": false, "can_refresh_quota": false,
		}).Error; err != nil {
			return err
		}
	}
	return nil
}
