package repository

import (
	"database/sql"
	"fmt"
	"math"
	"sort"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository/dto"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

// ListUsageSessionsWithFilter 在单次短读取事务中选根、排序并完成当前十行的全部指标。
// ID 上界只屏蔽后续插入，不承诺跨点击冻结清理或费用重算。
func ListUsageSessionsWithFilter(db *gorm.DB, filter dto.UsageSessionQuery) (*dto.UsageSessionsPageRecord, error) {
	if db == nil {
		return nil, fmt.Errorf("database is nil")
	}
	page := &dto.UsageSessionsPageRecord{Sessions: []dto.UsageSessionRecord{}}
	err := db.Clauses(dbresolver.Read).Transaction(func(tx *gorm.DB) error {
		if filter.UpperEventID == 0 {
			if err := tx.Model(&entities.UsageEvent{}).Select("COALESCE(MAX(id), 0)").Scan(&filter.UpperEventID).Error; err != nil {
				return fmt.Errorf("load session event upper bound: %w", err)
			}
		}
		page.UpperEventID = filter.UpperEventID
		groups, err := ResolveUsageSessionMembership(tx, filter)
		if err != nil {
			return err
		}
		ordered, err := usageSessionActivity(tx, groups, filter.UpperEventID)
		if err != nil {
			return err
		}
		page.TotalCount = int64(len(ordered))
		for _, item := range ordered {
			if filter.AfterTimestamp != nil && !sessionActivityBefore(item.record.LatestActivity, item.record.LatestEventID, *filter.AfterTimestamp, filter.AfterEventID) {
				continue
			}
			if len(page.Sessions) == dto.UsageSessionsBatchSize {
				page.HasMore = true
				break
			}
			row := item.record
			if err := aggregateUsageSession(tx, groups[item.group], filter.UpperEventID, &row); err != nil {
				return err
			}
			page.Sessions = append(page.Sessions, row)
		}
		return nil
	}, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	return page, nil
}

type usageSessionOrdered struct {
	group  int
	record dto.UsageSessionRecord
}

func sessionActivityBefore(at time.Time, id int64, other time.Time, otherID int64) bool {
	return at.Before(other) || at.Equal(other) && id < otherID
}

func usageSessionActivity(db *gorm.DB, groups []dto.UsageSessionMembers, upper int64) ([]usageSessionOrdered, error) {
	owners := make(map[usageSessionKey]*dto.UsageSessionRecord, len(groups))
	byAPI := make(map[string][]string)
	result := make([]usageSessionOrdered, len(groups))
	for i, g := range groups {
		result[i] = usageSessionOrdered{group: i, record: dto.UsageSessionRecord{APIGroupKey: g.APIGroupKey, RootSessionID: g.RootSessionID}}
		for _, id := range g.SessionIDs {
			owners[usageSessionKey{g.APIGroupKey, id}] = &result[i].record
			byAPI[g.APIGroupKey] = append(byAPI[g.APIGroupKey], id)
		}
	}
	// 只取排序所需字段；timestamp 文本 MAX 和 MAX(id) 都不代表最近活动。
	for api, ids := range byAPI {
		for from := 0; from < len(ids); from += usageSessionSelectBatchSize {
			batch := ids[from:min(from+usageSessionSelectBatchSize, len(ids))]
			if err := scanUsageSessionActivity(usageSessionMemberQuery(db, api, batch, upper), api, owners); err != nil {
				return nil, fmt.Errorf("load session activity: %w", err)
			}
		}
	}
	sort.Slice(result, func(i, j int) bool {
		a, b := result[i].record, result[j].record
		return sessionActivityBefore(b.LatestActivity, b.LatestEventID, a.LatestActivity, a.LatestEventID)
	})
	return result, nil
}

// 一个成员批次也可能包含大量请求；读取时直接更新所属根的首末活动，批次结束即关闭游标。
func scanUsageSessionActivity(query *gorm.DB, api string, owners map[usageSessionKey]*dto.UsageSessionRecord) error {
	rows, err := query.Select("id, session_id, timestamp").Rows()
	if err != nil {
		return err
	}
	defer rows.Close()

	var id int64
	var session string
	var at sql.NullTime
	for rows.Next() {
		if err := rows.Scan(&id, &session, &at); err != nil {
			return err
		}
		row := owners[usageSessionKey{api, session}]
		if row.FirstActivity.IsZero() || at.Time.Before(row.FirstActivity) {
			row.FirstActivity = at.Time
		}
		if sessionActivityBefore(row.LatestActivity, row.LatestEventID, at.Time, id) {
			row.LatestActivity = at.Time
			row.LatestEventID = id
		}
	}
	return rows.Err()
}

func usageSessionMemberQuery(db *gorm.DB, api string, ids []string, upper int64) *gorm.DB {
	return db.Model(&entities.UsageEvent{}).Where("api_group_key = ? AND session_id IN ? AND id <= ?", api, ids, upper)
}

type usageSessionAggregateRow struct {
	AuthType, AuthIndex, Provider, Source, Model, ModelAlias string
	dto.UsageSessionMetrics
	InvalidCostCount int64
}

// SQL 使用普通 SUM/CASE/GROUP BY，避免读取完整执行明细；分块合并 sum/count 后再计算均值。
const usageSessionAggregateColumns = `auth_type, auth_index, provider, source, model, COALESCE(model_alias, '') AS model_alias,
 COUNT(*) AS total_count, SUM(CASE WHEN failed THEN 1 ELSE 0 END) AS failed_count,
 SUM(CASE WHEN latency_ms >= 0 AND latency_ms <= 1.7976931348623157e308 THEN latency_ms ELSE 0 END) AS latency_sum_ms,
 SUM(CASE WHEN latency_ms >= 0 AND latency_ms <= 1.7976931348623157e308 THEN 1 ELSE 0 END) AS latency_sample_count,
 SUM(CASE WHEN ttft_ms > 0 AND ttft_ms <= 1.7976931348623157e308 THEN ttft_ms ELSE 0 END) AS ttft_sum_ms,
 SUM(CASE WHEN ttft_ms > 0 AND ttft_ms <= 1.7976931348623157e308 THEN 1 ELSE 0 END) AS ttft_sample_count,
 SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(reasoning_tokens) AS reasoning_tokens,
 SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_creation_tokens) AS cache_creation_tokens, SUM(total_tokens) AS total_tokens,
 SUM(CASE WHEN cost_available THEN cost_usd ELSE 0 END) AS known_cost_usd,
 SUM(CASE WHEN NOT cost_available THEN 1 ELSE 0 END) AS unpriced_count,
 SUM(CASE WHEN cost_usd IS NULL OR cost_available IS NULL OR cost_usd > 1.7976931348623157e308 OR cost_usd < -1.7976931348623157e308 THEN 1 ELSE 0 END) AS invalid_cost_count`

func aggregateUsageSession(db *gorm.DB, g dto.UsageSessionMembers, upper int64, result *dto.UsageSessionRecord) error {
	result.SubagentCount = int64(max(0, len(g.SessionIDs)-1))
	sources := make(map[string]*dto.UsageSessionSource)
	models := make(map[string]*dto.UsageSessionModel)
	for from := 0; from < len(g.SessionIDs); from += usageSessionSelectBatchSize {
		var rows []usageSessionAggregateRow
		if err := usageSessionMemberQuery(db, g.APIGroupKey, g.SessionIDs[from:min(from+usageSessionSelectBatchSize, len(g.SessionIDs))], upper).Select(usageSessionAggregateColumns).Group("auth_type,auth_index,provider,source,model,COALESCE(model_alias, '')").Scan(&rows).Error; err != nil {
			return fmt.Errorf("aggregate session metrics: %w", err)
		}
		for _, row := range rows {
			if row.InvalidCostCount > 0 || math.IsNaN(row.KnownCostUSD) || math.IsInf(row.KnownCostUSD, 0) {
				return fmt.Errorf("session %q has NULL or non-finite persisted cost or availability", g.RootSessionID)
			}
			m := &result.Metrics
			r := row.UsageSessionMetrics
			m.TotalCount += r.TotalCount
			m.FailedCount += r.FailedCount
			m.LatencySumMS += r.LatencySumMS
			m.LatencySampleCount += r.LatencySampleCount
			m.TTFTSumMS += r.TTFTSumMS
			m.TTFTSampleCount += r.TTFTSampleCount
			m.InputTokens += r.InputTokens
			m.OutputTokens += r.OutputTokens
			m.ReasoningTokens += r.ReasoningTokens
			m.CacheReadTokens += r.CacheReadTokens
			m.CacheCreationTokens += r.CacheCreationTokens
			m.TotalTokens += r.TotalTokens
			m.KnownCostUSD += r.KnownCostUSD
			m.UnpricedCount += r.UnpricedCount
			key := row.AuthType + "\x00" + row.AuthIndex
			if row.AuthIndex == "" {
				key += "\x00" + row.Provider + "\x00" + row.Source
			}
			source := sources[key]
			if source == nil {
				source = &dto.UsageSessionSource{IdentityKey: key, AuthType: row.AuthType, AuthIndex: row.AuthIndex, Provider: row.Provider, Source: row.Source}
				sources[key] = source
			}
			source.TotalTokens += r.TotalTokens
			source.RecordCount += r.TotalCount
			model := models[row.Model]
			if model == nil {
				model = &dto.UsageSessionModel{Model: row.Model, ModelAlias: row.ModelAlias}
				models[row.Model] = model
			} else if model.ModelAlias != row.ModelAlias {
				// 仅当所有分组（含跨批次记录）别名一致时才展示。
				model.ModelAlias = ""
			}
			model.TotalTokens += r.TotalTokens
			model.RecordCount += r.TotalCount
		}
	}
	if math.IsNaN(result.Metrics.KnownCostUSD) || math.IsInf(result.Metrics.KnownCostUSD, 0) {
		return fmt.Errorf("non-finite session cost sum")
	}
	for _, row := range sources {
		result.Sources = append(result.Sources, *row)
	}
	for _, row := range models {
		result.Models = append(result.Models, *row)
	}
	sort.Slice(result.Sources, func(i, j int) bool {
		a, b := result.Sources[i], result.Sources[j]
		if a.TotalTokens != b.TotalTokens {
			return a.TotalTokens > b.TotalTokens
		}
		if a.RecordCount != b.RecordCount {
			return a.RecordCount > b.RecordCount
		}
		return a.IdentityKey < b.IdentityKey
	})
	sort.Slice(result.Models, func(i, j int) bool {
		a, b := result.Models[i], result.Models[j]
		if a.TotalTokens != b.TotalTokens {
			return a.TotalTokens > b.TotalTokens
		}
		if a.RecordCount != b.RecordCount {
			return a.RecordCount > b.RecordCount
		}
		return a.Model < b.Model
	})
	result.HealthBuckets = make([]dto.UsageSessionHealthBucket, dto.UsageSessionHealthBucketCount)
	type healthPoint struct {
		ID        int64
		Timestamp time.Time
		Failed    bool
	}
	var points []healthPoint
	for from := 0; from < len(g.SessionIDs); from += usageSessionSelectBatchSize {
		var batch []healthPoint
		if err := usageSessionMemberQuery(db, g.APIGroupKey, g.SessionIDs[from:min(from+usageSessionSelectBatchSize, len(g.SessionIDs))], upper).Select("id,timestamp,failed").Scan(&batch).Error; err != nil {
			return fmt.Errorf("load session health sequence: %w", err)
		}
		points = append(points, batch...)
	}
	sort.Slice(points, func(i, j int) bool {
		return sessionActivityBefore(points[i].Timestamp, points[i].ID, points[j].Timestamp, points[j].ID)
	})
	const bucketCount = dto.UsageSessionHealthBucketCount
	if n := len(points); n >= bucketCount {
		for i, item := range points {
			idx := i * bucketCount / n
			if item.Failed {
				result.HealthBuckets[idx].FailedCount++
			} else {
				result.HealthBuckets[idx].SuccessCount++
			}
		}
	} else if n > 0 {
		for b := range bucketCount {
			if points[b*n/bucketCount].Failed {
				result.HealthBuckets[b].FailedCount = 1
			} else {
				result.HealthBuckets[b].SuccessCount = 1
			}
		}
	}
	var roots []struct {
		ID        int64
		Timestamp time.Time
		UserAgent *string
	}
	if err := usageSessionMemberQuery(db, g.APIGroupKey, []string{g.RootSessionID}, upper).Select("id,timestamp,user_agent").Scan(&roots).Error; err != nil {
		return fmt.Errorf("load root user agent: %w", err)
	}
	var latest time.Time
	var latestID int64
	for _, row := range roots {
		if sessionActivityBefore(latest, latestID, row.Timestamp, row.ID) {
			latest, latestID = row.Timestamp, row.ID
			result.RootUserAgent = row.UserAgent
		}
	}
	return nil
}
