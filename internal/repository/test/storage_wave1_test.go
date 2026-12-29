package test

import (
	"context"
	"errors"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/latency"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/repository/latencystore"
)

func TestInsertErrorEventsBatchPersistsAndPopulatesIDs(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 10, 12, 8, 30, 0, 0, time.Local)
	retryAt := now.Add(time.Minute)
	exceeded := true
	backoff := 2
	modelName := "gpt-5"
	events := []entities.ErrorEvent{
		{
			Timestamp:              now,
			ReceivedAt:             now.Add(time.Second),
			Provider:               "codex",
			Model:                  "gpt-5",
			AuthID:                 "aid-1",
			AuthIndex:              "auth-1",
			StatusCode:             429,
			Body:                   "rate limited",
			Code:                   "rate_limit",
			Retryable:              true,
			AuthStatus:             "cooldown",
			AuthNextRetryAfter:     &retryAt,
			AuthQuotaExceeded:      &exceeded,
			AuthQuotaBackoffLevel:  &backoff,
			AuthModelName:          &modelName,
			AuthModelQuotaExceeded: &exceeded,
		},
		{
			Timestamp:  now.Add(2 * time.Second),
			ReceivedAt: now.Add(3 * time.Second),
			Provider:   "claude",
			Model:      "claude-sonnet",
			AuthID:     "aid-2",
			AuthIndex:  "auth-1",
			StatusCode: 500,
			Body:       "upstream failed",
		},
	}

	if err := repository.InsertErrorEventsBatch(context.Background(), db, events); err != nil {
		t.Fatalf("InsertErrorEventsBatch returned error: %v", err)
	}
	if events[0].ID <= 0 || events[1].ID <= events[0].ID {
		t.Fatalf("expected populated monotonic IDs, got %d, %d", events[0].ID, events[1].ID)
	}
	if err := repository.InsertErrorEventsBatch(context.Background(), db, nil); err != nil {
		t.Fatalf("expected empty batch to succeed: %v", err)
	}
	if err := repository.InsertErrorEventsBatch(context.Background(), nil, events); err == nil {
		t.Fatal("expected nil db error")
	}

	page, err := repository.ListErrorEventsByAuthIndex(context.Background(), db, "auth-1", nil, 10)
	if err != nil {
		t.Fatalf("ListErrorEventsByAuthIndex returned error: %v", err)
	}
	if len(page.Events) != 2 || page.Events[0].StatusCode != 500 || page.Events[1].StatusCode != 429 {
		t.Fatalf("unexpected persisted error events: %+v", page.Events)
	}
	if page.Events[1].AuthNextRetryAfter == nil || !page.Events[1].AuthNextRetryAfter.Equal(retryAt) {
		t.Fatalf("expected retry_after timestamp preserved, got %+v", page.Events[1].AuthNextRetryAfter)
	}
}

