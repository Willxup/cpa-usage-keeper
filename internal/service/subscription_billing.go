package service

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// SubscriptionBillingInterval 是用户手动维护的订阅计费周期单位，命名参照 Stripe 的 recurring interval。
type SubscriptionBillingInterval string

const (
	SubscriptionBillingIntervalDay   SubscriptionBillingInterval = "day"
	SubscriptionBillingIntervalMonth SubscriptionBillingInterval = "month"
	SubscriptionBillingIntervalYear  SubscriptionBillingInterval = "year"
)

// SubscriptionRenewedBy 记录最近一次把本期到期时间往后推的来源。
type SubscriptionRenewedBy string

const (
	SubscriptionRenewedByManual SubscriptionRenewedBy = "manual"
	SubscriptionRenewedByAuto   SubscriptionRenewedBy = "auto"
)

// SubscriptionBillingPeriodEndLayout 是写接口接受的项目时区墙钟时间格式。
const SubscriptionBillingPeriodEndLayout = "2006-01-02 15:04:05"

const (
	subscriptionBillingRemindWindowCap   = 7 * 24 * time.Hour
	subscriptionBillingRemindWindowRatio = 0.3
	subscriptionBillingUrgentWindowCap   = 3 * 24 * time.Hour
)

var ErrInvalidSubscriptionBilling = errors.New("invalid subscription billing")

// SubscriptionBilling 是凭证本地维护的订阅计费信息；时间都应位于项目时区，周期加法按该时区的墙钟时间计算。
type SubscriptionBilling struct {
	AutoRenew     bool
	Interval      SubscriptionBillingInterval
	IntervalCount int
	// AnchorDay 记住设定到期日的日号，月/年周期遇到短月时先截断，之后再回到原日号，避免 31 日逐月漂移成 28 日。
	AnchorDay     int
	PeriodEnd     time.Time
	LastRenewedAt *time.Time
	LastRenewedBy *SubscriptionRenewedBy
}

// SubscriptionBillingWindows 是展示层使用的派生时间点，读取时计算，不落库。
type SubscriptionBillingWindows struct {
	PeriodStart time.Time
	RemindAt    time.Time
	UrgentAt    time.Time
}

// ValidateSubscriptionBillingCycle 校验周期单位和数量；上限只防止误输入造成跨世纪的到期时间。
func ValidateSubscriptionBillingCycle(interval SubscriptionBillingInterval, count int) error {
	maxCount := 0
	switch interval {
	case SubscriptionBillingIntervalDay:
		maxCount = 3650
	case SubscriptionBillingIntervalMonth:
		maxCount = 120
	case SubscriptionBillingIntervalYear:
		maxCount = 10
	default:
		return fmt.Errorf("%w: interval must be day, month or year", ErrInvalidSubscriptionBilling)
	}
	if count < 1 || count > maxCount {
		return fmt.Errorf("%w: interval_count must be between 1 and %d for %s", ErrInvalidSubscriptionBilling, maxCount, interval)
	}
	return nil
}

// ParseSubscriptionBillingPeriodEnd 按项目时区解析 `YYYY-MM-DD HH:mm:ss`，避免浏览器时区参与换算。
func ParseSubscriptionBillingPeriodEnd(value string) (time.Time, error) {
	parsed, err := time.ParseInLocation(SubscriptionBillingPeriodEndLayout, strings.TrimSpace(value), time.Local)
	if err != nil {
		return time.Time{}, fmt.Errorf("%w: current_period_end must use YYYY-MM-DD HH:mm:ss", ErrInvalidSubscriptionBilling)
	}
	return parsed, nil
}

// NewSubscriptionBilling 由用户设定的到期时间建立计费信息，锚点日取到期日的日号。
func NewSubscriptionBilling(autoRenew bool, interval SubscriptionBillingInterval, count int, periodEnd time.Time) (SubscriptionBilling, error) {
	if err := ValidateSubscriptionBillingCycle(interval, count); err != nil {
		return SubscriptionBilling{}, err
	}
	return SubscriptionBilling{
		AutoRenew:     autoRenew,
		Interval:      interval,
		IntervalCount: count,
		AnchorDay:     periodEnd.Day(),
		PeriodEnd:     periodEnd,
	}, nil
}

