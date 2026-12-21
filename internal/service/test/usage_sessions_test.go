package test

import (
	"context"
	"math"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/service"
	"cpa-usage-keeper/internal/service/dto"
)

func TestUsageSessionsKeepPersistedCostsAcrossModelAliases(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	snapshot, err := pricing.CompileSnapshot([]pricing.ModelConfig{
		{Pricing: entities.ModelPriceSetting{Model: "openai-alias", PricingStyle: "openai", PromptPricePer1M: 999, PriceMultiplier: new(1.0)}},
		{Pricing: entities.ModelPriceSetting{Model: "claude-alias", PricingStyle: "claude", PromptPricePer1M: 999, PriceMultiplier: new(1.0)}},
	})
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now()
	start, end := at.Add(-time.Hour), at.Add(time.Hour)
	for _, alias := range []string{"openai-alias", "claude-alias"} {
		e := entities.UsageEvent{APIGroupKey: "a", SessionID: "root", Timestamp: at, Model: "canonical", ModelAlias: new(alias), InputTokens: 1000, CostUSD: new(0.125), CostAvailable: new(true)}
		if err := db.Create(&e).Error; err != nil {
			t.Fatal(err)
		}
	}
	usage := service.NewUsageService(db, pricing.NewCatalog(snapshot)).(service.UsageSessionsProvider)
	page, err := usage.ListUsageSessions(context.Background(), dto.UsageSessionsFilter{Time: dto.UsageFilter{StartTime: &start, EndTime: &end}})
	if err != nil {
		t.Fatal(err)
	}
	if row := page.Sessions[0]; math.Abs(row.KnownCostUSD-0.25) > 1e-9 || len(row.Models) != 1 || row.Models[0].ModelAlias != "" {
		t.Fatalf("different aliases must not split models or reprice costs: %+v", row)
	}
}

func TestUsageSessionsServiceRatesAndUnknownCosts(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	at := time.Now()
	start, end := at.Add(-time.Hour), at.Add(time.Hour)
	events := []entities.UsageEvent{
		{APIGroupKey: "a", SessionID: "root", Timestamp: at, UserAgent: new("DeepSeek-Harness/1.0"), InputTokens: 100, CacheReadTokens: 90, LatencyMS: 0, TTFTMS: new(int64(10)), CostUSD: new(0.0), CostAvailable: new(false)},
		{APIGroupKey: "a", SessionID: "child", ParentSessionID: new("root"), Timestamp: at.Add(2 * time.Hour), InputTokens: 300, CacheReadTokens: 30, LatencyMS: 100, TTFTMS: new(int64(30)), Failed: true, CostUSD: new(0.0), CostAvailable: new(false)},
		{APIGroupKey: "b", SessionID: "zero", Timestamp: at, LatencyMS: -1, CostUSD: new(0.0), CostAvailable: new(true)},
	}
	if err := db.Create(&events).Error; err != nil {
		t.Fatal(err)
	}
	usage := service.NewUsageService(db, pricing.NewCatalog(pricing.EmptySnapshot())).(service.UsageSessionsProvider)
	page, err := usage.ListUsageSessions(context.Background(), dto.UsageSessionsFilter{Time: dto.UsageFilter{StartTime: &start, EndTime: &end}})
	if err != nil {
		t.Fatal(err)
	}
	root := page.Sessions[0]
	if root.RootSessionID != "root" || root.ClientID != "deepseek-harness" || root.LatencyAvgMS == nil || math.Abs(*root.LatencyAvgMS-50) > 1e-9 || root.TTFTAvgMS == nil || math.Abs(*root.TTFTAvgMS-20) > 1e-9 || root.CacheReadRate == nil || math.Abs(*root.CacheReadRate-30) > 1e-9 || root.UnpricedCount != 2 || root.KnownCostUSD != 0 || root.SuccessCount != 1 || root.FailedCount != 1 {
		t.Fatalf("root=%+v", root)
	}
	zero := page.Sessions[1]
	if zero.LatencyAvgMS != nil || zero.TTFTAvgMS != nil || zero.CacheReadRate != nil || zero.UnpricedCount != 0 || zero.KnownCostUSD != 0 {
		t.Fatalf("zero=%+v", zero)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := usage.ListUsageSessions(ctx, dto.UsageSessionsFilter{Time: dto.UsageFilter{StartTime: &start, EndTime: &end}}); err == nil {
		t.Fatal("canceled query must return error")
	}
}
