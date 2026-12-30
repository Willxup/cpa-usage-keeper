package repository

import (
	"context"
	"database/sql"
	"fmt"

	"cpa-usage-keeper/internal/entities"

	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

const (
	// usageAggregationEventPageLimit 是共享和 fallback 路径共同使用的最大事件页大小。
	usageAggregationEventPageLimit = 1000
	// 使用 COALESCE 保护旧迁移数据中允许 NULL 的文本与数值列，保持与 GORM struct 零值解码 100% 一致。
	usageAggregationEventPageSQL = `SELECT
		id,
		COALESCE(api_group_key, ''),
		COALESCE(model, ''),
		model_alias,
		COALESCE(auth_index, ''),
		COALESCE(service_tier, ''),
		COALESCE(response_service_tier, ''),
		COALESCE(reasoning_effort, ''),
		COALESCE(endpoint, ''),
		COALESCE(executor_type, ''),
		timestamp,
		COALESCE(failed, 0),
		generate,
		COALESCE(latency_ms, 0),
		ttft_ms,
		COALESCE(input_tokens, 0),
		COALESCE(output_tokens, 0),
		COALESCE(reasoning_tokens, 0),
		COALESCE(cached_tokens, 0),
		COALESCE(cache_read_tokens, 0),
		COALESCE(cache_creation_tokens, 0),
		COALESCE(total_tokens, 0),
		cost_usd,
		cost_available
	FROM usage_events
	WHERE id > ? AND id <= ?
	ORDER BY id asc
	LIMIT ?`
)

// LoadUsageAggregationTargetEventID 用 Reader 固定本轮开始时可见的最大事件 ID。
func LoadUsageAggregationTargetEventID(ctx context.Context, db *gorm.DB) (int64, error) {
	if db == nil {
		return 0, fmt.Errorf("database is nil")
	}
	// MAX 只返回一个整数，不加载事件实体；后续页面都受该 target 上界约束。
	var targetEventID int64
	if err := db.Clauses(dbresolver.Read).WithContext(ctx).
		Model(&entities.UsageEvent{}).
		Select("COALESCE(MAX(id), 0)").
		Scan(&targetEventID).Error; err != nil {
		return 0, fmt.Errorf("load usage aggregation target event id: %w", err)
	}
	return targetEventID, nil
}

// LoadUsageAggregationEventPage 用固定投影从 Reader 加载 afterID 与 targetID 之间的一页事件。
func LoadUsageAggregationEventPage(ctx context.Context, db *gorm.DB, afterID, targetID int64, limit int) ([]entities.UsageEvent, error) {
	if db == nil {
		return nil, fmt.Errorf("database is nil")
	}
	// 已追到目标时直接返回空页，不访问数据库也不启动写事务。
	if targetID <= afterID {
		return []entities.UsageEvent{}, nil
	}
	if afterID < 0 || targetID < 0 {
		return nil, fmt.Errorf("usage aggregation event bounds must be non-negative: after=%d target=%d", afterID, targetID)
	}
	// 非正 limit 属于调用错误；过大 limit 收敛到固定 1000，避免单页无界增长。
	if limit <= 0 {
		return nil, fmt.Errorf("usage aggregation event page limit must be positive")
	}
	if limit > usageAggregationEventPageLimit {
		limit = usageAggregationEventPageLimit
	}
	if ctx == nil {
		ctx = context.Background()
	}
	// 若调用方注册了自定义 GORM Query 回调（例如测试按页计数或故障注入），沿用 GORM Find 以保持回调契约。
	if hasCustomGORMCallbacks(db.Callback().Query()) {
		var events []entities.UsageEvent
		if err := db.Clauses(dbresolver.Read).WithContext(ctx).
			Model(&entities.UsageEvent{}).
			Select(entities.UsageAggregationEventProjectionColumns).
			Where("id > ? AND id <= ?", afterID, targetID).
			Order("id asc").
			Limit(limit).
			Find(&events).Error; err != nil {
			return nil, fmt.Errorf("load usage aggregation event page: %w", err)
		}
		return events, nil
	}
	// 生产热路径直接用 database/sql rows.Scan + 连续切片，消除 GORM scanIntoStruct 反射与堆分配。
	rows, err := db.Clauses(dbresolver.Read).WithContext(ctx).Raw(usageAggregationEventPageSQL, afterID, targetID, limit).Rows()
	if err != nil {
		return nil, fmt.Errorf("load usage aggregation event page: %w", err)
	}
	defer rows.Close()

	// 小增量按 ID 范围缩小预留，空号较多时仍沿用原上限，实际行数由查询决定。
	pageCap := int(min(targetID-afterID, int64(limit), 256))
	events := make([]entities.UsageEvent, 0, pageCap)
	// 用连续值 slab 承接每页可选字段，消除每行 4 次独立指针堆分配。
	modelAliases := make([]string, 0, min(pageCap, 64))
	generates := make([]bool, 0, pageCap)
	ttfts := make([]int64, 0, pageCap)
	costs := make([]float64, 0, pageCap)
	costAvails := make([]bool, 0, pageCap)

	type ptrFixup struct {
		eventIdx     int
		aliasIdx     int
		genIdx       int
		ttftIdx      int
		costIdx      int
		costAvailIdx int
	}
	fixups := make([]ptrFixup, 0, pageCap)

	for rows.Next() {
		var (
			event         entities.UsageEvent
			modelAlias    sql.NullString
			rawTimestamp  any
			generate      sql.NullBool
			ttftMS        sql.NullInt64
			costUSD       sql.NullFloat64
			costAvailable sql.NullBool
		)
		if err := rows.Scan(
			&event.ID,
			&event.APIGroupKey,
			&event.Model,
			&modelAlias,
			&event.AuthIndex,
			&event.ServiceTier,
			&event.ResponseServiceTier,
			&event.ReasoningEffort,
			&event.Endpoint,
			&event.ExecutorType,
			&rawTimestamp,
			&event.Failed,
			&generate,
			&event.LatencyMS,
			&ttftMS,
			&event.InputTokens,
			&event.OutputTokens,
			&event.ReasoningTokens,
			&event.CachedTokens,
			&event.CacheReadTokens,
			&event.CacheCreationTokens,
			&event.TotalTokens,
			&costUSD,
			&costAvailable,
		); err != nil {
			return nil, fmt.Errorf("scan usage aggregation event page: %w", err)
		}
		ts, err := parseScannedStorageTimestamp(rawTimestamp)
		if err != nil {
			return nil, fmt.Errorf("parse usage aggregation event %d timestamp: %w", event.ID, err)
		}
		event.Timestamp = ts
		fix := ptrFixup{eventIdx: len(events), aliasIdx: -1, genIdx: -1, ttftIdx: -1, costIdx: -1, costAvailIdx: -1}
		if modelAlias.Valid {
			fix.aliasIdx = len(modelAliases)
			modelAliases = append(modelAliases, modelAlias.String)
		}
		if generate.Valid {
			fix.genIdx = len(generates)
			generates = append(generates, generate.Bool)
		}
		if ttftMS.Valid {
			fix.ttftIdx = len(ttfts)
			ttfts = append(ttfts, ttftMS.Int64)
		}
		if costUSD.Valid {
			fix.costIdx = len(costs)
			costs = append(costs, costUSD.Float64)
		}
		if costAvailable.Valid {
			fix.costAvailIdx = len(costAvails)
			costAvails = append(costAvails, costAvailable.Bool)
		}
		events = append(events, event)
		fixups = append(fixups, fix)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate usage aggregation event page: %w", err)
	}
	for _, fix := range fixups {
		ev := &events[fix.eventIdx]
		if fix.aliasIdx >= 0 {
			ev.ModelAlias = &modelAliases[fix.aliasIdx]
		}
		if fix.genIdx >= 0 {
			ev.Generate = &generates[fix.genIdx]
		}
		if fix.ttftIdx >= 0 {
			ev.TTFTMS = &ttfts[fix.ttftIdx]
		}
		if fix.costIdx >= 0 {
			ev.CostUSD = &costs[fix.costIdx]
		}
		if fix.costAvailIdx >= 0 {
			ev.CostAvailable = &costAvails[fix.costAvailIdx]
		}
	}
	return events, nil
}
