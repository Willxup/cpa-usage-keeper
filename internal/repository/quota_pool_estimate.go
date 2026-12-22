package repository

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

// Read-only inputs for the admin quota pool's per-key estimate. Nothing here
// writes, collects quota or exposes raw API keys beyond the quota service.

type QuotaPoolCredential struct {
	AuthIndex        string
	Provider         string
	PlanType         *string
	SubscriptionPlan *string
}

type QuotaPoolReading struct {
	RemainingPercent int
	FirstObservedAt  time.Time
}

type QuotaPoolCycle struct {
	AuthIndex       string
	WindowStartedAt time.Time
	EffectiveEnd    time.Time
	ResetAt         time.Time
	// StartPercent is the last reading seen just before the window's nominal
	// start; providers report the new window seconds early.
	StartPercent     *int
	SubscriptionPlan *string
	HasPlanMetadata  bool
	MixedPlan        bool
	Readings         []QuotaPoolReading
}

type QuotaPoolEvent struct {
	At          time.Time
	APIGroupKey string
	// CostUSD is nil when the event has no stored cost.
	CostUSD *float64
}

// LoadQuotaPoolCredentials returns active OAuth credentials of the given
// providers among authIndexes.
func LoadQuotaPoolCredentials(ctx context.Context, db *gorm.DB, authIndexes []string, providers []string) ([]QuotaPoolCredential, error) {
	if db == nil {
		return nil, fmt.Errorf("load quota pool credentials: database is nil")
	}
	rows := make([]QuotaPoolCredential, 0)
	if len(authIndexes) == 0 {
		return rows, nil
	}
	err := db.WithContext(ctx).Clauses(dbresolver.Read).Model(&entities.UsageIdentity{}).
		Select("identity AS auth_index, type AS provider, plan_type, subscription_plan").
		Where("auth_type = ? AND identity IN ? AND type IN ? AND is_deleted = ?", entities.UsageIdentityAuthTypeCredential, authIndexes, providers, false).
		Order("identity").Scan(&rows).Error
	if err != nil {
		return nil, fmt.Errorf("load quota pool credentials: %w", err)
	}
	return rows, nil
}

// LoadQuotaPoolCycles returns quota cycles of one window length overlapping
// [rangeStart, now), clipped to upstream's effective periods, with readings.
func LoadQuotaPoolCycles(ctx context.Context, db *gorm.DB, credentials []QuotaPoolCredential, windowSeconds int64, rangeStart, now time.Time) ([]QuotaPoolCycle, error) {
	if db == nil {
		return nil, fmt.Errorf("load quota pool cycles: database is nil")
	}
	result := make([]QuotaPoolCycle, 0)
	for _, credential := range credentials {
		var cycles []entities.QuotaCycle
		if err := db.WithContext(ctx).Clauses(dbresolver.Read).
			Where("provider = ? AND auth_index = ? AND window_seconds = ? AND reset_at >= ? AND window_started_at < ?",
				credential.Provider, credential.AuthIndex, windowSeconds, timeutil.FormatSortableStorageTime(rangeStart), timeutil.FormatSortableStorageTime(now)).
			Order("reset_at ASC, id ASC").Find(&cycles).Error; err != nil {
			return nil, fmt.Errorf("list quota pool cycles: %w", err)
		}
		byKey := make(map[string][]entities.QuotaCycle)
		for _, cycle := range cycles {
			byKey[cycle.QuotaKey] = append(byKey[cycle.QuotaKey], cycle)
		}
		for _, group := range byKey {
			// Reuse upstream's period clipping so overlapping cycles never double count.
			periods := buildCodexQuotaEfficiencyCyclePeriods(group, latestCodexQuotaEfficiencyCycleID(group), now)
			for _, cycle := range group {
				period := periods[cycle.ID]
				if !period.start.Before(period.end) {
					continue
				}
				var segments []codexQuotaEfficiencySegmentRow
				if err := db.WithContext(ctx).Clauses(dbresolver.Read).Table("quota_percent_segments").
					Select("id, cycle_id, remaining_percent, +first_observed_at AS first_observed_at").
					Where("cycle_id = ?", cycle.ID).
					Order("quota_percent_segments.first_observed_at ASC, quota_percent_segments.id ASC").
					Find(&segments).Error; err != nil {
					return nil, fmt.Errorf("list quota pool readings: %w", err)
				}
				readings := make([]QuotaPoolReading, 0, len(segments))
				var startPercent *int
				for _, segment := range segments {
					at := segment.FirstObservedAt.Time
					if at.Before(period.start) {
						startPercent = new(segment.RemainingPercent)
						continue
					}
					if !at.Before(period.end) {
						continue
					}
					readings = append(readings, QuotaPoolReading{RemainingPercent: segment.RemainingPercent, FirstObservedAt: at})
				}
				plan := quotaCyclePlan(cycle)
				result = append(result, QuotaPoolCycle{
					AuthIndex: credential.AuthIndex, WindowStartedAt: period.start, EffectiveEnd: period.end, ResetAt: cycle.ResetAt, StartPercent: startPercent,
					SubscriptionPlan: plan.Plan, HasPlanMetadata: plan.Overridden || cycle.SubscriptionPlan != nil,
					MixedPlan: plan.Mixed, Readings: readings,
				})
			}
		}
	}
	sort.SliceStable(result, func(left, right int) bool {
		if result[left].AuthIndex != result[right].AuthIndex {
			return result[left].AuthIndex < result[right].AuthIndex
		}
		return result[left].WindowStartedAt.Before(result[right].WindowStartedAt)
	})
	return result, nil
}

