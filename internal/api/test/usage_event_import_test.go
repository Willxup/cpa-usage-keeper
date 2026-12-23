package test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	keeperapi "cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
	"gorm.io/gorm"
)

const (
	usageEventImportTestPath = "/api/v1/usage/events/import"
	usageEventImportTestCSV  = "timestamp,model,input_tokens,output_tokens\n"
)

func TestUsageEventImportHTTPAdminOnlyAndSeparateFromCostReads(t *testing.T) {
	db := openAPITestDatabase(t)
	syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: pricing.NewCatalog(pricing.EmptySnapshot())})
	gate := service.NewCostReadGate()
	resume, err := gate.BlockAndDrain(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer resume()
	sessions := auth.NewSessionManager(time.Hour)
	admin, _, err := sessions.Create()
	if err != nil {
		t.Fatal(err)
	}
	viewer, _, err := sessions.CreateAPIKeyViewer(42)
	if err != nil {
		t.Fatal(err)
	}
	config := keeperapi.AuthConfig{Enabled: true, LoginPassword: "test", BasePath: "/keeper"}
	router := keeperapi.NewRouter(nil, nil, nil, nil, config, keeperapi.NewAuthHandler(config, sessions), "/keeper",
		keeperapi.OptionalProviders{CostReadGate: gate, UsageEventImport: service.NewUsageEventImportService(syncer)})
	target := createUsageEventImportTarget(t, db)

	for _, tc := range []struct {
		name, token string
		want        int
	}{
		{"no session", "", http.StatusUnauthorized},
		{"viewer", viewer, http.StatusForbidden},
		{"admin", admin, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := usageEventImportRequest(t, "/keeper"+usageEventImportTestPath, "events.CSV",
				usageEventImportTestCSV+"2024-01-01T00:00:00Z,sample,1,2\n", target)
			if tc.token != "" {
				request.AddCookie(&http.Cookie{Name: standardSessionCookieName, Value: tc.token})
			}
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != tc.want {
				t.Fatalf("got %d (%s), want %d", response.Code, response.Body.String(), tc.want)
			}
			if tc.want == http.StatusOK {
				got := decodeUsageEventImportResult(t, response)
				if got.ImportedCount != 1 || got.SkippedCount != 0 || got.TotalRows != 1 {
					t.Fatalf("unexpected import result: %+v", got)
				}
			}
		})
	}
	var count int64
	if err := db.Model(&entities.UsageEvent{}).Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("expected only admin insertion, got %d, err=%v", count, err)
	}
}

