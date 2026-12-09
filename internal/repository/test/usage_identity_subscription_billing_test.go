package test

import (
	"context"
	"errors"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"gorm.io/gorm"
)

func seedSubscriptionBillingIdentities(t *testing.T, db *gorm.DB, now time.Time) {
	t.Helper()
	ctx := context.Background()
	if err := repository.ReplaceUsageIdentitiesForAuthType(ctx, db, []entities.UsageIdentity{
		{Name: "Auth One", Identity: "auth-1", Type: "codex", Provider: "Codex"},
		{Name: "Auth Two", Identity: "auth-2", Type: "claude", Provider: "Claude"},
	}, entities.UsageIdentityAuthTypeCredential, now); err != nil {
		t.Fatalf("seed credentials: %v", err)
	}
	if err := repository.ReplaceUsageIdentitiesForAuthType(ctx, db, []entities.UsageIdentity{
		{Name: "Provider", Identity: "provider-1", Type: "openai", Provider: "OpenAI"},
	}, entities.UsageIdentityAuthTypeAIProvider, now); err != nil {
		t.Fatalf("seed provider: %v", err)
	}
}

func billingColumns(autoRenew bool, periodEnd time.Time) *repository.UsageIdentitySubscriptionBillingColumns {
	renewedAt := periodEnd.AddDate(0, -1, 0)
	renewedBy := "manual"
	return &repository.UsageIdentitySubscriptionBillingColumns{
		AutoRenew:     autoRenew,
		Interval:      "month",
		IntervalCount: 1,
		AnchorDay:     periodEnd.Day(),
		PeriodEnd:     periodEnd,
		LastRenewedAt: &renewedAt,
		LastRenewedBy: &renewedBy,
	}
}

func findIdentityByIdentity(t *testing.T, db *gorm.DB, authType entities.UsageIdentityAuthType, identity string) entities.UsageIdentity {
	t.Helper()
	var row entities.UsageIdentity
	if err := db.Where("auth_type = ? AND identity = ?", authType, identity).First(&row).Error; err != nil {
		t.Fatalf("find %s: %v", identity, err)
	}
	found, err := repository.FindUsageIdentityByID(context.Background(), db, row.ID)
	if err != nil {
		t.Fatalf("read %s: %v", identity, err)
	}
	return found
}

func TestUsageIdentitySubscriptionBillingIsLocalAndSurvivesSync(t *testing.T) {
	db := openTestDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	seedSubscriptionBillingIdentities(t, db, now)
	credential := findIdentityByIdentity(t, db, entities.UsageIdentityAuthTypeCredential, "auth-1")
	periodEnd := time.Date(2026, 12, 23, 18, 20, 0, 0, time.Local)

	if err := repository.SetUsageIdentitySubscriptionBilling(ctx, db, credential.ID, billingColumns(false, periodEnd), nil); err != nil {
		t.Fatalf("set billing: %v", err)
	}
	// CPA 重新同步元数据时只写自己负责的列，本地订阅信息必须原样保留。
	if err := repository.ReplaceUsageIdentitiesForAuthType(ctx, db, []entities.UsageIdentity{
		{Name: "Renamed", Identity: "auth-1", Type: "codex", Provider: "Codex"},
		{Name: "Auth Two", Identity: "auth-2", Type: "claude", Provider: "Claude"},
	}, entities.UsageIdentityAuthTypeCredential, now.Add(time.Hour)); err != nil {
		t.Fatalf("resync: %v", err)
	}
	row := findIdentityByIdentity(t, db, entities.UsageIdentityAuthTypeCredential, "auth-1")
	if row.Name != "Renamed" {
		t.Fatalf("upstream metadata did not refresh: %q", row.Name)
	}
	if row.SubscriptionBillingPeriodEnd == nil || !row.SubscriptionBillingPeriodEnd.Equal(periodEnd) ||
		row.SubscriptionBillingInterval == nil || *row.SubscriptionBillingInterval != "month" ||
		row.SubscriptionBillingAnchorDay == nil || *row.SubscriptionBillingAnchorDay != 23 ||
		row.SubscriptionBillingAutoRenew == nil || *row.SubscriptionBillingAutoRenew ||
		row.SubscriptionBillingLastRenewedBy == nil || *row.SubscriptionBillingLastRenewedBy != "manual" {
		t.Fatalf("subscription billing changed across sync: %+v", row)
	}

	if err := repository.SetUsageIdentitySubscriptionBilling(ctx, db, credential.ID, nil, nil); err != nil {
		t.Fatalf("clear billing: %v", err)
	}
	cleared := findIdentityByIdentity(t, db, entities.UsageIdentityAuthTypeCredential, "auth-1")
	if cleared.SubscriptionBillingPeriodEnd != nil || cleared.SubscriptionBillingAutoRenew != nil || cleared.SubscriptionBillingLastRenewedAt != nil {
		t.Fatalf("clear left values behind: %+v", cleared)
	}
}

