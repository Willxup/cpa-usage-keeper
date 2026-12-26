// Package wrapped 为年度回顾提供只读统计。只有逐请求亮点才扫描原始请求。
package wrapped

import (
	"context"
	"fmt"
	"sort"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"

	"gorm.io/gorm"
)

// Summary 是一年的汇总。没有任何用量时 Days 为 0，其余字段保持零值。
type Summary struct {
	Year int `json:"year"`
	// FirstUsed 取最早一次请求；明细早于汇总表时它会早于 From。
	FirstUsed  string `json:"first_used"`
	From       string `json:"from"`
	To         string `json:"to"`
	Days       int    `json:"days"`
	ActiveDays int    `json:"active_days"`
	StreakDays int    `json:"streak_days"`
	Totals     Totals `json:"totals"`
	// Models 按 Token 从多到少排列，Activity 用下标引用它。
	Models []Model `json:"models"`
	Months []Month `json:"months"`
	// 为 nil 时，Activity 只精确到日，本地小时分布由亮点接口补充。
	HourlyRequests  *[24]int64 `json:"hourly_requests"`
	WeekendRequests int64      `json:"weekend_requests"`
	TopEffortTokens int64      `json:"top_effort_tokens"`
	CacheSavingUSD  float64    `json:"cache_saving_usd"`
	Quota           *Quota     `json:"quota"`
	Activity        [][3]int64 `json:"activity"`
}

// Totals 的 CostUSD 只合计已定价请求；一笔都没有时为空。
type Totals struct {
	Requests         int64    `json:"requests"`
	TotalTokens      int64    `json:"total_tokens"`
	InputTokens      int64    `json:"input_tokens"`
	OutputTokens     int64    `json:"output_tokens"`
	CacheReadTokens  int64    `json:"cache_read_tokens"`
	CostUSD          *float64 `json:"cost_usd"`
	UnpricedRequests int64    `json:"unpriced_requests"`
}

type Model struct {
	ID          string  `json:"id"`
	TotalTokens int64   `json:"total_tokens"`
	CostUSD     float64 `json:"cost_usd"`
	FirstDay    string  `json:"first_day"`
}

type Month struct {
	Month   string  `json:"month"`
	CostUSD float64 `json:"cost_usd"`
}

type usageRow struct {
	Bucket          string
	Model           string
	ReasoningEffort string
	Requests        int64
	TotalTokens     int64
	InputTokens     int64
	OutputTokens    int64
	CacheReadTokens int64
	CostUSD         *float64
	Unpriced        int64
	at              time.Time
}

// yearBounds 给出文本时间列的粗筛范围。旧行可能带其他时区偏移，因此两侧各留两天，解析后再按本地年份精确过滤。
func yearBounds(year int) (string, string) {
	return fmt.Sprintf("%04d-12-30", year-1), fmt.Sprintf("%04d-01-03", year+1)
}

// Overview 的小时桶按绝对时间截断。只要年内有一段偏移不是整小时，
// 小时桶就可能跨本地日界，全年改用同一套自然日汇总。
func needsLocalHours(year int) bool {
	for at := time.Date(year, 1, 1, 0, 0, 0, 0, time.Local); at.Year() == year; {
		if _, offset := at.Zone(); offset%3600 != 0 {
			return true
		}
		next := timeutil.ZoneSegmentEnd(at)
		if !next.After(at) {
			break
		}
		at = next
	}
	return false
}

