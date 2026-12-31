package overviewstore

import (
	"fmt"
	"math"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"

	"gorm.io/gorm"
)

const (
	// 每行 24 个绑定参数；500 行占 12002 个参数（含 WHERE 范围 2 个），远低于 SQLite 16000 变量预算。
	overviewUpsertBatchSize = 500
	overviewUpsertColCount  = 24
	overviewUpsertColumns   = "bucket_start, api_group_key, model, auth_index, service_tier, reasoning_effort, request_count, success_count, failure_count, input_tokens, output_tokens, reasoning_tokens, cached_tokens, cache_read_tokens, cache_creation_tokens, total_tokens, speed_tps_sum, speed_sample_count, decode_speed_tps_sum, decode_speed_sample_count, cost_usd, unavailable_cost_count, created_at, updated_at"
	overviewUpsertRowHolder = "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
	overviewConflictTarget  = "bucket_start, api_group_key, model, auth_index, service_tier, reasoning_effort"
	overviewHourlyTableName = "usage_overview_hourly_stats"
	overviewDailyTableName  = "usage_overview_daily_stats"
)

// overviewUpsertRow 统一 hourly 与 daily 两张同构表的批量参数化 UPSERT 输入。
type overviewUpsertRow struct {
	bucketStart            time.Time
	apiGroupKey            string
	model                  string
	authIndex              string
	serviceTier            string
	reasoningEffort        string
	requestCount           int64
	successCount           int64
	failureCount           int64
	inputTokens            int64
	outputTokens           int64
	reasoningTokens        int64
	cachedTokens           int64
	cacheReadTokens        int64
	cacheCreationTokens    int64
	totalTokens            int64
	speedTPSSum            float64
	speedSampleCount       int64
	decodeSpeedTPSSum      float64
	decodeSpeedSampleCount int64
	costUSD                float64
	unavailableCostCount   int64
}

// ApplyRows 用六维唯一键批量累加原统计、已存费用和速度；调用方持有 hourly、daily、checkpoint 的共同事务。
func ApplyRows(tx *gorm.DB, hourlyRows []entities.UsageOverviewHourlyStat, dailyRows []entities.UsageOverviewDailyStat, now time.Time) error {
	normalizedNow := timeutil.NormalizeStorageTime(now)
	formattedNow := timeutil.FormatStorageTime(normalizedNow)

	if len(hourlyRows) > 0 {
		hourlyBatch := make([]overviewUpsertRow, 0, len(hourlyRows))
		for _, row := range hourlyRows {
			if err := validateOverviewFeeDelta(row.CostUSD, row.UnavailableCostCount); err != nil {
				return fmt.Errorf("hourly overview fee: %w", err)
			}
			hourlyBatch = append(hourlyBatch, overviewUpsertRow{
				bucketStart: row.BucketStart, apiGroupKey: row.APIGroupKey, model: row.Model,
				authIndex: row.AuthIndex, serviceTier: row.ServiceTier, reasoningEffort: row.ReasoningEffort,
				requestCount: row.RequestCount, successCount: row.SuccessCount, failureCount: row.FailureCount,
				inputTokens: row.InputTokens, outputTokens: row.OutputTokens, reasoningTokens: row.ReasoningTokens,
				cachedTokens: row.CachedTokens, cacheReadTokens: row.CacheReadTokens, cacheCreationTokens: row.CacheCreationTokens,
				totalTokens: row.TotalTokens, speedTPSSum: row.SpeedTPSSum, speedSampleCount: row.SpeedSampleCount,
				decodeSpeedTPSSum: row.DecodeSpeedTPSSum, decodeSpeedSampleCount: row.DecodeSpeedSampleCount,
				costUSD: *row.CostUSD, unavailableCostCount: *row.UnavailableCostCount,
			})
		}
		if err := applyOverviewUpsertRows(tx, overviewHourlyTableName, hourlyBatch, formattedNow); err != nil {
			return err
		}
	}

	if len(dailyRows) > 0 {
		dailyBatch := make([]overviewUpsertRow, 0, len(dailyRows))
		for _, row := range dailyRows {
			if err := validateOverviewFeeDelta(row.CostUSD, row.UnavailableCostCount); err != nil {
				return fmt.Errorf("daily overview fee: %w", err)
			}
			dailyBatch = append(dailyBatch, overviewUpsertRow{
				bucketStart: row.BucketStart, apiGroupKey: row.APIGroupKey, model: row.Model,
				authIndex: row.AuthIndex, serviceTier: row.ServiceTier, reasoningEffort: row.ReasoningEffort,
				requestCount: row.RequestCount, successCount: row.SuccessCount, failureCount: row.FailureCount,
				inputTokens: row.InputTokens, outputTokens: row.OutputTokens, reasoningTokens: row.ReasoningTokens,
				cachedTokens: row.CachedTokens, cacheReadTokens: row.CacheReadTokens, cacheCreationTokens: row.CacheCreationTokens,
				totalTokens: row.TotalTokens, speedTPSSum: row.SpeedTPSSum, speedSampleCount: row.SpeedSampleCount,
				decodeSpeedTPSSum: row.DecodeSpeedTPSSum, decodeSpeedSampleCount: row.DecodeSpeedSampleCount,
				costUSD: *row.CostUSD, unavailableCostCount: *row.UnavailableCostCount,
			})
		}
		if err := applyOverviewUpsertRows(tx, overviewDailyTableName, dailyBatch, formattedNow); err != nil {
			return err
		}
	}
	return nil
}

