package test

import (
	"math"
	"testing"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
)

func assertCostClose(t *testing.T, got, want float64) {
	t.Helper()
	if !(math.Abs(got-want) <= 0.0000001) {
		t.Fatalf("expected cost %.8f, got %.8f", want, got)
	}
}

func assertAvailableCostClose(t *testing.T, cost float64, ok bool, want float64) {
	t.Helper()
	if !ok {
		t.Fatalf("expected cost to be available, got cost=%.8f", cost)
	}
	assertCostClose(t, cost, want)
}

func TestCalculateUsageTokenCostChargesFourTokenSegments(t *testing.T) {
	for _, pricingStyle := range []string{entities.ModelPricingStyleOpenAI, entities.ModelPricingStyleClaude} {
		t.Run(pricingStyle, func(t *testing.T) {
			pricing := entities.ModelPriceSetting{
				PricingStyle:         pricingStyle,
				PromptPricePer1M:     3,
				CompletionPricePer1M: 15,
				CacheReadPricePer1M:  0.3,
				CacheWritePricePer1M: 3.75,
			}
			cost, ok := helper.CalculateUsageTokenCostWithAvailability(helper.UsageTokenCostInput{
				InputTokens:         1_000_000,
				OutputTokens:        500_000,
				CacheReadTokens:     200_000,
				CacheCreationTokens: 100_000,
			}, pricing)
			assertAvailableCostClose(t, cost, ok, 0.7*3+0.2*0.3+0.1*3.75+0.5*15)
		})
	}
}

func TestCalculateUsageTokenCostKeepsZeroWriteCost(t *testing.T) {
	pricing := entities.ModelPriceSetting{
		PromptPricePer1M:     3,
		CacheReadPricePer1M:  0.3,
		CacheWritePricePer1M: 3.75,
	}
	cost, ok := helper.CalculateUsageTokenCostWithAvailability(helper.UsageTokenCostInput{
		InputTokens:     1_000_000,
		CacheReadTokens: 200_000,
	}, pricing)
	assertAvailableCostClose(t, cost, ok, 0.8*3+0.2*0.3)
}

func TestCalculateUsageTokenCostClampsNormalInputAtZero(t *testing.T) {
	pricing := entities.ModelPriceSetting{
		PromptPricePer1M:     3,
		CacheReadPricePer1M:  0.3,
		CacheWritePricePer1M: 3.75,
	}
	cost, ok := helper.CalculateUsageTokenCostWithAvailability(helper.UsageTokenCostInput{
		InputTokens:         100_000,
		CacheReadTokens:     80_000,
		CacheCreationTokens: 40_000,
	}, pricing)
	assertAvailableCostClose(t, cost, ok, 0.08*0.3+0.04*3.75)
}

func TestCalculateUsageTokenCostDoesNotUnderflowWithHugeCacheTokens(t *testing.T) {
	pricing := entities.ModelPriceSetting{PromptPricePer1M: 3}
	cost, ok := helper.CalculateUsageTokenCostWithAvailability(helper.UsageTokenCostInput{
		InputTokens: 1, CacheReadTokens: math.MaxInt64, CacheCreationTokens: math.MaxInt64,
	}, pricing)
	if !ok || cost != 0 {
		t.Fatalf("cache subtraction underflowed into billable input or unavailable: cost=%v ok=%v", cost, ok)
	}
}

func TestCalculateUsageTokenCostAppliesMultiplierToEverySegment(t *testing.T) {
	multiplier := 1.5
	pricing := entities.ModelPriceSetting{
		PromptPricePer1M:     10,
		CompletionPricePer1M: 20,
		CacheReadPricePer1M:  1,
		CacheWritePricePer1M: 12.5,
		PriceMultiplier:      &multiplier,
	}
	cost, ok := helper.CalculateUsageTokenCostWithAvailability(helper.UsageTokenCostInput{
		InputTokens:         1_300_000,
		OutputTokens:        500_000,
		CacheReadTokens:     200_000,
		CacheCreationTokens: 100_000,
	}, pricing)
	assertAvailableCostClose(t, cost, ok, (1.0*10+0.2*1+0.1*12.5+0.5*20)*1.5)
}

func TestCalculateUsageTokenCostReturnsFiniteZeroBeforeOverflowWhenMultiplierIsZero(t *testing.T) {
	zero := 0.0
	cost, ok := helper.CalculateUsageTokenCostWithAvailability(helper.UsageTokenCostInput{
		InputTokens:         math.MaxInt64,
		OutputTokens:        math.MaxInt64,
		CacheReadTokens:     math.MaxInt64,
		CacheCreationTokens: math.MaxInt64,
	}, entities.ModelPriceSetting{
		PromptPricePer1M:     math.MaxFloat64,
		CompletionPricePer1M: math.MaxFloat64,
		CacheReadPricePer1M:  math.MaxFloat64,
		CacheWritePricePer1M: math.MaxFloat64,
		PriceMultiplier:      &zero,
	})

	if !ok || cost != 0 {
		t.Fatalf("cost = %v (ok=%v), want available finite zero", cost, ok)
	}
}

