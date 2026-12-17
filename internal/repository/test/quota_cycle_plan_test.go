package test

import (
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"

	"gorm.io/gorm"
)

func TestQuotaCyclePlanUsesCredentialTypeAndExactOptions(t *testing.T) {
	db, _, _ := openTestDatabasePools(t, "plans.db")
	const credential = entities.UsageIdentityAuthTypeCredential
	end := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		provider         string
		options, invalid []string
	}{
		{"codex", []string{"free", "go", "plus", "team", "pro-10x", "pro-20x", "pro-50x"}, []string{"business", "pro", "pro_lite", "max-20x", "Plus", " plus ", ""}},
		{"claude", []string{"free", "pro", "team", "max-5x", "max-20x"}, []string{"max", "Ultra 20x", "ultra", "plus"}},
		{"antigravity", []string{"free", "pro", "ultra-lite", "ultra"}, []string{"max-20x", "free-tier", "ultra-5x"}},
		{"zcode", nil, []string{"free"}},
		{"xai", nil, []string{"pro"}},
	} {
		spec, ok := dto.LookupQuotaHistoryProvider(tc.provider)
		if !ok || !slices.Equal(spec.SubscriptionPlanOptions, tc.options) {
			t.Fatalf("%s options: %v", tc.provider, spec.SubscriptionPlanOptions)
		}
		auth := "account-" + tc.provider
		if err := db.Create(&entities.UsageIdentity{Identity: auth, AuthType: credential, Type: " " + tc.provider + " ", Provider: "codex"}).Error; err != nil {
			t.Fatal(err)
		}
		id := seedSubscriptionQuotaCycle(t, db, tc.provider, auth, spec.Windows[0].QuotaKey, end.Add(-5*time.Hour), end, nil, 100, 80, 1, 20, false, true)
		for _, key := range tc.options {
			got, err := repository.SetQuotaCyclePlan(t.Context(), db, auth, id, &key)
			if err != nil || got.Plan == nil || *got.Plan != key || got.Automatic != nil || !got.Overridden {
				t.Fatalf("%s set %q: %+v %v", tc.provider, key, got, err)
			}
		}
		for _, key := range tc.invalid {
			if _, err := repository.SetQuotaCyclePlan(t.Context(), db, auth, id, &key); !errors.Is(err, repository.ErrInvalidQuotaCyclePlan) {
				t.Fatalf("%s accepted %q: %v", tc.provider, key, err)
			}
		}
		got, err := repository.SetQuotaCyclePlan(t.Context(), db, auth, id, nil)
		if len(tc.options) == 0 {
			if !errors.Is(err, repository.ErrInvalidQuotaCyclePlan) {
				t.Fatalf("%s reset: %v", tc.provider, err)
			}
		} else if err != nil || got.Plan != nil || got.Overridden {
			t.Fatalf("%s reset: %+v %v", tc.provider, got, err)
		}
	}
}

