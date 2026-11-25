package test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	keeperapi "cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
)

type keyViewerQuotaStub struct {
	keeperapi.QuotaProvider
	refreshCalls []quota.RefreshRequest
}

func (s *keyViewerQuotaStub) GetCachedQuota(_ context.Context, req quota.CacheRequest) (quota.CacheResponse, error) {
	credits := 3
	fileName := "codex-alice@example.com.json"
	return quota.CacheResponse{
		Items: []quota.CachedQuotaItem{{
			AuthIndex: req.AuthIndexes[0],
			FileName:  &fileName,
			Status:    quota.RefreshTaskStatusCompleted,
			Quota: &quota.CheckResponse{
				ID:                                  req.AuthIndexes[0],
				Quota:                               []quota.QuotaRow{{Key: "primary", Label: "5h", RemainingFraction: floatPtr(0.75)}},
				RateLimitResetCreditsAvailableCount: &credits,
				ClaudeResetGrants:                   &quota.ClaudeResetGrantStatus{AvailableCount: 2},
			},
			UpstreamResponses: []quota.UpstreamResponse{{URL: "https://secret.example", Body: "raw-secret"}},
		}},
	}, nil
}

func (s *keyViewerQuotaStub) Refresh(_ context.Context, req quota.RefreshRequest) (quota.RefreshResponse, error) {
	s.refreshCalls = append(s.refreshCalls, req)
	return quota.RefreshResponse{
		Tasks:    []quota.RefreshTaskRef{{AuthIndex: req.AuthIndexes[0]}},
		Accepted: 1,
		Limit:    len(req.AuthIndexes),
	}, nil
}

func (s *keyViewerQuotaStub) GetRefreshTaskByAuthIndex(_ context.Context, authIndex string) (quota.RefreshTaskResponse, error) {
	credits := 2
	fileName := "codex-alice@example.com.json"
	return quota.RefreshTaskResponse{
		AuthIndex: authIndex,
		FileName:  &fileName,
		Status:    quota.RefreshTaskStatusCompleted,
		Quota: &quota.CheckResponse{
			ID:                                  authIndex,
			Quota:                               []quota.QuotaRow{{Key: "primary", Label: "5h", RemainingFraction: floatPtr(0.8)}},
			RateLimitResetCreditsAvailableCount: &credits,
			ClaudeResetGrants:                   &quota.ClaudeResetGrantStatus{AvailableCount: 1},
		},
		UpstreamResponses: []quota.UpstreamResponse{{URL: "https://secret.example", Body: "raw-secret"}},
	}, nil
}

func (s *keyViewerQuotaStub) GetCodexQuotaHistory(_ context.Context, _ quota.CodexQuotaHistoryRequest) (quota.CodexQuotaHistoryResponse, error) {
	return quota.CodexQuotaHistoryResponse{
		Windows: []quota.CodexQuotaHistoryWindow{},
		Cycles:  []quota.CodexQuotaHistoryCycle{},
	}, nil
}

func floatPtr(v float64) *float64 { return &v }

