package test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	keeperapi "cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
	"cpa-usage-keeper/internal/timeutil"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func sessionAPISetup(t *testing.T) (*gin.Engine, *gorm.DB, string) {
	t.Helper()
	db, err := repository.OpenDatabase(config.Config{SQLitePath: filepath.Join(t.TempDir(), "sessions.db")})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	t.Cleanup(func() { sqlDB.Close() })
	key := entities.CPAAPIKey{APIKey: "sk-private-session-caller", DisplayKey: "sk-***caller", KeyAlias: "Session caller"}
	if err = db.Create(&key).Error; err != nil {
		t.Fatal(err)
	}
	keys := &authCPAAPIKeyStub{row: key}
	usage := service.NewUsageService(db, pricing.NewCatalog(pricing.EmptySnapshot()))
	router := keeperapi.NewRouter(nil, nil, usage, nil, keeperapi.AuthConfig{}, nil, "", keeperapi.OptionalProviders{CPAAPIKeys: keys, UsageIdentity: usageIdentitiesStub{items: []entities.UsageIdentity{
		{Identity: "identity-1", AuthType: entities.UsageIdentityAuthTypeCredential, Name: "Friendly credential", Type: "claude"},
		{Identity: "retired-antigravity", AuthType: entities.UsageIdentityAuthTypeCredential, Name: "Retired Antigravity", Type: "antigravity", IsDeleted: true},
	}}})
	return router, db, fmt.Sprint(key.ID)
}

func recentSessionTestDay() (time.Time, string) {
	now := timeutil.NormalizeStorageTime(time.Now()).AddDate(0, 0, -5)
	noon := time.Date(now.Year(), now.Month(), now.Day(), 12, 0, 0, 0, now.Location())
	return noon, noon.Format("2006-01-02")
}