func TestQuotaCyclePlanNormalizesAutomaticValuesWithoutRewritingSnapshots(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Now().Truncate(time.Second)
	for _, tc := range []struct {
		auth, provider, stored, want string
	}{
		{"classic", "codex", " PRO ", "pro-20x"},
		{"lite", "codex", "prolite", "pro-10x"},
		{"max", "codex", " Pro_Max ", "pro-50x"},
		{"business", "codex", "Business", "business"},
		{"blank", "codex", "   ", ""},
		{"claude", "claude", " PRO ", "pro"},
		{"plain-max", "claude", "Max", "max"},
		{"ag", "antigravity", " PRO ", "pro"},
	} {
		if err := db.Create(&entities.UsageIdentity{Identity: tc.auth, Type: tc.provider, AuthType: entities.UsageIdentityAuthTypeCredential}).Error; err != nil {
			t.Fatal(err)
		}
		spec, _ := dto.LookupQuotaHistoryProvider(tc.provider)
		id := seedSubscriptionQuotaCycle(t, db, tc.provider, tc.auth, spec.Windows[0].QuotaKey, now.Add(-7*24*time.Hour), now, &tc.stored, 100, 80, 1, 20, false, true)
		var want dto.QuotaCyclePlan
		if tc.want != "" {
			want.Plan, want.Automatic = &tc.want, &tc.want
		}
		manual, err := repository.SetQuotaCyclePlan(t.Context(), db, tc.auth, id, new("free"))
		if err != nil || !reflect.DeepEqual(manual, dto.QuotaCyclePlan{Plan: new("free"), Automatic: want.Automatic, Overridden: true}) {
			t.Fatalf("%s manual: %+v, %v", tc.auth, manual, err)
		}
		got, err := repository.SetQuotaCyclePlan(t.Context(), db, tc.auth, id, nil)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("%s restored: %+v, %v", tc.auth, got, err)
		}
		history, err := repository.BuildCodexQuotaEfficiencyHistory(t.Context(), db, dto.CodexQuotaEfficiencyQuery{
			Provider: tc.provider, AuthIndex: tc.auth, Now: now, RangeStart: repository.QuotaHistoryRangeStart(now),
		})
		if err != nil || len(history.Cycles) != 1 || !reflect.DeepEqual(history.Cycles[0].SubscriptionPlan, want) {
			t.Fatalf("%s history: %+v, %v", tc.auth, history.Cycles, err)
		}
		var saved entities.QuotaCycle
		if err := db.First(&saved, id).Error; err != nil || saved.SubscriptionPlan == nil || *saved.SubscriptionPlan != tc.stored || saved.SubscriptionPlanOverride != nil {
			t.Fatalf("%s snapshot: %+v, %v", tc.auth, saved, err)
		}
	}
}

func TestQuotaCyclePlanRequiresMatchingActiveCredentialAndWindow(t *testing.T) {
	db := openTestDatabase(t)
	for _, tc := range []struct {
		auth, owner, provider, key string
		deleted, apiKey            bool
	}{
		{"other", "account", "claude", "seven_day", false, false},
		{"deleted", "deleted", "claude", "seven_day", true, false},
		{"key", "key", "claude", "seven_day", false, true},
		{"provider", "provider", "zcode", "seven_day", false, false},
		{"window", "window", "claude", "unknown", false, false},
	} {
		identity := entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Type: "claude", Identity: tc.auth, IsDeleted: tc.deleted}
		if tc.apiKey {
			identity.AuthType = entities.UsageIdentityAuthTypeAIProvider
		}
		if err := db.Create(&identity).Error; err != nil {
			t.Fatal(err)
		}
		end := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
		id := seedSubscriptionQuotaCycle(t, db, tc.provider, tc.owner, tc.key, end.Add(-7*24*time.Hour), end, nil, 100, 90, 1, 10, false, true)
		if _, err := repository.SetQuotaCyclePlan(t.Context(), db, tc.auth, id, new("free")); !errors.Is(err, gorm.ErrRecordNotFound) {
			t.Fatalf("%s: %v", tc.auth, err)
		}
	}
	var count int64
	if err := db.Model(&entities.QuotaCycle{}).Where("subscription_plan_override IS NOT NULL").Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("unowned edits: %d %v", count, err)
	}
}

