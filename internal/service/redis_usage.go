package service

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unsafe"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/timeutil"
)

// DecodedRedisUsageMessage 保存单条消息解码后的事件、可选 Quota Header 快照及插件 Key 标记。
type DecodedRedisUsageMessage struct {
	Event       entities.UsageEvent
	Snapshot    *quota.UsageHeaderSnapshot
	IsPluginKey bool
}

// DecodeRedisUsageMessage 将 redis_inboxes.raw_message 原样解码为 usage_events 入库实体。
func DecodeRedisUsageMessage(message string, fetchedAt time.Time) (entities.UsageEvent, json.RawMessage, error) {
	event, raw, _, err := DecodeRedisUsageMessageWithHeaders(message, fetchedAt)
	return event, raw, err
}

// DecodeRedisUsageMessageWithHeaders 解码 usage event，并在 OAuth 响应携带 headers 时抽取 quota cache 更新快照。
func DecodeRedisUsageMessageWithHeaders(message string, fetchedAt time.Time) (entities.UsageEvent, json.RawMessage, *quota.UsageHeaderSnapshot, error) {
	raw := json.RawMessage(message)
	decoded, err := DecodeRedisUsageMessageBytesWithHeaders(raw, fetchedAt)
	if err != nil {
		if decoded.Event.ExecutionID == nil && raw != nil && strings.Contains(err.Error(), "execution_id is required") {
			return entities.UsageEvent{}, raw, nil, err
		}
		return entities.UsageEvent{}, nil, nil, err
	}
	return decoded.Event, raw, decoded.Snapshot, nil
}

// DecodeRedisUsageMessageBytesWithHeaders 直接从原始 JSON 字节解码，避免 string→[]byte 拷贝并附带插件 Key 标记。
func DecodeRedisUsageMessageBytesWithHeaders(raw []byte, fetchedAt time.Time) (DecodedRedisUsageMessage, error) {
	var payload queuedUsageDetail
	if err := json.Unmarshal(raw, &payload); err != nil {
		return DecodedRedisUsageMessage{}, fmt.Errorf("decode redis usage message: %w", err)
	}
	if payload.ExecutionID == nil || *payload.ExecutionID == "" {
		return DecodedRedisUsageMessage{}, fmt.Errorf("decode redis usage message: execution_id is required")
	}
	event, isPluginKey := payload.toUsageEvent(fetchedAt)
	return DecodedRedisUsageMessage{
		Event:       event,
		Snapshot:    payload.toUsageHeaderSnapshot(event),
		IsPluginKey: isPluginKey,
	}, nil
}

// decodeRedisUsageMessageStringFast 供内部批处理使用：在解码期间只读借用 string 底层字节，省去整条 JSON 拷贝。
func decodeRedisUsageMessageStringFast(message string, fetchedAt time.Time) (DecodedRedisUsageMessage, error) {
	if message == "" {
		return DecodeRedisUsageMessageBytesWithHeaders(nil, fetchedAt)
	}
	// 只读借用底层字节；所有解码字段均由 json.Unmarshal 复制到新字符串/切片中，调用返回后不再引用 raw。
	raw := unsafe.Slice(unsafe.StringData(message), len(message))
	return DecodeRedisUsageMessageBytesWithHeaders(raw, fetchedAt)
}

