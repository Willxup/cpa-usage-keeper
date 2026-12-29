package test

import (
	"context"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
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
