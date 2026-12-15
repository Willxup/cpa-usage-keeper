package service

import (
	"context"
	"fmt"

	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/repository"
	repodto "cpa-usage-keeper/internal/repository/dto"
	servicedto "cpa-usage-keeper/internal/service/dto"
)

type UsageSessionsProvider interface {
	ListUsageSessions(context.Context, servicedto.UsageSessionsFilter) (*servicedto.UsageSessionsPage, error)
}

func (s *usageService) ListUsageSessions(ctx context.Context, filter servicedto.UsageSessionsFilter) (*servicedto.UsageSessionsPage, error) {
	ctx = usageServiceContext(ctx)
	apiGroupKey, err := s.resolveAPIGroupKey(ctx, filter.Time.APIKeyID)
	if err != nil {
		return nil, err
	}
	if filter.Time.StartTime == nil || filter.Time.EndTime == nil {
		return nil, fmt.Errorf("session time bounds are required")
	}
	page, err := repository.ListUsageSessionsWithFilter(s.db.WithContext(ctx), repodto.UsageSessionQuery{StartTime: *filter.Time.StartTime, EndTime: *filter.Time.EndTime, EndExclusive: filter.Time.EndExclusive, APIGroupKey: apiGroupKey, UpperEventID: filter.UpperEventID, AfterTimestamp: filter.AfterTimestamp, AfterEventID: filter.AfterEventID})
	if err != nil {
		return nil, err
	}
	result := &servicedto.UsageSessionsPage{Sessions: make([]servicedto.UsageSessionRecord, 0, len(page.Sessions)), TotalCount: page.TotalCount, UpperEventID: page.UpperEventID, HasMore: page.HasMore}
	for _, row := range page.Sessions {
		m := row.Metrics
		record := servicedto.UsageSessionRecord{APIGroupKey: row.APIGroupKey, RootSessionID: row.RootSessionID, FirstActivity: row.FirstActivity, LatestActivity: row.LatestActivity, LatestEventID: row.LatestEventID, SubagentCount: row.SubagentCount, TotalCount: m.TotalCount, SuccessCount: m.TotalCount - m.FailedCount, FailedCount: m.FailedCount, InputTokens: m.InputTokens, OutputTokens: m.OutputTokens, ReasoningTokens: m.ReasoningTokens, CacheReadTokens: m.CacheReadTokens, CacheCreationTokens: m.CacheCreationTokens, TotalTokens: m.TotalTokens, KnownCostUSD: m.KnownCostUSD, UnpricedCount: m.UnpricedCount, Sources: make([]servicedto.UsageSessionSource, 0, len(row.Sources)), Models: make([]servicedto.UsageSessionModel, 0, len(row.Models)), HealthBuckets: make([]servicedto.UsageSessionHealthBucket, 0, len(row.HealthBuckets))}
		for _, bucket := range row.HealthBuckets {
			record.HealthBuckets = append(record.HealthBuckets, servicedto.UsageSessionHealthBucket{SuccessCount: bucket.SuccessCount, FailedCount: bucket.FailedCount})
		}
		if row.RootUserAgent != nil {
			record.ClientID, record.ClientName = helper.UsageClientFromUserAgent(*row.RootUserAgent)
		}
		if m.LatencySampleCount > 0 {
			record.LatencyAvgMS = new(m.LatencySumMS / float64(m.LatencySampleCount))
		}
		if m.TTFTSampleCount > 0 {
			record.TTFTAvgMS = new(m.TTFTSumMS / float64(m.TTFTSampleCount))
		}
		if m.InputTokens > 0 {
			record.CacheReadRate = new(float64(m.CacheReadTokens) / float64(m.InputTokens) * 100)
		}
		for _, source := range row.Sources {
			record.Sources = append(record.Sources, servicedto.UsageSessionSource{IdentityKey: source.IdentityKey, AuthType: source.AuthType, AuthIndex: source.AuthIndex, Provider: source.Provider, Source: source.Source, TotalTokens: source.TotalTokens, RecordCount: source.RecordCount})
		}
		for _, model := range row.Models {
			record.Models = append(record.Models, servicedto.UsageSessionModel{Model: model.Model, ModelAlias: model.ModelAlias, TotalTokens: model.TotalTokens, RecordCount: model.RecordCount})
		}
		result.Sessions = append(result.Sessions, record)
	}
	return result, nil
}