func TestUsageEventImportHTTPReportsContractErrorsAndEmptyRows(t *testing.T) {
	db := openAPITestDatabase(t)
	target := createUsageEventImportTarget(t, db)
	withTarget := func(fields map[string]string) map[string]string {
		merged := map[string]string{"identity_id": target["identity_id"], "api_key_id": target["api_key_id"]}
		for field, value := range fields {
			merged[field] = value
		}
		return merged
	}
	deletedKey := entities.CPAAPIKey{APIKey: "sk-deleted", IsDeleted: true}
	if err := db.Create(&deletedKey).Error; err != nil {
		t.Fatal(err)
	}
	unknownStateKey := entities.CPAAPIKey{APIKey: "sk-unknown-state"}
	if err := db.Create(&unknownStateKey).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&unknownStateKey).UpdateColumn("is_deleted", nil).Error; err != nil {
		t.Fatal(err)
	}
	pluginKey := entities.CPAAPIKey{APIKey: helper.PluginAPIKeyGroupKey("plugin:default", "user"), SourceType: entities.CPAAPIKeySourcePlugin, AccessProvider: "plugin:default"}
	if err := db.Create(&pluginKey).Error; err != nil {
		t.Fatal(err)
	}
	syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: pricing.NewCatalog(pricing.EmptySnapshot())})
	router := keeperapi.NewRouter(nil, nil, nil, nil, keeperapi.AuthConfig{}, nil, "",
		keeperapi.OptionalProviders{UsageEventImport: service.NewUsageEventImportService(syncer)})
	validRow := "2024-01-01T00:00:00Z,sample,1,2\n"
	for _, tc := range []struct {
		name, fileName, content, code string
		fields                        map[string]string
	}{
		{"absent file", "", "", "invalid_file", target},
		{"file extension", "file.txt", usageEventImportTestCSV, "invalid_file", target},
		{"no header", "empty.csv", "\xEF\xBB\xBF\n,,,\n \n", "invalid_file", target},
		{"broken CSV after valid row", "file.csv", usageEventImportTestCSV + validRow + "\"unterminated", "invalid_file", target},
		{"broken XLSX", "file.xlsx", "bad ZIP", "invalid_file", target},
		{"missing header field", "missing.csv", "timestamp,model,input_tokens\n", "missing_headers", target},
		{"missing selection", "file.csv", usageEventImportTestCSV, "invalid_target", nil},
		{"missing API key", "file.csv", usageEventImportTestCSV, "invalid_target", withTarget(map[string]string{"api_key_id": " "})},
		{"non-integer identity", "file.csv", usageEventImportTestCSV, "invalid_target", withTarget(map[string]string{"identity_id": "0"})},
		{"missing identity", "file.csv", usageEventImportTestCSV, "invalid_target", withTarget(map[string]string{"identity_id": "999"})},
		{"ID overflow", "file.csv", usageEventImportTestCSV, "invalid_target", withTarget(map[string]string{"api_key_id": "9223372036854775808"})},
		{"deleted key", "file.csv", usageEventImportTestCSV, "invalid_target", withTarget(map[string]string{"api_key_id": strconv.FormatInt(deletedKey.ID, 10)})},
		{"key without active state", "file.csv", usageEventImportTestCSV, "invalid_target", withTarget(map[string]string{"api_key_id": strconv.FormatInt(unknownStateKey.ID, 10)})},
		{"plugin key", "file.csv", usageEventImportTestCSV, "invalid_target", withTarget(map[string]string{"api_key_id": strconv.FormatInt(pluginKey.ID, 10)})},
		{"too many data rows", "file.csv", usageEventImportTestCSV + validRow + strings.Repeat(",bad,1,2\n", 200_000), "row_limit_exceeded", target},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := usageEventImportRequest(t, usageEventImportTestPath, tc.fileName, tc.content, tc.fields)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			assertUsageEventImportHTTPError(t, response, http.StatusBadRequest, tc.code)
		})
	}
	var count int64
	if err := db.Model(&entities.UsageEvent{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("invalid files left %d events, err=%v", count, err)
	}
	request := usageEventImportRequest(t, usageEventImportTestPath, "empty.csv", usageEventImportTestCSV+",,,\n\n\t  \n", target)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	result := decodeUsageEventImportResult(t, response)
	if result.TotalRows != 0 || result.ImportedCount != 0 || result.SkippedCount != 0 || len(result.SkippedRows) != 0 {
		t.Fatalf("expected empty success: %+v", result)
	}
}

func TestUsageEventImportHTTPLimitsWholeRequest(t *testing.T) {
	db := openAPITestDatabase(t)
	syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: pricing.NewCatalog(pricing.EmptySnapshot())})
	router := keeperapi.NewRouter(nil, nil, nil, nil, keeperapi.AuthConfig{}, nil, "",
		keeperapi.OptionalProviders{UsageEventImport: service.NewUsageEventImportService(syncer)})
	target := createUsageEventImportTarget(t, db)

	const requestLimit = service.UsageEventImportMaxRequestBytes + (64 << 10)
	// 恰好 32 MiB 的单文件因包含 multipart 封装头尾，整包超过 32 MiB 但仍在 64 KiB 余量内应正常放行。
	exactMaxContent := usageEventImportSizedBlankCSV(service.UsageEventImportMaxRequestBytes)
	exactResp := httptest.NewRecorder()
	router.ServeHTTP(exactResp, usageEventImportRequest(t, usageEventImportTestPath, "exact-32m.csv", exactMaxContent, target))
	if got := decodeUsageEventImportResult(t, exactResp); got.TotalRows != 0 || got.ImportedCount != 0 {
		t.Fatalf("expected exact 32 MiB file to succeed, got %+v", got)
	}

	// 单文件本体超过 32 MiB 时即使整包仍在 32 MiB + 64 KiB 内也必须拒绝。
	overFileResp := httptest.NewRecorder()
	router.ServeHTTP(overFileResp, usageEventImportRequest(t, usageEventImportTestPath, "over-32m.csv", exactMaxContent+" ", target))
	assertUsageEventImportHTTPError(t, overFileResp, http.StatusRequestEntityTooLarge, "file_too_large")

	for _, chunked := range []bool{false, true} {
		request := usageEventImportRequest(t, usageEventImportTestPath, "file.csv", usageEventImportTestCSV, target)
		if chunked {
			// multipart 合法结束后追加数据，大小限制必须覆盖整个请求。
			request.Body = io.NopCloser(io.MultiReader(request.Body, io.LimitReader(usageEventImportPadding{}, requestLimit)))
			request.ContentLength = -1
			request.TransferEncoding = []string{"chunked"}
		} else {
			request.ContentLength = requestLimit + 1
		}
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		assertUsageEventImportHTTPError(t, response, http.StatusRequestEntityTooLarge, "file_too_large")
	}
}

