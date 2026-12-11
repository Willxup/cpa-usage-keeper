package quota

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/repository"
)

// Admin quota-pool attribution input. Rows come from the existing Overview
// hourly rollup; API keys are exposed only as opaque IDs and masked labels.

const (
	poolKeyUsageMaxDays        = 30
	poolKeyUsageMaxCredentials = 100
)

type PoolKeyUsageRequest struct {
	AuthIndexes []string
	Days        int
	Now         time.Time
}

type PoolKeyUsageKey struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Deleted bool   `json:"deleted,omitempty"`
}

type PoolKeyUsageHour struct {
	Hour      time.Time `json:"hour"`
	AuthIndex string    `json:"auth_index"`
	KeyID     string    `json:"key_id"`
	Requests  int64     `json:"requests"`
	Tokens    int64     `json:"tokens"`
	// CostUSD is omitted when any request in the bucket has no stored cost.
	CostUSD *float64 `json:"cost_usd,omitempty"`
}

type PoolKeyUsageResponse struct {
	GeneratedAt  time.Time          `json:"generated_at"`
	RangeStart   time.Time          `json:"range_start"`
	UsageThrough *time.Time         `json:"usage_through,omitempty"`
	Keys         []PoolKeyUsageKey  `json:"keys"`
	Hours        []PoolKeyUsageHour `json:"hours"`
}

// PoolKeyUsage reads stored hourly usage only; it never collects quota,
// touches the quota cache or writes data.
func (s *Service) PoolKeyUsage(ctx context.Context, request PoolKeyUsageRequest) (PoolKeyUsageResponse, error) {
	response := PoolKeyUsageResponse{Keys: []PoolKeyUsageKey{}, Hours: []PoolKeyUsageHour{}}
	if s == nil || s.db == nil {
		return response, fmt.Errorf("pool key usage: service database is nil")
	}
	seen := make(map[string]struct{}, len(request.AuthIndexes))
	authIndexes := make([]string, 0, len(request.AuthIndexes))
	for _, value := range request.AuthIndexes {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		authIndexes = append(authIndexes, value)
	}
	if len(authIndexes) == 0 || len(authIndexes) > poolKeyUsageMaxCredentials {
		return response, fmt.Errorf("%w: between 1 and %d auth_index values are required", ErrValidation, poolKeyUsageMaxCredentials)
	}
	days := request.Days
	if days <= 0 || days > poolKeyUsageMaxDays {
		days = poolKeyUsageMaxDays
	}
	now := request.Now
	if now.IsZero() {
		now = time.Now()
	}
	end := now.Truncate(time.Hour).Add(time.Hour)
	start := end.Add(-time.Duration(days) * 24 * time.Hour)
	response.GeneratedAt = now
	response.RangeStart = start

	rows, err := repository.LoadQuotaPoolKeyUsage(ctx, s.db, authIndexes, start, end)
	if err != nil {
		return response, err
	}
	through, err := repository.LoadOverviewUsageThrough(ctx, s.db)
	if err != nil {
		return response, err
	}
	response.UsageThrough = through

	keyIDs := make(map[string]string)
	unregistered := make([]string, 0)
	for _, row := range rows {
		if _, ok := keyIDs[row.APIGroupKey]; ok {
			continue
		}
		switch {
		case strings.TrimSpace(row.APIGroupKey) == "":
			keyIDs[row.APIGroupKey] = "none"
			response.Keys = append(response.Keys, PoolKeyUsageKey{ID: "none", Label: "No API key"})
		case row.KeyID != nil:
			id := "key-" + strconv.FormatInt(*row.KeyID, 10)
			keyIDs[row.APIGroupKey] = id
			key := entities.CPAAPIKey{ID: *row.KeyID, APIKey: row.APIGroupKey}
			if row.KeyAlias != nil {
				key.KeyAlias = *row.KeyAlias
			}
			if row.DisplayKey != nil {
				key.DisplayKey = *row.DisplayKey
			}
			if row.SourceType != nil {
				key.SourceType = *row.SourceType
			}
			response.Keys = append(response.Keys, PoolKeyUsageKey{ID: id, Label: helper.CPAAPIKeyDisplayName(key), Deleted: row.KeyDeleted != nil && *row.KeyDeleted})
		default:
			unregistered = append(unregistered, row.APIGroupKey)
			keyIDs[row.APIGroupKey] = ""
		}
	}
	// Unregistered keys get IDs by sorted position so no raw key leaves the server.
	sort.Strings(unregistered)
	for index, apiKey := range unregistered {
		id := "unregistered-" + strconv.Itoa(index+1)
		keyIDs[apiKey] = id
		response.Keys = append(response.Keys, PoolKeyUsageKey{ID: id, Label: helper.RedactSensitiveValue(apiKey)})
	}
	sort.SliceStable(response.Keys, func(left, right int) bool { return response.Keys[left].ID < response.Keys[right].ID })

	for _, row := range rows {
		hour := PoolKeyUsageHour{Hour: row.BucketStart, AuthIndex: row.AuthIndex, KeyID: keyIDs[row.APIGroupKey], Requests: row.RequestCount, Tokens: row.TotalTokens}
		if row.CostUSD != nil && row.MissingCostRows == 0 && row.UnavailableCostCount == 0 && !math.IsNaN(*row.CostUSD) && !math.IsInf(*row.CostUSD, 0) {
			cost := *row.CostUSD
			hour.CostUSD = &cost
		}
		response.Hours = append(response.Hours, hour)
	}
	return response, nil
}
