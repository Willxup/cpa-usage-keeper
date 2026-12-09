package test

import (
	"errors"
	"testing"
	"time"

	"cpa-usage-keeper/internal/service"
)

func mustLoadLocation(t *testing.T, name string) *time.Location {
	t.Helper()
	location, err := time.LoadLocation(name)
	if err != nil {
		t.Fatalf("load location %s: %v", name, err)
	}
	return location
}

func monthlyBilling(t *testing.T, periodEnd time.Time) service.SubscriptionBilling {
	t.Helper()
	billing, err := service.NewSubscriptionBilling(false, service.SubscriptionBillingIntervalMonth, 1, periodEnd)
	if err != nil {
		t.Fatalf("new billing: %v", err)
	}
	return billing
}

func assertTime(t *testing.T, label string, got, want time.Time) {
	t.Helper()
	if !got.Equal(want) {
		t.Fatalf("%s = %s, want %s", label, got.Format(time.RFC3339), want.Format(time.RFC3339))
	}
}

func TestSubscriptionBillingMonthEndAnchorDoesNotDrift(t *testing.T) {
	shanghai := mustLoadLocation(t, "Asia/Shanghai")
	billing := monthlyBilling(t, time.Date(2027, 1, 31, 10, 0, 0, 0, shanghai))
	now := time.Date(2027, 1, 20, 9, 0, 0, 0, shanghai)

	// 连续两次提前续订：短月截断到 28 日后，下一次仍回到锚点 31 日。
	billing = service.RenewSubscriptionBilling(billing, now)
	assertTime(t, "first renewal", billing.PeriodEnd, time.Date(2027, 2, 28, 10, 0, 0, 0, shanghai))
	billing = service.RenewSubscriptionBilling(billing, now)
	assertTime(t, "second renewal", billing.PeriodEnd, time.Date(2027, 3, 31, 10, 0, 0, 0, shanghai))
	if billing.AnchorDay != 31 {
		t.Fatalf("anchor day = %d, want 31", billing.AnchorDay)
	}

	// 本期开始同样按锚点回推：2 月 28 日到期的本期从 1 月 31 日开始。
	shortMonth := monthlyBilling(t, time.Date(2027, 1, 31, 10, 0, 0, 0, shanghai))
	shortMonth.PeriodEnd = time.Date(2027, 2, 28, 10, 0, 0, 0, shanghai)
	assertTime(t, "period start", service.SubscriptionBillingWindowsOf(shortMonth).PeriodStart, time.Date(2027, 1, 31, 10, 0, 0, 0, shanghai))
}

func TestSubscriptionBillingYearlyLeapDay(t *testing.T) {
	shanghai := mustLoadLocation(t, "Asia/Shanghai")
	leapDay := time.Date(2028, 2, 29, 0, 0, 0, 0, shanghai)
	assertTime(t, "next year", service.AddSubscriptionBillingCycles(leapDay, service.SubscriptionBillingIntervalYear, 1, 29, 1), time.Date(2029, 2, 28, 0, 0, 0, 0, shanghai))
	assertTime(t, "next leap year", service.AddSubscriptionBillingCycles(leapDay, service.SubscriptionBillingIntervalYear, 1, 29, 4), time.Date(2032, 2, 29, 0, 0, 0, 0, shanghai))
}

func TestSubscriptionBillingWindowsScaleWithCycle(t *testing.T) {
	shanghai := mustLoadLocation(t, "Asia/Shanghai")
	end := time.Date(2027, 1, 10, 12, 0, 0, 0, shanghai)
	tests := []struct {
		name     string
		interval service.SubscriptionBillingInterval
		count    int
		remind   time.Duration
		urgent   time.Duration
	}{
		// 7 天周期：提醒期 30% = 2.1 天，紧急期为其一半 1.05 天。
		{name: "weekly", interval: service.SubscriptionBillingIntervalDay, count: 7, remind: 50*time.Hour + 24*time.Minute, urgent: 25*time.Hour + 12*time.Minute},
		{name: "28 days", interval: service.SubscriptionBillingIntervalDay, count: 28, remind: 7 * 24 * time.Hour, urgent: 3 * 24 * time.Hour},
		{name: "monthly", interval: service.SubscriptionBillingIntervalMonth, count: 1, remind: 7 * 24 * time.Hour, urgent: 3 * 24 * time.Hour},
		{name: "yearly", interval: service.SubscriptionBillingIntervalYear, count: 1, remind: 7 * 24 * time.Hour, urgent: 3 * 24 * time.Hour},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			billing, err := service.NewSubscriptionBilling(false, tt.interval, tt.count, end)
			if err != nil {
				t.Fatalf("new billing: %v", err)
			}
			windows := service.SubscriptionBillingWindowsOf(billing)
			assertTime(t, "remind at", windows.RemindAt, end.Add(-tt.remind))
			assertTime(t, "urgent at", windows.UrgentAt, end.Add(-tt.urgent))
		})
	}
}

