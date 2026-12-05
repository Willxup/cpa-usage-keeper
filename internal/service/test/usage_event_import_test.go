package test

import (
	"bytes"
	"encoding/csv"
	"math"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
	"gorm.io/gorm"
)

const usageImportCSVHeader = "timestamp,model,input_tokens,output_tokens"

func importUsageEventFile(t *testing.T, importer *service.UsageEventImportService, opts service.UsageEventImportFile, content string) service.UsageEventImportResult {
	t.Helper()
	opts.Reader, opts.Size = strings.NewReader(content), int64(len(content))
	result, err := importer.Import(t.Context(), func() (service.UsageEventImportFile, error) { return opts, nil })
	if err != nil {
		t.Fatalf("import %s: %v", opts.Name, err)
	}
	return result
}

// createUsageImportTarget 创建导入必选的凭证（未保存时）与原生 API Key，返回已填好两者 ID 的导入参数。
func createUsageImportTarget(t *testing.T, db *gorm.DB, identity *entities.UsageIdentity, apiKey string) service.UsageEventImportFile {
	t.Helper()
	if identity.ID == 0 {
		if err := db.Create(identity).Error; err != nil {
			t.Fatal(err)
		}
	}
	key := entities.CPAAPIKey{APIKey: apiKey, SourceType: entities.CPAAPIKeySourceNative}
	if err := db.Create(&key).Error; err != nil {
		t.Fatal(err)
	}
	return service.UsageEventImportFile{IdentityID: strconv.FormatInt(identity.ID, 10), APIKeyID: strconv.FormatInt(key.ID, 10)}
}

// usageImportSkipCounts 按原因汇总结果中列出的跳过行；只适用于跳过行未超过列出上限的用例。
func usageImportSkipCounts(result service.UsageEventImportResult) map[string]int {
	counts := make(map[string]int)
	for _, row := range result.SkippedRows {
		counts[row.Reason]++
	}
	return counts
}

func usageImportFile(target service.UsageEventImportFile, name string) service.UsageEventImportFile {
	target.Name = name
	return target
}

