package test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
	"gorm.io/gorm"
)

type credentialViewer struct {
	db     *gorm.DB
	quota  *quotaProviderStub
	router http.Handler
	cookie *http.Cookie
	gate   *service.CostReadGate
}

func credentialViewerFixture(t *testing.T) credentialViewer {
	t.Helper()
	db := openAPITestDatabase(t)
	keys := []entities.CPAAPIKey{{ID: 1, APIKey: "local"}, {ID: 2, APIKey: "other"}}
	secret := "sensitive.json"
	note := "private admin note"
	files := []entities.UsageIdentity{
		{ID: 1, AuthType: 1, Name: secret, Identity: "first", FileName: &secret, Type: "codex", Note: &note, LastAggregatedUsageEventID: 42},
		{ID: 2, AuthType: 1, Name: "Hidden", Identity: "second", Type: "claude"},
	}
	if err := db.Create(&keys).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&files).Error; err != nil {
		t.Fatal(err)
	}
	accounts := map[int64]repository.CredentialAccount{1: repository.CredentialAccountSnapshot(files[0]), 2: repository.CredentialAccountSnapshot(files[1])}
	for i, ids := range [][]int64{{1}, {1, 2}} {
		if err := repository.ReplaceCredentialAccess(db, int64(i+1), repository.CredentialAccess{}, repository.CredentialAccess{IdentityIDs: ids}, accounts); err != nil {
			t.Fatal(err)
		}
	}
	sessions := auth.NewSessionManager(time.Hour)
	token, _, err := sessions.CreateAPIKeyViewerWithSource(1, auth.SessionSourceStandard)
	if err != nil {
		t.Fatal(err)
	}
	config := api.AuthConfig{Enabled: true, LoginPassword: "secret", SessionTTL: time.Hour}
	quotaService := quota.NewService(db, nil)
	t.Cleanup(quotaService.StopRefreshTasks)
	q := &quotaProviderStub{QuotaProvider: quotaService, cacheResponse: quota.CacheResponse{Items: []quota.CachedQuotaItem{{AuthIndex: "first", FileName: &secret, Error: secret, Quota: &quota.CheckResponse{ID: secret}}, {AuthIndex: "second"}}}}
	gate := service.NewCostReadGate()
	router := api.NewRouter(nil, nil, service.NewUsageService(db, pricing.NewCatalog(nil)), nil, config, api.NewAuthHandler(config, sessions), "", api.OptionalProviders{CostReadGate: gate, CPAAPIKeys: service.NewCPAAPIKeyService(db), UsageIdentity: service.NewUsageIdentityService(db), Quota: q, ErrorEvents: service.NewErrorEventService(db)})
	return credentialViewer{db, q, router, &http.Cookie{Name: standardSessionCookieName, Value: token}, gate}
}

func (v credentialViewer) call(t *testing.T, path, body string, status int) string {
	t.Helper()
	method := "GET"
	if body != "" {
		method = "POST"
	}
	req := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
	req.AddCookie(v.cookie)
	req.Header.Set(requestIntentHeaderName, requestIntentHeaderValueFetch)
	req.Header.Set("Content-Type", "application/json")
	resp := httptest.NewRecorder()
	v.router.ServeHTTP(resp, req)
	if resp.Code != status {
		t.Fatalf("%s: got %d, want %d: %s", path, resp.Code, status, resp.Body.String())
	}
	return resp.Body.String()
}

func TestQuotaRefreshCapability(t *testing.T) {
	v := credentialViewerFixture(t)
	admin := api.NewRouter(nil, nil, nil, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageIdentity: service.NewUsageIdentityService(v.db), Quota: v.quota})
	for _, test := range []struct{ kind, provider, supported string }{
		{"codex", "", "true"}, {"devin", "", "false"}, {"custom", "codex", "true"}, {"zcode", "codex", "false"},
	} {
		if err := v.db.Model(&entities.UsageIdentity{}).Where("id = 1").Updates(map[string]any{"type": test.kind, "provider": test.provider}).Error; err != nil {
			t.Fatal(err)
		}
		adminPage := serveAPIGet(admin, "/api/v1/usage/identities/page?auth_type=1&type="+test.kind)
		for _, body := range []string{adminPage.Body.String(), v.call(t, "key-credentials/page", "", 200)} {
			if !strings.Contains(body, `"quota_refresh_supported":`+test.supported) {
				t.Fatalf("%s/%s: %s", test.kind, test.provider, body)
			}
		}
	}
}

