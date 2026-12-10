package service

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/repository"
	repodto "cpa-usage-keeper/internal/repository/dto"
	servicedto "cpa-usage-keeper/internal/service/dto"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
)

type usageService struct {
	db          *gorm.DB
	recentUsage *repository.UsageRecentEventCache
	pricing     *pricing.Catalog
}

type UsageServiceOptions struct {
	RecentUsage    *repository.UsageRecentEventCache
	PricingCatalog *pricing.Catalog
}

func NewUsageService(db *gorm.DB, pricingCatalog *pricing.Catalog) UsageProvider {
	return NewUsageServiceWithRecentCache(db, nil, pricingCatalog)
}

func NewUsageServiceWithRecentCache(db *gorm.DB, recentUsage *repository.UsageRecentEventCache, pricingCatalog *pricing.Catalog) UsageProvider {
	return NewUsageServiceWithOptions(db, UsageServiceOptions{RecentUsage: recentUsage, PricingCatalog: pricingCatalog})
}

func NewUsageServiceWithOptions(db *gorm.DB, options UsageServiceOptions) UsageProvider {
	return &usageService{
		db:          db,
		recentUsage: options.RecentUsage,
		pricing:     requirePricingCatalog(options.PricingCatalog),
	}
}

func usageServiceContext(ctx context.Context) context.Context {
	if ctx == nil {
		return context.Background()
	}
	return ctx
}

func (s *usageService) resolveAPIGroupKey(ctx context.Context, apiKeyID string) (string, error) {
	ctx = usageServiceContext(ctx)
	apiKeyID = strings.TrimSpace(apiKeyID)
	if apiKeyID == "" {
		return "", nil
	}
	parsedID, err := strconv.ParseInt(apiKeyID, 10, 64)
	if err != nil || parsedID <= 0 {
		return "", ErrInvalidID
	}
	apiKey, err := repository.FindActiveCPAAPIKeyByID(s.db.WithContext(ctx), parsedID)
	if err != nil {
		return "", err
	}
	return apiKey.APIKey, nil
}

// GetUsageOverview 解析请求的 Key 范围后读取完整汇总桶与窄边界事件的已存费用，不重新计价。
func (s *usageService) GetUsageOverview(ctx context.Context, filter servicedto.UsageFilter) (*servicedto.UsageOverviewSnapshot, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return nil, err
	}
	overview, err := repository.BuildUsageOverviewWithFilterAndRecentCache(s.db.WithContext(ctx), repodto.UsageQueryFilter{
		Range:        filter.Range,
		CustomUnit:   filter.CustomUnit,
		StartTime:    filter.StartTime,
		EndTime:      filter.EndTime,
		EndExclusive: filter.EndExclusive,
		QueryNow:     filter.QueryNow,
		APIGroupKey:  apiGroupKey,
	}, s.recentUsage)
	if err != nil {
		return nil, err
	}
	return &servicedto.UsageOverviewSnapshot{
		Usage:       overview.Usage,
		Comparisons: overview.Comparisons,
		Summary: servicedto.UsageOverviewSummary{
			RPM:                   overview.Summary.RPM,
			TPM:                   overview.Summary.TPM,
			TotalCost:             overview.Summary.TotalCost,
			CostAvailable:         overview.Summary.CostAvailable,
			InputTokens:           overview.Summary.InputTokens,
			CacheReadTokens:       overview.Summary.CacheReadTokens,
			CacheCreationTokens:   overview.Summary.CacheCreationTokens,
			ReasoningTokens:       overview.Summary.ReasoningTokens,
			DailyAverageRequests:  overview.Summary.DailyAverageRequests,
			DailyAverageTokens:    overview.Summary.DailyAverageTokens,
			DailyAverageCost:      overview.Summary.DailyAverageCost,
			DailyAverageRangeDays: overview.Summary.DailyAverageRangeDays,
		},
		Series: mapUsageOverviewSeries(overview.Series, filter),
	}, nil
}

// GetUsageOverviewComparisons 按请求 Key 范围读取已存四维费用，比较与普通总览共用时间边界。
func (s *usageService) GetUsageOverviewComparisons(ctx context.Context, filter servicedto.UsageFilter) (*servicedto.UsageOverviewSnapshot, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return nil, err
	}
	overview, err := repository.BuildUsageOverviewComparisonsWithFilterAndRecentCache(s.db.WithContext(ctx), repodto.UsageQueryFilter{
		Range:          filter.Range,
		ComparisonOnly: true,
		CustomUnit:     filter.CustomUnit,
		StartTime:      filter.StartTime,
		EndTime:        filter.EndTime,
		EndExclusive:   filter.EndExclusive,
		QueryNow:       filter.QueryNow,
		APIGroupKey:    apiGroupKey,
	}, s.recentUsage)
	if err != nil {
		return nil, err
	}
	return &servicedto.UsageOverviewSnapshot{Comparisons: overview.Comparisons}, nil
}

