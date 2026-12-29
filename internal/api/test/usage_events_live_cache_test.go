package test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/service"
	"gorm.io/gorm"
)

func TestUsageEventsLiveRingBufferAndMetadataCacheCoalescing(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	keys := &countingLiveCPAAPIKeyProvider{CPAAPIKeyProvider: service.NewCPAAPIKeyService(db)}
	identities := service.NewUsageIdentityService(db)

	if err := db.Create(&entities.CPAAPIKey{APIKey: "sk-ring-key", KeyAlias: "Ring Key"}).Error; err != nil {
		t.Fatal(err)
	}
	alias := "Ring Source"
	if err := db.Create(&entities.UsageIdentity{
		Identity: "ring-auth", Name: "ring.json", Alias: &alias, Type: "codex",
		AuthType: entities.UsageIdentityAuthTypeCredential, TotalRequests: 1,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// 限制 batchSize=2，使单次提交 5 条事件拆分成 3 个增量批，验证：
	// 1. 环形缓冲命中时不查询 usage_events 行投影；
	// 2. 同一提交代次下 3 个增量批只拉取 1 次 API Key 展示映射。
	restore := setUsageEventsLiveRuntimeForTest(nil, 2, 0, time.Hour, 0, 0)
	defer restore()

	var usageEventSelects atomic.Int32
	if err := db.Callback().Query().After("gorm:query").Register("test:live_ring_selects", func(tx *gorm.DB) {
		sql := strings.ToLower(tx.Statement.SQL.String())
		if strings.Contains(sql, "usage_events") &&
			!strings.Contains(sql, "max(id)") &&
			!strings.Contains(sql, "count(") &&
			!strings.Contains(sql, "timestamp >") {
			usageEventSelects.Add(1)
		}
	}); err != nil {
		t.Fatal(err)
	}
	defer db.Callback().Query().Remove("test:live_ring_selects")

	router := api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{
		UsageEventsLive: notifier,
		UsageIdentity:   identities,
		CPAAPIKeys:      keys,
	})
	server := httptest.NewServer(router)
	defer server.Close()

	// 使用固定日窗口 range=today 精确测试 Phase 1 增量 ID 批处理路径（不触发滚动窗 Phase 2 时间扫描）。
	resp, reader := liveTestConnect(t, &http.Client{Timeout: 5 * time.Second}, server.URL+"/api/v1/usage/events/live?range=today", nil)
	defer resp.Body.Close()
	snap := liveTestReadKind(t, reader, "snapshot")
	if len(snap.data["events"].([]any)) != 0 {
		t.Fatalf("expected empty snapshot, got %+v", snap.data)
	}
	usageEventSelects.Store(0)

	now := time.Now()
	batch := make([]entities.UsageEvent, 5)
	for i := range batch {
		batch[i] = entities.UsageEvent{
			Timestamp:   now.Add(-time.Duration(5-i) * time.Second),
			Model:       "gpt-5",
			APIGroupKey: "sk-ring-key",
			AuthIndex:   "ring-auth",
			AuthType:    "oauth",
			Source:      "ring.json",
		}
	}
	inserted := liveTestInsert(t, db, batch)
	notifier.NotifyUsageEventsCommitted(inserted)

	var seenIDs []string
	for len(seenIDs) < 5 {
		frame := liveTestReadKind(t, reader, "append")
		for _, item := range frame.data["events"].([]any) {
			row := item.(map[string]any)
			if row["api_key"] != "Ring Key" || row["source"] != "Ring Source" {
				t.Fatalf("unexpected resolved display metadata: %+v", row)
			}
			seenIDs = append(seenIDs, fmt.Sprint(row["id"]))
		}
	}
	if len(seenIDs) != 5 {
		t.Fatalf("expected 5 appended events, got %d", len(seenIDs))
	}
	if usageEventSelects.Load() != 0 {
		t.Fatalf("expected 0 SQLite usage_events row reads while ring buffer covers IDs, got %d", usageEventSelects.Load())
	}
	if gotCalls := keys.calls.Load(); gotCalls != 1 {
		t.Fatalf("expected 3 incremental batches in one commit wave to share 1 API key lookup, got %d", gotCalls)
	}
}

type gatedCountingLiveCPAAPIKeyProvider struct {
	service.CPAAPIKeyProvider
	calls   atomic.Int32
	entered chan struct{}
	release chan struct{}
}

func (p *gatedCountingLiveCPAAPIKeyProvider) ListCPAAPIKeys(ctx context.Context) ([]entities.CPAAPIKey, error) {
	if p.calls.Add(1) == 1 && p.entered != nil {
		close(p.entered)
	}
	if p.release != nil {
		select {
		case <-p.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return p.CPAAPIKeyProvider.ListCPAAPIKeys(ctx)
}

func TestUsageEventsLiveMetadataSingleflightAndAPIKeyFilterRingPath(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	keyRow := entities.CPAAPIKey{APIKey: "sk-sf-key", KeyAlias: "SF Key"}
	if err := db.Create(&keyRow).Error; err != nil {
		t.Fatal(err)
	}
	keys := &gatedCountingLiveCPAAPIKeyProvider{
		CPAAPIKeyProvider: service.NewCPAAPIKeyService(db),
		entered:           make(chan struct{}),
		release:           make(chan struct{}),
	}
	router := api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{
		UsageEventsLive: notifier,
		CPAAPIKeys:      keys,
	})
	server := httptest.NewServer(router)
	defer server.Close()

	// 两条并发连接均带 api_key_id 筛选：命中同一代次 singleflight，且通过 ResolveLiveAPIGroupKey 走环形缓冲快路径。
	url := fmt.Sprintf("%s/api/v1/usage/events/live?range=today&api_key_id=%d", server.URL, keyRow.ID)
	client := &http.Client{Timeout: 5 * time.Second}
	resp1, reader1 := liveTestConnect(t, client, url, nil)
	defer resp1.Body.Close()
	resp2, reader2 := liveTestConnect(t, client, url, nil)
	defer resp2.Body.Close()
	liveTestReadKind(t, reader1, "snapshot")
	liveTestReadKind(t, reader2, "snapshot")

	inserted := liveTestInsert(t, db, []entities.UsageEvent{{
		Timestamp:   time.Now().Add(-time.Second),
		Model:       "gpt-5",
		APIGroupKey: "sk-sf-key",
	}})
	notifier.NotifyUsageEventsCommitted(inserted)

	// 等待首个元数据拉取进入门禁后短暂放行，两条连接合并共享同一 singleflight。
	select {
	case <-keys.entered:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for first metadata lookup")
	}
	time.Sleep(30 * time.Millisecond)
	close(keys.release)

	f1 := liveTestReadKind(t, reader1, "append")
	f2 := liveTestReadKind(t, reader2, "append")
	if len(f1.data["events"].([]any)) != 1 || len(f2.data["events"].([]any)) != 1 {
		t.Fatalf("expected both concurrent streams to receive filtered event: f1=%+v f2=%+v", f1.data, f2.data)
	}
	if calls := keys.calls.Load(); calls != 1 {
		t.Fatalf("expected concurrent streams to coalesce into 1 API key lookup, got %d", calls)
	}
}
