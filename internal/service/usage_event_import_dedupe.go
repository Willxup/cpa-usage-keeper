package service

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"strings"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"gorm.io/gorm"
)

type usageImportCandidate struct {
	row         int
	fingerprint [sha256.Size]byte
}

// 查重只看请求本身：所选凭证、API Key 及由凭证补齐的 provider 都不参与，
// 同一份文件换一组凭证或 Key 再导入仍按重复跳过。
func usageImportExecution(event entities.UsageEvent) string {
	if event.ExecutionID == nil {
		return ""
	}
	return strings.TrimSpace(*event.ExecutionID)
}

func usageImportFingerprint(event entities.UsageEvent) [sha256.Size]byte {
	// 长度前缀区分包含分隔符的不同字段组合，可选整数保留空值与 0 的区别。
	var buffer [256]byte
	data := binary.AppendVarint(buffer[:0], event.Timestamp.UTC().UnixNano())
	for _, value := range []string{
		event.Endpoint, event.Model, event.ResponseModel, event.ServiceTier, event.ReasoningEffort, event.RequestID, event.SessionID,
	} {
		data = binary.AppendUvarint(data, uint64(len(value)))
		data = append(data, value...)
	}
	for _, value := range []int64{
		event.InputTokens, event.OutputTokens, event.ReasoningTokens,
		event.CacheReadTokens, event.CacheCreationTokens, event.LatencyMS,
	} {
		data = binary.AppendVarint(data, value)
	}
	data = append(data, 0)
	if event.Failed {
		data[len(data)-1] = 1
	}
	if event.TTFTMS != nil {
		data = binary.AppendVarint(append(data, 1), *event.TTFTMS)
	} else {
		data = append(data, 0)
	}
	if event.StatusCode != nil {
		data = binary.AppendVarint(append(data, 1), int64(*event.StatusCode))
	} else {
		data = append(data, 0)
	}
	return sha256.Sum256(data)
}

type usageImportDuplicateIndex struct {
	executions map[string]struct{}
	facts      map[[sha256.Size]byte]bool // 指纹存在，且值为 true 时代表至少一条记录缺少 execution_id。
}

func newUsageImportDuplicateIndex() usageImportDuplicateIndex {
	return usageImportDuplicateIndex{
		executions: make(map[string]struct{}),
		facts:      make(map[[sha256.Size]byte]bool),
	}
}

func (d usageImportDuplicateIndex) contains(execution string, fingerprint [sha256.Size]byte) bool {
	hasNoExecution, found := d.facts[fingerprint]
	if execution == "" {
		return found
	}
	_, found = d.executions[execution]
	return found || hasNoExecution
}

func (d usageImportDuplicateIndex) add(execution string, fingerprint [sha256.Size]byte) {
	if execution != "" {
		d.executions[execution] = struct{}{}
	}
	d.facts[fingerprint] = d.facts[fingerprint] || execution == ""
}

func removeExistingUsageImportEvents(ctx context.Context, db *gorm.DB, events []entities.UsageEvent, candidates []usageImportCandidate, index usageImportDuplicateIndex, result *UsageEventImportResult) ([]entities.UsageEvent, error) {
	minTime, maxTime := events[0].Timestamp, events[0].Timestamp
	for i := 1; i < len(events); i++ {
		at := events[i].Timestamp
		if at.Before(minTime) {
			minTime = at
		}
		if at.After(maxTime) {
			maxTime = at
		}
	}

	matches := newUsageImportDuplicateIndex()
	hasCandidateWithoutExecution := len(index.executions) != len(events)
	err := repository.ScanUsageEventImportCandidates(ctx, db, minTime, maxTime, func(event entities.UsageEvent) {
		execution := usageImportExecution(event)
		if _, found := index.executions[execution]; found {
			matches.executions[execution] = struct{}{}
		}
		if execution != "" && !hasCandidateWithoutExecution {
			return
		}
		// 只记录能匹配本次文件的键，归档扫描的内存开销与现存数据量无关。
		fingerprint := usageImportFingerprint(event)
		if hasNoExecution, found := index.facts[fingerprint]; found && (hasNoExecution || execution == "") {
			matches.facts[fingerprint] = matches.facts[fingerprint] || execution == ""
		}
	})
	if err != nil {
		return nil, err
	}

	kept := events[:0]
	for i := range events {
		event, candidate := events[i], candidates[i]
		if matches.contains(usageImportExecution(event), candidate.fingerprint) {
			result.skip(candidate.row, "duplicate")
			continue
		}
		event.EventKey = usageImportFallbackEventKey(event, candidate.fingerprint)
		kept = append(kept, event)
	}
	clear(events[len(kept):])
	return kept, nil
}