// GetUsageActivity 用统一时间条件选择档位；today/yesterday 额外保留本地自然日边界。
func (s *usageService) GetUsageActivity(ctx context.Context, filter servicedto.UsageFilter) (*servicedto.UsageActivitySnapshot, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return nil, err
	}
	window, err := usageActivityWindowForFilter(filter)
	if err != nil {
		return nil, err
	}
	grain, err := usageActivityGrain(window)
	if err != nil {
		return nil, err
	}
	referenceEnd := time.Time{}
	if filter.QueryNow != nil {
		referenceEnd = *filter.QueryNow
	}
	if referenceEnd.IsZero() {
		referenceEnd = time.Now()
	}
	dataEnd := referenceEnd
	if isUsageActivityCalendarDayFilter(filter) {
		if filter.StartTime == nil {
			return nil, fmt.Errorf("activity calendar window %q requires start time", filter.ActivityWindow)
		}
		// Today/Yesterday 只改变网格终点，仍复用普通 Activity 聚合查询。
		localStart := timeutil.NormalizeStorageTime(*filter.StartTime)
		bounds, _ := timeutil.DayBounds(timeutil.DateOf(localStart), localStart.Location())
		referenceEnd = bounds.End
	}
	grid, err := repository.QueryUsageActivityGrid(ctx, s.db, grain, referenceEnd, dataEnd, apiGroupKey)
	if err != nil {
		return nil, err
	}
	result := &servicedto.UsageActivitySnapshot{
		Window:              window,
		Grain:               string(grid.Grain),
		Rows:                grid.Rows,
		Columns:             grid.Columns,
		BucketSeconds:       grid.BucketSeconds,
		WindowStart:         grid.WindowStart,
		WindowEnd:           grid.WindowEnd,
		TotalSuccess:        grid.TotalSuccess,
		TotalFailure:        grid.TotalFailure,
		InputTokens:         grid.InputTokens,
		OutputTokens:        grid.OutputTokens,
		ReasoningTokens:     grid.ReasoningTokens,
		CacheReadTokens:     grid.CacheReadTokens,
		CacheCreationTokens: grid.CacheCreationTokens,
		TotalTokens:         grid.TotalTokens,
		Blocks:              make([]servicedto.UsageActivityBlock, len(grid.Blocks)),
	}
	if total := result.TotalSuccess + result.TotalFailure; total > 0 {
		result.SuccessRate = (float64(result.TotalSuccess) / float64(total)) * 100
	}
	for index, block := range grid.Blocks {
		rate := -1.0
		if total := block.SuccessCount + block.FailureCount; total > 0 {
			rate = float64(block.SuccessCount) / float64(total)
		}
		result.Blocks[index] = servicedto.UsageActivityBlock{
			StartTime:           block.StartTime,
			EndTime:             block.EndTime,
			Success:             block.SuccessCount,
			Failure:             block.FailureCount,
			Rate:                rate,
			InputTokens:         block.InputTokens,
			OutputTokens:        block.OutputTokens,
			ReasoningTokens:     block.ReasoningTokens,
			CacheReadTokens:     block.CacheReadTokens,
			CacheCreationTokens: block.CacheCreationTokens,
			TotalTokens:         block.TotalTokens,
		}
	}
	return result, nil
}

func usageActivityWindowForFilter(filter servicedto.UsageFilter) (servicedto.UsageActivityWindow, error) {
	// 显式 Activity 档位直接选择对应增量粒度；today/yesterday 随后归一化为 Day 视图。
	switch filter.ActivityWindow {
	case servicedto.UsageActivityWindowDay,
		servicedto.UsageActivityWindowWeek,
		servicedto.UsageActivityWindowMonth,
		servicedto.UsageActivityWindowYear:
		return filter.ActivityWindow, nil
	}
	if isUsageActivityCalendarDayFilter(filter) {
		return servicedto.UsageActivityWindowDay, nil
	}
	switch filter.RangeUnit {
	case "hour":
		if filter.RangeCount < 1 {
			break
		}
		return servicedto.UsageActivityWindowDay, nil
	case "day":
		switch {
		case filter.Range == "custom" && filter.CustomUnit == "day":
			return servicedto.UsageActivityWindowYear, nil
		case filter.RangeCount == 1:
			return servicedto.UsageActivityWindowDay, nil
		case filter.RangeCount >= 2 && filter.RangeCount <= 7:
			return servicedto.UsageActivityWindowWeek, nil
		case filter.RangeCount >= 8 && filter.RangeCount <= 30:
			return servicedto.UsageActivityWindowMonth, nil
		}
	}
	return "", fmt.Errorf("unsupported activity time range %q (%s:%d)", filter.Range, filter.RangeUnit, filter.RangeCount)
}

func isUsageActivityCalendarDayFilter(filter servicedto.UsageFilter) bool {
	if filter.ActivityWindow == servicedto.UsageActivityWindowToday || filter.ActivityWindow == servicedto.UsageActivityWindowYesterday {
		return true
	}
	return filter.Range == "today" || filter.Range == "yesterday"
}

