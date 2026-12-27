package test

import (
	"context"
	"errors"
	"net/http"
	"strings"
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

func (s *wrappedStub) Highlights(_ context.Context, year int) (wrapped.Highlights, error) {
	s.year = year
	return wrapped.Highlights{Since: "2026-05-01"}, s.err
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

	for path, want := range map[string]string{"/api/v1/usage/wrapped": `"year":2026`, "/api/v1/usage/wrapped/highlights": `"since":"2026-05-01"`} {
		provider.year, provider.err = 0, nil
		if got := serveAPIGet(router, path+"?year=2026", viewer).Code; got != http.StatusForbidden {
			t.Fatalf("%s viewer status = %d", path, got)
		}
		for _, query := range []string{"", "?year=", "?year=abc", "?year=26"} {
			if got := serveAPIGet(router, path+query, admin).Code; got != http.StatusBadRequest {
				t.Fatalf("%s%s status = %d", path, query, got)
			}
		}
		if provider.year != 0 {
			t.Fatalf("%s: rejected requests must not reach the provider", path)
		}
		if response := serveAPIGet(router, path+"?year=2026", admin); response.Code != http.StatusOK || provider.year != 2026 || !strings.Contains(response.Body.String(), want) {
			t.Fatalf("%s response = %d %s", path, response.Code, response.Body.String())
		}
		provider.err = errors.New("database path /secret.db")
		if response := serveAPIGet(router, path+"?year=2026", admin); response.Code != http.StatusInternalServerError || response.Body.String() != `{"error":"internal server error"}` {
			t.Fatalf("%s failure = %d %s", path, response.Code, response.Body.String())
		}
	}
}
