package test

import (
	"context"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
)

func TestUsageCostRecalculationPageLoadsCacheTTLBuckets(t *testing.T) {
	writer, reader := openRecalculationPools(t)
	when := time.Date(2026, 9, 23, 10, 15, 0, 0, time.Local)
	short, long := int64(0), int64(7)
	event := entities.UsageEvent{EventKey: "ttl", Timestamp: when, CacheCreationShortTokens: &short, CacheCreationLongTokens: &long, CostUSD: recalcCost(2), CostAvailable: recalcAvailable(true)}
	if err := writer.Create(&event).Error; err != nil {
		t.Fatal(err)
	}
	scope := repository.UsageCostRecalculationScope{Start: when.Add(-time.Hour), End: when.Add(time.Hour), MaxEventID: event.ID}
	page, _, _, err := repository.LoadUsageCostRecalculationPage(context.Background(), reader, scope, 0)
	if err != nil || len(page) != 1 || page[0].CacheCreationShortTokens == nil || *page[0].CacheCreationShortTokens != 0 || page[0].CacheCreationLongTokens == nil || *page[0].CacheCreationLongTokens != 7 {
		t.Fatalf("page lost TTL values: %+v %v", page, err)
	}
	var stored entities.UsageEvent
	if err := writer.First(&stored, event.ID).Error; err != nil || stored.CostUSD == nil || *stored.CostUSD != 2 {
		t.Fatalf("read changed historical cost: %+v %v", stored, err)
	}
}
