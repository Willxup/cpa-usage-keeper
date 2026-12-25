package test

import (
	"context"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	repositorydto "cpa-usage-keeper/internal/repository/dto"
)

func TestQuotaHistoryProviderKeyIsolationAcrossWriteReadAndDelete(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 9, 23, 10, 0, 0, 0, time.UTC)
	reset := now.Add(5 * time.Hour)
	codex := codexQuotaHistoryObservation("shared-auth", "primary", 18_000, reset, 91, now)
	claude := codexQuotaHistoryObservation("shared-auth", "primary", 18_000, reset, 75, now)
	claude.Provider, claude.QuotaKey = "claude", "five_hour"
	if err := repository.WriteCodexMainQuotaObservations(context.Background(), db, []repositorydto.CodexMainQuotaObservation{codex, claude}); err != nil {
		t.Fatal(err)
	}
	var cycles []entities.QuotaCycle
	if err := db.Order("provider ASC").Find(&cycles).Error; err != nil {
		t.Fatal(err)
	}
	if len(cycles) != 2 || cycles[0].Provider != "claude" || cycles[0].QuotaKey != "five_hour" || cycles[1].Provider != "codex" || cycles[1].QuotaKey != "rate_limit.primary_window" {
		t.Fatalf("provider/key were not isolated: %+v", cycles)
	}
	state, err := repository.LoadLatestQuotaHistoryState(context.Background(), db, "claude", "shared-auth", "primary")
	if err != nil || !state.Found || state.TailRemainingPercent != 75 {
		t.Fatalf("Claude recovery: %+v err=%v", state, err)
	}
	read, err := repository.BuildCodexQuotaEfficiencyHistory(context.Background(), db, repositorydto.CodexQuotaEfficiencyQuery{
		Provider: "claude", AuthIndex: "shared-auth", Now: now.Add(time.Minute), RangeStart: now.Add(-30 * 24 * time.Hour),
	})
	if err != nil || len(read.Cycles) != 1 || read.Cycles[0].LastRemainingPercent == nil || *read.Cycles[0].LastRemainingPercent != 75 {
		t.Fatalf("Claude history query crossed provider boundary: %+v err=%v", read, err)
	}
	if _, err := repository.DeleteQuotaCycle(context.Background(), db, "codex", "shared-auth", cycles[0].ID); err == nil {
		t.Fatal("Codex deletion accepted Claude cycle")
	}
	if _, err := repository.DeleteQuotaCycle(context.Background(), db, "claude", "shared-auth", cycles[0].ID); err != nil {
		t.Fatal(err)
	}
	if err := db.Find(&cycles).Error; err != nil {
		t.Fatal(err)
	}
	if len(cycles) != 1 || cycles[0].Provider != "codex" {
		t.Fatalf("Claude deletion touched Codex cycle: %+v", cycles)
	}
}

func TestQuotaHistoryUsageIsolatedByProvider(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Date(2026, 9, 23, 10, 0, 0, 0, time.UTC)
	for _, provider := range []string{"codex", "claude"} {
		observation := codexQuotaHistoryObservation("shared-auth", "primary", 18000, now.Add(time.Hour), 75, now.Add(-time.Hour))
		observation.Provider = provider
		observation.QuotaKey, _ = repositorydto.QuotaWindowKey(provider, "primary")
		if err := repository.WriteCodexMainQuotaObservations(context.Background(), db, []repositorydto.CodexMainQuotaObservation{observation}); err != nil {
			t.Fatal(err)
		}
	}
	for i, provider := range []string{"codex", "claude"} {
		event := usageEventForQuotaEfficiency(provider, "oauth", "shared-auth", now.Add(-30*time.Minute), int64(i+1)*1000000)
		event.Provider = provider
		seedCodexQuotaEfficiencyUsage(t, db, event)
	}
	syncAllQuotaCyclesForTest(t, db, now)
	for i, provider := range []string{"codex", "claude"} {
		result, err := repository.BuildCodexQuotaEfficiencyHistory(context.Background(), db, repositorydto.CodexQuotaEfficiencyQuery{Provider: provider, AuthIndex: "shared-auth", Now: now, RangeStart: now.Add(-24 * time.Hour)})
		if err != nil || len(result.Cycles) != 1 {
			t.Fatalf("%s: %+v %v", provider, result, err)
		}
		assertCodexQuotaEfficiencyUsage(t, result.Cycles[0].Usage, int64(i+1)*1000000, float64(i+1), true)
	}
}

func TestWeeklyRefillKeepsExhaustedHistoryAndScheduledReset(t *testing.T) {
	ctx := context.Background()
	db := openTestDatabase(t)
	refill := time.Date(2026, 12, 25, 7, 30, 0, 0, time.UTC)
	reset := refill.Add(5 * 24 * time.Hour)
	reading := func(percent int, offset time.Duration) repositorydto.CodexMainQuotaObservation {
		o := codexQuotaHistoryObservation("weekly", "secondary", 604800, reset, percent, refill.Add(offset))
		o.Provider, o.QuotaKey = "claude", "seven_day"
		return o
	}
	full := reading(100, 0)
	full.Authoritative, full.ZeroUsage, full.NonHeaderZeroUsage = true, true, true
	// A later calibration must not move the new period back across the refill.
	calibration := reading(75, time.Hour)
	calibration.Authoritative = true
	calibration.ResetAt = reset.Add(-time.Second)
	if err := repository.WriteCodexMainQuotaObservations(ctx, db, []repositorydto.CodexMainQuotaObservation{
		reading(100, -3*time.Hour), reading(75, -2*time.Hour), reading(0, -time.Hour), full, calibration,
	}); err != nil {
		t.Fatal(err)
	}

	for _, offset := range []time.Duration{-time.Second, 0} {
		event := usageEventForQuotaEfficiency(offset.String(), "oauth", "weekly", refill.Add(offset), 100)
		event.Provider = "claude"
		seedCodexQuotaEfficiencyUsage(t, db, event)
	}
	now := refill.Add(2 * time.Hour)
	syncAllQuotaCyclesForTest(t, db, now)
	history, err := repository.BuildCodexQuotaEfficiencyHistory(ctx, db, repositorydto.CodexQuotaEfficiencyQuery{
		Provider: "claude", AuthIndex: "weekly", Now: now, RangeStart: now.Add(-7 * 24 * time.Hour),
	})
	if err != nil || len(history.Cycles) != 2 {
		t.Fatalf("expected both sides of the refill, got %d periods, err=%v", len(history.Cycles), err)
	}
	current, previous := history.Cycles[0], history.Cycles[1]
	if !previous.EffectiveEndedAt.Equal(refill) || len(previous.Transitions) != 2 ||
		previous.Transitions[1].ToRemainingPercent != 0 || previous.Usage.Requests != 1 {
		t.Fatalf("lost pre-refill history: %+v", previous)
	}
	if !current.EffectiveStartedAt.Equal(refill) || !current.ResetAt.Equal(calibration.ResetAt) ||
		len(current.Transitions) != 1 || current.Transitions[0].FromRemainingPercent != 100 ||
		current.Transitions[0].ToRemainingPercent != 75 || current.Usage.Requests != 1 {
		t.Fatalf("unexpected post-refill history: %+v", current)
	}
}
