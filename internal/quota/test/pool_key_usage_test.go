package test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"
	"gorm.io/gorm"
)

func seedPoolKeyUsage(t *testing.T, db *gorm.DB, now time.Time) {
	t.Helper()
	deleted := true
	identities := []entities.UsageIdentity{
		{Name: "claude-a@example.test", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "Credential", Identity: "claude-a", Type: "claude", Provider: "claude"},
		{Name: "gone@example.test", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "Credential", Identity: "gone", Type: "claude", Provider: "claude", IsDeleted: true},
		{Name: "provider", AuthType: entities.UsageIdentityAuthTypeAIProvider, AuthTypeName: "AI provider", Identity: "provider-x", Type: "claude", Provider: "claude"},
	}
	for index := range identities {
		if err := db.Create(&identities[index]).Error; err != nil {
			t.Fatalf("create identity: %v", err)
		}
	}
	keys := []entities.CPAAPIKey{
		{ID: 7, APIKey: "sk-alice-secret-0001", KeyAlias: "Alice"},
		{ID: 8, APIKey: "sk-bob-secret-0002", IsDeleted: deleted},
	}
	for index := range keys {
		if err := db.Create(&keys[index]).Error; err != nil {
			t.Fatalf("create key: %v", err)
		}
	}
	cost := func(value float64) *float64 { return &value }
	count := func(value int64) *int64 { return &value }
	ten := now.Truncate(time.Hour).Add(-2 * time.Hour)
	eleven := ten.Add(time.Hour)
	stats := []entities.UsageOverviewHourlyStat{
		{BucketStart: ten, APIGroupKey: "sk-alice-secret-0001", Model: "m1", AuthIndex: "claude-a", RequestCount: 3, TotalTokens: 300, CostUSD: cost(0.5), UnavailableCostCount: count(0)},
		{BucketStart: ten, APIGroupKey: "sk-alice-secret-0001", Model: "m2", AuthIndex: "claude-a", RequestCount: 1, TotalTokens: 100, CostUSD: cost(0.25), UnavailableCostCount: count(0)},
		{BucketStart: eleven, APIGroupKey: "sk-bob-secret-0002", Model: "m1", AuthIndex: "claude-a", RequestCount: 2, TotalTokens: 50, CostUSD: cost(1), UnavailableCostCount: count(1)},
		{BucketStart: eleven, APIGroupKey: "sk-raw-unregistered-9999", Model: "m1", AuthIndex: "claude-a", RequestCount: 1, TotalTokens: 10, CostUSD: cost(0.1), UnavailableCostCount: count(0)},
		{BucketStart: eleven, APIGroupKey: "sk-alice-secret-0001", Model: "m1", AuthIndex: "gone", RequestCount: 9, TotalTokens: 900, CostUSD: cost(9), UnavailableCostCount: count(0)},
		{BucketStart: eleven, APIGroupKey: "sk-alice-secret-0001", Model: "m1", AuthIndex: "provider-x", RequestCount: 9, TotalTokens: 900, CostUSD: cost(9), UnavailableCostCount: count(0)},
		{BucketStart: now.Add(-40 * 24 * time.Hour).Truncate(time.Hour), APIGroupKey: "sk-alice-secret-0001", Model: "m1", AuthIndex: "claude-a", RequestCount: 9, TotalTokens: 900, CostUSD: cost(9), UnavailableCostCount: count(0)},
	}
	for index := range stats {
		if err := db.Create(&stats[index]).Error; err != nil {
			t.Fatalf("create hourly stat: %v", err)
		}
	}
	if err := db.Create(&entities.UsageEvent{ID: 1, EventKey: "watermark", Timestamp: eleven.Add(45 * time.Minute), AuthIndex: "claude-a"}).Error; err != nil {
		t.Fatalf("create event: %v", err)
	}
	if err := db.Save(&entities.UsageAggregationCheckpoint{Name: entities.UsageAggregationCheckpointOverview, LastAggregatedUsageEventID: 1, CreatedAt: now, UpdatedAt: now}).Error; err != nil {
		t.Fatalf("save checkpoint: %v", err)
	}
}

