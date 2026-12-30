package service

import (
	"math"
	"sort"
	"strings"
	"sync"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	repodto "cpa-usage-keeper/internal/repository/dto"
	servicedto "cpa-usage-keeper/internal/service/dto"
	"cpa-usage-keeper/internal/timeutil"
)

const usageEventsRingCapacity = 4096

type usageEventRingEntry struct {
	record         servicedto.UsageEventRecord
	rawTimestamp   string
	rawAPIGroupKey string
	rawModel       string
	rawAuthIndex   string
	rawAuthType    string
}

// UsageEventsNotifier 保存最高已提交 ID、有界已提交事件环形缓冲以及订阅者可合并唤醒信号。
// 环形缓冲只在覆盖连续 ID 区间时提供零查库快路径，任何缺口或缓存失效均无缝回退 SQLite。
type UsageEventsNotifier struct {
	mu          sync.RWMutex
	high        int64
	commitGen   uint64
	subscribers map[chan struct{}]struct{}
	ring        []usageEventRingEntry
	ringHead    int
	ringCount   int
}

func NewUsageEventsNotifier() *UsageEventsNotifier {
	return &UsageEventsNotifier{subscribers: make(map[chan struct{}]struct{})}
}

func (n *UsageEventsNotifier) NotifyUsageEventsCommitted(events []entities.UsageEvent) {
	var high int64
	validCount := 0
	allValidCosts := true
	sortedAsc := true
	var prevID int64
	for i := range events {
		id := events[i].ID
		if id <= 0 {
			continue
		}
		if id > high {
			high = id
		}
		if prevID > 0 && id <= prevID {
			sortedAsc = false
		}
		prevID = id
		if events[i].CostUSD == nil || events[i].CostAvailable == nil ||
			math.IsNaN(*events[i].CostUSD) || math.IsInf(*events[i].CostUSD, 0) {
			allValidCosts = false
			continue
		}
		validCount++
	}
	if high == 0 {
		return
	}

	var prepared []usageEventRingEntry
	if allValidCosts && validCount > 0 {
		// 整批费用校验通过且 ID 全部有效、严格递增时，前缀一定会被环形缓冲覆盖。
		if sortedAsc && validCount == len(events) && validCount > usageEventsRingCapacity {
			events = events[validCount-usageEventsRingCapacity:]
			validCount = len(events)
		}
		prepared = make([]usageEventRingEntry, 0, validCount)
		for i := range events {
			if events[i].ID <= 0 {
				continue
			}
			prepared = append(prepared, buildUsageEventRingEntry(&events[i]))
		}
		if !sortedAsc && len(prepared) > 1 {
			sort.Slice(prepared, func(i, j int) bool {
				return prepared[i].record.ID < prepared[j].record.ID
			})
		}
	}

	n.mu.Lock()
	defer n.mu.Unlock()
	if high <= n.high {
		return
	}
	n.high = high
	n.commitGen++
	if !allValidCosts {
		// 存在缺少有效落库费用的事件时清空环形缓冲，确保读取回退数据库以暴露真实异常。
		n.resetRingLocked()
	} else if len(prepared) > 0 {
		n.appendRingEntriesLocked(prepared)
	}
	for ch := range n.subscribers {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// resetRingLocked 释放已失效的事件，下一批有效事件到达时再分配缓冲。
func (n *UsageEventsNotifier) resetRingLocked() {
	n.ring = nil
	n.ringHead = 0
	n.ringCount = 0
}

func (n *UsageEventsNotifier) appendRingEntriesLocked(entries []usageEventRingEntry) {
	if len(n.ring) == 0 {
		n.ring = make([]usageEventRingEntry, usageEventsRingCapacity)
	}
	capacity := len(n.ring)
	var lastID int64
	if n.ringCount > 0 {
		lastID = n.ring[(n.ringHead+n.ringCount-1)%capacity].record.ID
	}
	for i := range entries {
		if entries[i].record.ID <= lastID {
			continue
		}
		lastID = entries[i].record.ID
		if n.ringCount < capacity {
			n.ring[(n.ringHead+n.ringCount)%capacity] = entries[i]
			n.ringCount++
		} else {
			n.ring[n.ringHead] = entries[i]
			n.ringHead = (n.ringHead + 1) % capacity
		}
	}
}

// CommitGeneration 返回单调递增的提交/失效代次，供 SSE 共享展示元数据缓存按波次复用。
func (n *UsageEventsNotifier) CommitGeneration() uint64 {
	if n == nil {
		return 0
	}
	n.mu.RLock()
	gen := n.commitGen
	n.mu.RUnlock()
	return gen
}

// InvalidateBuffer 清空内存事件缓冲并推进代次（供费用重算、备份恢复等写路径调用）。
func (n *UsageEventsNotifier) InvalidateBuffer() {
	if n == nil {
		return
	}
	n.mu.Lock()
	n.resetRingLocked()
	n.commitGen++
	n.mu.Unlock()
}

// InvalidateMetadata 推进元数据代次，通知 SSE 共享展示缓存立即刷新身份与 API Key 别名。
func (n *UsageEventsNotifier) InvalidateMetadata() {
	if n == nil {
		return
	}
	n.mu.Lock()
	n.commitGen++
	n.mu.Unlock()
}

// CoversIDRange 快速检查环形缓冲是否完整覆盖 (after, upperHigh] 内的下一批连续 ID。
func (n *UsageEventsNotifier) CoversIDRange(after, upperHigh int64, limit int) bool {
	if n == nil || upperHigh <= after || limit <= 0 {
		return false
	}
	n.mu.RLock()
	_, count, ok := n.locateContiguousBatchLocked(after, upperHigh, limit)
	n.mu.RUnlock()
	return ok && count > 0
}

// ReadIDBatch 尝试从内存环形缓冲直接读取 (after, upperHigh] 内最多 limit 条原始扫描行。
// 仅当 (after, nextHigh] 严格连续且无缺口时返回 ok=true，否则返回 ok=false 由调用方无缝回退 SQLite。
func (n *UsageEventsNotifier) ReadIDBatch(filter repodto.UsageQueryFilter, after, upperHigh int64, limit int, snapshot *pricing.Snapshot) ([]servicedto.UsageEventRecord, int64, int, bool) {
	if n == nil || upperHigh <= after || limit <= 0 {
		return nil, after, 0, false
	}
	n.mu.RLock()
	defer n.mu.RUnlock()

	startIdx, count, ok := n.locateContiguousBatchLocked(after, upperHigh, limit)
	if !ok || count == 0 {
		return nil, after, 0, false
	}

	hasStart := filter.StartTime != nil
	var startStr string
	if hasStart {
		startStr = timeutil.FormatStorageTime(*filter.StartTime)
	}
	hasEnd := filter.EndTime != nil
	var endStr string
	if hasEnd {
		endStr = timeutil.FormatStorageTime(*filter.EndTime)
	}
	endExclusive := filter.EndExclusive
	hasMaxID := filter.MaxID != nil
	var maxID int64
	if hasMaxID {
		maxID = *filter.MaxID
	}
	apiGroupKey := strings.TrimSpace(filter.APIGroupKey)
	model := strings.TrimSpace(filter.Model)
	authIndex := strings.TrimSpace(filter.AuthIndex)
	authType := strings.TrimSpace(filter.AuthType)
	result := strings.TrimSpace(filter.Result)

	capacity := len(n.ring)
	var rows []servicedto.UsageEventRecord
	var lastID int64
	for offset := 0; offset < count; offset++ {
		entry := &n.ring[(n.ringHead+startIdx+offset)%capacity]
		lastID = entry.record.ID
		if hasMaxID && entry.record.ID > maxID {
			continue
		}
		if hasStart && entry.rawTimestamp < startStr {
			continue
		}
		if hasEnd {
			if endExclusive {
				if entry.rawTimestamp >= endStr {
					continue
				}
			} else if entry.rawTimestamp > endStr {
				continue
			}
		}
		if apiGroupKey != "" && entry.rawAPIGroupKey != apiGroupKey {
			continue
		}
		if model != "" && entry.rawModel != model {
			continue
		}
		if authIndex != "" && entry.rawAuthIndex != authIndex {
			continue
		}
		if authType != "" && entry.rawAuthType != authType {
			continue
		}
		switch result {
		case "success":
			if entry.record.Failed {
				continue
			}
		case "failed":
			if !entry.record.Failed {
				continue
			}
		}
		rec := entry.record
		rec.PricingStyle = snapshot.PricingStyleForModel(rec.Model, rec.ModelAlias)
		rows = append(rows, rec)
	}
	return rows, lastID, count, true
}

func (n *UsageEventsNotifier) locateContiguousBatchLocked(after, upperHigh int64, limit int) (int, int, bool) {
	if n.ringCount == 0 {
		return 0, 0, false
	}
	capacity := len(n.ring)
	startIdx := sort.Search(n.ringCount, func(i int) bool {
		return n.ring[(n.ringHead+i)%capacity].record.ID > after
	})
	if startIdx >= n.ringCount {
		return 0, 0, false
	}
	expectedID := after + 1
	count := 0
	var lastID int64
	for i := startIdx; i < n.ringCount && count < limit; i++ {
		id := n.ring[(n.ringHead+i)%capacity].record.ID
		if id > upperHigh {
			break
		}
		if id != expectedID {
			return 0, 0, false
		}
		expectedID++
		lastID = id
		count++
	}
	if count == 0 || (count < limit && lastID < upperHigh) {
		return 0, 0, false
	}
	return startIdx, count, true
}

func (n *UsageEventsNotifier) Subscribe() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	n.mu.Lock()
	n.subscribers[ch] = struct{}{}
	n.mu.Unlock()
	return ch, func() {
		n.mu.Lock()
		delete(n.subscribers, ch)
		n.mu.Unlock()
	}
}

func buildUsageEventRingEntry(event *entities.UsageEvent) usageEventRingEntry {
	var modelAlias string
	if event.ModelAlias != nil {
		modelAlias = strings.TrimSpace(*event.ModelAlias)
	}
	var executionID string
	if event.ExecutionID != nil {
		executionID = strings.TrimSpace(*event.ExecutionID)
	}
	return usageEventRingEntry{
		record: servicedto.UsageEventRecord{
			ID:                       event.ID,
			Timestamp:                timeutil.NormalizeStorageTime(event.Timestamp),
			APIGroupKey:              strings.TrimSpace(event.APIGroupKey),
			Model:                    strings.TrimSpace(event.Model),
			ModelAlias:               modelAlias,
			ResponseModel:            strings.TrimSpace(event.ResponseModel),
			ReasoningEffort:          strings.TrimSpace(event.ReasoningEffort),
			ServiceTier:              strings.TrimSpace(event.ServiceTier),
			EffectiveServiceTier:     strings.TrimSpace(event.EffectiveServiceTier),
			ResponseServiceTier:      strings.TrimSpace(event.ResponseServiceTier),
			ClientIP:                 cloneOptionalString(event.ClientIP),
			XForwardedFor:            cloneOptionalString(event.XForwardedFor),
			UserAgent:                cloneOptionalString(event.UserAgent),
			ExecutorType:             strings.TrimSpace(event.ExecutorType),
			Endpoint:                 strings.TrimSpace(event.Endpoint),
			AuthType:                 strings.TrimSpace(event.AuthType),
			RequestID:                strings.TrimSpace(event.RequestID),
			ExecutionID:              executionID,
			SessionID:                strings.TrimSpace(event.SessionID),
			ParentSessionID:          cloneTrimmedOptionalString(event.ParentSessionID),
			Provider:                 strings.TrimSpace(event.Provider),
			Source:                   strings.TrimSpace(event.Source),
			AuthIndex:                strings.TrimSpace(event.AuthIndex),
			Failed:                   event.Failed,
			StatusCode:               cloneOptionalInt(event.StatusCode),
			Stream:                   cloneOptionalBool(event.Stream),
			LatencyMS:                event.LatencyMS,
			TTFTMS:                   cloneOptionalInt64(event.TTFTMS),
			InputTokens:              event.InputTokens,
			OutputTokens:             event.OutputTokens,
			ReasoningTokens:          event.ReasoningTokens,
			CacheReadTokens:          event.CacheReadTokens,
			CacheCreationTokens:      event.CacheCreationTokens,
			TotalTokens:              event.TotalTokens,
			CostUSD:                  *event.CostUSD,
			CostAvailable:            *event.CostAvailable,
			CacheCreationShortTokens: cloneOptionalInt64(event.CacheCreationShortTokens),
			CacheCreationLongTokens:  cloneOptionalInt64(event.CacheCreationLongTokens),
		},
		rawTimestamp:   timeutil.FormatStorageTime(event.Timestamp),
		rawAPIGroupKey: event.APIGroupKey,
		rawModel:       event.Model,
		rawAuthIndex:   event.AuthIndex,
		rawAuthType:    event.AuthType,
	}
}

func cloneOptionalString(value *string) *string {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func cloneTrimmedOptionalString(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func cloneOptionalInt(value *int) *int {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func cloneOptionalBool(value *bool) *bool {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func cloneOptionalInt64(value *int64) *int64 {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}
