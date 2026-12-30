package poller_test

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"cpa-usage-keeper/internal/activity"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/overview"
	"cpa-usage-keeper/internal/poller"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"

	"gorm.io/gorm"
)

// priceRunnerFixtureEvents 只给模拟正常聚合的合成事件写明空价格表的结果；NULL 故障测试不调用。
func priceRunnerFixtureEvents(events []entities.UsageEvent) []entities.UsageEvent {
	resolver := pricing.NewCatalog(pricing.EmptySnapshot()).NewResolver()
	for index := range events {
		fee := resolver.CalculateFee(repository.UsageEventCostSubject(events[index]))
		events[index].CostUSD = &fee.TotalCostUSD
		events[index].CostAvailable = &fee.Available
	}
	return events
}

// TestUsageAggregationRunnerKeepsIndependentCursorsOnMissingFee 验证 Overview 缺费不误阻断其它聚合或推进自身水位。
func TestUsageAggregationRunnerKeepsIndependentCursorsOnMissingFee(t *testing.T) {
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 9, 23, 12, 0, 0, 0, time.Local)
	if _, _, err := repository.InsertUsageEvents(db, []entities.UsageEvent{{EventKey: "unpriced-old", APIGroupKey: "key-a", Model: "model-a", Timestamp: now.Add(-time.Minute), TotalTokens: 1}}); err != nil {
		t.Fatal(err)
	}
	runner := newUsageAggregationRunnerAt(db, now, 0)
	result, err := runner.RunOnce(context.Background())
	if err == nil || !result.Processed {
		t.Fatalf("expected independent rollups to progress while Overview rejects NULL fee: result=%+v err=%v", result, err)
	}
	snapshot, err := repository.LoadUsageAggregationCheckpointSnapshot(context.Background(), db)
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.OverviewCursor != 0 || snapshot.ActivityCursor != 1 || snapshot.LatencyCursor != 1 {
		t.Fatalf("missing fee changed unrelated aggregation cursors: %+v", snapshot)
	}
	if err := db.Model(&entities.UsageEvent{}).Where("id = ?", 1).Updates(map[string]any{"cost_usd": 0.5, "cost_available": true}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := runner.RunOnce(context.Background()); err != nil {
		t.Fatalf("retry Overview after fee backfill: %v", err)
	}
	assertUsageAggregationCheckpoint(t, db, string(entities.UsageAggregationCheckpointOverview), 1)
}

func TestUsageAggregationRunnerSharedTurnReadsOneEventPageAndAdvancesAllRollups(t *testing.T) {
	// 三个 cursor 相等时，核心收益必须是同一事件页只读一次，而不是三个兼容入口各查一次。
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
	generate := true
	ttftMS := int64(120)
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{
		{EventKey: "shared-1", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now.Add(-time.Minute), Generate: &generate, TTFTMS: &ttftMS, LatencyMS: 900, TotalTokens: 10},
		{EventKey: "shared-2", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now, Generate: &generate, TTFTMS: &ttftMS, LatencyMS: 1100, TotalTokens: 20},
	})); err != nil {
		t.Fatalf("insert shared runner events: %v", err)
	}

	eventPageQueries := countUsageAggregationEventPages(t, db)

	runner := newUsageAggregationRunnerAt(db, now, 10*time.Millisecond)
	result, err := runner.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("run shared rollups turn: %v", err)
	}
	if result.Kind != poller.UsageAggregationKindRollups || !result.Processed || result.DeferredForInbox {
		t.Fatalf("unexpected shared rollups result: %+v", result)
	}
	if got := eventPageQueries.Load(); got != 1 {
		t.Fatalf("expected one shared usage_events page query, got %d", got)
	}
	assertUsageAggregationCheckpoint(t, db, string(entities.UsageAggregationCheckpointOverview), 2)
	assertUsageAggregationCheckpoint(t, db, string(entities.UsageAggregationCheckpointActivity), 2)
	assertUsageAggregationCheckpoint(t, db, string(entities.UsageAggregationCheckpointLatency), 2)

	var overviewRows int64
	if err := db.Model(&entities.UsageOverviewHourlyStat{}).Count(&overviewRows).Error; err != nil {
		t.Fatalf("count shared overview rows: %v", err)
	}
	var activityRows int64
	if err := db.Model(&entities.UsageActivityStat{}).Count(&activityRows).Error; err != nil {
		t.Fatalf("count shared activity rows: %v", err)
	}
	var latencyRows int64
	if err := db.Model(&entities.UsageLatencyStat{}).Count(&latencyRows).Error; err != nil {
		t.Fatalf("count shared latency rows: %v", err)
	}
	if overviewRows == 0 || activityRows == 0 || latencyRows != 2 {
		t.Fatalf("expected all three rollups, got overview=%d activity=%d latency=%d", overviewRows, activityRows, latencyRows)
	}
}

