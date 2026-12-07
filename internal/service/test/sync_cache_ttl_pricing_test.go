package test

import (
	"context"
	"testing"

	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/service"
)

func TestSyncCacheTTLFeesPreserveNormalizedTokensAndMalformedUsage(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	provider, catalog := newCatalogPricingService(t, db)
	config := completeServiceConfig("priced", 4)
	config.PricingStyle = "claude"
	config.BasePrices = pricing.BasePrices{Input: 4, Output: 6, CacheRead: .5, CacheWrite: 1}
	hour, tier := 3.0, "long"
	config.BasePrices.CacheWriteLong = &hour
	config.CacheWriteDefaultTier = &tier
	if _, err := provider.SavePricingModel(context.Background(), config); err != nil {
		t.Fatal(err)
	}
	seedRedisInboxMessagesForTest(t, db,
		`{"model":"priced","executor_type":"ClaudeExecutor","execution_id":"one","request_id":"mixed","tokens":{"input_tokens":80,"output_tokens":20,"cache_read_tokens":30,"cache_creation_tokens":10,"cache_creation_5m_tokens":4,"cache_creation_1h_tokens":6,"total_tokens":140}}`,
		`{"model":"priced","executor_type":"ClaudeExecutor","execution_id":"two","request_id":"malformed","tokens":{"input_tokens":80,"output_tokens":20,"cache_read_tokens":30,"cache_creation_tokens":10,"cache_creation_5m_tokens":4,"cache_creation_1h_tokens":"bad","total_tokens":140}}`,
	)
	syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: catalog, UsageAggregationNotifier: &recordingUsageAggregationNotifier{}})
	result, err := syncer.ProcessRedisUsageInbox(context.Background())
	if err != nil || result == nil || result.InsertedEvents != 2 {
		t.Fatalf("process: %+v %v", result, err)
	}
	mixed := loadTokenProcessorSyncEvent(t, db, "mixed")
	if mixed.InputTokens != 120 || mixed.OutputTokens != 20 || mixed.TotalTokens != 140 || mixed.CacheCreationShortTokens == nil || *mixed.CacheCreationShortTokens != 4 || mixed.CacheCreationLongTokens == nil || *mixed.CacheCreationLongTokens != 6 {
		t.Fatalf("mixed tokens: %+v", mixed)
	}
	assertStoredSyncFee(t, mixed, 477.0/1_000_000, true)
	bad := loadTokenProcessorSyncEvent(t, db, "malformed")
	if bad.CacheCreationShortTokens == nil || *bad.CacheCreationShortTokens != 4 || bad.CacheCreationLongTokens != nil {
		t.Fatalf("malformed buckets: %+v", bad)
	}
	// 不可解码的 1h 桶视为缺失，已知 5m 与未分类余量仍分别计价。
	assertStoredSyncFee(t, bad, 477.0/1_000_000, true)
}

func TestSyncStoresOpenAI30m12hBucketsAndClearsConflictingProtocols(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	provider, catalog := newCatalogPricingService(t, db)
	config := completeServiceConfig("gpt-6", 4)
	config.PricingStyle = "openai"
	config.BasePrices = pricing.BasePrices{Input: 4, Output: 6, CacheRead: .5, CacheWrite: 1}
	if _, err := provider.SavePricingModel(context.Background(), config); err != nil {
		t.Fatal(err)
	}
	seedRedisInboxMessagesForTest(t, db,
		`{"model":"gpt-6","executor_type":"OpenAIResponsesExecutor","execution_id":"oai-1","request_id":"oai-tiered","tokens":{"input_tokens":120,"output_tokens":20,"cache_read_tokens":30,"cache_creation_tokens":10,"cache_creation_30m_tokens":0,"cache_creation_12h_tokens":10,"total_tokens":140}}`,
		`{"model":"gpt-6","executor_type":"OpenAIResponsesExecutor","execution_id":"oai-2","request_id":"oai-conflict","tokens":{"input_tokens":120,"output_tokens":20,"cache_read_tokens":30,"cache_creation_tokens":10,"cache_creation_5m_tokens":3,"cache_creation_30m_tokens":4,"cache_creation_12h_tokens":6,"total_tokens":140}}`,
	)
	syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: catalog, UsageAggregationNotifier: &recordingUsageAggregationNotifier{}})
	result, err := syncer.ProcessRedisUsageInbox(context.Background())
	if err != nil || result == nil || result.InsertedEvents != 2 {
		t.Fatalf("process: %+v %v", result, err)
	}
	tiered := loadTokenProcessorSyncEvent(t, db, "oai-tiered")
	if tiered.InputTokens != 120 || tiered.OutputTokens != 20 || tiered.CacheReadTokens != 30 || tiered.CacheCreationTokens != 10 || tiered.TotalTokens != 140 {
		t.Fatalf("30m/12h fields altered normalized totals: %+v", tiered)
	}
	if tiered.CacheCreationShortTokens == nil || *tiered.CacheCreationShortTokens != 0 || tiered.CacheCreationLongTokens == nil || *tiered.CacheCreationLongTokens != 10 {
		t.Fatalf("expected explicit 0 short and 10 long stored even before tiered pricing enabled: %+v", tiered)
	}
	conflict := loadTokenProcessorSyncEvent(t, db, "oai-conflict")
	if conflict.CacheCreationShortTokens != nil || conflict.CacheCreationLongTokens != nil {
		t.Fatalf("expected conflicting cross-protocol buckets cleared to NULL: %+v", conflict)
	}
}
