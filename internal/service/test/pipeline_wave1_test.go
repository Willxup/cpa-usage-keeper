package test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"
	repodto "cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/service"
	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

func TestDecodeRedisUsageMessageBytesWithHeadersFastPathAndPluginFlag(t *testing.T) {
	fetchedAt := time.Date(2026, 6, 15, 8, 0, 0, 0, time.UTC)

	// 1. Codex + 混合白名单/非白名单头 + 插件身份 + 整数/非法缓存细分 token。
	payload := []byte(`{
		"timestamp":"2026-06-15T07:59:00Z",
		"provider":"codex",
		"model":"gpt-5",
		"auth_index":"auth-codex-1",
		"auth_type":"oauth",
		"is_native_key":false,
		"access_provider":"plugin:github-oauth",
		"api_key":"team-42",
		"execution_id":"exec-bytes-1",
		"request_id":"req-bytes-1",
		"tokens":{"input_tokens":100,"output_tokens":50,"cache_creation_5m_tokens":12,"cache_creation_1h_tokens":34,"cache_creation_12h_tokens":9.5,"total_tokens":150},
		"response_headers":{
			"content-type":"application/json",
			"X-Codex-Primary-Used-Percent":"45",
			"X-Codex-Primary-Window-Minutes":"300",
			"X-Codex-Primary-Reset-After-Seconds":"1200",
			"x-codex-secondary-used-percent":["60"],
			"x-codex-secondary-window-minutes":["10080"],
			"x-codex-secondary-reset-after-seconds":["3600"],
			"X-Ignored-Header":"noise"
		}
	}`)
	decoded, err := service.DecodeRedisUsageMessageBytesWithHeaders(payload, fetchedAt)
	if err != nil {
		t.Fatalf("DecodeRedisUsageMessageBytesWithHeaders: %v", err)
	}
	if !decoded.IsPluginKey || decoded.Event.IsNativeKey == nil || *decoded.Event.IsNativeKey {
		t.Fatalf("expected plugin key flag, got isPlugin=%v isNative=%v", decoded.IsPluginKey, decoded.Event.IsNativeKey)
	}
	if decoded.Event.CacheCreationShortTokens == nil || *decoded.Event.CacheCreationShortTokens != 12 {
		t.Fatalf("unexpected short cache tokens: %+v", decoded.Event.CacheCreationShortTokens)
	}
	if decoded.Event.CacheCreationLongTokens == nil || *decoded.Event.CacheCreationLongTokens != 34 {
		t.Fatalf("unexpected long cache tokens: %+v", decoded.Event.CacheCreationLongTokens)
	}
	if decoded.Snapshot == nil || decoded.Snapshot.Provider != "codex" || len(decoded.Snapshot.MainQuotaObservations) == 0 {
		t.Fatalf("expected whitelisted codex quota snapshot, got %+v", decoded.Snapshot)
	}

	// 2. 非配额提供方（gemini）即使带有响应头也跳过响应头解码。
	geminiPayload := []byte(`{
		"timestamp":"2026-06-15T07:59:00Z",
		"provider":"gemini",
		"model":"gemini-2.5-pro",
		"auth_index":"auth-gemini-1",
		"is_native_key":true,
		"api_key":"sk-native",
		"execution_id":"exec-bytes-2",
		"request_id":"req-bytes-2",
		"tokens":{"input_tokens":10,"output_tokens":5,"total_tokens":15},
		"response_headers":{"x-codex-primary-used-percent":"99"}
	}`)
	decodedGemini, err := service.DecodeRedisUsageMessageBytesWithHeaders(geminiPayload, fetchedAt)
	if err != nil {
		t.Fatalf("DecodeRedisUsageMessageBytesWithHeaders(gemini): %v", err)
	}
	if decodedGemini.IsPluginKey || decodedGemini.Event.IsNativeKey == nil || !*decodedGemini.Event.IsNativeKey || decodedGemini.Snapshot != nil {
		t.Fatalf("expected native gemini event without quota snapshot, got %+v", decodedGemini)
	}
}

