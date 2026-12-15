package api

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"cpa-usage-keeper/internal/service"
	servicedto "cpa-usage-keeper/internal/service/dto"
	"cpa-usage-keeper/internal/timeutil"
	"github.com/gin-gonic/gin"
)

type usageSessionClientPayload struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type usageSessionSourcePayload struct {
	ID          string `json:"id"`
	Source      string `json:"source"`
	SourceType  string `json:"source_type"`
	TotalTokens int64  `json:"total_tokens"`
	RecordCount int64  `json:"record_count"`
}
type usageSessionModelPayload struct {
	Model       string `json:"model"`
	ModelAlias  string `json:"model_alias,omitempty"`
	TotalTokens int64  `json:"total_tokens"`
	RecordCount int64  `json:"record_count"`
}
type usageSessionHealthBucketPayload struct {
	Success int64 `json:"success"`
	Failure int64 `json:"failure"`
}
type usageSessionPayload struct {
	ID            string                            `json:"id"`
	RootSessionID string                            `json:"root_session_id"`
	FirstActivity string                            `json:"first_activity,omitempty"`
	LastActivity  string                            `json:"last_activity"`
	APIKey        string                            `json:"api_key"`
	Client        *usageSessionClientPayload        `json:"client"`
	SubagentCount int64                             `json:"subagent_count"`
	TotalCount    int64                             `json:"total_count"`
	SuccessCount  int64                             `json:"success_count"`
	FailedCount   int64                             `json:"failed_count"`
	LatencyAvgMS  *float64                          `json:"latency_avg_ms"`
	TTFTAvgMS     *float64                          `json:"ttft_avg_ms"`
	Tokens        usageEventTokenPayload            `json:"tokens"`
	CacheReadRate *float64                          `json:"cache_read_rate"`
	KnownCostUSD  float64                           `json:"known_cost_usd"`
	UnpricedCount int64                             `json:"unpriced_count"`
	Sources       []usageSessionSourcePayload       `json:"sources"`
	Models        []usageSessionModelPayload        `json:"models"`
	HealthBuckets []usageSessionHealthBucketPayload `json:"health_buckets,omitempty"`
}
type usageSessionsResponse struct {
	Sessions   []usageSessionPayload `json:"sessions"`
	TotalCount int64                 `json:"total_count"`
	HasMore    bool                  `json:"has_more"`
	NextCursor string                `json:"next_cursor,omitempty"`
	DataTime   string                `json:"data_time"`
}

// 游标仅保留输入上下文、事件水位和真实活动排序位置，不含原始 Key/UA 或服务端快照。
type usageSessionsCursor struct {
	Anchor  time.Time `json:"anchor"`
	Scope   string    `json:"scope"`
	Upper   int64     `json:"upper"`
	After   time.Time `json:"after"`
	AfterID int64     `json:"after_id"`
	Total   int64     `json:"total"`
}

func usageSessionOpaqueID(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:16])
}

func parseUsageSessionsQuery(req *http.Request, now time.Time) (servicedto.UsageSessionsFilter, usageSessionsCursor, error) {
	query := req.URL.Query()
	for key := range query {
		switch key {
		case "range", "unit", "start", "end", "api_key_id", "cursor":
		default:
			return servicedto.UsageSessionsFilter{}, usageSessionsCursor{}, fmt.Errorf("unsupported session parameter %q", key)
		}
	}
	values := make([]string, 0, 5)
	for _, key := range []string{"range", "unit", "start", "end", "api_key_id"} {
		values = append(values, strings.TrimSpace(query.Get(key)))
	}
	scopeBytes, _ := json.Marshal(values)
	scope := usageSessionOpaqueID(string(scopeBytes))
	cursor := usageSessionsCursor{Anchor: now, Scope: scope}
	if raw := query.Get("cursor"); raw != "" {
		if len(raw) > 2048 {
			return servicedto.UsageSessionsFilter{}, cursor, fmt.Errorf("invalid session cursor")
		}
		body, err := base64.RawURLEncoding.DecodeString(raw)
		if err != nil {
			return servicedto.UsageSessionsFilter{}, cursor, fmt.Errorf("invalid session cursor")
		}
		if err = json.Unmarshal(body, &cursor); err != nil || cursor.Anchor.IsZero() || cursor.After.IsZero() || cursor.AfterID <= 0 || cursor.Upper < cursor.AfterID || cursor.Total < 1 || cursor.Scope != scope {
			return servicedto.UsageSessionsFilter{}, cursor, fmt.Errorf("invalid session cursor")
		}
	}
	filter, err := parseUsageEventsTimeFilterQuery(req, cursor.Anchor)
	if err != nil {
		return servicedto.UsageSessionsFilter{}, cursor, err
	}
	result := servicedto.UsageSessionsFilter{Time: filter, UpperEventID: cursor.Upper}
	if cursor.AfterID > 0 {
		result.AfterTimestamp = &cursor.After
		result.AfterEventID = cursor.AfterID
	}
	return result, cursor, nil
}