func TestKeyCredentialForcedPriority(t *testing.T) {
	v := credentialViewerFixture(t)
	if err := v.db.Model(&entities.UsageIdentity{}).Where("id = 2").Update("priority", 10).Error; err != nil {
		t.Fatal(err)
	}
	if err := v.db.Model(&entities.UsageIdentity{}).Where("id = 1").Update("total_requests", 100).Error; err != nil {
		t.Fatal(err)
	}
	if err := repository.ReplaceCredentialAccess(v.db, 1, repository.CredentialAccess{IdentityIDs: []int64{1}}, repository.CredentialAccess{IdentityIDs: []int64{1, 2}}, map[int64]repository.CredentialAccount{2: {Name: "Hidden"}}); err != nil {
		t.Fatal(err)
	}
	// 即使请求订阅排序，也不能顺延未授权文件的到期周期。
	end := time.Now().AddDate(0, 0, -1).Truncate(time.Second)
	seedSubscriptionBillingAPIRows(t, v.db, entities.UsageIdentity{
		ID: 3, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "unshared", Name: "unshared", Type: "codex",
		SubscriptionBillingAutoRenew: ptrOf(true), SubscriptionBillingInterval: ptrOf("month"), SubscriptionBillingIntervalCount: ptrOf(1),
		SubscriptionBillingAnchorDay: ptrOf(end.Day()), SubscriptionBillingPeriodEnd: &end,
	})
	for _, sort := range []string{"", "total_requests", "subscription_period_end"} {
		body := v.call(t, "key-credentials/page?page_size=1&sort="+sort, "", 200)
		if !strings.Contains(body, `"identity":"second"`) || strings.Contains(body, `"identity":"first"`) {
			t.Fatalf("sort=%s did not use priority: %s", sort, body)
		}
	}
	var unshared entities.UsageIdentity
	if err := v.db.First(&unshared, 3).Error; err != nil {
		t.Fatal(err)
	}
	if unshared.SubscriptionBillingPeriodEnd == nil || !unshared.SubscriptionBillingPeriodEnd.Equal(end) || unshared.SubscriptionBillingLastRenewedAt != nil {
		t.Fatal("viewer caused a subscription write on an unshared credential")
	}
}

func (v credentialViewer) permissions(t *testing.T, details, refresh bool) {
	t.Helper()
	access, err := repository.GetCredentialAccess(v.db, 1)
	if err != nil {
		t.Fatal(err)
	}
	next := access
	next.CanViewDetail = details
	next.CanRefreshQuota = refresh
	if err := repository.ReplaceCredentialAccess(v.db, 1, access, next, nil); err != nil {
		t.Fatal(err)
	}
}

