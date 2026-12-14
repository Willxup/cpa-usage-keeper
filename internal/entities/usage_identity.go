package entities

import "time"

// UsageIdentityAuthType 表示 usage identity 的来源类型。
type UsageIdentityAuthType int

const (
	UsageIdentityAuthTypeCredential UsageIdentityAuthType = 1
	UsageIdentityAuthTypeAIProvider UsageIdentityAuthType = 2
)

// UsageIdentity 是从 CPA credentials 和 provider config 同步出的 usage source 身份实体。
type UsageIdentity struct {
	ID            int64  `gorm:"primaryKey;index:idx_usage_identities_auth_type_name_id,priority:3"`
	Name          string `gorm:"index:idx_usage_identities_auth_type_name_id,priority:2"`
	Alias         *string
	AuthType      UsageIdentityAuthType `gorm:"uniqueIndex:uniq_usage_identities_type_identity;index:idx_usage_identities_auth_type_name_id,priority:1;index:idx_usage_identities_auth_type_type,priority:1"`
	AuthTypeName  string
	Identity      string `gorm:"uniqueIndex:uniq_usage_identities_type_identity"`
	Type          string `gorm:"column:type;index:idx_usage_identities_auth_type_type,priority:2"`
	Provider      string
	QuotaPluginID *string
	LookupKey     string
	Prefix        string
	BaseURL       string
	FileName      *string
	FilePath      *string
	Priority      *int
	Disabled      *bool
	Note          *string
	AccountID     *string
	ProjectID     *string
	XAIUserID     *string

	SIWCBindSupported *bool      `gorm:"column:siwc_bind_supported"`
	SIWCBound         *bool      `gorm:"column:siwc_bound"`
	UseSIWC           *bool      `gorm:"column:use_siwc"`
	SIWCStatus        *string    `gorm:"column:siwc_status"`
	SIWCExpiresAt     *time.Time `gorm:"column:siwc_expires_at;serializer:storageTime"`

	ActiveStart          *time.Time `gorm:"serializer:storageTime"`
	ActiveUntil          *time.Time `gorm:"serializer:storageTime"`
	PlanType             *string
	SubscriptionPlan     *string
	SubscriptionTierID   *string
	SubscriptionTierName *string

	// 用户在 Keeper 本地维护的订阅计费信息，与服务商上报的套餐档位分开；CPA 同步不写这些列。
	// 到期列使用可排序 UTC 文本，排序和自动续订顺延可以直接按 TEXT 比较。
	SubscriptionBillingAutoRenew     *bool      `gorm:"column:subscription_billing_auto_renew"`
	SubscriptionBillingInterval      *string    `gorm:"column:subscription_billing_interval"`
	SubscriptionBillingIntervalCount *int       `gorm:"column:subscription_billing_interval_count"`
	SubscriptionBillingAnchorDay     *int       `gorm:"column:subscription_billing_anchor_day"`
	SubscriptionBillingPeriodEnd     *time.Time `gorm:"column:subscription_billing_period_end;serializer:sortableTime"`
	SubscriptionBillingLastRenewedAt *time.Time `gorm:"column:subscription_billing_last_renewed_at;serializer:storageTime"`
	SubscriptionBillingLastRenewedBy *string    `gorm:"column:subscription_billing_last_renewed_by"`

	TotalRequests   int64
	SuccessCount    int64
	FailureCount    int64
	InputTokens     int64
	OutputTokens    int64
	ReasoningTokens int64
	CachedTokens    int64
	CacheReadTokens int64 `gorm:"not null;default:0"`
	TotalTokens     int64

	// 重置只保存累计快照；增量聚合继续维护上方唯一一套终身计数。
	StatsResetAt         *time.Time `gorm:"serializer:storageTime"`
	ResetTotalRequests   int64      `gorm:"not null;default:0"`
	ResetSuccessCount    int64      `gorm:"not null;default:0"`
	ResetFailureCount    int64      `gorm:"not null;default:0"`
	ResetInputTokens     int64      `gorm:"not null;default:0"`
	ResetCacheReadTokens int64      `gorm:"not null;default:0"`
	ResetTotalTokens     int64      `gorm:"not null;default:0"`

	LastAggregatedUsageEventID int64
	FirstUsedAt                *time.Time `gorm:"serializer:storageTime"`
	LastUsedAt                 *time.Time `gorm:"serializer:storageTime"`
	StatsUpdatedAt             *time.Time `gorm:"serializer:storageTime"`

	IsDeleted bool
	CreatedAt time.Time  `gorm:"serializer:storageTime"`
	UpdatedAt time.Time  `gorm:"serializer:storageTime"`
	DeletedAt *time.Time `gorm:"serializer:storageTime"`
}
