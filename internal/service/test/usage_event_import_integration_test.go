package test

import (
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/poller"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
	"gorm.io/gorm"
)

func TestUsageEventImportDedupesAcrossHotAndArchive(t *testing.T) {
	ctx := t.Context()
	db, reader, err := repository.OpenDatabasePools(config.Config{SQLitePath: filepath.Join(t.TempDir(), "import-pools.db")})
	if err != nil {
		t.Fatal(err)
	}
	for _, pool := range []*gorm.DB{db, reader} {
		sqlDB, err := pool.DB()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = sqlDB.Close() })
	}

	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	hot := time.Date(2026, 11, 1, 8, 59, 59, 500_000_000, time.UTC)
	other := hot.Add(time.Second) // 在洛杉矶时区跨越夏令时回拨。
	cold := time.Date(2026, 1, 2, 0, 30, 0, 200_000_000, time.UTC)
	old := []entities.UsageEvent{
		{Timestamp: hot, RequestID: "hot-facts", Model: "same", APIGroupKey: "unknown", InputTokens: 1, OutputTokens: 2, TotalTokens: 3},
		{Timestamp: other, ExecutionID: new("hot-exec"), RequestID: "upstream", Model: "different-model", APIGroupKey: "unknown", InputTokens: 4, OutputTokens: 5, TotalTokens: 9},
		{Timestamp: cold, ExecutionID: new("cold-exec"), RequestID: "cold-facts", Model: "same", APIGroupKey: "unknown", InputTokens: 1, OutputTokens: 2, TotalTokens: 3,
			StatusCode: new(503), TTFTMS: new(int64(4)), LatencyMS: 8, Failed: true},
	}
	for i := range old {
		old[i] = storedUsageEventFee(old[i], 0, false)
	}
	if _, _, err := repository.InsertUsageEvents(db, old); err != nil {
		t.Fatal(err)
	}
	runner := poller.NewUsageAggregationRunnerWithOptions(db, poller.UsageAggregationRunnerOptions{NowFunc: func() time.Time { return now }})
	runUsageImportAggregation(t, runner)
	archive, err := repository.ArchiveExpiredUsageEvents(ctx, db, now)
	if err != nil || archive.Archived != 1 {
		t.Fatalf("archive seed: %+v, %v", archive, err)
	}
	// 模拟旧库用不同偏移存储归档日期，上海时区下与导入的本地日期相差一天。
	oldTime := cold.In(time.FixedZone("old", -10*60*60)).Format(time.RFC3339Nano)
	if err := db.Exec("UPDATE usage_events_archive SET timestamp = ? WHERE id = ?", oldTime, old[2].ID).Error; err != nil {
		t.Fatal(err)
	}

	importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		Now: func() time.Time { return now }, PricingCatalog: emptyPricingCatalogForTest(),
	}))
	target := createUsageImportTarget(t, db, &entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "import", Name: "Import"}, "sk-import-target")
	csv := usageImportCSVHeader + ",execution_id,request_id,status_code,failed,latency_ms,ttft_ms\n" +
		fmt.Sprintf("%s,same,1,2,new-id,hot-facts,,,,\n", hot.Format(time.RFC3339Nano)) +
		fmt.Sprintf("%s,same,1,2,hot-exec,ignored-by-execution,,,,\n", other.Format(time.RFC3339Nano)) +
		fmt.Sprintf("%s,same,1,2,,cold-facts,503,true,8,4\n", cold.Format(time.RFC3339Nano)) +
		fmt.Sprintf("%s,same,1,2,different-cold-exec,separate-facts,503,true,8,4\n", cold.Format(time.RFC3339Nano)) +
		fmt.Sprintf("%s,same,1,2,another-exec,separate-facts,503,true,8,4\n", cold.Format(time.RFC3339Nano)) +
		fmt.Sprintf("%s,changed,1,2,another-exec,other-request,,,,\n", cold.Format(time.RFC3339Nano)) +
		",blank-time,1,2\n"
	result := importUsageEventFile(t, importer, usageImportFile(target, "mixed.csv"), csv)
	// 热表与归档中的重复在解析结束后才确认，列出的跳过行仍按文件行号升序。
	wantSkipped := []service.UsageEventImportSkippedRow{
		{Row: 2, Reason: "duplicate"}, {Row: 3, Reason: "duplicate"}, {Row: 4, Reason: "duplicate"},
		{Row: 7, Reason: "duplicate"}, {Row: 8, Reason: "missing_required"},
	}
	if result.TotalRows != 7 || result.ImportedCount != 2 || result.SkippedCount != 5 || !reflect.DeepEqual(result.SkippedRows, wantSkipped) {
		t.Fatalf("unexpected dedupe result: %+v", result)
	}
	retry := importUsageEventFile(t, importer, usageImportFile(target, "mixed.csv"), csv)
	if retry.ImportedCount != 0 || usageImportSkipCounts(retry)["duplicate"] != 6 {
		t.Fatalf("repeat import was not idempotent: %+v", retry)
	}
	var count int64
	if err := db.Model(&entities.UsageEvent{}).Count(&count).Error; err != nil || count != 4 {
		t.Fatalf("unexpected hot table size %d, err=%v", count, err)
	}
}

