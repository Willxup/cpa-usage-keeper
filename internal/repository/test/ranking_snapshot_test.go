package test

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
)

func TestRankingSnapshotUTCBoundariesAndModelMetrics(t *testing.T) {
	db := openTestDatabase(t)
	day := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	end := day.Add(24 * time.Hour)
	yes, no := true, false
	ms, zero := int64(20), int64(0)
	alias := "private-alias"
	i := 0
	add := func(stamp time.Time, name, response string, failed bool, generate *bool, ttft *int64, tokens int64) {
		t.Helper()
		i++
		e := entities.UsageEvent{EventKey: fmt.Sprint(i), Timestamp: stamp, Model: name, ResponseModel: response, ModelAlias: &alias, Failed: failed, Generate: generate, TTFTMS: ttft, LatencyMS: 80, InputTokens: tokens, TotalTokens: -3, CacheReadTokens: 6, CacheCreationTokens: 4, ReasoningTokens: 2}
		if err := db.Create(&e).Error; err != nil {
			t.Fatal(err)
		}
	}
	add(day.Add(-1), "outside", "", false, &yes, &ms, 1)
	add(end, "outside", "", false, &yes, &ms, 1)
	add(day, " x/ A ", "other", false, &yes, &ms, math.MaxInt64)
	add(end.Add(-1), "unknown", "group/A", true, &yes, &ms, 12)
	add(day, "", "A", false, &no, &ms, -1)
	add(day.Add(1), "B", "", false, &no, &zero, 1)
	for _, name := range []string{"", "bad/ ", "bad\x01name", strings.Repeat("x", 129), "bad\xff"} {
		add(day, name, "", false, &yes, &ms, 2)
	}
	ctx := t.Context()
	snap, err := repository.LoadRankingSnapshot(ctx, db, day)
	if err != nil || len(snap.Items) != 2 {
		t.Fatalf("snapshot=%v error=%v", snap, err)
	}
	a, b := snap.Items[0], snap.Items[1]
	if a.Model != "A" || a.RequestCount != 3 || a.SuccessCount != 2 || a.InputTokens != math.MaxInt64 || a.TotalTokens != 0 || a.CacheReadTokens != 18 || a.CacheWriteTokens != 12 || a.ReasoningTokens != 6 || a.TTFTSamples != 1 || a.LatencySamples != 1 || a.TTFTAvgMS == nil || *a.TTFTAvgMS != 20 || a.LatencyAvgMS == nil || *a.LatencyAvgMS != 80 {
		t.Fatalf("wrong metrics: %+v", a)
	}
	if b.Model != "B" || b.TTFTSamples != 0 || b.TTFTAvgMS != nil || b.LatencyAvgMS != nil {
		t.Fatalf("wrong no-sample: %+v", b)
	}
	again, err := repository.LoadRankingSnapshot(ctx, db, day)
	if err != nil || again.Digest != snap.Digest {
		t.Fatal("unstable digest", err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := repository.LoadRankingSnapshot(cancelled, db, day); err == nil {
		t.Fatal("cancelled query succeeded")
	}
}
