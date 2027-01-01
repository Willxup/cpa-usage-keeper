package test

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	_ "unsafe"

	api "cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
	servicedto "cpa-usage-keeper/internal/service/dto"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
)

type liveTestFrame struct {
	kind string
	data map[string]any
}

func readLiveTestFrame(t *testing.T, reader *bufio.Reader) liveTestFrame {
	t.Helper()
	frame := liveTestFrame{}
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("read live frame: %v", err)
		}
		line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
		if line == "" {
			if frame.kind != "" {
				return frame
			}
			continue
		}
		switch {
		case strings.HasPrefix(line, "event: "):
			frame.kind = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "id:"):
			t.Fatalf("unexpected SSE transport id: %s", line)
		case strings.HasPrefix(line, "data: "):
			if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &frame.data); err != nil {
				t.Fatalf("decode live data: %v", err)
			}
		}
	}
}

func liveTestReadKind(t *testing.T, reader *bufio.Reader, kind string) liveTestFrame {
	t.Helper()
	for i := 0; i < 20; i++ {
		frame := readLiveTestFrame(t, reader)
		if frame.kind == "snapshot" && kind != "snapshot" {
			t.Fatal("unexpected snapshot after connection initialized")
		}
		if frame.kind == kind {
			return frame
		}
		if frame.kind == "reset" {
			t.Fatalf("unexpected reset: %+v", frame.data)
		}
	}
	t.Fatalf("did not receive %s", kind)
	return liveTestFrame{}
}

func liveTestInsert(t *testing.T, db *gorm.DB, events []entities.UsageEvent) []entities.UsageEvent {
	t.Helper()
	for i := range events {
		events[i].CostUSD = new(1.25)
		events[i].CostAvailable = new(true)
	}
	if _, _, err := repository.InsertUsageEvents(db, events); err != nil {
		t.Fatalf("insert events: %v", err)
	}
	return events
}

func liveTestConnect(t *testing.T, client *http.Client, target string, headers http.Header) (*http.Response, *bufio.Reader) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, target, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header = headers
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("connect live: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("live status: %d", resp.StatusCode)
	}
	if !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") || resp.Header.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("unexpected stream headers: %v", resp.Header)
	}
	return resp, bufio.NewReader(resp.Body)
}

func TestUsageEventsLiveSnapshotReconnectAndCostGate(t *testing.T) {
	db := openAPITestDatabase(t)
	now := time.Now()
	seed := liveTestInsert(t, db, []entities.UsageEvent{
		{ID: 9007199254740993, Timestamp: now.Add(-time.Minute), Model: "match", RequestID: "same"},
		{Timestamp: now.Add(-time.Minute), Model: "match", RequestID: "same", UserAgent: new("test-client/1.0")},
		{Timestamp: now.Add(-time.Minute), Model: "other"},
	})
	notifier := service.NewUsageEventsNotifier()
	gate := service.NewCostReadGate()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	server := httptest.NewServer(api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, CostReadGate: gate}))
	defer server.Close()
	client := &http.Client{Timeout: 10 * time.Second}
	target := server.URL + "/api/v1/usage/events/live?range=24h&page_size=20&model=match"
	resp, reader := liveTestConnect(t, client, target, nil)
	defer resp.Body.Close()
	snap := liveTestReadKind(t, reader, "snapshot")
	rows := snap.data["events"].([]any)
	if len(rows) != 2 || snap.data["total_count"] != float64(2) || rows[0].(map[string]any)["id"] != fmt.Sprint(seed[1].ID) {
		t.Fatalf("unexpected snapshot: %+v", snap.data)
	}
	for _, row := range rows {
		if client, ok := row.(map[string]any)["client"]; !ok || client != nil {
			t.Fatalf("missing and unknown User-Agents should yield a null client: %+v", row)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	resume, err := gate.BlockAndDrain(ctx)
	if err != nil {
		t.Fatalf("idle SSE retained cost permit: %v", err)
	}
	late := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: now.Add(-2 * time.Hour), Model: "match", RequestID: "same", UserAgent: new("pi")}, {Timestamp: now, Model: "other"}})
	notifier.NotifyUsageEventsCommitted(late)
	busy := liveTestReadKind(t, reader, "busy")
	if busy.data["code"] != "costs_busy" {
		t.Fatalf("unexpected busy response: %+v", busy)
	}
	resume()
	appendFrame := liveTestReadKind(t, reader, "append")
	appended := appendFrame.data["events"].([]any)
	if len(appended) != 1 || appended[0].(map[string]any)["id"] != fmt.Sprint(late[0].ID) || appended[0].(map[string]any)["cost_usd"] != 1.25 {
		t.Fatalf("unexpected late append: %+v", appendFrame.data)
	}
	appendedClient, _ := appended[0].(map[string]any)["client"].(map[string]any)
	if appendedClient["id"] != "pi" || appendedClient["name"] != "Pi" {
		t.Fatalf("expected the appended event's own client: %+v", appended[0])
	}
	resp.Body.Close()
	missed := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: now.Add(-3 * time.Hour), Model: "match", RequestID: "same"}})
	notifier.NotifyUsageEventsCommitted(missed)
	reconnected, reconnectedReader := liveTestConnect(t, client, target, nil)
	defer reconnected.Body.Close()
	fresh := liveTestReadKind(t, reconnectedReader, "snapshot")
	found := false
	for _, row := range fresh.data["events"].([]any) {
		found = found || row.(map[string]any)["id"] == fmt.Sprint(missed[0].ID)
	}
	if !found {
		t.Fatalf("reconnect snapshot omitted event committed while disconnected: %+v", fresh.data)
	}
	next := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: now.Add(-4 * time.Hour), Model: "match"}})
	notifier.NotifyUsageEventsCommitted(next)
	frame := liveTestReadKind(t, reconnectedReader, "append")
	if got := frame.data["events"].([]any)[0].(map[string]any)["id"]; got != fmt.Sprint(next[0].ID) {
		t.Fatalf("reconnected append id=%v", got)
	}
}

func TestUsageEventsLiveResolvesCurrentAPIKeyAlias(t *testing.T) {
	db := openAPITestDatabase(t)
	now := time.Now()
	const keyValue = "sk-live-alias-probe"
	if err := repository.SyncCPAAPIKeys(db, []string{keyValue}, now); err != nil {
		t.Fatal(err)
	}
	key, err := repository.FindActiveCPAAPIKeyByValue(db, keyValue)
	if err != nil {
		t.Fatal(err)
	}
	if err := repository.UpdateCPAAPIKeyAlias(db, key.ID, "Before rename"); err != nil {
		t.Fatal(err)
	}
	liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: now.Add(-2 * time.Minute), APIGroupKey: keyValue, Model: "initial"}})
	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	keys := service.NewCPAAPIKeyService(db)
	router := api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, CPAAPIKeys: keys})
	server := httptest.NewServer(router)
	defer server.Close()
	resp, reader := liveTestConnect(t, &http.Client{Timeout: 5 * time.Second}, server.URL+"/api/v1/usage/events/live?range=24h", nil)
	defer resp.Body.Close()
	initial := liveTestReadKind(t, reader, "snapshot").data["events"].([]any)[0].(map[string]any)
	if initial["api_key"] != "Before rename" {
		t.Fatalf("initial snapshot alias: %v", initial["api_key"])
	}
	if err := repository.UpdateCPAAPIKeyAlias(db, key.ID, "After rename"); err != nil {
		t.Fatal(err)
	}
	added := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: now.Add(-time.Minute), APIGroupKey: keyValue, Model: "after-rename"}})
	notifier.NotifyUsageEventsCommitted(added)
	liveRow := liveTestReadKind(t, reader, "append").data["events"].([]any)[0].(map[string]any)
	listed := serveAPIGet(router, "/api/v1/usage/events?range=24h&cursor_mode=true")
	var page struct {
		Events []map[string]any `json:"events"`
	}
	if listed.Code != http.StatusOK || json.Unmarshal(listed.Body.Bytes(), &page) != nil || len(page.Events) != 2 {
		t.Fatalf("HTTP list status=%d body=%s", listed.Code, listed.Body.String())
	}
	for _, row := range page.Events {
		if row["id"] == liveRow["id"] {
			if liveRow["api_key"] != "After rename" || liveRow["api_key"] != row["api_key"] {
				t.Fatalf("new live row alias=%q, HTTP alias=%q", liveRow["api_key"], row["api_key"])
			}
			return
		}
	}
	t.Fatalf("HTTP page did not contain live event id=%v", liveRow["id"])
}