func TestUsageAggregationRunnerFallbackCatchesUpEachCursorThenRestoresSharedReads(t *testing.T) {
	// 水位不一致时只依赖三行 checkpoint 各自追赶；追平后下一页必须自动恢复单次共享读取。
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
	generate := true
	ttftMS := int64(100)
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{
		{EventKey: "fallback-1", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now.Add(-2 * time.Minute), Generate: &generate, TTFTMS: &ttftMS, LatencyMS: 800},
		{EventKey: "fallback-2", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now.Add(-time.Minute), Generate: &generate, TTFTMS: &ttftMS, LatencyMS: 900},
		{EventKey: "fallback-3", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now, Generate: &generate, TTFTMS: &ttftMS, LatencyMS: 1000},
	})); err != nil {
		t.Fatalf("insert fallback events: %v", err)
	}
	var stored []entities.UsageEvent
	if err := db.Order("id asc").Find(&stored).Error; err != nil {
		t.Fatalf("load fallback events: %v", err)
	}
	// Overview 先到 2、Activity 只到 1、Latency 仍为 0，稳定进入 fallback。
	hourly, daily, _, buildErr := overview.BuildRows(stored[:2])
	if buildErr != nil {
		t.Fatalf("build overview fallback seed: %v", buildErr)
	}
	if err := repository.ApplyUsageOverviewAggregationPage(context.Background(), db, 0, 2, hourly, daily, now); err != nil {
		t.Fatalf("seed overview fallback cursor: %v", err)
	}
	activityRows, err := activity.BuildRows(stored[:1], now)
	if err != nil {
		t.Fatalf("build activity fallback seed: %v", err)
	}
	if err := repository.ApplyUsageActivityAggregationPage(context.Background(), db, 0, 1, activityRows, now); err != nil {
		t.Fatalf("seed activity fallback cursor: %v", err)
	}

	eventPageQueries := countUsageAggregationEventPages(t, db)

	runner := newUsageAggregationRunnerAt(db, now, 0)
	result, err := runner.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("run fallback rollups turn: %v", err)
	}
	if result.Kind != poller.UsageAggregationKindRollups || !result.Processed {
		t.Fatalf("unexpected fallback result: %+v", result)
	}
	if got := eventPageQueries.Load(); got != 3 {
		t.Fatalf("expected three independent fallback page queries, got %d", got)
	}
	for _, name := range []entities.UsageAggregationCheckpointName{
		entities.UsageAggregationCheckpointOverview,
		entities.UsageAggregationCheckpointActivity,
		entities.UsageAggregationCheckpointLatency,
	} {
		assertUsageAggregationCheckpoint(t, db, string(name), 3)
	}

	// 跳过下一次 Identity turn，再提交第四条事件；新 rollups turn 应恢复一次共享读取。
	if _, err := runner.RunOnce(context.Background()); err != nil {
		t.Fatalf("run fallback identity turn: %v", err)
	}
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{
		EventKey: "fallback-4", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now.Add(time.Minute), Generate: &generate, TTFTMS: &ttftMS, LatencyMS: 1100,
	}})); err != nil {
		t.Fatalf("insert post-fallback event: %v", err)
	}
	var fourth entities.UsageEvent
	if err := db.Where("event_key = ?", "fallback-4").Take(&fourth).Error; err != nil {
		t.Fatalf("load post-fallback event: %v", err)
	}
	runner.NotifyUsageEventsCommitted([]entities.UsageEvent{fourth})
	if _, err := runner.RunOnce(context.Background()); err != nil {
		t.Fatalf("run restored shared rollups turn: %v", err)
	}
	if got := eventPageQueries.Load(); got != 4 {
		t.Fatalf("expected one shared query after fallback recovery, total=%d", got)
	}
}

func TestUsageAggregationRunnerPreservesEarlierRollupCommitsWhenLaterWriteFails(t *testing.T) {
	for _, testCase := range []struct {
		name               string
		triggerSQL         string
		wantOverviewCursor int64
		wantActivityCursor int64
		wantLatencyCursor  int64
	}{
		{
			name: "overview failure does not block activity or latency",
			triggerSQL: `CREATE TRIGGER fail_runner_overview
				BEFORE INSERT ON usage_overview_hourly_stats
				BEGIN SELECT RAISE(ABORT, 'forced overview failure'); END`,
			wantActivityCursor: 1,
			wantLatencyCursor:  1,
		},
		{
			name: "activity failure does not block overview or latency",
			triggerSQL: `CREATE TRIGGER fail_runner_activity
				BEFORE INSERT ON usage_activity_stats
				BEGIN SELECT RAISE(ABORT, 'forced activity failure'); END`,
			wantOverviewCursor: 1,
			wantLatencyCursor:  1,
		},
		{
			name: "latency failure does not roll back overview or activity",
			triggerSQL: `CREATE TRIGGER fail_runner_latency
				BEFORE INSERT ON usage_latency_stats
				BEGIN SELECT RAISE(ABORT, 'forced latency failure'); END`,
			wantOverviewCursor: 1,
			wantActivityCursor: 1,
		},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			db := openUsageAggregationRunnerDatabase(t)
			now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
			generate := true
			ttftMS := int64(100)
			if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{
				EventKey: "write-failure", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now, Generate: &generate, TTFTMS: &ttftMS, LatencyMS: 900,
			}})); err != nil {
				t.Fatalf("insert write-failure event: %v", err)
			}
			if err := db.Exec(testCase.triggerSQL).Error; err != nil {
				t.Fatalf("create write-failure trigger: %v", err)
			}

			runner := newUsageAggregationRunnerAt(db, now, 0)
			result, err := runner.RunOnce(context.Background())
			if err == nil {
				t.Fatal("expected forced later rollup write failure")
			}
			if result.Kind != poller.UsageAggregationKindRollups {
				t.Fatalf("unexpected failed turn: %+v", result)
			}
			assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointOverview, testCase.wantOverviewCursor)
			assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointActivity, testCase.wantActivityCursor)
			assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointLatency, testCase.wantLatencyCursor)
		})
	}
}

func TestUsageAggregationRunnerIdentityFailureDoesNotFreezeLaterRollups(t *testing.T) {
	// Identity 持续失败时，已经到达的新 usage 目标仍必须开启自己的 5 秒窗口并推进三类全局聚合。
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
	identity := entities.UsageIdentity{Name: "blocked-auth", AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "blocked-auth", Type: "codex"}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatalf("seed identity that will fail aggregation: %v", err)
	}
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{
		EventKey: "identity-block-first", APIGroupKey: "provider-a", Model: "model-a", AuthType: "oauth", AuthIndex: identity.Identity, Timestamp: now, TotalTokens: 1,
	}})); err != nil {
		t.Fatalf("seed first event: %v", err)
	}
	if err := db.Exec(`CREATE TRIGGER fail_identity_without_blocking_rollups
		BEFORE UPDATE ON usage_identities
		BEGIN SELECT RAISE(ABORT, 'forced identity failure'); END`).Error; err != nil {
		t.Fatalf("create identity failure trigger: %v", err)
	}

	runner := newUsageAggregationRunnerAt(db, now, 20*time.Millisecond)
	stop := startUsageAggregationTestRunner(t, runner)
	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		return usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointOverview) == 1 &&
			usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointActivity) == 1 &&
			usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointLatency) == 1
	})

	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{
		EventKey: "identity-block-second", APIGroupKey: "provider-a", Model: "model-a", AuthType: "oauth", AuthIndex: identity.Identity, Timestamp: now.Add(time.Minute), TotalTokens: 1,
	}})); err != nil {
		t.Fatalf("seed second event: %v", err)
	}
	var second entities.UsageEvent
	if err := db.Where("event_key = ?", "identity-block-second").Take(&second).Error; err != nil {
		t.Fatalf("load second event: %v", err)
	}
	runner.NotifyUsageEventsCommitted([]entities.UsageEvent{second})
	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		return usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointOverview) == second.ID &&
			usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointActivity) == second.ID &&
			usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointLatency) == second.ID
	})
	stop()
}