// queuedUsageDetail 对应 CPA Redis 队列中的单条 usage JSON payload。
type queuedUsageDetail struct {
	Timestamp            time.Time         `json:"timestamp"`
	LatencyMS            int64             `json:"latency_ms"`
	TTFTMS               *int64            `json:"ttft_ms"`
	Source               string            `json:"source"`
	AuthIndex            string            `json:"auth_index"`
	ClientIP             *string           `json:"client_ip"`
	ResolvedClientIP     *string           `json:"resolved_client_ip"`
	XForwardedFor        *string           `json:"x_forwarded_for"`
	UserAgent            *string           `json:"user_agent"`
	Tokens               queuedUsageTokens `json:"tokens"`
	Failed               bool              `json:"failed"`
	Generate             *bool             `json:"generate"`
	Provider             string            `json:"provider"`
	Model                string            `json:"model"`
	Alias                *string           `json:"alias"`
	ResponseModel        string            `json:"response_model"`
	ReasoningEffort      string            `json:"reasoning_effort"`
	ServiceTier          string            `json:"service_tier"`
	EffectiveServiceTier string            `json:"effective_service_tier"`
	ResponseServiceTier  string            `json:"response_service_tier"`
	ExecutorType         string            `json:"executor_type"`
	Endpoint             string            `json:"endpoint"`
	AuthType             string            `json:"auth_type"`
	APIKey               string            `json:"api_key"`
	IsNativeKey          *bool             `json:"is_native_key"`
	AccessProvider       *string           `json:"access_provider"`
	RequestID            string            `json:"request_id"`
	ExecutionID          *string           `json:"execution_id"`
	TraceID              *string           `json:"trace_id"`
	SessionID            string            `json:"session_id"`
	ParentSessionID      string            `json:"parent_session_id"`
	NodeKind             *string           `json:"node_kind"`
	IsFork               *bool             `json:"is_fork"`
	IsCompaction         *bool             `json:"is_compaction"`
	Stream               *bool             `json:"stream"`
	Fail                 redisUsageFail    `json:"fail"`
	ResponseHeaders      json.RawMessage   `json:"response_headers"`
	// 保留原始 JSON，让不可用的可选 accounting 回退旧流程，而不把整条 usage 判成解码失败。
	AccountingVersion json.RawMessage `json:"accounting_version"`
	TokenBreakdown    json.RawMessage `json:"token_breakdown"`
}

// queuedUsageTokens 单独保留可选缓存写入分档字段的原始值，避免类型错误拒收整条 usage。
type queuedUsageTokens struct {
	dto.TokenStats
	CacheCreation5m  json.RawMessage `json:"cache_creation_5m_tokens"`
	CacheCreation30m json.RawMessage `json:"cache_creation_30m_tokens"`
	CacheCreation1h  json.RawMessage `json:"cache_creation_1h_tokens"`
	CacheCreation12h json.RawMessage `json:"cache_creation_12h_tokens"`
}

func decodeOptionalCacheTokens(raw json.RawMessage) *int64 {
	trimmed := trimJSONBytes(raw)
	if len(trimmed) == 0 || isJSONNullBytes(trimmed) {
		return nil
	}
	// JSON 整数与十进制整数字面量一致，直接按字节解析避免反射 json.Unmarshal。
	value, ok := parseStrictJSONInt64(trimmed)
	if !ok {
		// 无法解码的可选桶视为缺失，其他桶与剩余总量仍按正常规则计价。
		return nil
	}
	return &value
}

func trimJSONBytes(raw []byte) []byte {
	start := 0
	for start < len(raw) {
		switch raw[start] {
		case ' ', '\t', '\r', '\n':
			start++
		default:
			goto trimEnd
		}
	}
trimEnd:
	end := len(raw)
	for end > start {
		switch raw[end-1] {
		case ' ', '\t', '\r', '\n':
			end--
		default:
			return raw[start:end]
		}
	}
	return raw[start:end]
}

func isJSONNullBytes(trimmed []byte) bool {
	return len(trimmed) == 4 && trimmed[0] == 'n' && trimmed[1] == 'u' && trimmed[2] == 'l' && trimmed[3] == 'l'
}

func parseStrictJSONInt64(raw []byte) (int64, bool) {
	if len(raw) == 0 {
		return 0, false
	}
	// 严格遵循 JSON number 整数语法（不允许前导 '+' 或前导零如 '01'），与 json.Unmarshal(raw, &int64) 语义一致。
	i := 0
	if raw[0] == '-' {
		i = 1
		if len(raw) == 1 {
			return 0, false
		}
	}
	if raw[i] == '0' && len(raw) > i+1 {
		return 0, false
	}
	for j := i; j < len(raw); j++ {
		if raw[j] < '0' || raw[j] > '9' {
			return 0, false
		}
	}
	value, err := strconv.ParseInt(unsafe.String(unsafe.SliceData(raw), len(raw)), 10, 64)
	if err != nil {
		return 0, false
	}
	return value, true
}

func resolveOptionalTierTokens(a, b *int64) (*int64, bool) {
	if a == nil {
		return b, false
	}
	if b == nil {
		return a, false
	}
	if *a != *b {
		return nil, true
	}
	return a, false
}