type countingLiveCPAAPIKeyProvider struct {
	service.CPAAPIKeyProvider
	calls   atomic.Int32
	failure error
}

func (p *countingLiveCPAAPIKeyProvider) ListCPAAPIKeys(ctx context.Context) ([]entities.CPAAPIKey, error) {
	p.calls.Add(1)
	if p.failure != nil {
		return nil, p.failure
	}
	return p.CPAAPIKeyProvider.ListCPAAPIKeys(ctx)
}

func TestUsageEventsLiveResolvesNewPluginAPIKeyLabels(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	keys := &countingLiveCPAAPIKeyProvider{CPAAPIKeyProvider: service.NewCPAAPIKeyService(db)}
	router := api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, CPAAPIKeys: keys})
	server := httptest.NewServer(router)
	defer server.Close()
	resp, reader := liveTestConnect(t, &http.Client{Timeout: 5 * time.Second}, server.URL+"/api/v1/usage/events/live?range=24h", nil)
	defer resp.Body.Close()
	liveTestReadKind(t, reader, "snapshot")
	if keys.calls.Load() != 0 {
		t.Fatalf("empty snapshot queried API keys: %d", keys.calls.Load())
	}

	keyA := helper.PluginAPIKeyGroupKey("plugin:probe", "principal-a")
	keyB := helper.PluginAPIKeyGroupKey("plugin:probe", "principal-b")
	registered, err := repository.RegisterPluginAPIKeys(context.Background(), db, []entities.PluginAPIKeyIdentity{
		{APIGroupKey: keyA, AccessProvider: "plugin:probe"},
		{APIGroupKey: keyB, AccessProvider: "plugin:probe"},
	})
	if err != nil || registered.Inserted != 2 {
		t.Fatalf("register plugin identities: %+v %v", registered, err)
	}
	added := liveTestInsert(t, db, []entities.UsageEvent{
		{Timestamp: time.Now().Add(-time.Minute), APIGroupKey: keyA, Model: "a"},
		{Timestamp: time.Now().Add(-time.Minute), APIGroupKey: keyB, Model: "b"},
	})
	notifier.NotifyUsageEventsCommitted(added)
	frame := liveTestReadKind(t, reader, "append")
	if keys.calls.Load() != 1 {
		t.Fatalf("expected one API key lookup for a two-event batch, got %d", keys.calls.Load())
	}
	live := make(map[string]string)
	for _, value := range frame.data["events"].([]any) {
		row := value.(map[string]any)
		live[row["id"].(string)] = row["api_key"].(string)
	}
	listed := serveAPIGet(router, "/api/v1/usage/events?range=24h&cursor_mode=true")
	var page struct {
		Events []map[string]any `json:"events"`
	}
	if listed.Code != http.StatusOK || json.Unmarshal(listed.Body.Bytes(), &page) != nil || len(page.Events) != 2 {
		t.Fatalf("HTTP list status=%d body=%s", listed.Code, listed.Body.String())
	}
	labels := make(map[string]bool)
	for _, row := range page.Events {
		id, label := row["id"].(string), row["api_key"].(string)
		if live[id] != label {
			t.Errorf("new live event %s label=%q, HTTP label=%q", id, live[id], label)
		}
		labels[label] = true
	}
	if !labels["Third-party Identity #1"] || !labels["Third-party Identity #2"] {
		t.Fatalf("HTTP labels did not distinguish plugin identities: %+v", labels)
	}
}

func TestUsageEventsLiveAPIKeyLookupFailureDoesNotEmitMislabelledEvents(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	keys := &countingLiveCPAAPIKeyProvider{CPAAPIKeyProvider: service.NewCPAAPIKeyService(db), failure: errors.New("key lookup failed")}
	server := httptest.NewServer(api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, CPAAPIKeys: keys}))
	defer server.Close()
	client := &http.Client{Timeout: 5 * time.Second}
	target := server.URL + "/api/v1/usage/events/live?range=24h"
	resp, reader := liveTestConnect(t, client, target, nil)
	defer resp.Body.Close()
	liveTestReadKind(t, reader, "snapshot")
	if keys.calls.Load() != 0 {
		t.Fatalf("empty snapshot queried API keys: %d", keys.calls.Load())
	}
	added := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: time.Now().Add(-time.Minute), Model: "new", APIGroupKey: "sk-key"}})
	notifier.NotifyUsageEventsCommitted(added)
	remaining, err := io.ReadAll(reader)
	if err != nil || strings.Contains(string(remaining), "event: append") || strings.Contains(string(remaining), "internal server error") {
		t.Fatalf("failed key lookup must close SSE without an event or JSON error: %q, %v", remaining, err)
	}
	if keys.calls.Load() != 1 {
		t.Fatalf("expected one lookup for the nonempty batch, got %d", keys.calls.Load())
	}
	failed, err := client.Get(target)
	if err != nil {
		t.Fatal(err)
	}
	defer failed.Body.Close()
	body, err := io.ReadAll(failed.Body)
	if err != nil || failed.StatusCode != http.StatusInternalServerError || !strings.Contains(string(body), "internal server error") {
		t.Fatalf("snapshot key lookup failure: status=%d body=%s error=%v", failed.StatusCode, body, err)
	}
}