func usageEventImportSizedBlankCSV(totalBytes int) string {
	var builder strings.Builder
	builder.Grow(totalBytes)
	builder.WriteString(usageEventImportTestCSV)
	blankLine := strings.Repeat(" ", 4095) + "\n"
	remaining := totalBytes - builder.Len()
	for remaining >= len(blankLine) {
		builder.WriteString(blankLine)
		remaining -= len(blankLine)
	}
	if remaining > 0 {
		builder.WriteString(strings.Repeat(" ", remaining))
	}
	return builder.String()
}

type usageEventImportPadding struct{}

func (usageEventImportPadding) Read(buffer []byte) (int, error) {
	clear(buffer)
	return len(buffer), nil
}

func TestUsageEventImportHTTPBusy(t *testing.T) {
	db := openAPITestDatabase(t)
	syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: pricing.NewCatalog(pricing.EmptySnapshot())})
	router := keeperapi.NewRouter(nil, nil, nil, nil, keeperapi.AuthConfig{}, nil, "",
		keeperapi.OptionalProviders{UsageEventImport: service.NewUsageEventImportService(syncer)})
	target := createUsageEventImportTarget(t, db)
	body := usageEventImportTestCSV + "2024-01-01T00:00:00Z,sample,1,2\n"
	first := usageEventImportRequest(t, usageEventImportTestPath, "busy.csv", body, target)
	blocked := &blockingUsageEventImportBody{ReadCloser: first.Body, started: make(chan struct{}), ready: make(chan struct{})}
	release := sync.OnceFunc(func() { close(blocked.ready) })
	defer release()
	first.Body = blocked
	firstResponse := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		router.ServeHTTP(firstResponse, first)
		close(done)
	}()
	waitForCostReadTestSignal(t, blocked.started, "import did not start reading the upload")
	second := httptest.NewRecorder()
	router.ServeHTTP(second, usageEventImportRequest(t, usageEventImportTestPath, "other.csv", body, target))
	assertUsageEventImportHTTPError(t, second, http.StatusConflict, "import_busy")

	// 上传中可停稳写入，完成读取的导入随后应立即收到 costs_busy。
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	resume, err := syncer.PauseUsageWork(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer resume()
	release()
	waitForCostReadTestSignal(t, done, "upload did not fail promptly while usage work is paused")
	assertUsageEventImportHTTPError(t, firstResponse, http.StatusServiceUnavailable, "costs_busy")

	resume()
	response := httptest.NewRecorder()
	router.ServeHTTP(response, usageEventImportRequest(t, usageEventImportTestPath, "retry.csv", body, target))
	if got := decodeUsageEventImportResult(t, response); got.ImportedCount != 1 {
		t.Fatalf("import did not recover after resume: %+v", got)
	}
}