func TestUsageEventImportProtectsResetBaselineThroughAggregation(t *testing.T) {
	ctx := t.Context()
	db := openUsageServiceTestDatabase(t)
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	resetAt := now.Add(-time.Hour).Add(100 * time.Millisecond)
	identity := entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "reset", Name: "Reset credential"}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatal(err)
	}
	seed := []entities.UsageEvent{{
		Timestamp: resetAt.Add(-time.Hour), AuthType: "oauth", AuthIndex: identity.Identity, Model: "prior",
		APIGroupKey: "unknown", InputTokens: 12, OutputTokens: 3, CacheReadTokens: 2, TotalTokens: 15, CachedTokens: 2,
	}}
	seed[0] = storedUsageEventFee(seed[0], 0, false)
	if _, _, err := repository.InsertUsageEvents(db, seed); err != nil {
		t.Fatal(err)
	}
	runner := poller.NewUsageAggregationRunnerWithOptions(db, poller.UsageAggregationRunnerOptions{NowFunc: func() time.Time { return now }})
	runUsageImportAggregation(t, runner)
	if err := repository.ResetUsageIdentityStats(ctx, db, identity.ID, resetAt); err != nil {
		t.Fatal(err)
	}
	importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		Now: func() time.Time { return now }, PricingCatalog: emptyPricingCatalogForTest(), UsageAggregationNotifier: runner,
	}))
	target := createUsageImportTarget(t, db, &identity, "sk-reset-target")
	input := usageImportCSVHeader + ",cache_read_tokens,failed,request_id\n" +
		fmt.Sprintf("%s,new,13,4,3,false,after\n", resetAt.Add(time.Nanosecond).Format(time.RFC3339Nano)) +
		fmt.Sprintf("%s,new,10,2,2,false,before-old\n", resetAt.AddDate(0, 0, -100).Format(time.RFC3339Nano)) +
		fmt.Sprintf("%s,new,5,1,1,true,exact-reset\n", resetAt.Format(time.RFC3339Nano)) +
		fmt.Sprintf("%s,new,8,2,1,true,before-near\n", resetAt.Add(-time.Nanosecond).Format(time.RFC3339Nano))
	result := importUsageEventFile(t, importer, usageImportFile(target, "history.csv"), input)
	if result.ImportedCount != 4 || result.SkippedCount != 0 {
		t.Fatalf("unexpected reset import result: %+v", result)
	}
	var afterImport entities.UsageIdentity
	if err := db.First(&afterImport, identity.ID).Error; err != nil {
		t.Fatal(err)
	}
	// 导入后、聚合运行前不应提前抬高 reset 基线，周期统计必须保持为 0（绝不出现负数）。
	beforeAggregationPeriod := [6]int64{
		afterImport.TotalRequests - afterImport.ResetTotalRequests,
		afterImport.SuccessCount - afterImport.ResetSuccessCount,
		afterImport.FailureCount - afterImport.ResetFailureCount,
		afterImport.InputTokens - afterImport.ResetInputTokens,
		afterImport.CacheReadTokens - afterImport.ResetCacheReadTokens,
		afterImport.TotalTokens - afterImport.ResetTotalTokens,
	}
	if beforeAggregationPeriod != [6]int64{} || afterImport.TotalRequests != 1 || afterImport.ResetTotalRequests != 1 ||
		afterImport.TotalTokens != 15 || afterImport.ResetTotalTokens != 15 || afterImport.LastAggregatedUsageEventID != seed[0].ID {
		t.Fatalf("import altered totals or reset baseline before aggregation: period=%v stats=%+v", beforeAggregationPeriod, afterImport)
	}
	runUsageImportAggregation(t, runner)
	var aggregated entities.UsageIdentity
	if err := db.First(&aggregated, identity.ID).Error; err != nil {
		t.Fatal(err)
	}
	sinceReset := [6]int64{aggregated.TotalRequests - aggregated.ResetTotalRequests, aggregated.SuccessCount - aggregated.ResetSuccessCount,
		aggregated.FailureCount - aggregated.ResetFailureCount, aggregated.InputTokens - aggregated.ResetInputTokens,
		aggregated.CacheReadTokens - aggregated.ResetCacheReadTokens, aggregated.TotalTokens - aggregated.ResetTotalTokens}
	if sinceReset != [6]int64{2, 1, 1, 18, 4, 23} || aggregated.LastAggregatedUsageEventID != seed[0].ID+4 ||
		aggregated.TotalRequests != 5 || aggregated.TotalTokens != 60 ||
		aggregated.ResetTotalRequests != 3 || aggregated.ResetTotalTokens != 37 {
		t.Fatalf("unexpected aggregated usage after reset: since=%v stats=%+v", sinceReset, aggregated)
	}
	if archive, err := repository.ArchiveExpiredUsageEvents(ctx, db, now); err != nil || archive.Archived != 1 {
		t.Fatalf("aggregated historical import should archive normally: %+v, %v", archive, err)
	}
	retry := importUsageEventFile(t, importer, usageImportFile(target, "history.csv"), input)
	if retry.ImportedCount != 0 || usageImportSkipCounts(retry)["duplicate"] != 4 {
		t.Fatalf("retry after running aggregation and archive: %+v", retry)
	}
}

