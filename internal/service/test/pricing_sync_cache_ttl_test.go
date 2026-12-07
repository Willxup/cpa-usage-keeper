package test

import (
	"context"
	"testing"

	"cpa-usage-keeper/internal/pricing"
	servicedto "cpa-usage-keeper/internal/service/dto"
)

func TestPricingSyncRetainsMissingCacheTTLQuoteAndAppliesExplicitZero(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	provider, _ := newCatalogPricingService(t, db)
	ctx := context.Background()
	config := completeServiceConfig("custom", 1)
	config.PricingStyle = "claude"
	hour, tier := 8.0, "long"
	config.BasePrices.CacheWriteLong = &hour
	config.CacheWriteDefaultTier = &tier
	if _, err := provider.SavePricingModel(ctx, config); err != nil {
		t.Fatal(err)
	}
	request := servicedto.PricingSyncApplyRequest{Source: "models-dev", Items: []servicedto.PricingSyncApplyItem{{Model: "custom", PricingStyle: "openai", BasePrices: pricing.BasePrices{Input: 2, CacheWrite: 3}}}}
	result, err := provider.ApplyPricingSync(ctx, request)
	if err != nil || len(result.Models) != 1 {
		t.Fatalf("missing quote apply: %+v %v", result, err)
	}
	got := result.Models[0]
	if got.PricingStyle != "claude" || got.BasePrices.CacheWrite != 3 || got.BasePrices.CacheWriteLong == nil || *got.BasePrices.CacheWriteLong != 8 || got.CacheWriteDefaultTier == nil || *got.CacheWriteDefaultTier != "long" {
		t.Fatalf("missing quote overwrote configuration: %+v", got)
	}
	zero := 0.0
	request.Source = "litellm"
	request.Items[0].BasePrices.CacheWriteLong = &zero
	result, err = provider.ApplyPricingSync(ctx, request)
	if err != nil || result.Models[0].BasePrices.CacheWriteLong == nil || *result.Models[0].BasePrices.CacheWriteLong != 0 || result.Models[0].CacheWriteDefaultTier == nil || *result.Models[0].CacheWriteDefaultTier != "long" {
		t.Fatalf("explicit zero lost or overwrote default tier: %+v %v", result, err)
	}
}

