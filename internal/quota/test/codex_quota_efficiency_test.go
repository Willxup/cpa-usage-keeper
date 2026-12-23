package test

import (
	"context"
	"errors"
	"math"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/repository"

	"gorm.io/gorm"
)

func TestQuotaHistoryStartsAtLocalMidnightNinetyDaysAgo(t *testing.T) {
	db := openQuotaTestDB(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "history", Type: "codex"})
	svc := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(nil))
	// 洛杉矶此区间跨越夏令时结束。调用方给出 UTC 瞬间，边界仍应取项目时区的零点。
	now := time.Date(2026, 12, 14, 23, 47, 0, 0, time.Local).UTC()
	cutoff := time.Date(2026, 9, 15, 0, 0, 0, 0, time.Local)
	req := quota.CodexQuotaHistoryRequest{AuthIndex: "history", Now: now}
	empty, err := svc.GetCodexQuotaHistory(context.Background(), req)
	if err != nil || !empty.RangeStart.Equal(cutoff) || len(empty.Cycles) != 0 {
		t.Fatalf("empty history starts at %v, want %v, err=%v", empty.RangeStart, cutoff, err)
	}
	seed := func(end time.Time) entities.QuotaCycle {
		return seedQuotaEfficiencyServiceCycle(t, db, "history", entities.CodexQuotaWindowRolePrimary, 5*time.Hour, end.Add(-5*time.Hour), end)
	}
	seed(cutoff.Add(-time.Second))
	edge := seed(cutoff)
	older := seed(now.AddDate(0, 0, -60))
	got, err := svc.GetCodexQuotaHistory(context.Background(), req)
	if err != nil || !got.RangeStart.Equal(cutoff) || len(got.Cycles) != 2 || got.Cycles[0].ID != older.ID || got.Cycles[1].ID != edge.ID ||
		!got.Cycles[1].EffectiveStartedAt.Equal(edge.WindowStartedAt) {
		t.Fatalf("unexpected history at cutoff %v: %+v, err=%v", cutoff, got, err)
	}
}

func TestGetCodexQuotaHistorySelectsCurrentRealWindow(t *testing.T) {
	now := time.Date(2026, 8, 21, 12, 0, 0, 0, time.UTC)
	db := openQuotaTestDB(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{
		AuthType: entities.UsageIdentityAuthTypeCredential,
		Identity: "codex-auth",
		Provider: "codex",
		Type:     "codex",
	})
	seedQuotaEfficiencyServiceCycle(t, db, "codex-auth", entities.CodexQuotaWindowRolePrimary, 7*24*time.Hour, now.Add(-4*24*time.Hour), now.Add(3*24*time.Hour))
	seedQuotaEfficiencyServiceCycle(t, db, "codex-auth", entities.CodexQuotaWindowRoleSecondary, 5*time.Hour, now.Add(-10*time.Hour), now.Add(-5*time.Hour))
	service := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(nil))

	response, err := service.GetCodexQuotaHistory(context.Background(), quota.CodexQuotaHistoryRequest{AuthIndex: "codex-auth", Now: now})
	if err != nil {
		t.Fatalf("GetCodexQuotaHistory returned error: %v", err)
	}
	if len(response.Windows) != 2 || response.SelectedWindow == nil {
		t.Fatalf("expected both current and historical roles to remain selectable, got %+v", response)
	}
	if response.SelectedWindow.WindowRole != "primary" || response.SelectedWindow.WindowSeconds != int64((7*24*time.Hour)/time.Second) {
		t.Fatalf("expected current Primary Weekly selection, got %+v", response.SelectedWindow)
	}
	if len(response.Cycles) != 1 || response.Cycles[0].Status != "current" || response.Cycles[0].LastRemainingPercent == nil || *response.Cycles[0].LastRemainingPercent != 77 || response.Cycles[0].ObservationCount != 1 {
		t.Fatalf("unexpected selected series cycles: %+v", response)
	}
	if response.Cycles[0].WindowSeconds != int64((7*24*time.Hour)/time.Second) || !response.Cycles[0].EffectiveStartedAt.Equal(response.Cycles[0].WindowStartedAt) || !response.Cycles[0].EffectiveEndedAt.Equal(response.Cycles[0].ResetAt) {
		t.Fatalf("unexpected current cycle effective boundaries: %+v", response.Cycles[0])
	}
}

