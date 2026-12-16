package test

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"

	"gorm.io/gorm"
)

func TestSubscriptionQuotaActiveSourcesPersistOnlyChangedPlans(t *testing.T) {
	ctx := context.Background()
	db := openQuotaTestDB(t)
	const authIndex = "ag-auth"
	seedUsageIdentity(t, db, entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: authIndex, Type: "antigravity"})
	var writes atomic.Int32
	if err := db.Callback().Update().After("gorm:update").Register("test:subscription_identity_updates", func(tx *gorm.DB) {
		if tx.Statement.Table == "usage_identities" {
			writes.Add(1)
		}
	}); err != nil {
		t.Fatal(err)
	}

	tier := &quota.GeminiCliUserTier{ID: "g1-ultra-tier", Name: "Ultra"}
	handler := &recordingProviderHandler{output: quota.ProviderOutput{Provider: "antigravity", Result: quota.AntigravityResult{
		Subscription: &quota.AntigravitySubscriptionPayload{PaidTier: tier},
	}}}
	service := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(map[string]quota.ProviderHandler{"antigravity": handler}))

	for _, tc := range []struct {
		source quota.RefreshSource
		tier   string
		writes int32
	}{
		{quota.RefreshSourceUsageHeader, "Ultra", 0},
		{quota.RefreshSourceCacheBackfill, "Ultra", 0},
		{quota.RefreshSourceManual, "Ultra", 1},
		{quota.RefreshSourceManual, "Ultra", 1},
		{quota.RefreshSourceScheduled, "Ultra Scheduled", 2},
		{quota.RefreshSourceInspection, "Ultra Inspection", 3},
	} {
		tier.Name = tc.tier
		response, err := service.Check(ctx, quota.CheckRequest{AuthIndex: authIndex, Source: tc.source})
		if err != nil || response.Subscription == nil || response.Subscription.Plan != "ultra" {
			t.Fatalf("%s quota result = %+v, err = %v", tc.source, response, err)
		}
		if got := writes.Load(); got != tc.writes {
			t.Fatalf("%s / %s identity write count = %d, want %d", tc.source, tc.tier, got, tc.writes)
		}
		identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, db, authIndex)
		if err != nil {
			t.Fatal(err)
		}
		persisted := quota.ResolveIdentitySubscription(identity)
		if tc.writes == 0 {
			if persisted != nil {
				t.Fatalf("%s persisted %+v", tc.source, persisted)
			}
		} else if persisted == nil || *persisted != *response.Subscription {
			t.Fatalf("%s stored subscription = %+v, want %+v", tc.source, persisted, response.Subscription)
		}
	}
}