func usageActivityGrain(window servicedto.UsageActivityWindow) (entities.UsageActivityGrain, error) {
	switch window {
	case servicedto.UsageActivityWindowDay:
		return entities.UsageActivityGrainShort, nil
	case servicedto.UsageActivityWindowWeek:
		return entities.UsageActivityGrainMedium, nil
	case servicedto.UsageActivityWindowMonth:
		return entities.UsageActivityGrainLong, nil
	case servicedto.UsageActivityWindowYear:
		return entities.UsageActivityGrainDaily, nil
	default:
		return "", fmt.Errorf("unsupported activity window %q", window)
	}
}

// GetUsageOverviewRealtime 从近期缓存或窄窗事件读取已存费用，并保留实时请求与 Token 的原筛选口径。
func (s *usageService) GetUsageOverviewRealtime(ctx context.Context, filter servicedto.UsageFilter) (*servicedto.UsageOverviewRealtime, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return nil, err
	}
	realtime, err := repository.BuildUsageOverviewRealtimeWithFilterAndRecentCache(s.db.WithContext(ctx), repodto.UsageQueryFilter{
		RealtimeWindow:  filter.RealtimeWindow,
		RealtimeEndTime: filter.RealtimeEndTime,
		APIGroupKey:     apiGroupKey,
	}, s.recentUsage)
	if err != nil {
		return nil, err
	}
	result := mapUsageOverviewRealtime(realtime)
	return &result, nil
}

const usageOverviewSeriesMaxPoints = 90

func mapUsageOverviewSeries(series repodto.UsageOverviewSeriesRecord, filter servicedto.UsageFilter) servicedto.UsageOverviewSeries {
	if len(series.Requests) == 0 {
		return emptyUsageOverviewServiceSeries(0)
	}
	labels := usageOverviewSeriesLabels(series, filter)
	if len(labels) <= usageOverviewSeriesMaxPoints {
		return mapUsageOverviewSeriesLabels(series, labels)
	}

	result := emptyUsageOverviewServiceSeries(usageOverviewSeriesMaxPoints)
	for index := 0; index < usageOverviewSeriesMaxPoints; index++ {
		start := index * len(labels) / usageOverviewSeriesMaxPoints
		end := (index + 1) * len(labels) / usageOverviewSeriesMaxPoints
		group := labels[start:end]
		bucket := group[0]
		var requests, tokens, inputTokens, cacheReadTokens int64
		var cost float64
		for _, label := range group {
			requests += series.Requests[label]
			tokens += series.Tokens[label]
			cost += series.Cost[label]
			inputTokens += series.CacheReadRateInputTokens[label]
			cacheReadTokens += series.CacheReadRateReadTokens[label]
		}
		minutes := 0.0
		for _, label := range group {
			date, err := timeutil.ParseCivilDate(label)
			if err == nil {
				if bounds, exists := timeutil.DayBounds(date, time.Local); exists {
					minutes += bounds.Minutes()
					continue
				}
			}
			minutes += 24 * 60
		}
		result.Buckets = append(result.Buckets, bucket)
		result.Requests = append(result.Requests, requests)
		result.Tokens = append(result.Tokens, tokens)
		result.RPM = append(result.RPM, float64(requests)/minutes)
		result.TPM = append(result.TPM, float64(tokens)/minutes)
		result.Cost = append(result.Cost, cost)
		result.CacheReadRate = append(result.CacheReadRate, usageOverviewSeriesCacheRate(inputTokens, cacheReadTokens))
	}
	return result
}

func usageOverviewSeriesLabels(series repodto.UsageOverviewSeriesRecord, filter servicedto.UsageFilter) []string {
	if filter.Range == "custom" && filter.CustomUnit == "day" && filter.RangeCount > 30 && filter.StartTime != nil && filter.EndTime != nil {
		start := timeutil.DateOf(timeutil.NormalizeStorageTime(*filter.StartTime))
		end := timeutil.NormalizeStorageTime(*filter.EndTime)
		labels := make([]string, 0, filter.RangeCount)
		for date := start; ; date = date.AddDays(1) {
			bounds, exists := timeutil.DayBounds(date, time.Local)
			if !exists {
				continue
			}
			if !bounds.Start.Before(end) {
				break
			}
			labels = append(labels, date.String())
		}
		return labels
	}
	labels := make([]string, 0, len(series.Requests))
	for label := range series.Requests {
		labels = append(labels, label)
	}
	// 只解析一次。带 offset 的桶按 instant 排序；纯日期保持历法顺序。
	instants := make(map[string]time.Time, len(labels))
	for _, label := range labels {
		if date, err := timeutil.ParseCivilDate(label); err == nil {
			instants[label] = time.Date(date.Year, date.Month, date.Day, 0, 0, 0, 0, time.UTC)
		} else if instant, err := timeutil.ParseStorageTime(label); err == nil {
			instants[label] = instant
		}
	}
	sort.Slice(labels, func(i, j int) bool {
		left, leftOK := instants[labels[i]]
		right, rightOK := instants[labels[j]]
		if leftOK != rightOK {
			return leftOK
		}
		if leftOK && !left.Equal(right) {
			return left.Before(right)
		}
		return labels[i] < labels[j]
	})
	return labels
}

