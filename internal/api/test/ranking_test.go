package test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/ranking"
	"cpa-usage-keeper/internal/service"
	"github.com/sirupsen/logrus"
)

func TestRankingAPIRolesAndRevocation(t *testing.T) {
	db := openAPITestDatabase(t)
	if err := db.Create(&entities.CPAAPIKey{ID: 42, APIKey: "native"}).Error; err != nil {
		t.Fatal(err)
	}
	sessions := auth.NewSessionManager(time.Hour)
	at, _, err := sessions.Create()
	if err != nil {
		t.Fatal(err)
	}
	vt, _, err := sessions.CreateAPIKeyViewer(42)
	if err != nil {
		t.Fatal(err)
	}
	admin, viewer := &http.Cookie{Name: standardSessionCookieName, Value: at}, &http.Cookie{Name: standardSessionCookieName, Value: vt}
	const secret = "private-ranking-test-credential"
	const board = `{"entries":[{"client_id":"55"}]}`
	const insights = `{"granularity":"day","series":[{"model":"today-only"}]}`
	const insightsPath = "/insights/models?granularity=day"
	var boardCalls, dayCalls, weekCalls atomic.Int32
	var logs bytes.Buffer
	old := logrus.StandardLogger().Out
	logrus.SetOutput(&logs)
	t.Cleanup(func() { logrus.SetOutput(old) })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/insights/models":
			if r.Header.Get("Authorization") != "" || r.URL.Query().Get("top") != "all" {
				t.Error("expected anonymous full model series")
			}
			if r.URL.Query().Get("granularity") == "week" {
				weekCalls.Add(1)
				w.Header().Set("Retry-After", "60")
				w.WriteHeader(http.StatusServiceUnavailable)
				io.WriteString(w, `{"error":{"code":"insights_busy"}}`)
				return
			}
			w.Header().Set("ETag", `W/"day"`)
			if dayCalls.Add(1) > 1 {
				if r.Header.Get("If-None-Match") != `W/"day"` {
					t.Error("missing insights validator")
				}
				w.WriteHeader(http.StatusNotModified)
				return
			}
			io.WriteString(w, insights)
		case "/v1/leaderboards/usage/week":
			boardCalls.Add(1)
			io.WriteString(w, board)
		case "/v1/leaderboards/cost/today":
			io.WriteString(w, `{"board":"cost","period":"today","entries":[{"client_id":"55","metric":"89.10"}]}`)
		case "/v1/leaderboards/cache/week":
			w.WriteHeader(503)
			io.WriteString(w, `{"error":{"code":"leaderboard_unavailable"}}`)
		case "/avatars/catalog.json":
			w.Header().Set("ETag", `"catalog"`)
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"avatars":[{"path":"images/001.webp"}]}`)
		case "/avatars/images/001.webp":
			w.Header().Set("ETag", `"image"`)
			w.Header().Set("Content-Type", "image/webp")
			w.Header().Set("Cache-Control", "public, max-age=3600")
			if r.Header.Get("If-None-Match") == `"image"` {
				w.WriteHeader(304)
				return
			}
			io.WriteString(w, "test-webp")
		case "/v1/clients/withdraw":
			w.WriteHeader(204)
		default:
			t.Error("unexpected upstream path", r.URL.Path)
		}
	}))
	defer srv.Close()
	ctx := t.Context()
	now := time.Now()
	p := ranking.NewService(db, nil, ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return now }})
	if err := ranking.NewSettings(db).SaveClient(ctx, ranking.ClientState{WriterSecret: secret, Status: "active", Seat: ranking.Seat{ClientID: "777"}}); err != nil {
		t.Fatal(err)
	}
	cfg := api.AuthConfig{Enabled: true, RankingEnabled: true}
	router := api.NewRouter(nil, nil, nil, nil, cfg, api.NewAuthHandler(cfg, sessions), "", api.OptionalProviders{Ranking: p, CPAAPIKeys: service.NewCPAAPIKeyService(db), Status: api.StatusRouteConfig{RankingEnabled: true}})
	const root = "/api/v1/ranking"
	for _, cookies := range [][]*http.Cookie{nil, {viewer}, {admin}} {
		res := serveAPIGet(router, "/api/v1/auth/session", cookies...)
		if res.Code != 200 || !strings.Contains(res.Body.String(), `"ranking_enabled":true`) {
			t.Fatal(res.Code, res.Body.String())
		}
		if len(cookies) == 0 {
			if serveAPIGet(router, root+insightsPath).Code != 401 {
				t.Fatal("anonymous insights access")
			}
			if serveAPIGet(router, root+"/leaderboards/usage/week").Code != 401 {
				t.Fatal("anonymous board access")
			}
			continue
		}
		if r := serveAPIGet(router, root+insightsPath, cookies...); r.Code != 200 || r.Body.String() != insights || dayCalls.Load() != 1 {
			t.Fatal("shared insights snapshot", r.Code, r.Body.String())
		}
		res = serveAPIGet(router, root+"/leaderboards/usage/week", cookies...)
		if res.Code != 200 || res.Body.String() != board {
			t.Fatal("nonpublic board data", res.Code, res.Body.String())
		}
		if costRes := serveAPIGet(router, root+"/leaderboards/cost/today", cookies...); costRes.Code != 200 || !strings.Contains(costRes.Body.String(), `"board":"cost"`) {
			t.Fatal("cost board proxy failed", costRes.Code, costRes.Body.String())
		}
		res = serveAPIGet(router, root+"/avatars/catalog", cookies...)
		if res.Code != 200 || res.Header().Get("ETag") != `"catalog"` {
			t.Fatal("catalog", res.Code)
		}
		res = serveAPIGet(router, root+"/avatars/images/001.webp", cookies...)
		if res.Code != 200 || res.Header().Get("Cache-Control") != "public, max-age=3600" || res.Header().Get("Content-Type") != "image/webp" {
			t.Fatal("image headers", res.Header())
		}
	}
	now = now.Add(4 * time.Second)
	if res := serveAPIGet(router, root+"/leaderboards/usage/week?refresh=1", viewer); res.Code != 200 || boardCalls.Load() != 2 {
		t.Fatal("manual refresh did not bypass the shared cache", res.Code, boardCalls.Load())
	}
	if r := serveAPIGet(router, root+insightsPath+"&refresh=1", viewer); r.Code != 200 || r.Body.String() != insights || dayCalls.Load() != 2 {
		t.Fatal("failed to revalidate insights", r.Code, r.Body.String())
	}
	if r := serveAPIGet(router, root+"/insights/models?granularity=month", viewer); r.Code != 400 {
		t.Fatal("unsupported insights granularity", r.Code)
	}
	for _, remaining := range []string{"60", "56"} {
		r := serveAPIGet(router, root+"/insights/models?granularity=week&refresh=1", viewer)
		if r.Code != 503 || r.Header().Get("Retry-After") != remaining || weekCalls.Load() != 1 {
			t.Fatal("weekly backoff", r.Code, r.Header())
		}
		now = now.Add(4 * time.Second)
	}
	for path, etag := range map[string]string{insightsPath: `W/"day"`, "/avatars/catalog": `"catalog"`, "/avatars/images/001.webp": `"image"`} {
		req := httptest.NewRequest("GET", root+path, nil)
		req.Header.Set("If-None-Match", etag)
		req.AddCookie(viewer)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != 304 || res.Body.Len() != 0 {
			t.Fatal("conditional get", res.Code)
		}
	}
	res := serveAPIGet(router, root+"/leaderboards/cache/week", viewer)
	if res.Code != 503 || !strings.Contains(res.Body.String(), `"code":"leaderboard_unavailable"`) {
		t.Fatal(res.Code, res.Body.String())
	}
	if invalidRes := serveAPIGet(router, root+"/leaderboards/overall/today", viewer); invalidRes.Code != 400 || !strings.Contains(invalidRes.Body.String(), `"code":"invalid_request"`) {
		t.Fatal("removed overall board accepted", invalidRes.Code, invalidRes.Body.String())
	}
	if serveAPIGet(router, root+"/status", viewer).Code != 403 {
		t.Fatal("viewer read management status")
	}
	for _, path := range []string{"/register/start", "/register/complete", "/register/cancel", "/sync", "/withdraw"} {
		res := serveCredentialMutation(router, "POST", root+path, `{"confirm":true}`, viewer)
		if res.Code != 403 {
			t.Errorf("viewer %s: %d", path, res.Code)
		}
	}
	res = serveAPIGet(router, root+"/status", admin)
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"client_id":"777"`) || strings.Contains(res.Body.String(), "writer_secret") || strings.Contains(res.Body.String(), secret) {
		t.Fatal("status redaction")
	}
	if res := serveCredentialMutation(router, "POST", root+"/withdraw", `{"confirm":false}`, admin); res.Code != 400 {
		t.Fatal("unconfirmed withdrawal")
	}
	if res := serveCredentialMutation(router, "POST", root+"/withdraw", `{"confirm":true}`, admin); res.Code != 204 {
		t.Fatal("admin withdrawal failed", res.Code)
	}
	if err := db.Model(&entities.CPAAPIKey{}).Where("id = ?", 42).Update("is_deleted", true).Error; err != nil {
		t.Fatal(err)
	}
	if serveAPIGet(router, root+"/leaderboards/usage/week", viewer).Code != 401 || sessions.Validate(vt) {
		t.Fatal("revoked key could read cached board")
	}
	if strings.Contains(logs.String(), secret) {
		t.Fatal("credential logged")
	}
}