func TestUsageAggregationRunnerSkipsEmptyIdentityTurnBetweenRollupPages(t *testing.T) {
	// Identity 启动扫描已经追平后，剩余 rollup 页必须连续推进，不能每页插入一次空数据库 turn。
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
	events := make([]entities.UsageEvent, 0, 2001)
	for index := 1; index <= 2001; index++ {
		events = append(events, entities.UsageEvent{
			EventKey: fmt.Sprintf("skip-empty-identity-%04d", index), APIGroupKey: "provider-a", Model: "model-a", Timestamp: now, TotalTokens: 1,
		})
	}
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents(events)); err != nil {
		t.Fatalf("seed multi-page rollup backlog: %v", err)
	}

	runner := newUsageAggregationRunnerAt(db, now, 0)
	for turn := 1; turn <= 3; turn++ {
		if _, err := runner.RunOnce(context.Background()); err != nil {
			t.Fatalf("prepare turn %d: %v", turn, err)
		}
	}
	result, err := runner.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("run page after caught-up identity: %v", err)
	}
	if result.Kind != poller.UsageAggregationKindRollups || !result.Processed {
		t.Fatalf("expected third rollup page without an empty Identity turn, got %+v", result)
	}
}

func TestUsageAggregationRunnerStopsBetweenRollupWritesWhenCPAInboxAppears(t *testing.T) {
	// 首页单事务提交期间新出现的 CPA inbox 必须立即阻止下一页聚合，保证 CPA 写入优先级更高。
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
	generate := true
	ttftMS := int64(100)
	events := make([]entities.UsageEvent, 0, 1001)
	for index := 1; index <= 1001; index++ {
		events = append(events, entities.UsageEvent{
			EventKey: fmt.Sprintf("inbox-between-pages-%04d", index), APIGroupKey: "provider-a", Model: "model-a", Timestamp: now, Generate: &generate, TTFTMS: &ttftMS, LatencyMS: 900,
		})
	}
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents(events)); err != nil {
		t.Fatalf("insert inbox-priority events: %v", err)
	}

	// SQLite trigger 在首页 Overview 水位落盘（首次 INSERT 或后续 UPDATE）时写入待处理 inbox，下一页开始前必须让路。
	if err := db.Exec(`CREATE TRIGGER insert_inbox_after_overview_checkpoint_insert
		AFTER INSERT ON usage_aggregation_checkpoints
		WHEN NEW.name = 'overview'
		BEGIN
			INSERT INTO redis_usage_inboxes
				(source, message_hash, raw_message, status, attempt_count, last_error, usage_event_key, popped_at, created_at, updated_at)
			VALUES
				('redis_pull:usage', 'between-write-' || NEW.last_aggregated_usage_event_id, '{}', 'pending', 0, '', '', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		END`).Error; err != nil {
		t.Fatalf("create between-page inbox trigger: %v", err)
	}

	runner := newUsageAggregationRunnerAt(db, now, 0)
	firstPage, err := runner.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("run first coalesced rollup page: %v", err)
	}
	if !firstPage.Processed || firstPage.DeferredForInbox {
		t.Fatalf("expected first coalesced page to commit atomically, got %+v", firstPage)
	}
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointOverview, 1000)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointActivity, 1000)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointLatency, 1000)

	// 确认 trigger 已将 pending inbox 写入库中，随后下一 turn 立即检测到并让路。
	var pendingCount int64
	if err := db.Model(&entities.RedisUsageInbox{}).Where("status = ?", repository.RedisUsageInboxStatusPending).Count(&pendingCount).Error; err != nil || pendingCount != 1 {
		t.Fatalf("expected trigger to insert 1 pending inbox row, got count=%d err=%v", pendingCount, err)
	}
	secondTurn, err := runner.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("run deferred second turn: %v", err)
	}
	if secondTurn.Processed || !secondTurn.DeferredForInbox {
		t.Fatalf("expected next turn to defer for newly arrived CPA inbox, got %+v", secondTurn)
	}
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointOverview, 1000)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointActivity, 1000)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointLatency, 1000)
}

