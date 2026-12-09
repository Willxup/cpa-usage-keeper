package test

import (
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	keeperapi "cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
	"gorm.io/gorm"
)

func TestUsageEventCSVExportImportPreservesCacheTiersAndCost(t *testing.T) {
	sourceDB, targetDB := openAPITestDatabase(t), openAPITestDatabase(t)
	const model = "gpt-tiered"
	catalogFor := func(db *gorm.DB) *pricing.Catalog {
		t.Helper()
		price := entities.ModelPriceSetting{
			Model: model, PricingStyle: entities.ModelPricingStyleOpenAI,
			CacheWritePricePer1M: 5, CacheWriteLongPricePer1M: new(10.0),
			CacheWriteDefaultTier: new(entities.CacheWriteTierShort),
		}
		if err := db.Create(&price).Error; err != nil {
			t.Fatal(err)
		}
		snapshot, err := repository.LoadPricingSnapshot(t.Context(), db)
		if err != nil {
			t.Fatal(err)
		}
		return pricing.NewCatalog(snapshot)
	}
	source := keeperapi.NewRouter(nil, nil, service.NewUsageService(sourceDB, catalogFor(sourceDB)), nil, keeperapi.AuthConfig{}, nil, "")
	syncer := service.NewSyncServiceWithOptions(targetDB, service.SyncServiceOptions{PricingCatalog: catalogFor(targetDB)})
	target := keeperapi.NewRouter(nil, nil, nil, nil, keeperapi.AuthConfig{}, nil, "", keeperapi.OptionalProviders{
		UsageEventImport: service.NewUsageEventImportService(syncer),
	})
	selection := createUsageEventImportTarget(t, targetDB)

	const writeTokens = 1_000_000
	at := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)
	type pricedEvent struct {
		request     string
		short, long *int64
		cost        float64
	}
	want := []pricedEvent{
		{"only-short", new(int64(writeTokens)), new(int64(0)), 5},
		{"only-long", new(int64(0)), new(int64(writeTokens)), 10},
		{"both-tiers", new(int64(400_000)), new(int64(600_000)), 8},
		{"long-and-unknown", nil, new(int64(200_000)), 6},
	}
	onlineEvents := make([]entities.UsageEvent, 0, len(want))
	for i, event := range want {
		onlineEvents = append(onlineEvents, entities.UsageEvent{
			EventKey: event.request, RequestID: event.request, Model: model,
			Timestamp: at.Add(time.Duration(i) * time.Minute), InputTokens: writeTokens, TotalTokens: writeTokens,
			CacheCreationTokens: writeTokens, CacheCreationShortTokens: event.short, CacheCreationLongTokens: event.long,
			CostUSD: new(event.cost), CostAvailable: new(true),
		})
	}
	if _, _, err := repository.InsertUsageEvents(sourceDB, onlineEvents); err != nil {
		t.Fatal(err)
	}
	export := serveAPIGet(source, "/api/v1/usage/events/export?range=24h&format=csv")
	if export.Code != http.StatusOK {
		t.Fatalf("export failed: %d %s", export.Code, export.Body.String())
	}
	upload := func(name, contents string, count int) {
		t.Helper()
		response := httptest.NewRecorder()
		target.ServeHTTP(response, usageEventImportRequest(t, usageEventImportTestPath, name, contents, selection))
		result := decodeUsageEventImportResult(t, response)
		if result.TotalRows != count || result.ImportedCount != count || result.SkippedCount != 0 {
			t.Fatalf("%s import: %+v, want %d imported rows", name, result, count)
		}
	}
	upload("exported.csv", export.Body.String(), len(want))

	// 旧文件不带分桶列，仍按总量和默认短档计费。
	upload("legacy.csv", fmt.Sprintf("timestamp,model,input_tokens,output_tokens,cache_creation_tokens,request_id\n%s,%s,%d,0,%d,legacy\n",
		at.Format(time.RFC3339), model, writeTokens, writeTokens), 1)
	want = append(want, pricedEvent{"legacy", nil, nil, 5})

	for _, expected := range want {
		var event entities.UsageEvent
		if err := targetDB.Where("request_id = ?", expected.request).Take(&event).Error; err != nil {
			t.Fatal(err)
		}
		if event.CacheCreationTokens != writeTokens || !reflect.DeepEqual(event.CacheCreationShortTokens, expected.short) || !reflect.DeepEqual(event.CacheCreationLongTokens, expected.long) {
			t.Errorf("%s: imported cache counts differ from the file", expected.request)
		}
		if event.CostUSD == nil || event.CostAvailable == nil || !*event.CostAvailable {
			t.Errorf("%s: expected persisted cost to be available", expected.request)
		} else if math.Abs(*event.CostUSD-expected.cost) > 1e-9 {
			t.Errorf("%s: imported cost $%g, want $%g", expected.request, *event.CostUSD, expected.cost)
		}
	}
}
