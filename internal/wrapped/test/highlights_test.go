package test

import (
	"context"
	"reflect"
	"strconv"
	"testing"

	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/wrapped"

	"gorm.io/gorm"
)

type request struct {
	at, session, agent string
	latencyMS          int64
	failed, archived   bool
}

func createRequests(t *testing.T, db *gorm.DB, requests ...request) {
	t.Helper()
	for i, item := range requests {
		event := entities.UsageEvent{
			EventKey: "event-" + strconv.Itoa(i), APIGroupKey: "key", Model: "model-" + strconv.Itoa(i), Timestamp: at(item.at),
			LatencyMS: item.latencyMS, Failed: item.failed, OutputTokens: int64(i), CreatedAt: at(item.at), SessionID: item.session,
		}
		if item.agent != "" {
			event.UserAgent = &item.agent
		}
		create(t, db, &event)
		if item.archived {
			archive(t, db, event.EventKey)
		}
	}
}

func archive(t *testing.T, db *gorm.DB, eventKey string) {
	t.Helper()
	for _, statement := range []string{
		"INSERT INTO usage_events_archive (id, event_key, api_group_key, model, timestamp, latency_ms, failed, output_tokens, created_at, session_id, user_agent) SELECT id, event_key, api_group_key, model, timestamp, latency_ms, failed, output_tokens, created_at, session_id, user_agent FROM usage_events WHERE event_key = ?",
		"DELETE FROM usage_events WHERE event_key = ?",
	} {
		if err := db.Exec(statement, eventKey).Error; err != nil {
			t.Fatal(err)
		}
	}
}

func highlightsOf(t *testing.T, service *wrapped.Service, year int) wrapped.Highlights {
	t.Helper()
	highlights, err := service.Highlights(context.Background(), year)
	if err != nil {
		t.Fatal(err)
	}
	return highlights
}

func TestHighlightsCombineHotAndArchivedRequests(t *testing.T) {
	db := openDatabase(t, "Asia/Shanghai")
	const codex, desktop = "codex_cli_rs/0.1.0 (linux)", "Codex Desktop/1.0"
	createRequests(t, db,
		request{at: "2025-12-31 23:59", session: "a", agent: codex, latencyMS: 9_000_000, archived: true}, // 去年
		request{at: "2026-03-01 10:00", session: "a", latencyMS: 60_000, archived: true},
		request{at: "2026-03-01 10:01", session: "a", agent: codex, latencyMS: 120_000, archived: true}, // 与上一条首尾相接
		request{at: "2026-03-01 10:02", session: "b", agent: codex, latencyMS: 60_000},
		request{at: "2026-03-01 10:02", session: "b", agent: desktop, latencyMS: 600_000, failed: true}, // 失败的不计并发和等待
		request{at: "2026-03-03 08:00", session: "a", agent: "my-script/1", latencyMS: 0},
		request{at: "2027-01-01 00:00", session: "b", agent: codex, latencyMS: 9_000_000},
	)
	got := highlightsOf(t, wrapped.NewService(db), 2026)
	if got.LocalHours != nil {
		t.Fatal("whole-hour time zone should use the summary's hourly buckets")
	}
	if got.Since != "2026-03-01" {
		t.Fatalf("since = %s", got.Since)
	}
	if want := (wrapped.Concurrency{Peak: 2, PeakAt: "2026-03-01T10:02:00"}); got.Concurrency == nil || *got.Concurrency != want {
		t.Fatalf("concurrency = %+v", got.Concurrency)
	}
	if want := (wrapped.Longest{Seconds: 120, At: "2026-03-01T10:01:00", Model: "model-2", OutputTokens: 2}); got.Longest == nil || *got.Longest != want {
		t.Fatalf("longest = %+v", got.Longest)
	}
	if want := (&wrapped.Session{Requests: 3, DailyRequests: []int64{2, 1}}); !reflect.DeepEqual(got.Session, want) {
		t.Fatalf("session = %+v", got.Session)
	}
	want := &wrapped.Clients{Since: "2026-03-01", Items: []wrapped.ClientUsage{{ID: "codex-cli", Requests: 2}, {ID: "", Requests: 1}, {ID: "codex", Requests: 1}}}
	if !reflect.DeepEqual(got.Clients, want) {
		t.Fatalf("clients = %+v", got.Clients)
	}
}

