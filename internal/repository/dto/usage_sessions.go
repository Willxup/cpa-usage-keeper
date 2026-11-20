package dto

import "time"

const UsageSessionsBatchSize = 10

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

type UsageSessionMembers struct {
	APIGroupKey   string
	RootSessionID string
	SessionIDs    []string
}