func mapUsageOverviewSeriesLabels(series repodto.UsageOverviewSeriesRecord, labels []string) servicedto.UsageOverviewSeries {
	result := emptyUsageOverviewServiceSeries(len(labels))
	for _, label := range labels {
		result.Buckets = append(result.Buckets, label)
		result.Requests = append(result.Requests, series.Requests[label])
		result.Tokens = append(result.Tokens, series.Tokens[label])
		result.RPM = append(result.RPM, series.RPM[label])
		result.TPM = append(result.TPM, series.TPM[label])
		result.Cost = append(result.Cost, series.Cost[label])
		result.CacheReadRate = append(result.CacheReadRate, series.CacheReadRate[label])
	}
	return result
}

func emptyUsageOverviewServiceSeries(capacity int) servicedto.UsageOverviewSeries {
	return servicedto.UsageOverviewSeries{
		Buckets: make([]string, 0, capacity), Requests: make([]int64, 0, capacity), Tokens: make([]int64, 0, capacity),
		RPM: make([]float64, 0, capacity), TPM: make([]float64, 0, capacity), Cost: make([]float64, 0, capacity),
		CacheReadRate: make([]*float64, 0, capacity),
	}
}

func usageOverviewSeriesCacheRate(inputTokens, cacheReadTokens int64) *float64 {
	if inputTokens <= 0 {
		return nil
	}
	value := float64(cacheReadTokens) / float64(inputTokens) * 100
	return &value
}

func mapUsageOverviewRealtime(realtime repodto.UsageOverviewRealtimeRecord) servicedto.UsageOverviewRealtime {
	return servicedto.UsageOverviewRealtime{
		Insights:       &realtime.Insights,
		Window:         realtime.Window,
		BucketSeconds:  realtime.BucketSeconds,
		WindowStart:    realtime.WindowStart,
		WindowEnd:      realtime.WindowEnd,
		TokenVelocity:  mapRealtimeTokenVelocity(realtime.TokenVelocity),
		ModelSpeed:     mapRealtimeModelSpeed(realtime.ModelSpeed),
		LatencyScatter: mapRealtimeLatencyScatter(realtime.LatencyScatter),
		CurrentUsage:   mapRealtimeCurrentUsage(realtime.CurrentUsage),
		RequestLevel:   mapRealtimeRequestLevel(realtime.RequestLevel),
		CacheLevel:     mapRealtimeCacheLevel(realtime.CacheLevel),
	}
}

func mapRealtimeLatencyScatter(scatter repodto.RealtimeLatencyScatterRecord) servicedto.RealtimeLatencyScatter {
	points := make([]servicedto.RealtimeLatencyScatterPoint, 0, len(scatter.Points))
	for _, point := range scatter.Points {
		points = append(points, servicedto.RealtimeLatencyScatterPoint{TTFTMS: point.TTFTMS, LatencyMS: point.LatencyMS})
	}
	return servicedto.RealtimeLatencyScatter{
		Points: points, TotalPoints: scatter.TotalPoints,
		P95TTFTMS: scatter.P95TTFTMS, P95LatencyMS: scatter.P95LatencyMS,
		MaxTTFTMS: scatter.MaxTTFTMS, MaxLatencyMS: scatter.MaxLatencyMS,
	}
}

func mapRealtimeTokenVelocity(points []repodto.RealtimeTokenVelocityPointRecord) []servicedto.RealtimeTokenVelocityPoint {
	result := make([]servicedto.RealtimeTokenVelocityPoint, 0, len(points))
	for _, point := range points {
		result = append(result, servicedto.RealtimeTokenVelocityPoint{
			Bucket:          point.Bucket,
			TokensPerMinute: point.TokensPerMinute,
			Tokens:          point.Tokens,
			CostUSD:         point.CostUSD,
		})
	}
	return result
}

func mapRealtimeCurrentUsage(current repodto.RealtimeCurrentUsageRecord) servicedto.RealtimeCurrentUsage {
	return servicedto.RealtimeCurrentUsage{
		Models:      mapRealtimeUsageTopItems(current.Models),
		APIKeys:     mapRealtimeUsageTopItems(current.APIKeys),
		Credentials: mapRealtimeUsageTopItems(current.Credentials),
		AIProviders: mapRealtimeUsageTopItems(current.AIProviders),
	}
}

func mapRealtimeUsageTopItems(items []repodto.RealtimeUsageTopItemRecord) []servicedto.RealtimeUsageTopItem {
	result := make([]servicedto.RealtimeUsageTopItem, 0, len(items))
	for _, item := range items {
		result = append(result, servicedto.RealtimeUsageTopItem{
			Key:             item.Key,
			Label:           item.Label,
			Tokens:          item.Tokens,
			InputTokens:     item.InputTokens,
			CacheReadTokens: item.CacheReadTokens,
			Requests:        item.Requests,
			CostUSD:         item.CostUSD,
			Share:           item.Share,
		})
	}
	return result
}