func TestAPIKeyViewerEventsAreStrictlyScopedToSessionKey(t *testing.T) {
	db := openAPITestDatabase(t)
	now := time.Now().UTC().Truncate(time.Second)
	if err := repository.SyncCPAAPIKeys(db, []string{"sk-viewer123456", "sk-other654321"}, now); err != nil {
		t.Fatalf("seed API keys: %v", err)
	}
	keys, err := repository.ListActiveCPAAPIKeys(db)
	if err != nil || len(keys) != 2 {
		t.Fatalf("list API keys: %v %+v", err, keys)
	}
	var viewerKey, otherKey entities.CPAAPIKey
	for _, k := range keys {
		if k.APIKey == "sk-viewer123456" {
			viewerKey = k
		} else {
			otherKey = k
		}
	}
	if err := repository.UpdateCPAAPIKeyAlias(db, viewerKey.ID, "Viewer Key"); err != nil {
		t.Fatalf("alias viewer key: %v", err)
	}
	if err := repository.UpdateCPAAPIKeyAlias(db, otherKey.ID, "Secret Other Key"); err != nil {
		t.Fatalf("alias other key: %v", err)
	}
	cost := 0.12
	costOK := true
	for _, ev := range []entities.UsageEvent{
		{EventKey: "ev-viewer", APIGroupKey: viewerKey.APIKey, Model: "gpt-5-viewer", AuthType: "oauth", Source: "codex-a@example.com", AuthIndex: "auth-a", Timestamp: now.Add(-2 * time.Minute), TotalTokens: 100, CostUSD: &cost, CostAvailable: &costOK},
		{EventKey: "ev-viewer-deleted", APIGroupKey: viewerKey.APIKey, Model: "gpt-5-viewer", AuthType: "oauth", Source: "codex-old@example.com", AuthIndex: "auth-deleted", Timestamp: now.Add(-3 * time.Minute), TotalTokens: 50, CostUSD: &cost, CostAvailable: &costOK},
		{EventKey: "ev-other", APIGroupKey: otherKey.APIKey, Model: "claude-secret-other", AuthType: "oauth", Source: "codex-b@example.com", AuthIndex: "auth-b", Timestamp: now.Add(-1 * time.Minute), TotalTokens: 999, CostUSD: &cost, CostAvailable: &costOK},
	} {
		if err := db.Create(&ev).Error; err != nil {
			t.Fatalf("seed event %s: %v", ev.EventKey, err)
		}
	}
	for _, identity := range []entities.UsageIdentity{
		{Name: "codex-a@example.com", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "oauth", Identity: "auth-a", Type: "codex", Provider: "codex", TotalRequests: 5},
		{Name: "codex-b@example.com", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "oauth", Identity: "auth-b", Type: "codex", Provider: "codex", TotalRequests: 10},
		{Name: "codex-old@example.com", AuthType: entities.UsageIdentityAuthTypeCredential, AuthTypeName: "oauth", Identity: "auth-deleted", Type: "codex", Provider: "codex", TotalRequests: 2, IsDeleted: true},
	} {
		if err := db.Create(&identity).Error; err != nil {
			t.Fatalf("seed identity %s: %v", identity.Identity, err)
		}
	}

	sessions := auth.NewSessionManager(time.Hour)
	viewerToken, _, err := sessions.CreateAPIKeyViewerWithSource(viewerKey.ID, auth.SessionSourceStandard)
	if err != nil {
		t.Fatalf("create viewer session: %v", err)
	}
	otherToken, _, err := sessions.CreateAPIKeyViewerWithSource(otherKey.ID, auth.SessionSourceStandard)
	if err != nil {
		t.Fatalf("create other viewer session: %v", err)
	}
	config := keeperapi.AuthConfig{Enabled: true, LoginPassword: "secret", SessionTTL: time.Hour}
	router := keeperapi.NewRouter(
		nil,
		nil,
		service.NewUsageService(db, pricing.NewCatalog(nil)),
		nil,
		config,
		keeperapi.NewAuthHandler(config, sessions),
		"",
		keeperapi.OptionalProviders{
			CPAAPIKeys:      service.NewCPAAPIKeyService(db),
			UsageIdentity:   service.NewUsageIdentityService(db),
			UsageEventsLive: service.NewUsageEventsNotifier(),
		},
	)
	viewerCookie := &http.Cookie{Name: standardSessionCookieName, Value: viewerToken}
	otherCookie := &http.Cookie{Name: standardSessionCookieName, Value: otherToken}

	// Attempt to spoof api_key_id to otherKey.ID: must still only return viewerKey's event, with masked source account name and live_cursor.
	eventsResp := serveAPIGet(router, "/api/v1/key-events?range=24h&cursor_mode=true&include_live=1&api_key_id="+strings.TrimSpace(jsonNumber(otherKey.ID)), viewerCookie)
	if eventsResp.Code != http.StatusOK {
		t.Fatalf("key-events status=%d body=%s", eventsResp.Code, eventsResp.Body.String())
	}
	body := eventsResp.Body.String()
	if !strings.Contains(body, "gpt-5-viewer") || strings.Contains(body, "claude-secret-other") || strings.Contains(body, "Secret Other Key") || strings.Contains(body, "sk-other654321") || strings.Contains(body, "codex-a@example.com") {
		t.Fatalf("key-events leaked other key or raw account name: %s", body)
	}
	if !strings.Contains(body, "co***-a@e***.com") {
		t.Fatalf("expected masked source account name in key-events: %s", body)
	}
	var eventsPayload struct {
		LiveCursor string `json:"live_cursor"`
	}
	if err := json.Unmarshal(eventsResp.Body.Bytes(), &eventsPayload); err != nil || eventsPayload.LiveCursor == "" {
		t.Fatalf("expected live_cursor on include_live=1 key-events response, got err=%v body=%s", err, body)
	}

	// A live_cursor minted for viewerKey must fail scope verification if presented by another key viewer.
	crossKeyLiveResp := serveAPIGet(router, "/api/v1/key-events/live?range=24h&cursor_mode=true&live_cursor="+eventsPayload.LiveCursor, otherCookie)
	if crossKeyLiveResp.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for cross-key live_cursor scope mismatch, got %d body=%s", crossKeyLiveResp.Code, crossKeyLiveResp.Body.String())
	}

	// Model filter options must only return models used by the viewer's key.
	modelsResp := serveAPIGet(router, "/api/v1/key-events/filters/models", viewerCookie)
	if modelsResp.Code != http.StatusOK {
		t.Fatalf("key-events model filters status=%d body=%s", modelsResp.Code, modelsResp.Body.String())
	}
	if !strings.Contains(modelsResp.Body.String(), "gpt-5-viewer") || strings.Contains(modelsResp.Body.String(), "claude-secret-other") {
		t.Fatalf("model filter options leaked other key models: %s", modelsResp.Body.String())
	}

	// Source filter options must only return active identities that appeared in the viewer key's own events, masked.
	sourcesResp := serveAPIGet(router, "/api/v1/key-events/filters/sources", viewerCookie)
	if sourcesResp.Code != http.StatusOK {
		t.Fatalf("key-events source filters status=%d body=%s", sourcesResp.Code, sourcesResp.Body.String())
	}
	sourcesBody := sourcesResp.Body.String()
	if !strings.Contains(sourcesBody, "auth-a") || !strings.Contains(sourcesBody, "co***-a@e***.com") {
		t.Fatalf("expected viewer key's masked active source in filter options: %s", sourcesBody)
	}
	if strings.Contains(sourcesBody, "auth-b") || strings.Contains(sourcesBody, "codex-b") || strings.Contains(sourcesBody, "auth-deleted") || strings.Contains(sourcesBody, "codex-a@example.com") {
		t.Fatalf("source filter options leaked other key, deleted, or raw identity: %s", sourcesBody)
	}

	// Export must also strictly stay scoped to the viewer's key.
	exportResp := serveAPIGet(router, "/api/v1/key-events/export?range=24h&format=json&api_key_id="+jsonNumber(otherKey.ID), viewerCookie)
	if exportResp.Code != http.StatusOK {
		t.Fatalf("key-events export status=%d body=%s", exportResp.Code, exportResp.Body.String())
	}
	exportBody := exportResp.Body.String()
	if !strings.Contains(exportBody, "gpt-5-viewer") || !strings.Contains(exportBody, "Viewer Key") || strings.Contains(exportBody, "claude-secret-other") {
		t.Fatalf("key-events export leaked other key data or missed key alias: %s", exportBody)
	}
}

