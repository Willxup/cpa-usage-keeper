package dto

import "time"

// UsageEventsPageRecord 是 usage events 列表的仓储查询结果。
type UsageEventsPageRecord struct {
	Events     []UsageEventRecord
	TotalCount int64
	Page       int
	PageSize   int
	TotalPages int
	HasMore    bool
}

// UsageEventFilterOptionsRecord 是 usage events 筛选项的仓储查询结果。
type UsageEventFilterOptionsRecord struct {
	Models []string
}

// UsageEventRecord 是单条 usage event 的查询结果。
type UsageEventRecord struct {
	ID                   int64
	Timestamp            time.Time
	APIGroupKey          string
	Model                string
	ModelAlias           string
	ResponseModel        string
	ReasoningEffort      string
	ServiceTier          string
	EffectiveServiceTier string
	ResponseServiceTier  string
	ClientIP             *string
	XForwardedFor        *string
	UserAgent            *string
	ExecutorType         string
	Endpoint             string
	AuthType             string
	RequestID            string
	ExecutionID          string
	SessionID            string
	ParentSessionID      *string
	Provider             string
	Source               string
	AuthIndex            string
	Failed               bool
	StatusCode           *int
	Stream               *bool
	LatencyMS            int64
	TTFTMS               *int64
	InputTokens          int64
	OutputTokens         int64
	ReasoningTokens      int64
	CacheReadTokens      int64
	CacheCreationTokens  int64
	TotalTokens          int64
	CostUSD              float64
	CostAvailable        bool
	PricingStyle         string

	CacheCreationShortTokens *int64
	CacheCreationLongTokens  *int64
}