func TestUsageAggregationRunnerSharedTurnCoalescesAndSupportsInboxHookAndCancel(t *testing.T) {
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
	generate := true
	ttftMS := int64(110)
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{
		{EventKey: "coalesce-1", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now, Generate: &generate, TTFTMS: &ttftMS, LatencyMS: 850, TotalTokens: 12},
	})); err != nil {
		t.Fatalf("insert coalesce event: %v", err)
	}

	var inboxPending atomic.Bool
	inboxPending.Store(true)
	var inboxHookCalls atomic.Int64
	var dbInboxQueries atomic.Int64
	const inboxCallback = "test:count_db_inbox_queries_when_hook_injected"
	if err := db.Callback().Row().Before("gorm:row").Register(inboxCallback, func(tx *gorm.DB) {
		if tx.Statement.Table == "redis_usage_inboxes" {
			dbInboxQueries.Add(1)
		}
	}); err != nil {
		t.Fatalf("register inbox query counter: %v", err)
	}
	t.Cleanup(func() { _ = db.Callback().Row().Remove(inboxCallback) })

	runner := newUsageAggregationRunnerAt(db, now, 10*time.Millisecond)
	runner.SetInboxPendingCheck(func(context.Context) (bool, error) {
		inboxHookCalls.Add(1)
		return inboxPending.Load(), nil
	})
	res, err := runner.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("RunOnce with injected pending inbox: %v", err)
	}
	if !res.DeferredForInbox || res.Processed {
		t.Fatalf("expected injected hook to defer rollup turn, got %+v", res)
	}
	if dbInboxQueries.Load() != 0 {
		t.Fatalf("expected 0 DB inbox queries when hook is injected, got %d", dbInboxQueries.Load())
	}

	// 启动后台 runner 并放行 inbox + NotifyInboxDrained，应立刻在单事务内推进全部三类水位。
	stop := startUsageAggregationTestRunner(t, runner)
	inboxPending.Store(false)
	runner.NotifyInboxDrained()
	waitForUsageAggregationRunnerCondition(t, time.Second, func() bool {
		return usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointOverview) == 1 &&
			usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointActivity) == 1 &&
			usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointLatency) == 1
	})
	stop()
	if inboxHookCalls.Load() < 2 || dbInboxQueries.Load() != 0 {
		t.Fatalf("unexpected inbox checks: hook=%d db=%d", inboxHookCalls.Load(), dbInboxQueries.Load())
	}

	// 验证父 context 取消能立即中止在途 turn（不再被 WithoutCancel 吞掉）。
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{
		{EventKey: "cancel-inflight", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now.Add(time.Minute), TotalTokens: 1},
	})); err != nil {
		t.Fatalf("insert cancel-inflight event: %v", err)
	}
	var second entities.UsageEvent
	if err := db.Where("event_key = ?", "cancel-inflight").Take(&second).Error; err != nil {
		t.Fatalf("load cancel-inflight event: %v", err)
	}
	cancelRunner := newUsageAggregationRunnerAt(db, now, 10*time.Millisecond)
	ctx, cancel := context.WithCancel(context.Background())
	var hookCount atomic.Int32
	cancelRunner.SetInboxPendingCheck(func(checkCtx context.Context) (bool, error) {
		if hookCount.Add(1) == 2 {
			// 在进入单事务前的检查点取消父 context，验证事务 context 同步失效。
			cancel()
			return false, checkCtx.Err()
		}
		return false, nil
	})
	cancelRunner.NotifyUsageEventsCommitted([]entities.UsageEvent{second})
	if _, err := cancelRunner.RunOnce(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected parent context cancellation to propagate into turn, got %v", err)
	}
}

func TestUsageAggregationRunnerAlternatesOneRollupPageWithOneIdentityPage(t *testing.T) {
	// 1001 events 和 27 identities 都超过一页，turn 顺序必须保持 rollups→Identity→rollups→Identity。
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
	identities := make([]entities.UsageIdentity, 0, 27)
	events := make([]entities.UsageEvent, 0, 1001)
	for index := 1; index <= 27; index++ {
		identity := fmt.Sprintf("fair-auth-%02d", index)
		identities = append(identities, entities.UsageIdentity{Name: identity, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: identity, Type: "codex"})
	}
	for index := 1; index <= 1001; index++ {
		identity := identities[(index-1)%len(identities)].Identity
		events = append(events, entities.UsageEvent{EventKey: fmt.Sprintf("fair-event-%04d", index), APIGroupKey: "provider-a", Model: "model-a", AuthType: "oauth", AuthIndex: identity, Timestamp: now, TotalTokens: 1})
	}
	if err := db.Create(&identities).Error; err != nil {
		t.Fatalf("seed fair identities: %v", err)
	}
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents(events)); err != nil {
		t.Fatalf("seed fair events: %v", err)
	}

	runner := newUsageAggregationRunnerAt(db, now, 0)
	wantKinds := []poller.UsageAggregationKind{
		poller.UsageAggregationKindRollups,
		poller.UsageAggregationKindIdentity,
		poller.UsageAggregationKindRollups,
		poller.UsageAggregationKindIdentity,
	}
	for index, wantKind := range wantKinds {
		result, err := runner.RunOnce(context.Background())
		if err != nil {
			t.Fatalf("run fair turn %d: %v", index+1, err)
		}
		if result.Kind != wantKind {
			t.Fatalf("turn %d expected %s, got %+v", index+1, wantKind, result)
		}
	}
	assertUsageAggregationCheckpoint(t, db, string(entities.UsageAggregationCheckpointOverview), 1001)
	assertUsageAggregationCheckpoint(t, db, string(entities.UsageAggregationCheckpointActivity), 1001)
	assertUsageAggregationCheckpoint(t, db, string(entities.UsageAggregationCheckpointLatency), 1001)
}

func TestUsageAggregationRunnerRescansIdentityHeadAfterNotificationDuringPagedPass(t *testing.T) {
	// 分页中途到达的 metadata 通知不能被尾页误认为已经覆盖，结束后必须从 Identity 头部重扫。
	db := openUsageAggregationRunnerDatabase(t)
	identities := make([]entities.UsageIdentity, 0, repository.UsageIdentityAggregationBatchSize+1)
	for index := 1; index <= repository.UsageIdentityAggregationBatchSize+1; index++ {
		identity := fmt.Sprintf("rescan-auth-%02d", index)
		identities = append(identities, entities.UsageIdentity{Name: identity, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: identity, Type: "codex"})
	}
	if err := db.Create(&identities).Error; err != nil {
		t.Fatalf("seed rescan identities: %v", err)
	}
	var identityPageQueries atomic.Int64
	callbackName := "test:count_identity_rescan_pages"
	if err := db.Callback().Query().Before("gorm:query").Register(callbackName, func(tx *gorm.DB) {
		if tx.Statement.Table == "usage_identities" {
			identityPageQueries.Add(1)
		}
	}); err != nil {
		t.Fatalf("register identity page counter: %v", err)
	}
	t.Cleanup(func() { _ = db.Callback().Query().Remove(callbackName) })
	runner := poller.NewUsageAggregationRunner(db)

	if result, err := runner.RunOnce(context.Background()); err != nil || result.Kind != poller.UsageAggregationKindRollups {
		t.Fatalf("run initial empty rollups turn: result=%+v err=%v", result, err)
	}
	firstPage, err := runner.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("run first identity page: %v", err)
	}
	if firstPage.Kind != poller.UsageAggregationKindIdentity || !firstPage.Processed {
		t.Fatalf("unexpected first identity page: %+v", firstPage)
	}
	runner.NotifyUsageIdentitiesChanged()

	// 当前没有 rollup 工作，因此直接完成旧代际尾页；不能为了轮转插入空数据库 turn。
	secondPage, err := runner.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("run second identity page: %v", err)
	}
	if secondPage.Kind != poller.UsageAggregationKindIdentity || !secondPage.Processed {
		t.Fatalf("unexpected second identity page: %+v", secondPage)
	}
	// 尾页期间已收到更新代际，下一次仍应直接从 Identity 头部重扫。
	rescan, err := runner.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("run identity head rescan: %v", err)
	}
	if rescan.Kind != poller.UsageAggregationKindIdentity {
		t.Fatalf("expected notification to force identity head rescan, got %+v", rescan)
	}
	if got := identityPageQueries.Load(); got != 3 {
		t.Fatalf("expected first page, tail page, and head rescan queries, got %d", got)
	}
}

