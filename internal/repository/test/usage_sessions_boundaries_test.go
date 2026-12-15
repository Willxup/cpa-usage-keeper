package test

import (
	"math"
	"slices"
	"testing"

	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
)

func TestUsageSessionRootsKeepExactEdgesAndHistoricalOffsets(t *testing.T) {
	withRepositoryTestLocation(t, "UTC")
	db := openTestDatabase(t)
	upper := insertSessionEvents(t, db,
		sessionEvent("a", "before", "", "2026-11-10T00:00:00Z"),
		sessionEvent("a", "start", "", "2026-11-10T00:00:00.5Z"),
		sessionEvent("a", "inside", "", "2026-11-10T00:00:01Z"),
		sessionEvent("a", "inside", "", "2026-11-10T00:00:02.25Z"),
		sessionEvent("a", "end", "", "2026-11-10T00:01:00.5Z"),
		sessionEvent("a", "after", "", "2026-11-10T00:01:00.501Z"),
		sessionEvent("a", "historical", "", "2026-11-10T00:00:30Z"),
	)
	// 本地钟面在窗口内，但保留原偏移的历史记录实际早了八小时。
	if err := db.Exec(`UPDATE usage_events SET timestamp = ? WHERE session_id = ?`, "2026-11-10T00:00:30+08:00", "historical").Error; err != nil {
		t.Fatal(err)
	}
	filter := sessionFilter(upper)
	filter.StartTime = sessionAt("2026-11-10T00:00:00.5Z")
	filter.EndTime = sessionAt("2026-11-10T00:01:00.5Z")
	for _, exclusive := range []bool{true, false} {
		filter.EndExclusive = exclusive
		groups, err := repository.ResolveUsageSessionMembership(db, filter)
		if err != nil {
			t.Fatal(err)
		}
		want := []string{"inside", "start"}
		if !exclusive {
			want = append([]string{"end"}, want...)
		}
		var got []string
		for _, group := range groups {
			got = append(got, group.RootSessionID)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("exclusive=%v: roots %v, want %v", exclusive, got, want)
		}
	}
}

func TestUsageSessionsDSTActivityAndRootUserAgent(t *testing.T) {
	withRepositoryTestLocation(t, "America/Los_Angeles")
	db := openTestDatabase(t)
	a := sessionEvent("a", "root-a", "", "2026-11-01T01:59:00-07:00")
	a.UserAgent = new("claude-cli/2")
	b := sessionEvent("a", "root-b", "", "2026-11-01T01:30:00-08:00")
	latestRoot := sessionEvent("a", "root-a", "", "2026-11-01T01:05:00-08:00")
	latestRoot.UserAgent = new("pi")
	latestChild := sessionEvent("a", "child", "root-a", "2026-11-01T01:30:00-08:00")
	oldWithLargestID := sessionEvent("a", "root-a", "", "2026-11-01T01:00:00-07:00")
	oldWithLargestID.UserAgent = new("codex_cli_rs/1")
	upper := insertSessionEvents(t, db, a, b, latestRoot, latestChild, oldWithLargestID, sessionEvent("a", "end", "", "2026-11-01T02:00:00-08:00"))
	filter := dto.UsageSessionQuery{StartTime: sessionAt("2026-11-01T00:30:00-07:00"), EndTime: sessionAt("2026-11-01T02:00:00-08:00"), EndExclusive: true, UpperEventID: upper}
	page, err := repository.ListUsageSessionsWithFilter(db, filter)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Sessions) != 2 || page.Sessions[0].RootSessionID != "root-a" || page.Sessions[1].RootSessionID != "root-b" {
		t.Fatalf("real-time tie order=%+v", page.Sessions)
	}
	row := page.Sessions[0]
	if row.RootUserAgent == nil || *row.RootUserAgent != "pi" || !row.LatestActivity.Equal(latestChild.Timestamp) || row.Metrics.TotalCount != 4 {
		t.Fatalf("DST root=%+v", row)
	}
	filter.AfterTimestamp = &row.LatestActivity
	filter.AfterEventID = row.LatestEventID
	next, err := repository.ListUsageSessionsWithFilter(db, filter)
	if err != nil {
		t.Fatal(err)
	}
	if len(next.Sessions) != 1 || next.Sessions[0].RootSessionID != "root-b" {
		t.Fatalf("tie cursor=%+v", next)
	}
}

func TestUsageSessionsInvalidPersistedCostsAreErrors(t *testing.T) {
	for _, value := range []any{nil, math.Inf(1), math.Inf(-1), math.NaN()} {
		t.Run("cost", func(t *testing.T) {
			db := openTestDatabase(t)
			upper := insertSessionEvents(t, db, sessionEvent("a", "root", "", "2026-11-10T00:00:00Z"))
			if err := db.Exec("UPDATE usage_events SET cost_usd = ?, cost_available = ?", value, false).Error; err != nil {
				t.Fatal(err)
			}
			if _, err := repository.ListUsageSessionsWithFilter(db, sessionFilter(upper)); err == nil {
				t.Fatalf("invalid cost %v must not be hidden by availability", value)
			}
		})
	}
	db := openTestDatabase(t)
	upper := insertSessionEvents(t, db, sessionEvent("a", "root", "", "2026-11-10T00:00:00Z"))
	if err := db.Exec("UPDATE usage_events SET cost_available = NULL").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := repository.ListUsageSessionsWithFilter(db, sessionFilter(upper)); err == nil {
		t.Fatal("NULL availability must not become known zero")
	}
}
