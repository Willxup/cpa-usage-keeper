package repository

import (
	"context"
	"errors"
	"fmt"
	"time"

	"cpa-usage-keeper/internal/entities"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

// QuotaPoolKeyUsageRow is one hour of one API key's traffic through one active
// credential, read from the existing Overview hourly rollup. Key metadata comes
// from a LEFT JOIN so deleted or unsynchronized keys still account for traffic.
type QuotaPoolKeyUsageRow struct {
	BucketStart          time.Time `gorm:"serializer:storageTime"`
	AuthIndex            string
	APIGroupKey          string
	KeyID                *int64
	KeyAlias             *string
	DisplayKey           *string
	SourceType           *string
	KeyDeleted           *bool
	RequestCount         int64
	TotalTokens          int64
	CostUSD              *float64
	UnavailableCostCount int64
	MissingCostRows      int64
}

// LoadQuotaPoolKeyUsage reads hourly per-key usage for active credentials only.
// It never touches raw usage events and performs no writes.
func LoadQuotaPoolKeyUsage(ctx context.Context, db *gorm.DB, authIndexes []string, start, end time.Time) ([]QuotaPoolKeyUsageRow, error) {
	if db == nil {
		return nil, fmt.Errorf("load quota pool key usage: database is nil")
	}
	if len(authIndexes) == 0 || !start.Before(end) {
		return []QuotaPoolKeyUsageRow{}, nil
	}
	var active []string
	if err := db.WithContext(ctx).Clauses(dbresolver.Read).Model(&entities.UsageIdentity{}).
		Where("auth_type = ? AND identity IN ? AND is_deleted = ?", entities.UsageIdentityAuthTypeCredential, authIndexes, false).
		Pluck("identity", &active).Error; err != nil {
		return nil, fmt.Errorf("list quota pool credentials: %w", err)
	}
	if len(active) == 0 {
		return []QuotaPoolKeyUsageRow{}, nil
	}
	rows := make([]QuotaPoolKeyUsageRow, 0)
	buckets := overviewBucketRead(start, end, "hourly")
	query := db.WithContext(ctx).Clauses(dbresolver.Read).Model(&entities.UsageOverviewHourlyStat{}).
		Joins("LEFT JOIN cpa_api_keys ON cpa_api_keys.api_key = usage_overview_hourly_stats.api_group_key").
		Select(`usage_overview_hourly_stats.bucket_start AS bucket_start,
			usage_overview_hourly_stats.auth_index AS auth_index,
			usage_overview_hourly_stats.api_group_key AS api_group_key,
			MAX(cpa_api_keys.id) AS key_id, MAX(cpa_api_keys.key_alias) AS key_alias,
			MAX(cpa_api_keys.display_key) AS display_key, MAX(cpa_api_keys.source_type) AS source_type,
			MAX(cpa_api_keys.is_deleted) AS key_deleted,
			SUM(usage_overview_hourly_stats.request_count) AS request_count,
			SUM(usage_overview_hourly_stats.total_tokens) AS total_tokens,
			SUM(usage_overview_hourly_stats.cost_usd) AS cost_usd,
			COALESCE(SUM(usage_overview_hourly_stats.unavailable_cost_count), 0) AS unavailable_cost_count,
			SUM(CASE WHEN usage_overview_hourly_stats.cost_usd IS NULL THEN 1 ELSE 0 END) AS missing_cost_rows`).
		Where("usage_overview_hourly_stats.auth_index IN ?", active)
	query = buckets.query(query).
		Group("usage_overview_hourly_stats.bucket_start, usage_overview_hourly_stats.auth_index, usage_overview_hourly_stats.api_group_key").
		Order("usage_overview_hourly_stats.bucket_start ASC")
	if err := query.Scan(&rows).Error; err != nil {
		return nil, fmt.Errorf("load quota pool key usage: %w", err)
	}
	for index := range rows {
		rows[index].BucketStart = buckets.displayStart(rows[index].BucketStart)
	}
	return rows, nil
}

// LoadOverviewUsageThrough returns the request time of the last event already
// folded into the Overview rollup, falling back to the checkpoint update time.
// Quota drops after this instant cannot be attributed yet.
func LoadOverviewUsageThrough(ctx context.Context, db *gorm.DB) (*time.Time, error) {
	if db == nil {
		return nil, fmt.Errorf("load overview usage watermark: database is nil")
	}
	var checkpoint entities.UsageAggregationCheckpoint
	err := db.WithContext(ctx).Clauses(dbresolver.Read).
		Where("name = ?", entities.UsageAggregationCheckpointOverview).Take(&checkpoint).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load overview checkpoint: %w", err)
	}
	if checkpoint.LastAggregatedUsageEventID > 0 {
		var event struct {
			Timestamp time.Time `gorm:"serializer:storageTime"`
		}
		if err := db.WithContext(ctx).Clauses(dbresolver.Read).Model(&entities.UsageEvent{}).
			Select("timestamp").Where("id = ?", checkpoint.LastAggregatedUsageEventID).Limit(1).Scan(&event).Error; err != nil {
			return nil, fmt.Errorf("load overview watermark event: %w", err)
		}
		if !event.Timestamp.IsZero() {
			return &event.Timestamp, nil
		}
	}
	return checkpoint.StatsUpdatedAt, nil
}
