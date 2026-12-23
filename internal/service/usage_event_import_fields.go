package service

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
)

// usageImportTarget 是用户在弹窗中选择的凭证与 API Key，整份文件的记录都关联到这一组。
type usageImportTarget struct {
	identity entities.UsageIdentity
	apiKey   entities.CPAAPIKey
}

func loadUsageImportTarget(ctx context.Context, db *gorm.DB, upload UsageEventImportFile) (usageImportTarget, error) {
	var target usageImportTarget
	identityID, identityValid := parseUsageImportID(upload.IdentityID)
	keyID, keyValid := parseUsageImportID(upload.APIKeyID)
	if !identityValid || !keyValid {
		return target, ErrUsageImportInvalidTarget
	}

	err := db.WithContext(ctx).Select("id", "identity", "name", "auth_type", "provider").Where("id = ?", identityID).Take(&target.identity).Error
	if errors.Is(err, gorm.ErrRecordNotFound) || err == nil && usageImportIdentityType(target.identity.AuthType) == "" {
		return target, ErrUsageImportInvalidTarget
	}
	if err != nil {
		return target, fmt.Errorf("load usage event import credential: %w", err)
	}

	// 只接受明确标记为未删除的原生 Key；第三方身份不支持导入。
	err = db.WithContext(ctx).Select("id", "api_key", "source_type", "COALESCE(is_deleted, true) AS is_deleted").Where("id = ?", keyID).Take(&target.apiKey).Error
	if errors.Is(err, gorm.ErrRecordNotFound) || err == nil && (target.apiKey.IsDeleted || target.apiKey.SourceType == entities.CPAAPIKeySourcePlugin) {
		return target, ErrUsageImportInvalidTarget
	}
	if err != nil {
		return target, fmt.Errorf("load usage event import API key: %w", err)
	}
	return target, nil
}

// apply 把所选凭证与 API Key 写入事件；文件未提供 provider 时沿用凭证的 provider。
func (t usageImportTarget) apply(event *entities.UsageEvent) {
	event.AuthType, event.AuthIndex, event.Source = usageImportIdentityType(t.identity.AuthType), t.identity.Identity, t.identity.Name
	event.Provider = firstNonEmpty(event.Provider, t.identity.Provider)
	event.APIGroupKey = t.apiKey.APIKey
	if t.apiKey.SourceType == entities.CPAAPIKeySourceNative {
		event.IsNativeKey = new(true)
	}
}

func parseUsageImportID(value string) (int64, bool) {
	id, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
	return id, err == nil && id > 0
}

func usageImportIdentityType(authType entities.UsageIdentityAuthType) string {
	switch authType {
	case entities.UsageIdentityAuthTypeCredential:
		return "oauth"
	case entities.UsageIdentityAuthTypeAIProvider:
		return "apikey"
	default:
		return ""
	}
}

// usageImportReadFields 列出解析时实际读取的列，需与 parseUsageImportEvent 保持一致；
// XLSX 公式错误值只在这些列中让整行按数据有误跳过，导出计算列等其他列不受影响。
var usageImportReadFields = map[string]bool{
	"timestamp": true, "model": true, "input_tokens": true, "output_tokens": true,
	"cache_read_tokens": true, "cache_creation_tokens": true, "reasoning_tokens": true,
	"cache_creation_short_tokens": true, "cache_creation_long_tokens": true,
	"executor_type": true, "provider": true, "endpoint": true, "model_alias": true, "response_model": true,
	"reasoning_effort": true, "service_tier": true, "effective_service_tier": true, "response_service_tier": true,
	"failed": true, "result": true, "status_code": true, "stream": true, "generate": true,
	"latency_ms": true, "ttft_ms": true, "client_ip": true, "x_forwarded_for": true, "user_agent": true,
	"request_id": true, "execution_id": true, "trace_id": true, "session_id": true,
	"parent_session_id": true, "node_kind": true, "is_fork": true, "is_compaction": true,
}