func TestErrorEventServiceStoreBatchSingleTxAndDecodeIsolation(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	svc := service.NewErrorEventService(db)
	type batchSink interface {
		StoreErrorEvents(context.Context, []string, []time.Time) error
	}
	batchSvc, ok := svc.(batchSink)
	if !ok {
		t.Fatal("ErrorEventService must implement StoreErrorEvents")
	}

	receivedAt := time.Date(2026, 8, 20, 12, 1, 0, 0, time.Local)
	payloads := []string{
		`{"timestamp":"2026-08-20T12:00:00+08:00","provider":"codex","model":"gpt-5","auth_index":"a1","status_code":429,"body":"limit"}`,
		`{bad json`,
		`{"timestamp":"2026-08-20T12:00:05+08:00","provider":"claude","model":"claude-sonnet-4","auth_index":"a2","status_code":503,"body":"busy"}`,
	}
	receivedAts := []time.Time{receivedAt, receivedAt, receivedAt}
	if err := batchSvc.StoreErrorEvents(context.Background(), payloads, receivedAts); err == nil {
		t.Fatal("expected decode error for malformed item")
	}
	var count int64
	if err := db.Model(&entities.ErrorEvent{}).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("expected 2 valid error events stored in single tx, got %d", count)
	}
	if err := batchSvc.StoreErrorEvents(context.Background(), nil, nil); err != nil {
		t.Fatalf("empty batch should return nil, got %v", err)
	}
}