func mapRealtimeRequestLevel(points []repodto.RealtimeRequestLevelPointRecord) []servicedto.RealtimeRequestLevelPoint {
	result := make([]servicedto.RealtimeRequestLevelPoint, 0, len(points))
	for _, point := range points {
		result = append(result, servicedto.RealtimeRequestLevelPoint{
			Bucket:            point.Bucket,
			RequestsPerMinute: point.RequestsPerMinute,
			Requests:          point.Requests,
		})
	}
	return result
}

func mapRealtimeCacheLevel(points []repodto.RealtimeCacheLevelPointRecord) []servicedto.RealtimeCacheLevelPoint {
	result := make([]servicedto.RealtimeCacheLevelPoint, 0, len(points))
	for _, point := range points {
		result = append(result, servicedto.RealtimeCacheLevelPoint{
			Bucket:              point.Bucket,
			CacheReadRate:       point.CacheReadRate,
			CacheReadTokens:     point.CacheReadTokens,
			CacheCreationTokens: point.CacheCreationTokens,
			InputTokens:         point.InputTokens,
		})
	}
	return result
}

// GetAnalysis 在授权 Key 范围内读取已存小时／日费用；映射沿用原自然日、Token和身份视图。
func (s *usageService) GetAnalysis(ctx context.Context, filter servicedto.UsageFilter) (*servicedto.AnalysisSnapshot, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return nil, err
	}
	record, err := repository.BuildAnalysisWithFilter(s.db.WithContext(ctx), repodto.UsageQueryFilter{
		Range:        filter.Range,
		CustomUnit:   filter.CustomUnit,
		StartTime:    filter.StartTime,
		EndTime:      filter.EndTime,
		EndExclusive: filter.EndExclusive,
		APIGroupKey:  apiGroupKey,
	})
	if err != nil {
		return nil, err
	}
	return mapAnalysisRecord(record), nil
}

func (s *usageService) GetAnalysisLatency(ctx context.Context, filter servicedto.UsageFilter) (*servicedto.AnalysisLatencyDiagnostics, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return nil, err
	}
	record, err := repository.BuildAnalysisLatencyDiagnosticsWithFilter(s.db.WithContext(ctx), repodto.UsageQueryFilter{
		Range:        filter.Range,
		CustomUnit:   filter.CustomUnit,
		StartTime:    filter.StartTime,
		EndTime:      filter.EndTime,
		EndExclusive: filter.EndExclusive,
		APIGroupKey:  apiGroupKey,
	})
	if err != nil {
		return nil, err
	}
	result := mapAnalysisLatencyDiagnosticsRecord(record)
	return &result, nil
}

