package entities

// CPAAPIKeyIdentity 的关联行即授权；不以文件名或展示名作为身份。
type CPAAPIKeyIdentity struct {
	CPAAPIKeyID     int64 `gorm:"column:cpa_api_key_id;primaryKey;not null;autoIncrement:false"`
	UsageIdentityID int64 `gorm:"primaryKey;not null;autoIncrement:false;index"`
}

func (CPAAPIKeyIdentity) TableName() string { return "cpa_api_key_identities" }
