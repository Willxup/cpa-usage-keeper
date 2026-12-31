package activitystore

import (
	"fmt"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"

	"gorm.io/gorm"
)

const (
	// 每行 14 个绑定参数；900 行占 12600 个参数，远低于 SQLite 16000 变量预算。
	activityUpsertBatchSize = 900
	activityUpsertColCount  = 14
	activityUpsertColumns   = "grain, bucket_start, bucket_end, api_group_key, success_count, failure_count, input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_creation_tokens, total_tokens, created_at, updated_at"
	activityUpsertRowHolder = "(?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
	// 兼容 SQLite 3.24+ / PostgreSQL 的批量 UPSERT；bucket_end 对同一桶不变，冲突更新时跳过以减少二级索引写放大。
	activityUpsertConflictSuffix = ` ON CONFLICT(grain, bucket_start, api_group_key) DO UPDATE SET
		success_count = usage_activity_stats.success_count + excluded.success_count,
		failure_count = usage_activity_stats.failure_count + excluded.failure_count,
		input_tokens = usage_activity_stats.input_tokens + excluded.input_tokens,
		output_tokens = usage_activity_stats.output_tokens + excluded.output_tokens,
		reasoning_tokens = usage_activity_stats.reasoning_tokens + excluded.reasoning_tokens,
		cache_read_tokens = usage_activity_stats.cache_read_tokens + excluded.cache_read_tokens,
		cache_creation_tokens = usage_activity_stats.cache_creation_tokens + excluded.cache_creation_tokens,
		total_tokens = usage_activity_stats.total_tokens + excluded.total_tokens,
		updated_at = excluded.updated_at`
)

// ApplyRows 用统一批量参数化 UPSERT 把内存 Activity rows 累加到数据库。
func ApplyRows(tx *gorm.DB, rows []entities.UsageActivityStat, now time.Time) error {
	if len(rows) == 0 {
		return nil
	}
	formattedNow := timeutil.FormatStorageTime(timeutil.NormalizeStorageTime(now))
	for start := 0; start < len(rows); start += activityUpsertBatchSize {
		end := min(start+activityUpsertBatchSize, len(rows))
		batch := rows[start:end]

		var sqlBuilder strings.Builder
		sqlBuilder.Grow(len("INSERT INTO usage_activity_stats () VALUES ") + len(activityUpsertColumns) + len(batch)*(len(activityUpsertRowHolder)+1) + len(activityUpsertConflictSuffix))
		sqlBuilder.WriteString("INSERT INTO usage_activity_stats (")
		sqlBuilder.WriteString(activityUpsertColumns)
		sqlBuilder.WriteString(") VALUES ")

		args := make([]any, 0, len(batch)*activityUpsertColCount)
		for index, row := range batch {
			if index > 0 {
				sqlBuilder.WriteByte(',')
			}
			sqlBuilder.WriteString(activityUpsertRowHolder)
			// sortableTime serializer 落库为固定宽度 UTC 字符串，批量 UPSERT 保持完全一致格式。
			args = append(args,
				row.Grain,
				timeutil.FormatSortableStorageTime(row.BucketStart),
				timeutil.FormatSortableStorageTime(row.BucketEnd),
				row.APIGroupKey,
				row.SuccessCount,
				row.FailureCount,
				row.InputTokens,
				row.OutputTokens,
				row.ReasoningTokens,
				row.CacheReadTokens,
				row.CacheCreationTokens,
				row.TotalTokens,
				formattedNow,
				formattedNow,
			)
		}
		sqlBuilder.WriteString(activityUpsertConflictSuffix)

		// 直接走底层 ConnPool.ExecContext 绕过 GORM clause.Expr.Build 逐字符解析与分配。
		if _, err := tx.Statement.ConnPool.ExecContext(tx.Statement.Context, sqlBuilder.String(), args...); err != nil {
			return fmt.Errorf("upsert usage activity rows [%d:%d]: %w", start, end, err)
		}
	}
	return nil
}
