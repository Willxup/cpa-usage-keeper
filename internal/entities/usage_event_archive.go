package entities

import "time"

// UsageEventStorageColumns 是 hot/archive 原始事件复制使用的完整持久化列契约。
const UsageEventStorageColumns = "id, event_key, api_group_key, is_native_key, access_provider, provider, endpoint, auth_type, request_id, execution_id, trace_id, session_id, parent_session_id, node_kind, is_fork, is_compaction, client_ip, x_forwarded_for, user_agent, model, model_alias, response_model, reasoning_effort, service_tier, effective_service_tier, response_service_tier, executor_type, timestamp, source, auth_index, failed, status_code, generate, stream, latency_ms, ttft_ms, input_tokens, output_tokens, reasoning_tokens, cached_tokens, cache_read_tokens, cache_creation_tokens, total_tokens, cost_usd, cost_available, created_at, cache_creation_short_tokens, cache_creation_long_tokens"

// UsageEventArchive 保存已经离开 hot usage_events 的原始事件，默认永久保留，可配置清理期限。
// 字段必须与 UsageEvent 的持久化列保持一致，但 archive 不承担在线查询，因此不复制二级索引。
type UsageEventArchive struct {
	ID                   int64 `gorm:"primaryKey;autoIncrement:false"`
	EventKey             string
	APIGroupKey          string
	IsNativeKey          *bool   `gorm:"column:is_native_key"`
	AccessProvider       *string `gorm:"column:access_provider"`
	Provider             string  `gorm:"column:provider"`
	Endpoint             string  `gorm:"column:endpoint"`
	AuthType             string  `gorm:"column:auth_type"`
	RequestID            string  `gorm:"column:request_id"`
	ExecutionID          *string `gorm:"column:execution_id"`
	TraceID              *string `gorm:"column:trace_id"`
	SessionID            string  `gorm:"column:session_id"`
	ParentSessionID      *string `gorm:"column:parent_session_id"`
	NodeKind             *string `gorm:"column:node_kind"`
	IsFork               *bool   `gorm:"column:is_fork"`
	IsCompaction         *bool   `gorm:"column:is_compaction"`
	ClientIP             *string `gorm:"column:client_ip"`
	XForwardedFor        *string `gorm:"column:x_forwarded_for"`
	UserAgent            *string `gorm:"column:user_agent"`
	Model                string
	ModelAlias           *string   `gorm:"column:model_alias"`
	ResponseModel        string    `gorm:"column:response_model;not null;default:''"`
	ReasoningEffort      string    `gorm:"column:reasoning_effort;not null;default:''"`
	ServiceTier          string    `gorm:"column:service_tier;not null;default:''"`
	EffectiveServiceTier string    `gorm:"column:effective_service_tier;not null;default:''"`
	ResponseServiceTier  string    `gorm:"column:response_service_tier;not null;default:''"`
	ExecutorType         string    `gorm:"column:executor_type;not null;default:''"`
	Timestamp            time.Time `gorm:"serializer:storageTime"`
	Source               string
	AuthIndex            string
	Failed               bool
	StatusCode           *int  `gorm:"column:status_code"`
	Generate             *bool `gorm:"column:generate;not null;default:true"`
	Stream               *bool `gorm:"column:stream"`
	LatencyMS            int64
	TTFTMS               *int64 `gorm:"column:ttft_ms"`
	InputTokens          int64
	OutputTokens         int64
	ReasoningTokens      int64
	CachedTokens         int64
	CacheReadTokens      int64 `gorm:"not null;default:0"`
	CacheCreationTokens  int64 `gorm:"not null;default:0"`
	TotalTokens          int64
	// 归档原样保存热表金额和可用性，未回填历史行继续为 NULL。
	CostUSD               *float64  `gorm:"column:cost_usd;type:real"`
	CostAvailable         *bool     `gorm:"column:cost_available;type:boolean"`
	CreatedAt             time.Time `gorm:"serializer:storageTime"`
	CacheCreationShortTokens *int64    `gorm:"column:cache_creation_short_tokens"`
	CacheCreationLongTokens  *int64    `gorm:"column:cache_creation_long_tokens"`
}

func (UsageEventArchive) TableName() string {
	return "usage_events_archive"
}