func TestUsageAggregationRunnerStaysDatabaseSilentAfterStartupCatchUp(t *testing.T) {
	// 先同步完成空库启动 catch-up，再观察后台静默阶段不能按固定间隔轮询数据库。
	db := openUsageAggregationRunnerDatabase(t)
	runner := poller.NewUsageAggregationRunnerWithOptions(db, poller.UsageAggregationRunnerOptions{DebounceInterval: 20 * time.Millisecond})
	if _, err := runner.RunOnce(context.Background()); err != nil {
		t.Fatalf("complete startup rollups turn: %v", err)
	}
	if _, err := runner.RunOnce(context.Background()); err != nil {
		t.Fatalf("complete startup identity turn: %v", err)
	}

	var queryCount atomic.Int64
	callbackName := "test:count_silent_runner_queries"
	if err := db.Callback().Query().Before("gorm:query").Register(callbackName, func(tx *gorm.DB) {
		queryCount.Add(1)
	}); err != nil {
		t.Fatalf("register silent query counter: %v", err)
	}
	t.Cleanup(func() { _ = db.Callback().Query().Remove(callbackName) })

	stop := startUsageAggregationTestRunner(t, runner)
	time.Sleep(80 * time.Millisecond)
	if got := queryCount.Load(); got != 0 {
		t.Fatalf("caught-up runner polled database %d times without notification", got)
	}
	// Identity-only 通知可以立即扫描身份，但不能创建 rollup checkpoint 或 usage debounce 工作。
	runner.NotifyUsageIdentitiesChanged()
	waitForUsageAggregationRunnerCondition(t, time.Second, func() bool { return queryCount.Load() > 0 })
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointOverview, 0)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointActivity, 0)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointLatency, 0)
	stop()
}

func TestUsageAggregationRunnerDebounceDoesNotResetAndStartupDoesNotWait(t *testing.T) {
	t.Run("startup catch-up is immediate", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			db := openUsageAggregationRunnerDatabase(t)
			now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
			if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{EventKey: "startup-immediate", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now}})); err != nil {
				t.Fatalf("insert startup event: %v", err)
			}
			runner := newUsageAggregationRunnerAt(db, now, 500*time.Millisecond)
			stop := startUsageAggregationTestRunner(t, runner)
			// 只等待当前工作阻塞，不推进虚拟时间；启动追赶不能依赖 debounce。
			synctest.Wait()
			assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointOverview, 1)
			stop()
		})
	})

	t.Run("later notifications share the first fixed window", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			db := openUsageAggregationRunnerDatabase(t)
			now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
			runner := newUsageAggregationRunnerAt(db, now, 500*time.Millisecond)
			// 同步完成空库启动扫描，后续事件只能走 debounce 路径。
			for range 2 {
				if _, err := runner.RunOnce(context.Background()); err != nil {
					t.Fatalf("complete startup catch-up: %v", err)
				}
			}
			stop := startUsageAggregationTestRunner(t, runner)
			if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{EventKey: "debounce-1", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now}})); err != nil {
				t.Fatalf("insert first debounce event: %v", err)
			}
			var first entities.UsageEvent
			if err := db.Where("event_key = ?", "debounce-1").Take(&first).Error; err != nil {
				t.Fatalf("load first debounce event: %v", err)
			}
			runner.NotifyUsageEventsCommitted([]entities.UsageEvent{first})
			// 先让 runner 建立计时器，再推进虚拟时间，固定首个窗口的起点。
			synctest.Wait()
			time.Sleep(300 * time.Millisecond)
			if usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointOverview) != 0 {
				t.Fatal("rollups ran before the fixed debounce window elapsed")
			}
			if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{EventKey: "debounce-2", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now.Add(time.Minute)}})); err != nil {
				t.Fatalf("insert second debounce event: %v", err)
			}
			var second entities.UsageEvent
			if err := db.Where("event_key = ?", "debounce-2").Take(&second).Error; err != nil {
				t.Fatalf("load second debounce event: %v", err)
			}
			runner.NotifyUsageEventsCommitted([]entities.UsageEvent{second})
			synctest.Wait()
			// 首次通知后的 499ms 仍不能聚合，500ms 必须覆盖第二次通知的目标。
			time.Sleep(199 * time.Millisecond)
			synctest.Wait()
			assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointOverview, 0)
			time.Sleep(time.Millisecond)
			synctest.Wait()
			assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointOverview, second.ID)
			stop()
		})
	})
}

