package test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	. "cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/service"
)

// Only the pool estimate read is implemented; any other quota call panics.
type poolUsageStub struct {
	QuotaProvider
	requests []quota.PoolEstimateRequest
	err      error
}

func (s *poolUsageStub) PoolEstimate(_ context.Context, request quota.PoolEstimateRequest) (quota.PoolEstimateResponse, error) {
	s.requests = append(s.requests, request)
	return quota.PoolEstimateResponse{Keys: []quota.PoolKeyLabel{{ID: "key-7", Label: "Alice"}}, Credentials: []quota.PoolEstimateCredential{}}, s.err
}

func poolUsageRouter(t *testing.T, stub *poolUsageStub, gate *service.CostReadGate) (http.Handler, string, string) {
	t.Helper()
	sessions := auth.NewSessionManager(time.Hour)
	viewer, _, err := sessions.CreateAPIKeyViewer(42)
	if err != nil {
		t.Fatal(err)
	}
	admin, _, err := sessions.Create()
	if err != nil {
		t.Fatal(err)
	}
	keys := &quotaViewerKeys{keyViewerQuotaKeyStub: keyViewerQuotaKeyStub{row: entities.CPAAPIKey{ID: 42, APIKey: "private-teammate-key"}}}
	config := AuthConfig{Enabled: true, APIKeyViewerQuotaEnabled: true}
	providers := OptionalProviders{CPAAPIKeys: keys, Quota: stub, CostReadGate: gate}
	return NewRouter(nil, nil, nil, nil, config, NewAuthHandler(config, sessions), "", providers), viewer, admin
}

func poolUsageGet(router http.Handler, target, token string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	router.ServeHTTP(response, viewerQuotaRequest("GET", target, token))
	return response
}

func TestQuotaPoolEstimateIsAdminOnly(t *testing.T) {
	stub := &poolUsageStub{}
	router, viewer, admin := poolUsageRouter(t, stub, nil)
	target := "/api/v1/quota/pool/estimate?auth_index=claude-a&auth_index=codex-b&days=14"

	response := poolUsageGet(router, target, admin)
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") == "" {
		t.Fatalf("admin status=%d headers=%v body=%s", response.Code, response.Header(), response.Body.String())
	}
	if len(stub.requests) != 1 || !reflect.DeepEqual(stub.requests[0].AuthIndexes, []string{"claude-a", "codex-b"}) || stub.requests[0].Days != 14 {
		t.Fatalf("requests = %+v", stub.requests)
	}
	// The viewer flag is on; teammate sessions still must not read attribution.
	if response := poolUsageGet(router, target, viewer); response.Code != http.StatusForbidden && response.Code != http.StatusUnauthorized {
		t.Fatalf("viewer status=%d", response.Code)
	}
	for _, token := range []string{"", "invalid-token"} {
		if response := poolUsageGet(router, target, token); response.Code != http.StatusUnauthorized && response.Code != http.StatusForbidden {
			t.Fatalf("anonymous status=%d", response.Code)
		}
	}
	if len(stub.requests) != 1 {
		t.Fatalf("non-admin sessions reached the reader: %+v", stub.requests)
	}
	if response := poolUsageGet(router, "/api/v1/quota/pool/estimate?auth_index=a&days=x", admin); response.Code != http.StatusBadRequest {
		t.Fatalf("invalid days status=%d", response.Code)
	}
	stub.err = quota.ErrValidation
	if response := poolUsageGet(router, "/api/v1/quota/pool/estimate", admin); response.Code != http.StatusBadRequest {
		t.Fatalf("validation status=%d", response.Code)
	}
}

func TestQuotaPoolEstimateWaitsForCostRecalculation(t *testing.T) {
	stub := &poolUsageStub{}
	gate := service.NewCostReadGate()
	router, _, admin := poolUsageRouter(t, stub, gate)
	resume, err := gate.BlockAndDrain(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	response := poolUsageGet(router, "/api/v1/quota/pool/estimate?auth_index=claude-a", admin)
	if response.Code != http.StatusServiceUnavailable || len(stub.requests) != 0 {
		t.Fatalf("blocked status=%d reads=%d body=%s", response.Code, len(stub.requests), response.Body.String())
	}
	resume()
	if response := poolUsageGet(router, "/api/v1/quota/pool/estimate?auth_index=claude-a", admin); response.Code != http.StatusOK {
		t.Fatalf("resumed status=%d", response.Code)
	}
}