func TestRenewSubscriptionBillingExtendsOrRestartsFromNow(t *testing.T) {
	shanghai := mustLoadLocation(t, "Asia/Shanghai")

	active := monthlyBilling(t, time.Date(2026, 12, 23, 18, 20, 0, 0, shanghai))
	now := time.Date(2026, 12, 20, 9, 0, 0, 0, shanghai)
	renewed := service.RenewSubscriptionBilling(active, now)
	assertTime(t, "active renewal", renewed.PeriodEnd, time.Date(2027, 1, 23, 18, 20, 0, 0, shanghai))
	if renewed.LastRenewedAt == nil || !renewed.LastRenewedAt.Equal(now) || renewed.LastRenewedBy == nil || *renewed.LastRenewedBy != service.SubscriptionRenewedByManual {
		t.Fatalf("last renewal = %v/%v, want manual at %s", renewed.LastRenewedAt, renewed.LastRenewedBy, now)
	}

	// 过期 3 天后续订：从点击时刻起算一个月，比从原到期日顺延晚 3 天，锚点改为点击日。
	expired := monthlyBilling(t, time.Date(2026, 12, 2, 18, 20, 0, 0, shanghai))
	clickedAt := time.Date(2026, 12, 5, 18, 20, 0, 0, shanghai)
	restarted := service.RenewSubscriptionBilling(expired, clickedAt)
	assertTime(t, "expired renewal", restarted.PeriodEnd, time.Date(2027, 1, 5, 18, 20, 0, 0, shanghai))
	if restarted.AnchorDay != 5 {
		t.Fatalf("anchor day = %d, want 5", restarted.AnchorDay)
	}
}

func TestRollForwardSubscriptionBillingCrossesSeveralCycles(t *testing.T) {
	shanghai := mustLoadLocation(t, "Asia/Shanghai")
	billing, err := service.NewSubscriptionBilling(true, service.SubscriptionBillingIntervalMonth, 1, time.Date(2026, 8, 31, 8, 0, 0, 0, shanghai))
	if err != nil {
		t.Fatalf("new billing: %v", err)
	}
	now := time.Date(2026, 11, 15, 12, 0, 0, 0, shanghai)

	rolled, changed := service.RollForwardSubscriptionBilling(billing, now)
	if !changed {
		t.Fatal("expected auto renewal to roll forward")
	}
	// 08-31 → 09-30 → 10-31 均已跨过，下一期在 11-30；最后跨过的边界记为续订时间。
	assertTime(t, "period end", rolled.PeriodEnd, time.Date(2026, 11, 30, 8, 0, 0, 0, shanghai))
	if rolled.LastRenewedAt == nil || !rolled.LastRenewedAt.Equal(time.Date(2026, 10, 31, 8, 0, 0, 0, shanghai)) {
		t.Fatalf("last renewed at = %v, want 2026-10-31 08:00", rolled.LastRenewedAt)
	}
	if rolled.LastRenewedBy == nil || *rolled.LastRenewedBy != service.SubscriptionRenewedByAuto {
		t.Fatalf("last renewed by = %v, want auto", rolled.LastRenewedBy)
	}

	if _, changed := service.RollForwardSubscriptionBilling(rolled, now); changed {
		t.Fatal("future auto renewal must stay unchanged")
	}
	manual := billing
	manual.AutoRenew = false
	if _, changed := service.RollForwardSubscriptionBilling(manual, now); changed {
		t.Fatal("manual renewal must not roll forward")
	}
}

func TestSubscriptionBillingKeepsWallClockAcrossDaylightSaving(t *testing.T) {
	losAngeles := mustLoadLocation(t, "America/Los_Angeles")
	beforeShift := time.Date(2026, 3, 1, 10, 0, 0, 0, losAngeles)

	monthly := service.AddSubscriptionBillingCycles(beforeShift, service.SubscriptionBillingIntervalMonth, 1, 1, 1)
	assertTime(t, "monthly", monthly, time.Date(2026, 4, 1, 10, 0, 0, 0, losAngeles))

	// 夏令时切换当天只有 23 小时，日周期仍落在同一钟面时刻。
	daily := service.AddSubscriptionBillingCycles(time.Date(2026, 3, 7, 10, 0, 0, 0, losAngeles), service.SubscriptionBillingIntervalDay, 1, 7, 1)
	assertTime(t, "daily", daily, time.Date(2026, 3, 8, 10, 0, 0, 0, losAngeles))
	if got := daily.Sub(time.Date(2026, 3, 7, 10, 0, 0, 0, losAngeles)); got != 23*time.Hour {
		t.Fatalf("daily duration = %s, want 23h", got)
	}
}

func TestSubscriptionBillingValidationAndParsing(t *testing.T) {
	invalid := []struct {
		interval service.SubscriptionBillingInterval
		count    int
	}{
		{interval: "week", count: 1},
		{interval: service.SubscriptionBillingIntervalDay, count: 0},
		{interval: service.SubscriptionBillingIntervalDay, count: 3651},
		{interval: service.SubscriptionBillingIntervalMonth, count: 121},
		{interval: service.SubscriptionBillingIntervalYear, count: 11},
	}
	for _, tt := range invalid {
		if err := service.ValidateSubscriptionBillingCycle(tt.interval, tt.count); !errors.Is(err, service.ErrInvalidSubscriptionBilling) {
			t.Fatalf("validate %s/%d error = %v, want invalid", tt.interval, tt.count, err)
		}
	}
	if err := service.ValidateSubscriptionBillingCycle(service.SubscriptionBillingIntervalDay, 28); err != nil {
		t.Fatalf("28 days should be valid: %v", err)
	}

	// 墙钟时间按项目时区（time.Local）解释，和浏览器所在时区无关。
	parsed, err := service.ParseSubscriptionBillingPeriodEnd(" 2026-12-10 18:20:30 ")
	if err != nil {
		t.Fatalf("parse period end: %v", err)
	}
	assertTime(t, "parsed", parsed, time.Date(2026, 12, 10, 18, 20, 30, 0, time.Local))
	for _, value := range []string{"2026-12-10", "2026-12-10 18:20", "2026-12-10T18:20:00Z", "2026-02-30 10:00:00"} {
		if _, err := service.ParseSubscriptionBillingPeriodEnd(value); !errors.Is(err, service.ErrInvalidSubscriptionBilling) {
			t.Fatalf("parse %q error = %v, want invalid", value, err)
		}
	}
}