func TestRankingAPIRegistrationResponses(t *testing.T) {
	db := openAPITestDatabase(t)
	var completed bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/clients/register/start":
			var body map[string]string
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode start body: %v", err)
			}
			if _, ok := body["return_to"]; ok {
				t.Error("start body included return_to")
			}
			io.WriteString(w, `{"request_id":"req","authorize_url":"https://ranking.example/auth"}`)
		case "/v1/clients/withdraw":
			w.WriteHeader(http.StatusUnauthorized)
			io.WriteString(w, `{"error":{"code":"invalid_credential"}}`)
		case "/v1/clients/register/complete":
			if !completed {
				w.Header().Set("Retry-After", "3")
				w.WriteHeader(202)
				completed = true
			} else {
				w.WriteHeader(201)
				io.WriteString(w, `{"client_id":"42","display_name":"Alice","avatar_id":"1"}`)
			}
		}
	}))
	defer srv.Close()
	p := ranking.NewService(db, nil, ranking.Options{BaseURL: srv.URL})
	router := api.NewRouter(nil, nil, nil, nil, api.AuthConfig{RankingEnabled: true}, nil, "", api.OptionalProviders{Ranking: p, Status: api.StatusRouteConfig{RankingEnabled: true}})
	for _, path := range []string{"/api/v1/status", "/api/v1/auth/session"} {
		res := serveAPIGet(router, path)
		if res.Code != 200 || !strings.Contains(res.Body.String(), `"ranking_enabled":true`) {
			t.Fatal(path, res.Code)
		}
	}
	post := func(path, body string) *httptest.ResponseRecorder {
		return serveCredentialMutation(router, "POST", "/api/v1/ranking/"+path, body)
	}
	start := func() {
		t.Helper()
		res := post("register/start", "{}")
		var out ranking.Authorization
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &out) != nil || out.AuthorizeURL == "" || out.ExpiresAt.IsZero() {
			t.Fatal("bad start response", res.Code)
		}
	}
	start()
	if res := post("register/cancel", ""); res.Code != 204 {
		t.Fatal("cancel", res.Code)
	}
	start()
	res := post("register/complete", "")
	if res.Code != 202 || res.Header().Get("Retry-After") != "3" || !strings.Contains(res.Body.String(), `"retry_after_seconds":3`) {
		t.Fatal(res.Code, res.Body.String())
	}
	res = post("register/complete", "")
	if res.Code != 201 || res.Body.String() != `{"status":"active"}` {
		t.Fatal(res.Code, res.Body.String())
	}
	if res := post("sync", ""); res.Code != 202 {
		t.Fatal("sync", res.Code)
	}
	if res := post("withdraw", `{"confirm":true}`); res.Code != http.StatusBadGateway || res.Body.String() != `{"error":{"code":"invalid_credential"}}` {
		t.Fatalf("unexpected ranking credential error: %d %s", res.Code, res.Body.String())
	}
}