func TestMarkRedisUsageInboxProcessFailedBatchUpdatesAndDiscards(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 10, 12, 9, 0, 0, 0, time.UTC)
	rows, err := repository.InsertRedisUsageInboxMessages(db, []dto.RedisInboxInsert{
		{Source: testRedisInboxSource, RawMessage: `{"request_id":"fail-a"}`, PoppedAt: now},
		{Source: testRedisInboxSource, RawMessage: `{"request_id":"fail-b"}`, PoppedAt: now},
	})
	if err != nil {
		t.Fatalf("InsertRedisUsageInboxMessages returned error: %v", err)
	}
	if err := db.Table("redis_usage_inboxes").Where("id = ?", rows[1].ID).Update("attempt_count", 4).Error; err != nil {
		t.Fatalf("seed attempt count: %v", err)
	}

	if err := repository.MarkRedisUsageInboxProcessFailedBatch(db, []repository.RedisUsageInboxFailedUpdate{
		{ID: rows[0].ID, Err: errors.New("temporary failure")},
		{ID: rows[1].ID, Err: errors.New("final failure")},
	}); err != nil {
		t.Fatalf("MarkRedisUsageInboxProcessFailedBatch returned error: %v", err)
	}
	if err := repository.MarkRedisUsageInboxProcessFailedBatch(db, nil); err != nil {
		t.Fatalf("expected empty failed batch to succeed: %v", err)
	}
	if err := repository.MarkRedisUsageInboxProcessFailedBatch(nil, []repository.RedisUsageInboxFailedUpdate{{ID: rows[0].ID}}); err == nil {
		t.Fatal("expected nil db error")
	}

	var stored []entities.RedisUsageInbox
	if err := db.Order("id asc").Find(&stored).Error; err != nil {
		t.Fatalf("reload inbox rows: %v", err)
	}
	if stored[0].Status != repository.RedisUsageInboxStatusProcessFailed || stored[0].AttemptCount != 1 || stored[0].LastError != "temporary failure" {
		t.Fatalf("unexpected first failed inbox row: %+v", stored[0])
	}
	if stored[1].Status != repository.RedisUsageInboxStatusDiscarded || stored[1].AttemptCount != 5 || stored[1].LastError != "final failure" {
		t.Fatalf("unexpected second discarded inbox row: %+v", stored[1])
	}
}

func TestReplaceUsageIdentitiesWithChangedReportsActualMutations(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 10, 12, 10, 0, 0, 0, time.UTC)

	cred := []entities.UsageIdentity{{Name: "Cred A", Identity: "cred-a", Type: "codex"}}
	changed, err := repository.ReplaceUsageIdentitiesForAuthTypeWithChanged(context.Background(), db, cred, entities.UsageIdentityAuthTypeCredential, now)
	if err != nil || !changed {
		t.Fatalf("expected initial auth replace changed=true, got changed=%t err=%v", changed, err)
	}
	changed, err = repository.ReplaceUsageIdentitiesForAuthTypeWithChanged(context.Background(), db, cred, entities.UsageIdentityAuthTypeCredential, now.Add(time.Minute))
	if err != nil || changed {
		t.Fatalf("expected unchanged auth replace changed=false, got changed=%t err=%v", changed, err)
	}

	prov := []entities.UsageIdentity{{Name: "Prov A", Identity: "prov-a", Type: "claude"}}
	changed, err = repository.ReplaceUsageIdentitiesForProviderTypesWithChanged(context.Background(), db, prov, []string{"claude"}, now)
	if err != nil || !changed {
		t.Fatalf("expected initial provider replace changed=true, got changed=%t err=%v", changed, err)
	}
	changed, err = repository.ReplaceUsageIdentitiesForProviderTypesWithChanged(context.Background(), db, prov, []string{"claude"}, now.Add(time.Minute))
	if err != nil || changed {
		t.Fatalf("expected unchanged provider replace changed=false, got changed=%t err=%v", changed, err)
	}
}