func TestUsageIdentitySubscriptionBillingRejectsProvidersAndStaleWrites(t *testing.T) {
	db := openTestDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	seedSubscriptionBillingIdentities(t, db, now)
	provider := findIdentityByIdentity(t, db, entities.UsageIdentityAuthTypeAIProvider, "provider-1")
	credential := findIdentityByIdentity(t, db, entities.UsageIdentityAuthTypeCredential, "auth-1")
	periodEnd := time.Date(2026, 12, 23, 18, 20, 0, 0, time.Local)

	if err := repository.SetUsageIdentitySubscriptionBilling(ctx, db, provider.ID, billingColumns(false, periodEnd), nil); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("AI provider write error = %v, want not found", err)
	}

	if err := repository.SetUsageIdentitySubscriptionBilling(ctx, db, credential.ID, billingColumns(false, periodEnd), nil); err != nil {
		t.Fatalf("set billing: %v", err)
	}
	renewed := periodEnd.AddDate(0, 1, 0)
	stale := periodEnd.Add(time.Minute)
	if err := repository.SetUsageIdentitySubscriptionBilling(ctx, db, credential.ID, billingColumns(false, renewed), &stale); !errors.Is(err, repository.ErrUsageIdentitySubscriptionBillingConflict) {
		t.Fatalf("stale write error = %v, want conflict", err)
	}
	// 期望值按 instant 比较：同一时刻换成 UTC 表达仍然命中。
	expected := periodEnd.UTC()
	if err := repository.SetUsageIdentitySubscriptionBilling(ctx, db, credential.ID, billingColumns(false, renewed), &expected); err != nil {
		t.Fatalf("conditional write: %v", err)
	}
	row := findIdentityByIdentity(t, db, entities.UsageIdentityAuthTypeCredential, "auth-1")
	if row.SubscriptionBillingPeriodEnd == nil || !row.SubscriptionBillingPeriodEnd.Equal(renewed) {
		t.Fatalf("period end = %v, want %s", row.SubscriptionBillingPeriodEnd, renewed)
	}
}

func TestListDueAutoRenewSubscriptionBillingsOnlyReturnsDueAutoCredentials(t *testing.T) {
	db := openTestDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	seedSubscriptionBillingIdentities(t, db, now)
	autoDue := findIdentityByIdentity(t, db, entities.UsageIdentityAuthTypeCredential, "auth-1")
	manualDue := findIdentityByIdentity(t, db, entities.UsageIdentityAuthTypeCredential, "auth-2")

	if err := repository.SetUsageIdentitySubscriptionBilling(ctx, db, autoDue.ID, billingColumns(true, now.Add(-time.Hour)), nil); err != nil {
		t.Fatal(err)
	}
	if err := repository.SetUsageIdentitySubscriptionBilling(ctx, db, manualDue.ID, billingColumns(false, now.Add(-time.Hour)), nil); err != nil {
		t.Fatal(err)
	}
	due, err := repository.ListDueAutoRenewSubscriptionBillings(ctx, db, now)
	if err != nil {
		t.Fatalf("list due: %v", err)
	}
	if len(due) != 1 || due[0].ID != autoDue.ID {
		t.Fatalf("due = %+v, want only auto-renew credential %d", due, autoDue.ID)
	}
	if due, err := repository.ListDueAutoRenewSubscriptionBillings(ctx, db, now.Add(-2*time.Hour)); err != nil || len(due) != 0 {
		t.Fatalf("future auto renewals must not be due: %+v, %v", due, err)
	}
}