func TestProcessRawUsageBatchDirectCommitAndSpillPaths(t *testing.T) {
	makeMsg := func(reqID, authIndex string) []byte {
		raw, err := json.Marshal(map[string]any{
			"timestamp":     "2026-06-15T10:00:00Z",
			"provider":      "codex",
			"model":         "gpt-5",
			"executor_type": "CodexExecutor",
			"auth_type":     "oauth",
			"auth_index":    authIndex,
			"api_key":       "sk-direct",
			"execution_id":  "exec-" + reqID,
			"request_id":    reqID,
			"tokens":        map[string]any{"input_tokens": 100, "output_tokens": 50, "total_tokens": 150},
		})
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}

	t.Run("direct commit skips inbox and notifies live ring buffer", func(t *testing.T) {
		db := openUsageServiceTestDatabase(t)
		agg := &recordingUsageAggregationNotifier{}
		live := service.NewUsageEventsNotifier()
		syncSvc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
			PricingCatalog:           emptyPricingCatalogForTest(),
			UsageAggregationNotifier: agg,
			UsageEventsLive:          live,
		})

		res, err := syncSvc.ProcessRawUsageBatch(context.Background(), "redis_subscribe", [][]byte{
			makeMsg("direct-1", "auth-1"),
			makeMsg("direct-2", "auth-1"),
		})
		if err != nil {
			t.Fatalf("ProcessRawUsageBatch: %v", err)
		}
		if res.ProcessedRows != 2 || res.InsertedEvents != 2 || res.RetryPending || res.Empty {
			t.Fatalf("unexpected direct result: %+v", res)
		}
		var inboxCount, eventCount int64
		_ = db.Model(&entities.RedisUsageInbox{}).Count(&inboxCount)
		_ = db.Model(&entities.UsageEvent{}).Count(&eventCount)
		if inboxCount != 0 || eventCount != 2 {
			t.Fatalf("expected inbox=0 events=2, got inbox=%d events=%d", inboxCount, eventCount)
		}
		if agg.usageCalls != 1 || len(agg.events) != 2 {
			t.Fatalf("expected 1 aggregation notification with 2 events, got calls=%d len=%d", agg.usageCalls, len(agg.events))
		}
		if !live.CoversIDRange(0, 2, 10) {
			t.Fatal("expected live notifier ring buffer to cover directly committed IDs 1..2")
		}
	})

	t.Run("decode failure spills only malformed rows while committing valid rows", func(t *testing.T) {
		db := openUsageServiceTestDatabase(t)
		logs := captureTokenProcessorLogsAtLevel(t, logrus.InfoLevel)
		syncSvc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
			PricingCatalog: emptyPricingCatalogForTest(),
		})
		res, err := syncSvc.ProcessRawUsageBatch(context.Background(), "http_pull", [][]byte{
			makeMsg("valid-1", "auth-1"),
			[]byte("{not-json"),
		})
		if err == nil {
			t.Fatal("expected decode warning error for malformed row")
		}
		if res.InsertedEvents != 1 || res.ProcessedRows != 2 || res.Status != "completed_with_warnings" {
			t.Fatalf("unexpected mixed result: %+v", res)
		}
		var row entities.RedisUsageInbox
		if err := db.First(&row).Error; err != nil {
			t.Fatalf("expected spilled decode_failed inbox row: %v", err)
		}
		if row.Status != repository.RedisUsageInboxStatusDecodeFailed || !strings.Contains(row.LastError, "decode redis usage message") {
			t.Fatalf("unexpected spilled decode_failed row: %+v", row)
		}
		if !strings.Contains(logs.String(), `"level":"warning"`) || !strings.Contains(logs.String(), `"decode_failed":1`) || strings.Contains(logs.String(), "not-json") {
			t.Fatalf("expected a decode warning without payload: %s", logs)
		}
	})

	t.Run("paused usage work spills entire batch as pending without losing messages", func(t *testing.T) {
		db := openUsageServiceTestDatabase(t)
		syncSvc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
			PricingCatalog: emptyPricingCatalogForTest(),
		})
		resume, err := syncSvc.PauseUsageWork(context.Background())
		if err != nil {
			t.Fatalf("PauseUsageWork: %v", err)
		}
		defer resume()

		res, err := syncSvc.ProcessRawUsageBatch(context.Background(), "redis_subscribe", [][]byte{
			makeMsg("paused-1", "auth-1"),
		})
		if err != nil {
			t.Fatalf("ProcessRawUsageBatch while paused: %v", err)
		}
		if res.InsertedEvents != 0 || res.Status != "spilled" || res.ProcessedRows != 1 {
			t.Fatalf("expected paused spill, got %+v", res)
		}
		var row entities.RedisUsageInbox
		if err := db.First(&row).Error; err != nil {
			t.Fatal(err)
		}
		if row.Status != repository.RedisUsageInboxStatusPending {
			t.Fatalf("expected pending inbox row on pause spill, got %q", row.Status)
		}
	})

	t.Run("database write failure spills ready batch as pending", func(t *testing.T) {
		db := openUsageServiceTestDatabase(t)
		syncSvc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
			PricingCatalog: emptyPricingCatalogForTest(),
		})
		// 在 SQLite 端拒绝写入，注册 GORM 回调会绕过生产直写路径。
		if err := db.Exec(`CREATE TRIGGER fail_direct_usage BEFORE INSERT ON usage_events
			BEGIN SELECT RAISE(ABORT, 'injected usage insert error'); END`).Error; err != nil {
			t.Fatal(err)
		}

		raw := makeMsg("dbfail-1", "auth-1")
		res, err := syncSvc.ProcessRawUsageBatch(context.Background(), "redis_pull", [][]byte{raw})
		if err == nil || !strings.Contains(err.Error(), "injected usage insert error") {
			t.Fatalf("expected usage insert error, got %v", err)
		}
		if res.InsertedEvents != 0 || res.Status != "failed" || !res.RetryPending {
			t.Fatalf("expected failed + RetryPending on DB failure, got %+v", res)
		}
		pending, err := repository.ListPendingRedisUsageInbox(db, 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(pending) != 1 || pending[0].RawMessage != string(raw) {
			t.Fatalf("expected one pending copy of the original message, got %+v", pending)
		}
	})
}