func TestUsageEventImportCSVValidationAndSelectedTarget(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	ctx := t.Context()
	now := time.Date(2026, 12, 3, 11, 15, 0, 0, time.UTC)
	identity := entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "selected-index", Name: "OAuth account", Provider: "codex"}
	target := createUsageImportTarget(t, db, &identity, "sk-native-example")
	price := entities.ModelPriceSetting{
		Model: "priced", PricingStyle: entities.ModelPricingStyleOpenAI, PromptPricePer1M: 1,
		CompletionPricePer1M: 2, CacheReadPricePer1M: 0.5, CacheWritePricePer1M: 0.75,
	}
	if err := db.Create(&price).Error; err != nil {
		t.Fatal(err)
	}
	snapshot, err := repository.LoadPricingSnapshot(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		Now: func() time.Time { return now }, PricingCatalog: pricing.NewCatalog(snapshot),
	}))

	// 表头大小写、列顺序、BOM、物理空行和 CSV 多行字段均走实际服务入口；凭证与 Key 相关列一律忽略。
	at := now.Add(-time.Hour).Add(123 * time.Millisecond)
	fields := strings.Split("  MODEL  ,input_tokens,Timestamp, OUTPUT_TOKENS ,cache_read_tokens,cache_creation_tokens,reasoning_tokens,auth_type,auth_index,source,cpa_api_key_id,api_key,api_key_alias,failed,result,executor_type,provider,endpoint,model_alias,response_model,reasoning_effort,service_tier,effective_service_tier,response_service_tier,client_ip,x_forwarded_for,user_agent,status_code,stream,generate,latency_ms,ttft_ms,request_id,execution_id,trace_id,session_id,parent_session_id,node_kind,is_fork,is_compaction,id,cost_usd,cost_available,total_tokens,cached_tokens,is_identity_deleted,source_type", ",")
	rows := []struct {
		values map[string]string
		reason string
	}{
		{values: map[string]string{
			"model": " priced ", "auth_type": "apikey", "auth_index": "other-index", "source": "Other source",
			"cpa_api_key_id": "999", "api_key": "sk-*********ignored", "api_key_alias": "Other key",
			"cache_read_tokens": "3", "cache_creation_tokens": "2", "reasoning_tokens": "4",
			"request_id": "csv-request", "execution_id": "csv-execution", "trace_id": "trace", "session_id": "session",
			"parent_session_id": "parent", "node_kind": "branch", "is_fork": "true", "is_compaction": "false",
			"stream": "1", "status_code": "201", "latency_ms": "40", "ttft_ms": "35", "failed": "false", "result": "failed",
			"executor_type": "Executor", "endpoint": "/v1/responses", "model_alias": "alias", "response_model": "response",
			"reasoning_effort": "high", "service_tier": "requested", "effective_service_tier": "effective", "response_service_tier": "actual",
			"client_ip": "192.0.2.1", "x_forwarded_for": "'+forwarded", "user_agent": "'  @agent\ncomment",
			"id": "7000", "cost_usd": "1234.5", "cost_available": "false", "total_tokens": "9999", "cached_tokens": "9999",
			"is_identity_deleted": "false", "source_type": "provider",
		}},
		{},
		{values: map[string]string{"timestamp": "", "request_id": "missing"}, reason: "missing_required"},
		{values: map[string]string{"timestamp": "0"}, reason: "invalid_time"},
		{values: map[string]string{"timestamp": "1969-12-31T23:59:59.900Z"}, reason: "invalid_time"},
		{values: map[string]string{"timestamp": now.Add(time.Nanosecond).Format(time.RFC3339Nano)}, reason: "future_time"},
		{values: map[string]string{"timestamp": strconv.FormatInt(at.UnixMilli(), 10), "request_id": "defaults", "result": "error", "generate": "false"}},
		{values: map[string]string{"input_tokens": "1.2"}, reason: "invalid_tokens"},
		{values: map[string]string{"input_tokens": "-1"}, reason: "invalid_tokens"},
		{values: map[string]string{"cache_read_tokens": "7", "cache_creation_tokens": "4"}, reason: "invalid_tokens"},
		{values: map[string]string{"reasoning_tokens": "7"}, reason: "invalid_tokens"},
		{values: map[string]string{"input_tokens": strconv.FormatInt(math.MaxInt64, 10)}, reason: "invalid_tokens"},
		{values: map[string]string{"ttft_ms": "11", "latency_ms": "10"}, reason: "invalid_field"},
		{values: map[string]string{"status_code": "600"}, reason: "invalid_field"},
		{values: map[string]string{"failed": "maybe"}, reason: "invalid_field"},
		{values: map[string]string{"timestamp": strconv.FormatInt(at.Unix(), 10), "request_id": "by-seconds", "provider": "openai", "result": "success", "input_tokens": "10", "output_tokens": "6", "cache_read_tokens": "6", "cache_creation_tokens": "4", "reasoning_tokens": "6"}},
		{},
	}

	var content bytes.Buffer
	content.WriteString("\xEF\xBB\xBF")
	csvWriter := csv.NewWriter(&content)
	if err := csvWriter.Write(fields); err != nil {
		t.Fatal(err)
	}
	expected := service.UsageEventImportResult{ImportedCount: 3, SkippedRows: []service.UsageEventImportSkippedRow{}}
	line := 2
	for _, row := range rows {
		record := make([]string, len(fields))
		if row.values != nil {
			expected.TotalRows++
			for i, header := range fields {
				switch field := strings.ToLower(strings.TrimSpace(header)); field {
				case "timestamp":
					record[i] = at.Format(time.RFC3339Nano)
				case "model":
					record[i] = "unpriced"
				case "input_tokens":
					record[i] = "10"
				case "output_tokens":
					record[i] = "6"
				}
				if value, ok := row.values[strings.ToLower(strings.TrimSpace(header))]; ok {
					record[i] = value
				}
			}
		}
		if row.reason != "" {
			expected.SkippedCount++
			expected.SkippedRows = append(expected.SkippedRows, service.UsageEventImportSkippedRow{Row: line, Reason: row.reason})
		}
		if err := csvWriter.Write(record); err != nil {
			t.Fatal(err)
		}
		// 跳过行号按记录起始的物理行计算，多行字段会占用后续行号。
		line += 1 + strings.Count(row.values["user_agent"], "\n")
	}
	csvWriter.Flush()
	if err := csvWriter.Error(); err != nil {
		t.Fatal(err)
	}
	target.IdentityID = " " + target.IdentityID + " "
	result := importUsageEventFile(t, importer, usageImportFile(target, "events.CsV"), content.String())
	if !reflect.DeepEqual(result, expected) {
		t.Fatalf("unexpected import result\n got: %+v\nwant: %+v", result, expected)
	}

	var stored []entities.UsageEvent
	if err := db.Order("id").Find(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if len(stored) != 3 || stored[0].RequestID != "by-seconds" || !stored[0].Timestamp.Equal(time.Unix(at.Unix(), 0)) {
		t.Fatalf("expected three chronologically sorted rows, got %+v", stored)
	}
	byRequest := make(map[string]entities.UsageEvent, len(stored))
	for _, event := range stored {
		// 每一行都关联到所选凭证与 API Key，文件中的凭证与 Key 列不参与。
		if event.AuthType != "oauth" || event.AuthIndex != "selected-index" || event.Source != "OAuth account" ||
			event.APIGroupKey != "sk-native-example" || !reflect.DeepEqual(event.IsNativeKey, new(true)) || event.AccessProvider != nil {
			t.Fatalf("event was not associated with the selected target: %+v", event)
		}
		byRequest[event.RequestID] = event
	}
	event := byRequest["csv-request"]
	if event.Model != "priced" || event.ID <= 0 || event.ID == 7000 || event.EventKey != event.RequestID || !event.Timestamp.Equal(at) || event.Provider != "codex" {
		t.Fatalf("unexpected canonical event fields: %+v", event)
	}
	if event.Failed || !reflect.DeepEqual(event.Stream, new(true)) || !reflect.DeepEqual(event.Generate, new(true)) ||
		!reflect.DeepEqual(event.StatusCode, new(201)) || event.LatencyMS != 40 || !reflect.DeepEqual(event.TTFTMS, new(int64(35))) ||
		event.CachedTokens != 3 || event.CacheReadTokens != 3 || event.CacheCreationTokens != 2 || event.ReasoningTokens != 4 || event.TotalTokens != 16 ||
		event.CostUSD == nil || math.Abs(*event.CostUSD-0.000020) > 1e-12 || !reflect.DeepEqual(event.CostAvailable, new(true)) {
		t.Fatalf("invalid token, cost or status storage: %+v", event)
	}
	if !reflect.DeepEqual(event.TraceID, new("trace")) || event.SessionID != "session" || !reflect.DeepEqual(event.ParentSessionID, new("parent")) ||
		!reflect.DeepEqual(event.NodeKind, new("branch")) || !reflect.DeepEqual(event.IsFork, new(true)) || !reflect.DeepEqual(event.IsCompaction, new(false)) ||
		!reflect.DeepEqual(event.UserAgent, new("@agent\ncomment")) || !reflect.DeepEqual(event.XForwardedFor, new("+forwarded")) ||
		!reflect.DeepEqual(event.ClientIP, new("192.0.2.1")) || !reflect.DeepEqual(event.ModelAlias, new("alias")) ||
		event.ExecutorType != "Executor" || event.Endpoint != "/v1/responses" || event.ResponseModel != "response" || event.ReasoningEffort != "high" ||
		event.ServiceTier != "requested" || event.EffectiveServiceTier != "effective" || event.ResponseServiceTier != "actual" {
		t.Fatalf("optional fields were not preserved: %+v", event)
	}
	defaults := byRequest["defaults"]
	if !defaults.Failed || !reflect.DeepEqual(defaults.Generate, new(false)) || defaults.ParentSessionID != nil ||
		!reflect.DeepEqual(defaults.CostAvailable, new(false)) || !reflect.DeepEqual(defaults.CostUSD, new(float64(0))) {
		t.Fatalf("default or unpriced event differs: %+v", defaults)
	}
	if event := byRequest["by-seconds"]; event.Provider != "openai" || event.Failed {
		t.Fatalf("explicit provider was not preserved: %+v", event)
	}
}

