package test

import (
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"

	"gorm.io/gorm"
)

func TestUsageQueryFilterDoesNotExposeRawSourceFilter(t *testing.T) {
	if _, exists := reflect.TypeFor[dto.UsageQueryFilter]().FieldByName("Source"); exists {
		t.Fatal("usage queries must select identities through auth_index")
	}
}

func TestRequestEventListAndExportStreamUseLimitedRowProjection(t *testing.T) {
	db := openTestDatabase(t)
	modelAlias := "model-alias"
	executionID := "execution-1"
	parentSessionID := "parent-1"
	ttft := int64(25)
	zeroCost, costAvailable := 0.0, true
	if err := db.Create(&entities.UsageEvent{
		EventKey: "projection-event", RequestID: "request-1", ExecutionID: &executionID, SessionID: "session-1", ParentSessionID: &parentSessionID,
		Model: "model-a", ModelAlias: &modelAlias, Timestamp: time.Date(2026, 9, 13, 12, 0, 0, 0, time.UTC),
		TTFTMS: &ttft, InputTokens: 10, OutputTokens: 5, CacheCreationTokens: 2, TotalTokens: 15,
		CostUSD: &zeroCost, CostAvailable: &costAvailable,
	}).Error; err != nil {
		t.Fatalf("seed usage event: %v", err)
	}
	queries := captureUsageEventRowQueries(t, db)

	page, err := repository.ListUsageEventsWithFilter(db, dto.UsageQueryFilter{PageSize: 10, SkipTotalCount: true}, emptyPricingSnapshotForTest())
	if err != nil {
		t.Fatalf("ListUsageEventsWithFilter: %v", err)
	}
	if len(page.Events) != 1 || page.Events[0].RequestID != "request-1" || page.Events[0].ExecutionID != "" || page.Events[0].SessionID != "" ||
		page.Events[0].ParentSessionID != nil || page.Events[0].ModelAlias != modelAlias ||
		page.Events[0].TTFTMS == nil || *page.Events[0].TTFTMS != ttft || page.Events[0].CacheCreationTokens != 2 {
		t.Fatalf("unexpected projected list row: %+v", page.Events)
	}

	var streamed []dto.UsageEventRecord
	if err := repository.StreamUsageEventsWithFilter(db, dto.UsageQueryFilter{}, func(record dto.UsageEventRecord) error {
		streamed = append(streamed, record)
		return nil
	}, emptyPricingSnapshotForTest()); err != nil {
		t.Fatalf("StreamUsageEventsWithFilter: %v", err)
	}
	if len(streamed) != 1 || streamed[0].RequestID != "request-1" || streamed[0].ExecutionID != executionID ||
		streamed[0].SessionID != "session-1" || streamed[0].ParentSessionID == nil || *streamed[0].ParentSessionID != parentSessionID {
		t.Fatalf("unexpected projected export row: %+v", streamed)
	}

	// 列表查询保持窄列投影，只有导出流补齐执行 ID 和父子会话 ID。
	if len(*queries) != 2 {
		t.Fatalf("usage event row queries = %#v, want list and export stream queries", *queries)
	}
	listColumns := analysisProjectionSelectColumns(t, (*queries)[0])
	for _, required := range []string{"id", "request_id", "model_alias", "ttft_ms", "cache_creation_tokens", "cost_usd", "cost_available"} {
		if !slices.Contains(listColumns, required) {
			t.Fatalf("list usage event projection misses %q: %s", required, (*queries)[0])
		}
	}
	for _, unused := range []string{"*", "event_key", "execution_id", "session_id", "parent_session_id", "created_at"} {
		if slices.Contains(listColumns, unused) {
			t.Fatalf("list usage event projection includes unused column %q: %s", unused, (*queries)[0])
		}
	}

	exportColumns := analysisProjectionSelectColumns(t, (*queries)[1])
	for _, required := range []string{"id", "request_id", "execution_id", "session_id", "parent_session_id", "model_alias", "ttft_ms", "cache_creation_tokens", "cost_usd", "cost_available"} {
		if !slices.Contains(exportColumns, required) {
			t.Fatalf("export usage event projection misses %q: %s", required, (*queries)[1])
		}
	}
	for _, unused := range []string{"*", "event_key", "created_at"} {
		if slices.Contains(exportColumns, unused) {
			t.Fatalf("export usage event projection includes storage-only column %q: %s", unused, (*queries)[1])
		}
	}
}

func captureUsageEventRowQueries(t *testing.T, db *gorm.DB) *[]string {
	t.Helper()
	queries := make([]string, 0, 2)
	const callbackName = "test:capture-usage-event-row-projection"
	if err := db.Callback().Row().After("gorm:row").Register(callbackName, func(tx *gorm.DB) {
		query := strings.ToLower(strings.Join(strings.Fields(tx.Statement.SQL.String()), " "))
		if strings.Contains(query, " from `usage_events`") {
			queries = append(queries, query)
		}
	}); err != nil {
		t.Fatalf("register row callback: %v", err)
	}
	t.Cleanup(func() { _ = db.Callback().Row().Remove(callbackName) })
	return &queries
}
