package test

import (
	"context"
	"encoding/json"
	"testing"

	"cpa-usage-keeper/internal/pricing"
)

func TestCacheTTLPricingConfigurationRoundTripAndLegacySave(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	provider, catalog := newCatalogPricingService(t, db)
	ctx := context.Background()
	var initial pricing.ModelPricingConfig
	const current = `{"model":"x","pricing_style":"claude","base_prices":{"input":1,"output":2,"cache_read":3,"cache_write":4,"cache_write_long":0},"cache_write_default_tier":"long","model_multiplier":1,"conditional_multipliers":[],"branches":[{"id":"b","name":"B","context":{"type":"gt","threshold":5},"period":{"type":"all"},"prices":{"input":1,"output":2,"cache_read":3,"cache_write":4,"cache_write_long":9}}]}`
	if err := json.Unmarshal([]byte(current), &initial); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.SavePricingModel(ctx, initial); err != nil {
		t.Fatal(err)
	}
	const old = `{"model":"x","pricing_style":"claude","base_prices":{"input":1,"output":2,"cache_read":3,"cache_write":5},"model_multiplier":1,"conditional_multipliers":[],"branches":[{"id":"b","name":"B","context":{"type":"gt","threshold":5},"period":{"type":"all"},"prices":{"input":1,"output":2,"cache_read":3,"cache_write":6}}]}`
	var legacy pricing.ModelPricingConfig
	if err := json.Unmarshal([]byte(old), &legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.SavePricingModel(ctx, legacy); err != nil {
		t.Fatal(err)
	}
	result, err := provider.ListPricingModels(ctx)
	if err != nil || len(result.Models) != 1 {
		t.Fatalf("list: %+v %v", result, err)
	}
	got := result.Models[0]
	// 完整配置 JSON 导出/导入必须保留零价、默认选择和分支价格。
	exported, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	var imported pricing.ModelPricingConfig
	if err := json.Unmarshal(exported, &imported); err != nil {
		t.Fatal(err)
	}
	if imported.BasePrices.CacheWriteLong == nil || *imported.BasePrices.CacheWriteLong != 0 || imported.CacheWriteDefaultTier == nil || *imported.CacheWriteDefaultTier != "long" || imported.Branches[0].Prices.CacheWriteLong == nil || *imported.Branches[0].Prices.CacheWriteLong != 9 {
		t.Fatalf("pricing JSON round trip lost tiered fields: %s", exported)
	}
	if got.BasePrices.CacheWrite != 5 || got.BasePrices.CacheWriteLong == nil || *got.BasePrices.CacheWriteLong != 0 || got.CacheWriteDefaultTier == nil || *got.CacheWriteDefaultTier != "long" || got.Branches[0].Prices.CacheWrite != 6 || got.Branches[0].Prices.CacheWriteLong == nil || *got.Branches[0].Prices.CacheWriteLong != 9 {
		t.Fatalf("old save lost new values: %+v", got)
	}
	// 外部读取及分支指针不能修改已发布快照。
	*got.BasePrices.CacheWriteLong = 7
	*got.CacheWriteDefaultTier = "short"
	*got.Branches[0].Prices.CacheWriteLong = 8
	again, _ := catalog.Snapshot().PricingModelConfig("x")
	if *again.BasePrices.CacheWriteLong != 0 || *again.CacheWriteDefaultTier != "long" || *again.Branches[0].Prices.CacheWriteLong != 9 {
		t.Fatal("snapshot pointer leaked")
	}
	// 新合同显式 null 可以清空价格并关闭分层，而不是被当作旧字段省略。
	const clear = `{"model":"x","pricing_style":"claude","base_prices":{"input":1,"output":2,"cache_read":3,"cache_write":5,"cache_write_long":null},"cache_write_default_tier":null,"model_multiplier":1,"conditional_multipliers":[],"branches":[]}`
	var cleared pricing.ModelPricingConfig
	if err := json.Unmarshal([]byte(clear), &cleared); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.SavePricingModel(ctx, cleared); err != nil {
		t.Fatal(err)
	}
	again, _ = catalog.Snapshot().PricingModelConfig("x")
	if again.BasePrices.CacheWriteLong != nil || again.CacheWriteDefaultTier != nil {
		t.Fatalf("explicit clear/disable failed: %+v", again)
	}
	// 对已关闭分层的 Claude 模型再用省略字段的旧请求保存，必须维持关闭状态（不重新开启）。
	const oldAfterDisable = `{"model":"x","pricing_style":"claude","base_prices":{"input":1,"output":2,"cache_read":3,"cache_write":7},"model_multiplier":1,"conditional_multipliers":[],"branches":[]}`
	var legacyAfterDisable pricing.ModelPricingConfig
	if err := json.Unmarshal([]byte(oldAfterDisable), &legacyAfterDisable); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.SavePricingModel(ctx, legacyAfterDisable); err != nil {
		t.Fatal(err)
	}
	again, _ = catalog.Snapshot().PricingModelConfig("x")
	if again.CacheWriteDefaultTier != nil || again.BasePrices.CacheWrite != 7 {
		t.Fatalf("legacy save re-enabled disabled claude tiered cache: %+v", again)
	}
}

func TestTieredCachePricingDecoupledFromStyle(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	provider, catalog := newCatalogPricingService(t, db)
	ctx := context.Background()

	// OpenAI 风格支持开启分层并保存 short/long 及长档单价（含 0 免费），省略字段更新时保留原值。
	const openaiTiered = `{"model":"gpt-6","pricing_style":"openai","base_prices":{"input":10,"output":30,"cache_read":1,"cache_write":12.5,"cache_write_long":25},"cache_write_default_tier":"long","model_multiplier":1,"conditional_multipliers":[],"branches":[{"id":"b","name":"B","context":{"type":"gt","threshold":100},"period":{"type":"all"},"prices":{"input":20,"output":40,"cache_read":2,"cache_write":25,"cache_write_long":0}}]}`
	var input pricing.ModelPricingConfig
	if err := json.Unmarshal([]byte(openaiTiered), &input); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.SavePricingModel(ctx, input); err != nil {
		t.Fatalf("save openai tiered model: %v", err)
	}
	got, ok := catalog.Snapshot().PricingModelConfig("gpt-6")
	if !ok || got.PricingStyle != "openai" || got.CacheWriteDefaultTier == nil || *got.CacheWriteDefaultTier != "long" ||
		got.BasePrices.CacheWriteLong == nil || *got.BasePrices.CacheWriteLong != 25 ||
		len(got.Branches) != 1 || got.Branches[0].Prices.CacheWriteLong == nil || *got.Branches[0].Prices.CacheWriteLong != 0 {
		t.Fatalf("unexpected openai tiered config: %+v", got)
	}

	// 旧请求省略 cache_write_default_tier 与 cache_write_long 时，保留 OpenAI 已开启的分层与分支长档价。
	const openaiLegacy = `{"model":"gpt-6","pricing_style":"openai","base_prices":{"input":11,"output":30,"cache_read":1,"cache_write":12.5},"model_multiplier":1,"conditional_multipliers":[],"branches":[{"id":"b","name":"B","context":{"type":"gt","threshold":100},"period":{"type":"all"},"prices":{"input":21,"output":40,"cache_read":2,"cache_write":25}}]}`
	var legacy pricing.ModelPricingConfig
	if err := json.Unmarshal([]byte(openaiLegacy), &legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.SavePricingModel(ctx, legacy); err != nil {
		t.Fatal(err)
	}
	got, _ = catalog.Snapshot().PricingModelConfig("gpt-6")
	if got.CacheWriteDefaultTier == nil || *got.CacheWriteDefaultTier != "long" || got.BasePrices.CacheWriteLong == nil || *got.BasePrices.CacheWriteLong != 25 || got.Branches[0].Prices.CacheWriteLong == nil || *got.Branches[0].Prices.CacheWriteLong != 0 {
		t.Fatalf("legacy save lost openai tiered cache settings: %+v", got)
	}

	// 新建 Claude 模型显式传 cache_write_default_tier: null 时直接关闭分层。
	const claudeDisabled = `{"model":"claude-flat","pricing_style":"claude","base_prices":{"input":3,"output":15,"cache_read":0.3,"cache_write":3.75,"cache_write_long":null},"cache_write_default_tier":null,"model_multiplier":1,"conditional_multipliers":[],"branches":[]}`
	var flat pricing.ModelPricingConfig
	if err := json.Unmarshal([]byte(claudeDisabled), &flat); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.SavePricingModel(ctx, flat); err != nil {
		t.Fatalf("save new claude with explicit null tier: %v", err)
	}
	flatGot, _ := catalog.Snapshot().PricingModelConfig("claude-flat")
	if flatGot.CacheWriteDefaultTier != nil || flatGot.BasePrices.CacheWriteLong != nil {
		t.Fatalf("expected new claude with explicit null to stay disabled: %+v", flatGot)
	}
}

func TestCacheTTLPricingNewModelDefaults(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	provider, _ := newCatalogPricingService(t, db)
	for _, style := range []string{"claude", "openai"} {
		config := completeServiceConfig(style, 1)
		config.PricingStyle = style
		if _, err := provider.SavePricingModel(context.Background(), config); err != nil {
			t.Fatal(err)
		}
	}
	result, err := provider.ListPricingModels(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, config := range result.Models {
		if config.BasePrices.CacheWriteLong != nil {
			t.Fatalf("new price must be null: %+v", config)
		}
		if config.PricingStyle == "claude" && (config.CacheWriteDefaultTier == nil || *config.CacheWriteDefaultTier != "short") || config.PricingStyle == "openai" && config.CacheWriteDefaultTier != nil {
			t.Fatalf("wrong default tier: %+v", config)
		}
	}
}
