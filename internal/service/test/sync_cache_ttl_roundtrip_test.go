package test

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
)

// 可选桶类型错误等价于缺失；入库前后使用同一价格快照时，已知桶和未分类余量必须一致计费。
func TestSyncMalformedCacheTTLBucketsRoundTrip(t *testing.T) {
	zero, fourHundred, eightHundred, full, negative := int64(0), int64(400_000), int64(800_000), int64(1_000_000), int64(-1)
	hourPrice, branchHourPrice, freeHour := 6.0, 20.0, 0.0
	for _, tc := range []struct {
		name, tier, rawFive, rawHour string
		five, hour                   *int64
		priceHour                    *float64
		write                        int64
		branchPrice                  string // empty means base; priced, missing or free select a time/context branch
		modelMultiplier              float64
		want                         float64
		available                    bool
	}{
		{"bad 5m and full 1h", "short", `"bad"`, `1000000`, nil, &full, &hourPrice, 1_000_000, "", 1, 6, true},
		{"bad 5m and required missing 1h price", "short", `"bad"`, `1000000`, nil, &full, nil, 1_000_000, "", 1, 0, false},
		{"bad 5m and explicit zero 1h price", "short", `"bad"`, `1000000`, nil, &full, &freeHour, 1_000_000, "", 1, 0, true},
		{"bad 5m partial 1h default 5m", "short", `true`, `400000`, nil, &fourHundred, &hourPrice, 1_000_000, "", 1, 4.2, true},
		{"bad 5m partial 1h default 1h", "long", `[]`, `400000`, nil, &fourHundred, &hourPrice, 1_000_000, "", 1, 6, true},
		{"bad 1h partial 5m default 5m", "short", `400000`, `"bad"`, &fourHundred, nil, &hourPrice, 1_000_000, "", 1, 3, true},
		{"bad 1h partial 5m default 1h", "long", `400000`, `{}`, &fourHundred, nil, &hourPrice, 1_000_000, "", 1, 4.8, true},
		{"bad 5m explicit zero 1h", "short", `"bad"`, `0`, nil, &zero, nil, 1_000_000, "", 1, 3, true},
		{"bad 1h explicit zero 5m", "long", `0`, `"bad"`, &zero, nil, &hourPrice, 1_000_000, "", 1, 6, true},
		{"bad 5m absent 1h", "short", `"bad"`, ``, nil, nil, &hourPrice, 1_000_000, "", 1, 3, true},
		{"absent 5m bad 1h", "long", ``, `"bad"`, nil, nil, &hourPrice, 1_000_000, "", 1, 6, true},
		{"bad 5m null 1h", "long", `"bad"`, `null`, nil, nil, &hourPrice, 1_000_000, "", 1, 6, true},
		{"null 5m bad 1h", "short", `null`, `"bad"`, nil, nil, &hourPrice, 1_000_000, "", 1, 3, true},
		{"both bad default 5m", "short", `"bad"`, `"bad"`, nil, nil, &hourPrice, 1_000_000, "", 1, 3, true},
		{"both bad default 1h", "long", `"bad"`, `"bad"`, nil, nil, &hourPrice, 1_000_000, "", 1, 6, true},
		{"bad buckets and missing default 1h price", "long", `"bad"`, `"bad"`, nil, nil, nil, 1_000_000, "", 1, 0, false},
		{"bad 1h fully known 5m needs no 1h price", "long", `1000000`, `"bad"`, &full, nil, nil, 1_000_000, "", 1, 3, true},
		{"numeric overflow is absent", "short", `9223372036854775808`, `400000`, nil, &fourHundred, &hourPrice, 1_000_000, "", 1, 4.2, true},
		{"noninteger is absent", "short", `1.5`, `400000`, nil, &fourHundred, &hourPrice, 1_000_000, "", 1, 4.2, true},
		{"zero writes", "long", `"bad"`, `"bad"`, nil, nil, nil, 0, "", 1, 0, true},
		{"zero multiplier despite missing price", "short", `"bad"`, `1000000`, nil, &full, nil, 1_000_000, "", 0, 0, true},
		{"negative valid bucket still falls back", "short", `-1`, `400000`, &negative, &fourHundred, &hourPrice, 1_000_000, "", 1, 3, true},
		{"over total still falls back", "long", `800000`, `400000`, &eightHundred, &fourHundred, &hourPrice, 1_000_000, "", 1, 6, true},
		{"branch default 5m", "short", `"bad"`, `400000`, nil, &fourHundred, &hourPrice, 1_000_000, "priced", 1, 14, true},
		{"branch default 1h", "long", `400000`, `"bad"`, &fourHundred, nil, &hourPrice, 1_000_000, "priced", 1, 16, true},
		{"branch required price missing despite base price", "short", `"bad"`, `1000000`, nil, &full, &hourPrice, 1_000_000, "missing", 1, 0, false},
		{"branch explicit free 1h despite base price", "short", `"bad"`, `1000000`, nil, &full, &hourPrice, 1_000_000, "free", 1, 0, true},
		{"branch missing price not needed", "long", `1000000`, `"bad"`, &full, nil, &hourPrice, 1_000_000, "missing", 1, 10, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := openUsageServiceTestDatabase(t)
			provider, catalog := newCatalogPricingService(t, db)
			config := completeServiceConfig("priced", 3)
			config.PricingStyle = "claude"
			config.BasePrices.CacheWrite, config.BasePrices.CacheWriteLong = 3, tc.priceHour
			config.CacheWriteDefaultTier, config.ModelMultiplier = &tc.tier, tc.modelMultiplier
			if tc.branchPrice != "" {
				threshold, start, end := int64(10), "20:00", "08:00"
				var branchHour *float64
				switch tc.branchPrice {
				case "priced":
					branchHour = &branchHourPrice
				case "free":
					branchHour = &freeHour
				case "missing":
				default:
					t.Fatalf("unknown branch price mode %q", tc.branchPrice)
				}
				config.Branches = []pricing.PriceBranch{{ID: "night", Name: "Night",
					Context: pricing.ContextCondition{Type: pricing.ContextGT, Threshold: &threshold},
					Period:  pricing.PeriodCondition{Type: pricing.PeriodWindow, Start: &start, End: &end},
					Prices:  pricing.BasePrices{Input: 10, CacheWrite: 10, CacheWriteLong: branchHour},
				}}
			}
			if _, err := provider.SavePricingModel(context.Background(), config); err != nil {
				t.Fatal(err)
			}
			resolver := catalog.NewResolver()
			when := time.Date(2026, 9, 23, 21, 0, 0, 0, time.Local)
			fields := []string{}
			if tc.rawFive != "" {
				fields = append(fields, `"cache_creation_5m_tokens":`+tc.rawFive)
			}
			if tc.rawHour != "" {
				fields = append(fields, `"cache_creation_1h_tokens":`+tc.rawHour)
			}
			extra := ""
			if len(fields) > 0 {
				extra = "," + strings.Join(fields, ",")
			}
			payload := fmt.Sprintf(`{"timestamp":%q,"model":"priced","executor_type":"ClaudeExecutor","execution_id":"x","request_id":"event","tokens":{"input_tokens":0,"output_tokens":0,"cache_creation_tokens":%d,"total_tokens":%d%s}}`, when.Format(time.RFC3339), tc.write, tc.write, extra)
			rows := seedRedisInboxMessagesForTest(t, db, payload)
			syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: catalog, UsageAggregationNotifier: &recordingUsageAggregationNotifier{}})
			result, err := syncer.ProcessRedisUsageInbox(context.Background())
			if err != nil || result == nil || result.InsertedEvents != 1 {
				t.Fatalf("process valid usage with optional malformed field: %+v %v", result, err)
			}
			var inbox entities.RedisUsageInbox
			if err := db.First(&inbox, rows[0].ID).Error; err != nil || inbox.Status != repository.RedisUsageInboxStatusProcessed {
				t.Fatalf("usage was not processed normally: %+v %v", inbox, err)
			}
			event := loadTokenProcessorSyncEvent(t, db, "event")
			if event.InputTokens != tc.write || event.OutputTokens != 0 || event.TotalTokens != tc.write || event.CacheCreationTokens != tc.write ||
				!sameOptionalInt(event.CacheCreationShortTokens, tc.five) || !sameOptionalInt(event.CacheCreationLongTokens, tc.hour) {
				t.Fatalf("unexpected normalized or stored tokens: %+v", event)
			}
			if event.CostUSD == nil || event.CostAvailable == nil {
				t.Fatalf("initial fee was not stored: %+v", event)
			}
			scope := repository.UsageCostRecalculationScope{Start: when.Add(-time.Hour), End: when.Add(time.Hour), MaxEventID: event.ID}
			page, _, _, err := repository.LoadUsageCostRecalculationPage(context.Background(), db, scope, 0)
			if err != nil || len(page) != 1 {
				t.Fatalf("load cost projection: %+v %v", page, err)
			}
			if !sameOptionalInt(page[0].CacheCreationShortTokens, tc.five) || !sameOptionalInt(page[0].CacheCreationLongTokens, tc.hour) {
				t.Fatalf("cost projection changed bucket values: %+v", page[0])
			}
			fee := resolver.CalculateFee(repository.UsageEventCostSubject(page[0]))
			if fee.Available != *event.CostAvailable || math.Abs(fee.TotalCostUSD-*event.CostUSD) > 1e-9 {
				t.Fatalf("same snapshot gave different initial/readback costs: stored=%v/%v readback=%+v", *event.CostUSD, *event.CostAvailable, fee)
			}
			assertStoredSyncFee(t, event, tc.want, tc.available)
		})
	}
}