func runUsageImportAggregation(t *testing.T, runner *poller.UsageAggregationRunner) {
	t.Helper()
	// 小样本的一页 rollup 与一页凭证统计通过真实 runner 轮转，完成情况由后续数据断言验证。
	for range 4 {
		result, err := runner.RunOnce(t.Context())
		if err != nil {
			t.Fatalf("run usage aggregation: %+v, %v", result, err)
		}
		if result.DeferredForInbox {
			t.Fatal("usage aggregation unexpectedly deferred")
		}
	}
}

func TestUsageEventImportNotifiesPartialCommitAndRetries(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	ctx := t.Context()
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	aggregation := &recordingUsageAggregationNotifier{}
	recent := &recordingRecentUsageAppender{allowed: true}
	live := service.NewUsageEventsNotifier()
	wake, unsubscribe := live.Subscribe()
	defer unsubscribe()
	importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		Now: func() time.Time { return now }, PricingCatalog: emptyPricingCatalogForTest(),
		UsageAggregationNotifier: aggregation, RecentUsageEvents: recent, UsageEventsLive: live,
	}))
	target := createUsageImportTarget(t, db, &entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "batches", Name: "Batches"}, "sk-batches-target")
	if err := db.Exec(`CREATE TRIGGER abort_later_import BEFORE INSERT ON usage_events WHEN NEW.request_id = 'event-1001'
		BEGIN SELECT RAISE(ABORT, 'reject last batch'); END`).Error; err != nil {
		t.Fatal(err)
	}
	var file strings.Builder
	file.WriteString(usageImportCSVHeader + ",request_id\n")
	for i := 1001; i >= 1; i-- {
		at := now.Add(-5 * time.Hour).Add(time.Duration(i-2) * time.Second)
		fmt.Fprintf(&file, "%s,m,1,2,event-%d\n", at.Format(time.RFC3339Nano), i)
	}
	csv := file.String()
	failed, err := importer.Import(ctx, func() (service.UsageEventImportFile, error) {
		file := usageImportFile(target, "batches.csv")
		file.Reader, file.Size = strings.NewReader(csv), int64(len(csv))
		return file, nil
	})
	if err == nil || failed.ImportedCount != 1000 || !failed.Incomplete || aggregation.usageCalls != 1 || len(aggregation.events) != 1000 ||
		recent.calls != 1 || len(recent.events) != 999 || recent.events[0].RequestID != "event-2" {
		t.Fatalf("partial commit/result notification differs: imported=%d, err=%v, aggregate=%d/%d, recent=%d/%d",
			failed.ImportedCount, err, aggregation.usageCalls, len(aggregation.events), recent.calls, len(recent.events))
	}
	for i, event := range aggregation.events {
		if event.ID != int64(i+1) || event.RequestID != fmt.Sprintf("event-%d", i+1) {
			t.Fatalf("nonchronological committed notification at %d: %+v", i, event)
		}
	}
	select {
	case <-wake:
	default:
		t.Fatal("partial commit did not wake live readers")
	}
	if err := db.Exec("DROP TRIGGER abort_later_import").Error; err != nil {
		t.Fatal(err)
	}
	retry := importUsageEventFile(t, importer, usageImportFile(target, "batches.csv"), csv)
	// 1000 条重复只列出行号最小的前 100 行（文件第 3～102 行），其余只计入跳过总数。
	if retry.ImportedCount != 1 || retry.Incomplete || retry.SkippedCount != 1000 || len(retry.SkippedRows) != 100 ||
		retry.SkippedRows[0] != (service.UsageEventImportSkippedRow{Row: 3, Reason: "duplicate"}) || retry.SkippedRows[99].Row != 102 ||
		aggregation.usageCalls != 2 || len(aggregation.events) != 1001 || recent.calls != 2 || len(recent.events) != 1000 {
		t.Fatalf("retry failed to complete only the remaining row: %+v", retry)
	}
	complete := importUsageEventFile(t, importer, usageImportFile(target, "complete.csv"), strings.ReplaceAll(csv, "event-", "new-event-"))
	if complete.ImportedCount != 1001 || aggregation.usageCalls != 3 || len(aggregation.events) != 2002 ||
		recent.calls != 3 || len(recent.events) != 2000 {
		t.Fatalf("successful multi-batch import did not notify once: %+v", complete)
	}
}
