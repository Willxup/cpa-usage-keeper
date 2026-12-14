package test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/cpa/dto/models"
	"cpa-usage-keeper/internal/cpa/dto/response"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	servicedto "cpa-usage-keeper/internal/service/dto"
)

// 模拟 models.dev 的两个可信来源：前者缺写入报价，后者明确为零。
const trustedCacheWriteSamples = `{
 "anthropic":{"id":"anthropic","name":"Anthropic","models":{"claude-opus-4-7-thinking":{"id":"claude-opus-4-7-thinking","name":"claude-opus-4-7-thinking","family":"claude-opus","cost":{"input":5,"output":25}}}},
 "openrouter":{"id":"openrouter","name":"OpenRouter","models":{"claude-haiku-4-5":{"id":"claude-haiku-4-5","name":"Agentic Chat (Claude Haiku 4.5)","family":"claude-haiku","cost":{"input":0,"output":0,"cache_read":0,"cache_write":0}}}}
}`

func TestPricingSyncUnquotedClaude5mPreservesCurrentPrice(t *testing.T) {
	originalTransport := http.DefaultTransport
	http.DefaultTransport = pricingReviewTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(trustedCacheWriteSamples))}, nil
	})
	t.Cleanup(func() { http.DefaultTransport = originalTransport })
	db := openUsageServiceTestDatabase(t)
	provider := newPricingTestProvider(t, db, pricing.NewCatalog(pricing.EmptySnapshot()),
		stubModelsFetcher{result: &response.ModelsResult{Payload: models.ModelsResponse{Data: []models.ModelInfo{
			{ID: "claude-opus-4-7-thinking"}, {ID: "claude-haiku-4-5"},
		}}}})
	ctx := context.Background()
	config := completeServiceConfig("claude-opus-4-7-thinking", 1)
	config.PricingStyle = "claude"
	config.BasePrices.CacheWrite = 7
	hour, tier := 8.0, "long"
	config.BasePrices.CacheWriteLong, config.CacheWriteDefaultTier = &hour, &tier
	if _, err := provider.SavePricingModel(ctx, config); err != nil {
		t.Fatal(err)
	}
	cost, available := 12.5, true
	event := entities.UsageEvent{EventKey: "existing-cost", Model: config.Model, Timestamp: time.Now(), CostUSD: &cost, CostAvailable: &available}
	if err := db.Create(&event).Error; err != nil {
		t.Fatal(err)
	}
	preview, err := provider.FetchPricingSync(ctx, "models-dev")
	if err != nil || len(preview.Matches) != 2 {
		t.Fatalf("fetch trusted source examples: %+v %v", preview, err)
	}
	var missing, zero servicedto.PricingSyncFetchMatch
	for _, match := range preview.Matches {
		switch match.Model {
		case config.Model:
			missing = match
		case "claude-haiku-4-5":
			zero = match
		}
	}
	if !missing.CacheWriteUnquoted || missing.BasePrices.CacheWrite != 7 || missing.BasePrices.CacheWriteLong != nil {
		t.Fatalf("source absence was treated as a zero quote: %+v", missing)
	}
	if zero.CacheWriteUnquoted || zero.PricingStyle != "claude" || zero.BasePrices.CacheWrite != 0 {
		t.Fatalf("source explicit zero was not retained: %+v", zero)
	}
	zeroConfig := completeServiceConfig(zero.Model, 1)
	zeroConfig.PricingStyle = "claude"
	zeroConfig.BasePrices.CacheWrite, zeroConfig.BasePrices.CacheWriteLong = 5, &hour
	if _, err := provider.SavePricingModel(ctx, zeroConfig); err != nil {
		t.Fatal(err)
	}
	zeroResult, err := provider.ApplyPricingSync(ctx, servicedto.PricingSyncApplyRequest{Source: "models-dev", Items: []servicedto.PricingSyncApplyItem{{
		Model: zero.Model, PricingStyle: zero.PricingStyle, BasePrices: zero.BasePrices, CacheWriteUnquoted: zero.CacheWriteUnquoted,
	}}})
	if err != nil || len(zeroResult.Models) != 1 || zeroResult.Models[0].BasePrices.CacheWrite != 0 || zeroResult.Models[0].BasePrices.CacheWriteLong == nil || *zeroResult.Models[0].BasePrices.CacheWriteLong != 8 {
		t.Fatalf("explicit zero quote did not update only 5m: %+v %v", zeroResult, err)
	}
	// 审核期间可能有另一轮保存；缺报价不能覆盖事务内更新后的 5m 单价。
	config.BasePrices.CacheWrite = 9
	if _, err := provider.SavePricingModel(ctx, config); err != nil {
		t.Fatal(err)
	}
	result, err := provider.ApplyPricingSync(ctx, servicedto.PricingSyncApplyRequest{Source: "models-dev", Items: []servicedto.PricingSyncApplyItem{{
		Model: missing.Model, PricingStyle: missing.PricingStyle, BasePrices: missing.BasePrices, CacheWriteUnquoted: true,
	}}})
	if err != nil || len(result.Models) != 1 || result.Models[0].BasePrices.CacheWrite != 9 || result.Models[0].BasePrices.CacheWriteLong == nil || *result.Models[0].BasePrices.CacheWriteLong != 8 || *result.Models[0].CacheWriteDefaultTier != "long" {
		t.Fatalf("apply missing quote changed current values: %+v %v", result, err)
	}
	// 即使字段将被保留，调用方发送的非法价格也不能绕过原有校验。
	invalid := missing.BasePrices
	invalid.CacheWrite = -1
	if _, err := provider.ApplyPricingSync(ctx, servicedto.PricingSyncApplyRequest{Source: "models-dev", Items: []servicedto.PricingSyncApplyItem{{
		Model: missing.Model, PricingStyle: missing.PricingStyle, BasePrices: invalid, CacheWriteUnquoted: true,
	}}}); err == nil {
		t.Fatal("negative unquoted price was accepted")
	}
	// 用户明确编辑后的零价仍是有效更新，不受来源缺价状态影响。
	missing.BasePrices.CacheWrite = 0
	result, err = provider.ApplyPricingSync(ctx, servicedto.PricingSyncApplyRequest{Source: "models-dev", Items: []servicedto.PricingSyncApplyItem{{
		Model: missing.Model, PricingStyle: missing.PricingStyle, BasePrices: missing.BasePrices,
	}}})
	if err != nil || result.Models[0].BasePrices.CacheWrite != 0 {
		t.Fatalf("explicit zero edit was not applied: %+v %v", result, err)
	}
	var after entities.UsageEvent
	if err := db.First(&after, event.ID).Error; err != nil || after.CostUSD == nil || *after.CostUSD != cost {
		t.Fatalf("sync changed existing cost: %+v %v", after, err)
	}
}