func TestUsageEventsNotifierRingBufferContiguousFilteringAndFallback(t *testing.T) {
	notifier := service.NewUsageEventsNotifier()
	base := time.Date(2026, 6, 15, 10, 0, 0, 0, time.UTC)
	cost := 0.25
	avail := true
	parent := "  parent-1  "
	alias := "  alias-1  "
	execID := "  exec-1  "
	status := 200
	stream := true
	ttft := int64(42)

	events := []entities.UsageEvent{
		{
			ID: 10, Timestamp: base, APIGroupKey: "sk-1", Model: "gpt-5", ModelAlias: &alias,
			AuthIndex: "auth-1", AuthType: "oauth", Failed: false, ExecutionID: &execID,
			ParentSessionID: &parent, StatusCode: &status, Stream: &stream, TTFTMS: &ttft,
			CostUSD: &cost, CostAvailable: &avail,
		},
		{
			ID: 11, Timestamp: base.Add(time.Minute), APIGroupKey: "sk-2", Model: "claude-sonnet",
			AuthIndex: "auth-2", AuthType: "apikey", Failed: true,
			CostUSD: &cost, CostAvailable: &avail,
		},
		{
			ID: 12, Timestamp: base.Add(2 * time.Minute), APIGroupKey: "sk-1", Model: "gpt-5",
			AuthIndex: "auth-1", AuthType: "oauth", Failed: false,
			CostUSD: &cost, CostAvailable: &avail,
		},
	}

	gen0 := notifier.CommitGeneration()
	notifier.NotifyUsageEventsCommitted(events)
	gen1 := notifier.CommitGeneration()
	if gen1 <= gen0 {
		t.Fatalf("expected commit generation to advance: %d -> %d", gen0, gen1)
	}

	// 连续窗口 (9, 12] 应命中环形缓冲，并精确应用 model/api_key/auth/result/时间窗口筛选。
	start := base
	end := base.Add(2 * time.Minute)
	rows, next, scanned, ok := notifier.ReadIDBatch(repodto.UsageQueryFilter{
		StartTime:    &start,
		EndTime:      &end,
		EndExclusive: true,
		APIGroupKey:  "sk-1",
		Model:        "gpt-5",
		AuthIndex:    "auth-1",
		AuthType:     "oauth",
		Result:       "success",
	}, 9, 12, 10, (*pricing.Snapshot)(nil))
	if !ok || next != 12 || scanned != 3 || len(rows) != 1 || rows[0].ID != 10 {
		t.Fatalf("unexpected ring read: ok=%v next=%d scanned=%d rows=%+v", ok, next, scanned, rows)
	}
	if rows[0].ModelAlias != "alias-1" || rows[0].ExecutionID != "exec-1" || rows[0].ParentSessionID == nil || *rows[0].ParentSessionID != "parent-1" {
		t.Fatalf("expected trimmed DTO fields parity, got %+v", rows[0])
	}

	// 存在 ID 缺口时（12 -> 14 缺少 13）必须回退 SQLite（ok=false）。
	notifier.NotifyUsageEventsCommitted([]entities.UsageEvent{
		{ID: 14, Timestamp: base.Add(3 * time.Minute), Model: "gpt-5", CostUSD: &cost, CostAvailable: &avail},
	})
	if _, _, _, ok := notifier.ReadIDBatch(repodto.UsageQueryFilter{}, 11, 14, 10, nil); ok {
		t.Fatal("expected gap 12->14 to fall back to SQLite")
	}

	// InvalidateBuffer 清空缓冲并推进代次。
	genBeforeInvalidate := notifier.CommitGeneration()
	notifier.InvalidateBuffer()
	if notifier.CommitGeneration() <= genBeforeInvalidate || notifier.CoversIDRange(9, 12, 10) {
		t.Fatal("InvalidateBuffer must clear ring and advance generation")
	}
	genBeforeMeta := notifier.CommitGeneration()
	notifier.InvalidateMetadata()
	if notifier.CommitGeneration() <= genBeforeMeta {
		t.Fatal("InvalidateMetadata must advance generation")
	}

	// 覆盖 nil 接收者、非升序提交、无效费用清空缓冲、过滤分支（MaxID/inclusive EndTime/result=failed/Subscribe）以及 4096 环形回绕。
	var nilNotifier *service.UsageEventsNotifier
	if nilNotifier.CommitGeneration() != 0 || nilNotifier.CoversIDRange(0, 1, 1) {
		t.Fatal("nil notifier should be safe no-op")
	}
	nilNotifier.InvalidateBuffer()
	nilNotifier.InvalidateMetadata()
	if _, _, _, ok := nilNotifier.ReadIDBatch(repodto.UsageQueryFilter{}, 0, 1, 1, nil); ok {
		t.Fatal("nil notifier ReadIDBatch should return false")
	}

	ch, unsub := notifier.Subscribe()
	defer unsub()
	notifier.NotifyUsageEventsCommitted([]entities.UsageEvent{
		{ID: 22, Timestamp: base.Add(2 * time.Minute), APIGroupKey: "sk-2", Model: "m2", AuthIndex: "a2", AuthType: "apikey", Failed: true, CostUSD: &cost, CostAvailable: &avail},
		{ID: 21, Timestamp: base.Add(time.Minute), APIGroupKey: "sk-1", Model: "m1", AuthIndex: "a1", AuthType: "oauth", Failed: false, CostUSD: &cost, CostAvailable: &avail},
		{ID: 0},
	})
	select {
	case <-ch:
	default:
		t.Fatal("expected subscriber wakeup signal")
	}
	maxID := int64(22)
	endInclusive := base.Add(2 * time.Minute)
	rows2, _, _, ok2 := notifier.ReadIDBatch(repodto.UsageQueryFilter{
		MaxID:   &maxID,
		EndTime: &endInclusive,
		Result:  "failed",
	}, 20, 22, 10, (*pricing.Snapshot)(nil))
	if !ok2 || len(rows2) != 1 || rows2[0].ID != 22 {
		t.Fatalf("filtered failed read = (ok=%v, rows=%+v)", ok2, rows2)
	}
	// 已有 21、22，再追加超过容量的批次，环形覆写后应恰好保留 104～4199。
	wrapBatch := make([]entities.UsageEvent, 4100)
	for i := range wrapBatch {
		wrapBatch[i] = entities.UsageEvent{ID: int64(100 + i), Timestamp: base, Model: "m", CostUSD: &cost, CostAvailable: &avail}
	}
	notifier.NotifyUsageEventsCommitted(wrapBatch)
	if !notifier.CoversIDRange(103, 4199, 4096) || notifier.CoversIDRange(102, 103, 1) {
		t.Fatal("expected ring buffer wraparound to keep tail and evict head")
	}

	// 下一批首条不在保留范围内，但费用缺失仍须清空旧缓冲，整批回退数据库。
	for i := range wrapBatch {
		wrapBatch[i].ID += int64(len(wrapBatch))
	}
	wrapBatch[0].CostUSD = nil
	notifier.NotifyUsageEventsCommitted(wrapBatch)
	if notifier.CoversIDRange(4198, 4199, 1) || notifier.CoversIDRange(8298, 8299, 1) {
		t.Fatal("invalid cost in the discarded prefix must invalidate the entire buffer")
	}
}