func parseUsageImportEvent(fields map[string]string, now time.Time) (entities.UsageEvent, string) {
	event := entities.UsageEvent{
		Model:                fields["model"],
		ExecutorType:         fields["executor_type"],
		Provider:             fields["provider"],
		Endpoint:             fields["endpoint"],
		ModelAlias:           usageImportString(fields["model_alias"]),
		ResponseModel:        fields["response_model"],
		ReasoningEffort:      fields["reasoning_effort"],
		ServiceTier:          fields["service_tier"],
		EffectiveServiceTier: fields["effective_service_tier"],
		ResponseServiceTier:  fields["response_service_tier"],
		ClientIP:             usageImportString(fields["client_ip"]),
		XForwardedFor:        usageImportString(fields["x_forwarded_for"]),
		UserAgent:            usageImportString(fields["user_agent"]),
		RequestID:            fields["request_id"],
		ExecutionID:          usageImportString(fields["execution_id"]),
		TraceID:              usageImportString(fields["trace_id"]),
		SessionID:            fields["session_id"],
		ParentSessionID:      usageImportString(fields["parent_session_id"]),
		NodeKind:             usageImportString(fields["node_kind"]),
	}
	if fields["timestamp"] == "" || event.Model == "" || fields["input_tokens"] == "" || fields["output_tokens"] == "" {
		return event, "missing_required"
	}

	event.Timestamp = parseUsageImportTime(fields["timestamp"])
	if event.Timestamp.Before(time.Unix(0, 0)) {
		return event, "invalid_time"
	}
	if event.Timestamp.After(now) {
		return event, "future_time"
	}

	for _, token := range []struct {
		field string
		value *int64
	}{
		{"input_tokens", &event.InputTokens}, {"output_tokens", &event.OutputTokens},
		{"cache_read_tokens", &event.CacheReadTokens}, {"cache_creation_tokens", &event.CacheCreationTokens},
		{"reasoning_tokens", &event.ReasoningTokens},
	} {
		if fields[token.field] != "" {
			value, err := strconv.ParseInt(fields[token.field], 10, 64)
			if err != nil || value < 0 {
				return event, "invalid_tokens"
			}
			*token.value = value
		}
	}
	// 先用差值判断边界，避免校验本身产生 int64 溢出。
	if event.CacheReadTokens > event.InputTokens || event.CacheCreationTokens > event.InputTokens-event.CacheReadTokens ||
		event.ReasoningTokens > event.OutputTokens || event.InputTokens > math.MaxInt64-event.OutputTokens {
		return event, "invalid_tokens"
	}
	event.TotalTokens = event.InputTokens + event.OutputTokens
	event.CachedTokens = event.CacheReadTokens

	// 留空保留 NULL；与在线采集一致，分桶和总量不一致时由计价按既有规则回退。
	for _, bucket := range []struct {
		field string
		value **int64
	}{
		{"cache_creation_short_tokens", &event.CacheCreationShortTokens},
		{"cache_creation_long_tokens", &event.CacheCreationLongTokens},
	} {
		if raw := fields[bucket.field]; raw != "" {
			value, err := strconv.ParseInt(raw, 10, 64)
			if err != nil {
				return event, "invalid_tokens"
			}
			*bucket.value = &value
		}
	}

	if !parseUsageImportOptionalFields(fields, &event) {
		return event, "invalid_field"
	}
	return event, ""
}

func parseUsageImportOptionalFields(fields map[string]string, event *entities.UsageEvent) bool {
	failed := fields["failed"]
	if failed == "" {
		switch strings.ToLower(fields["result"]) {
		case "":
		case "success":
			failed = "false"
		case "failed", "error":
			failed = "true"
		default:
			return false
		}
	}
	if failed != "" {
		value, err := strconv.ParseBool(strings.ToLower(failed))
		if err != nil {
			return false
		}
		event.Failed = value
	}

	for _, flag := range []struct {
		field string
		value **bool
	}{
		{"stream", &event.Stream}, {"generate", &event.Generate},
		{"is_fork", &event.IsFork}, {"is_compaction", &event.IsCompaction},
	} {
		if raw := fields[flag.field]; raw != "" {
			value, err := strconv.ParseBool(strings.ToLower(raw))
			if err != nil {
				return false
			}
			*flag.value = &value
		}
	}
	event.Generate = normalizeRedisGenerate(event.Generate, event.Failed, event.ExecutorType, dto.TokenStats{
		InputTokens: event.InputTokens, OutputTokens: event.OutputTokens, ReasoningTokens: event.ReasoningTokens,
		CachedTokens: event.CachedTokens, CacheReadTokens: event.CacheReadTokens, CacheCreationTokens: event.CacheCreationTokens,
		TotalTokens: event.TotalTokens,
	})
	if value := fields["status_code"]; value != "" {
		status, err := strconv.Atoi(value)
		if err != nil || status < 100 || status > 599 {
			return false
		}
		event.StatusCode = &status
	}
	if value := fields["latency_ms"]; value != "" {
		latency, err := strconv.ParseInt(value, 10, 64)
		if err != nil || latency < 0 {
			return false
		}
		event.LatencyMS = latency
	}
	if value := fields["ttft_ms"]; value != "" {
		ttft, err := strconv.ParseInt(value, 10, 64)
		if err != nil || ttft < 0 || ttft > event.LatencyMS {
			return false
		}
		event.TTFTMS = &ttft
	}
	return true
}

func parseUsageImportTime(value string) time.Time {
	if epoch, err := strconv.ParseInt(value, 10, 64); err == nil {
		switch {
		case epoch <= 0:
			return time.Time{}
		case epoch >= 100_000_000_000:
			return timeutil.NormalizeStorageTime(time.UnixMilli(epoch))
		default:
			return timeutil.NormalizeStorageTime(time.Unix(epoch, 0))
		}
	}
	parsed, err := timeutil.ParseStorageTime(value)
	if err != nil {
		// 导入额外接受不带冒号的时区偏移（如 +0800），仍要求完整日期和秒；秒后可带小数。
		for _, layout := range []string{"2006-01-02T15:04:05-0700", "2006-01-02 15:04:05-0700"} {
			if parsed, err = time.Parse(layout, value); err == nil {
				break
			}
		}
		if err != nil {
			return time.Time{}
		}
	}
	return timeutil.NormalizeStorageTime(parsed)
}

func usageImportString(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}
