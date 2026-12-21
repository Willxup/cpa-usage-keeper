package test

import (
	"context"
	"testing"
	"time"

	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
)

func TestUsageSessionsUsesReaderPoolWhenWriterOccupied(t *testing.T) {
	db, writerSQL, _ := openTestDatabasePools(t, "sessions-pool.db")
	insertSessionEvents(
		t,
		db,
		sessionEvent("a", "root-1", "", "2026-11-10T00:00:00Z"),
		sessionEvent("a", "child-1", "root-1", "2026-11-10T00:05:00Z"),
	)

	heldWriter, err := writerSQL.Conn(context.Background())
	if err != nil {
		t.Fatalf("hold writer connection: %v", err)
	}
	defer heldWriter.Close()

	queryCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	page, err := repository.ListUsageSessionsWithFilter(db.WithContext(queryCtx), dto.UsageSessionQuery{
		StartTime:    sessionAt("2026-11-09T00:00:00Z"),
		EndTime:      sessionAt("2026-11-11T00:00:00Z"),
		EndExclusive: true,
	})
	if err != nil {
		t.Fatalf("expected session read transaction to bypass occupied writer: %v", err)
	}
	if page.TotalCount != 1 || len(page.Sessions) != 1 || page.Sessions[0].Metrics.TotalCount != 2 {
		t.Fatalf("unexpected session page: %+v", page)
	}
}