func TestAggregateUsageIdentityStatsByKeysUpdatesOnlyDirtyIdentitiesAndPreservesReset(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 10, 12, 11, 0, 0, 0, time.UTC)
	if err := repository.ReplaceUsageIdentitiesForAuthType(context.Background(), db, []entities.UsageIdentity{
		{Name: "Cred Dirty", Identity: "cred-dirty", Type: "codex"},
		{Name: "Cred Untouched", Identity: "cred-untouched", Type: "codex"},
	}, entities.UsageIdentityAuthTypeCredential, now); err != nil {
		t.Fatalf("seed credential identities: %v", err)
	}
	if err := repository.ReplaceUsageIdentitiesForAuthType(context.Background(), db, []entities.UsageIdentity{
		{Name: "Prov Dirty", Identity: "prov-dirty", Type: "claude"},
	}, entities.UsageIdentityAuthTypeAIProvider, now); err != nil {
		t.Fatalf("seed provider identity: %v", err)
	}

	events := []entities.UsageEvent{
		{EventKey: "e1", AuthType: "oauth", AuthIndex: "cred-dirty", Timestamp: now.Add(-10 * time.Minute), InputTokens: 100, OutputTokens: 50, TotalTokens: 150},
		{EventKey: "e2", AuthType: "oauth", AuthIndex: "cred-dirty", Timestamp: now.Add(-5 * time.Minute), Failed: true, InputTokens: 20, TotalTokens: 20},
		{EventKey: "e3", AuthType: "oauth", AuthIndex: "cred-untouched", Timestamp: now.Add(-4 * time.Minute), InputTokens: 50, TotalTokens: 50},
		{EventKey: "e4", AuthType: "apikey", AuthIndex: "prov-dirty", Timestamp: now.Add(-3 * time.Minute), InputTokens: 80, TotalTokens: 80},
	}
	if _, _, err := repository.InsertUsageEvents(db, events); err != nil {
		t.Fatalf("insert usage events: %v", err)
	}

	// 空输入/空白 identity 安全返回 0；nil db 报错。
	if n, err := repository.AggregateUsageIdentityStatsByKeys(context.Background(), db, nil, now); err != nil || n != 0 {
		t.Fatalf("expected empty keys to return 0, got %d %v", n, err)
	}
	if n, err := repository.AggregateUsageIdentityStatsByKeys(context.Background(), db, []repository.UsageIdentityKey{{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "  "}}, now); err != nil || n != 0 {
		t.Fatalf("expected blank identity key to return 0, got %d %v", n, err)
	}
	if _, err := repository.AggregateUsageIdentityStatsByKeys(context.Background(), nil, []repository.UsageIdentityKey{{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "cred-dirty"}}, now); err == nil {
		t.Fatal("expected nil db error")
	}

	// 只传 cred-dirty 和 prov-dirty（含重复 key 和不存在 key）：应跳过 cred-untouched。
	updated, err := repository.AggregateUsageIdentityStatsByKeys(context.Background(), db, []repository.UsageIdentityKey{
		{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "cred-dirty"},
		{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: " cred-dirty "},
		{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "missing-identity"},
		{AuthType: entities.UsageIdentityAuthTypeAIProvider, Identity: "prov-dirty"},
	}, now)
	if err != nil {
		t.Fatalf("AggregateUsageIdentityStatsByKeys returned error: %v", err)
	}
	if updated != 2 {
		t.Fatalf("expected 2 updated identities, got %d", updated)
	}

	var credDirty, credUntouched, provDirty entities.UsageIdentity
	if err := db.Where("identity = ?", "cred-dirty").Take(&credDirty).Error; err != nil {
		t.Fatalf("reload cred-dirty: %v", err)
	}
	if err := db.Where("identity = ?", "cred-untouched").Take(&credUntouched).Error; err != nil {
		t.Fatalf("reload cred-untouched: %v", err)
	}
	if err := db.Where("identity = ?", "prov-dirty").Take(&provDirty).Error; err != nil {
		t.Fatalf("reload prov-dirty: %v", err)
	}
	if credDirty.TotalRequests != 2 || credDirty.SuccessCount != 1 || credDirty.FailureCount != 1 || credDirty.TotalTokens != 170 || credDirty.LastAggregatedUsageEventID != events[1].ID {
		t.Fatalf("unexpected cred-dirty stats: %+v", credDirty)
	}
	if provDirty.TotalRequests != 1 || provDirty.TotalTokens != 80 || provDirty.LastAggregatedUsageEventID != events[3].ID {
		t.Fatalf("unexpected prov-dirty stats: %+v", provDirty)
	}
	if credUntouched.TotalRequests != 0 || credUntouched.LastAggregatedUsageEventID != 0 {
		t.Fatalf("expected cred-untouched not to be scanned, got %+v", credUntouched)
	}

	// 验证重置点后的 pre-reset 与 post-reset 混合增量保持 100% 一致。
	if err := repository.ResetUsageIdentityStats(context.Background(), db, credDirty.ID, now); err != nil {
		t.Fatalf("ResetUsageIdentityStats returned error: %v", err)
	}
	more := []entities.UsageEvent{
		{EventKey: "e5-pre", AuthType: "oauth", AuthIndex: "cred-dirty", Timestamp: now.Add(-2 * time.Minute), InputTokens: 20, CacheReadTokens: 5, TotalTokens: 30},
		{EventKey: "e6-post", AuthType: "oauth", AuthIndex: "cred-dirty", Timestamp: now.Add(2 * time.Minute), InputTokens: 40, CacheReadTokens: 10, TotalTokens: 60},
	}
	if _, _, err := repository.InsertUsageEvents(db, more); err != nil {
		t.Fatalf("insert post-reset events: %v", err)
	}
	updated, err = repository.AggregateUsageIdentityStatsByKeys(context.Background(), db, []repository.UsageIdentityKey{
		{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "cred-dirty"},
	}, now.Add(2*time.Minute))
	if err != nil || updated != 1 {
		t.Fatalf("expected 1 updated identity after reset, got updated=%d err=%v", updated, err)
	}
	if err := db.Where("identity = ?", "cred-dirty").Take(&credDirty).Error; err != nil {
		t.Fatalf("reload cred-dirty after reset: %v", err)
	}
	if credDirty.TotalRequests != 4 || credDirty.ResetTotalRequests != 3 || credDirty.ResetTotalTokens != 200 || credDirty.TotalTokens != 260 || credDirty.LastAggregatedUsageEventID != more[1].ID {
		t.Fatalf("unexpected cred-dirty stats after reset: %+v", credDirty)
	}
}