// mapAnalysisRecord 将仓储的已存总费用及可用性映射到服务快照，不重新读取价格。
func mapAnalysisRecord(record *repodto.AnalysisRecord) *servicedto.AnalysisSnapshot {
	if record == nil {
		return &servicedto.AnalysisSnapshot{}
	}
	tokenUsage := make([]servicedto.AnalysisTokenUsageBucket, 0, len(record.TokenUsage))
	for _, bucket := range record.TokenUsage {
		tokenUsage = append(tokenUsage, servicedto.AnalysisTokenUsageBucket{
			Bucket:              bucket.Bucket,
			InputTokens:         bucket.InputTokens,
			OutputTokens:        bucket.OutputTokens,
			CacheReadTokens:     bucket.CacheReadTokens,
			CacheCreationTokens: bucket.CacheCreationTokens,
			ReasoningTokens:     bucket.ReasoningTokens,
			TotalTokens:         bucket.TotalTokens,
			Requests:            bucket.Requests,
			CostUSD:             bucket.CostUSD,
			CostAvailable:       bucket.CostAvailable,
		})
	}
	modelUsage := make([]servicedto.AnalysisModelUsage, 0, len(record.ModelUsage))
	for _, item := range record.ModelUsage {
		modelUsage = append(modelUsage, servicedto.AnalysisModelUsage{
			Bucket:      item.Bucket,
			Model:       item.Model,
			TotalTokens: item.TotalTokens,
			Requests:    item.Requests,
		})
	}
	apiKeys := make([]servicedto.AnalysisCompositionItem, 0, len(record.APIKeyComposition))
	for _, item := range record.APIKeyComposition {
		apiKeys = append(apiKeys, mapAnalysisCompositionRecord(item))
	}
	models := make([]servicedto.AnalysisCompositionItem, 0, len(record.ModelComposition))
	for _, item := range record.ModelComposition {
		models = append(models, mapAnalysisCompositionRecord(item))
	}
	credentials := make([]servicedto.AnalysisCompositionItem, 0, len(record.CredentialsComposition))
	for _, item := range record.CredentialsComposition {
		credentials = append(credentials, mapAnalysisCompositionRecord(item))
	}
	aiProviders := make([]servicedto.AnalysisCompositionItem, 0, len(record.AIProviderComposition))
	for _, item := range record.AIProviderComposition {
		aiProviders = append(aiProviders, mapAnalysisCompositionRecord(item))
	}
	heatmap := make([]servicedto.AnalysisHeatmapCell, 0, len(record.Heatmap))
	for _, cell := range record.Heatmap {
		heatmap = append(heatmap, servicedto.AnalysisHeatmapCell{
			APIKey:              cell.APIKey,
			Model:               cell.Model,
			InputTokens:         cell.InputTokens,
			OutputTokens:        cell.OutputTokens,
			CacheReadTokens:     cell.CacheReadTokens,
			CacheCreationTokens: cell.CacheCreationTokens,
			ReasoningTokens:     cell.ReasoningTokens,
			TotalTokens:         cell.TotalTokens,
			Requests:            cell.Requests,
			CostUSD:             cell.CostUSD,
			CostAvailable:       cell.CostAvailable,
		})
	}
	modelEfficiency := make([]servicedto.AnalysisModelEfficiencyItem, 0, len(record.ModelEfficiency))
	for _, item := range record.ModelEfficiency {
		modelEfficiency = append(modelEfficiency, servicedto.AnalysisModelEfficiencyItem{
			Model:                  item.Model,
			Requests:               item.Requests,
			InputTokens:            item.InputTokens,
			OutputTokens:           item.OutputTokens,
			CacheReadTokens:        item.CacheReadTokens,
			CacheCreationTokens:    item.CacheCreationTokens,
			ReasoningTokens:        item.ReasoningTokens,
			TotalTokens:            item.TotalTokens,
			CostUSD:                item.CostUSD,
			CostAvailable:          item.CostAvailable,
			CostPerRequestUSD:      item.CostPerRequestUSD,
			OutputTokensPerRequest: item.OutputTokensPerRequest,
			CacheReadRate:          item.CacheReadRate,
		})
	}
	return &servicedto.AnalysisSnapshot{
		Granularity:            servicedto.AnalysisGranularity(record.Granularity),
		RangeStart:             record.RangeStart,
		RangeEnd:               record.RangeEnd,
		TokenUsage:             tokenUsage,
		ModelUsage:             modelUsage,
		ModelSpeed:             mapAnalysisModelSpeed(record.ModelSpeed),
		APIKeyComposition:      apiKeys,
		ModelComposition:       models,
		CredentialsComposition: credentials,
		AIProviderComposition:  aiProviders,
		Heatmap:                heatmap,
		CostSummary: servicedto.AnalysisCostSummary{
			TotalCostUSD:  record.CostSummary.TotalCostUSD,
			CostAvailable: record.CostSummary.CostAvailable,
		},
		ModelEfficiency: modelEfficiency,
	}
}

func mapAnalysisLatencyDiagnosticsRecord(record repodto.AnalysisLatencyDiagnosticsRecord) servicedto.AnalysisLatencyDiagnostics {
	points := make([]servicedto.AnalysisLatencyPoint, 0, len(record.Points))
	for _, point := range record.Points {
		points = append(points, servicedto.AnalysisLatencyPoint{
			TTFTMS:    point.TTFTMS,
			LatencyMS: point.LatencyMS,
		})
	}
	density := make([]servicedto.AnalysisLatencyDensityCell, 0, len(record.Density))
	for _, cell := range record.Density {
		density = append(density, servicedto.AnalysisLatencyDensityCell{
			TTFTMinMS:    cell.TTFTMinMS,
			TTFTMaxMS:    cell.TTFTMaxMS,
			LatencyMinMS: cell.LatencyMinMS,
			LatencyMaxMS: cell.LatencyMaxMS,
			Count:        cell.Count,
			Intensity:    cell.Intensity,
		})
	}
	return servicedto.AnalysisLatencyDiagnostics{
		Points:       points,
		Density:      density,
		TotalPoints:  record.TotalPoints,
		Sampled:      record.Sampled,
		P95TTFTMS:    record.P95TTFTMS,
		P95LatencyMS: record.P95LatencyMS,
		MaxTTFTMS:    record.MaxTTFTMS,
		MaxLatencyMS: record.MaxLatencyMS,
	}
}

func mapAnalysisCompositionRecord(item repodto.AnalysisCompositionRecord) servicedto.AnalysisCompositionItem {
	return servicedto.AnalysisCompositionItem{
		Key:                 item.Key,
		Label:               item.Label,
		TotalTokens:         item.TotalTokens,
		Requests:            item.Requests,
		InputTokens:         item.InputTokens,
		OutputTokens:        item.OutputTokens,
		CacheReadTokens:     item.CacheReadTokens,
		CacheCreationTokens: item.CacheCreationTokens,
		ReasoningTokens:     item.ReasoningTokens,
		CostUSD:             item.CostUSD,
		CostAvailable:       item.CostAvailable,
	}
}