func decodeOptionalCacheTierTokens(tokens queuedUsageTokens) (*int64, *int64) {
	short, shortConflict := resolveOptionalTierTokens(
		decodeOptionalCacheTokens(tokens.CacheCreation5m),
		decodeOptionalCacheTokens(tokens.CacheCreation30m),
	)
	long, longConflict := resolveOptionalTierTokens(
		decodeOptionalCacheTokens(tokens.CacheCreation1h),
		decodeOptionalCacheTokens(tokens.CacheCreation12h),
	)
	if shortConflict || longConflict {
		// 同档出现两套协议的非空不等值时视为跨协议冲突，双档均置空以回退默认档。
		return nil, nil
	}
	return short, long
}

type redisUsageFail struct {
	StatusCode *int   `json:"status_code"`
	Body       string `json:"body"`
}

func normalizeRedisAuthType(value string) string {
	switch value {
	case "oauth", "apikey":
		return value
	case "api_key":
		return "apikey"
	}
	trimmed := strings.ToLower(strings.TrimSpace(value))
	if trimmed == "api_key" {
		return "apikey"
	}
	return trimmed
}

func trimRedisOptionalString(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func (d queuedUsageDetail) clientIP() *string {
	// CPA resolves forwarding headers against its trusted proxies. Legacy messages
	// retain their original client_ip; do not independently trust X-Forwarded-For.
	if resolved := trimRedisOptionalString(d.ResolvedClientIP); resolved != nil && net.ParseIP(*resolved) != nil {
		return resolved
	}
	return d.ClientIP
}

func normalizeRedisGenerate(value *bool, failed bool, executorType string, tokens dto.TokenStats) *bool {
	if value != nil {
		return value
	}
	generate := true
	if !failed && strings.TrimSpace(executorType) == "CodexWebsocketsExecutor" && redisTokenStatsAllZero(tokens) {
		// 旧版 CPA 没有 generate；只把成功的 WebSocket 全零 token 消息兼容为预热。
		generate = false
	}
	return &generate
}

func redisTokenStatsAllZero(tokens dto.TokenStats) bool {
	return tokens.InputTokens == 0 &&
		tokens.OutputTokens == 0 &&
		tokens.ReasoningTokens == 0 &&
		tokens.CachedTokens == 0 &&
		tokens.CacheReadTokens == 0 &&
		tokens.CacheCreationTokens == 0 &&
		tokens.TotalTokens == 0
}

// toUsageEvent 保持 Redis payload 的 model/request_id 语义，缺失时间才用本地拉取时间兜底。
func (d queuedUsageDetail) toUsageEvent(fetchedAt time.Time) (entities.UsageEvent, bool) {
	apiGroupKey := firstNonEmpty(d.APIKey, d.Provider, d.Endpoint, "unknown")
	isPluginKey := false
	if d.IsNativeKey != nil && !*d.IsNativeKey && d.AccessProvider != nil &&
		helper.IsPluginAccessProvider(*d.AccessProvider) && strings.TrimSpace(d.APIKey) != "" {
		// 仅在解码新消息时编码一次，后续复制与聚合直接复用统一标识。
		apiGroupKey = helper.PluginAPIKeyGroupKey(*d.AccessProvider, d.APIKey)
		isPluginKey = true
	}
	model := firstNonEmpty(d.Model, "unknown")
	timestamp := timeutil.NormalizeStorageTime(d.Timestamp)
	if timestamp.IsZero() {
		timestamp = timeutil.NormalizeStorageTime(fetchedAt)
	}
	source := strings.TrimSpace(d.Source)
	authIndex := strings.TrimSpace(d.AuthIndex)
	requestID := strings.TrimSpace(d.RequestID)
	eventKey := requestID
	// 插件执行可能没有请求日志 ID；事件关联使用上游执行 ID，保留真实 request_id。
	if eventKey == "" {
		eventKey = *d.ExecutionID
	}
	cacheShort, cacheLong := decodeOptionalCacheTierTokens(d.Tokens)
	return entities.UsageEvent{
		EventKey:                 eventKey,
		APIGroupKey:              apiGroupKey,
		IsNativeKey:              d.IsNativeKey,
		AccessProvider:           d.AccessProvider,
		Provider:                 strings.TrimSpace(d.Provider),
		Endpoint:                 strings.TrimSpace(d.Endpoint),
		AuthType:                 normalizeRedisAuthType(d.AuthType),
		RequestID:                requestID,
		ExecutionID:              d.ExecutionID,
		TraceID:                  d.TraceID,
		SessionID:                strings.TrimSpace(d.SessionID),
		ParentSessionID:          trimRedisOptionalString(&d.ParentSessionID),
		NodeKind:                 d.NodeKind,
		IsFork:                   d.IsFork,
		IsCompaction:             d.IsCompaction,
		ClientIP:                 d.clientIP(),
		XForwardedFor:            d.XForwardedFor,
		UserAgent:                d.UserAgent,
		Model:                    model,
		ModelAlias:               trimRedisOptionalString(d.Alias),
		ResponseModel:            strings.TrimSpace(d.ResponseModel),
		ReasoningEffort:          strings.TrimSpace(d.ReasoningEffort),
		ServiceTier:              strings.TrimSpace(d.ServiceTier),
		EffectiveServiceTier:     strings.TrimSpace(d.EffectiveServiceTier),
		ResponseServiceTier:      strings.TrimSpace(d.ResponseServiceTier),
		ExecutorType:             strings.TrimSpace(d.ExecutorType),
		Timestamp:                timestamp,
		Source:                   source,
		AuthIndex:                authIndex,
		Failed:                   d.Failed,
		StatusCode:               d.Fail.StatusCode,
		Generate:                 normalizeRedisGenerate(d.Generate, d.Failed, d.ExecutorType, d.Tokens.TokenStats),
		Stream:                   d.Stream,
		LatencyMS:                max(d.LatencyMS, 0),
		TTFTMS:                   d.TTFTMS,
		InputTokens:              d.Tokens.InputTokens,
		OutputTokens:             d.Tokens.OutputTokens,
		ReasoningTokens:          d.Tokens.ReasoningTokens,
		CachedTokens:             d.Tokens.CachedTokens,
		CacheReadTokens:          d.Tokens.CacheReadTokens,
		CacheReadPresent:         d.Tokens.CacheReadPresent,
		CacheCreationTokens:      d.Tokens.CacheCreationTokens,
		CacheCreationShortTokens: cacheShort,
		CacheCreationLongTokens:  cacheLong,
		TotalTokens:              d.Tokens.TotalTokens,
		AccountingVersion:        d.AccountingVersion,
		TokenBreakdown:           d.TokenBreakdown,
	}, isPluginKey
}

func (d queuedUsageDetail) toUsageHeaderSnapshot(event entities.UsageEvent) *quota.UsageHeaderSnapshot {
	// 仅 codex/claude 的 OAuth 响应头会产生额度快照；其他 OAuth 供应商（如 Gemini/Antigravity/xAI/Meta）直接跳过，避免无用 JSON 解析。
	if event.AuthType != "oauth" || event.AuthIndex == "" {
		return nil
	}
	var provider string
	switch {
	case strings.EqualFold(event.Provider, "codex"):
		provider = "codex"
	case strings.EqualFold(event.Provider, "claude"):
		provider = "claude"
	default:
		return nil
	}
	headers, ok := decodeWhitelistedQuotaHeaders(d.ResponseHeaders, provider)
	if !ok {
		return nil
	}
	snapshot, ok := quota.BuildUsageHeaderSnapshot(quota.UsageHeaderSnapshotInput{
		AuthType:   event.AuthType,
		AuthIndex:  event.AuthIndex,
		Provider:   provider,
		ObservedAt: event.Timestamp,
		Headers:    headers,
	})
	if !ok {
		return nil
	}
	return snapshot
}

// decodeWhitelistedQuotaHeaders 只抽取目标供应商白名单额度头，跳过 Date/Content-Type 等无关响应头，避免双 map 分配与标量值首次反序列化失败。
func decodeWhitelistedQuotaHeaders(raw json.RawMessage, provider string) (http.Header, bool) {
	if rawJSONMessageIsEmptyOrNull(raw) {
		return nil, false
	}
	// 无任何目标前缀字节时零分配快速返回，避免进入 map 反序列化。
	switch provider {
	case "codex":
		if !containsASCIICaseInsensitive(raw, "x-codex-") {
			return nil, false
		}
	case "claude":
		if !containsASCIICaseInsensitive(raw, "anthropic-ratelimit-unified-") {
			return nil, false
		}
	}
	var rawHeaders map[string]json.RawMessage
	if err := json.Unmarshal(raw, &rawHeaders); err != nil || len(rawHeaders) == 0 {
		return nil, false
	}
	var headers http.Header
	for key, rawValue := range rawHeaders {
		trimmedKey := strings.TrimSpace(key)
		if !isWhitelistedQuotaHeaderKey(provider, trimmedKey) {
			continue
		}
		values := decodeRedisUsageHeaderValues(rawValue)
		if len(values) == 0 {
			continue
		}
		if headers == nil {
			headers = make(http.Header, 8)
		}
		canonicalKey := http.CanonicalHeaderKey(trimmedKey)
		headers[canonicalKey] = append(headers[canonicalKey], values...)
	}
	if len(headers) == 0 {
		return nil, false
	}
	return headers, true
}

func isWhitelistedQuotaHeaderKey(provider, key string) bool {
	switch provider {
	case "codex":
		return hasASCIICaseInsensitivePrefix(key, "x-codex-")
	case "claude":
		return strings.EqualFold(key, "Anthropic-Ratelimit-Unified-5h-Utilization") ||
			strings.EqualFold(key, "Anthropic-Ratelimit-Unified-5h-Reset") ||
			strings.EqualFold(key, "Anthropic-Ratelimit-Unified-7d-Utilization") ||
			strings.EqualFold(key, "Anthropic-Ratelimit-Unified-7d-Reset")
	default:
		return false
	}
}

func hasASCIICaseInsensitivePrefix(value, lowerPrefix string) bool {
	if len(value) < len(lowerPrefix) {
		return false
	}
	for i := 0; i < len(lowerPrefix); i++ {
		c := value[i]
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		if c != lowerPrefix[i] {
			return false
		}
	}
	return true
}

func containsASCIICaseInsensitive(haystack []byte, lowerNeedle string) bool {
	n := len(lowerNeedle)
	if n == 0 || len(haystack) < n {
		return false
	}
	first := lowerNeedle[0]
	firstUpper := first - ('a' - 'A')
	limit := len(haystack) - n
	for i := 0; i <= limit; i++ {
		c := haystack[i]
		if c != first && c != firstUpper {
			continue
		}
		matched := true
		for j := 1; j < n; j++ {
			b := haystack[i+j]
			if b >= 'A' && b <= 'Z' {
				b += 'a' - 'A'
			}
			if b != lowerNeedle[j] {
				matched = false
				break
			}
		}
		if matched {
			return true
		}
	}
	return false
}

// decodeRedisUsageResponseHeaders 仅供内部零分配回归测试 linkname 调用。
func decodeRedisUsageResponseHeaders(raw json.RawMessage) (http.Header, bool) {
	return decodeWhitelistedQuotaHeaders(raw, "codex")
}

func rawJSONMessageIsEmptyOrNull(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) == 0 || (len(trimmed) == 4 && trimmed[0] == 'n' && trimmed[1] == 'u' && trimmed[2] == 'l' && trimmed[3] == 'l')
}

func decodeRedisUsageHeaderValues(raw json.RawMessage) []string {
	trimmed := trimJSONBytes(raw)
	if len(trimmed) == 0 {
		return nil
	}
	// 根据首字节直接分派，避免 []string 先尝试 string 解码失败。
	if trimmed[0] == '"' {
		var value string
		if err := json.Unmarshal(trimmed, &value); err == nil {
			return []string{value}
		}
		return nil
	}
	if trimmed[0] != '[' {
		return nil
	}
	var values []string
	if err := json.Unmarshal(trimmed, &values); err == nil {
		return values
	}
	var rawValues []json.RawMessage
	if err := json.Unmarshal(trimmed, &rawValues); err != nil {
		return nil
	}
	values = make([]string, 0, len(rawValues))
	for _, rawValue := range rawValues {
		var value string
		if err := json.Unmarshal(rawValue, &value); err == nil {
			values = append(values, value)
		}
	}
	return values
}
