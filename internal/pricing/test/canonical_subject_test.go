package test

import (
	"testing"
	"time"

	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/pricing"
)

func TestNewCanonicalCostSubjectMatchesNewCostSubjectAndHoistsBranchClock(t *testing.T) {
	cfg := completePricing("gpt-5")
	weekend := branch("weekend", pricing.ContextCondition{Type: pricing.ContextAll}, pricing.PeriodCondition{Type: pricing.PeriodAll}, 0.5)
	weekend.Days = pricing.DaysWeekend
	night := branch("weekday-night", pricing.ContextCondition{Type: pricing.ContextAll}, pricing.PeriodCondition{Type: pricing.PeriodWindow, Start: stringPointer("22:00"), End: stringPointer("23:59")}, 0.75)
	night.Days = pricing.DaysWeekday
	day := branch("weekday-day", pricing.ContextCondition{Type: pricing.ContextAll}, pricing.PeriodCondition{Type: pricing.PeriodWindow, Start: stringPointer("09:00"), End: stringPointer("18:00")}, 2.0)
	day.Days = pricing.DaysWeekday
	cfg.Branches = []pricing.PriceBranch{weekend, night, day}
	cfg.ConditionalMultipliers = []pricing.RuleConfig{
		{Key: "service_tier", Value: "priority", Multiplier: 1.5},
	}

	resolver := pricing.NewCatalog(mustPricingSnapshot(t, "Asia/Shanghai", cfg)).NewResolver()
	dims := pricing.UsageDimensions{
		Model:       "gpt-5",
		ServiceTier: "priority",
	}
	tokens := helper.UsageTokenCostInput{InputTokens: 1_000_000}

	// 2026-06-15T02:00:00Z == 周一 10:00 Asia/Shanghai（命中 weekday-day 分支 2.0 * 1.5 = 3.0）。
	ts := mustTimestamp(t, "2026-06-15T02:00:00Z")
	canonical := pricing.NewCanonicalCostSubject(dims, tokens, ts)
	trimmed := pricing.NewCostSubject(dims, tokens)
	trimmed.Timestamp = ts
	assertFee(t, resolver.CalculateFee(canonical), 3.0, true)
	assertFee(t, resolver.CalculateFee(trimmed), 3.0, true)

	// 周一 23:30 Asia/Shanghai（命中 weekday-night 分支 0.75 * 1.5 = 1.125）。
	assertFee(t, resolver.CalculateFee(pricing.NewCanonicalCostSubject(dims, tokens, mustTimestamp(t, "2026-06-15T15:30:00Z"))), 1.125, true)

	// 周一 20:00 Asia/Shanghai（未命中分支回退基础价 1.0 * 1.5 = 1.5）。
	assertFee(t, resolver.CalculateFee(pricing.NewCanonicalCostSubject(dims, tokens, mustTimestamp(t, "2026-06-15T12:00:00Z"))), 1.5, true)

	// 周六 10:00 Asia/Shanghai（命中 weekend 分支 0.5 * 1.5 = 0.75）。
	assertFee(t, resolver.CalculateFee(pricing.NewCanonicalCostSubject(dims, tokens, mustTimestamp(t, "2026-06-20T02:00:00Z"))), 0.75, true)

	// 空规则无分支模型不触发时间转换与规则循环。
	simpleResolver := pricing.NewCatalog(mustPricingSnapshot(t, "UTC", completePricing("simple-model"))).NewResolver()
	assertFee(t, simpleResolver.CalculateFee(pricing.NewCanonicalCostSubject(
		pricing.UsageDimensions{Model: "simple-model"},
		helper.UsageTokenCostInput{InputTokens: 500_000},
		time.Date(2026, 6, 15, 10, 0, 0, 0, time.UTC),
	)), 0.5, true)
}