func TestUsageEventImportHTTPReportsIncompleteBatches(t *testing.T) {
	db := openAPITestDatabase(t)
	syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: pricing.NewCatalog(pricing.EmptySnapshot())})
	router := keeperapi.NewRouter(nil, nil, nil, nil, keeperapi.AuthConfig{}, nil, "",
		keeperapi.OptionalProviders{UsageEventImport: service.NewUsageEventImportService(syncer)})
	target := createUsageEventImportTarget(t, db)
	if err := db.Exec(`CREATE TRIGGER abort_import_request BEFORE INSERT ON usage_events WHEN NEW.request_id = 'reject'
		BEGIN SELECT RAISE(ABORT, 'reject batch'); END`).Error; err != nil {
		t.Fatal(err)
	}
	var file strings.Builder
	file.WriteString("timestamp,model,input_tokens,output_tokens,request_id\n")
	for i := range 1000 {
		file.WriteString("2024-01-01T00:00:00Z,m,1,2,ok-" + strconv.Itoa(i) + "\n")
	}
	// 按时间排序后第二批才会触发失败，前 1000 条已提交。
	file.WriteString("2024-01-01T00:00:01Z,m,1,2,reject\n")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, usageEventImportRequest(t, usageEventImportTestPath, "partial.csv", file.String(), target))
	if got := decodeUsageEventImportResult(t, response); got.ImportedCount != 1000 || !got.Incomplete || got.TotalRows != 1001 {
		t.Fatalf("expected incomplete result with committed count, got %+v", got)
	}

	// 首批即失败时没有任何记录写入，仍按普通内部错误返回。
	response = httptest.NewRecorder()
	router.ServeHTTP(response, usageEventImportRequest(t, usageEventImportTestPath, "first.csv",
		usageEventImportTestCSV[:len(usageEventImportTestCSV)-1]+",request_id\n2024-01-02T00:00:00Z,m,1,2,reject\n", target))
	if response.Code != http.StatusInternalServerError || strings.Contains(response.Body.String(), "incomplete") {
		t.Fatalf("expected internal error without partial result, got %d %s", response.Code, response.Body.String())
	}
}