// AddSubscriptionBillingCycles 在 value 所在时区内按墙钟时间加减 cycles 个周期。
func AddSubscriptionBillingCycles(value time.Time, interval SubscriptionBillingInterval, count int, anchorDay int, cycles int) time.Time {
	if interval == SubscriptionBillingIntervalDay {
		// 日周期用日历加法，夏令时切换时保持钟面时刻，而不是固定 24 小时。
		return value.AddDate(0, 0, count*cycles)
	}
	months := count * cycles
	if interval == SubscriptionBillingIntervalYear {
		months *= 12
	}
	// 先在每月 1 日上移动月份，再按锚点日截断到目标月最后一天，避免 time.Date 把 2 月 31 日进位到 3 月。
	firstOfTarget := time.Date(value.Year(), value.Month()+time.Month(months), 1, 0, 0, 0, 0, value.Location())
	day := min(anchorDay, daysInMonth(firstOfTarget.Year(), firstOfTarget.Month()))
	return time.Date(firstOfTarget.Year(), firstOfTarget.Month(), day, value.Hour(), value.Minute(), value.Second(), value.Nanosecond(), value.Location())
}

// SubscriptionBillingWindowsOf 计算本期开始、提醒期和紧急期起点。
func SubscriptionBillingWindowsOf(billing SubscriptionBilling) SubscriptionBillingWindows {
	start := AddSubscriptionBillingCycles(billing.PeriodEnd, billing.Interval, billing.IntervalCount, billing.AnchorDay, -1)
	cycle := billing.PeriodEnd.Sub(start)
	// 提醒期取 7 天与周期 30% 的较短者，紧急期取 3 天与提醒期一半的较短者，短周期按比例缩小。
	remind := min(subscriptionBillingRemindWindowCap, time.Duration(float64(cycle)*subscriptionBillingRemindWindowRatio))
	urgent := min(subscriptionBillingUrgentWindowCap, remind/2)
	return SubscriptionBillingWindows{
		PeriodStart: start,
		RemindAt:    billing.PeriodEnd.Add(-remind),
		UrgentAt:    billing.PeriodEnd.Add(-urgent),
	}
}

// RenewSubscriptionBilling 手动续订一个周期：未过期从原到期时间顺延，已过期从 now 起算并改用 now 的日号作锚点。
func RenewSubscriptionBilling(billing SubscriptionBilling, now time.Time) SubscriptionBilling {
	base := billing.PeriodEnd
	anchor := billing.AnchorDay
	if !now.Before(base) {
		base = now.In(billing.PeriodEnd.Location())
		anchor = base.Day()
	}
	renewedAt := now
	renewedBy := SubscriptionRenewedByManual
	billing.AnchorDay = anchor
	billing.PeriodEnd = AddSubscriptionBillingCycles(base, billing.Interval, billing.IntervalCount, anchor, 1)
	billing.LastRenewedAt = &renewedAt
	billing.LastRenewedBy = &renewedBy
	return billing
}

// RollForwardSubscriptionBilling 把已到期的自动续订顺延到 now 之后，返回是否发生变化。
func RollForwardSubscriptionBilling(billing SubscriptionBilling, now time.Time) (SubscriptionBilling, bool) {
	if !billing.AutoRenew || now.Before(billing.PeriodEnd) {
		return billing, false
	}
	// 每次都从原到期时间按倍数计算，锚点日保证短月截断不会累积；最后一个跨过的边界记为续订时间。
	original := billing.PeriodEnd
	lastBoundary := original
	next := original
	for cycles := 1; !now.Before(next); cycles++ {
		lastBoundary = next
		next = AddSubscriptionBillingCycles(original, billing.Interval, billing.IntervalCount, billing.AnchorDay, cycles)
	}
	renewedBy := SubscriptionRenewedByAuto
	billing.PeriodEnd = next
	billing.LastRenewedAt = &lastBoundary
	billing.LastRenewedBy = &renewedBy
	return billing, true
}

// subscriptionBillingAnchorFits 判断到期日是否正是锚点日在当月截断后的那天，例如锚点 31 日配 2 月 28 日或 3 月 31 日。
func subscriptionBillingAnchorFits(anchorDay int, periodEnd time.Time) bool {
	return min(anchorDay, daysInMonth(periodEnd.Year(), periodEnd.Month())) == periodEnd.Day()
}

func daysInMonth(year int, month time.Month) int {
	return time.Date(year, month+1, 0, 0, 0, 0, 0, time.UTC).Day()
}
