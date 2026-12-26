package test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	keeperapi "cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/wrapped"
)

type wrappedStub struct {
	year int
	err  error
}

func (s *wrappedStub) Summary(_ context.Context, year int) (wrapped.Summary, error) {
	s.year = year
	return wrapped.Summary{Year: year, Days: 3}, s.err
}

func TestWrappedRoutesServeAdministratorsOnly(t *testing.T) {
	provider := &wrappedStub{}
	config := keeperapi.AuthConfig{Enabled: true, LoginPassword: "secret", SessionTTL: time.Hour}
	sessions := auth.NewSessionManager(time.Hour)
	adminToken, _, err := sessions.Create()
	if err != nil {
		t.Fatal(err)
	}
	viewerToken, _, err := sessions.CreateAPIKeyViewerWithSource(42, auth.SessionSourceStandard)
	if err != nil {
		t.Fatal(err)
	}
	router := keeperapi.NewRouter(nil, nil, nil, nil, config, keeperapi.NewAuthHandler(config, sessions), "", keeperapi.OptionalProviders{
		Wrapped: provider, CPAAPIKeys: &authCPAAPIKeyStub{row: entities.CPAAPIKey{ID: 42, APIKey: "sk-viewer", DisplayKey: "sk-...viewer"}},
	})
	admin := &http.Cookie{Name: standardSessionCookieName, Value: adminToken}
	viewer := &http.Cookie{Name: standardSessionCookieName, Value: viewerToken}

	const path = "/api/v1/usage/wrapped"
	if got := serveAPIGet(router, path+"?year=2026", viewer).Code; got != http.StatusForbidden {
		t.Fatalf("viewer status = %d", got)
	}
	for _, query := range []string{"", "?year=", "?year=abc", "?year=26"} {
		if got := serveAPIGet(router, path+query, admin).Code; got != http.StatusBadRequest {
			t.Fatalf("query %q status = %d", query, got)
		}
	}
	if provider.year != 0 {
		t.Fatal("rejected requests must not reach the provider")
	}
	response := serveAPIGet(router, path+"?year=2026", admin)
	var body struct{ Year, Days int }
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != http.StatusOK || body.Year != 2026 || body.Days != 3 {
		t.Fatalf("admin response = %d %s", response.Code, response.Body.String())
	}
	provider.err = errors.New("database path /secret.db")
	if response := serveAPIGet(router, path+"?year=2026", admin); response.Code != http.StatusInternalServerError || response.Body.String() != `{"error":"internal server error"}` {
		t.Fatalf("failure response = %d %s", response.Code, response.Body.String())
	}
}