// applyOverviewUpsertRows 使用兼容 SQLite 3.24+ / PostgreSQL 的多行 INSERT ... ON CONFLICT DO UPDATE WHERE 批量累加。
// 旧 NULL 费用桶或累加溢出会使冲突行跳过更新，通过 RowsAffected != len(batch) 立即报错并由外层事务整体回滚。
func applyOverviewUpsertRows(tx *gorm.DB, table string, rows []overviewUpsertRow, formattedNow string) error {
	conflictSuffix := fmt.Sprintf(
		` ON CONFLICT(%s) DO UPDATE SET
			request_count = %s.request_count + excluded.request_count,
			success_count = %s.success_count + excluded.success_count,
			failure_count = %s.failure_count + excluded.failure_count,
			input_tokens = %s.input_tokens + excluded.input_tokens,
			output_tokens = %s.output_tokens + excluded.output_tokens,
			reasoning_tokens = %s.reasoning_tokens + excluded.reasoning_tokens,
			cached_tokens = %s.cached_tokens + excluded.cached_tokens,
			cache_read_tokens = %s.cache_read_tokens + excluded.cache_read_tokens,
			cache_creation_tokens = %s.cache_creation_tokens + excluded.cache_creation_tokens,
			total_tokens = %s.total_tokens + excluded.total_tokens,
			speed_tps_sum = %s.speed_tps_sum + excluded.speed_tps_sum,
			speed_sample_count = %s.speed_sample_count + excluded.speed_sample_count,
			decode_speed_tps_sum = %s.decode_speed_tps_sum + excluded.decode_speed_tps_sum,
			decode_speed_sample_count = %s.decode_speed_sample_count + excluded.decode_speed_sample_count,
			cost_usd = %s.cost_usd + excluded.cost_usd,
			unavailable_cost_count = %s.unavailable_cost_count + excluded.unavailable_cost_count,
			updated_at = excluded.updated_at
		WHERE %s.cost_usd IS NOT NULL AND %s.unavailable_cost_count IS NOT NULL AND %s.cost_usd + excluded.cost_usd BETWEEN ? AND ?`,
		overviewConflictTarget,
		table, table, table, table, table, table, table, table, table, table, table, table, table, table, table, table,
		table, table, table,
	)

	for start := 0; start < len(rows); start += overviewUpsertBatchSize {
		end := min(start+overviewUpsertBatchSize, len(rows))
		batch := rows[start:end]

		var sqlBuilder strings.Builder
		sqlBuilder.Grow(len("INSERT INTO  () VALUES ") + len(table) + len(overviewUpsertColumns) + len(batch)*(len(overviewUpsertRowHolder)+1) + len(conflictSuffix))
		sqlBuilder.WriteString("INSERT INTO ")
		sqlBuilder.WriteString(table)
		sqlBuilder.WriteString(" (")
		sqlBuilder.WriteString(overviewUpsertColumns)
		sqlBuilder.WriteString(") VALUES ")

		args := make([]any, 0, len(batch)*overviewUpsertColCount+2)
		for index, row := range batch {
			if index > 0 {
				sqlBuilder.WriteByte(',')
			}
			sqlBuilder.WriteString(overviewUpsertRowHolder)
			args = append(args,
				timeutil.FormatStorageTime(row.bucketStart),
				row.apiGroupKey,
				row.model,
				row.authIndex,
				row.serviceTier,
				row.reasoningEffort,
				row.requestCount,
				row.successCount,
				row.failureCount,
				row.inputTokens,
				row.outputTokens,
				row.reasoningTokens,
				row.cachedTokens,
				row.cacheReadTokens,
				row.cacheCreationTokens,
				row.totalTokens,
				row.speedTPSSum,
				row.speedSampleCount,
				row.decodeSpeedTPSSum,
				row.decodeSpeedSampleCount,
				row.costUSD,
				row.unavailableCostCount,
				formattedNow,
				formattedNow,
			)
		}
		sqlBuilder.WriteString(conflictSuffix)
		args = append(args, -math.MaxFloat64, math.MaxFloat64)

		rowsAffected, execErr := execDirectTx(tx, sqlBuilder.String(), args...)
		if execErr != nil {
			// 旧版 10 维 schema（未执行六维唯一索引迁移的过渡库）会拒绝六维 ON CONFLICT 目标；降级到逐行 update-first + insert 兼容。
			if strings.Contains(execErr.Error(), "ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint") {
				if err := applyOverviewRowsLegacyFallback(tx, table, batch, formattedNow); err != nil {
					return err
				}
				continue
			}
			return fmt.Errorf("upsert %s: %w", table, execErr)
		}
		if rowsAffected != int64(len(batch)) {
			return fmt.Errorf("upsert %s: affected %d of %d rows; existing fee row is not backfilled or accumulated amount is not finite", table, rowsAffected, len(batch))
		}
	}
	return nil
}

