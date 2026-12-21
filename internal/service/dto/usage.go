package dto

import (
	"time"

	repodto "cpa-usage-keeper/internal/repository/dto"
)

const DefaultUsageEventsLimit = 100

// UsageFilter 是服务层的 usage 查询条件。
type UsageFilter struct {
	Range string
	// RangeUnit/RangeCount 是统一时间解析器给出的规范化选择跨度，供不读取历史边界的查询复用。
	RangeUnit    string
	RangeCount   int
	CustomUnit   string
	StartTime    *time.Time
	EndTime      *time.Time
	EndExclusive bool
	// QueryNow 固定本次内部查询的服务器时刻；Activity API 会显式设置，其他调用可留空。
	QueryNow *time.Time
	// ActivityWindow 承载 Activity 的显式 window 请求；普通范围仍使用上面的统一时间字段。
	ActivityWindow UsageActivityWindow
	// RealtimeWindow 控制 Overview 实时图表短窗口，独立于页面主查询范围。
	RealtimeWindow  string
	RealtimeEndTime *time.Time
	Limit           int
	Page            int
	PageSize        int
	Offset          int
	CursorMode      bool
	CursorTimestamp *time.Time
	CursorID        int64
	SkipTotalCount  bool
	Model           string
	Source          string
	AuthIndex       string
	AuthType        string
	APIKeyID        string
	Result          string
}

// UsageEventsPage 是 usage events 列表的服务层结果。
type UsageEventsPage struct {
	Events     []UsageEventRecord
	TotalCount int64
	HasMore    bool
	Page       int
	PageSize   int
	TotalPages int
}

// UsageEventFilterOptions 是 usage events 筛选项的服务层结果。
type UsageEventFilterOptions struct {
	Models []string
}

// UsageEventRecord 是单条 usage event 的服务层结果。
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

// UsageOverviewSummary 是 overview summary 的服务层结果。
type UsageOverviewSummary struct {
	RPM                   float64
	TPM                   float64
	TotalCost             float64
	CostAvailable         bool
	InputTokens           int64
	CacheReadTokens       int64
	CacheCreationTokens   int64
	ReasoningTokens       int64
	DailyAverageRequests  *float64
	DailyAverageTokens    *float64
	DailyAverageCost      *float64
	DailyAverageRangeDays *float64
}

// UsageOverviewSeries 是 overview series 的服务层结果。
type UsageOverviewSeries struct {
	Buckets       []string
	Requests      []int64
	Tokens        []int64
	RPM           []float64
	TPM           []float64
	Cost          []float64
	CacheReadRate []*float64
}

// RealtimeTokenVelocityPoint 是 Overview token 速度图的单个短窗口桶。
type RealtimeTokenVelocityPoint struct {
	Bucket          string
	TokensPerMinute float64
	Tokens          int64
	CostUSD         *float64
}

type RealtimeLatencyScatter struct {
	Points       []RealtimeLatencyScatterPoint
	TotalPoints  int64
	P95TTFTMS    int64
	P95LatencyMS int64
	MaxTTFTMS    int64
	MaxLatencyMS int64
}

type RealtimeLatencyScatterPoint struct {
	TTFTMS    int64
	LatencyMS int64
}

// RealtimeUsageTopItem 是 Overview 当前使用 Top5+Other 列表项。
type RealtimeUsageTopItem struct {
	Key             string
	Label           string
	Tokens          int64
	InputTokens     int64
	CacheReadTokens int64
	Requests        int64
	CostUSD         *float64
	Share           float64
}

// RealtimeCurrentUsage 是 Overview 当前使用按维度聚合的 Top5+Other 列表。
type RealtimeCurrentUsage struct {
	Models      []RealtimeUsageTopItem
	APIKeys     []RealtimeUsageTopItem
	Credentials []RealtimeUsageTopItem
	AIProviders []RealtimeUsageTopItem
}

// RealtimeRequestLevelPoint 是 Overview 请求水平图的单个短窗口桶。
type RealtimeRequestLevelPoint struct {
	Bucket            string
	RequestsPerMinute float64
	Requests          int64
}

// RealtimeCacheLevelPoint 是 Overview 缓存水平图的单个短窗口桶。
type RealtimeCacheLevelPoint struct {
	Bucket              string
	CacheReadRate       *float64
	CacheReadTokens     int64
	CacheCreationTokens int64
	InputTokens         int64
}

// RealtimeModelSpeed 只承载可见缓存窗口两半的逐请求速度统计。
type RealtimeModelSpeed struct {
	Available bool
	Start     time.Time
	Mid       time.Time
	End       time.Time
	Series    []RealtimeModelSpeedSeries
}

type RealtimeModelSpeedSeries struct {
	Model            string
	TotalTokens      int64
	SpeedSampleCount int64
	FirstHalf        RealtimeModelSpeedSample
	SecondHalf       RealtimeModelSpeedSample
}

type RealtimeModelSpeedSample struct {
	SpeedTPSSum      float64
	SpeedSampleCount int64
	MeanTPS          *float64
}

// UsageOverviewRealtime 是 Overview 页面实时图表区使用的数据块。
type UsageOverviewRealtime struct {
	Insights       *repodto.RealtimeInsightsRecord
	Window         string
	BucketSeconds  int64
	WindowStart    time.Time
	WindowEnd      time.Time
	TokenVelocity  []RealtimeTokenVelocityPoint
	ModelSpeed     RealtimeModelSpeed
	LatencyScatter RealtimeLatencyScatter
	CurrentUsage   RealtimeCurrentUsage
	RequestLevel   []RealtimeRequestLevelPoint
	CacheLevel     []RealtimeCacheLevelPoint
}

// UsageOverviewSnapshot 是 overview 的服务层结果。
type UsageOverviewSnapshot struct {
	Comparisons *repodto.UsageOverviewComparisonsRecord
	Usage       *repodto.StatisticsSnapshot
	Summary     UsageOverviewSummary
	Series      UsageOverviewSeries
}