func TestUsageEventImportRoundTripFromCSVExportDedupesOnlineEvents(t *testing.T) {
	db := openAPITestDatabase(t)
	now := time.Now().UTC().Truncate(time.Second)

	identities := []entities.UsageIdentity{
		{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "rt-oauth-idx", Name: "OAuth Account", Provider: "codex"},
		{AuthType: entities.UsageIdentityAuthTypeAIProvider, Identity: "rt-provider-idx", Name: "Mirror Provider", Provider: "openai"},
	}
	if err := db.Create(&identities).Error; err != nil {
		t.Fatal(err)
	}
	keys := []entities.CPAAPIKey{
		{APIKey: "sk-roundtrip-alpha11", KeyAlias: "=Team Ops", SourceType: entities.CPAAPIKeySourceNative},
		{APIKey: "sk-roundtrip-beta222", KeyAlias: "", SourceType: entities.CPAAPIKeySourceNative},
		{APIKey: helper.PluginAPIKeyGroupKey("plugin:rt", "user-1"), KeyAlias: "Plugin Alias", SourceType: entities.CPAAPIKeySourcePlugin, AccessProvider: "plugin:rt"},
	}
	if err := db.Create(&keys).Error; err != nil {
		t.Fatal(err)
	}

	cost, available := 0.0, true
	onlineEvents := []entities.UsageEvent{
		{
			EventKey: "online-with-exec", APIGroupKey: keys[0].APIKey, AuthType: "oauth", AuthIndex: identities[0].Identity,
			Source: identities[0].Name, Provider: identities[0].Provider, Endpoint: "POST /v1/responses",
			Model: "gpt-5", ResponseModel: "gpt-5", ServiceTier: "auto", ReasoningEffort: "medium",
			RequestID: "req-rt-1", ExecutionID: new("exec-rt-1"), SessionID: "sess-rt-1",
			Timestamp: now.Add(-30 * time.Minute), InputTokens: 120, OutputTokens: 40, CacheReadTokens: 20, CacheCreationTokens: 10,
			ReasoningTokens: 5, TotalTokens: 160, LatencyMS: 900, TTFTMS: new(int64(120)), StatusCode: new(200), Stream: new(true),
			CostUSD: &cost, CostAvailable: &available,
		},
		{
			EventKey: "online-no-exec", APIGroupKey: keys[1].APIKey, AuthType: "apikey", AuthIndex: identities[1].Identity,
			Source: identities[1].Name, Provider: "openai-compatibility", Endpoint: "POST /v1/chat/completions",
			Model: "claude-sonnet", RequestID: "req-rt-2", SessionID: "sess-rt-2",
			Timestamp: now.Add(-20 * time.Minute), InputTokens: 80, OutputTokens: 30, TotalTokens: 110,
			LatencyMS: 500, StatusCode: new(200), Failed: false, CostUSD: &cost, CostAvailable: &available,
		},
		{
			EventKey: "online-plugin", APIGroupKey: keys[2].APIKey, AuthType: "oauth", AuthIndex: identities[0].Identity,
			Source: identities[0].Name, Provider: identities[0].Provider, Endpoint: "POST /v1/responses",
			Model: "gpt-5", RequestID: "req-rt-3", ExecutionID: new("exec-rt-3"), SessionID: "sess-rt-3",
			Timestamp: now.Add(-10 * time.Minute), InputTokens: 50, OutputTokens: 15, TotalTokens: 65,
			LatencyMS: 300, StatusCode: new(500), Failed: true, CostUSD: &cost, CostAvailable: &available,
		},
	}
	if _, _, err := repository.InsertUsageEvents(db, onlineEvents); err != nil {
		t.Fatal(err)
	}

	catalog := pricing.NewCatalog(pricing.EmptySnapshot())
	syncer := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{PricingCatalog: catalog})
	router := keeperapi.NewRouter(nil, nil, service.NewUsageService(db, catalog), nil, keeperapi.AuthConfig{}, nil, "", keeperapi.OptionalProviders{
		UsageIdentity:    service.NewUsageIdentityService(db),
		CPAAPIKeys:       service.NewCPAAPIKeyService(db),
		UsageEventImport: service.NewUsageEventImportService(syncer),
	})

	exportResp := serveAPIGet(router, "/api/v1/usage/events/export?range=24h&format=csv")
	if exportResp.Code != http.StatusOK {
		t.Fatalf("export failed: status=%d body=%s", exportResp.Code, exportResp.Body.String())
	}
	exportedCSV := exportResp.Body.String()
	for _, secret := range []string{keys[0].APIKey, keys[1].APIKey, keys[2].APIKey} {
		if strings.Contains(exportedCSV, secret) {
			t.Fatalf("exported CSV leaked raw api key %q: %s", secret, exportedCSV)
		}
	}
	for _, want := range []string{
		"api_key,api_key_alias,cpa_api_key_id",
		"request_id,execution_id,session_id",
		"executor_type,provider,result",
		",openai-compatibility,success,",
		helper.CPAAPIKeyMaskedDisplayKey(keys[0]),
		"'=Team Ops",
		"req-rt-1,exec-rt-1,sess-rt-1",
		"req-rt-2,,sess-rt-2",
		"req-rt-3,exec-rt-3,sess-rt-3",
	} {
		if !strings.Contains(exportedCSV, want) {
			t.Fatalf("exported CSV missing %q: %s", want, exportedCSV)
		}
	}

	importResp := httptest.NewRecorder()
	// 导回时整份文件关联到另一组凭证与 Key，查重只看请求本身，已存在的记录全部按重复跳过。
	router.ServeHTTP(importResp, usageEventImportRequest(t, usageEventImportTestPath, "exported.csv", exportedCSV, createUsageEventImportTarget(t, db)))
	result := decodeUsageEventImportResult(t, importResp)
	if result.TotalRows != len(onlineEvents) || result.ImportedCount != 0 || result.SkippedCount != len(onlineEvents) ||
		len(result.SkippedRows) != len(onlineEvents) || result.SkippedRows[0].Reason != "duplicate" || result.SkippedRows[len(onlineEvents)-1].Reason != "duplicate" {
		t.Fatalf("expected 100%% duplicate on round-trip export->import, got %+v\ncsv:\n%s", result, exportedCSV)
	}
	var count int64
	if err := db.Model(&entities.UsageEvent{}).Count(&count).Error; err != nil || count != int64(len(onlineEvents)) {
		t.Fatalf("round-trip import mutated event count: got %d, want %d, err=%v", count, len(onlineEvents), err)
	}
}