func TestPricingSyncUnquotedCacheWireAndOpenAIBehavior(t *testing.T) {
	var request servicedto.PricingSyncApplyRequest
	raw := `{"source":"models-dev","items":[{"model":"openai-model","pricing_style":"claude","base_prices":{"input":1,"output":2,"cache_read":0,"cache_write":0},"cache_write_unquoted":true}]}`
	if err := json.Unmarshal([]byte(raw), &request); err != nil || !request.Items[0].CacheWriteUnquoted {
		t.Fatalf("unquoted marker did not survive API JSON: %+v %v", request, err)
	}
	db := openUsageServiceTestDatabase(t)
	provider, _ := newCatalogPricingService(t, db)
	config := completeServiceConfig("openai-model", 1)
	config.BasePrices.CacheWrite = 7
	if _, err := provider.SavePricingModel(context.Background(), config); err != nil {
		t.Fatal(err)
	}
	// 来源缺通用 cache_write 且未手动编辑时，所有存量模型（含 OpenAI）均保留原 cache_write。
	result, err := provider.ApplyPricingSync(context.Background(), request)
	if err != nil || len(result.Models) != 1 || result.Models[0].PricingStyle != "openai" || result.Models[0].BasePrices.CacheWrite != 7 {
		t.Fatalf("OpenAI existing cache_write was not preserved when unquoted: %+v %v", result, err)
	}
	// 用户手动编辑为 0（cache_write_unquoted=false）时正常覆盖为 0。
	request.Items[0].CacheWriteUnquoted = false
	result, err = provider.ApplyPricingSync(context.Background(), request)
	if err != nil || len(result.Models) != 1 || result.Models[0].BasePrices.CacheWrite != 0 {
		t.Fatalf("explicit zero edit on OpenAI was not applied: %+v %v", result, err)
	}
}