func TestQuotaCyclePlanPersistsAcrossSamplingAndReopen(t *testing.T) {
	cfg := config.Config{SQLitePath: filepath.Join(t.TempDir(), "overrides.db")}
	db, err := repository.OpenDatabase(cfg)
	if err != nil {
		t.Fatal(err)
	}
	closeTestDatabase(t, db)
	now := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
	const auth = "ag"
	if err := db.Create(&entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: auth, Type: "Antigravity", SubscriptionPlan: new("ultra")}).Error; err != nil {
		t.Fatal(err)
	}
	end := now.Add(24 * time.Hour)
	seed := func(key, plan string) int64 {
		return seedSubscriptionQuotaCycle(t, db, "antigravity", auth, key, end.Add(-7*24*time.Hour), end, &plan, 100, 80, 10, 120, false, true)
	}
	id := seed("bucket.antigravity-gemini-models.weekly", "pro")
	other := seed("bucket.antigravity-claude-and-gpt-models.weekly", "ultra")
	read := func() []entities.QuotaCycle {
		t.Helper()
		var cycles []entities.QuotaCycle
		if err := db.Order("id").Find(&cycles).Error; err != nil || len(cycles) != 2 {
			t.Fatalf("cycles: %v %v", cycles, err)
		}
		return cycles
	}
	ctx := t.Context()
	set := func(plan *string) {
		t.Helper()
		got, err := repository.SetQuotaCyclePlan(ctx, db, auth, id, plan)
		effective := plan
		if effective == nil {
			effective = new("pro")
		}
		if err != nil || got.Automatic == nil || *got.Automatic != "pro" || got.Overridden != (plan != nil) || !reflect.DeepEqual(got.Plan, effective) {
			t.Fatalf("write: %+v %v", got, err)
		}
	}
	checkPools := func(want ...int64) {
		t.Helper()
		analysis, err := repository.BuildSubscriptionQuotaAnalysis(ctx, db, now, nil)
		if err != nil || len(analysis.Items) != 1 || analysis.Items[0].Subscription.Plan != "ultra" {
			t.Fatalf("account: %+v %v", analysis, err)
		}
		var got []int64
		for _, pool := range analysis.Items[0].Pools {
			for _, cycle := range pool.Cycles {
				got = append(got, cycle.ID)
			}
		}
		if !slices.Equal(got, want) {
			t.Fatalf("selected cycles %v, want %v", got, want)
		}
	}
	checkPools(other)
	expected := read()
	set(new("ultra"))
	set(new("ultra"))
	expected[0].SubscriptionPlanOverride = new("ultra")
	if got := read(); !reflect.DeepEqual(got, expected) {
		t.Fatalf("unexpected cycle changes: %+v", got)
	}
	checkPools(id, other)
	// 将原本匹配的另一个周标为 Free，不能继续给付费套餐估值。
	if _, err := repository.SetQuotaCyclePlan(ctx, db, auth, other, new("free")); err != nil {
		t.Fatal(err)
	}
	checkPools(id)
	if _, err := repository.SetQuotaCyclePlan(ctx, db, auth, other, nil); err != nil {
		t.Fatal(err)
	}
	set(new("free"))
	checkPools(other)
	set(new("ultra-lite"))
	checkPools(other)
	set(new("ultra"))
	// 新观察与汇总写入不能覆盖人工值。
	obs := codexQuotaHistoryObservation(auth, "gemini_weekly", 604800, end, 70, now.Add(-time.Minute))
	obs.Provider = "antigravity"
	if err := repository.WriteCodexMainQuotaObservations(ctx, db, []dto.CodexMainQuotaObservation{obs}); err != nil {
		t.Fatal(err)
	}
	syncAllQuotaCyclesForTest(t, db, now)
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = repository.OpenDatabase(cfg)
	if err != nil {
		t.Fatal(err)
	}
	closeTestDatabase(t, db)
	history, err := repository.BuildCodexQuotaEfficiencyHistory(ctx, db, dto.CodexQuotaEfficiencyQuery{
		Provider: "antigravity", AuthIndex: auth, WindowRole: new("gemini_weekly"), Now: now, RangeStart: repository.QuotaHistoryRangeStart(now),
	})
	if err != nil || len(history.Cycles) != 1 || history.Cycles[0].ID != id || history.Cycles[0].LastRemainingPercent == nil || *history.Cycles[0].LastRemainingPercent != 70 ||
		!reflect.DeepEqual(history.Cycles[0].SubscriptionPlan, dto.QuotaCyclePlan{Plan: new("ultra"), Automatic: new("pro"), Overridden: true}) {
		t.Fatalf("history after reopening: %+v %v", history, err)
	}
	checkPools(id, other)
	set(nil)
	set(nil)
	checkPools(other)
}