func TestUsageEventImportDedupeIgnoresSelectedTarget(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	first := createUsageImportTarget(t, db, &entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "first", Name: "First", Provider: "codex"}, "sk-first-target")
	second := createUsageImportTarget(t, db, &entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeAIProvider, Identity: "second", Name: "Second", Provider: "claude"}, "sk-second-target")
	importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		Now: func() time.Time { return now }, PricingCatalog: emptyPricingCatalogForTest(),
	}))
	// 文件不含 provider，两次导入补齐的 provider 不同；没有请求 ID 的行使用内容指纹作为事件键。
	csv := usageImportCSVHeader + ",execution_id,executor_type\n" +
		"2026-12-03T08:30:00Z,with-execution,1,1,exec-1,\n" +
		"2026-12-03T08:31:00Z,without-execution,1,1,,\n" +
		"2026-12-03T08:32:00Z,prewarm,0,0,,CodexWebsocketsExecutor\n"
	if result := importUsageEventFile(t, importer, usageImportFile(first, "events.csv"), csv); result.ImportedCount != 3 {
		t.Fatalf("expected three imported rows: %+v", result)
	}
	retry := importUsageEventFile(t, importer, usageImportFile(second, "events.csv"), csv)
	if retry.ImportedCount != 0 || usageImportSkipCounts(retry)["duplicate"] != 3 {
		t.Fatalf("re-import with another target should be duplicate: %+v", retry)
	}

	var stored []entities.UsageEvent
	if err := db.Order("id").Find(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if len(stored) != 3 || stored[0].EventKey != "exec-1" || len(stored[1].EventKey) != 64 || len(stored[2].EventKey) != 64 {
		t.Fatalf("unexpected stored events or event keys: %+v", stored)
	}
	for _, event := range stored {
		if event.AuthIndex != "first" || event.APIGroupKey != "sk-first-target" || event.Provider != "codex" {
			t.Fatalf("re-import changed the original association: %+v", event)
		}
	}
	if stored[2].Generate == nil || *stored[2].Generate {
		t.Fatalf("websocket prewarm should not count as generation: %+v", stored[2])
	}
}