// loadSummary 汇总指定年份的全部用量，包括已删除的 API Key。
func loadSummary(ctx context.Context, db *gorm.DB, year int) (Summary, error) {
	summary := Summary{Year: year, Models: []Model{}, Months: []Month{}, Activity: [][3]int64{}}
	var table any = &entities.UsageOverviewHourlyStat{}
	if needsLocalHours(year) {
		table = &entities.UsageOverviewDailyStat{}
	} else {
		summary.HourlyRequests = new([24]int64)
	}
	rows, err := loadUsageRows(ctx, db, year, table)
	if err != nil || len(rows) == 0 {
		return summary, err
	}

	first, last := timeutil.DateOf(rows[0].at), timeutil.DateOf(rows[len(rows)-1].at)
	summary.From, summary.To, summary.Days = first.String(), last.String(), first.DaysUntil(last)+1
	dailyRequests := make([]int64, summary.Days)
	models, cacheReads, monthCost := map[string]*Model{}, map[string]int64{}, map[string]float64{}
	for _, row := range rows {
		date := timeutil.DateOf(row.at)
		dailyRequests[first.DaysUntil(date)] += row.Requests
		if summary.HourlyRequests != nil {
			summary.HourlyRequests[row.at.Hour()] += row.Requests
		}
		if weekday := row.at.Weekday(); weekday == time.Saturday || weekday == time.Sunday {
			summary.WeekendRequests += row.Requests
		}
		if row.ReasoningEffort == "max" || row.ReasoningEffort == "xhigh" {
			summary.TopEffortTokens += row.TotalTokens
		}
		addTotals(&summary.Totals, row)
		cacheReads[row.Model] += row.CacheReadTokens

		model := models[row.Model]
		if model == nil {
			model = &Model{ID: row.Model, FirstDay: date.String()}
			models[row.Model] = model
		}
		model.TotalTokens += row.TotalTokens
		cost := 0.0
		if row.CostUSD != nil {
			cost = *row.CostUSD
		}
		model.CostUSD += cost
		monthCost[date.String()[:7]] += cost
	}
	summary.ActiveDays, summary.StreakDays = activeDays(dailyRequests)
	for month, cost := range monthCost {
		summary.Months = append(summary.Months, Month{Month: month, CostUSD: cost})
	}
	sort.Slice(summary.Months, func(i, j int) bool { return summary.Months[i].Month < summary.Months[j].Month })
	index := sortModels(&summary, models)
	summary.Activity = buildActivity(rows, first, index)

	if summary.CacheSavingUSD, err = cacheSaving(ctx, db, cacheReads); err != nil {
		return Summary{}, err
	}
	if summary.FirstUsed, err = firstUsed(ctx, db, year, summary.From); err != nil {
		return Summary{}, err
	}
	if summary.Quota, err = loadQuota(ctx, db, year); err != nil {
		return Summary{}, err
	}
	return summary, nil
}

func loadUsageRows(ctx context.Context, db *gorm.DB, year int, table any) ([]usageRow, error) {
	from, to := yearBounds(year)
	var rows []usageRow
	err := db.WithContext(ctx).Model(table).
		Select(`CAST(bucket_start AS TEXT) AS bucket, model, reasoning_effort,
			SUM(request_count) AS requests, SUM(total_tokens) AS total_tokens, SUM(input_tokens) AS input_tokens,
			SUM(output_tokens) AS output_tokens, SUM(cache_read_tokens) AS cache_read_tokens,
			SUM(cost_usd) AS cost_usd, SUM(CASE WHEN cost_usd IS NULL THEN request_count ELSE COALESCE(unavailable_cost_count, 0) END) AS unpriced`).
		Where("bucket_start >= ? AND bucket_start < ?", from, to).
		Group("bucket_start, model, reasoning_effort").Find(&rows).Error
	if err != nil {
		return nil, fmt.Errorf("load wrapped usage: %w", err)
	}
	kept := rows[:0]
	for _, row := range rows {
		at, err := timeutil.ParseStorageTime(row.Bucket)
		if err != nil {
			return nil, fmt.Errorf("parse wrapped usage bucket: %w", err)
		}
		if row.at = timeutil.NormalizeStorageTime(at); row.at.Year() == year && row.Requests > 0 {
			kept = append(kept, row)
		}
	}
	sort.SliceStable(kept, func(i, j int) bool { return kept[i].at.Before(kept[j].at) })
	return kept, nil
}

