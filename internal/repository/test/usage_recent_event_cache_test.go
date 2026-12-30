package test

import (
	. "cpa-usage-keeper/internal/repository"
	"sync"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
)

func TestUsageRecentEventCacheLoadsOnlyRecentProjectionAndDerivesFallbackLabels(t *testing.T) {
	withRepositoryTestLocation(t, "UTC")
	db := openTestDatabase(t)

	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	ttft := int64(120)
	events := []entities.UsageEvent{
		{
			EventKey:            "old-event",
			RequestID:           "old-request",
			APIGroupKey:         "provider-a",
			Provider:            "codex",
			AuthType:            "oauth",
			Model:               "gpt-5",
			Timestamp:           now.Add(-61 * time.Minute),
			Source:              "old@example.com",
			AuthIndex:           "auth-old",
			InputTokens:         1,
			OutputTokens:        2,
			ReasoningTokens:     3,
			CachedTokens:        4,
			CacheReadTokens:     5,
			CacheCreationTokens: 6,
			TotalTokens:         7,
		},
		{
			EventKey:    "too-old-event",
			RequestID:   "too-old-request",
			APIGroupKey: "provider-a",
			Provider:    "codex",
			AuthType:    "oauth",
			Model:       "gpt-5",
			Timestamp:   now.Add(-71 * time.Minute),
			Source:      "too-old@example.com",
			AuthIndex:   "auth-too-old",
			TotalTokens: 700,
		},
		{
			EventKey:            "credential-event",
			RequestID:           "credential-request",
			APIGroupKey:         "provider-a",
			Provider:            "codex",
			AuthType:            "oauth",
			Model:               "gpt-5",
			Timestamp:           now.Add(-30 * time.Minute),
			Source:              "auth-user@example.com",
			AuthIndex:           "auth-1",
			Failed:              true,
			LatencyMS:           500,
			TTFTMS:              &ttft,
			InputTokens:         10,
			OutputTokens:        20,
			ReasoningTokens:     30,
			CachedTokens:        40,
			CacheReadTokens:     50,
			CacheCreationTokens: 60,
			TotalTokens:         70,
		},
		{
			EventKey:    "provider-event",
			RequestID:   "provider-request",
			APIGroupKey: "provider-b",
			Provider:    "Claude Provider",
			AuthType:    "apikey",
			Model:       "claude-sonnet",
			Timestamp:   now.Add(-20 * time.Minute),
			Source:      "sk-provider",
			AuthIndex:   "provider-1",
			TotalTokens: 80,
		},
	}
	if _, _, err := InsertUsageEvents(db, events); err != nil {
		t.Fatalf("InsertUsageEvents returned error: %v", err)
	}

	cache, err := NewUsageRecentEventCache(db, UsageRecentEventCacheOptions{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatalf("NewUsageRecentEventCache returned error: %v", err)
	}
	t.Cleanup(cache.Close)

	cached, ok := cache.Events(now.Add(-70*time.Minute), now, false, "")
	if !ok {
		t.Fatal("expected recent cache to cover the default 70 minute window")
	}
	if len(cached) != 3 {
		t.Fatalf("expected 3 recent events in 70 minute cache, got %d: %+v", len(cached), cached)
	}

	oldCredential := cached[0]
	if oldCredential.AuthIndex != "auth-old" || oldCredential.TotalTokens != 7 {
		t.Fatalf("expected default cache window to keep 61 minute old event, got %+v", oldCredential)
	}

	credential := cached[1]
	if credential.APIGroupKey != "provider-a" || credential.Model != "gpt-5" || credential.AuthIndex != "auth-1" {
		t.Fatalf("unexpected credential event dimensions: %+v", credential)
	}
	if credential.IdentityFallbackKind != RecentUsageIdentityCredential || credential.IdentityFallbackLabel != "auth-user@example.com" {
		t.Fatalf("expected credential fallback to use source, got %+v", credential)
	}
	if !credential.Failed || credential.LatencyMS != 500 || credential.TTFTMS == nil || *credential.TTFTMS != 120 {
		t.Fatalf("unexpected credential latency fields: %+v", credential)
	}
	if credential.InputTokens != 10 || credential.OutputTokens != 20 || credential.ReasoningTokens != 30 ||
		credential.CachedTokens != 40 || credential.CacheReadTokens != 50 || credential.CacheCreationTokens != 60 || credential.TotalTokens != 70 {
		t.Fatalf("unexpected credential token fields: %+v", credential)
	}

	provider := cached[2]
	if provider.IdentityFallbackKind != RecentUsageIdentityAIProvider || provider.IdentityFallbackLabel != "Claude Provider" {
		t.Fatalf("expected ai provider fallback to use provider, got %+v", provider)
	}
}

func TestUsageRecentEventCacheLoadsNullableLegacyRow(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Now()
	cost, available := 0.25, true
	events := []entities.UsageEvent{{
		EventKey: "legacy", Timestamp: now.Add(-time.Minute), TotalTokens: 126, CostUSD: &cost, CostAvailable: &available,
	}}
	if _, _, err := InsertUsageEvents(db, events); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("UPDATE usage_events SET provider=NULL, auth_type=NULL, auth_index=NULL, source=NULL, latency_ms=NULL WHERE id=?", events[0].ID).Error; err != nil {
		t.Fatal(err)
	}
	cache, err := NewUsageRecentEventCache(db, UsageRecentEventCacheOptions{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(cache.Close)
	check := func() {
		t.Helper()
		got, ok := cache.EventsSince(now.Add(-time.Hour), "")
		if !ok || len(got) != 1 || got[0].TotalTokens != 126 || got[0].AuthIndex != "" || got[0].IdentityFallbackKind != RecentUsageIdentityUnknown || got[0].LatencyMS != 0 || got[0].TTFTMS != nil {
			t.Fatalf("legacy projection = %+v, valid = %t", got, ok)
		}
	}
	check()
	if err := cache.ReloadStoredCostEvents(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	check()
}

func TestUsageRecentEventCacheFiltersByWindowAndAPIGroupKey(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	cache := newEmptyUsageRecentEventCache(UsageRecentEventCacheOptions{Now: func() time.Time { return now }})
	t.Cleanup(cache.Close)

	appendRecentCacheEvents(cache, []entities.UsageEvent{
		{APIGroupKey: "provider-a", AuthType: "oauth", Source: "a@example.com", AuthIndex: "auth-a", Model: "gpt-5", Timestamp: now.Add(-10 * time.Minute), TotalTokens: 10},
		{APIGroupKey: "provider-b", AuthType: "apikey", Provider: "Provider B", AuthIndex: "provider-b", Model: "gpt-5", Timestamp: now.Add(-5 * time.Minute), TotalTokens: 20},
	})

	cached, ok := cache.Events(now.Add(-15*time.Minute), now, false, "provider-a")
	if !ok {
		t.Fatal("expected cache to cover recent filtered window")
	}
	if len(cached) != 1 || cached[0].APIGroupKey != "provider-a" || cached[0].TotalTokens != 10 {
		t.Fatalf("unexpected filtered cache events: %+v", cached)
	}

	if oldCached, ok := cache.Events(now.Add(-2*time.Hour), now.Add(-90*time.Minute), false, ""); !ok || len(oldCached) != 0 {
		t.Fatalf("expected cache event filtering to return an empty old window, ok=%v events=%+v", ok, oldCached)
	}
}

func TestUsageRecentEventCacheBuildsCredentialHealthFromStartupAndAppend(t *testing.T) {
	withRepositoryTestLocation(t, "Asia/Shanghai")
	db := openTestDatabase(t)

	now := time.Date(2026, 6, 10, 12, 34, 0, 0, time.FixedZone("CST", 8*60*60))
	events := []entities.UsageEvent{
		{EventKey: "auth-success", AuthType: "oauth", AuthIndex: "shared-auth", Timestamp: now.Add(-23 * time.Minute), Failed: false},
		{EventKey: "auth-failure", AuthType: "oauth", AuthIndex: "shared-auth", Timestamp: now.Add(-24 * time.Minute), Failed: true},
		{EventKey: "provider-success", AuthType: "apikey", AuthIndex: "shared-auth", Timestamp: now.Add(-24 * time.Minute), Failed: false},
		{EventKey: "too-old", AuthType: "oauth", AuthIndex: "shared-auth", Timestamp: now.Add(-5*time.Hour - time.Minute), Failed: true},
		{EventKey: "blank-auth", AuthType: "oauth", AuthIndex: " ", Timestamp: now.Add(-10 * time.Minute), Failed: true},
	}
	if _, _, err := InsertUsageEvents(db, events); err != nil {
		t.Fatalf("InsertUsageEvents returned error: %v", err)
	}

	cache, err := NewUsageRecentEventCache(db, UsageRecentEventCacheOptions{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatalf("NewUsageRecentEventCache returned error: %v", err)
	}
	t.Cleanup(cache.Close)

	appendRecentCacheEvents(cache, []entities.UsageEvent{
		{EventKey: "auth-latest", AuthType: "oauth", AuthIndex: "shared-auth", Timestamp: now.Add(-3 * time.Minute), Failed: false},
	})

	credentialHealth, ok := cache.CredentialHealth("oauth", "shared-auth", now)
	if !ok {
		t.Fatal("expected credential health cache to be available")
	}
	if credentialHealth.WindowSeconds != int64(5*time.Hour/time.Second) || credentialHealth.BucketSeconds != int64(10*time.Minute/time.Second) {
		t.Fatalf("unexpected health window settings: %+v", credentialHealth)
	}
	if len(credentialHealth.Buckets) != 30 {
		t.Fatalf("expected 30 health buckets, got %d", len(credentialHealth.Buckets))
	}
	if !credentialHealth.WindowStart.Equal(time.Date(2026, 6, 10, 7, 40, 0, 0, now.Location())) ||
		!credentialHealth.WindowEnd.Equal(time.Date(2026, 6, 10, 12, 40, 0, 0, now.Location())) {
		t.Fatalf("unexpected health window: start=%s end=%s", credentialHealth.WindowStart, credentialHealth.WindowEnd)
	}

	bucket1210 := findCredentialHealthBucket(t, credentialHealth.Buckets, time.Date(2026, 6, 10, 12, 10, 0, 0, now.Location()))
	if bucket1210.Success != 1 || bucket1210.Failure != 1 {
		t.Fatalf("expected oauth shared-auth 12:10 bucket to have 1 success and 1 failure, got %+v", bucket1210)
	}
	bucket1230 := findCredentialHealthBucket(t, credentialHealth.Buckets, time.Date(2026, 6, 10, 12, 30, 0, 0, now.Location()))
	if bucket1230.Success != 1 || bucket1230.Failure != 0 {
		t.Fatalf("expected oauth shared-auth 12:30 bucket to include appended success, got %+v", bucket1230)
	}
	if credentialHealth.TotalSuccess != 2 || credentialHealth.TotalFailure != 1 {
		t.Fatalf("unexpected oauth shared-auth totals: %+v", credentialHealth)
	}

	providerHealth, ok := cache.CredentialHealth("apikey", "shared-auth", now)
	if !ok {
		t.Fatal("expected provider credential health cache to be available")
	}
	providerBucket := findCredentialHealthBucket(t, providerHealth.Buckets, time.Date(2026, 6, 10, 12, 10, 0, 0, now.Location()))
	if providerBucket.Success != 1 || providerBucket.Failure != 0 {
		t.Fatalf("expected apikey shared-auth to be isolated from oauth shared-auth, got %+v", providerBucket)
	}
	if providerHealth.TotalSuccess != 1 || providerHealth.TotalFailure != 0 {
		t.Fatalf("unexpected apikey shared-auth totals: %+v", providerHealth)
	}

	emptyHealth, ok := cache.CredentialHealth("oauth", "missing-auth", now)
	if !ok {
		t.Fatal("expected missing credential health to still return an empty placeholder")
	}
	if len(emptyHealth.Buckets) != 30 || emptyHealth.TotalSuccess != 0 || emptyHealth.TotalFailure != 0 {
		t.Fatalf("expected empty placeholder health, got %+v", emptyHealth)
	}
	for _, bucket := range emptyHealth.Buckets {
		if bucket.Success != 0 || bucket.Failure != 0 {
			t.Fatalf("expected empty bucket counts, got %+v", bucket)
		}
	}
}

func TestUsageRecentEventCacheCredentialHealthUsesExactIdentityMatch(t *testing.T) {
	withRepositoryTestLocation(t, "Asia/Shanghai")
	db := openTestDatabase(t)

	now := time.Date(2026, 6, 10, 12, 34, 0, 0, time.FixedZone("CST", 8*60*60))
	events := []entities.UsageEvent{
		{EventKey: "exact-auth", AuthType: "oauth", AuthIndex: "shared-auth", Timestamp: now.Add(-3 * time.Minute), Failed: false},
		{EventKey: "trimmed-auth", AuthType: "oauth", AuthIndex: " shared-auth ", Timestamp: now.Add(-3 * time.Minute), Failed: false},
		{EventKey: "api-key-alias", AuthType: "api_key", AuthIndex: "shared-auth", Timestamp: now.Add(-3 * time.Minute), Failed: true},
	}
	if _, _, err := InsertUsageEvents(db, events); err != nil {
		t.Fatalf("InsertUsageEvents returned error: %v", err)
	}

	cache, err := NewUsageRecentEventCache(db, UsageRecentEventCacheOptions{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatalf("NewUsageRecentEventCache returned error: %v", err)
	}
	t.Cleanup(cache.Close)

	credentialHealth, ok := cache.CredentialHealth("oauth", "shared-auth", now)
	if !ok {
		t.Fatal("expected credential health cache to be available")
	}
	if credentialHealth.TotalSuccess != 1 || credentialHealth.TotalFailure != 0 {
		t.Fatalf("expected only exact oauth shared-auth event to count, got %+v", credentialHealth)
	}

	providerHealth, ok := cache.CredentialHealth("apikey", "shared-auth", now)
	if !ok {
		t.Fatal("expected provider credential health cache to be available")
	}
	if providerHealth.TotalSuccess != 0 || providerHealth.TotalFailure != 0 {
		t.Fatalf("expected alias and trimmed rows not to match apikey shared-auth, got %+v", providerHealth)
	}
}

func TestUsageRecentEventCacheAccumulatesCredentialHealthCacheTokens(t *testing.T) {
	withRepositoryTestLocation(t, "Asia/Shanghai")
	db := openTestDatabase(t)

	now := time.Date(2026, 6, 10, 12, 34, 0, 0, time.FixedZone("CST", 8*60*60))
	events := []entities.UsageEvent{
		// 启动加载路径：两条事件落在同一个 10 分钟桶。
		{EventKey: "startup-a", AuthType: "apikey", AuthIndex: "provider-1", Timestamp: now.Add(-23 * time.Minute), InputTokens: 1000, CacheReadTokens: 400},
		{EventKey: "startup-b", AuthType: "apikey", AuthIndex: "provider-1", Timestamp: now.Add(-24 * time.Minute), InputTokens: 1000, CacheReadTokens: 200, Failed: true},
		// 窗口外事件不得进入 5h 合计。
		{EventKey: "too-old", AuthType: "apikey", AuthIndex: "provider-1", Timestamp: now.Add(-5*time.Hour - time.Minute), InputTokens: 9_000_000, CacheReadTokens: 9_000_000},
		// 另一个身份必须与 provider-1 完全隔离。
		{EventKey: "other-identity", AuthType: "apikey", AuthIndex: "provider-2", Timestamp: now.Add(-10 * time.Minute), InputTokens: 500, CacheReadTokens: 500},
	}
	if _, _, err := InsertUsageEvents(db, events); err != nil {
		t.Fatalf("InsertUsageEvents returned error: %v", err)
	}

	cache, err := NewUsageRecentEventCache(db, UsageRecentEventCacheOptions{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatalf("NewUsageRecentEventCache returned error: %v", err)
	}
	t.Cleanup(cache.Close)

	// 增量追加路径必须与启动加载累计到同一份合计，并把负数 token 截断为 0。
	appendRecentCacheEvents(cache, []entities.UsageEvent{
		{EventKey: "appended", AuthType: "apikey", AuthIndex: "provider-1", Timestamp: now.Add(-3 * time.Minute), InputTokens: 2000, CacheReadTokens: 900},
		{EventKey: "negative", AuthType: "apikey", AuthIndex: "provider-1", Timestamp: now.Add(-3 * time.Minute), InputTokens: -50, CacheReadTokens: -50},
	})

	health, ok := cache.CredentialHealth("apikey", "provider-1", now)
	if !ok {
		t.Fatal("expected credential health cache to be available")
	}
	// 1000+1000+2000 = 4000 input，400+200+900 = 1500 cache_read；窗口外与他人事件都不参与。
	if health.InputTokens != 4000 || health.CacheReadTokens != 1500 {
		t.Fatalf("unexpected 5h token totals: input=%d cacheRead=%d", health.InputTokens, health.CacheReadTokens)
	}

	isolated, ok := cache.CredentialHealth("apikey", "provider-2", now)
	if !ok {
		t.Fatal("expected second identity credential health to be available")
	}
	if isolated.InputTokens != 500 || isolated.CacheReadTokens != 500 {
		t.Fatalf("expected provider-2 tokens to stay isolated, got input=%d cacheRead=%d", isolated.InputTokens, isolated.CacheReadTokens)
	}

	// 无流量身份返回零合计，展示层据此落到 "—" 而不是 0%。
	quiet, ok := cache.CredentialHealth("apikey", "missing-provider", now)
	if !ok {
		t.Fatal("expected missing credential health to still return an empty placeholder")
	}
	if quiet.InputTokens != 0 || quiet.CacheReadTokens != 0 {
		t.Fatalf("expected empty placeholder to carry zero tokens, got %+v", quiet)
	}
}

func TestCredentialHealthStartupCountsFullBatchAndRemainder(t *testing.T) {
	withRepositoryTestLocation(t, "UTC")
	db := openTestDatabase(t)

	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	// 全部落在 5 小时健康窗口内、最近 70 分钟之外，单独覆盖健康数据满批和尾批。
	start := now.Add(-4 * time.Hour)
	events := make([]entities.UsageEvent, 10_001)
	for i := range events {
		events[i] = entities.UsageEvent{
			EventKey:  "health-stream",
			AuthType:  "oauth",
			AuthIndex: "streamed-auth",
			Timestamp: start.Add(time.Duration(i) * time.Second),
			Failed:    i == len(events)-1,
		}
	}
	if _, _, err := InsertUsageEvents(db, events); err != nil {
		t.Fatalf("InsertUsageEvents returned error: %v", err)
	}

	cache, err := NewUsageRecentEventCache(db, UsageRecentEventCacheOptions{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatalf("load credential health cache: %v", err)
	}
	t.Cleanup(cache.Close)
	health, ok := cache.CredentialHealth("oauth", "streamed-auth", now)
	if !ok || health.TotalSuccess != 10_000 || health.TotalFailure != 1 {
		t.Fatalf("expected 10000 successes and 1 failure, got ok=%t success=%d failure=%d", ok, health.TotalSuccess, health.TotalFailure)
	}
}

func TestUsageRecentEventCachePrunesInactiveCredentialHealthKeys(t *testing.T) {
	withRepositoryTestLocation(t, "UTC")
	db := openTestDatabase(t)

	baseNow := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	currentNow := baseNow
	if _, _, err := InsertUsageEvents(db, []entities.UsageEvent{
		{EventKey: "stale-auth", AuthType: "oauth", AuthIndex: "stale-auth", Timestamp: baseNow.Add(-20 * time.Minute), Failed: false},
	}); err != nil {
		t.Fatalf("InsertUsageEvents returned error: %v", err)
	}
	cache, err := NewUsageRecentEventCache(db, UsageRecentEventCacheOptions{Now: func() time.Time { return currentNow }})
	if err != nil {
		t.Fatalf("NewUsageRecentEventCache returned error: %v", err)
	}
	t.Cleanup(cache.Close)

	if !hasCachedCredentialHealthKey(cache, "oauth", "stale-auth") {
		t.Fatal("expected stale credential before prune")
	}

	currentNow = baseNow.Add(5*time.Hour + 20*time.Minute)
	appendRecentCacheEvents(cache, []entities.UsageEvent{
		{EventKey: "fresh-auth", AuthType: "oauth", AuthIndex: "fresh-auth", Timestamp: currentNow.Add(-time.Minute), Failed: false},
	})

	if hasCachedCredentialHealthKey(cache, "oauth", "stale-auth") {
		t.Fatal("expected inactive stale credential to be pruned after full prune")
	}
}

func TestUsageRecentEventCacheTryAppendDoesNotBlockWhenQueueIsFull(t *testing.T) {
	for _, test := range []struct {
		name           string
		size, capacity int
	}{
		{name: "default burst capacity", capacity: 100},
		{name: "custom capacity", size: 1, capacity: 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
			cache := newEmptyUsageRecentEventCache(UsageRecentEventCacheOptions{Now: func() time.Time { return now }, QueueSize: test.size})
			t.Cleanup(cache.Close)
			_, appendChCap := recentCacheQueueLenCap(cache, "appendCh")
			if cap(*recentCacheField[chan struct{}](cache, "appendSlots")) != test.capacity || appendChCap != test.capacity {
				t.Fatalf("expected capacity %d, got slots=%d queue=%d", test.capacity, cap(*recentCacheField[chan struct{}](cache, "appendSlots")), appendChCap)
			}
			for range test.capacity {
				<-*recentCacheField[chan struct{}](cache, "appendSlots")
			}
			if cache.TryAppend([]entities.UsageEvent{{APIGroupKey: "provider-b", AuthType: "oauth", Source: "b@example.com", Timestamp: now}}) {
				t.Fatal("expected append to report queue overflow when no slot is available")
			}
			if appendChLen, _ := recentCacheQueueLenCap(cache, "appendCh"); appendChLen != 0 {
				t.Fatalf("overflow append enqueued events: %d", appendChLen)
			}
			if _, ok := cache.Events(now.Add(-time.Minute), now.Add(time.Minute), false, ""); !ok {
				t.Fatal("expected queue overflow not to invalidate the cache window")
			}
		})
	}
}

func TestUsageRecentEventCachePruneClearsRemovedBackingSlots(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	cache := newEmptyUsageRecentEventCache(UsageRecentEventCacheOptions{
		Now:    func() time.Time { return now },
		Window: 10 * time.Minute,
	})
	t.Cleanup(cache.Close)

	activeTTFT := int64(120)
	expiredTTFT := int64(900)
	appendRecentCacheEvents(cache, []entities.UsageEvent{
		{APIGroupKey: "active-key-a", AuthType: "oauth", Source: "active-a@example.com", AuthIndex: "active-a", Model: "gpt-5", Timestamp: now.Add(-2 * time.Minute), TTFTMS: &activeTTFT},
		{APIGroupKey: "active-key-b", AuthType: "apikey", Provider: "Active Provider", AuthIndex: "active-b", Model: "claude-sonnet", Timestamp: now.Add(-1 * time.Minute)},
		{APIGroupKey: "expired-key", AuthType: "oauth", Source: "expired@example.com", AuthIndex: "expired-auth", Model: "expired-model", Timestamp: now.Add(-10 * time.Minute), TTFTMS: &expiredTTFT},
	})
	// 让末尾记录在缓存中过期，再用一条历史补录触发清理，避免新事件覆盖旧槽位。
	now = now.Add(time.Minute)
	appendRecentCacheEvents(cache, []entities.UsageEvent{{Timestamp: now.Add(-time.Hour)}})

	activeLen, dirtySlots := recentCacheClearedTailCount(cache)
	if activeLen != 2 {
		t.Fatalf("expected 2 active events after pruning, got %d", activeLen)
	}
	if dirtySlots != 0 {
		t.Fatalf("expected pruned backing slots to be cleared, found %d non-zero slots", dirtySlots)
	}
}

func TestUsageRecentEventCacheEnforcesMaxEventsCapAndPreservesCredentialHealth(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	cache := newEmptyUsageRecentEventCache(UsageRecentEventCacheOptions{
		Now:       func() time.Time { return now },
		Window:    10 * time.Minute,
		MaxEvents: 3,
	})
	t.Cleanup(cache.Close)

	appendRecentCacheEvents(cache, []entities.UsageEvent{
		{APIGroupKey: "k1", AuthType: "oauth", AuthIndex: "auth-cap", Timestamp: now.Add(-4 * time.Minute)},
		{APIGroupKey: "k1", AuthType: "oauth", AuthIndex: "auth-cap", Timestamp: now.Add(-10 * time.Minute)},
		{APIGroupKey: "k1", AuthType: "oauth", AuthIndex: "auth-cap", Timestamp: now.Add(-2 * time.Minute)},
	})
	if events, ok := cache.Events(now.Add(-10*time.Minute), now, true, ""); !ok || len(events) != 3 {
		t.Fatalf("expected 3 events at cap, ok=%t len=%d", ok, len(events))
	}

	// 旧事件过期后腾出一个名额，补录的历史记录只计入健康统计。
	now = now.Add(time.Minute)
	appendRecentCacheEvents(cache, []entities.UsageEvent{
		{APIGroupKey: "k1", AuthType: "oauth", AuthIndex: "auth-cap", Timestamp: now.Add(-2 * time.Hour)},
		{APIGroupKey: "k1", AuthType: "oauth", AuthIndex: "auth-cap", Timestamp: now.Add(-2 * time.Minute)},
	})
	if events, ok := cache.EventsSince(now.Add(-10*time.Minute), ""); !ok || len(events) != 3 {
		t.Fatalf("expected expired event to free a slot, ok=%t len=%d", ok, len(events))
	}

	// 有效事件超过上限才降级，健康桶仍累计所有请求。
	appendRecentCacheEvents(cache, []entities.UsageEvent{
		{APIGroupKey: "k1", AuthType: "oauth", AuthIndex: "auth-cap", Timestamp: now.Add(-time.Minute), Failed: true},
	})
	if _, ok := cache.Events(now.Add(-10*time.Minute), now, true, ""); ok {
		t.Fatal("expected Events to fall back to DB after exceeding MaxEvents cap")
	}
	if _, ok := cache.EventsSince(now.Add(-10*time.Minute), ""); ok {
		t.Fatal("expected EventsSince to fall back to DB after exceeding MaxEvents cap")
	}
	if _, ok := cache.UsedAPIKeys(now.Add(-10*time.Minute), now, true, false); ok {
		t.Fatal("expected UsedAPIKeys to fall back to DB after exceeding MaxEvents cap")
	}
	if retained := recentCacheFieldValue(cache, "events").Cap(); retained != 0 {
		t.Fatalf("cache retained %d event slots after overflow", retained)
	}
	health, ok := cache.CredentialHealth("oauth", "auth-cap", now)
	if !ok || health.TotalSuccess != 5 || health.TotalFailure != 1 {
		t.Fatalf("expected credential health to stay intact after event cap overflow, got ok=%t health=%+v", ok, health)
	}
}

func TestUsageRecentEventCacheCompactsHeadPointerWhenOverHalfExpired(t *testing.T) {
	baseNow := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	currentNow := baseNow
	cache := newEmptyUsageRecentEventCache(UsageRecentEventCacheOptions{
		Now:    func() time.Time { return currentNow },
		Window: 10 * time.Minute,
	})
	t.Cleanup(cache.Close)

	// 同一批中先存入即将过期的前缀和仍会保留的尾部，避免走整批清空分支。
	cutoff := baseNow.Add(-time.Minute)
	batch := make([]entities.UsageEvent, 1250)
	for index := range batch {
		batch[index] = entities.UsageEvent{
			APIGroupKey: "k-ring",
			AuthType:    "oauth",
			AuthIndex:   "auth-ring",
			Timestamp:   cutoff.Add(time.Duration(index-1200) * time.Millisecond),
			TotalTokens: int64(index + 1),
		}
	}
	appendRecentCacheEvents(cache, batch)

	currentNow = cutoff.Add(10 * time.Minute)
	appendRecentCacheEvents(cache, []entities.UsageEvent{{Timestamp: currentNow, TotalTokens: 1251}})

	activeLen, dirtySlots := recentCacheClearedTailCount(cache)
	if activeLen != 51 || dirtySlots != 0 {
		t.Fatalf("expected 51 active events with 0 dirty slots after compaction, got active=%d dirty=%d", activeLen, dirtySlots)
	}
	if head := int(recentCacheFieldValue(cache, "eventHead").Int()); head != 0 {
		t.Fatalf("expected eventHead to reset to 0 after compaction, got %d", head)
	}
	got, ok := cache.EventsSince(cutoff, "")
	if !ok || len(got) != activeLen {
		t.Fatalf("compacted events = %d, valid = %t", len(got), ok)
	}
	for i, event := range got {
		if event.TotalTokens != int64(1201+i) {
			t.Fatalf("event %d out of order after compaction: %+v", i, event)
		}
	}
}

func TestUsageRecentEventCacheCloseIsConcurrentSafe(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)

	for attempt := 0; attempt < 200; attempt++ {
		cache := newEmptyUsageRecentEventCache(UsageRecentEventCacheOptions{Now: func() time.Time { return now }})
		start := make(chan struct{})
		var waitGroup sync.WaitGroup
		for index := 0; index < 32; index++ {
			waitGroup.Go(func() {
				<-start
				cache.Close()
			})
		}
		close(start)
		waitGroup.Wait()

		if cache.TryAppend([]entities.UsageEvent{{APIGroupKey: "provider-a", Timestamp: now}}) {
			t.Fatal("expected append after Close to be rejected")
		}
	}
}

func findCredentialHealthBucket(t *testing.T, buckets []CredentialHealthBucket, start time.Time) CredentialHealthBucket {
	t.Helper()
	for _, bucket := range buckets {
		if bucket.StartTime.Equal(start) {
			return bucket
		}
	}
	t.Fatalf("missing credential health bucket starting at %s in %+v", start, buckets)
	return CredentialHealthBucket{}
}
