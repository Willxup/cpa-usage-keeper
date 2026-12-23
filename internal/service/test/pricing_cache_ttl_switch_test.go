package test

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"cpa-usage-keeper/internal/pricing"
)

// 模拟完整客户端与旧客户端的 JSON 合同：切换风格时省略、null 和 0 必须分别处理。
func TestPricingStyleSwitchPreservesCacheTTLFieldPresence(t *testing.T) {
	zero, six := 0.0, 6.0
	for _, tc := range []struct {
		name, hourField string
		want            *float64
	}{
		{"legacy omission preserves price", "", &six},
		{"explicit null clears price", `,"cache_write_long":null`, nil},
		{"explicit zero saves free price", `,"cache_write_long":0`, &zero},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := openUsageServiceTestDatabase(t)
			provider, _ := newCatalogPricingService(t, db)
			ctx := context.Background()
			save := func(raw string) {
				t.Helper()
				var config pricing.ModelPricingConfig
				if err := json.Unmarshal([]byte(raw), &config); err != nil {
					t.Fatal(err)
				}
				if _, err := provider.SavePricingModel(ctx, config); err != nil {
					t.Fatal(err)
				}
			}
			read := func() pricing.ModelPricingConfig {
				t.Helper()
				list, err := provider.ListPricingModels(ctx)
				if err != nil || len(list.Models) != 1 {
					t.Fatalf("read saved pricing: %+v %v", list, err)
				}
				return list.Models[0]
			}
			check := func(model pricing.ModelPricingConfig, style string) {
				t.Helper()
				got := model.BasePrices.CacheWriteLong
				if model.PricingStyle != style || (got == nil) != (tc.want == nil) || got != nil && *got != *tc.want {
					t.Fatalf("style/long = %s/%v, want %s/%v", model.PricingStyle, got, style, tc.want)
				}
				if len(model.Branches) != 1 || model.Branches[0].Prices.CacheWriteLong == nil || *model.Branches[0].Prices.CacheWriteLong != 9 {
					t.Fatalf("unchanged branch long price lost: %+v", model.Branches)
				}
			}
			const legacyBranch = `[{"id":"b","name":"B","context":{"type":"gt","threshold":5},"period":{"type":"all"},"prices":{"input":1,"output":2,"cache_read":3,"cache_write":4}}]`
			const pricedBranch = `[{"id":"b","name":"B","context":{"type":"gt","threshold":5},"period":{"type":"all"},"prices":{"input":1,"output":2,"cache_read":3,"cache_write":4,"cache_write_long":9}}]`
			save(fmt.Sprintf(`{"model":"x","pricing_style":"claude","base_prices":{"input":1,"output":2,"cache_read":3,"cache_write":4,"cache_write_long":6},"model_multiplier":1,"conditional_multipliers":[],"branches":%s}`, pricedBranch))
			// 更新时沿用旧分支合同，确认省略的分支价也不被清空。
			save(fmt.Sprintf(`{"model":"x","pricing_style":"openai","base_prices":{"input":1,"output":2,"cache_read":3,"cache_write":4%s},"model_multiplier":1,"conditional_multipliers":[],"branches":%s}`, tc.hourField, legacyBranch))
			observed := read()
			check(observed, "openai")
			// 通过序列化后的服务响应切回 Claude，确认真实重读不会恢复已清除的旧价。
			observed.PricingStyle = "claude"
			wire, err := json.Marshal(observed)
			if err != nil {
				t.Fatal(err)
			}
			save(string(wire))
			check(read(), "claude")
		})
	}
}
