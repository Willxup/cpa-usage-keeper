package test

import (
	"fmt"
	"reflect"
	"sort"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
)

func sessionAt(value string) time.Time {
	at, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		panic(err)
	}
	return timeutil.NormalizeStorageTime(at)
}
func sessionEvent(api, id, parent, at string) entities.UsageEvent {
	e := entities.UsageEvent{APIGroupKey: api, SessionID: id, Timestamp: sessionAt(at), CostUSD: new(float64), CostAvailable: new(true), AuthType: "auth_files", AuthIndex: "credential-1", Model: "gpt-5", TotalTokens: 10}
	if parent != "" {
		e.ParentSessionID = &parent
	}
	return e
}
func insertSessionEvents(t testing.TB, db *gorm.DB, events ...entities.UsageEvent) int64 {
	t.Helper()
	if err := db.Create(&events).Error; err != nil {
		t.Fatal(err)
	}
	return events[len(events)-1].ID
}
func sessionFilter(upper int64) dto.UsageSessionQuery {
	return dto.UsageSessionQuery{StartTime: sessionAt("2026-11-10T00:00:00Z"), EndTime: sessionAt("2026-11-11T00:00:00Z"), EndExclusive: true, UpperEventID: upper}
}

func TestUsageSessionMembership(t *testing.T) {
	db := openTestDatabase(t)
	upper := insertSessionEvents(t, db,
		sessionEvent("a", "root", "", "2026-11-10T00:00:00Z"),
		sessionEvent("a", "root", "", "2026-11-09T00:00:00Z"),
		sessionEvent("a", "child", "root", "2026-11-01T00:00:00Z"),
		sessionEvent("a", "child", "root", "2026-11-12T00:00:00Z"),
		sessionEvent("a", "fork", "child", "2026-11-12T01:00:00Z"),
		sessionEvent("a", "sibling", "root", "2026-11-12T00:00:00Z"),
		sessionEvent("a", "old-root", "", "2026-11-09T00:00:00Z"),
		sessionEvent("a", "active-child", "old-root", "2026-11-10T00:00:00Z"),
		sessionEvent("a", "orphan", "missing", "2026-11-10T00:00:00Z"),
		sessionEvent("a", "not-root", "", "2026-11-10T00:00:00Z"),
		sessionEvent("a", "not-root", "missing", "2026-11-09T00:00:00Z"),
		sessionEvent("a", "", "", "2026-11-10T00:00:00Z"),
		sessionEvent("b", "root", "", "2026-11-10T00:00:00.5Z"),
		sessionEvent("b", "child", "root", "2026-11-10T00:00:00Z"),
		sessionEvent("a", "end-exclusive", "", "2026-11-11T00:00:00Z"),
	)
	insertSessionEvents(t, db, sessionEvent("a", "late-child", "root", "2026-11-10T00:00:00Z"), sessionEvent("a", "root", "new-parent", "2026-11-10T00:00:00Z"))
	for _, api := range []string{"", "a", "b"} {
		filter := sessionFilter(upper)
		filter.APIGroupKey = api
		groups, err := repository.ResolveUsageSessionMembership(db, filter)
		if err != nil {
			t.Fatal(err)
		}
		got := map[string][]string{}
		for _, group := range groups {
			sort.Strings(group.SessionIDs)
			got[group.APIGroupKey+":"+group.RootSessionID] = group.SessionIDs
		}
		want := map[string][]string{}
		if api != "b" {
			want["a:root"] = []string{"child", "fork", "root", "sibling"}
		}
		if api != "a" {
			want["b:root"] = []string{"child", "root"}
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("key=%s got %v want %v", api, got, want)
		}
	}
}

func TestUsageSessionConflictingParentsFail(t *testing.T) {
	for _, other := range []string{"root", "other-root", "missing", "child"} {
		t.Run(other, func(t *testing.T) {
			db := openTestDatabase(t)
			upper := insertSessionEvents(t, db, sessionEvent("a", "root", "", "2026-11-10T00:00:00Z"), sessionEvent("a", "other-root", "", "2026-11-10T00:00:00Z"), sessionEvent("a", "child", "root", "2026-11-10T00:00:00Z"), sessionEvent("a", "child", other, "2026-11-10T00:00:00Z"))
			_, err := repository.ResolveUsageSessionMembership(db, sessionFilter(upper))
			if (err != nil) != (other != "root") {
				t.Fatalf("parent %s error=%v", other, err)
			}
		})
	}
}

func TestUsageSessionParentsWithinSameRoot(t *testing.T) {
	db := openTestDatabase(t)
	upper := insertSessionEvents(t, db,
		sessionEvent("a", "root", "", "2026-11-10T00:00:00Z"),
		sessionEvent("a", "sub-b", "root", "2026-11-10T01:00:00Z"),
		sessionEvent("a", "sub-c", "sub-b", "2026-11-10T02:00:00Z"),
		sessionEvent("a", "sub-c", "root", "2026-11-10T03:00:00Z"),
	)
	groups, err := repository.ResolveUsageSessionMembership(db, sessionFilter(upper))
	if err != nil {
		t.Fatal(err)
	}
	if len(groups) != 1 {
		t.Fatalf("groups=%v", groups)
	}
	sort.Strings(groups[0].SessionIDs)
	if want := []string{"root", "sub-b", "sub-c"}; groups[0].RootSessionID != "root" || !reflect.DeepEqual(groups[0].SessionIDs, want) {
		t.Fatalf("got %+v want root members %v", groups[0], want)
	}
}

func TestUsageSessionDeepChainHasNoDepthLimit(t *testing.T) {
	db := openTestDatabase(t)
	events := []entities.UsageEvent{sessionEvent("a", "s0", "", "2026-11-10T00:00:00Z")}
	for i := 1; i <= 150; i++ {
		events = append(events, sessionEvent("a", fmt.Sprint("s", i), fmt.Sprint("s", i-1), "2026-11-01T00:00:00Z"))
	}
	upper := insertSessionEvents(t, db, events...)
	groups, err := repository.ResolveUsageSessionMembership(db, sessionFilter(upper))
	if err != nil {
		t.Fatal(err)
	}
	if len(groups) != 1 || len(groups[0].SessionIDs) != 151 {
		t.Fatalf("members=%v", groups)
	}
}

func TestUsageSessionRootFractionalTimeBoundaries(t *testing.T) {
	db := openTestDatabase(t)
	upper := insertSessionEvents(t, db, sessionEvent("a", "whole", "", "2026-11-10T00:00:00Z"), sessionEvent("a", "fraction", "", "2026-11-10T00:00:00.5Z"))
	f := sessionFilter(upper)
	f.StartTime = sessionAt("2026-11-10T00:00:00.25Z")
	f.EndTime = sessionAt("2026-11-10T00:00:00.75Z")
	groups, err := repository.ResolveUsageSessionMembership(db, f)
	if err != nil {
		t.Fatal(err)
	}
	if len(groups) != 1 || groups[0].RootSessionID != "fraction" {
		t.Fatalf("groups=%v", groups)
	}
}