func TestAPIKeyViewerCredentialsAndLiveQuotaAreReadOnlyAndSanitized(t *testing.T) {
	db := openAPITestDatabase(t)
	now := time.Now().UTC().Truncate(time.Second)
	if err := repository.SyncCPAAPIKeys(db, []string{"sk-viewer123456"}, now); err != nil {
		t.Fatalf("seed API key: %v", err)
	}
	keys, err := repository.ListActiveCPAAPIKeys(db)
	if err != nil || len(keys) != 1 {
		t.Fatalf("list API keys: %v", err)
	}
	credFile := "codex-alice@example.com.json"
	credPath := "/secret/path/codex-alice@example.com.json"
	credNote := "private-note-123"
	cred := entities.UsageIdentity{
		Name:         "alice@example.com",
		AuthType:     entities.UsageIdentityAuthTypeCredential,
		AuthTypeName: "oauth",
		Identity:     "auth-codex-1",
		Type:         "codex",
		Provider:     "codex",
		FileName:     &credFile,
		FilePath:     &credPath,
		Note:         &credNote,
	}
	aiProvider := entities.UsageIdentity{
		Name:         "openai-provider",
		AuthType:     entities.UsageIdentityAuthTypeAIProvider,
		AuthTypeName: "apikey",
		Identity:     "provider-openai-1",
		Type:         "openai",
		Provider:     "openai",
	}
	deletedCred := entities.UsageIdentity{
		Name:         "deleted@example.com",
		AuthType:     entities.UsageIdentityAuthTypeCredential,
		AuthTypeName: "oauth",
		Identity:     "auth-codex-deleted",
		Type:         "codex",
		Provider:     "codex",
		IsDeleted:    true,
	}
	if err := db.Create(&cred).Error; err != nil {
		t.Fatalf("seed credential: %v", err)
	}
	if err := db.Create(&aiProvider).Error; err != nil {
		t.Fatalf("seed ai provider: %v", err)
	}
	if err := db.Create(&deletedCred).Error; err != nil {
		t.Fatalf("seed deleted credential: %v", err)
	}

	sessions := auth.NewSessionManager(time.Hour)
	viewerToken, _, err := sessions.CreateAPIKeyViewerWithSource(keys[0].ID, auth.SessionSourceStandard)
	if err != nil {
		t.Fatalf("create viewer session: %v", err)
	}
	quotaStub := &keyViewerQuotaStub{}
	config := keeperapi.AuthConfig{Enabled: true, LoginPassword: "secret", SessionTTL: time.Hour}
	router := keeperapi.NewRouter(
		nil,
		nil,
		service.NewUsageService(db, pricing.NewCatalog(nil)),
		nil,
		config,
		keeperapi.NewAuthHandler(config, sessions),
		"",
		keeperapi.OptionalProviders{
			CPAAPIKeys:    service.NewCPAAPIKeyService(db),
			UsageIdentity: service.NewUsageIdentityService(db),
			Quota:         quotaStub,
		},
	)
	viewerCookie := &http.Cookie{Name: standardSessionCookieName, Value: viewerToken}

	// 1. Credentials page returns OAuth credentials only with masked names and no file_name/file_path/note.
	pageResp := serveAPIGet(router, "/api/v1/key-credentials/page?auth_type=2&page=1&page_size=10", viewerCookie)
	if pageResp.Code != http.StatusOK {
		t.Fatalf("key-credentials page status=%d body=%s", pageResp.Code, pageResp.Body.String())
	}
	pageBody := pageResp.Body.String()
	if !strings.Contains(pageBody, "al***ce@e***.com") || strings.Contains(pageBody, "alice@example.com") || strings.Contains(pageBody, "codex-alice") || strings.Contains(pageBody, "private-note-123") || strings.Contains(pageBody, "provider-openai-1") {
		t.Fatalf("key-credentials page returned unexpected or unmasked identities: %s", pageBody)
	}

	// 2. Credential detail works for OAuth credential (masked, no file_name/file_path/note), returns 404 for AI provider.
	detailResp := serveAPIGet(router, "/api/v1/key-credentials/"+jsonNumber(cred.ID), viewerCookie)
	if detailResp.Code != http.StatusOK {
		t.Fatalf("key-credential detail status=%d body=%s", detailResp.Code, detailResp.Body.String())
	}
	detailBody := detailResp.Body.String()
	if !strings.Contains(detailBody, "al***ce@e***.com") || strings.Contains(detailBody, "alice@example.com") || strings.Contains(detailBody, "codex-alice") || strings.Contains(detailBody, "private-note-123") {
		t.Fatalf("key-credential detail leaked raw account info: %s", detailBody)
	}
	providerDetailResp := serveAPIGet(router, "/api/v1/key-credentials/"+jsonNumber(aiProvider.ID), viewerCookie)
	if providerDetailResp.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for AI provider detail on key-credentials, got %d", providerDetailResp.Code)
	}
	deletedDetailResp := serveAPIGet(router, "/api/v1/key-credentials/"+jsonNumber(deletedCred.ID), viewerCookie)
	if deletedDetailResp.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for deleted credential detail on key-credentials, got %d", deletedDetailResp.Code)
	}
	deletedModelsResp := serveAPIGet(router, "/api/v1/key-credentials/"+jsonNumber(deletedCred.ID)+"/models?range=7d", viewerCookie)
	if deletedModelsResp.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for deleted credential models on key-credentials, got %d", deletedModelsResp.Code)
	}

	// 3. Cached quota works and strips file_name, reset credits, Claude reset grants, and upstream responses.
	cacheReq := httptest.NewRequest(http.MethodPost, "/api/v1/key-quota/cache", strings.NewReader(`{"auth_indexes":["auth-codex-1"]}`))
	cacheReq.Header.Set("Content-Type", "application/json")
	cacheReq.Header.Set("X-CPA-Usage-Keeper-Request", "fetch")
	cacheReq.AddCookie(viewerCookie)
	cacheResp := httptest.NewRecorder()
	router.ServeHTTP(cacheResp, cacheReq)
	if cacheResp.Code != http.StatusOK {
		t.Fatalf("key-quota cache status=%d body=%s", cacheResp.Code, cacheResp.Body.String())
	}
	cacheBody := cacheResp.Body.String()
	if strings.Contains(cacheBody, "alice@example.com") || strings.Contains(cacheBody, "file_name") || strings.Contains(cacheBody, "rateLimitResetCreditsAvailableCount") || strings.Contains(cacheBody, "claudeResetGrants") || strings.Contains(cacheBody, "raw-secret") {
		t.Fatalf("key-quota cache leaked file_name/reset/upstream fields: %s", cacheBody)
	}

	// 4. Live quota refresh is allowed for key viewers, but oversized batches and bodies are rejected before dispatch.
	refreshReq := httptest.NewRequest(http.MethodPost, "/api/v1/key-quota/refresh", strings.NewReader(`{"auth_indexes":["auth-codex-1"]}`))
	refreshReq.Header.Set("Content-Type", "application/json")
	refreshReq.Header.Set("X-CPA-Usage-Keeper-Request", "fetch")
	refreshReq.AddCookie(viewerCookie)
	refreshResp := httptest.NewRecorder()
	router.ServeHTTP(refreshResp, refreshReq)
	if refreshResp.Code != http.StatusOK || len(quotaStub.refreshCalls) != 1 {
		t.Fatalf("key-quota refresh status=%d calls=%d body=%s", refreshResp.Code, len(quotaStub.refreshCalls), refreshResp.Body.String())
	}

	tooMany := make([]string, 51)
	for i := range tooMany {
		tooMany[i] = "auth-idx-" + jsonNumber(int64(i))
	}
	tooManyPayload, _ := json.Marshal(map[string][]string{"auth_indexes": tooMany})
	for _, endpoint := range []string{"/api/v1/key-quota/refresh", "/api/v1/key-quota/cache"} {
		overReq := httptest.NewRequest(http.MethodPost, endpoint, strings.NewReader(string(tooManyPayload)))
		overReq.Header.Set("Content-Type", "application/json")
		overReq.Header.Set("X-CPA-Usage-Keeper-Request", "fetch")
		overReq.AddCookie(viewerCookie)
		overResp := httptest.NewRecorder()
		router.ServeHTTP(overResp, overReq)
		if overResp.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for >50 auth_indexes on %s, got %d body=%s", endpoint, overResp.Code, overResp.Body.String())
		}
	}
	if len(quotaStub.refreshCalls) != 1 {
		t.Fatalf("oversized refresh batch must not dispatch to quota provider, calls=%d", len(quotaStub.refreshCalls))
	}

	hugeBody := `{"auth_indexes":["` + strings.Repeat("a", 20*1024) + `"]}`
	hugeReq := httptest.NewRequest(http.MethodPost, "/api/v1/key-quota/refresh", strings.NewReader(hugeBody))
	hugeReq.Header.Set("Content-Type", "application/json")
	hugeReq.Header.Set("X-CPA-Usage-Keeper-Request", "fetch")
	hugeReq.AddCookie(viewerCookie)
	hugeResp := httptest.NewRecorder()
	router.ServeHTTP(hugeResp, hugeReq)
	if hugeResp.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized key-quota refresh body, got %d body=%s", hugeResp.Code, hugeResp.Body.String())
	}
	if len(quotaStub.refreshCalls) != 1 {
		t.Fatalf("oversized body refresh must not dispatch to quota provider, calls=%d", len(quotaStub.refreshCalls))
	}

	// 5. Polling refresh task works and strips file_name, reset credits, grants, and upstream fields.
	taskResp := serveAPIGet(router, "/api/v1/key-quota/refresh/auth-codex-1", viewerCookie)
	if taskResp.Code != http.StatusOK {
		t.Fatalf("key-quota refresh task status=%d body=%s", taskResp.Code, taskResp.Body.String())
	}
	if strings.Contains(taskResp.Body.String(), "alice@example.com") || strings.Contains(taskResp.Body.String(), "file_name") || strings.Contains(taskResp.Body.String(), "rateLimitResetCreditsAvailableCount") || strings.Contains(taskResp.Body.String(), "claudeResetGrants") || strings.Contains(taskResp.Body.String(), "raw-secret") {
		t.Fatalf("key-quota refresh task leaked file_name/reset/upstream fields: %s", taskResp.Body.String())
	}

	// 6. Quota history read works.
	historyResp := serveAPIGet(router, "/api/v1/key-quota/history/auth-codex-1", viewerCookie)
	if historyResp.Code != http.StatusOK {
		t.Fatalf("key-quota history status=%d body=%s", historyResp.Code, historyResp.Body.String())
	}

	// 7. All admin write & sensitive routes stay strictly forbidden (403) for api_key_viewer!
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/v1/usage/api-keys/settings", ""},
		{http.MethodGet, "/api/v1/auth/sessions", ""},
		{http.MethodPatch, "/api/v1/credentials/auth-codex-1/status", `{"disabled":true}`},
		{http.MethodPatch, "/api/v1/credentials/auth-codex-1/priority", `{"priority":5}`},
		{http.MethodDelete, "/api/v1/credentials", `{"names":["codex-alice@example.com.json"]}`},
		{http.MethodPost, "/api/v1/quota/reset", `{"auth_index":"auth-codex-1"}`},
		{http.MethodDelete, "/api/v1/quota/history/auth-codex-1/cycles/1", ""},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		if tc.method != http.MethodGet {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-CPA-Usage-Keeper-Request", "fetch")
		}
		req.AddCookie(viewerCookie)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("viewer %s %s got %d, want 403: %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}

func jsonNumber(v int64) string {
	b, _ := json.Marshal(v)
	return string(b)
}