func TestLatencyPrepareRowStatesMatchesPrepareRowsAndValidatesHeaders(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 10, 12, 12, 0, 0, 0, time.Local)
	events1 := []entities.UsageEvent{
		validLatencyEvent(1, "k-live", now.Add(-10*time.Minute), 120, 800),
		validLatencyEvent(2, "k-live", now.Add(-5*time.Minute), 240, 1600),
	}
	states1, err := latency.BuildRowStates(events1, now)
	if err != nil {
		t.Fatalf("BuildRowStates page 1: %v", err)
	}
	if err := repository.ApplyUsageLatencyAggregationStates(context.Background(), db, 0, 2, states1, now); err != nil {
		t.Fatalf("ApplyUsageLatencyAggregationStates page 1: %v", err)
	}

	events2 := []entities.UsageEvent{
		validLatencyEvent(3, "k-live", now.Add(-time.Minute), 360, 2400),
	}
	states2, err := latency.BuildRowStates(events2, now)
	if err != nil {
		t.Fatalf("BuildRowStates page 2: %v", err)
	}
	if err := repository.ApplyUsageLatencyAggregationStates(context.Background(), db, 2, 3, states2, now.Add(time.Minute)); err != nil {
		t.Fatalf("ApplyUsageLatencyAggregationStates page 2: %v", err)
	}

	var rows []entities.UsageLatencyStat
	if err := db.Order("bucket_type asc").Find(&rows).Error; err != nil {
		t.Fatalf("load merged latency rows: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("expected 2 merged latency rows, got %d", len(rows))
	}
	for _, row := range rows {
		assertLatencyStoredRow(t, row, 3, 360, 2400, 3)
	}
	// 验证空输入与非法头部拒绝路径。
	if prepared, err := latencystore.PrepareRowStates(db, nil, now); err != nil || len(prepared) != 0 {
		t.Fatalf("expected empty PrepareRowStates to return empty slice, got %v %v", prepared, err)
	}
	badRow := rows[0]
	badRow.TTFTSketch = nil
	if err := latencystore.WritePreparedRows(db, []entities.UsageLatencyStat{badRow}); err == nil {
		t.Fatal("expected WritePreparedRows to reject empty TTFT sketch header")
	}
}
