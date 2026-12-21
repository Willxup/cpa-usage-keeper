package dto

import "time"

const UsageSessionsBatchSize = 10
const UsageSessionHealthBucketCount = 16

// UsageSessionQuery 的时间只用于选根；所有关联读取共享事件 ID 上界。
type UsageSessionQuery struct {
	StartTime      time.Time
	EndTime        time.Time
	EndExclusive   bool
	APIGroupKey    string
	UpperEventID   int64
	AfterTimestamp *time.Time
	AfterEventID   int64
}

type UsageSessionMetrics struct {
	TotalCount          int64
	FailedCount         int64
	LatencySumMS        float64
	LatencySampleCount  int64
	TTFTSumMS           float64
	TTFTSampleCount     int64
	InputTokens         int64
	OutputTokens        int64
	ReasoningTokens     int64
	CacheReadTokens     int64
	CacheCreationTokens int64
	TotalTokens         int64
	KnownCostUSD        float64
	UnpricedCount       int64
}

type UsageSessionSource struct {
	IdentityKey string
	AuthType    string
	AuthIndex   string
	Provider    string
	Source      string
	TotalTokens int64
	RecordCount int64
}

type UsageSessionModel struct {
	Model       string
	ModelAlias  string
	TotalTokens int64
	RecordCount int64
}

type UsageSessionHealthBucket struct {
	SuccessCount int64
	FailedCount  int64
}

type UsageSessionRecord struct {
	APIGroupKey    string
	RootSessionID  string
	FirstActivity  time.Time
	LatestActivity time.Time
	LatestEventID  int64
	SubagentCount  int64
	RootUserAgent  *string
	Metrics        UsageSessionMetrics
	HealthBuckets  []UsageSessionHealthBucket
	Sources        []UsageSessionSource
	Models         []UsageSessionModel
}

type UsageSessionsPageRecord struct {
	Sessions     []UsageSessionRecord
	TotalCount   int64
	HasMore      bool
	UpperEventID int64
}

type UsageSessionMembers struct {
	APIGroupKey   string
	RootSessionID string
	SessionIDs    []string
}