func TestUsageSessionsAPIPreservesBrandTypeForDeletedAndOAuthSources(t *testing.T) {
	router, db, keyID := sessionAPISetup(t)
	at, day := recentSessionTestDay()
	root := "root-icons"
	events := []entities.UsageEvent{
		{APIGroupKey: "sk-private-session-caller", SessionID: root, Timestamp: at, AuthType: "oauth", AuthIndex: "retired-antigravity", Provider: "antigravity", Source: "raw@example.com", Model: "gemini-3", TotalTokens: 200, CostUSD: new(0.1), CostAvailable: new(true)},
		{APIGroupKey: "sk-private-session-caller", SessionID: "child-oauth", ParentSessionID: &root, Timestamp: at.Add(time.Minute), AuthType: "oauth", AuthIndex: "unindexed-codex", Provider: "codex", Source: "user@example.com", Model: "gpt-5", TotalTokens: 100, CostUSD: new(0.1), CostAvailable: new(true)},
	}
	if err := db.Create(&events).Error; err != nil {
		t.Fatal(err)
	}
	resp := serveAPIGet(router, fmt.Sprintf("/api/v1/usage/sessions?range=custom&unit=day&start=%s&end=%s&api_key_id=%s", day, day, keyID))
	if resp.Code != 200 {
		t.Fatalf("%d: %s", resp.Code, resp.Body.String())
	}
	var payload struct {
		Sessions []struct {
			Sources []struct {
				Source     string `json:"source"`
				SourceType string `json:"source_type"`
			} `json:"sources"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	sources := payload.Sessions[0].Sources
	if len(sources) != 2 || sources[0].Source != "Retired Antigravity" || sources[0].SourceType != "antigravity" || sources[1].Source != "user@example.com" || sources[1].SourceType != "codex" {
		t.Fatalf("expected historical/oauth brand types preserved, got %+v", sources)
	}
}

func TestUsageSessionsAPICompleteRowsAndContinuation(t *testing.T) {
	router, db, keyID := sessionAPISetup(t)
	at, day := recentSessionTestDay()
	var events []entities.UsageEvent
	for i := 0; i < 23; i++ {
		events = append(events, entities.UsageEvent{APIGroupKey: "sk-private-session-caller", SessionID: fmt.Sprintf("root-%02d", i), Timestamp: at.Add(time.Duration(i) * time.Second), AuthType: "oauth", AuthIndex: "identity-1", Source: "raw-source-secret", UserAgent: new("pi/1.0"), Model: "gpt-5", TotalTokens: 10, LatencyMS: 100, TTFTMS: new(int64(20)), CostUSD: new(0.25), CostAvailable: new(true)})
	}
	root := "root-22"
	events = append(events, entities.UsageEvent{APIGroupKey: "sk-private-session-caller", SessionID: "child", ParentSessionID: &root, Timestamp: at.Add(48 * time.Hour), AuthType: "apikey", AuthIndex: "deleted-identity", Provider: "Deleted provider", Source: "sk-hidden-provider-secret", UserAgent: new("claude-cli/2"), Model: "claude-sonnet", TotalTokens: 90, CostUSD: new(0.0), CostAvailable: new(false)})
	if err := db.Create(&events).Error; err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/api/v1/usage/sessions?range=custom&unit=day&start=%s&end=%s&api_key_id=%s", day, day, keyID)
	first := serveAPIGet(router, path)
	if first.Code != 200 {
		t.Fatalf("%d: %s", first.Code, first.Body.String())
	}
	body := first.Body.String()
	for _, secret := range []string{"sk-private-session-caller", "raw-source-secret", "sk-hidden-provider-secret", "user_agent", "isDelete", "api_group_key", "pricing_style"} {
		if strings.Contains(body, secret) {
			t.Fatalf("sensitive/unsupported %s in %s", secret, body)
		}
	}
	var page struct {
		Sessions   []map[string]json.RawMessage `json:"sessions"`
		TotalCount int64                        `json:"total_count"`
		HasMore    bool                         `json:"has_more"`
		NextCursor string                       `json:"next_cursor"`
		DataTime   string                       `json:"data_time"`
	}
	if err := json.Unmarshal(first.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	t.Logf("full first session HTTP response: %d bytes, %d roots, %d rows", first.Body.Len(), page.TotalCount, len(page.Sessions))
	if len(page.Sessions) != 10 || page.TotalCount != 23 || !page.HasMore || page.DataTime == "" {
		t.Fatalf("page=%s", body)
	}
	var row struct {
		Root   string `json:"root_session_id"`
		APIKey string `json:"api_key"`
		Client struct {
			ID string `json:"id"`
		} `json:"client"`
		Count  int `json:"total_count"`
		Tokens struct {
			Total int `json:"total_tokens"`
		} `json:"tokens"`
		KnownCost float64 `json:"known_cost_usd"`
		Unpriced  int     `json:"unpriced_count"`
		Sources   []struct {
			Source string `json:"source"`
		} `json:"sources"`
		Models []struct {
			Model string `json:"model"`
		} `json:"models"`
	}
	if err := json.Unmarshal(mustJSON(t, page.Sessions[0]), &row); err != nil {
		t.Fatal(err)
	}
	if row.Root != "root-22" || row.Client.ID != "pi" || row.APIKey != "Session caller" || row.Count != 2 || row.Tokens.Total != 100 || math.Abs(row.KnownCost-0.25) > 1e-9 || row.Unpriced != 1 || len(row.Models) != 2 || len(row.Sources) != 2 || row.Sources[0].Source != "Deleted provider" {
		t.Fatalf("row=%+v", row)
	}
	decoded, err := base64.RawURLEncoding.DecodeString(page.NextCursor)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(decoded), "sk-") {
		t.Fatalf("cursor leaks key: %s", decoded)
	}
	late := events[0]
	late.ID = 0
	late.SessionID = "late-root"
	// 迟到的旧请求会落在续页游标之后，只有首批的事件 ID 上界能将其排除。
	late.Timestamp = at.Add(-time.Minute)
	if err = db.Create(&late).Error; err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	batches := []int{}
	for {
		batches = append(batches, len(page.Sessions))
		for _, raw := range page.Sessions {
			var root string
			json.Unmarshal(raw["root_session_id"], &root)
			if seen[root] {
				t.Fatalf("duplicate %s", root)
			}
			seen[root] = true
		}
		if !page.HasMore {
			break
		}
		response := serveAPIGet(router, path+"&cursor="+url.QueryEscape(page.NextCursor))
		if response.Code != 200 {
			t.Fatalf("continuation=%s", response.Body.String())
		}
		json.Unmarshal(response.Body.Bytes(), &page)
	}
	if len(seen) != 23 || seen["late-root"] || fmt.Sprint(batches) != "[10 10 3]" {
		t.Fatalf("seen=%v batches=%v", seen, batches)
	}
	changed := serveAPIGet(router, strings.Replace(path, "api_key_id="+keyID, "api_key_id=99", 1)+"&cursor="+url.QueryEscape(extractFirstCursor(t, first.Body.Bytes())))
	if changed.Code != 400 {
		t.Fatalf("changed scope status=%d", changed.Code)
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	value, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return value
}
func extractFirstCursor(t *testing.T, value []byte) string {
	t.Helper()
	var p struct {
		Cursor string `json:"next_cursor"`
	}
	if err := json.Unmarshal(value, &p); err != nil {
		t.Fatal(err)
	}
	return p.Cursor
}

func TestUsageSessionsAPIBoundariesAndErrors(t *testing.T) {
	router, db, _ := sessionAPISetup(t)
	for _, query := range []string{"cursor=invalid", "api_key_id=-1", "range=custom&start=bad&end=bad", "model=gpt-5", "cursor=" + base64.RawURLEncoding.EncodeToString([]byte(`{}`))} {
		resp := serveAPIGet(router, "/api/v1/usage/sessions?"+query)
		if resp.Code != 400 {
			t.Fatalf("%s => %d %s", query, resp.Code, resp.Body.String())
		}
	}
	if resp := serveAPIGet(router, "/api/v1/usage/sessions?range=24h&api_key_id=999"); resp.Code != 500 {
		t.Fatalf("missing selected key must not widen query: %d", resp.Code)
	}
	if err := db.Create(&entities.UsageEvent{APIGroupKey: "a", SessionID: "invalid-cost", Timestamp: time.Now(), CostUSD: nil, CostAvailable: new(true)}).Error; err != nil {
		t.Fatal(err)
	}
	if resp := serveAPIGet(router, "/api/v1/usage/sessions?range=24h"); resp.Code != 500 {
		t.Fatalf("invalid cost => %d %s", resp.Code, resp.Body.String())
	}
	cfg := keeperapi.AuthConfig{Enabled: true, LoginPassword: "test-password", SessionTTL: time.Hour}
	protected := keeperapi.NewRouter(nil, nil, nil, nil, cfg, keeperapi.NewAuthHandler(cfg, auth.NewSessionManager(time.Hour)), "")
	if resp := serveAPIGet(protected, "/api/v1/usage/sessions"); resp.Code != 401 {
		t.Fatalf("unauthenticated=%d", resp.Code)
	}
}
