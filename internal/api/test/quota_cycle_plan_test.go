package test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"

	"gorm.io/gorm"
)

func TestQuotaCyclePlanRequiresAdminAndExplicitNullablePlan(t *testing.T) {
	db := openAPITestDatabase(t)
	now := time.Now().Truncate(time.Second)
	for _, key := range []string{"claude-test", "another"} {
		if err := db.Create(&entities.UsageIdentity{Identity: key, Type: "Claude", AuthType: entities.UsageIdentityAuthTypeCredential, SubscriptionPlan: new("pro")}).Error; err != nil {
			t.Fatal(err)
		}
	}
	cycle := entities.QuotaCycle{
		AuthIndex: "claude-test", Provider: "claude", QuotaKey: "seven_day", WindowSeconds: 604800, ResetAtSource: entities.QuotaResetAtSourceAbsolute,
		WindowStartedAt: now.Add(-24 * time.Hour), ResetAt: now.Add(6 * 24 * time.Hour), FirstObservedAt: now.Add(-time.Hour), LastObservedAt: now, SubscriptionPlan: new(" Max "),
	}
	if err := db.Create(&cycle).Error; err != nil {
		t.Fatal(err)
	}
	recorder := &apiUsageEventsSQLRecorder{}
	svc := quota.NewServiceWithRegistry(db.Session(&gorm.Session{Logger: recorder}), quota.NewProviderRegistry(nil))
	t.Cleanup(svc.StopRefreshTasks)
	sessions := auth.NewSessionManager(time.Hour)
	adminToken, _, err := sessions.Create()
	if err != nil {
		t.Fatal(err)
	}
	viewerToken, _, err := sessions.CreateAPIKeyViewer(42)
	if err != nil {
		t.Fatal(err)
	}
	admin := &http.Cookie{Name: standardSessionCookieName, Value: adminToken}
	viewer := &http.Cookie{Name: standardSessionCookieName, Value: viewerToken}
	cfg := api.AuthConfig{Enabled: true, LoginPassword: "secret", SessionTTL: time.Hour}
	router := api.NewRouter(nil, nil, nil, nil, cfg, api.NewAuthHandler(cfg, sessions), "", api.OptionalProviders{Quota: svc, CPAAPIKeys: &authLoginKeyStub{row: entities.CPAAPIKey{ID: 42}}})
	const historyPath = "/api/v1/quota/history/claude-test"
	path := fmt.Sprintf("%s/cycles/%d/subscription-plan", historyPath, cycle.ID)
	const choose = `{"plan":"max-20x"}`
	if res := serveCredentialMutation(router, http.MethodPut, path, choose); res.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d", res.Code)
	}
	if res := serveCredentialMutation(router, http.MethodPut, path, choose, viewer); res.Code != http.StatusForbidden {
		t.Fatalf("viewer: %d", res.Code)
	}
	checkHistory := func(want quota.QuotaCyclePlan) {
		t.Helper()
		res := serveAPIGet(router, historyPath, admin)
		var got quota.CodexQuotaHistoryResponse
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &got) != nil || got.Provider != "claude" ||
			!slices.Equal(got.SubscriptionPlanOptions, []string{"free", "pro", "team", "max-5x", "max-20x"}) ||
			len(got.Cycles) != 1 || !reflect.DeepEqual(got.Cycles[0].SubscriptionPlan, want) {
			t.Fatalf("history: %d %s", res.Code, res.Body.String())
		}
	}
	auto := quota.QuotaCyclePlan{Plan: new("max"), Automatic: new("max")}
	checkHistory(auto)
	manual := quota.QuotaCyclePlan{Plan: new("max-20x"), Automatic: new("max"), Overridden: true}
	save := func(body string, want quota.QuotaCyclePlan) {
		t.Helper()
		res := serveCredentialMutation(router, http.MethodPut, path, body, admin)
		var got quota.QuotaCyclePlan
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &got) != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("PUT %s: %d %s", body, res.Code, res.Body.String())
		}
		checkHistory(want)
	}
	save(choose, manual)
	for _, body := range []string{"", "{", "{}", "null", `{"plan":""}`, `{"plan":"max"}`, `{"plan":"ultra"}`, `{"plan":1}`, `{"plan":null,"extra":null}`, `{"plan":null}{}`, `{"plan":"private-value"}`} {
		res := serveCredentialMutation(router, http.MethodPut, path, body, admin)
		if res.Code != 400 || strings.Contains(res.Body.String(), "private-value") {
			t.Fatalf("invalid %s: %d %s", body, res.Code, res.Body.String())
		}
	}
	if res := serveCredentialMutation(router, http.MethodPut, strings.Replace(path, "claude-test", "another", 1), `{"plan":null}`, admin); res.Code != 404 {
		t.Fatalf("wrong account: %d", res.Code)
	}
	if res := serveCredentialMutation(router, http.MethodPut, historyPath+"/cycles/0/subscription-plan", choose, admin); res.Code != 400 {
		t.Fatalf("bad ID: %d", res.Code)
	}
	checkHistory(manual)
	save(`{"plan":"free"}`, quota.QuotaCyclePlan{Plan: new("free"), Automatic: new("max"), Overridden: true})
	save(`{"plan":null}`, auto)
	if queries := recorder.snapshot(); len(queries) != 0 {
		t.Fatalf("cycle edits queried event tables: %v", queries)
	}
}