func TestKeyCredentialDetails(t *testing.T) {
	v := credentialViewerFixture(t)
	const file = "key-credentials/1"
	for _, suffix := range []string{"", "/models?range=7d", "/requests", "/errors", "/quota-history"} {
		v.call(t, file+suffix, "", 403)
	}
	v.permissions(t, true, false)
	for _, suffix := range []string{"", "/models?range=7d", "/requests", "/errors", "/quota-history"} {
		v.call(t, "key-credentials/2"+suffix, "", 404)
		v.call(t, file+suffix, "", 200)
	}
	if v.quota.historyRequest.AuthIndex != "first" {
		t.Fatalf("history: %+v", v.quota.historyRequest)
	}
	if s := v.call(t, file, "", 200); !strings.Contains(s, "sensitive.json") || strings.Contains(s, `"note":`) || strings.Contains(s, `"last_aggregated_usage_event_id":`) {
		t.Fatal(s)
	}
	data := []entities.UsageEvent{
		{EventKey: "1", AuthIndex: "first", AuthType: "oauth", Timestamp: time.Now(), APIGroupKey: "other", Model: "shared-event"},
		{EventKey: "2", AuthIndex: "second", AuthType: "oauth", Timestamp: time.Now(), APIGroupKey: "local", Model: "hidden-event"},
		{EventKey: "3", AuthIndex: "first", AuthType: "apikey", Timestamp: time.Now(), APIGroupKey: "local", Model: "hidden-provider"},
	}
	for i := range data {
		data[i].CostUSD = new(float64)
		data[i].CostAvailable = new(bool)
	}
	if err := v.db.Create(&data).Error; err != nil {
		t.Fatal(err)
	}
	if err := v.db.Callback().Query().After("gorm:query").Register("test:no_request_count", func(tx *gorm.DB) {
		if tx.Statement.Table == "usage_events" && strings.Contains(strings.ToLower(tx.Statement.SQL.String()), "count(") {
			t.Error("cursor-based requests should not count the full history")
		}
	}); err != nil {
		t.Fatal(err)
	}
	s := v.call(t, file+"/requests?source=second&api_key_id=1&auth_type=apikey", "", 200)
	if strings.Contains(s, "hidden-") || !strings.Contains(s, "shared-event") {
		t.Fatal(s)
	}
	v.call(t, file+"/requests?cursor=bad", "", 400)
	if err := v.db.Create(&entities.UsageIdentity{Identity: "first", AuthType: 2, IsDeleted: true}).Error; err != nil {
		t.Fatal(err)
	}
	v.call(t, file+"/models?range=7d", "", 409)
	v.call(t, file+"/errors", "", 409)
	v.call(t, file+"/requests", "", 200)
	v.permissions(t, false, true)
	v.call(t, file+"/requests", "", 403)
}

func TestKeyCredentialRefresh(t *testing.T) {
	v := credentialViewerFixture(t)
	const refresh = "key-credentials/quota/refresh"
	const one = `{"auth_indexes":["first"],"source":"scheduled"}`
	for _, detail := range []bool{false, true} {
		v.permissions(t, detail, false)
		v.call(t, refresh, one, 403)
		v.call(t, refresh+"/first", "", 403)
	}
	v.permissions(t, false, true)
	v.call(t, refresh, `{"auth_indexes":["second"]}`, 404)
	v.call(t, refresh, `{"auth_indexes":["first","second"]}`, 400)
	v.call(t, refresh, `{"auth_indexes":[`+strings.Repeat(`"first",`, 50)+`"first"]}`, 400)
	v.call(t, refresh+"/second", "", 404)
	if v.quota.refreshRequest.AuthIndexes != nil || v.quota.taskAuthIndex != "" {
		t.Fatal("unauthorized targets reached queue")
	}
	secret := "sensitive.json"
	v.quota.taskResponse = quota.RefreshTaskResponse{AuthIndex: "first", Status: "failed", FileName: &secret, Error: secret, Quota: &quota.CheckResponse{ID: secret}, UpstreamResponses: []quota.UpstreamResponse{{}}}
	v.call(t, refresh, one, 200)
	if v.quota.refreshRequest.Source != quota.RefreshSourceManual || len(v.quota.refreshRequest.AuthIndexes) != 1 {
		t.Fatal(v.quota.refreshRequest)
	}
	s := v.call(t, refresh+"/first", "", 200)
	if strings.Contains(s, "sensitive") || strings.Contains(s, "upstream_responses") || !strings.Contains(s, "failed") {
		t.Fatal(s)
	}
	v.permissions(t, true, true)
	v.call(t, refresh, one, 200)
	v.call(t, "key-credentials/1", "", 200)
	v.permissions(t, true, false)
	v.call(t, refresh+"/first", "", 403)
	v.permissions(t, false, true)
	if err := v.db.Model(&entities.UsageIdentity{}).Where("id = 1").Update("type", "opencode-zen-free").Error; err != nil {
		t.Fatal(err)
	}
	v.call(t, refresh, one, 400)
}

