package dto

import "time"

type UsageSessionsFilter struct {
	Time           UsageFilter
	UpperEventID   int64
	AfterTimestamp *time.Time
	AfterEventID   int64
}

type UsageSessionSource struct {
	IdentityKey, AuthType, AuthIndex, Provider, Source string
	TotalTokens, RecordCount                           int64
}

type UsageSessionModel struct {
	Model, ModelAlias        string
	TotalTokens, RecordCount int64
}

type UsageSessionHealthBucket struct {
	SuccessCount, FailedCount int64
}

type UsageSessionRecord struct {
	APIGroupKey, RootSessionID                                                                    string
	FirstActivity, LatestActivity                                                                 time.Time
	LatestEventID                                                                                 int64
	ClientID, ClientName                                                                          string
	SubagentCount                                                                                 int64
	TotalCount, SuccessCount, FailedCount                                                         int64
	LatencyAvgMS, TTFTAvgMS                                                                       *float64
	InputTokens, OutputTokens, ReasoningTokens, CacheReadTokens, CacheCreationTokens, TotalTokens int64
	CacheReadRate                                                                                 *float64
	KnownCostUSD                                                                                  float64
	UnpricedCount                                                                                 int64
	Sources                                                                                       []UsageSessionSource
	Models                                                                                        []UsageSessionModel
	HealthBuckets                                                                                 []UsageSessionHealthBucket
}

type UsageSessionsPage struct {
	Sessions     []UsageSessionRecord
	TotalCount   int64
	UpperEventID int64
	HasMore      bool
}
