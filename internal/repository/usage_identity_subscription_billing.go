package repository

import (
	"context"
	"errors"
	"fmt"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
)

// ErrUsageIdentitySubscriptionBillingConflict 表示条件写时到期时间已被其他请求改动。
var ErrUsageIdentitySubscriptionBillingConflict = errors.New("usage identity subscription billing changed")

// UsageIdentitySubscriptionBillingColumns 是 subscription_billing_* 七列的完整取值。
type UsageIdentitySubscriptionBillingColumns struct {
	AutoRenew     bool
	Interval      string
	IntervalCount int
	AnchorDay     int
	PeriodEnd     time.Time
	LastRenewedAt *time.Time
	LastRenewedBy *string
}

// SetUsageIdentitySubscriptionBilling 整体写入或清空（values 为 nil）一个未删除认证文件的订阅计费信息。
// expectedPeriodEnd 非 nil 时只在当前到期时间与之相同才写入，用于续订、撤销和自动顺延的并发保护。
func SetUsageIdentitySubscriptionBilling(ctx context.Context, db *gorm.DB, id int64, values *UsageIdentitySubscriptionBillingColumns, expectedPeriodEnd *time.Time) error {
	if db == nil {
		return fmt.Errorf("database is nil")
	}
	fields := map[string]any{
		"subscription_billing_auto_renew":      nil,
		"subscription_billing_interval":        nil,
		"subscription_billing_interval_count":  nil,
		"subscription_billing_anchor_day":      nil,
		"subscription_billing_period_end":      nil,
		"subscription_billing_last_renewed_at": nil,
		"subscription_billing_last_renewed_by": nil,
	}
	if values != nil {
		// map 更新不会经过字段 serializer，时间列按各自的存储格式手动编码。
		fields["subscription_billing_auto_renew"] = values.AutoRenew
		fields["subscription_billing_interval"] = values.Interval
		fields["subscription_billing_interval_count"] = values.IntervalCount
		fields["subscription_billing_anchor_day"] = values.AnchorDay
		fields["subscription_billing_period_end"] = timeutil.FormatSortableStorageTime(values.PeriodEnd)
		fields["subscription_billing_last_renewed_at"] = formatStorageTimePtr(values.LastRenewedAt)
		fields["subscription_billing_last_renewed_by"] = values.LastRenewedBy
	}
	query := db.WithContext(ctx).
		Model(&entities.UsageIdentity{}).
		Where("id = ? AND auth_type = ? AND is_deleted = ?", id, entities.UsageIdentityAuthTypeCredential, false)
	if expectedPeriodEnd != nil {
		query = query.Where("subscription_billing_period_end = ?", timeutil.FormatSortableStorageTime(*expectedPeriodEnd))
	}
	result := query.UpdateColumns(fields)
	if result.Error != nil {
		return fmt.Errorf("update usage identity subscription billing: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		if expectedPeriodEnd != nil {
			return ErrUsageIdentitySubscriptionBillingConflict
		}
		return gorm.ErrRecordNotFound
	}
	return nil
}

// ListDueAutoRenewSubscriptionBillings 读取到期时间已到 now 的自动续订认证文件，供读取前顺延。
func ListDueAutoRenewSubscriptionBillings(ctx context.Context, db *gorm.DB, now time.Time) ([]entities.UsageIdentity, error) {
	if db == nil {
		return nil, fmt.Errorf("database is nil")
	}
	var identities []entities.UsageIdentity
	// 到期列是固定宽度 UTC 文本，与同格式的 now 直接按 TEXT 比较即可得到 instant 顺序。
	if err := db.WithContext(ctx).
		Select(usageIdentityReadColumns).
		Where("auth_type = ? AND is_deleted = ? AND subscription_billing_auto_renew = ? AND subscription_billing_period_end <= ?",
			entities.UsageIdentityAuthTypeCredential, false, true, timeutil.FormatSortableStorageTime(now)).
		Order("id ASC").
		Find(&identities).Error; err != nil {
		return nil, fmt.Errorf("list due auto-renew subscription billings: %w", err)
	}
	return identities, nil
}