func TestProcessRawUsageBatchEdgePathsAndPrimitiveErrorBatch(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	// 1. 原始字符串切片批量错误写入接口（poller.ErrorEventBatchSink 契约）。
	errSvc := service.NewErrorEventService(db)
	type primitiveBatchSink interface {
		StoreErrorEvents(context.Context, []string, []time.Time) error
	}
	pbSink, ok := errSvc.(primitiveBatchSink)
	if !ok {
		t.Fatal("errorEventService must implement StoreErrorEvents")
	}
	now := time.Date(2026, 8, 20, 12, 0, 0, 0, time.Local)
	if err := pbSink.StoreErrorEvents(context.Background(), []string{
		`{"timestamp":"2026-08-20T12:00:00+08:00","provider":"codex","model":"gpt-5","auth_index":"batch-a","status_code":429,"body":"rate"}`,
	}, []time.Time{now}); err != nil {
		t.Fatalf("StoreErrorEvents: %v", err)
	}
	if err := pbSink.StoreErrorEvents(context.Background(), nil, nil); err != nil {
		t.Fatalf("empty StoreErrorEvents: %v", err)
	}

	// 2. ProcessRawUsageBatch：空批、缺 PricingCatalog、纯坏消息批。
	noCatalogSvc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{})
	if _, err := noCatalogSvc.ProcessRawUsageBatch(context.Background(), "http_pull", [][]byte{[]byte("{}")}); err == nil {
		t.Fatal("expected nil pricing catalog error")
	}
	syncSvc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		PricingCatalog: emptyPricingCatalogForTest(),
	})
	emptyRes, err := syncSvc.ProcessRawUsageBatch(context.Background(), "http_pull", nil)
	if err != nil || !emptyRes.Empty {
		t.Fatalf("empty batch = (%+v, %v)", emptyRes, err)
	}
	logs := captureTokenProcessorLogsAtLevel(t, logrus.InfoLevel)
	badOnlyRes, err := syncSvc.ProcessRawUsageBatch(context.Background(), "http_pull", [][]byte{[]byte("{bad-1"), []byte("{bad-2")})
	if err == nil || badOnlyRes.Status != "completed_with_warnings" {
		t.Fatalf("bad-only batch = (%+v, %v)", badOnlyRes, err)
	}
	var decodeFailedCount int64
	if err := db.Model(&entities.RedisUsageInbox{}).Where("status = ?", repository.RedisUsageInboxStatusDecodeFailed).Count(&decodeFailedCount).Error; err != nil {
		t.Fatal(err)
	}
	if decodeFailedCount != 2 {
		t.Fatalf("expected 2 batched decode_failed rows, got %d", decodeFailedCount)
	}
	if strings.Count(logs.String(), `"level":"warning"`) != 1 || !strings.Contains(logs.String(), `"decode_failed":2`) {
		t.Fatalf("expected one warning for two failed rows: %s", logs)
	}
}