func TestKeyCredentialRefreshRejectsBatchesEvenWhenAllFilesAreGranted(t *testing.T) {
	v := credentialViewerFixture(t)
	access := repository.CredentialAccess{IdentityIDs: []int64{1, 2}, CanRefreshQuota: true}
	if err := repository.ReplaceCredentialAccess(v.db, 1, repository.CredentialAccess{IdentityIDs: []int64{1}}, access, map[int64]repository.CredentialAccount{2: {Name: "Hidden"}}); err != nil {
		t.Fatal(err)
	}
	const batch = `{"auth_indexes":["first","second"]}`
	v.call(t, "key-credentials/quota/cache", batch, 200)
	v.call(t, "key-credentials/quota/refresh", batch, 400)
	if len(v.quota.cacheRequest.AuthIndexes) != 2 || v.quota.refreshRequest.AuthIndexes != nil {
		t.Fatal("only cache reads may accept multiple files")
	}
}

func TestKeyCredentialCostReadGate(t *testing.T) {
	v := credentialViewerFixture(t)
	v.permissions(t, true, true)
	resume, err := v.gate.BlockAndDrain(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer resume()
	for _, path := range []string{"1/models?range=7d", "1/requests", "1/quota-history", "quota/refresh/first"} {
		v.call(t, "key-credentials/"+path, "", 503)
	}
	for _, path := range []string{"cache", "refresh"} {
		v.call(t, "key-credentials/quota/"+path, `{"auth_indexes":["first"]}`, 503)
	}
	v.call(t, "key-credentials/page", "", 200)
}

func TestKeyCredentialScope(t *testing.T) {
	v := credentialViewerFixture(t)
	const page = "key-credentials/page"
	const cache = "key-credentials/quota/cache"
	if resp := serveAPIGet(v.router, "/api/v1/"+page); resp.Code != 401 {
		t.Fatal(resp.Code)
	}
	if !strings.Contains(v.call(t, "auth/session", "", 200), `"has_credentials":true`) {
		t.Fatal("missing session capability")
	}
	v.call(t, "usage/api-keys/1/credential-access", "", 403)
	result := v.call(t, page+"?auth_type=2&api_key_id=2&page_size=1", "", 200)
	if !strings.Contains(result, `"total_count":1`) || !strings.Contains(result, "first") || strings.Contains(result, "sensitive") || strings.Contains(result, "claude") || strings.Contains(result, "subscription") {
		t.Fatal(result)
	}
	if s := v.call(t, page+"?type=claude", "", 200); !strings.Contains(s, `"total_count":0`) || !strings.Contains(s, "codex") {
		t.Fatal(s)
	}
	v.call(t, cache, `{"auth_indexes":["first","second"]}`, 404)
	v.call(t, cache, `{"auth_indexes":[]}`, 400)
	if v.quota.cacheRequest.AuthIndexes != nil {
		t.Fatal("invalid batch reached cache")
	}
	s := v.call(t, cache, `{"auth_indexes":["first"]}`, 200)
	if strings.Contains(s, "sensitive") || strings.Contains(s, "second") || !strings.Contains(s, "first") || v.quota.refreshRequest.AuthIndexes != nil {
		t.Fatal(s)
	}
	if err := repository.ReplaceCredentialAccess(v.db, 1, repository.CredentialAccess{IdentityIDs: []int64{1}}, repository.CredentialAccess{}, nil); err != nil {
		t.Fatal(err)
	}
	v.call(t, page, "", 403)
	v.call(t, cache, `{"auth_indexes":["first"]}`, 403)
	if !strings.Contains(v.call(t, "auth/session", "", 200), `"has_credentials":false`) {
		t.Fatal("stale session capability")
	}
}