func TestUsageEventsLiveResolvesCurrentIdentityForNewEvents(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	identities := service.NewUsageIdentityService(db)
	router := api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, UsageIdentity: identities})
	server := httptest.NewServer(router)
	defer server.Close()
	resp, reader := liveTestConnect(t, &http.Client{Timeout: 5 * time.Second}, server.URL+"/api/v1/usage/events/live?range=24h", nil)
	defer resp.Body.Close()
	liveTestReadKind(t, reader, "snapshot")

	// 模拟连接建立后其他会话提交了新的本地活跃身份。
	alias := "Active credential alias"
	identity := entities.UsageIdentity{Identity: "new-active-identity", Name: "credential.json", Alias: &alias, Type: "codex", AuthType: entities.UsageIdentityAuthTypeCredential, TotalRequests: 1}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatal(err)
	}
	inserted := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: time.Now().Add(-time.Minute), Model: "metadata-probe", AuthIndex: identity.Identity, AuthType: "oauth", Source: "credential.json"}})
	notifier.NotifyUsageEventsCommitted(inserted)
	appendFrame := liveTestReadKind(t, reader, "append")
	liveRow := appendFrame.data["events"].([]any)[0].(map[string]any)

	listed := serveAPIGet(router, "/api/v1/usage/events?range=24h&cursor_mode=true")
	if listed.Code != http.StatusOK {
		t.Fatalf("HTTP list status=%d body=%s", listed.Code, listed.Body.String())
	}
	var list struct {
		Events []map[string]any `json:"events"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &list); err != nil || len(list.Events) != 1 {
		t.Fatalf("decode HTTP events: %+v, %v", list.Events, err)
	}
	httpRow := list.Events[0]
	if httpRow["source"] != alias || httpRow["source_type"] != "codex" || httpRow["isDelete"] == true {
		t.Fatalf("expected active HTTP identity: %+v", httpRow)
	}
	if liveRow["id"] != httpRow["id"] || liveRow["source"] != httpRow["source"] || liveRow["source_type"] != httpRow["source_type"] || liveRow["isDelete"] != httpRow["isDelete"] {
		t.Fatalf("live row differs from HTTP: live=%+v HTTP=%+v", liveRow, httpRow)
	}
}

type failingLiveIdentityProvider struct {
	service.UsageIdentityProvider
	calls atomic.Int32
}

func (p *failingLiveIdentityProvider) ListUsageIdentities(context.Context) ([]entities.UsageIdentity, error) {
	p.calls.Add(1)
	return nil, errors.New("identity lookup failed")
}

func (p *failingLiveIdentityProvider) ListActiveUsageIdentities(context.Context) ([]entities.UsageIdentity, error) {
	p.calls.Add(1)
	return nil, errors.New("identity lookup failed")
}

func TestUsageEventsLiveIdentityLookupFailureDoesNotEmitMislabelledEvents(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	identities := &failingLiveIdentityProvider{UsageIdentityProvider: service.NewUsageIdentityService(db)}
	server := httptest.NewServer(api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, UsageIdentity: identities}))
	defer server.Close()
	client := &http.Client{Timeout: 5 * time.Second}
	target := server.URL + "/api/v1/usage/events/live?range=24h"
	resp, reader := liveTestConnect(t, client, target, nil)
	defer resp.Body.Close()
	liveTestReadKind(t, reader, "snapshot")
	if identities.calls.Load() != 0 {
		t.Fatalf("empty snapshot queried identities: %d", identities.calls.Load())
	}
	inserted := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: time.Now().Add(-time.Minute), Model: "new", AuthIndex: "credential"}})
	notifier.NotifyUsageEventsCommitted(inserted)
	remaining, err := io.ReadAll(reader)
	if err != nil || strings.Contains(string(remaining), "event: append") || strings.Contains(string(remaining), "internal server error") {
		t.Fatalf("failed lookup must close SSE without an event or JSON error: %q, %v", remaining, err)
	}
	if identities.calls.Load() != 1 {
		t.Fatalf("expected one lookup for the nonempty batch, got %d", identities.calls.Load())
	}
	failed, err := client.Get(target)
	if err != nil {
		t.Fatal(err)
	}
	defer failed.Body.Close()
	body, err := io.ReadAll(failed.Body)
	if err != nil || failed.StatusCode != http.StatusInternalServerError || !strings.Contains(string(body), "internal server error") {
		t.Fatalf("snapshot lookup failure: status=%d body=%s error=%v", failed.StatusCode, body, err)
	}
}

type blockingLiveIdentityProvider struct {
	service.UsageIdentityProvider
	started  chan struct{}
	canceled chan error
}

func (p *blockingLiveIdentityProvider) ListUsageIdentities(ctx context.Context) ([]entities.UsageIdentity, error) {
	close(p.started)
	<-ctx.Done()
	p.canceled <- ctx.Err()
	return nil, ctx.Err()
}

func (p *blockingLiveIdentityProvider) ListActiveUsageIdentities(ctx context.Context) ([]entities.UsageIdentity, error) {
	close(p.started)
	<-ctx.Done()
	p.canceled <- ctx.Err()
	return nil, ctx.Err()
}

func TestUsageEventsLiveApplicationCancellationStopsInFlightLookup(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	gate := service.NewCostReadGate()
	identities := &blockingLiveIdentityProvider{
		UsageIdentityProvider: service.NewUsageIdentityService(db), started: make(chan struct{}), canceled: make(chan error, 1),
	}
	lifecycle, cancel := context.WithCancel(context.Background())
	defer cancel()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	server := httptest.NewServer(api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{
		UsageEventsLive: notifier, UsageEventsLiveContext: lifecycle, UsageIdentity: identities, CostReadGate: gate,
	}))
	defer server.Close()
	resp, reader := liveTestConnect(t, &http.Client{Timeout: 5 * time.Second}, server.URL+"/api/v1/usage/events/live?range=24h", nil)
	defer resp.Body.Close()
	liveTestReadKind(t, reader, "snapshot")
	inserted := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: time.Now().Add(-time.Minute), Model: "new", AuthIndex: "credential"}})
	notifier.NotifyUsageEventsCommitted(inserted)
	select {
	case <-identities.started:
	case <-time.After(2 * time.Second):
		t.Fatal("identity lookup did not start")
	}
	cancel()
	select {
	case err := <-identities.canceled:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("lookup cancellation: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("application cancellation did not reach the lookup")
	}
	if _, err := io.ReadAll(reader); err != nil {
		t.Fatalf("live stream did not finish: %v", err)
	}
	drainCtx, drainCancel := context.WithTimeout(context.Background(), time.Second)
	defer drainCancel()
	release, err := gate.BlockAndDrain(drainCtx)
	if err != nil {
		t.Fatalf("canceled batch retained cost-read permit: %v", err)
	}
	release()
}

type blockingLiveCPAAPIKeyProvider struct {
	service.CPAAPIKeyProvider
	started  chan struct{}
	canceled chan error
}

func (p *blockingLiveCPAAPIKeyProvider) ListCPAAPIKeys(ctx context.Context) ([]entities.CPAAPIKey, error) {
	close(p.started)
	<-ctx.Done()
	p.canceled <- ctx.Err()
	return nil, ctx.Err()
}

func TestUsageEventsLiveApplicationCancellationStopsInFlightAPIKeyLookup(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	gate := service.NewCostReadGate()
	keys := &blockingLiveCPAAPIKeyProvider{
		CPAAPIKeyProvider: service.NewCPAAPIKeyService(db), started: make(chan struct{}), canceled: make(chan error, 1),
	}
	lifecycle, cancel := context.WithCancel(context.Background())
	defer cancel()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	server := httptest.NewServer(api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{
		UsageEventsLive: notifier, UsageEventsLiveContext: lifecycle, CPAAPIKeys: keys, CostReadGate: gate,
	}))
	defer server.Close()
	resp, reader := liveTestConnect(t, &http.Client{Timeout: 5 * time.Second}, server.URL+"/api/v1/usage/events/live?range=24h", nil)
	defer resp.Body.Close()
	liveTestReadKind(t, reader, "snapshot")
	added := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: time.Now().Add(-time.Minute), Model: "new", APIGroupKey: "sk-key"}})
	notifier.NotifyUsageEventsCommitted(added)
	select {
	case <-keys.started:
	case <-time.After(2 * time.Second):
		t.Fatal("API key lookup did not start")
	}
	cancel()
	select {
	case err := <-keys.canceled:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("API key lookup cancellation: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("application cancellation did not reach the API key lookup")
	}
	if _, err := io.ReadAll(reader); err != nil {
		t.Fatalf("live stream did not finish: %v", err)
	}
	drainCtx, drainCancel := context.WithTimeout(context.Background(), time.Second)
	defer drainCancel()
	release, err := gate.BlockAndDrain(drainCtx)
	if err != nil {
		t.Fatalf("canceled API key batch retained cost-read permit: %v", err)
	}
	release()
}

func TestUsageEventsLiveRollingWindowFindsPreviouslyFutureEvent(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	future := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: time.Now().Add(600 * time.Millisecond), Model: "future", AuthIndex: "future-identity", AuthType: "oauth", Source: "future.json", APIGroupKey: "sk-future-key"}})
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	identities := service.NewUsageIdentityService(db)
	keys := service.NewCPAAPIKeyService(db)
	server := httptest.NewServer(api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, UsageIdentity: identities, CPAAPIKeys: keys}))
	defer server.Close()
	resp, reader := liveTestConnect(t, &http.Client{Timeout: 5 * time.Second}, server.URL+"/api/v1/usage/events/live?range=24h", nil)
	defer resp.Body.Close()
	first := liveTestReadKind(t, reader, "snapshot")
	if len(first.data["events"].([]any)) != 0 {
		t.Fatalf("future event appeared in snapshot: %+v", first.data)
	}
	alias := "Future credential"
	identity := entities.UsageIdentity{Identity: "future-identity", Name: "future.json", Alias: &alias, Type: "codex", AuthType: entities.UsageIdentityAuthTypeCredential, TotalRequests: 1}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&entities.CPAAPIKey{APIKey: "sk-future-key", KeyAlias: "Future key"}).Error; err != nil {
		t.Fatal(err)
	}
	time.Sleep(750 * time.Millisecond)
	notifier.NotifyUsageEventsCommitted(future)
	frame := liveTestReadKind(t, reader, "append")
	row := frame.data["events"].([]any)[0].(map[string]any)
	if row["id"] != fmt.Sprint(future[0].ID) || row["source"] != alias || row["source_type"] != "codex" || row["isDelete"] == true || row["api_key"] != "Future key" {
		t.Fatalf("future event or current metadata missing: %+v", row)
	}
}

func TestUsageEventsLiveAdminEmbedLimitAndRevocation(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	sessions := auth.NewSessionManager(time.Hour)
	config := api.AuthConfig{Enabled: true, SessionTTL: time.Hour, BasePath: "/keeper"}
	handler := api.NewAuthHandler(config, sessions)
	server := httptest.NewServer(api.NewRouter(nil, nil, provider, nil, config, handler, "/keeper", api.OptionalProviders{UsageEventsLive: notifier}))
	defer server.Close()
	target := server.URL + "/keeper/api/v1/usage/events/live?range=today"
	client := &http.Client{Timeout: 5 * time.Second}
	unauth, err := client.Get(target)
	if err != nil {
		t.Fatal(err)
	}
	unauth.Body.Close()
	if unauth.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d", unauth.StatusCode)
	}
	viewer, _, _ := sessions.CreateAPIKeyViewer(1)
	req, _ := http.NewRequest(http.MethodGet, target, nil)
	req.AddCookie(&http.Cookie{Name: "cpa_usage_keeper_session", Value: viewer})
	viewResp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	viewResp.Body.Close()
	if viewResp.StatusCode != http.StatusForbidden {
		t.Fatalf("viewer status=%d", viewResp.StatusCode)
	}
	token, _, err := sessions.CreateWithSource(auth.SessionSourceEmbed)
	if err != nil {
		t.Fatal(err)
	}
	headers := http.Header{"X-Cpa-Usage-Keeper-Embed": {"cpamc"}, "X-Cpa-Usage-Keeper-Embed-Session": {token}}
	responses := make([]*http.Response, 0, 64)
	defer func() {
		for _, resp := range responses {
			resp.Body.Close()
		}
	}()
	var readers []*bufio.Reader
	for i := 0; i < 64; i++ {
		resp, reader := liveTestConnect(t, client, target, headers)
		responses = append(responses, resp)
		readers = append(readers, reader)
		liveTestReadKind(t, reader, "snapshot")
	}
	// 即使换一个管理员会话，全局容量也不能绕过。
	otherToken, _, err := sessions.CreateWithSource(auth.SessionSourceEmbed)
	if err != nil {
		t.Fatal(err)
	}
	req, _ = http.NewRequest(http.MethodGet, target, nil)
	req.Header = headers.Clone()
	req.Header.Set("X-Cpa-Usage-Keeper-Embed-Session", otherToken)
	limited, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	limited.Body.Close()
	if limited.StatusCode != http.StatusTooManyRequests || limited.Header.Get("Retry-After") == "" {
		t.Fatalf("limit status=%d headers=%v", limited.StatusCode, limited.Header)
	}
	// 关闭一个连接后应能重新取得槽位，不要求取消瞬间同步释放。
	responses[0].Body.Close()
	deadline := time.Now().Add(2 * time.Second)
	for {
		replacement, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		if replacement.StatusCode == http.StatusOK {
			responses = append(responses, replacement)
			liveTestReadKind(t, bufio.NewReader(replacement.Body), "snapshot")
			break
		}
		replacement.Body.Close()
		if replacement.StatusCode != http.StatusTooManyRequests || time.Now().After(deadline) {
			t.Fatalf("slot not released: status=%d", replacement.StatusCode)
		}
		time.Sleep(10 * time.Millisecond)
	}
	sessions.Delete(token)
	events := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: time.Now(), Model: "revoked"}})
	notifier.NotifyUsageEventsCommitted(events)
	if _, err := readers[1].ReadString('\n'); err == nil {
		t.Fatal("revoked session received live data")
	}
}

func TestUsageEventsLiveHeartbeatCountsCurrentFilteredRange(t *testing.T) {
	// 缩短心跳间隔，避免真实等待生产环境的 15 秒。
	defer setUsageEventsLiveRuntimeForTest(nil, 0, 0, 250*time.Millisecond, 0, 0)()
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	gate := service.NewCostReadGate()
	now := time.Now()
	liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: now.Add(-time.Minute), Model: "match"}, {Timestamp: now.Add(-time.Minute), Model: "other"}})
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	keys := &countingLiveCPAAPIKeyProvider{CPAAPIKeyProvider: service.NewCPAAPIKeyService(db)}
	server := httptest.NewServer(api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, CostReadGate: gate, CPAAPIKeys: keys}))
	defer server.Close()
	resp, reader := liveTestConnect(t, &http.Client{Timeout: 20 * time.Second}, server.URL+"/api/v1/usage/events/live?range=24h&model=match", nil)
	defer resp.Body.Close()
	if first := liveTestReadKind(t, reader, "snapshot"); first.data["total_count"] != float64(1) {
		t.Fatalf("snapshot count: %+v", first.data)
	}
	added := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: now, Model: "match"}, {Timestamp: now, Model: "other"}})
	notifier.NotifyUsageEventsCommitted(added)
	liveTestReadKind(t, reader, "append")
	if keys.calls.Load() != 2 {
		t.Fatalf("expected one API key lookup per nonempty batch, got %d", keys.calls.Load())
	}
	if heartbeat := liveTestReadKind(t, reader, "heartbeat"); heartbeat.data["total_count"] != float64(2) {
		t.Fatalf("heartbeat count must use the same filter: %+v", heartbeat.data)
	}
	if keys.calls.Load() != 2 {
		t.Fatalf("heartbeat queried API keys: %d", keys.calls.Load())
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	release, err := gate.BlockAndDrain(ctx)
	if err != nil {
		t.Fatalf("heartbeat retained the cost permit: %v", err)
	}
	release()
}

//go:linkname setUsageEventsLiveRuntimeForTest cpa-usage-keeper/internal/api.setUsageEventsLiveRuntimeForTest
func setUsageEventsLiveRuntimeForTest(now func() time.Time, batchSize, replayLimit int, heartbeatInterval, retryInterval, maxStreamLifetime time.Duration) func()

type liveTestHTTPPage struct {
	Events       []map[string]any `json:"events"`
	TotalCount   int64            `json:"total_count"`
	LiveCursor   string           `json:"live_cursor"`
	RangeStart   string           `json:"range_start"`
	RangeEnd     string           `json:"range_end"`
	EndExclusive *bool            `json:"end_exclusive"`
	SnapshotAt   string           `json:"snapshot_at"`
}

func liveTestFetchBaseline(t *testing.T, router http.Handler, query string) liveTestHTTPPage {
	t.Helper()
	resp := serveAPIGet(router, "/api/v1/usage/events"+query)
	if resp.Code != http.StatusOK {
		t.Fatalf("baseline %s status=%d body=%s", query, resp.Code, resp.Body.String())
	}
	var page liveTestHTTPPage
	if err := json.Unmarshal(resp.Body.Bytes(), &page); err != nil {
		t.Fatalf("decode baseline: %v", err)
	}
	return page
}

type liveTestHookedProvider struct {
	service.UsageProvider
	live          service.UsageEventsLiveProvider
	countCalls    atomic.Int32
	highIDOverride func(context.Context) (int64, error)
	idBatchHook   func(ctx context.Context, filter servicedto.UsageFilter, after, upperHigh int64, limit int) ([]servicedto.UsageEventRecord, int64, int, error)
	timeBatchHook func(ctx context.Context, filter servicedto.UsageFilter, high int64, from, until time.Time, lastTime *time.Time, lastID int64, limit int) ([]servicedto.UsageEventRecord, *time.Time, int64, int, error)
}

func (p *liveTestHookedProvider) LiveSnapshot(ctx context.Context, filter servicedto.UsageFilter) (*servicedto.UsageEventsPage, int64, error) {
	return p.live.LiveSnapshot(ctx, filter)
}

func (p *liveTestHookedProvider) LiveCount(ctx context.Context, filter servicedto.UsageFilter) (int64, error) {
	p.countCalls.Add(1)
	return p.live.LiveCount(ctx, filter)
}

func (p *liveTestHookedProvider) LiveHighID(ctx context.Context) (int64, error) {
	if p.highIDOverride != nil {
		return p.highIDOverride(ctx)
	}
	return p.live.LiveHighID(ctx)
}

func (p *liveTestHookedProvider) LiveIDBatch(ctx context.Context, filter servicedto.UsageFilter, after, upperHigh int64, limit int) ([]servicedto.UsageEventRecord, int64, int, error) {
	if p.idBatchHook != nil {
		return p.idBatchHook(ctx, filter, after, upperHigh, limit)
	}
	return p.live.LiveIDBatch(ctx, filter, after, upperHigh, limit)
}

func (p *liveTestHookedProvider) LiveTimeBatch(ctx context.Context, filter servicedto.UsageFilter, high int64, from, until time.Time, lastTime *time.Time, lastID int64, limit int) ([]servicedto.UsageEventRecord, *time.Time, int64, int, error) {
	if p.timeBatchHook != nil {
		return p.timeBatchHook(ctx, filter, high, from, until, lastTime, lastID, limit)
	}
	return p.live.LiveTimeBatch(ctx, filter, high, from, until, lastTime, lastID, limit)
}

func TestUsageEventsHTTPFirstAndLiveIncrementalSingleCountAndZeroGap(t *testing.T) {
	db := openAPITestDatabase(t)
	var countSQL atomic.Int32
	if err := db.Callback().Query().After("gorm:query").Register("test:count_usage_events_queries", func(tx *gorm.DB) {
		sql := strings.ToLower(tx.Statement.SQL.String())
		if strings.Contains(sql, "count(") && strings.Contains(sql, "usage_events") {
			countSQL.Add(1)
		}
	}); err != nil {
		t.Fatal(err)
	}
	defer db.Callback().Query().Remove("test:count_usage_events_queries")

	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	router := api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier})
	server := httptest.NewServer(router)
	defer server.Close()
	client := &http.Client{Timeout: 5 * time.Second}

	// 场景 1：空表 H0=0，HTTP 返回后、SSE 订阅前发生并发写入，零漏单且全程仅 1 次 COUNT。
	emptyBaseline := liveTestFetchBaseline(t, router, "?range=24h&page_size=20&cursor_mode=true&include_live=1")
	if emptyBaseline.TotalCount != 0 || emptyBaseline.LiveCursor == "" || len(emptyBaseline.Events) != 0 {
		t.Fatalf("unexpected empty baseline: %+v", emptyBaseline)
	}
	if countSQL.Load() != 1 {
		t.Fatalf("expected 1 COUNT after HTTP baseline, got %d", countSQL.Load())
	}
	gapEvent := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: time.Now().Add(-time.Second), Model: "gap-from-empty"}})
	notifier.NotifyUsageEventsCommitted(gapEvent)

	resp, reader := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=24h&page_size=20&live_cursor="+url.QueryEscape(emptyBaseline.LiveCursor), nil)
	defer resp.Body.Close()
	ready := readLiveTestFrame(t, reader)
	if ready.kind != "ready" || ready.data["range_start"] != emptyBaseline.RangeStart || ready.data["range_end"] != emptyBaseline.RangeEnd {
		t.Fatalf("expected ready frame matching baseline bounds, got %+v", ready)
	}
	appendFrame := liveTestReadKind(t, reader, "append")
	appended := appendFrame.data["events"].([]any)
	if len(appended) != 1 || appended[0].(map[string]any)["id"] != fmt.Sprint(gapEvent[0].ID) {
		t.Fatalf("missed gap event after empty baseline: %+v", appendFrame.data)
	}
	if appendFrame.data["live_cursor"] == "" || appendFrame.data["live_cursor"] == emptyBaseline.LiveCursor {
		t.Fatalf("expected phase 1 append to advance live_cursor: %+v", appendFrame.data)
	}
	if countSQL.Load() != 1 {
		t.Fatalf("incremental SSE connect+catchUp must not execute COUNT, got %d", countSQL.Load())
	}
	resp.Body.Close()

	// 场景 2：全表非空且含 > 2^53 大 ID，筛选匹配 0 行，续接后只补齐新写入且仍仅 1 次 COUNT。
	countSQL.Store(0)
	const largeID int64 = 9007199254740993
	liveTestInsert(t, db, []entities.UsageEvent{{ID: largeID, Timestamp: time.Now().Add(-time.Minute), Model: "other"}})
	filteredBaseline := liveTestFetchBaseline(t, router, "?range=24h&page_size=20&cursor_mode=true&model=match&include_live=1")
	if filteredBaseline.TotalCount != 0 || len(filteredBaseline.Events) != 0 || filteredBaseline.LiveCursor == "" {
		t.Fatalf("unexpected filtered empty baseline: %+v", filteredBaseline)
	}
	matchedGap := liveTestInsert(t, db, []entities.UsageEvent{{ID: largeID + 1, Timestamp: time.Now().Add(-time.Second), Model: "match"}})
	notifier.NotifyUsageEventsCommitted(matchedGap)

	resp2, reader2 := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=24h&page_size=20&model=match&live_cursor="+url.QueryEscape(filteredBaseline.LiveCursor), nil)
	defer resp2.Body.Close()
	if first := readLiveTestFrame(t, reader2); first.kind != "ready" {
		t.Fatalf("expected ready first, got %+v", first)
	}
	gotAppend := liveTestReadKind(t, reader2, "append")
	gotRows := gotAppend.data["events"].([]any)
	if len(gotRows) != 1 || gotRows[0].(map[string]any)["id"] != "9007199254740994" {
		t.Fatalf("expected >2^53 matched event, got %+v", gotAppend.data)
	}
	if countSQL.Load() != 1 {
		t.Fatalf("expected 1 COUNT across filtered HTTP + incremental SSE, got %d", countSQL.Load())
	}
}

func TestUsageEventsLiveIncrementalValidationRejectsInvalidAndCrossFilterWithoutLeakingSlots(t *testing.T) {
	db := openAPITestDatabase(t)
	now := time.Now()
	if err := repository.SyncCPAAPIKeys(db, []string{"sk-scope-a", "sk-scope-b"}, now); err != nil {
		t.Fatal(err)
	}
	notifier := service.NewUsageEventsNotifier()
	provider := service.NewUsageService(db, emptyPricingCatalogForTest())
	router := api.NewRouter(nil, nil, provider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier})
	server := httptest.NewServer(router)
	defer server.Close()
	client := &http.Client{Timeout: 5 * time.Second}

	baseQuery := "?range=24h&page_size=20&cursor_mode=true&model=match&source=id-a&auth_type=1&result=failed&api_key_id=1&include_live=1"
	baseline := liveTestFetchBaseline(t, router, baseQuery)
	if baseline.LiveCursor == "" {
		t.Fatal("expected baseline live_cursor")
	}
	decodedBytes, err := base64.RawURLEncoding.DecodeString(baseline.LiveCursor)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(string(decodedBytes), "|")
	if len(parts) != 4 {
		t.Fatalf("unexpected live_cursor format: %q", decodedBytes)
	}
	wrongVersion := base64.RawURLEncoding.EncodeToString([]byte("v2|" + parts[1] + "|" + parts[2] + "|" + parts[3]))
	negativeHigh := base64.RawURLEncoding.EncodeToString([]byte("v1|-1|" + parts[2] + "|" + parts[3]))
	badAnchor := base64.RawURLEncoding.EncodeToString([]byte("v1|0|not-a-time|" + parts[3]))
	tooLong := strings.Repeat("a", 513)

	badPaths := []string{
		"/api/v1/usage/events/live?range=24h&live_cursor=",
		"/api/v1/usage/events/live?range=24h&live_cursor=!!!not-base64!!!",
		"/api/v1/usage/events/live?range=24h&live_cursor=" + tooLong,
		"/api/v1/usage/events/live?range=24h&model=match&source=id-a&auth_type=1&result=failed&api_key_id=1&live_cursor=" + url.QueryEscape(wrongVersion),
		"/api/v1/usage/events/live?range=24h&model=match&source=id-a&auth_type=1&result=failed&api_key_id=1&live_cursor=" + url.QueryEscape(negativeHigh),
		"/api/v1/usage/events/live?range=24h&model=match&source=id-a&auth_type=1&result=failed&api_key_id=1&live_cursor=" + url.QueryEscape(badAnchor),
		// 跨筛选/跨范围摘要不一致全部拒绝。
		"/api/v1/usage/events/live?range=7d&model=match&source=id-a&auth_type=1&result=failed&api_key_id=1&live_cursor=" + url.QueryEscape(baseline.LiveCursor),
		"/api/v1/usage/events/live?range=24h&model=other&source=id-a&auth_type=1&result=failed&api_key_id=1&live_cursor=" + url.QueryEscape(baseline.LiveCursor),
		"/api/v1/usage/events/live?range=24h&model=match&source=id-b&auth_type=1&result=failed&api_key_id=1&live_cursor=" + url.QueryEscape(baseline.LiveCursor),
		"/api/v1/usage/events/live?range=24h&model=match&source=id-a&auth_type=2&result=failed&api_key_id=1&live_cursor=" + url.QueryEscape(baseline.LiveCursor),
		"/api/v1/usage/events/live?range=24h&model=match&source=id-a&auth_type=1&result=success&api_key_id=1&live_cursor=" + url.QueryEscape(baseline.LiveCursor),
		"/api/v1/usage/events/live?range=24h&model=match&source=id-a&auth_type=1&result=failed&api_key_id=2&live_cursor=" + url.QueryEscape(baseline.LiveCursor),
	}
	// 连续发 70+ 次非法请求（超过 64 全局槽位上限），若存在槽位泄漏必然会触发 429。
	for round := 0; round < 6; round++ {
		for _, path := range badPaths {
			resp, err := client.Get(server.URL + path)
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("path %s expected 400, got %d body=%s", path, resp.StatusCode, body)
			}
		}
	}

	// Custom 范围越界仍返回 409 Conflict。
	futureDay := now.In(time.Local).AddDate(0, 0, 2).Format(time.DateOnly)
	conflictResp, err := client.Get(server.URL + "/api/v1/usage/events/live?range=custom&unit=day&start=" + futureDay + "&end=" + futureDay + "&live_cursor=" + url.QueryEscape(baseline.LiveCursor))
	if err != nil {
		t.Fatal(err)
	}
	conflictResp.Body.Close()
	if conflictResp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 for out-of-bounds custom range, got %d", conflictResp.StatusCode)
	}

	// 验证全部 64 个连接槽位均未泄漏，合法游标连接正常建流。
	liveResp, reader := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=24h&model=match&source=id-a&auth_type=1&result=failed&api_key_id=1&live_cursor="+url.QueryEscape(baseline.LiveCursor), nil)
	defer liveResp.Body.Close()
	if first := readLiveTestFrame(t, reader); first.kind != "ready" {
		t.Fatalf("expected ready after invalid attempts, got %+v", first)
	}
}

func TestUsageEventsLiveIncrementalStaleCursorDayRolloverAndDSTFallback(t *testing.T) {
	t.Run("stale cursor and cross-day protection", func(t *testing.T) {
		db := openAPITestDatabase(t)
		notifier := service.NewUsageEventsNotifier()
		baseProvider := service.NewUsageService(db, emptyPricingCatalogForTest())
		hooked := &liveTestHookedProvider{UsageProvider: baseProvider, live: baseProvider.(service.UsageEventsLiveProvider)}
		router := api.NewRouter(nil, nil, hooked, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier})
		server := httptest.NewServer(router)
		defer server.Close()
		client := &http.Client{Timeout: 5 * time.Second}

		var clock atomic.Pointer[time.Time]
		setClock := func(ts time.Time) {
			copyTS := ts
			clock.Store(&copyTS)
		}
		restoreRuntime := setUsageEventsLiveRuntimeForTest(func() time.Time { return *clock.Load() }, 0, 0, 25*time.Millisecond, 20*time.Millisecond, 0)
		defer restoreRuntime()

		// 1. 过期游标（> 5m）与未来锚点游标均在流内返回 reset(stale_cursor)。
		t0 := time.Date(2026, 6, 15, 10, 0, 0, 123000000, time.Local)
		setClock(t0)
		baseline := liveTestFetchBaseline(t, router, "?range=24h&cursor_mode=true&include_live=1")
		for _, tc := range []struct {
			name string
			now  time.Time
		}{
			{name: "expired", now: t0.Add(5*time.Minute + time.Second)},
			{name: "future anchor", now: t0.Add(-time.Second)},
		} {
			t.Run(tc.name, func(t *testing.T) {
				setClock(tc.now)
				resp, reader := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=24h&live_cursor="+url.QueryEscape(baseline.LiveCursor), nil)
				defer resp.Body.Close()
				frame := readLiveTestFrame(t, reader)
				if frame.kind != "reset" || frame.data["code"] != "stale_cursor" {
					t.Fatalf("expected reset(stale_cursor), got %+v", frame)
				}
			})
		}

		// 2. today 跨自然日：接入前跨日与心跳查数前跨日均直接发 reset(range_changed) 且绝不执行新一天 LiveCount。
		day1End := time.Date(2026, 6, 15, 23, 59, 50, 123000000, time.Local)
		day2Start := time.Date(2026, 6, 16, 0, 0, 5, 123000000, time.Local)
		setClock(day1End)
		todayBaseline := liveTestFetchBaseline(t, router, "?range=today&cursor_mode=true&include_live=1")

		setClock(day2Start)
		respCrossConnect, readerCrossConnect := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=today&live_cursor="+url.QueryEscape(todayBaseline.LiveCursor), nil)
		defer respCrossConnect.Body.Close()
		if frame := readLiveTestFrame(t, readerCrossConnect); frame.kind != "reset" || frame.data["code"] != "range_changed" {
			t.Fatalf("expected connect cross-day reset(range_changed), got %+v", frame)
		}

		hooked.countCalls.Store(0)
		setClock(day1End)
		respCrossHB, readerCrossHB := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=today&live_cursor="+url.QueryEscape(todayBaseline.LiveCursor), nil)
		defer respCrossHB.Body.Close()
		if frame := readLiveTestFrame(t, readerCrossHB); frame.kind != "ready" {
			t.Fatalf("expected ready before midnight, got %+v", frame)
		}
		setClock(day2Start)
		for {
			frame := readLiveTestFrame(t, readerCrossHB)
			if frame.kind == "heartbeat" {
				t.Fatalf("heartbeat must not leak next day before range_changed reset: %+v", frame)
			}
			if frame.kind == "reset" {
				if frame.data["code"] != "range_changed" {
					t.Fatalf("unexpected reset code: %+v", frame)
				}
				break
			}
		}
		if hooked.countCalls.Load() != 0 {
			t.Fatalf("cross-day heartbeat must not call LiveCount on new day, got %d", hooked.countCalls.Load())
		}
	})

	// 3. America/Los_Angeles 秋季 DST 回拨（01:59-07:00 -> 01:01-08:00）：存储文本序倒退必须发 reset(range_changed)。
	// 在单独子测试中于启停 httptest.Server 之外切换 time.Local，避免与 net/http 后台连接 goroutine 竞争。
	t.Run("DST fallback text-order regression", func(t *testing.T) {
		laLoc, err := time.LoadLocation("America/Los_Angeles")
		if err != nil {
			t.Fatalf("load LA tz: %v", err)
		}
		prevLocal := time.Local
		time.Local = laLoc
		t.Cleanup(func() { time.Local = prevLocal })

		db := openAPITestDatabase(t)
		notifier := service.NewUsageEventsNotifier()
		baseProvider := service.NewUsageService(db, emptyPricingCatalogForTest())
		hooked := &liveTestHookedProvider{UsageProvider: baseProvider, live: baseProvider.(service.UsageEventsLiveProvider)}
		router := api.NewRouter(nil, nil, hooked, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier})

		var clock atomic.Pointer[time.Time]
		setClock := func(ts time.Time) {
			copyTS := ts
			clock.Store(&copyTS)
		}
		restoreRuntime := setUsageEventsLiveRuntimeForTest(func() time.Time { return *clock.Load() }, 0, 0, 25*time.Millisecond, 20*time.Millisecond, 0)
		defer restoreRuntime()

		server := httptest.NewServer(router)
		defer server.Close()
		client := &http.Client{Timeout: 5 * time.Second}

		dstBefore := time.Date(2026, 11, 1, 8, 59, 0, 123000000, time.UTC).In(laLoc) // 01:59:00-07:00
		dstAfter := dstBefore.Add(2 * time.Minute)                                   // 01:01:00-08:00
		if !(timeutil.FormatStorageTime(dstAfter) < timeutil.FormatStorageTime(dstBefore)) {
			t.Fatalf("test fixture did not produce DST text regression: before=%s after=%s", timeutil.FormatStorageTime(dstBefore), timeutil.FormatStorageTime(dstAfter))
		}
		setClock(dstBefore)
		dstBaseline := liveTestFetchBaseline(t, router, "?range=24h&cursor_mode=true&include_live=1")
		setClock(dstAfter)
		respDST, readerDST := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=24h&live_cursor="+url.QueryEscape(dstBaseline.LiveCursor), nil)
		defer respDST.Body.Close()
		if frame := readLiveTestFrame(t, readerDST); frame.kind != "reset" || frame.data["code"] != "range_changed" {
			t.Fatalf("expected DST text regression reset(range_changed), got %+v", frame)
		}
	})
}

func TestUsageEventsLivePhase2BusyResumesFromCheckpointAndKeepsReplayBudget(t *testing.T) {
	t.Run("resumes phase 2 from exact checkpoint without resending batch 1", func(t *testing.T) {
		db := openAPITestDatabase(t)
		notifier := service.NewUsageEventsNotifier()
		gate := service.NewCostReadGate()
		baseProvider := service.NewUsageService(db, emptyPricingCatalogForTest())
		liveProvider := baseProvider.(service.UsageEventsLiveProvider)

		t0 := time.Date(2026, 6, 15, 12, 0, 0, 100000000, time.Local)
		t1 := t0.Add(10 * time.Second)
		seed := liveTestInsert(t, db, []entities.UsageEvent{
			{Timestamp: t0.Add(1 * time.Second), Model: "p2"},
			{Timestamp: t0.Add(2 * time.Second), Model: "p2"},
			{Timestamp: t0.Add(3 * time.Second), Model: "p2"},
		})

		var clock atomic.Pointer[time.Time]
		clock.Store(&t0)
		restoreRuntime := setUsageEventsLiveRuntimeForTest(func() time.Time { return *clock.Load() }, 2, 10, time.Hour, 25*time.Millisecond, 0)
		defer restoreRuntime()

		var mu sync.Mutex
		var timeBatchCalls int
		resumeCh := make(chan func(), 1)
		var lastCallArgs []int64
		hooked := &liveTestHookedProvider{
			UsageProvider: baseProvider,
			live:          liveProvider,
			timeBatchHook: func(ctx context.Context, filter servicedto.UsageFilter, high int64, from, until time.Time, lastTime *time.Time, lastID int64, limit int) ([]servicedto.UsageEventRecord, *time.Time, int64, int, error) {
				mu.Lock()
				timeBatchCalls++
				callNum := timeBatchCalls
				lastCallArgs = append(lastCallArgs, lastID)
				mu.Unlock()
				rows, nextTime, nextID, count, err := liveProvider.LiveTimeBatch(ctx, filter, high, from, until, lastTime, lastID, limit)
				if callNum == 1 && err == nil {
					// 第 1 批发送完成后异步锁住 CostReadGate，制造第 2 批遇 costs_busy。
					go func() {
						blockCtx, cancel := context.WithTimeout(context.Background(), time.Second)
						defer cancel()
						resume, drainErr := gate.BlockAndDrain(blockCtx)
						if drainErr == nil {
							resumeCh <- resume
						}
					}()
					time.Sleep(15 * time.Millisecond)
				}
				return rows, nextTime, nextID, count, err
			},
		}

		router := api.NewRouter(nil, nil, hooked, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, CostReadGate: gate})
		server := httptest.NewServer(router)
		defer server.Close()

		baseline := liveTestFetchBaseline(t, router, "?range=24h&cursor_mode=true&include_live=1")
		if len(baseline.Events) != 0 {
			t.Fatalf("future events must not appear in t0 baseline: %+v", baseline)
		}
		clock.Store(&t1)

		resp, reader := liveTestConnect(t, &http.Client{Timeout: 5 * time.Second}, server.URL+"/api/v1/usage/events/live?range=24h&live_cursor="+url.QueryEscape(baseline.LiveCursor), nil)
		defer resp.Body.Close()

		if first := readLiveTestFrame(t, reader); first.kind != "ready" {
			t.Fatalf("expected ready, got %+v", first)
		}
		batch1 := readLiveTestFrame(t, reader)
		if batch1.kind != "append" {
			t.Fatalf("expected phase 2 batch 1 append, got %+v", batch1)
		}
		if _, hasCursor := batch1.data["live_cursor"]; hasCursor {
			t.Fatalf("phase 2 intermediate append must omit live_cursor: %+v", batch1.data)
		}
		b1Rows := batch1.data["events"].([]any)
		if len(b1Rows) != 2 || b1Rows[0].(map[string]any)["id"] != fmt.Sprint(seed[0].ID) || b1Rows[1].(map[string]any)["id"] != fmt.Sprint(seed[1].ID) {
			t.Fatalf("unexpected phase 2 batch 1 rows: %+v", b1Rows)
		}

		busyFrame := readLiveTestFrame(t, reader)
		if busyFrame.kind != "busy" || busyFrame.data["code"] != "costs_busy" {
			t.Fatalf("expected busy before batch 2, got %+v", busyFrame)
		}

		// 在已锁定 targetHigh=seed[2].ID 且处于 costs_busy 暂停期间提交一条 ID > H1 的新事件，
		// 并确保至少经历一次 busy 重试后再解封，验证 wake 信号不被活跃续扫误排空。
		duringBusy := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: t1.Add(-time.Second), Model: "p2"}})
		notifier.NotifyUsageEventsCommitted(duringBusy)
		time.Sleep(40 * time.Millisecond)

		select {
		case resume := <-resumeCh:
			resume()
		case <-time.After(time.Second):
			t.Fatal("timed out waiting for gate block handle")
		}

		batch2 := readLiveTestFrame(t, reader)
		if batch2.kind != "append" {
			t.Fatalf("expected resumed phase 2 batch 2 append, got %+v", batch2)
		}
		if _, hasCursor := batch2.data["live_cursor"]; hasCursor {
			t.Fatalf("phase 2 batch 2 append must omit live_cursor: %+v", batch2.data)
		}
		b2Rows := batch2.data["events"].([]any)
		if len(b2Rows) != 1 || b2Rows[0].(map[string]any)["id"] != fmt.Sprint(seed[2].ID) {
			t.Fatalf("phase 2 resume re-sent or missed rows: %+v", b2Rows)
		}

		cp := readLiveTestFrame(t, reader)
		if cp.kind != "checkpoint" || cp.data["live_cursor"] == "" || cp.data["live_cursor"] == baseline.LiveCursor {
			t.Fatalf("expected final phase 2 checkpoint with new live_cursor, got %+v", cp)
		}
		hb := readLiveTestFrame(t, reader)
		if hb.kind != "heartbeat" || hb.data["busy"] != false {
			t.Fatalf("expected recovery heartbeat with busy=false, got %+v", hb)
		}
		if _, hasCount := hb.data["total_count"]; hasCount {
			t.Fatalf("recovery heartbeat must omit total_count: %+v", hb.data)
		}

		// 旧轮次 H1 续扫完成后，必须无需二次通知立即通过保留的 wake 推出 ID > H1 的新事件。
		afterBusy := readLiveTestFrame(t, reader)
		if afterBusy.kind != "append" {
			t.Fatalf("expected append for event committed during costs_busy, got %+v", afterBusy)
		}
		afterRows := afterBusy.data["events"].([]any)
		if len(afterRows) != 1 || afterRows[0].(map[string]any)["id"] != fmt.Sprint(duringBusy[0].ID) {
			t.Fatalf("expected during-busy event %d, got %+v", duringBusy[0].ID, afterRows)
		}
		if afterBusy.data["live_cursor"] == "" || afterBusy.data["live_cursor"] == cp.data["live_cursor"] {
			t.Fatalf("expected append for during-busy event to advance live_cursor: %+v", afterBusy.data)
		}

		mu.Lock()
		gotArgs := append([]int64(nil), lastCallArgs...)
		mu.Unlock()
		if len(gotArgs) != 2 || gotArgs[0] != 0 || gotArgs[1] != seed[1].ID {
			t.Fatalf("expected phase 2 calls from (0, %d), got %+v", seed[1].ID, gotArgs)
		}
	})

	t.Run("does not reset replay limit budget across costs_busy", func(t *testing.T) {
		db := openAPITestDatabase(t)
		notifier := service.NewUsageEventsNotifier()
		gate := service.NewCostReadGate()
		baseProvider := service.NewUsageService(db, emptyPricingCatalogForTest())
		liveProvider := baseProvider.(service.UsageEventsLiveProvider)

		t0 := time.Date(2026, 6, 15, 13, 0, 0, 100000000, time.Local)
		t1 := t0.Add(10 * time.Second)
		liveTestInsert(t, db, []entities.UsageEvent{
			{Timestamp: t0.Add(1 * time.Second), Model: "p2"},
			{Timestamp: t0.Add(2 * time.Second), Model: "p2"},
			{Timestamp: t0.Add(3 * time.Second), Model: "p2"},
			{Timestamp: t0.Add(4 * time.Second), Model: "p2"},
			{Timestamp: t0.Add(5 * time.Second), Model: "p2"},
		})

		var clock atomic.Pointer[time.Time]
		clock.Store(&t0)
		// batchSize=2、replayLimit=4：第 1 批扫 2 行后遇 busy，恢复后第 2 批再扫 2 行达上限 4，第 3 批前应触发 replay_limit。
		restoreRuntime := setUsageEventsLiveRuntimeForTest(func() time.Time { return *clock.Load() }, 2, 4, time.Hour, 25*time.Millisecond, 0)
		defer restoreRuntime()

		var mu sync.Mutex
		var calls int
		resumeCh := make(chan func(), 1)
		hooked := &liveTestHookedProvider{
			UsageProvider: baseProvider,
			live:          liveProvider,
			timeBatchHook: func(ctx context.Context, filter servicedto.UsageFilter, high int64, from, until time.Time, lastTime *time.Time, lastID int64, limit int) ([]servicedto.UsageEventRecord, *time.Time, int64, int, error) {
				mu.Lock()
				calls++
				callNum := calls
				mu.Unlock()
				rows, nextTime, nextID, count, err := liveProvider.LiveTimeBatch(ctx, filter, high, from, until, lastTime, lastID, limit)
				if callNum == 1 && err == nil {
					go func() {
						blockCtx, cancel := context.WithTimeout(context.Background(), time.Second)
						defer cancel()
						resume, drainErr := gate.BlockAndDrain(blockCtx)
						if drainErr == nil {
							resumeCh <- resume
						}
					}()
					time.Sleep(15 * time.Millisecond)
				}
				return rows, nextTime, nextID, count, err
			},
		}

		router := api.NewRouter(nil, nil, hooked, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier, CostReadGate: gate})
		server := httptest.NewServer(router)
		defer server.Close()

		baseline := liveTestFetchBaseline(t, router, "?range=24h&cursor_mode=true&include_live=1")
		clock.Store(&t1)

		resp, reader := liveTestConnect(t, &http.Client{Timeout: 5 * time.Second}, server.URL+"/api/v1/usage/events/live?range=24h&live_cursor="+url.QueryEscape(baseline.LiveCursor), nil)
		defer resp.Body.Close()

		readLiveTestFrame(t, reader) // ready
		readLiveTestFrame(t, reader) // batch 1 append
		busyFrame := readLiveTestFrame(t, reader)
		if busyFrame.kind != "busy" {
			t.Fatalf("expected busy after batch 1, got %+v", busyFrame)
		}
		select {
		case resume := <-resumeCh:
			resume()
		case <-time.After(time.Second):
			t.Fatal("timed out waiting for gate block handle")
		}

		batch2 := readLiveTestFrame(t, reader)
		if batch2.kind != "append" {
			t.Fatalf("expected batch 2 append, got %+v", batch2)
		}
		resetFrame := readLiveTestFrame(t, reader)
		if resetFrame.kind != "reset" || resetFrame.data["code"] != "replay_limit" {
			t.Fatalf("expected reset(replay_limit) preserving scanned budget across busy, got %+v", resetFrame)
		}
	})
}

func TestUsageEventsLiveFixedWindowAnchorRenewalStreamLifetimeAndInvalidCursor(t *testing.T) {
	db := openAPITestDatabase(t)
	notifier := service.NewUsageEventsNotifier()
	baseProvider := service.NewUsageService(db, emptyPricingCatalogForTest())
	liveProvider := baseProvider.(service.UsageEventsLiveProvider)

	t0 := time.Date(2026, 6, 15, 10, 0, 0, 123000000, time.Local)
	var clock atomic.Pointer[time.Time]
	clock.Store(&t0)

	t.Run("fixed window renews anchor after heartbeat so reconnect past 5m stays fresh", func(t *testing.T) {
		restore := setUsageEventsLiveRuntimeForTest(func() time.Time { return *clock.Load() }, 0, 0, 30*time.Millisecond, 20*time.Millisecond, 0)
		defer restore()
		router := api.NewRouter(nil, nil, baseProvider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier})
		server := httptest.NewServer(router)
		defer server.Close()
		client := &http.Client{Timeout: 5 * time.Second}

		clock.Store(&t0)
		baseline := liveTestFetchBaseline(t, router, "?range=today&cursor_mode=true&include_live=1")
		resp, reader := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=today&live_cursor="+url.QueryEscape(baseline.LiveCursor), nil)
		defer resp.Body.Close()
		if first := readLiveTestFrame(t, reader); first.kind != "ready" {
			t.Fatalf("expected ready, got %+v", first)
		}

		// 推进 4m50s（大于心跳周期、仍在同一天内），心跳后 catchUp 必须发 checkpoint 续期锚点。
		tMid := t0.Add(4*time.Minute + 50*time.Second)
		clock.Store(&tMid)
		cp := liveTestReadKind(t, reader, "checkpoint")
		renewedCursor, _ := cp.data["live_cursor"].(string)
		if renewedCursor == "" || renewedCursor == baseline.LiveCursor {
			t.Fatalf("expected fixed window checkpoint to refresh live_cursor: %+v", cp.data)
		}
		resp.Body.Close()

		// 再推进至距原 t0 达 5m10s（旧游标已过期，但续期游标仅 20s 龄），断线重连不得误触发 stale_cursor。
		tAfter5m := t0.Add(5*time.Minute + 10*time.Second)
		clock.Store(&tAfter5m)
		reconnected, reader2 := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=today&live_cursor="+url.QueryEscape(renewedCursor), nil)
		defer reconnected.Body.Close()
		if first := readLiveTestFrame(t, reader2); first.kind != "ready" {
			t.Fatalf("renewed fixed-window cursor should reconnect cleanly with ready, got %+v", first)
		}
	})

	t.Run("incremental stream exits cleanly at max lifetime while legacy stays open", func(t *testing.T) {
		clock.Store(&t0)
		restore := setUsageEventsLiveRuntimeForTest(func() time.Time { return *clock.Load() }, 0, 0, time.Hour, 20*time.Millisecond, 70*time.Millisecond)
		defer restore()
		router := api.NewRouter(nil, nil, baseProvider, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier})
		server := httptest.NewServer(router)
		defer server.Close()
		client := &http.Client{Timeout: 5 * time.Second}

		baseline := liveTestFetchBaseline(t, router, "?range=24h&cursor_mode=true&include_live=1")
		incResp, incReader := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=24h&live_cursor="+url.QueryEscape(baseline.LiveCursor), nil)
		defer incResp.Body.Close()
		if first := readLiveTestFrame(t, incReader); first.kind != "ready" {
			t.Fatalf("expected ready, got %+v", first)
		}
		tail, err := io.ReadAll(incReader)
		if err != nil {
			t.Fatalf("incremental stream lifetime exit: %v", err)
		}
		if strings.Contains(string(tail), "event: reset") {
			t.Fatalf("lifetime exit must be clean EOF without reset, got %q", tail)
		}

		// 旧版无 live_cursor 连接不受增量流寿命限制。
		legacyResp, legacyReader := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=24h", nil)
		defer legacyResp.Body.Close()
		liveTestReadKind(t, legacyReader, "snapshot")
		time.Sleep(110 * time.Millisecond)
		added := liveTestInsert(t, db, []entities.UsageEvent{{Timestamp: t0.Add(-time.Second), Model: "still-open"}})
		notifier.NotifyUsageEventsCommitted(added)
		if frame := liveTestReadKind(t, legacyReader, "append"); len(frame.data["events"].([]any)) != 1 {
			t.Fatalf("legacy stream closed prematurely: %+v", frame)
		}
	})

	t.Run("cursor ahead of high id or deleted target emits invalid_cursor reset", func(t *testing.T) {
		clock.Store(&t0)
		restore := setUsageEventsLiveRuntimeForTest(func() time.Time { return *clock.Load() }, 0, 0, time.Hour, 20*time.Millisecond, 0)
		defer restore()

		// 情况 1：cursor.ID > H1
		hooked := &liveTestHookedProvider{
			UsageProvider: baseProvider,
			live:          liveProvider,
			highIDOverride: func(context.Context) (int64, error) {
				return 0, nil
			},
		}
		router := api.NewRouter(nil, nil, hooked, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{UsageEventsLive: notifier})
		server := httptest.NewServer(router)
		defer server.Close()
		client := &http.Client{Timeout: 5 * time.Second}

		baseline := liveTestFetchBaseline(t, router, "?range=24h&cursor_mode=true&include_live=1")
		decoded, _ := base64.RawURLEncoding.DecodeString(baseline.LiveCursor)
		parts := strings.Split(string(decoded), "|")
		aheadCursor := base64.RawURLEncoding.EncodeToString([]byte("v1|999999|" + parts[2] + "|" + parts[3]))
		resp, reader := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=24h&live_cursor="+url.QueryEscape(aheadCursor), nil)
		defer resp.Body.Close()
		if first := readLiveTestFrame(t, reader); first.kind != "ready" {
			t.Fatalf("expected ready, got %+v", first)
		}
		if reset := readLiveTestFrame(t, reader); reset.kind != "reset" || reset.data["code"] != "invalid_cursor" {
			t.Fatalf("expected reset(invalid_cursor) for cursor > H1, got %+v", reset)
		}

		// 情况 2：H1 行在并发清理中被删导致 LiveIDBatch 返回 count=0
		hooked.highIDOverride = func(context.Context) (int64, error) { return 999999, nil }
		hooked.idBatchHook = func(context.Context, servicedto.UsageFilter, int64, int64, int) ([]servicedto.UsageEventRecord, int64, int, error) {
			return nil, 0, 0, nil
		}
		zeroCursor := base64.RawURLEncoding.EncodeToString([]byte("v1|0|" + parts[2] + "|" + parts[3]))
		resp2, reader2 := liveTestConnect(t, client, server.URL+"/api/v1/usage/events/live?range=24h&live_cursor="+url.QueryEscape(zeroCursor), nil)
		defer resp2.Body.Close()
		if first := readLiveTestFrame(t, reader2); first.kind != "ready" {
			t.Fatalf("expected ready, got %+v", first)
		}
		if reset := readLiveTestFrame(t, reader2); reset.kind != "reset" || reset.data["code"] != "invalid_cursor" {
			t.Fatalf("expected reset(invalid_cursor) when target high missing, got %+v", reset)
		}
	})
}
