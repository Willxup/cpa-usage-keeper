package test

import (
	"math"
	"testing"

	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/pricing"
)

func TestTieredCacheWriteFeesAndFallbacksForBothStyles(t *testing.T) {
	shortPrice, longPrice := 3.0, 6.0
	base := helper.UsageTokenCostInput{InputTokens: 1_000_000, OutputTokens: 200_000, CacheReadTokens: 100_000, CacheCreationTokens: 400_000}
	for _, style := range []string{"claude", "openai"} {
		t.Run(style, func(t *testing.T) {
			config := completePricing("x")
			config.PricingStyle = style
			config.BasePrices = pricing.BasePrices{Input: 2, Output: 4, CacheRead: .5, CacheWrite: shortPrice, CacheWriteLong: &longPrice}
			for _, tc := range []struct {
				name, tier  string
				short, long *int64
				write       int64
				want        float64
			}{
				{"unknown short", "short", nil, nil, 400_000, 3.05},
				{"unknown long", "long", nil, nil, 400_000, 4.25},
				{"pure short", "long", int64Pointer(400_000), int64Pointer(0), 400_000, 3.05},
				{"pure long", "short", int64Pointer(0), int64Pointer(400_000), 400_000, 4.25},
				{"mixed", "short", int64Pointer(200_000), int64Pointer(200_000), 400_000, 3.65},
				{"partial default short", "short", int64Pointer(100_000), int64Pointer(100_000), 400_000, 3.35},
				{"partial default long", "long", int64Pointer(100_000), int64Pointer(100_000), 400_000, 3.95},
				{"negative", "long", int64Pointer(-1), int64Pointer(100_000), 400_000, 4.25},
				{"short exceeds total", "long", int64Pointer(400_001), int64Pointer(0), 400_000, 4.25},
				{"exceeds total", "short", int64Pointer(200_001), int64Pointer(200_000), 400_000, 3.05},
				{"known short with missing long", "long", int64Pointer(100_000), nil, 400_000, 3.95},
				{"zero write", "long", nil, nil, 0, 2.65},
			} {
				t.Run(tc.name, func(t *testing.T) {
					config.CacheWriteDefaultTier = &tc.tier
					tokens := base
					tokens.CacheCreationShortTokens, tokens.CacheCreationLongTokens = tc.short, tc.long
					tokens.CacheCreationTokens = tc.write
					subject := pricing.NewCostSubject(pricing.UsageDimensions{Model: "x"}, tokens)
					resolver := pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
					assertFee(t, resolver.CalculateFee(subject), tc.want, true)
				})
			}
		})
	}
}

func TestTieredCacheWriteDispatchedSolelyByDefaultTier(t *testing.T) {
	for _, style := range []string{"claude", "openai"} {
		t.Run(style, func(t *testing.T) {
			config := completePricing("ordinary-name")
			config.PricingStyle = style
			config.BasePrices.CacheWrite = 3
			config.CacheWriteDefaultTier = stringPointer("short")
			tokens := helper.UsageTokenCostInput{InputTokens: 1_000_000, CacheCreationTokens: 1_000_000, CacheCreationLongTokens: int64Pointer(1_000_000)}
			subject := pricing.NewCostSubject(pricing.UsageDimensions{Model: "missing", ModelAlias: "ordinary-name", ExecutorType: "openai"}, tokens)
			resolver := pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
			assertFee(t, resolver.CalculateFee(subject), 0, false)

			tokens.CacheCreationLongTokens = int64Pointer(0)
			subject.Tokens = tokens
			assertFee(t, resolver.CalculateFee(subject), 3, true)

			zero := 0.0
			config.BasePrices.CacheWriteLong = &zero
			tokens.CacheCreationLongTokens = int64Pointer(1_000_000)
			subject.Tokens = tokens
			resolver = pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
			assertFee(t, resolver.CalculateFee(subject), 0, true)

			config.BasePrices.CacheWriteLong = nil
			config.ModelMultiplier = 0
			resolver = pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
			assertFee(t, resolver.CalculateFee(subject), 0, true)

			config.ModelMultiplier = 1
			config.ConditionalMultipliers = []pricing.RuleConfig{{Key: "executor_type", Value: "openai", Multiplier: 0}}
			resolver = pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
			assertFee(t, resolver.CalculateFee(subject), 0, true)

			// 关闭分层（CacheWriteDefaultTier == nil）时，即使事件带长档分桶或配置残留长档价，一律走单价且不报缺价。
			config.ConditionalMultipliers = []pricing.RuleConfig{}
			config.CacheWriteDefaultTier = nil
			resolver = pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
			assertFee(t, resolver.CalculateFee(subject), 3, true)

			residualLong := 99.0
			config.BasePrices.CacheWriteLong = &residualLong
			resolver = pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
			assertFee(t, resolver.CalculateFee(subject), 3, true)
		})
	}
}

