package test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/service"

	"gorm.io/gorm"
)

func TestAdminSubscriptionQuotaAnalysisJSONAndZeroEventQueries(t *testing.T) {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	oldLocal := time.Local
	time.Local = loc
	t.Cleanup(func() { time.Local = oldLocal })

	db := openAPITestDatabase(t)
	identity := entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "ag-auth",
		Name: "Gemini account", Type: "antigravity", SubscriptionPlan: new("ultra"),
		SubscriptionTierID: new("g1-ultra-tier"), SubscriptionTierName: new("Google AI Ultra")}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "waiting",
		Name: "New plan", Type: "codex", SubscriptionPlan: new("prolite")}).Error; err != nil {
		t.Fatal(err)
	}
	now := time.Now().Truncate(time.Second)
	if err := repository.WriteCodexMainQuotaObservations(context.Background(), db, []dto.CodexMainQuotaObservation{{
		Provider: "antigravity", AuthIndex: identity.Identity, WindowRole: "gemini_weekly", WindowSeconds: 604800,
		SubscriptionPlan: "ultra",
		ResetAtSource:    "absolute", ResetAt: now.Add(24 * time.Hour),
		FirstObservedAt: now.Add(-time.Minute), LastObservedAt: now.Add(-time.Minute), ObservationCount: 1, RemainingPercent: 80,
	}, {
		Provider: "codex", AuthIndex: "waiting", WindowRole: "secondary", WindowSeconds: 604800,
		SubscriptionPlan: "plus", ResetAtSource: "absolute", ResetAt: now.Add(24 * time.Hour),
		FirstObservedAt: now.Add(-time.Minute), LastObservedAt: now.Add(-time.Minute), ObservationCount: 1, RemainingPercent: 50,
	}}); err != nil {
		t.Fatal(err)
	}

	trace := &apiUsageEventsSQLRecorder{}
	quotaService := quota.NewServiceWithRegistry(db.Session(&gorm.Session{Logger: trace}), quota.NewProviderRegistry(nil))
	t.Cleanup(quotaService.StopRefreshTasks)
	config := api.AuthConfig{Enabled: true, LoginPassword: "secret", SessionTTL: time.Hour}
	sessions := auth.NewSessionManager(time.Hour)
	token, _, err := sessions.Create()
	if err != nil {
		t.Fatal(err)
	}
	router := api.NewRouter(nil, nil, nil, nil, config, api.NewAuthHandler(config, sessions), "", api.OptionalProviders{
		Quota: quotaService, CostReadGate: service.NewCostReadGate(),
	})
	resp := serveAPIGet(router, "/api/v1/usage/analysis/subscription-quotas", &http.Cookie{Name: standardSessionCookieName, Value: token})
	if resp.Code != http.StatusOK {
		t.Fatalf("admin status = %d, body = %s", resp.Code, resp.Body)
	}
	if queries := trace.snapshot(); len(queries) != 0 {
		t.Fatalf("subscription quota API queried usage_events or usage_events_archive: %v", queries)
	}

	// 按 HTTP 字段名独立解码，含字符串 ID、项目时区和可空的首周均值。
	var payload struct {
		GeneratedAt time.Time `json:"generated_at"`
		Timezone    string    `json:"timezone"`
		Items       []struct {
			IdentityID   string `json:"identity_id"`
			DisplayName  string `json:"display_name"`
			Provider     string `json:"provider"`
			Subscription struct {
				Plan     string `json:"plan"`
				TierID   string `json:"tierId"`
				TierName string `json:"tierName"`
			} `json:"subscription"`
			Pools []struct {
				GroupKey           string          `json:"group_key"`
				GroupLabel         string          `json:"group_label"`
				AvgUsedPercent     json.RawMessage `json:"avg_used_percent"`
				CurrentUsedPercent int             `json:"current_used_percent"`
				Cycles             []struct {
					Status           string    `json:"status"`
					EffectiveEndedAt time.Time `json:"effective_ended_at"`
				} `json:"cycles"`
			} `json:"pools"`
		} `json:"items"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Timezone != "Asia/Shanghai" || payload.GeneratedAt.Before(now) || len(payload.Items) != 2 {
		t.Fatalf("unexpected response: %s", resp.Body)
	}
	if pending := payload.Items[0]; pending.DisplayName != "New plan" || pending.Subscription.Plan != "pro-10x" || pending.Pools == nil || len(pending.Pools) != 0 {
		t.Fatalf("a paid plan change should return an empty JSON pool array: %+v", pending)
	}
	item := payload.Items[1]
	if item.IdentityID == "" || item.DisplayName != "Gemini account" || item.Provider != "antigravity" ||
		item.Subscription.Plan != "ultra" || item.Subscription.TierID != "g1-ultra-tier" ||
		item.Subscription.TierName != "Google AI Ultra" || len(item.Pools) != 1 {
		t.Fatalf("unexpected subscription item: %+v", item)
	}
	pool := item.Pools[0]
	if pool.GroupKey != dto.AntigravityGeminiGroupKey || pool.GroupLabel != "Gemini" ||
		string(pool.AvgUsedPercent) != "null" || pool.CurrentUsedPercent != 20 || len(pool.Cycles) != 1 {
		t.Fatalf("unexpected pool: %+v", pool)
	}
	_, offset := pool.Cycles[0].EffectiveEndedAt.Zone()
	if pool.Cycles[0].Status != "current" || offset != 8*3600 || !pool.Cycles[0].EffectiveEndedAt.Equal(now.Add(24*time.Hour)) {
		t.Fatalf("unexpected cycle boundary: %+v", pool.Cycles[0])
	}
}