func TestSyncServiceIdentityTypeCacheHitsAndInvalidates(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	if err := db.Create(&entities.UsageIdentity{
		Identity: "legacy-auth-1", Name: "legacy.json", Type: "claude",
		AuthType: entities.UsageIdentityAuthTypeCredential,
	}).Error; err != nil {
		t.Fatal(err)
	}
	lookupCount := registerTokenIdentityTypeLookupCallback(t, db, nil)
	syncSvc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		PricingCatalog: emptyPricingCatalogForTest(),
	})

	makeLegacy := func(reqID string) []byte {
		// 缺省 executor_type 的历史事件必须查 identity type（claude 规则会把 cache_read 并入 input）。
		return []byte(`{
			"timestamp":"2026-06-15T10:00:00Z",
			"provider":"claude",
			"model":"claude-sonnet-4",
			"auth_type":"oauth",
			"auth_index":"legacy-auth-1",
			"api_key":"sk-legacy",
			"execution_id":"exec-` + reqID + `",
			"request_id":"` + reqID + `",
			"tokens":{"input_tokens":100,"output_tokens":20,"cache_read_tokens":10,"total_tokens":130}
		}`)
	}

	if _, err := syncSvc.ProcessRawUsageBatch(context.Background(), "http_pull", [][]byte{makeLegacy("cache-1")}); err != nil {
		t.Fatalf("first legacy batch: %v", err)
	}
	if *lookupCount != 1 {
		t.Fatalf("expected 1 identity type query on cold cache, got %d", *lookupCount)
	}
	// 第二批同身份事件直接命中进程内缓存，零 SQLite identity 查询。
	if _, err := syncSvc.ProcessRawUsageBatch(context.Background(), "http_pull", [][]byte{makeLegacy("cache-2")}); err != nil {
		t.Fatalf("second legacy batch: %v", err)
	}
	if *lookupCount != 1 {
		t.Fatalf("expected cached identity type lookup to stay at 1 query, got %d", *lookupCount)
	}
	// 失效缓存后再次查询，可立即感知数据库新值。
	syncSvc.InvalidateIdentityTypeCache()
	if _, err := syncSvc.ProcessRawUsageBatch(context.Background(), "http_pull", [][]byte{makeLegacy("cache-3")}); err != nil {
		t.Fatalf("third legacy batch after invalidate: %v", err)
	}
	if *lookupCount != 2 {
		t.Fatalf("expected 2nd identity type query after invalidation, got %d", *lookupCount)
	}
}