func TestPricingSyncAutoEnablesTieredCacheOnLongQuote(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	provider, _ := newCatalogPricingService(t, db)
	ctx := context.Background()

	// 1. 新建 OpenAI 模型携带 12h 长档报价 -> 写入长档价并自动开启 short。
	longQuote := 25.0
	res, err := provider.ApplyPricingSync(ctx, servicedto.PricingSyncApplyRequest{
		Source: "litellm",
		Items: []servicedto.PricingSyncApplyItem{
			{Model: "gpt-6", PricingStyle: "openai", BasePrices: pricing.BasePrices{Input: 10, Output: 30, CacheRead: 1, CacheWrite: 12.5, CacheWriteLong: &longQuote}},
			{Model: "gpt-4o", PricingStyle: "openai", BasePrices: pricing.BasePrices{Input: 2.5, Output: 10, CacheRead: 1.25, CacheWrite: 0}},
			{Model: "claude-new", PricingStyle: "claude", BasePrices: pricing.BasePrices{Input: 3, Output: 15, CacheRead: 0.3, CacheWrite: 3.75}},
		},
	})
	if err != nil || len(res.Models) != 3 {
		t.Fatalf("apply new models: %+v %v", res, err)
	}
	byModel := make(map[string]pricing.ModelPricingConfig, len(res.Models))
	for _, m := range res.Models {
		byModel[m.Model] = m
	}
	if gpt6 := byModel["gpt-6"]; gpt6.CacheWriteDefaultTier == nil || *gpt6.CacheWriteDefaultTier != "short" || gpt6.BasePrices.CacheWriteLong == nil || *gpt6.BasePrices.CacheWriteLong != 25 {
		t.Fatalf("new openai with long quote did not auto-enable short: %+v", gpt6)
	}
	if gpt4o := byModel["gpt-4o"]; gpt4o.CacheWriteDefaultTier != nil || gpt4o.BasePrices.CacheWriteLong != nil {
		t.Fatalf("new openai without long quote must stay flat: %+v", gpt4o)
	}
	if claudeNew := byModel["claude-new"]; claudeNew.CacheWriteDefaultTier == nil || *claudeNew.CacheWriteDefaultTier != "short" || claudeNew.BasePrices.CacheWriteLong != nil {
		t.Fatalf("new claude without long quote must default short with nil long price: %+v", claudeNew)
	}

	// 2. 已有 OpenAI 模型（未开启分层）收到非空长档报价 -> 更新长档价并自动开启为 short；
	//    已有 Claude 模型（已手动关闭分层）收到非空长档报价 -> 更新长档价并自动开启为 short；
	//    已有 OpenAI 模型（已是 long 档）收到非空长档报价 -> 更新长档价并保留 long。
	claudeFlat := completeServiceConfig("claude-flat", 3)
	claudeFlat.PricingStyle = "claude"
	claudeFlat.CacheWriteDefaultTier = nil
	claudeFlat.CacheWriteDefaultTierPresent = true
	if _, err := provider.SavePricingModel(ctx, claudeFlat); err != nil {
		t.Fatal(err)
	}
	longTier := "long"
	openaiLong := completeServiceConfig("gpt-6-long", 10)
	openaiLong.PricingStyle = "openai"
	openaiLong.CacheWriteDefaultTier = &longTier
	openaiLong.CacheWriteDefaultTierPresent = true
	if _, err := provider.SavePricingModel(ctx, openaiLong); err != nil {
		t.Fatal(err)
	}
	updatedLong := 30.0
	res, err = provider.ApplyPricingSync(ctx, servicedto.PricingSyncApplyRequest{
		Source: "litellm",
		Items: []servicedto.PricingSyncApplyItem{
			{Model: "gpt-4o", PricingStyle: "openai", BasePrices: pricing.BasePrices{Input: 2.5, Output: 10, CacheRead: 1.25, CacheWrite: 3, CacheWriteLong: &updatedLong}},
			{Model: "claude-flat", PricingStyle: "claude", BasePrices: pricing.BasePrices{Input: 3, Output: 15, CacheRead: 0.3, CacheWrite: 3.75, CacheWriteLong: &updatedLong}},
			{Model: "gpt-6-long", PricingStyle: "openai", BasePrices: pricing.BasePrices{Input: 10, Output: 30, CacheRead: 1, CacheWrite: 12.5, CacheWriteLong: &updatedLong}},
		},
	})
	if err != nil || len(res.Models) != 3 {
		t.Fatalf("apply existing models with long quote: %+v %v", res, err)
	}
	for _, m := range res.Models {
		byModel[m.Model] = m
	}
	if m := byModel["gpt-4o"]; m.CacheWriteDefaultTier == nil || *m.CacheWriteDefaultTier != "short" || m.BasePrices.CacheWriteLong == nil || *m.BasePrices.CacheWriteLong != 30 {
		t.Fatalf("existing flat openai did not auto-enable short: %+v", m)
	}
	if m := byModel["claude-flat"]; m.CacheWriteDefaultTier == nil || *m.CacheWriteDefaultTier != "short" || m.BasePrices.CacheWriteLong == nil || *m.BasePrices.CacheWriteLong != 30 {
		t.Fatalf("existing flat claude did not auto-enable short: %+v", m)
	}
	if m := byModel["gpt-6-long"]; m.CacheWriteDefaultTier == nil || *m.CacheWriteDefaultTier != "long" || m.BasePrices.CacheWriteLong == nil || *m.BasePrices.CacheWriteLong != 30 {
		t.Fatalf("existing long-tier openai lost long default tier: %+v", m)
	}

	// 3. 再次同步来源缺少长档报价时，已有模型原长档价与原 default_tier 均保持不变。
	res, err = provider.ApplyPricingSync(ctx, servicedto.PricingSyncApplyRequest{
		Source: "models-dev",
		Items: []servicedto.PricingSyncApplyItem{
			{Model: "gpt-6-long", PricingStyle: "openai", BasePrices: pricing.BasePrices{Input: 11, Output: 31, CacheRead: 1, CacheWrite: 13}},
		},
	})
	if err != nil || len(res.Models) != 1 {
		t.Fatalf("apply missing long quote on existing openai: %+v %v", res, err)
	}
	if m := res.Models[0]; m.CacheWriteDefaultTier == nil || *m.CacheWriteDefaultTier != "long" || m.BasePrices.CacheWriteLong == nil || *m.BasePrices.CacheWriteLong != 30 {
		t.Fatalf("missing long quote altered existing openai tiered config: %+v", m)
	}
}
