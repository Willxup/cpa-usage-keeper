package service

import "cpa-usage-keeper/internal/entities"

// SubscriptionBillingOf 从身份实体还原订阅计费信息；只有认证文件且必需列齐全时才视为已设置。
func SubscriptionBillingOf(item entities.UsageIdentity) (SubscriptionBilling, bool) {
	if item.AuthType != entities.UsageIdentityAuthTypeCredential ||
		item.SubscriptionBillingAutoRenew == nil ||
		item.SubscriptionBillingInterval == nil ||
		item.SubscriptionBillingIntervalCount == nil ||
		item.SubscriptionBillingAnchorDay == nil ||
		item.SubscriptionBillingPeriodEnd == nil {
		return SubscriptionBilling{}, false
	}
	billing := SubscriptionBilling{
		AutoRenew:     *item.SubscriptionBillingAutoRenew,
		Interval:      SubscriptionBillingInterval(*item.SubscriptionBillingInterval),
		IntervalCount: *item.SubscriptionBillingIntervalCount,
		AnchorDay:     *item.SubscriptionBillingAnchorDay,
		PeriodEnd:     *item.SubscriptionBillingPeriodEnd,
		LastRenewedAt: item.SubscriptionBillingLastRenewedAt,
	}
	if item.SubscriptionBillingLastRenewedBy != nil {
		renewedBy := SubscriptionRenewedBy(*item.SubscriptionBillingLastRenewedBy)
		billing.LastRenewedBy = &renewedBy
	}
	return billing, true
}