func TestGetCodexQuotaHistoryRejectsUnsupportedIdentityAndInvalidRole(t *testing.T) {
	now := time.Date(2026, 8, 21, 12, 0, 0, 0, time.UTC)
	db := openQuotaTestDB(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{
		AuthType: entities.UsageIdentityAuthTypeCredential,
		Identity: "claude-auth",
		Provider: "claude",
		Type:     "claude",
	})
	service := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(nil))

	if response, err := service.GetCodexQuotaHistory(context.Background(), quota.CodexQuotaHistoryRequest{AuthIndex: "claude-auth", Now: now}); err != nil || len(response.Cycles) != 0 {
		t.Fatalf("expected Claude Credential to have accessible empty history, got response=%+v err=%v", response, err)
	}
	invalidRole := "additional"
	if _, err := service.GetCodexQuotaHistory(context.Background(), quota.CodexQuotaHistoryRequest{AuthIndex: "claude-auth", WindowRole: &invalidRole, Now: now}); !errors.Is(err, quota.ErrValidation) {
		t.Fatalf("expected role validation error before identity lookup, got %v", err)
	}
	if _, err := service.GetCodexQuotaHistory(context.Background(), quota.CodexQuotaHistoryRequest{AuthIndex: "missing-auth", Now: now}); !errors.Is(err, quota.ErrNotFound) {
		t.Fatalf("expected missing identity error, got %v", err)
	}
}

func TestGetCodexQuotaHistoryReturnsStoredCycleAndTransitionCost(t *testing.T) {
	now := time.Date(2026, 8, 21, 12, 0, 0, 0, time.UTC)
	db := openQuotaTestDB(t)
	seedUsageIdentity(t, db, entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "codex-auth", Provider: "codex", Type: "codex"})
	cycle := seedQuotaEfficiencyServiceCycle(t, db, "codex-auth", entities.CodexQuotaWindowRolePrimary, 6*time.Hour, now.Add(-5*time.Hour), now.Add(time.Hour))
	if err := db.Create(&entities.QuotaPercentSegment{CycleID: cycle.ID, RemainingPercent: 76, FirstObservedAt: now.Add(-30 * time.Minute), LastObservedAt: now.Add(-30 * time.Minute), ObservationCount: 1, CreatedAt: now.Add(-30 * time.Minute), UpdatedAt: now.Add(-30 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}
	cost, available := 7.25, true
	if err := db.Create(&entities.UsageEvent{EventKey: "stored-codex", Provider: "codex", Model: "unpriced-model", AuthType: "oauth", AuthIndex: "codex-auth", Timestamp: now.Add(-time.Hour), InputTokens: 1_000_000, TotalTokens: 1_000_000, CostUSD: &cost, CostAvailable: &available, CreatedAt: now.Add(-time.Hour)}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := repository.RecomputeAndPersistQuotaCycles(context.Background(), db, []entities.QuotaCycle{cycle}, now, 0, false); err != nil {
		t.Fatalf("recompute persisted quota cycle: %v", err)
	}
	service := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(nil))
	response, err := service.GetCodexQuotaHistory(context.Background(), quota.CodexQuotaHistoryRequest{AuthIndex: "codex-auth", Now: now})
	if err != nil {
		t.Fatal(err)
	}
	if len(response.Cycles) != 1 || len(response.Cycles[0].Transitions) != 1 {
		t.Fatalf("unexpected Codex history: %+v", response.Cycles)
	}
	for _, usage := range []quota.CodexQuotaHistoryUsage{response.Cycles[0].Usage, response.Cycles[0].Transitions[0].Usage} {
		if usage.TotalTokens != 1_000_000 || !usage.CostAvailable || math.IsNaN(usage.TotalCostUSD) || math.Abs(usage.TotalCostUSD-cost) > 1e-9 {
			t.Fatalf("stored cost was not returned: %+v", usage)
		}
	}
}

func seedQuotaEfficiencyServiceCycle(t *testing.T, db *gorm.DB, authIndex string, role entities.CodexQuotaWindowRole, duration time.Duration, start, reset time.Time) entities.QuotaCycle {
	t.Helper()
	quotaKey := "rate_limit.primary_window"
	if role == entities.CodexQuotaWindowRoleSecondary {
		quotaKey = "rate_limit.secondary_window"
	}
	cycle := entities.QuotaCycle{
		Provider:        "codex",
		AuthIndex:       authIndex,
		QuotaKey:        quotaKey,
		WindowSeconds:   int64(duration / time.Second),
		ResetAtSource:   entities.QuotaResetAtSourceAbsolute,
		WindowStartedAt: start,
		ResetAt:         reset,
		FirstObservedAt: start.Add(time.Minute),
		LastObservedAt:  reset.Add(-time.Minute),
		CreatedAt:       start.Add(time.Minute),
		UpdatedAt:       reset.Add(-time.Minute),
	}
	if err := db.Create(&cycle).Error; err != nil {
		t.Fatalf("seed quota efficiency service cycle: %v", err)
	}
	segment := entities.QuotaPercentSegment{
		CycleID:          cycle.ID,
		RemainingPercent: 77,
		FirstObservedAt:  cycle.FirstObservedAt,
		LastObservedAt:   cycle.LastObservedAt,
		ObservationCount: 1,
		CreatedAt:        cycle.CreatedAt,
		UpdatedAt:        cycle.UpdatedAt,
	}
	if err := db.Create(&segment).Error; err != nil {
		t.Fatalf("seed quota efficiency service segment: %v", err)
	}
	return cycle
}