func TestPoolKeyUsageGroupsActiveCredentialHoursWithoutRawKeys(t *testing.T) {
	db := openQuotaTestDB(t)
	now := time.Date(2026, 10, 14, 12, 30, 0, 0, time.UTC)
	seedPoolKeyUsage(t, db, now)
	service := quota.NewService(db, nil)
	before := countPoolTables(t, db)

	response, err := service.PoolKeyUsage(context.Background(), quota.PoolKeyUsageRequest{AuthIndexes: []string{"claude-a", "gone", "provider-x", "claude-a", " "}, Now: now})
	if err != nil {
		t.Fatalf("PoolKeyUsage: %v", err)
	}
	if after := countPoolTables(t, db); after != before {
		t.Fatalf("read mutated tables: before=%v after=%v", before, after)
	}
	if len(response.Hours) != 3 {
		t.Fatalf("hours = %+v", response.Hours)
	}
	byKey := map[string]quota.PoolKeyUsageHour{}
	for _, hour := range response.Hours {
		if hour.AuthIndex != "claude-a" {
			t.Fatalf("deleted or non-credential usage leaked: %+v", hour)
		}
		byKey[hour.KeyID] = hour
	}
	alice := byKey["key-7"]
	if alice.Requests != 4 || alice.Tokens != 400 || alice.CostUSD == nil || *alice.CostUSD != 0.75 {
		t.Fatalf("alice hour = %+v", alice)
	}
	if bob := byKey["key-8"]; bob.CostUSD != nil || bob.Tokens != 50 {
		t.Fatalf("unavailable cost must be omitted, got %+v", bob)
	}
	if _, ok := byKey["unregistered-1"]; !ok {
		t.Fatalf("unregistered key missing: %+v", response.Hours)
	}
	labels := map[string]quota.PoolKeyUsageKey{}
	for _, key := range response.Keys {
		labels[key.ID] = key
	}
	if labels["key-7"].Label != "Alice" || !labels["key-8"].Deleted || labels["key-8"].Label == "" {
		t.Fatalf("keys = %+v", response.Keys)
	}
	if response.UsageThrough == nil || !response.UsageThrough.Equal(now.Truncate(time.Hour).Add(-15*time.Minute)) {
		t.Fatalf("usage through = %v", response.UsageThrough)
	}
	encoded, err := json.Marshal(response)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"sk-alice-secret-0001", "sk-bob-secret-0002", "sk-raw-unregistered-9999", "example.test"} {
		if strings.Contains(string(encoded), secret) {
			t.Fatalf("response exposes %q: %s", secret, encoded)
		}
	}
}

func TestPoolKeyUsageValidatesCredentials(t *testing.T) {
	service := quota.NewService(openQuotaTestDB(t), nil)
	if _, err := service.PoolKeyUsage(context.Background(), quota.PoolKeyUsageRequest{AuthIndexes: []string{" "}}); !errors.Is(err, quota.ErrValidation) {
		t.Fatalf("empty request error = %v", err)
	}
	many := make([]string, 101)
	for index := range many {
		many[index] = strings.Repeat("a", index+1)
	}
	if _, err := service.PoolKeyUsage(context.Background(), quota.PoolKeyUsageRequest{AuthIndexes: many}); !errors.Is(err, quota.ErrValidation) {
		t.Fatalf("oversized request error = %v", err)
	}
	response, err := service.PoolKeyUsage(context.Background(), quota.PoolKeyUsageRequest{AuthIndexes: []string{"unknown"}})
	if err != nil || len(response.Hours) != 0 || response.Keys == nil {
		t.Fatalf("unknown credential response = %+v, %v", response, err)
	}
}

func countPoolTables(t *testing.T, db *gorm.DB) [4]int64 {
	t.Helper()
	var counts [4]int64
	for index, model := range []any{&entities.UsageOverviewHourlyStat{}, &entities.CPAAPIKey{}, &entities.UsageIdentity{}, &entities.UsageAggregationCheckpoint{}} {
		if err := db.Model(model).Count(&counts[index]).Error; err != nil {
			t.Fatal(err)
		}
	}
	return counts
}