func addTotals(totals *Totals, row usageRow) {
	totals.Requests += row.Requests
	totals.TotalTokens += row.TotalTokens
	totals.InputTokens += row.InputTokens
	totals.OutputTokens += row.OutputTokens
	totals.CacheReadTokens += row.CacheReadTokens
	totals.UnpricedRequests += row.Unpriced
	if row.CostUSD != nil {
		if totals.CostUSD == nil {
			totals.CostUSD = new(float64)
		}
		*totals.CostUSD += *row.CostUSD
	}
}

func activeDays(dailyRequests []int64) (active, streak int) {
	run := 0
	for _, requests := range dailyRequests {
		if requests == 0 {
			run = 0
			continue
		}
		active++
		run++
		streak = max(streak, run)
	}
	return active, streak
}

func sortModels(summary *Summary, models map[string]*Model) map[string]int64 {
	for _, model := range models {
		if model.TotalTokens > 0 {
			summary.Models = append(summary.Models, *model)
		}
	}
	sort.Slice(summary.Models, func(i, j int) bool {
		left, right := summary.Models[i], summary.Models[j]
		return left.TotalTokens > right.TotalTokens || left.TotalTokens == right.TotalTokens && left.ID < right.ID
	})
	index := make(map[string]int64, len(summary.Models))
	for i, model := range summary.Models {
		index[model.ID] = int64(i)
	}
	return index
}

// buildActivity 输出 [距 From 的小时数, 模型下标, Token]。小时取当地钟面，夏令时回拨的两个同名小时合并。
func buildActivity(rows []usageRow, first timeutil.CivilDate, index map[string]int64) [][3]int64 {
	type cell struct{ hour, model int64 }
	tokens := map[cell]int64{}
	for _, row := range rows {
		if row.TotalTokens > 0 {
			hour := int64(first.DaysUntil(timeutil.DateOf(row.at))*24 + row.at.Hour())
			tokens[cell{hour, index[row.Model]}] += row.TotalTokens
		}
	}
	activity := make([][3]int64, 0, len(tokens))
	for key, count := range tokens {
		activity = append(activity, [3]int64{key.hour, key.model, count})
	}
	sort.Slice(activity, func(i, j int) bool {
		return activity[i][0] < activity[j][0] || activity[i][0] == activity[j][0] && activity[i][1] < activity[j][1]
	})
	return activity
}

// cacheSaving 按标准单价估算缓存差价，不计条件规则。
func cacheSaving(ctx context.Context, db *gorm.DB, cacheReads map[string]int64) (float64, error) {
	var prices []entities.ModelPriceSetting
	if err := db.WithContext(ctx).Find(&prices).Error; err != nil {
		return 0, fmt.Errorf("load wrapped model prices: %w", err)
	}
	saving := 0.0
	for _, price := range prices {
		multiplier := 1.0
		if price.PriceMultiplier != nil {
			multiplier = *price.PriceMultiplier
		}
		saving += float64(cacheReads[price.Model]) * max(price.PromptPricePer1M-price.CacheReadPricePer1M, 0) * multiplier / 1e6
	}
	return saving, nil
}

func firstUsed(ctx context.Context, db *gorm.DB, year int, from string) (string, error) {
	var values []string
	err := db.WithContext(ctx).Model(&entities.UsageIdentity{}).Where("first_used_at IS NOT NULL").Pluck("CAST(first_used_at AS TEXT)", &values).Error
	if err != nil {
		return "", fmt.Errorf("load wrapped first use: %w", err)
	}
	// 旧行的时区偏移可能不同，不能直接比较文本，逐个换成项目时区的日期再取最早。
	first := from
	for _, value := range values {
		at, err := timeutil.ParseStorageTime(value)
		if err != nil {
			return "", fmt.Errorf("parse wrapped first use: %w", err)
		}
		first = min(first, timeutil.DateOf(timeutil.NormalizeStorageTime(at)).String())
	}
	// 往年就在用的只从当年元旦算起。
	return max(first, fmt.Sprintf("%04d-01-01", year)), nil
}