func TestLocalHoursIncludeArchivedAndFailedRequests(t *testing.T) {
	db := openDatabase(t, "Asia/Kathmandu")
	create(t, db, &entities.UsageEventArchive{ID: 1, EventKey: "archived", Model: "a", Timestamp: at("2026-01-02 09:05"), TotalTokens: 80})
	create(t, db, &[]entities.UsageEvent{
		{EventKey: "failed", Model: " a ", Timestamp: at("2026-01-02 09:15"), Failed: true, TotalTokens: 20},
		{EventKey: "later", Model: "b", Timestamp: at("2026-01-02 09:56"), TotalTokens: 100},
		{EventKey: "empty", Model: "a", Timestamp: at("2026-01-02 10:00")},
		{EventKey: "outside", Model: "a", Timestamp: at("2027-01-01 00:01"), TotalTokens: 10},
	})
	hours := highlightsOf(t, wrapped.NewService(db), 2026).LocalHours
	if hours == nil || hours.Requests != [24]int64{9: 3, 10: 1} {
		t.Fatalf("unexpected local hours: %+v", hours)
	}
	want := map[string]map[int]int64{"a": {24 + 9: 100}, "b": {24 + 9: 100}}
	if !reflect.DeepEqual(hours.Tokens, want) {
		t.Fatalf("hourly tokens by model = %v", hours.Tokens)
	}
}

func TestHighlightsCountRequestsOnceWhileArchiving(t *testing.T) {
	db := openDatabase(t, "UTC")
	createRequests(t, db, request{at: "2026-03-01 10:00", agent: "codex_cli_rs/0.1.0", latencyMS: 1000}, request{at: "2026-06-01 10:00", agent: "codex_cli_rs/0.1.0", latencyMS: 1000})
	var file string
	if err := db.Raw("SELECT file FROM pragma_database_list WHERE name = 'main'").Scan(&file).Error; err != nil {
		t.Fatal(err)
	}
	reader, err := repository.OpenReadDatabase(config.Config{SQLitePath: file})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if sqlDB, err := reader.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	// 热表读完、归档表开读之前，另一条连接恰好把第一条请求归档。
	scans := 0
	if err := reader.Callback().Row().Before("gorm:row").Register("test:archive_between_scans", func(*gorm.DB) {
		if scans++; scans == 2 {
			archive(t, db, "event-0")
		}
	}); err != nil {
		t.Fatal(err)
	}
	got := highlightsOf(t, wrapped.NewService(reader), 2026)
	if scans != 2 {
		t.Fatalf("scans = %d", scans)
	}
	if got.Concurrency == nil || got.Concurrency.Peak != 1 || got.Clients == nil || got.Clients.Items[0].Requests != 2 {
		t.Fatalf("concurrency = %+v, clients = %+v", got.Concurrency, got.Clients)
	}
}

func TestLargestSessionIgnoresNeighboringYears(t *testing.T) {
	db := openDatabase(t, "Asia/Shanghai")
	createRequests(t, db,
		request{at: "2025-12-31 22:00", session: "before", archived: true}, request{at: "2025-12-31 23:00", session: "before", archived: true}, request{at: "2025-12-31 23:59", session: "before", archived: true},
		request{at: "2026-01-01 00:00", session: "year", archived: true}, request{at: "2026-12-31 23:59", session: "year"},
		request{at: "2027-01-01 00:00", session: "after"}, request{at: "2027-01-01 09:00", session: "after"}, request{at: "2027-01-02 09:00", session: "after"},
	)
	if got, want := highlightsOf(t, wrapped.NewService(db), 2026).Session, (&wrapped.Session{Requests: 2, DailyRequests: []int64{1, 1}}); !reflect.DeepEqual(got, want) {
		t.Fatalf("session = %+v", got)
	}
}

func TestHighlightsLeaveOutWhatWasNotRecorded(t *testing.T) {
	db := openDatabase(t, "UTC")
	service := wrapped.NewService(db)
	if got := highlightsOf(t, service, 2026); got != (wrapped.Highlights{}) {
		t.Fatalf("empty database = %+v", got)
	}
	// 当天结果留在内存里，新请求不会触发重新扫描；换一年则重新读取。
	createRequests(t, db, request{at: "2026-03-01 10:00", latencyMS: 1000}, request{at: "2025-03-01 10:00", latencyMS: 0})
	if got := highlightsOf(t, service, 2026); got != (wrapped.Highlights{}) {
		t.Fatalf("same-day result must be reused: %+v", got)
	}
	if got := highlightsOf(t, service, 2025); got.Since != "2025-03-01" || got.Concurrency != nil || got.Longest != nil || got.Session != nil || got.Clients != nil {
		t.Fatalf("requests without duration, session or client = %+v", got)
	}
}