func TestTieredCacheDefaultTierFollowsMatchedModelBeforeAlias(t *testing.T) {
	primary := completePricing("claude-looking-name")
	primary.PricingStyle = "claude"
	primary.BasePrices.CacheWrite = 2
	primary.CacheWriteDefaultTier = nil // 关闭分层
	alias := completePricing("ordinary-alias")
	alias.PricingStyle = "openai"
	alias.BasePrices.CacheWrite = 3
	longPrice := 6.0
	alias.BasePrices.CacheWriteLong = &longPrice
	alias.CacheWriteDefaultTier = stringPointer("short") // 开启分层
	resolver := pricing.NewCatalog(mustPricingSnapshot(t, "UTC", primary, alias)).NewResolver()
	subject := pricing.NewCostSubject(pricing.UsageDimensions{Model: primary.Model, ModelAlias: alias.Model, ExecutorType: "ClaudeExecutor"}, helper.UsageTokenCostInput{
		InputTokens: 1_000_000, CacheCreationTokens: 1_000_000, CacheCreationLongTokens: int64Pointer(1_000_000),
	})
	assertFee(t, resolver.CalculateFee(subject), 2, true)
	subject.Dimensions.Model = "not-configured"
	assertFee(t, resolver.CalculateFee(subject), 6, true)
}

func TestCacheTTLTimeBranchUsesOwnDefaultPrice(t *testing.T) {
	config := completePricing("x")
	config.PricingStyle = "claude"
	config.BasePrices.CacheWrite = 2
	baseHour, branchHour := 4.0, 9.0
	config.BasePrices.CacheWriteLong = &baseHour
	config.CacheWriteDefaultTier = stringPointer("long")
	config.Branches = []pricing.PriceBranch{branch("night", pricing.ContextCondition{Type: pricing.ContextAll}, pricing.PeriodCondition{Type: pricing.PeriodWindow, Start: stringPointer("20:00"), End: stringPointer("08:00")}, 0)}
	config.Branches[0].Prices.CacheWrite = 3
	config.Branches[0].Prices.CacheWriteLong = &branchHour
	resolver := pricing.NewCatalog(mustPricingSnapshot(t, "Asia/Shanghai", config)).NewResolver()
	subject := pricing.NewCostSubject(pricing.UsageDimensions{Model: "x"}, helper.UsageTokenCostInput{InputTokens: 1_000_000, CacheCreationTokens: 1_000_000})
	subject.Timestamp = mustTimestamp(t, "2026-09-23T12:00:00Z")
	assertFee(t, resolver.CalculateFee(subject), 9, true)
	subject.Timestamp = mustTimestamp(t, "2026-09-23T02:00:00Z")
	assertFee(t, resolver.CalculateFee(subject), 4, true)
}

func TestCacheTTLBranchPricesAndMultipliers(t *testing.T) {
	config := completePricing("alias")
	config.PricingStyle = "claude"
	config.ModelMultiplier = 2
	config.ConditionalMultipliers = []pricing.RuleConfig{{Key: "executor_type", Value: "openai", Multiplier: 3}}
	config.BasePrices.CacheWrite = 10
	baseHour, branchHour := 20.0, 5.0
	config.BasePrices.CacheWriteLong = &baseHour
	config.CacheWriteDefaultTier = stringPointer("long")
	config.Branches = []pricing.PriceBranch{branch("large", pricing.ContextCondition{Type: pricing.ContextGT, Threshold: int64Pointer(10)}, pricing.PeriodCondition{Type: pricing.PeriodAll}, 0)}
	config.Branches[0].Prices.CacheWrite = 2
	config.Branches[0].Prices.CacheWriteLong = &branchHour
	resolver := pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
	subject := pricing.NewCostSubject(pricing.UsageDimensions{Model: "missing", ModelAlias: "alias", ExecutorType: "openai"}, helper.UsageTokenCostInput{
		InputTokens: 1_000_000, CacheCreationTokens: 1_000_000, CacheCreationShortTokens: int64Pointer(200_000), CacheCreationLongTokens: int64Pointer(300_000),
	})
	assertFee(t, resolver.CalculateFee(subject), 26.4, true)
	config.Branches[0].Prices.CacheWriteLong = nil
	resolver = pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
	assertFee(t, resolver.CalculateFee(subject), 0, false)
}

func TestTieredCacheWriteBucketSumOverflowFallsBackToDefaultTier(t *testing.T) {
	shortRate, longRate := 3.0, 6.0
	total, one := int64(math.MaxInt64), int64(1)
	want := float64(total) / 1_000_000 * longRate
	for _, style := range []string{"claude", "openai"} {
		t.Run(style, func(t *testing.T) {
			config := completePricing("overflow")
			config.PricingStyle = style
			config.BasePrices = pricing.BasePrices{CacheWrite: shortRate, CacheWriteLong: &longRate}
			config.CacheWriteDefaultTier = stringPointer("long")
			resolver := pricing.NewCatalog(mustPricingSnapshot(t, "UTC", config)).NewResolver()
			subject := pricing.NewCostSubject(pricing.UsageDimensions{Model: "overflow"}, helper.UsageTokenCostInput{
				CacheCreationTokens: total, CacheCreationShortTokens: &total, CacheCreationLongTokens: &one,
			})
			got := resolver.CalculateFee(subject)
			if math.IsNaN(got.TotalCostUSD) || math.IsInf(got.TotalCostUSD, 0) || !got.Available || math.Abs(got.TotalCostUSD-want) > want*1e-12 {
				t.Fatalf("got %+v, want %f (relTol=1e-12) available=true", got, want)
			}
		})
	}
}