func TestSyncOpenAI30m12hAndFlatClaudeRoundTripAcrossTimezones(t *testing.T) {
	shortTier, longTier := "short", "long"
	longPrice, branchLongPrice := 25.0, 50.0
	for _, tc := range []struct {
		name, style, executor, fields string
		defaultTier                   *string
		longPrice                     *float64
		withBranch                    bool
		want                          float64
		available                     bool
	}{
		{
			name:        "openai 30m/12h mixed tiered",
			style:       "openai",
			executor:    "OpenAIResponsesExecutor",
			fields:      `,"cache_creation_30m_tokens":400000,"cache_creation_12h_tokens":600000`,
			defaultTier: &shortTier,
			longPrice:   &longPrice,
			want:        0.4*12.5 + 0.6*25.0,
			available:   true,
		},
		{
			name:        "openai 30m/12h time branch",
			style:       "openai",
			executor:    "OpenAIResponsesExecutor",
			fields:      `,"cache_creation_30m_tokens":400000,"cache_creation_12h_tokens":600000`,
			defaultTier: &shortTier,
			longPrice:   &longPrice,
			withBranch:  true,
			want:        0.4*20.0 + 0.6*50.0,
			available:   true,
		},
		{
			name:        "openai conflict falls back to default long tier",
			style:       "openai",
			executor:    "OpenAIResponsesExecutor",
			fields:      `,"cache_creation_5m_tokens":200000,"cache_creation_30m_tokens":400000,"cache_creation_12h_tokens":600000`,
			defaultTier: &longTier,
			longPrice:   &longPrice,
			want:        25.0,
			available:   true,
		},
		{
			name:        "openai tiered missing 12h price unavailable",
			style:       "openai",
			executor:    "OpenAIResponsesExecutor",
			fields:      `,"cache_creation_30m_tokens":0,"cache_creation_12h_tokens":1000000`,
			defaultTier: &shortTier,
			longPrice:   nil,
			want:        0,
			available:   false,
		},
		{
			name:        "claude tiered disabled ignores buckets and residual long price",
			style:       "claude",
			executor:    "ClaudeExecutor",
			fields:      `,"cache_creation_5m_tokens":0,"cache_creation_1h_tokens":1000000`,
			defaultTier: nil,
			longPrice:   &longPrice,
			want:        12.5,
			available:   true,
		},
		{
			name:        "claude tiered disabled ignores missing long price",
			style:       "claude",
			executor:    "ClaudeExecutor",
			fields:      `,"cache_creation_5m_tokens":0,"cache_creation_1h_tokens":1000000`,
			defaultTier: nil,
			longPrice:   nil,
			want:        12.5,
			available:   true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := openUsageServiceTestDatabase(t)
			provider, catalog := newCatalogPricingService(t, db)
			config := completeServiceConfig("priced-tiered", 12.5)
			config.PricingStyle = tc.style
			config.BasePrices.CacheWrite = 12.5
			config.BasePrices.CacheWriteLong = tc.longPrice
			config.CacheWriteDefaultTier = tc.defaultTier
			config.CacheWriteDefaultTierPresent = true
			if tc.withBranch {
				threshold, start, end := int64(10), "20:00", "08:00"
				config.Branches = []pricing.PriceBranch{{
					ID: "night", Name: "Night",
					Context: pricing.ContextCondition{Type: pricing.ContextGT, Threshold: &threshold},
					Period:  pricing.PeriodCondition{Type: pricing.PeriodWindow, Start: &start, End: &end},
					Prices:  pricing.BasePrices{Input: 20, Output: 40, CacheRead: 2, CacheWrite: 20, CacheWriteLong: &branchLongPrice},
				}}
			}
			if _, err := provider.SavePricingModel(context.Background(), config); err != nil {
				t.Fatal(err)
			}
			resolver := catalog.NewResolver()
			when := time.Date(2026, 9, 23, 21, 0, 0, 0, time.Local)
			inputTokens := int64(1_000_000)
			if tc.style == "claude" {
				// Claude executor 归一化会把 cache_creation_tokens 加到 input_tokens，传 0 保持总 input=1M。
				inputTokens = 0
			}
			payload := fmt.Sprintf(`{"timestamp":%q,"model":"priced-tiered","executor_type":%q,"execution_id":"tier-x","request_id":"tier-event","tokens":{"input_tokens":%d,"output_tokens":0,"cache_creation_tokens":1000000,"total_tokens":1000000%s}}`,
				when.Format(time.RFC3339), tc.executor, inputTokens, tc.fields)
			seedRedisInboxMessagesForTest(t, db, payload)
			syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: catalog, UsageAggregationNotifier: &recordingUsageAggregationNotifier{}})
			result, err := syncer.ProcessRedisUsageInbox(context.Background())
			if err != nil || result == nil || result.InsertedEvents != 1 {
				t.Fatalf("process: %+v %v", result, err)
			}
			event := loadTokenProcessorSyncEvent(t, db, "tier-event")
			scope := repository.UsageCostRecalculationScope{Start: when.Add(-time.Hour), End: when.Add(time.Hour), MaxEventID: event.ID}
			page, _, _, err := repository.LoadUsageCostRecalculationPage(context.Background(), db, scope, 0)
			if err != nil || len(page) != 1 {
				t.Fatalf("load recalculation page: %+v %v", page, err)
			}
			fee := resolver.CalculateFee(repository.UsageEventCostSubject(page[0]))
			if fee.Available != *event.CostAvailable || math.Abs(fee.TotalCostUSD-*event.CostUSD) > 1e-9 {
				t.Fatalf("initial vs readback mismatch: stored=%v/%v readback=%+v", *event.CostUSD, *event.CostAvailable, fee)
			}
			assertStoredSyncFee(t, event, tc.want, tc.available)
		})
	}
}