// execDirectTx 直接调用底层 ConnPool.ExecContext，绕过 GORM clause.Expr.Build 的字符串解析与堆分配。
func execDirectTx(tx *gorm.DB, query string, args ...any) (int64, error) {
	res, err := tx.Statement.ConnPool.ExecContext(tx.Statement.Context, query, args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// applyOverviewRowsLegacyFallback 为尚未执行六维唯一索引迁移的旧 schema 保留 update-first + insert 兼容语义。
func applyOverviewRowsLegacyFallback(tx *gorm.DB, table string, batch []overviewUpsertRow, formattedNow string) error {
	updateSQL := fmt.Sprintf(
		`UPDATE %s SET
			request_count = request_count + ?,
			success_count = success_count + ?,
			failure_count = failure_count + ?,
			input_tokens = input_tokens + ?,
			output_tokens = output_tokens + ?,
			reasoning_tokens = reasoning_tokens + ?,
			cached_tokens = cached_tokens + ?,
			cache_read_tokens = cache_read_tokens + ?,
			cache_creation_tokens = cache_creation_tokens + ?,
			total_tokens = total_tokens + ?,
			speed_tps_sum = speed_tps_sum + ?,
			speed_sample_count = speed_sample_count + ?,
			decode_speed_tps_sum = decode_speed_tps_sum + ?,
			decode_speed_sample_count = decode_speed_sample_count + ?,
			cost_usd = cost_usd + ?,
			unavailable_cost_count = unavailable_cost_count + ?,
			updated_at = ?
		WHERE bucket_start = ? AND api_group_key = ? AND model = ? AND auth_index = ? AND service_tier = ? AND reasoning_effort = ?
		  AND cost_usd IS NOT NULL AND unavailable_cost_count IS NOT NULL AND cost_usd + ? BETWEEN ? AND ?`,
		table,
	)
	insertSQL := fmt.Sprintf("INSERT INTO %s (%s) VALUES %s", table, overviewUpsertColumns, overviewUpsertRowHolder)
	for _, row := range batch {
		bucketStart := timeutil.FormatStorageTime(row.bucketStart)
		updateRes := tx.Exec(updateSQL,
			row.requestCount, row.successCount, row.failureCount,
			row.inputTokens, row.outputTokens, row.reasoningTokens,
			row.cachedTokens, row.cacheReadTokens, row.cacheCreationTokens, row.totalTokens,
			row.speedTPSSum, row.speedSampleCount, row.decodeSpeedTPSSum, row.decodeSpeedSampleCount,
			row.costUSD, row.unavailableCostCount, formattedNow,
			bucketStart, row.apiGroupKey, row.model, row.authIndex, row.serviceTier, row.reasoningEffort,
			row.costUSD, -math.MaxFloat64, math.MaxFloat64,
		)
		if updateRes.Error != nil {
			return fmt.Errorf("update %s: %w", table, updateRes.Error)
		}
		if updateRes.RowsAffected > 0 {
			continue
		}
		insertRes := tx.Exec(insertSQL,
			bucketStart, row.apiGroupKey, row.model, row.authIndex, row.serviceTier, row.reasoningEffort,
			row.requestCount, row.successCount, row.failureCount,
			row.inputTokens, row.outputTokens, row.reasoningTokens,
			row.cachedTokens, row.cacheReadTokens, row.cacheCreationTokens, row.totalTokens,
			row.speedTPSSum, row.speedSampleCount, row.decodeSpeedTPSSum, row.decodeSpeedSampleCount,
			row.costUSD, row.unavailableCostCount, formattedNow, formattedNow,
		)
		if insertRes.Error != nil {
			return fmt.Errorf("insert %s: %w; existing fee row is not backfilled, accumulated amount is not finite, or insert failed", table, insertRes.Error)
		}
	}
	return nil
}

// validateOverviewFeeDelta 拒绝未回填或非有限值，保留显式零价和缺价计数。
func validateOverviewFeeDelta(cost *float64, unavailable *int64) error {
	if cost == nil || unavailable == nil {
		return fmt.Errorf("cost_usd/unavailable_cost_count is not backfilled")
	}
	if math.IsNaN(*cost) || math.IsInf(*cost, 0) {
		return fmt.Errorf("cost_usd is not finite")
	}
	return nil
}
