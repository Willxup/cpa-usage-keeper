package test

import (
	"context"
	"errors"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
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