func TestSubscriptionQuotaCycleKeepsPlanAtCreationAndFreeAccountDisappears(t *testing.T) {
	ctx := context.Background()
	db := openQuotaTestDB(t)
	const authIndex = "codex-auth"
	seedUsageIdentity(t, db, entities.UsageIdentity{
		AuthType: entities.UsageIdentityAuthTypeCredential, Identity: authIndex, Type: "codex",
		AccountID: new("codex-account"), PlanType: new("plus"),
	})
	now := time.Now().Truncate(time.Second)
	reset := now.Add(5 * 24 * time.Hour)
	usage := &quota.CodexUsagePayload{PlanType: "pro", RateLimit: &quota.CodexRateLimitInfo{
		SecondaryWindow: codexHistoryUsageWindow(10, 604800, reset),
	}}
	handler := &recordingProviderHandler{output: quota.ProviderOutput{Provider: "codex", Result: quota.CodexResult{Usage: usage}, ObservedAt: now.Add(-time.Minute)}}
	service := newCodexHistoryService(db, handler)
	t.Cleanup(service.StopRefreshTasks)
	persisted := make(chan error, 2)
	setCodexQuotaHistoryWriter(service, func(ctx context.Context, db *gorm.DB, observations []dto.CodexMainQuotaObservation) error {
		err := repository.WriteCodexMainQuotaObservations(ctx, db, observations)
		persisted <- err
		return err
	})
	check := func(plan string) {
		t.Helper()
		response, err := service.Check(ctx, quota.CheckRequest{AuthIndex: authIndex, Source: quota.RefreshSourceManual})
		if err != nil || response.Subscription == nil || response.Subscription.Plan != plan {
			t.Fatalf("quota response = %+v, err = %v, want %s", response, err, plan)
		}
		select {
		case err := <-persisted:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for quota observation")
		}
	}
	check("pro-20x")
	cycles := loadCodexQuotaCycles(t, db, authIndex)
	if len(cycles) != 1 || cycles[0].SubscriptionPlan == nil || *cycles[0].SubscriptionPlan != "pro-20x" {
		t.Fatalf("new cycle did not use the refreshed plan: %+v", cycles)
	}
	result, err := service.GetSubscriptionQuotaAnalysis(ctx)
	if err != nil || len(result.Items) != 1 || result.Items[0].Subscription.Plan != "pro-20x" {
		t.Fatalf("paid subscription analysis = %+v, err = %v", result, err)
	}

	// 套餐变化后继续观察同一个限额周期。
	usage.PlanType = "free"
	usage.RateLimit.SecondaryWindow.UsedPercent = 20
	handler.output.ObservedAt = now
	check("free")
	cycles = loadCodexQuotaCycles(t, db, authIndex)
	if len(cycles) != 1 || cycles[0].SubscriptionPlan == nil || *cycles[0].SubscriptionPlan != "pro-20x" {
		t.Fatalf("new plan rewrote an existing cycle: %+v", cycles)
	}
	result, err = service.GetSubscriptionQuotaAnalysis(ctx)
	if err != nil || len(result.Items) != 0 {
		t.Fatalf("free subscription should disappear: %+v, err = %v", result, err)
	}
}

func TestSubscriptionQuotaAnalysisUsesCompletedCacheOnlyForMissingPlan(t *testing.T) {
	ctx := context.Background()
	db := openQuotaTestDB(t)
	const authIndex = "cached-claude"
	seedUsageIdentity(t, db, entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: authIndex, Type: "claude"})
	now := time.Now().Truncate(time.Second)
	if err := repository.WriteCodexMainQuotaObservations(ctx, db, []dto.CodexMainQuotaObservation{{
		Provider: "claude", AuthIndex: authIndex, WindowRole: "secondary", WindowSeconds: 604800,
		ResetAtSource: "absolute", ResetAt: now.Add(24 * time.Hour), RemainingPercent: 80,
		FirstObservedAt: now.Add(-time.Minute), LastObservedAt: now.Add(-time.Minute), ObservationCount: 1,
	}}); err != nil {
		t.Fatal(err)
	}
	service := newQuotaServiceWithRegistry(t, db, quota.NewProviderRegistry(nil))
	task := &quota.RefreshTaskRecord{AuthIndex: authIndex, Status: quota.RefreshTaskStatusRunning, Quota: &quota.CheckResponse{
		Subscription: &quota.SubscriptionInfo{Provider: "claude", Plan: "pro"},
	}}
	setRefreshTask(service, authIndex, task)
	result, err := service.GetSubscriptionQuotaAnalysis(ctx)
	if err != nil || len(result.Items) != 0 {
		t.Fatalf("running task entered analysis: %+v, err = %v", result, err)
	}
	task.Status = quota.RefreshTaskStatusCompleted
	result, err = service.GetSubscriptionQuotaAnalysis(ctx)
	if err != nil || len(result.Items) != 1 || result.Items[0].Subscription.Plan != "pro" {
		t.Fatalf("completed task did not supply the missing plan: %+v, err = %v", result, err)
	}
	identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, db, authIndex)
	if err != nil || identity.SubscriptionPlan != nil {
		t.Fatalf("read-only fallback wrote the plan: %+v, err = %v", identity, err)
	}
}
