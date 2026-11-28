package test

import (
	"net/http/httptest"
	"strings"
	"testing"

	"cpa-usage-keeper/internal/ranking"
	"cpa-usage-keeper/internal/repository"
)

func TestRankingSwitchPreservesSeatWithoutStartingWorker(t *testing.T) {
	cfg := testAppConfig(t)
	cfg.RankingEnabled = true
	app := newInitializedApp(t, cfg)
	if app.Ranking == nil {
		t.Fatal("enabled ranking worker missing")
	}
	for _, path := range []string{"/api/v1/auth/session", "/api/v1/status", "/api/v1/ranking/status"} {
		res := httptest.NewRecorder()
		app.Router.ServeHTTP(res, httptest.NewRequest("GET", path, nil))
		if res.Code != 200 {
			t.Fatal(path, res.Code)
		}
		if path != "/api/v1/ranking/status" && !strings.Contains(res.Body.String(), `"ranking_enabled":true`) {
			t.Fatal("capability missing", path)
		}
	}
	ctx := t.Context()
	if _, found, err := repository.GetAppSetting(ctx, app.DB, "ranking.client"); err != nil || found {
		t.Fatal("read-only browsing generated credential", err)
	}
	if err := ranking.NewSettings(app.DB).SaveClient(ctx, ranking.ClientState{Status: "active", WriterSecret: "saved-writer"}); err != nil {
		t.Fatal(err)
	}
	if err := app.Close(); err != nil {
		t.Fatal(err)
	}
	cfg.RankingEnabled = false
	app = newInitializedApp(t, cfg)
	if app.Ranking != nil {
		t.Fatal("disabled switch installed a background network worker")
	}
	for _, path := range []string{"/api/v1/auth/session", "/api/v1/status"} {
		res := httptest.NewRecorder()
		app.Router.ServeHTTP(res, httptest.NewRequest("GET", path, nil))
		if res.Code != 200 || !strings.Contains(res.Body.String(), `"ranking_enabled":false`) {
			t.Fatal(path, res.Code, res.Body.String())
		}
	}
	for method, paths := range map[string][]string{"GET": {"status", "leaderboards/overall/today", "avatars/catalog", "avatars/images/001.webp"}, "POST": {"register/start", "register/complete", "register/cancel", "sync", "withdraw"}} {
		for _, path := range paths {
			res := httptest.NewRecorder()
			req := httptest.NewRequest(method, "/api/v1/ranking/"+path, nil)
			req.Header.Set("X-CPA-Usage-Keeper-Request", "fetch")
			app.Router.ServeHTTP(res, req)
			if res.Code != 404 {
				t.Fatal(path, res.Code)
			}
		}
	}
	state, err := ranking.NewSettings(app.DB).LoadClient(ctx)
	if err != nil || state.Status != "active" || state.WriterSecret != "saved-writer" {
		t.Fatal("disabling withdrew or modified the seat", err)
	}
}