// LoadQuotaPoolEvents returns one credential's OAuth usage events in
// [start, end], oldest first, with exact boundary checks.
func LoadQuotaPoolEvents(ctx context.Context, db *gorm.DB, provider, authIndex string, start, end time.Time) ([]QuotaPoolEvent, error) {
	if db == nil {
		return nil, fmt.Errorf("load quota pool events: database is nil")
	}
	events := make([]QuotaPoolEvent, 0)
	for _, read := range usageEventTimeReads(start, end, true) {
		base := db.WithContext(ctx).Clauses(dbresolver.Read).
			Table("usage_events INDEXED BY idx_usage_events_auth_index_timestamp_id").
			Select("+timestamp AS timestamp, COALESCE(api_group_key, ''), cost_usd, cost_available").
			Where("auth_type = ? AND auth_index = ? AND provider = ?", "oauth", authIndex, provider)
		rows, err := read.query(base).Order("usage_events.timestamp ASC, usage_events.id ASC").Rows()
		if err != nil {
			return nil, fmt.Errorf("load quota pool events: %w", err)
		}
		for rows.Next() {
			var at codexQuotaEfficiencyEventTime
			var event QuotaPoolEvent
			var cost sql.NullFloat64
			var available sql.NullBool
			if err := rows.Scan(&at, &event.APIGroupKey, &cost, &available); err != nil {
				rows.Close()
				return nil, fmt.Errorf("scan quota pool event: %w", err)
			}
			if !read.contains(at.Time) {
				continue
			}
			event.At = at.Time
			if cost.Valid && (!available.Valid || available.Bool) {
				value := cost.Float64
				event.CostUSD = &value
			}
			events = append(events, event)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, fmt.Errorf("read quota pool events: %w", err)
		}
		rows.Close()
	}
	sort.SliceStable(events, func(left, right int) bool { return events[left].At.Before(events[right].At) })
	return events, nil
}

// LoadLatestUsageEventTime returns the request time of the most recently
// ingested usage event; later quota drops cannot be estimated yet.
func LoadLatestUsageEventTime(ctx context.Context, db *gorm.DB) (*time.Time, error) {
	if db == nil {
		return nil, fmt.Errorf("load latest usage event: database is nil")
	}
	var at []codexQuotaEfficiencyEventTime
	if err := db.WithContext(ctx).Clauses(dbresolver.Read).Table("usage_events").
		Select("+timestamp AS timestamp").Order("id DESC").Limit(200).Pluck("timestamp", &at).Error; err != nil {
		return nil, fmt.Errorf("load latest usage event: %w", err)
	}
	var latest *time.Time
	for index := range at {
		if latest == nil || at[index].Time.After(*latest) {
			value := at[index].Time
			latest = &value
		}
	}
	return latest, nil
}

// LoadQuotaPoolAPIKeys returns key metadata for the given raw group keys.
func LoadQuotaPoolAPIKeys(ctx context.Context, db *gorm.DB, apiKeys []string) ([]entities.CPAAPIKey, error) {
	rows := make([]entities.CPAAPIKey, 0)
	if db == nil || len(apiKeys) == 0 {
		return rows, nil
	}
	if err := db.WithContext(ctx).Clauses(dbresolver.Read).Where("api_key IN ?", apiKeys).Find(&rows).Error; err != nil {
		return nil, fmt.Errorf("load quota pool api keys: %w", err)
	}
	return rows, nil
}