// ListUsageEvents 保留请求页的筛选、cursor 与 API-Key 权限，并转发已存 USD 费用及可用性。
// 每次调用固定当前价格 Snapshot 只显示风格，不按现价重算；NULL／非法费用错误向上返回。
func (s *usageService) ListUsageEvents(ctx context.Context, filter servicedto.UsageFilter) (*servicedto.UsageEventsPage, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return nil, err
	}
	page, err := repository.ListUsageEventsWithFilter(s.db.WithContext(ctx), repodto.UsageQueryFilter{
		Range:           filter.Range,
		CustomUnit:      filter.CustomUnit,
		StartTime:       filter.StartTime,
		EndTime:         filter.EndTime,
		EndExclusive:    filter.EndExclusive,
		Limit:           filter.Limit,
		Page:            filter.Page,
		PageSize:        filter.PageSize,
		Offset:          filter.Offset,
		CursorMode:      filter.CursorMode,
		CursorTimestamp: filter.CursorTimestamp,
		CursorID:        filter.CursorID,
		SkipTotalCount:  filter.SkipTotalCount,
		Model:           filter.Model,
		AuthIndex:       filter.AuthIndex,
		AuthType:        filter.AuthType,
		APIGroupKey:     apiGroupKey,
		Result:          filter.Result,
	}, s.pricing.Snapshot())
	if err != nil {
		return nil, err
	}
	result := make([]servicedto.UsageEventRecord, 0, len(page.Events))
	for _, row := range page.Events {
		result = append(result, servicedto.UsageEventRecord{
			EffectiveServiceTier: row.EffectiveServiceTier,
			ID:                   row.ID,
			Timestamp:            row.Timestamp,
			APIGroupKey:          row.APIGroupKey,
			Model:                row.Model,
			ModelAlias:           row.ModelAlias,
			ResponseModel:        row.ResponseModel,
			ReasoningEffort:      row.ReasoningEffort,
			ServiceTier:          row.ServiceTier,
			ResponseServiceTier:  row.ResponseServiceTier,
			ClientIP:             row.ClientIP,
			XForwardedFor:        row.XForwardedFor,
			UserAgent:            row.UserAgent,
			ExecutorType:         row.ExecutorType,
			Endpoint:             row.Endpoint,
			AuthType:             row.AuthType,
			RequestID:            row.RequestID,
			Provider:             row.Provider,
			Source:               row.Source,
			AuthIndex:            row.AuthIndex,
			Failed:               row.Failed,
			StatusCode:           row.StatusCode,
			Stream:               row.Stream,
			LatencyMS:            row.LatencyMS,
			TTFTMS:               row.TTFTMS,
			InputTokens:          row.InputTokens,
			OutputTokens:         row.OutputTokens,
			ReasoningTokens:      row.ReasoningTokens,
			CacheReadTokens:      row.CacheReadTokens,
			CacheCreationTokens:  row.CacheCreationTokens,
			TotalTokens:          row.TotalTokens,
			CostUSD:              row.CostUSD,
			CostAvailable:        row.CostAvailable,
			PricingStyle:         row.PricingStyle,
		})
	}
	return &servicedto.UsageEventsPage{Events: result, TotalCount: page.TotalCount, Page: page.Page, PageSize: page.PageSize, TotalPages: page.TotalPages, HasMore: page.HasMore}, nil
}

// StreamUsageEvents 使用请求页相同筛选逐行导出已存费用，不应用分页。
// 每次导出固定当前 Snapshot 只显示风格；NULL／非法费用及 emit 错误向上返回。
func (s *usageService) StreamUsageEvents(ctx context.Context, filter servicedto.UsageFilter, emit func(servicedto.UsageEventRecord) error) error {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return err
	}
	return repository.StreamUsageEventsWithFilter(s.db.WithContext(ctx), repodto.UsageQueryFilter{
		Range:        filter.Range,
		CustomUnit:   filter.CustomUnit,
		StartTime:    filter.StartTime,
		EndTime:      filter.EndTime,
		EndExclusive: filter.EndExclusive,
		Model:        filter.Model,
		AuthIndex:    filter.AuthIndex,
		AuthType:     filter.AuthType,
		APIGroupKey:  apiGroupKey,
		Result:       filter.Result,
	}, func(row repodto.UsageEventRecord) error {
		return emit(servicedto.UsageEventRecord{
			EffectiveServiceTier: row.EffectiveServiceTier,
			ID:                   row.ID,
			Timestamp:            row.Timestamp,
			APIGroupKey:          row.APIGroupKey,
			Model:                row.Model,
			ModelAlias:           row.ModelAlias,
			ResponseModel:        row.ResponseModel,
			ReasoningEffort:      row.ReasoningEffort,
			ServiceTier:          row.ServiceTier,
			ResponseServiceTier:  row.ResponseServiceTier,
			ClientIP:             row.ClientIP,
			XForwardedFor:        row.XForwardedFor,
			UserAgent:            row.UserAgent,
			ExecutorType:         row.ExecutorType,
			Endpoint:             row.Endpoint,
			AuthType:             row.AuthType,
			RequestID:            row.RequestID,
			ExecutionID:          row.ExecutionID,
			SessionID:            row.SessionID,
			Provider:             row.Provider,
			Source:               row.Source,
			AuthIndex:            row.AuthIndex,
			Failed:               row.Failed,
			StatusCode:           row.StatusCode,
			Stream:               row.Stream,
			LatencyMS:            row.LatencyMS,
			TTFTMS:               row.TTFTMS,
			InputTokens:          row.InputTokens,
			OutputTokens:         row.OutputTokens,
			ReasoningTokens:      row.ReasoningTokens,
			CacheReadTokens:      row.CacheReadTokens,
			CacheCreationTokens:  row.CacheCreationTokens,
			TotalTokens:          row.TotalTokens,
			CostUSD:              row.CostUSD,
			CostAvailable:        row.CostAvailable,
			PricingStyle:         row.PricingStyle,

			CacheCreationShortTokens: row.CacheCreationShortTokens,
			CacheCreationLongTokens:  row.CacheCreationLongTokens,
		})
	}, s.pricing.Snapshot())
}