func TestUsageAggregationRunnerBackgroundFailureStillLetsIdentityRun(t *testing.T) {
	// Activity 持续失败时 Overview、Latency 仍独立提交，下一 turn 的 Identity 也必须获得 writer。
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
	identity := entities.UsageIdentity{Name: "failure-auth", AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "failure-auth", Type: "codex"}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatalf("insert failure identity: %v", err)
	}
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{EventKey: "failure-event", APIGroupKey: "provider-a", Model: "model-a", AuthType: "oauth", AuthIndex: identity.Identity, Timestamp: now, TotalTokens: 1}})); err != nil {
		t.Fatalf("insert failure event: %v", err)
	}
	if err := db.Exec(`CREATE TRIGGER fail_background_activity
		BEFORE INSERT ON usage_activity_stats
		BEGIN SELECT RAISE(ABORT, 'forced background activity failure'); END`).Error; err != nil {
		t.Fatalf("create background failure trigger: %v", err)
	}
	runner := newUsageAggregationRunnerAt(db, now, 0)
	stop := startUsageAggregationTestRunner(t, runner)
	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		var stored entities.UsageIdentity
		return db.First(&stored, identity.ID).Error == nil && stored.TotalRequests == 1 && stored.LastAggregatedUsageEventID == 1
	})
	stop()
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointOverview, 1)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointActivity, 0)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointLatency, 1)
}

func TestUsageAggregationRunnerPersistentRollupFailureDoesNotFreezeHealthyRollupsAtOlderTarget(t *testing.T) {
	// Activity 持续失败后，新 5 秒窗口仍必须让 Overview/Latency 按自己的 checkpoint 处理后续事件。
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC)
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{
		EventKey: "persistent-failure-1", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now, TotalTokens: 1,
	}})); err != nil {
		t.Fatalf("insert first persistent-failure event: %v", err)
	}
	if err := db.Exec(`CREATE TRIGGER fail_persistent_activity
		BEFORE INSERT ON usage_activity_stats
		BEGIN SELECT RAISE(ABORT, 'forced persistent activity failure'); END`).Error; err != nil {
		t.Fatalf("create persistent Activity failure trigger: %v", err)
	}

	runner := newUsageAggregationRunnerAt(db, now, 20*time.Millisecond)
	stop := startUsageAggregationTestRunner(t, runner)
	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		return usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointOverview) == 1 &&
			usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointLatency) == 1
	})

	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{
		EventKey: "persistent-failure-2", APIGroupKey: "provider-a", Model: "model-a", Timestamp: now.Add(time.Minute), TotalTokens: 2,
	}})); err != nil {
		t.Fatalf("insert second persistent-failure event: %v", err)
	}
	var second entities.UsageEvent
	if err := db.Where("event_key = ?", "persistent-failure-2").Take(&second).Error; err != nil {
		t.Fatalf("load second persistent-failure event: %v", err)
	}
	runner.NotifyUsageEventsCommitted([]entities.UsageEvent{second})
	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		return usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointOverview) == second.ID &&
			usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointLatency) == second.ID
	})

	stop()
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointOverview, second.ID)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointActivity, 0)
	assertUsageAggregationCheckpointValue(t, db, entities.UsageAggregationCheckpointLatency, second.ID)
}