func TestSyncServiceIdentityTypeCacheSkipsStaleFillAfterInvalidation(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	if err := db.Create(&entities.UsageIdentity{
		Identity: "legacy-auth-race", Name: "legacy.json", Type: "claude",
		AuthType: entities.UsageIdentityAuthTypeCredential,
	}).Error; err != nil {
		t.Fatal(err)
	}
	lookupCount := registerTokenIdentityTypeLookupCallback(t, db, nil)
	syncSvc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		PricingCatalog: emptyPricingCatalogForTest(),
	})

	// 模拟查询返回旧类型之后、写回缓存之前发生元数据变更与缓存失效。
	invalidated := false
	callbackName := "test:invalidate_identity_cache_mid_lookup"
	if err := db.Callback().Query().After("gorm:query").Register(callbackName, func(tx *gorm.DB) {
		if invalidated || tx.Statement == nil || tx.Statement.Table != "usage_identities" {
			return
		}
		if !strings.Contains(strings.Join(tx.Statement.Selects, ","), "auth_type, identity, type, is_deleted") {
			return
		}
		invalidated = true
		if err := db.Session(&gorm.Session{NewDB: true}).Model(&entities.UsageIdentity{}).
			Where("identity = ?", "legacy-auth-race").Update("type", "codex").Error; err != nil {
			t.Errorf("update identity type mid-lookup: %v", err)
			return
		}
		syncSvc.InvalidateIdentityTypeCache()
	}); err != nil {
		t.Fatalf("register after-query callback: %v", err)
	}
	t.Cleanup(func() { _ = db.Callback().Query().Remove(callbackName) })

	makeLegacy := func(reqID string) []byte {
		// claude 规则会把 cache_read 并入 input(100->110)，codex 规则保持 input=100。
		return []byte(`{
			"timestamp":"2026-06-15T10:00:00Z",
			"provider":"custom",
			"model":"test-model",
			"auth_type":"oauth",
			"auth_index":"legacy-auth-race",
			"api_key":"sk-legacy",
			"execution_id":"exec-` + reqID + `",
			"request_id":"` + reqID + `",
			"tokens":{"input_tokens":100,"output_tokens":20,"cache_read_tokens":10,"total_tokens":130}
		}`)
	}

	if _, err := syncSvc.ProcessRawUsageBatch(context.Background(), "http_pull", [][]byte{makeLegacy("race-1")}); err != nil {
		t.Fatalf("first legacy batch: %v", err)
	}
	if !invalidated {
		t.Fatal("expected mid-lookup invalidation callback to run")
	}

	// 第二批不应命中被污染的旧 claude 缓存，应重新查库并按最新 codex 规则归一化。
	if _, err := syncSvc.ProcessRawUsageBatch(context.Background(), "http_pull", [][]byte{makeLegacy("race-2")}); err != nil {
		t.Fatalf("second legacy batch: %v", err)
	}
	if *lookupCount != 2 {
		t.Fatalf("expected 2nd identity type query because stale fill was skipped, got %d", *lookupCount)
	}
	var second entities.UsageEvent
	if err := db.Where("request_id = ?", "race-2").First(&second).Error; err != nil {
		t.Fatalf("load second event: %v", err)
	}
	if second.InputTokens != 100 {
		t.Fatalf("expected codex normalization input_tokens=100, got %d (stale claude cache published)", second.InputTokens)
	}

	// 第三批应正常命中第二批写入的新缓存，不额外查库。
	if _, err := syncSvc.ProcessRawUsageBatch(context.Background(), "http_pull", [][]byte{makeLegacy("race-3")}); err != nil {
		t.Fatalf("third legacy batch: %v", err)
	}
	if *lookupCount != 2 {
		t.Fatalf("expected cached codex lookup to stay at 2 queries, got %d", *lookupCount)
	}
}