// Request Event Log 的 model 筛选项只应用调用方传入的时间窗口与可选 API Key；管理员独立筛选项接口传空 filter。
func (s *usageService) ListUsageEventFilterOptions(ctx context.Context, filter servicedto.UsageFilter) (*servicedto.UsageEventFilterOptions, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return nil, err
	}
	options, err := repository.ListUsageEventFilterOptionsWithFilter(s.db.WithContext(ctx), repodto.UsageQueryFilter{
		Range:        filter.Range,
		CustomUnit:   filter.CustomUnit,
		StartTime:    filter.StartTime,
		EndTime:      filter.EndTime,
		EndExclusive: filter.EndExclusive,
		APIGroupKey:  apiGroupKey,
	})
	if err != nil {
		return nil, err
	}
	return &servicedto.UsageEventFilterOptions{Models: options.Models}, nil
}

// ListUsageEventAuthIndexes 按调用方传入的 API Key / 时间范围返回该范围内实际出现过的 auth_index 集合。
func (s *usageService) ListUsageEventAuthIndexes(ctx context.Context, filter servicedto.UsageFilter) ([]string, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.APIKeyID)
	if err != nil {
		return nil, err
	}
	return repository.ListUsageEventAuthIndexesWithFilter(s.db.WithContext(ctx), repodto.UsageQueryFilter{
		Range:        filter.Range,
		CustomUnit:   filter.CustomUnit,
		StartTime:    filter.StartTime,
		EndTime:      filter.EndTime,
		EndExclusive: filter.EndExclusive,
		APIGroupKey:  apiGroupKey,
	})
}

// mapAnalysisModelSpeed 透传同次 rollup 读取的显示组及 sum/count，不触发额外查询。
func mapAnalysisModelSpeed(record repodto.AnalysisModelSpeedRecord) servicedto.AnalysisModelSpeed {
	result := servicedto.AnalysisModelSpeed{RangeStart: record.RangeStart, RangeEnd: record.RangeEnd, Buckets: make([]servicedto.AnalysisModelSpeedBucket, 0, len(record.Buckets)), Series: make([]servicedto.AnalysisModelSpeedSeries, 0, len(record.Series))}
	for _, bucket := range record.Buckets {
		result.Buckets = append(result.Buckets, servicedto.AnalysisModelSpeedBucket{Start: bucket.Start, End: bucket.End})
	}
	for _, series := range record.Series {
		samples := make([]servicedto.AnalysisModelSpeedSample, 0, len(series.Samples))
		for _, sample := range series.Samples {
			samples = append(samples, servicedto.AnalysisModelSpeedSample{SpeedTPSSum: sample.SpeedTPSSum, SpeedSampleCount: sample.SpeedSampleCount, MeanTPS: sample.MeanTPS})
		}
		result.Series = append(result.Series, servicedto.AnalysisModelSpeedSeries{Model: series.Model, TotalTokens: series.TotalTokens, SpeedSampleCount: series.SpeedSampleCount, Samples: samples})
	}
	return result
}

func mapRealtimeModelSpeed(speed repodto.RealtimeModelSpeedRecord) servicedto.RealtimeModelSpeed {
	result := servicedto.RealtimeModelSpeed{Available: speed.Available, Start: speed.Start, Mid: speed.Mid, End: speed.End, Series: make([]servicedto.RealtimeModelSpeedSeries, 0, len(speed.Series))}
	sample := func(row repodto.RealtimeModelSpeedSampleRecord) servicedto.RealtimeModelSpeedSample {
		return servicedto.RealtimeModelSpeedSample{SpeedTPSSum: row.SpeedTPSSum, SpeedSampleCount: row.SpeedSampleCount, MeanTPS: row.MeanTPS}
	}
	for _, row := range speed.Series {
		result.Series = append(result.Series, servicedto.RealtimeModelSpeedSeries{Model: row.Model, TotalTokens: row.TotalTokens, SpeedSampleCount: row.SpeedSampleCount, FirstHalf: sample(row.FirstHalf), SecondHalf: sample(row.SecondHalf)})
	}
	return result
}
