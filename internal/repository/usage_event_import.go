package repository

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

// ScanUsageEventImportCandidates 用同一个读取快照查热表和归档，避免归档搬迁期间漏掉重复行。
func ScanUsageEventImportCandidates(ctx context.Context, db *gorm.DB, start, end time.Time, visit func(entities.UsageEvent)) error {
	start, end = timeutil.NormalizeStorageTime(start), timeutil.NormalizeStorageTime(end)
	return db.WithContext(ctx).Clauses(dbresolver.Read).Transaction(func(tx *gorm.DB) error {
		// 热表候选窗口放宽 ±1 秒，确保亚秒截断或四舍五入时仍能命中同一 execution_id。
		for _, segment := range usageEventTimeReads(start.Add(-time.Second), end.Add(time.Second), true) {
			query := segment.query(tx.Model(&entities.UsageEvent{}))
			if err := scanUsageEventImportRows(query, func(event entities.UsageEvent) {
				if segment.contains(event.Timestamp) {
					visit(event)
				}
			}); err != nil {
				return fmt.Errorf("scan usage event import hot candidates: %w", err)
			}
		}

		var hasArchive bool
		if err := tx.Raw("SELECT EXISTS (SELECT 1 FROM usage_events_archive LIMIT 1)").Row().Scan(&hasArchive); err != nil {
			return fmt.Errorf("check usage event archive for import: %w", err)
		}
		if !hasArchive {
			return nil
		}
		// 归档没有时间二级索引，整次导入只扫一次。两侧留足旧时间偏移的跨日余量。
		query := tx.Model(&entities.UsageEventArchive{}).Where("substr(timestamp, 1, 10) BETWEEN ? AND ?",
			start.AddDate(0, 0, -2).Format(time.DateOnly), end.AddDate(0, 0, 2).Format(time.DateOnly))
		if err := scanUsageEventImportRows(query, visit); err != nil {
			return fmt.Errorf("scan usage event import archive candidates: %w", err)
		}
		return nil
	}, &sql.TxOptions{ReadOnly: true})
}

func scanUsageEventImportRows(query *gorm.DB, visit func(entities.UsageEvent)) error {
	// 只读取查重用的请求字段；旧库部分字段可为 NULL，按归一化事件的默认值对比。TTFT 与状态码保留可空语义。
	rows, err := query.Select(
		"timestamp", "execution_id",
		"COALESCE(endpoint, '')", "COALESCE(model, '')", "response_model", "service_tier",
		"reasoning_effort", "COALESCE(request_id, '')", "COALESCE(session_id, '')", "COALESCE(input_tokens, 0)",
		"COALESCE(output_tokens, 0)", "COALESCE(reasoning_tokens, 0)", "cache_read_tokens", "cache_creation_tokens",
		"COALESCE(latency_ms, 0)", "ttft_ms", "COALESCE(failed, false)", "status_code",
	).Rows()
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var timestamp string
		var event entities.UsageEvent
		if err := rows.Scan(&timestamp, &event.ExecutionID,
			&event.Endpoint, &event.Model, &event.ResponseModel, &event.ServiceTier, &event.ReasoningEffort,
			&event.RequestID, &event.SessionID, &event.InputTokens, &event.OutputTokens, &event.ReasoningTokens,
			&event.CacheReadTokens, &event.CacheCreationTokens, &event.LatencyMS, &event.TTFTMS, &event.Failed, &event.StatusCode,
		); err != nil {
			return err
		}
		event.Timestamp, err = timeutil.ParseStorageTime(timestamp)
		if err != nil {
			return err
		}
		visit(event)
	}
	return rows.Err()
}