func TestUsageAggregationRunnerDirtyIdentityDeltaFastPathAndFallback(t *testing.T) {
	db := openUsageAggregationRunnerDatabase(t)
	now := time.Date(2026, 7, 26, 13, 0, 0, 0, time.UTC)
	touched := entities.UsageIdentity{Name: "Touched", AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auth-touched", Type: "codex"}
	apiProvider := entities.UsageIdentity{Name: "API Provider", AuthType: entities.UsageIdentityAuthTypeAIProvider, Identity: "provider-touched", Type: "codex"}
	untouched := entities.UsageIdentity{Name: "Untouched", AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auth-untouched", Type: "codex"}
	if err := db.Create(&[]entities.UsageIdentity{touched, apiProvider, untouched}).Error; err != nil {
		t.Fatalf("seed identities: %v", err)
	}
	ttft1 := int64(120)
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{
		EventKey: "delta-1", APIGroupKey: "provider-a", Model: "gpt-5",
		AuthType: "oauth", AuthIndex: "auth-touched", Timestamp: now,
		InputTokens: 10, OutputTokens: 5, TotalTokens: 15, LatencyMS: 450, TTFTMS: &ttft1,
	}})); err != nil {
		t.Fatalf("seed initial event: %v", err)
	}

	runner := newUsageAggregationRunnerAt(db, now, 10*time.Millisecond)
	stop := startUsageAggregationTestRunner(t, runner)
	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		var row entities.UsageIdentity
		return db.Where("identity = ?", "auth-touched").Take(&row).Error == nil && row.LastAggregatedUsageEventID == 1
	})

	// 1. 稳态事件到达后走脏身份增量快路径：合并 oauth/apikey、成功/失败、乱序事件并忽略无效字段，不触发全表扫描。
	var fullIdentityScans atomic.Int64
	var dirtyIdentityQueries atomic.Int64
	const scanCb = "test:count_identity_full_scans"
	if err := db.Callback().Query().After("gorm:query").Register(scanCb, func(tx *gorm.DB) {
		if tx.Statement.Table == "usage_identities" && tx.Statement.SQL.String() != "" {
			sqlStr := tx.Statement.SQL.String()
			if containsAll(sqlStr, "usage_identities", "ORDER BY") {
				if containsAll(sqlStr, "identity IN") {
					dirtyIdentityQueries.Add(1)
				} else {
					fullIdentityScans.Add(1)
				}
			}
		}
	}); err != nil {
		t.Fatalf("register scan counter: %v", err)
	}
	t.Cleanup(func() { _ = db.Callback().Query().Remove(scanCb) })

	ttft2 := int64(240)
	event2Time := now.Add(time.Minute)
	event3Time := now.Add(30 * time.Second)
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{
		{
			EventKey: "delta-2", APIGroupKey: "provider-a", Model: "gpt-5",
			AuthType: "oauth", AuthIndex: "auth-touched", Timestamp: event2Time,
			InputTokens: 20, OutputTokens: 15, TotalTokens: 35, LatencyMS: 900, TTFTMS: &ttft2,
		},
		{
			EventKey: "delta-3", APIGroupKey: "provider-a", Model: "gpt-5",
			AuthType: "oauth", AuthIndex: "auth-touched", Timestamp: event3Time,
			Failed: true, InputTokens: 5, OutputTokens: 0, TotalTokens: 5,
		},
		{
			EventKey: "delta-4", APIGroupKey: "provider-a", Model: "gpt-5",
			AuthType: "apikey", AuthIndex: "provider-touched", Timestamp: event2Time,
			InputTokens: 8, OutputTokens: 4, TotalTokens: 12,
		},
	})); err != nil {
		t.Fatalf("insert steady-state events: %v", err)
	}
	var batchEvents []entities.UsageEvent
	if err := db.Where("event_key IN ?", []string{"delta-2", "delta-3", "delta-4"}).Order("id desc").Find(&batchEvents).Error; err != nil {
		t.Fatalf("load steady-state events: %v", err)
	}
	// 逆序传入同批事件并混入非法/空白 auth，覆盖 min/max ID、乱序时间戳与忽略分支。
	batchEvents = append(batchEvents,
		entities.UsageEvent{ID: 0, AuthType: "oauth", AuthIndex: "ignored"},
		entities.UsageEvent{ID: 99999, AuthType: "unknown", AuthIndex: "ignored"},
		entities.UsageEvent{ID: 99999, AuthType: "oauth", AuthIndex: "   "},
	)
	maxBatchID := batchEvents[0].ID
	runner.NotifyUsageEventsCommitted(batchEvents)

	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		var oauthRow, apiRow entities.UsageIdentity
		return db.Where("identity = ?", "auth-touched").Take(&oauthRow).Error == nil &&
			oauthRow.TotalRequests == 3 &&
			db.Where("identity = ?", "provider-touched").Take(&apiRow).Error == nil &&
			apiRow.TotalRequests == 1 &&
			usageAggregationCheckpointCursor(t, db, entities.UsageAggregationCheckpointLatency) >= maxBatchID
	})
	if scans := fullIdentityScans.Load(); scans != 0 {
		t.Fatalf("expected steady-state dirty-key fast path to avoid full usage_identities scan, got %d scans", scans)
	}
	if dirtyQueries := dirtyIdentityQueries.Load(); dirtyQueries == 0 {
		t.Fatal("expected dirty-key lookup query (identity IN) to run")
	}
	var updatedTouched, updatedAPI, updatedUntouched entities.UsageIdentity
	if err := db.Where("identity = ?", "auth-touched").Take(&updatedTouched).Error; err != nil {
		t.Fatalf("load touched identity: %v", err)
	}
	if err := db.Where("identity = ?", "provider-touched").Take(&updatedAPI).Error; err != nil {
		t.Fatalf("load api provider identity: %v", err)
	}
	if err := db.Where("identity = ?", "auth-untouched").Take(&updatedUntouched).Error; err != nil {
		t.Fatalf("load untouched identity: %v", err)
	}
	if updatedTouched.TotalRequests != 3 || updatedTouched.SuccessCount != 2 || updatedTouched.FailureCount != 1 || updatedTouched.InputTokens != 35 || updatedTouched.OutputTokens != 20 || updatedTouched.TotalTokens != 55 {
		t.Fatalf("touched identity delta stats mismatch: %+v", updatedTouched)
	}
	if updatedAPI.TotalRequests != 1 || updatedAPI.TotalTokens != 12 {
		t.Fatalf("api provider identity delta stats mismatch: %+v", updatedAPI)
	}
	if updatedUntouched.TotalRequests != 0 || updatedUntouched.LastAggregatedUsageEventID != 0 {
		t.Fatalf("untouched identity should remain unchanged: %+v", updatedUntouched)
	}
	var latencyRows int64
	if err := db.Model(&entities.UsageLatencyStat{}).Count(&latencyRows).Error; err != nil || latencyRows == 0 {
		t.Fatalf("expected zero-triple-decode latency rollup rows, count=%d err=%v", latencyRows, err)
	}

	// 2. deferForInbox 让路时不得丢失已入队的脏身份键，排空后必须完整汇总（同时覆盖 StatsResetAt 精确切分）。
	resetAt := now.Add(75 * time.Second)
	if err := db.Model(&entities.UsageIdentity{}).Where("identity = ?", "auth-touched").Update("stats_reset_at", resetAt).Error; err != nil {
		t.Fatalf("set stats_reset_at: %v", err)
	}
	var blockInbox atomic.Bool
	blockInbox.Store(true)
	runner.SetInboxPendingCheck(func(context.Context) (bool, error) {
		return blockInbox.Load(), nil
	})
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{
		{
			EventKey: "delta-defer-pre-reset", APIGroupKey: "provider-a", Model: "gpt-5",
			AuthType: "oauth", AuthIndex: "auth-touched", Timestamp: resetAt.Add(-5 * time.Second),
			InputTokens: 4, OutputTokens: 2, TotalTokens: 6,
		},
		{
			EventKey: "delta-defer-post-reset", APIGroupKey: "provider-a", Model: "gpt-5",
			AuthType: "oauth", AuthIndex: "auth-touched", Timestamp: resetAt.Add(5 * time.Second),
			InputTokens: 11, OutputTokens: 3, TotalTokens: 14,
		},
	})); err != nil {
		t.Fatalf("insert deferred reset events: %v", err)
	}
	var postResetEvent entities.UsageEvent
	if err := db.Where("event_key = ?", "delta-defer-post-reset").Take(&postResetEvent).Error; err != nil {
		t.Fatalf("load post-reset event: %v", err)
	}
	// 仅通知后一条事件制造 gap，验证基于行游标的脏键汇总仍能无遗漏覆盖中间未通知的 pre-reset 事件。
	runner.NotifyUsageEventsCommitted([]entities.UsageEvent{postResetEvent})
	time.Sleep(35 * time.Millisecond)
	blockInbox.Store(false)
	runner.NotifyInboxDrained()
	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		var row entities.UsageIdentity
		return db.Where("identity = ?", "auth-touched").Take(&row).Error == nil &&
			row.LastAggregatedUsageEventID == postResetEvent.ID
	})
	var afterReset entities.UsageIdentity
	if err := db.Where("identity = ?", "auth-touched").Take(&afterReset).Error; err != nil {
		t.Fatalf("load identity after deferred reset batch: %v", err)
	}
	// 总计 5 条事件（55+6+14=75），其中 resetAt 之前新增的 pre-reset 事件必须计入 ResetTotalRequests/ResetTotalTokens。
	if afterReset.TotalRequests != 5 || afterReset.TotalTokens != 75 || afterReset.ResetTotalRequests != 1 || afterReset.ResetTotalTokens != 6 {
		t.Fatalf("deferred + StatsResetAt + gap stats mismatch: %+v", afterReset)
	}
	runner.SetInboxPendingCheck(nil)

	// 3. 脏身份事务写入失败时必须升级回全表扫描，并在故障解除后不丢失增量。
	if err := db.Exec(`CREATE TRIGGER fail_delta_identity_once
		BEFORE UPDATE ON usage_identities
		BEGIN SELECT RAISE(ABORT, 'forced delta identity failure'); END`).Error; err != nil {
		t.Fatalf("create delta failure trigger: %v", err)
	}
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{
		EventKey: "delta-fail-recover", APIGroupKey: "provider-a", Model: "gpt-5",
		AuthType: "apikey", AuthIndex: "provider-touched", Timestamp: now.Add(90 * time.Second),
		InputTokens: 9, OutputTokens: 1, TotalTokens: 10,
	}})); err != nil {
		t.Fatalf("insert recovery event: %v", err)
	}
	var recoverEvent entities.UsageEvent
	if err := db.Where("event_key = ?", "delta-fail-recover").Take(&recoverEvent).Error; err != nil {
		t.Fatalf("load recovery event: %v", err)
	}
	runner.NotifyUsageEventsCommitted([]entities.UsageEvent{recoverEvent})
	// 等待快路径失败后卸载 trigger，验证升级的全表扫描自动补平该事件。
	time.Sleep(40 * time.Millisecond)
	if err := db.Exec(`DROP TRIGGER fail_delta_identity_once`).Error; err != nil {
		t.Fatalf("drop delta failure trigger: %v", err)
	}
	runner.NotifyUsageEventsCommitted([]entities.UsageEvent{recoverEvent})
	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		var row entities.UsageIdentity
		return db.Where("identity = ?", "provider-touched").Take(&row).Error == nil && row.TotalRequests == 2 && row.TotalTokens == 22
	})

	// 4. 新身份晚于事件入库时，NotifyUsageIdentitiesChanged 必须回退到全量分页补算并追平历史统计。
	if _, _, err := repository.InsertUsageEvents(db, priceRunnerFixtureEvents([]entities.UsageEvent{{
		EventKey: "late-identity-event", APIGroupKey: "provider-a", Model: "gpt-5",
		AuthType: "oauth", AuthIndex: "auth-late", Timestamp: now.Add(2 * time.Minute),
		InputTokens: 7, OutputTokens: 3, TotalTokens: 10,
	}})); err != nil {
		t.Fatalf("insert late identity event: %v", err)
	}
	late := entities.UsageIdentity{Name: "Late", AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auth-late", Type: "codex"}
	if err := db.Create(&late).Error; err != nil {
		t.Fatalf("seed late identity: %v", err)
	}
	runner.NotifyUsageIdentitiesChanged()
	waitForUsageAggregationRunnerCondition(t, 2*time.Second, func() bool {
		var row entities.UsageIdentity
		return db.Where("identity = ?", "auth-late").Take(&row).Error == nil && row.TotalRequests == 1 && row.TotalTokens == 10
	})
	stop()
}