func TestUsageEventCSVExportImportKeepsSessionHierarchy(t *testing.T) {
	source, db, _ := sessionAPISetup(t)
	at := time.Now().Add(-time.Hour)
	root := "=root"
	events := []entities.UsageEvent{
		{APIGroupKey: "sk-private-session-caller", SessionID: root, Timestamp: at, Model: "gpt-5", InputTokens: 3, OutputTokens: 4, CostUSD: new(0.0), CostAvailable: new(true)},
		{APIGroupKey: "sk-private-session-caller", SessionID: "child", ParentSessionID: &root, Timestamp: at.Add(time.Minute), Model: "gpt-5", InputTokens: 5, OutputTokens: 6, CostUSD: new(0.0), CostAvailable: new(true)},
	}
	if err := db.Create(&events).Error; err != nil {
		t.Fatal(err)
	}
	export := serveAPIGet(source, "/api/v1/usage/events/export?range=24h&format=csv")
	if export.Code != http.StatusOK {
		t.Fatalf("export failed: %d %s", export.Code, export.Body.String())
	}

	// 导入空库才能检验父子关系，同库回导会因查重而跳过所有行。
	target := openAPITestDatabase(t)
	catalog := pricing.NewCatalog(pricing.EmptySnapshot())
	syncer := service.NewSyncServiceWithOptions(target, service.SyncServiceOptions{PricingCatalog: catalog})
	router := keeperapi.NewRouter(nil, nil, service.NewUsageService(target, catalog), nil, keeperapi.AuthConfig{}, nil, "", keeperapi.OptionalProviders{
		UsageEventImport: service.NewUsageEventImportService(syncer),
	})
	response := httptest.NewRecorder()
	router.ServeHTTP(response, usageEventImportRequest(t, usageEventImportTestPath, "sessions.csv", export.Body.String(), createUsageEventImportTarget(t, target)))
	if result := decodeUsageEventImportResult(t, response); result.ImportedCount != 2 {
		t.Fatalf("expected both requests to be imported, got %+v", result)
	}
	sessions := serveAPIGet(router, "/api/v1/usage/sessions?range=24h")
	if sessions.Code != http.StatusOK {
		t.Fatalf("session query failed: %d %s", sessions.Code, sessions.Body.String())
	}
	var page struct {
		Sessions []struct {
			RootSessionID string `json:"root_session_id"`
			SubagentCount int    `json:"subagent_count"`
			TotalCount    int    `json:"total_count"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal(sessions.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	if len(page.Sessions) != 1 || page.Sessions[0].RootSessionID != root || page.Sessions[0].SubagentCount != 1 || page.Sessions[0].TotalCount != 2 {
		t.Fatalf("expected a single root with its child after CSV import, got %+v", page.Sessions)
	}
}

type blockingUsageEventImportBody struct {
	io.ReadCloser
	started, ready chan struct{}
	once           sync.Once
}

func (b *blockingUsageEventImportBody) Read(buffer []byte) (int, error) {
	b.once.Do(func() { close(b.started) })
	<-b.ready
	return b.ReadCloser.Read(buffer)
}

// createUsageEventImportTarget 创建导入必选的凭证与原生 API Key，返回对应的表单字段。
func createUsageEventImportTarget(t *testing.T, db *gorm.DB) map[string]string {
	t.Helper()
	identity := entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "import-target", Name: "Import target"}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatal(err)
	}
	key := entities.CPAAPIKey{APIKey: "sk-import-target", SourceType: entities.CPAAPIKeySourceNative}
	if err := db.Create(&key).Error; err != nil {
		t.Fatal(err)
	}
	return map[string]string{"identity_id": strconv.FormatInt(identity.ID, 10), "api_key_id": strconv.FormatInt(key.ID, 10)}
}

func usageEventImportRequest(t *testing.T, path, filename, content string, fields map[string]string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if filename != "" {
		part, err := form.CreateFormFile("file", filename)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(part, content); err != nil {
			t.Fatal(err)
		}
	}
	for field, value := range fields {
		if err := form.WriteField(field, value); err != nil {
			t.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, path, &body)
	request.Header.Set("Content-Type", form.FormDataContentType())
	request.Header.Set(requestIntentHeaderName, requestIntentHeaderValueFetch)
	return request
}

func assertUsageEventImportHTTPError(t *testing.T, response *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	var body map[string]string
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != status ||
		len(body) != 2 || body["code"] != code || body["error"] == "" {
		t.Fatalf("got %d %s, want %d %s (JSON error: %v)", response.Code, response.Body.String(), status, code, err)
	}
}

func decodeUsageEventImportResult(t *testing.T, response *httptest.ResponseRecorder) service.UsageEventImportResult {
	t.Helper()
	var result service.UsageEventImportResult
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || response.Code != http.StatusOK ||
		result.SkippedRows == nil {
		t.Fatalf("expected import JSON with initialized skipped rows, got %d %s, err=%v", response.Code, response.Body.String(), err)
	}
	return result
}