func TestCalculateUsageTokenCostClampsNegativeTokens(t *testing.T) {
	pricing := entities.ModelPriceSetting{
		PromptPricePer1M:     3,
		CompletionPricePer1M: 15,
		CacheReadPricePer1M:  0.3,
		CacheWritePricePer1M: 3.75,
	}
	cost, ok := helper.CalculateUsageTokenCostWithAvailability(helper.UsageTokenCostInput{
		InputTokens:         -1,
		OutputTokens:        -1,
		CacheReadTokens:     -1,
		CacheCreationTokens: -1,
	}, pricing)

	assertAvailableCostClose(t, cost, ok, 0)
}

func TestUsageTokenInputRequiresPricingUsesCanonicalTokenFields(t *testing.T) {
	if helper.UsageTokenInputRequiresPricing(helper.UsageTokenCostInput{}) {
		t.Fatal("expected empty token input to not require pricing")
	}
	for name, input := range map[string]helper.UsageTokenCostInput{
		"input":       {InputTokens: 1},
		"output":      {OutputTokens: 1},
		"cache read":  {CacheReadTokens: 1},
		"cache write": {CacheCreationTokens: 1},
	} {
		t.Run(name, func(t *testing.T) {
			if !helper.UsageTokenInputRequiresPricing(input) {
				t.Fatalf("expected %s tokens to require pricing", name)
			}
		})
	}
}

func TestCalculateUsageTokenCostWithAvailabilityDispatchesByDefaultTier(t *testing.T) {
	shortTokens, longTokens := int64(250_000), int64(750_000)
	shortTier, longTier := entities.CacheWriteTierShort, entities.CacheWriteTierLong
	longPrice := 25.0
	input := helper.UsageTokenCostInput{
		InputTokens:              1_000_000,
		CacheCreationTokens:      1_000_000,
		CacheCreationShortTokens: &shortTokens,
		CacheCreationLongTokens:  &longTokens,
	}

	// OpenAI 开启分层时按 30m/12h（short/long）分别计价。
	openaiTiered := entities.ModelPriceSetting{
		PricingStyle:             entities.ModelPricingStyleOpenAI,
		CacheWritePricePer1M:     12.5,
		CacheWriteLongPricePer1M: &longPrice,
		CacheWriteDefaultTier:    &shortTier,
	}
	cost, ok := helper.CalculateUsageTokenCostWithAvailability(input, openaiTiered)
	if !ok {
		t.Fatal("expected openai tiered cost available")
	}
	assertCostClose(t, cost, 0.25*12.5+0.75*25.0)

	// Claude 关闭分层（CacheWriteDefaultTier == nil）时忽略分桶与残留长档价，且缺长档价也不报错。
	claudeFlatWithResidual := entities.ModelPriceSetting{
		PricingStyle:             entities.ModelPricingStyleClaude,
		CacheWritePricePer1M:     3.75,
		CacheWriteLongPricePer1M: &longPrice,
		CacheWriteDefaultTier:    nil,
	}
	cost, ok = helper.CalculateUsageTokenCostWithAvailability(input, claudeFlatWithResidual)
	if !ok {
		t.Fatal("expected flat claude cost available")
	}
	assertCostClose(t, cost, 3.75)

	claudeFlatMissingLong := entities.ModelPriceSetting{
		PricingStyle:             entities.ModelPricingStyleClaude,
		CacheWritePricePer1M:     3.75,
		CacheWriteLongPricePer1M: nil,
		CacheWriteDefaultTier:    nil,
	}
	cost, ok = helper.CalculateUsageTokenCostWithAvailability(input, claudeFlatMissingLong)
	if !ok {
		t.Fatal("expected flat claude with nil long price available")
	}
	assertCostClose(t, cost, 3.75)

	// 开启分层但所需长档价格缺失时报告不可用。
	openaiMissingLong := entities.ModelPriceSetting{
		PricingStyle:          entities.ModelPricingStyleOpenAI,
		CacheWritePricePer1M:  12.5,
		CacheWriteDefaultTier: &longTier,
	}
	cost, ok = helper.CalculateUsageTokenCostWithAvailability(input, openaiMissingLong)
	if ok || cost != 0 {
		t.Fatalf("expected unavailable cost for missing long price, got %v/%v", cost, ok)
	}
}