func TestUsageEventImportAcceptsOffsetsWithoutColon(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	target := createUsageImportTarget(t, db, &entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "offset", Name: "Offset"}, "sk-offset-target")
	importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		Now: func() time.Time { return now }, PricingCatalog: emptyPricingCatalogForTest(),
	}))
	// 不带冒号的偏移与带冒号的写法等价；缺少秒的时间仍按无法识别跳过。
	csv := usageImportCSVHeader + ",request_id\n" +
		"2026-06-15T14:30:17+0800,m,1,1,basic-offset\n" +
		"2026-06-15 14:30:17.250-0530,m,1,1,fraction-offset\n" +
		"2026-06-15T14:30+0800,m,1,1,missing-seconds\n"
	result := importUsageEventFile(t, importer, usageImportFile(target, "offsets.csv"), csv)
	if result.ImportedCount != 2 || !reflect.DeepEqual(result.SkippedRows, []service.UsageEventImportSkippedRow{{Row: 4, Reason: "invalid_time"}}) {
		t.Fatalf("unexpected offset import result: %+v", result)
	}
	var stored []entities.UsageEvent
	if err := db.Order("id").Find(&stored).Error; err != nil {
		t.Fatal(err)
	}
	want := map[string]time.Time{
		"basic-offset":    time.Date(2026, 6, 15, 6, 30, 17, 0, time.UTC),
		"fraction-offset": time.Date(2026, 6, 15, 20, 0, 17, 250_000_000, time.UTC),
	}
	for _, event := range stored {
		if at, ok := want[event.RequestID]; !ok || !event.Timestamp.Equal(at) {
			t.Fatalf("event %q timestamp = %s, want %s", event.RequestID, event.Timestamp.Format(time.RFC3339Nano), at.Format(time.RFC3339Nano))
		}
	}
}