func TestProcessRawUsageBatchPartialReadyWithPluginKeyAndHeaderSnapshot(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	lookupErr := errors.New("injected identity lookup error")
	registerTokenIdentityTypeLookupCallback(t, db, lookupErr)

	headersRec := &recordingUsageHeaderSnapshotAppender{}
	pluginRec := &recordingPluginAPIKeyNotifier{}
	syncSvc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		PricingCatalog:   emptyPricingCatalogForTest(),
		UsageHeaderQuota: headersRec,
		PluginAPIKeys:    pluginRec,
	})

	readyMsg := []byte(`{
		"timestamp":"2026-06-15T10:00:00Z",
		"provider":"codex",
		"model":"gpt-5",
		"executor_type":"CodexExecutor",
		"auth_type":"oauth",
		"auth_index":"auth-ready",
		"is_native_key":false,
		"access_provider":"plugin:github-oauth",
		"api_key":"team-ready",
		"execution_id":"exec-ready-1",
		"request_id":"req-ready-1",
		"tokens":{"input_tokens":50,"output_tokens":10,"total_tokens":60},
		"response_headers":{
			"X-Codex-Primary-Used-Percent":[45,"50"],
			"X-Codex-Primary-Window-Minutes":"300",
			"X-Codex-Primary-Reset-After-Seconds":"1200",
			"X-Codex-Bad-Type":123
		}
	}`)
	unresolvedMsg := []byte(`{
		"timestamp":"2026-06-15T10:00:01Z",
		"provider":"codex",
		"model":"gpt-5",
		"executor_type":"FutureUnknownExecutor",
		"auth_type":"oauth",
		"auth_index":"auth-unresolved",
		"api_key":"sk-unresolved",
		"execution_id":"exec-unres-1",
		"request_id":"req-unres-1",
		"tokens":{"input_tokens":10,"output_tokens":5,"total_tokens":15}
	}`)

	// 顺序将 unresolved 放在前面，验证 compactReadyDirectEvents 原地压缩 ready 事件、插件 Key 和 Header 快照。
	res, err := syncSvc.ProcessRawUsageBatch(context.Background(), "redis_subscribe", [][]byte{unresolvedMsg, readyMsg})
	if err == nil || res.Status != "completed_with_warnings" || res.InsertedEvents != 1 || !res.RetryPending {
		t.Fatalf("unexpected partial ready result: res=%+v err=%v", res, err)
	}
	if headersRec.calls != 1 || len(headersRec.snapshots) != 1 {
		t.Fatalf("expected 1 quota header snapshot forwarded, got calls=%d len=%d", headersRec.calls, len(headersRec.snapshots))
	}
	if len(pluginRec.identities) != 1 {
		t.Fatalf("expected 1 plugin identity forwarded, got %+v", pluginRec.identities)
	}
}

type recordingPluginAPIKeyNotifier struct {
	identities []entities.PluginAPIKeyIdentity
}

func (n *recordingPluginAPIKeyNotifier) NotifyPluginAPIKeys(ids []entities.PluginAPIKeyIdentity) {
	n.identities = append(n.identities, ids...)
}