func registerUsageSessionsRoute(router gin.IRoutes, usage service.UsageProvider, identities service.UsageIdentityProvider, keys service.CPAAPIKeyProvider) {
	router.GET("/usage/sessions", func(c *gin.Context) {
		filter, cursor, err := parseUsageSessionsQuery(c.Request, timeutil.NormalizeStorageTime(time.Now()))
		if err != nil {
			writeUsageFilterParseError(c, err)
			return
		}
		provider, ok := usage.(service.UsageSessionsProvider)
		if !ok {
			writeInternalError(c, "list usage sessions failed", fmt.Errorf("usage sessions provider unavailable"))
			return
		}
		page, err := provider.ListUsageSessions(c.Request.Context(), filter)
		if err != nil {
			writeInternalError(c, "list usage sessions failed", err)
			return
		}
		resolver, err := loadUsageIdentityResolver(c.Request.Context(), identities)
		if err != nil {
			writeInternalError(c, "load usage resolution data failed", err)
			return
		}
		keyInfos, err := loadCPAAPIKeyInfos(c, keys)
		if err != nil {
			return
		}
		response := usageSessionsResponse{Sessions: make([]usageSessionPayload, 0, len(page.Sessions)), TotalCount: page.TotalCount, HasMore: page.HasMore, DataTime: timeutil.FormatStorageTime(time.Now())}
		if filter.AfterTimestamp != nil {
			response.TotalCount = cursor.Total
		}
		for _, row := range page.Sessions {
			firstActivity := ""
			if !row.FirstActivity.IsZero() {
				firstActivity = timeutil.FormatStorageTime(row.FirstActivity)
			}
			item := usageSessionPayload{ID: usageSessionOpaqueID(row.APIGroupKey + "\x00" + row.RootSessionID), RootSessionID: row.RootSessionID, FirstActivity: firstActivity, LastActivity: timeutil.FormatStorageTime(row.LatestActivity), APIKey: usageEventAPIKeyLabel(row.APIGroupKey, keyInfos), SubagentCount: row.SubagentCount, TotalCount: row.TotalCount, SuccessCount: row.SuccessCount, FailedCount: row.FailedCount, LatencyAvgMS: row.LatencyAvgMS, TTFTAvgMS: row.TTFTAvgMS, Tokens: usageEventTokenPayload{InputTokens: row.InputTokens, OutputTokens: row.OutputTokens, ReasoningTokens: row.ReasoningTokens, CacheReadTokens: row.CacheReadTokens, CacheCreationTokens: row.CacheCreationTokens, TotalTokens: row.TotalTokens}, CacheReadRate: row.CacheReadRate, KnownCostUSD: row.KnownCostUSD, UnpricedCount: row.UnpricedCount, Sources: make([]usageSessionSourcePayload, 0, len(row.Sources)), Models: make([]usageSessionModelPayload, 0, len(row.Models))}
			if row.ClientID != "" {
				item.Client = &usageSessionClientPayload{ID: row.ClientID, Name: row.ClientName}
			}
			for _, source := range row.Sources {
				identity, matched := resolver.resolveByAuthIndex(source.AuthIndex)
				name, _ := usageEventPublicSource(servicedto.UsageEventRecord{AuthType: source.AuthType, AuthIndex: source.AuthIndex, Provider: source.Provider, Source: source.Source}, identity, matched)
				sourceType := usageEventSourceType(source.AuthType, source.Provider, identity)
				item.Sources = append(item.Sources, usageSessionSourcePayload{ID: usageSessionOpaqueID(source.IdentityKey), Source: name, SourceType: sourceType, TotalTokens: source.TotalTokens, RecordCount: source.RecordCount})
			}
			for _, model := range row.Models {
				item.Models = append(item.Models, usageSessionModelPayload{Model: model.Model, ModelAlias: model.ModelAlias, TotalTokens: model.TotalTokens, RecordCount: model.RecordCount})
			}
			for _, bucket := range row.HealthBuckets {
				item.HealthBuckets = append(item.HealthBuckets, usageSessionHealthBucketPayload{Success: bucket.SuccessCount, Failure: bucket.FailedCount})
			}
			response.Sessions = append(response.Sessions, item)
		}
		if page.HasMore && len(page.Sessions) > 0 {
			last := page.Sessions[len(page.Sessions)-1]
			cursor.Upper = page.UpperEventID
			cursor.After = last.LatestActivity
			cursor.AfterID = last.LatestEventID
			cursor.Total = response.TotalCount
			body, _ := json.Marshal(cursor)
			response.NextCursor = base64.RawURLEncoding.EncodeToString(body)
		}
		c.JSON(http.StatusOK, response)
	})
}
