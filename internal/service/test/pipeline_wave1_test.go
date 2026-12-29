package test

import (
	"context"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	repodto "cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/service"
)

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
	// 无效费用事件必须清空环形缓冲。
	notifier.NotifyUsageEventsCommitted([]entities.UsageEvent{{ID: 23, Timestamp: base}})
	if notifier.CoversIDRange(20, 23, 10) {
		t.Fatal("invalid cost commit must clear ring buffer")
	}
	// 超过 4096 条验证环形覆写。
	wrapBatch := make([]entities.UsageEvent, 4100)
	for i := range wrapBatch {
		wrapBatch[i] = entities.UsageEvent{ID: int64(100 + i), Timestamp: base, Model: "m", CostUSD: &cost, CostAvailable: &avail}
	}
	notifier.NotifyUsageEventsCommitted(wrapBatch)
	if !notifier.CoversIDRange(4190, 4199, 20) || notifier.CoversIDRange(99, 105, 10) {
		t.Fatal("expected ring buffer wraparound to keep tail and evict head")
	}
}