func containsAll(haystack string, needles ...string) bool {
	for _, needle := range needles {
		found := false
		for i := 0; i+len(needle) <= len(haystack); i++ {
			if haystack[i:i+len(needle)] == needle {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

func assertUsageAggregationCheckpointValue(t *testing.T, db *gorm.DB, name entities.UsageAggregationCheckpointName, want int64) {
	t.Helper()
	if got := usageAggregationCheckpointCursor(t, db, name); got != want {
		t.Fatalf("checkpoint %s = %d, want %d", name, got, want)
	}
}

func usageAggregationCheckpointCursor(t *testing.T, db *gorm.DB, name entities.UsageAggregationCheckpointName) int64 {
	t.Helper()
	var checkpoint entities.UsageAggregationCheckpoint
	if err := db.Where("name = ?", name).Take(&checkpoint).Error; err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("load checkpoint %s: %v", name, err)
	}
	return checkpoint.LastAggregatedUsageEventID
}

func waitForUsageAggregationRunnerCondition(t *testing.T, timeout time.Duration, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !condition() {
		t.Fatal("usage aggregation runner condition was not reached before timeout")
	}
}

func newUsageAggregationRunnerAt(db *gorm.DB, now time.Time, debounceInterval time.Duration) *poller.UsageAggregationRunner {
	return poller.NewUsageAggregationRunnerWithOptions(db, poller.UsageAggregationRunnerOptions{
		DebounceInterval: debounceInterval,
		NowFunc:          func() time.Time { return now },
	})
}

func countUsageAggregationEventPages(t *testing.T, db *gorm.DB) *atomic.Int64 {
	t.Helper()
	count := &atomic.Int64{}
	const callbackName = "test:count_usage_event_pages"
	if err := db.Callback().Query().After("gorm:query").Register(callbackName, func(tx *gorm.DB) {
		// 固定投影只出现在共享/回退事件页，不计 MAX(id) 与 Identity 查询。
		if tx.Statement.Table == "usage_events" && len(tx.Statement.Selects) == 1 && tx.Statement.Selects[0] == entities.UsageAggregationEventProjectionColumns {
			count.Add(1)
		}
	}); err != nil {
		t.Fatalf("register usage event page counter: %v", err)
	}
	t.Cleanup(func() { _ = db.Callback().Query().Remove(callbackName) })
	return count
}

func startUsageAggregationTestRunner(t *testing.T, runner *poller.UsageAggregationRunner) func() {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	var runErr error
	go func() {
		defer close(done)
		runErr = runner.Run(ctx)
	}()
	stop := func() {
		t.Helper()
		cancel()
		<-done
		if runErr != nil {
			t.Fatalf("stop usage aggregation runner: %v", runErr)
		}
	}
	t.Cleanup(stop)
	return stop
}
