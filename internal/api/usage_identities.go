package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/service"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const maxUsageIdentityAliasLength = 50

type usageIdentitiesResponse struct {
	Identities []usageIdentityResponse `json:"identities"`
}

type usageIdentitiesPageResponse struct {
	Identities []usageIdentityResponse  `json:"identities"`
	TotalCount int64                    `json:"total_count"`
	Page       int                      `json:"page"`
	PageSize   int                      `json:"page_size"`
	TotalPages int                      `json:"total_pages"`
	TypeCounts []usageIdentityTypeCount `json:"type_counts"`
}

type usageIdentityTypeCount struct {
	Type  string `json:"type"`
	Count int64  `json:"count"`
}

type usageIdentityPeriodStats struct {
	TotalRequests   int64 `json:"total_requests"`
	SuccessCount    int64 `json:"success_count"`
	FailureCount    int64 `json:"failure_count"`
	InputTokens     int64 `json:"input_tokens"`
	CacheReadTokens int64 `json:"cache_read_tokens"`
	TotalTokens     int64 `json:"total_tokens"`
}

type usageIdentityResponse struct {
	ID                         string                         `json:"id"`
	Name                       string                         `json:"name"`
	Alias                      *string                        `json:"alias"`
	DisplayName                string                         `json:"displayName"`
	AuthType                   entities.UsageIdentityAuthType `json:"auth_type"`
	AuthTypeName               string                         `json:"auth_type_name"`
	Identity                   string                         `json:"identity"`
	Type                       string                         `json:"type"`
	Provider                   string                         `json:"provider"`
	Prefix                     string                         `json:"prefix"`
	FileName                   *string                        `json:"file_name,omitempty"`
	FilePath                   *string                        `json:"file_path,omitempty"`
	Priority                   *int                           `json:"priority,omitempty"`
	Disabled                   bool                           `json:"disabled"`
	Note                       *string                        `json:"note,omitempty"`
	SIWCBindSupported          *bool                          `json:"siwc_bind_supported"`
	SIWCBound                  *bool                          `json:"siwc_bound"`
	UseSIWC                    *bool                          `json:"use_siwc"`
	SIWCStatus                 *string                        `json:"siwc_status"`
	SIWCExpiresAt              *time.Time                     `json:"siwc_expires_at"`
	Subscription               *quota.SubscriptionInfo        `json:"subscription,omitempty"`
	ActiveStart                *time.Time                     `json:"active_start,omitempty"`
	ActiveUntil                *time.Time                     `json:"active_until,omitempty"`
	TotalRequests              int64                          `json:"total_requests"`
	SuccessCount               int64                          `json:"success_count"`
	FailureCount               int64                          `json:"failure_count"`
	InputTokens                int64                          `json:"input_tokens"`
	OutputTokens               int64                          `json:"output_tokens"`
	ReasoningTokens            int64                          `json:"reasoning_tokens"`
	CacheReadTokens            int64                          `json:"cache_read_tokens"`
	TotalTokens                int64                          `json:"total_tokens"`
	LastAggregatedUsageEventID string                         `json:"last_aggregated_usage_event_id"`
	FirstUsedAt                *time.Time                     `json:"first_used_at,omitempty"`
	LastUsedAt                 *time.Time                     `json:"last_used_at,omitempty"`
	StatsUpdatedAt             *time.Time                     `json:"stats_updated_at,omitempty"`
	StatsResetAt               *time.Time                     `json:"stats_reset_at,omitempty"`
	PeriodStats                usageIdentityPeriodStats       `json:"period_stats"`
	IsDeleted                  bool                           `json:"is_deleted"`
	CreatedAt                  time.Time                      `json:"created_at"`
	UpdatedAt                  time.Time                      `json:"updated_at"`
	DeletedAt                  *time.Time                     `json:"deleted_at,omitempty"`
	CredentialHealth           *usageCredentialHealthResponse `json:"credential_health,omitempty"`
}

type usageCredentialHealthResponse struct {
	WindowSeconds int64     `json:"window_seconds"`
	BucketSeconds int64     `json:"bucket_seconds"`
	WindowStart   time.Time `json:"window_start"`
	WindowEnd     time.Time `json:"window_end"`
	TotalSuccess  int64     `json:"total_success"`
	TotalFailure  int64     `json:"total_failure"`
	SuccessRate   float64   `json:"success_rate"`
	// 窗口内 canonical token 合计；前端用与终身缓存率相同的公式派生百分比。
	InputTokens     int64                         `json:"input_tokens"`
	CacheReadTokens int64                         `json:"cache_read_tokens"`
	Buckets         []usageCredentialHealthBucket `json:"buckets"`
}

type usageCredentialHealthBucket struct {
	StartTime time.Time `json:"start_time"`
	EndTime   time.Time `json:"end_time"`
	Success   int64     `json:"success"`
	Failure   int64     `json:"failure"`
	Rate      float64   `json:"rate"`
}

func registerUsageIdentityRoutes(router gin.IRoutes, usageIdentityProvider service.UsageIdentityProvider) {
	registerUsageIdentityModelsRoute(router, usageIdentityProvider)
	router.GET("/usage/identities/:id", func(c *gin.Context) {
		reader, ok := usageIdentityProvider.(service.UsageIdentityReader)
		if !ok {
			c.JSON(http.StatusNotImplemented, gin.H{"error": "usage identity detail is not configured"})
			return
		}
		id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid usage identity id"})
			return
		}
		detail, err := reader.GetUsageIdentity(c.Request.Context(), id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "usage identity not found"})
				return
			}
			writeInternalError(c, "get usage identity failed", err)
			return
		}
		c.JSON(http.StatusOK, mapUsageIdentityResponseWithHealth(detail.Identity, &detail.CredentialHealth))
	})
	router.POST("/usage/identities/:id/stats/reset", func(c *gin.Context) {
		resetter, ok := usageIdentityProvider.(service.UsageIdentityStatsResetter)
		if !ok {
			c.JSON(http.StatusNotImplemented, gin.H{"error": "usage identity stats reset is not configured"})
			return
		}
		id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid usage identity id"})
			return
		}
		row, err := resetter.ResetUsageIdentityStats(c.Request.Context(), id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "usage identity not found"})
				return
			}
			writeInternalError(c, "reset usage identity stats failed", err)
			return
		}
		c.JSON(http.StatusOK, mapUsageIdentityResponse(row))
	})
	router.GET("/usage/identities/page", func(c *gin.Context) {
		if usageIdentityProvider == nil {
			c.JSON(http.StatusOK, usageIdentitiesPageResponse{Identities: []usageIdentityResponse{}, Page: 1, PageSize: 10, TypeCounts: []usageIdentityTypeCount{}})
			return
		}

		// 分页接口专供 Credentials 分区使用，按 auth_type 在服务端过滤后再分页。
		request, ok := parseUsageIdentitiesPageRequest(c)
		if !ok {
			return
		}
		result, err := usageIdentityProvider.ListActiveUsageIdentitiesPage(c.Request.Context(), request)
		if err != nil {
			writeInternalError(c, "list active usage identities page failed", err)
			return
		}

		// 复用统一响应映射，保证分页接口和旧列表接口的字段/脱敏规则一致。
		response := make([]usageIdentityResponse, 0, len(result.Items))
		for index, item := range result.Items {
			var health *service.UsageCredentialHealthSnapshot
			if index < len(result.CredentialHealth) {
				health = &result.CredentialHealth[index]
			}
			response = append(response, mapUsageIdentityResponseWithHealth(item, health))
		}
		typeCounts := make([]usageIdentityTypeCount, 0, len(result.TypeCounts))
		for _, item := range result.TypeCounts {
			typeCounts = append(typeCounts, usageIdentityTypeCount{Type: item.Type, Count: item.Count})
		}
		c.JSON(http.StatusOK, usageIdentitiesPageResponse{
			Identities: response,
			TotalCount: result.Total,
			Page:       request.Page,
			PageSize:   request.PageSize,
			TotalPages: totalPages(result.Total, request.PageSize),
			TypeCounts: typeCounts,
		})
	})

	router.GET("/usage/identities", func(c *gin.Context) {
		if usageIdentityProvider == nil {
			c.JSON(http.StatusOK, usageIdentitiesResponse{Identities: []usageIdentityResponse{}})
			return
		}

		items, err := usageIdentityProvider.ListActiveUsageIdentities(c.Request.Context())
		if err != nil {
			writeInternalError(c, "list active usage identities failed", err)
			return
		}

		response := make([]usageIdentityResponse, 0, len(items))
		for _, item := range items {
			response = append(response, mapUsageIdentityResponse(item))
		}
		c.JSON(http.StatusOK, usageIdentitiesResponse{Identities: response})
	})

	router.PATCH("/usage/identities/:id", func(c *gin.Context) {
		if usageIdentityProvider == nil {
			c.JSON(http.StatusNotImplemented, gin.H{"error": "usage identity provider is not configured"})
			return
		}
		id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid usage identity id"})
			return
		}
		alias, ok := parseUpdateUsageIdentityAliasRequest(c)
		if !ok {
			return
		}
		row, err := usageIdentityProvider.UpdateUsageIdentityAlias(c.Request.Context(), id, alias)
		if err != nil {
			if errors.Is(err, service.ErrInvalidID) {
				c.JSON(http.StatusBadRequest, gin.H{"error": "invalid usage identity id"})
				return
			}
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "usage identity not found"})
				return
			}
			writeInternalError(c, "update usage identity alias failed", err)
			return
		}
		c.JSON(http.StatusOK, mapUsageIdentityResponse(row))
	})
}

func registerKeyCredentialsRoutes(router gin.IRoutes, usageIdentityProvider service.UsageIdentityProvider) {
	registerUsageIdentityModelsRouteAtPath(router, "/key-credentials/:id/models", usageIdentityProvider, true)

	router.GET("/key-credentials/page", func(c *gin.Context) {
		if _, _, ok := activeAPIKeyViewerContext(c); !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		if usageIdentityProvider == nil {
			c.JSON(http.StatusOK, usageIdentitiesPageResponse{Identities: []usageIdentityResponse{}, Page: 1, PageSize: 10, TypeCounts: []usageIdentityTypeCount{}})
			return
		}

		request, ok := parseUsageIdentitiesPageRequest(c)
		if !ok {
			return
		}
		if request.PageSize > keyViewerQuotaMaxBatch {
			request.PageSize = keyViewerQuotaMaxBatch
		}
		authType := entities.UsageIdentityAuthTypeCredential
		request.AuthType = &authType
		result, err := usageIdentityProvider.ListActiveUsageIdentitiesPage(c.Request.Context(), request)
		if err != nil {
			writeInternalError(c, "list key credentials page failed", err)
			return
		}

		response := make([]usageIdentityResponse, 0, len(result.Items))
		for index, item := range result.Items {
			var health *service.UsageCredentialHealthSnapshot
			if index < len(result.CredentialHealth) {
				health = &result.CredentialHealth[index]
			}
			response = append(response, mapKeyViewerUsageIdentityResponseWithHealth(item, health))
		}
		typeCounts := make([]usageIdentityTypeCount, 0, len(result.TypeCounts))
		for _, item := range result.TypeCounts {
			typeCounts = append(typeCounts, usageIdentityTypeCount{Type: item.Type, Count: item.Count})
		}
		c.JSON(http.StatusOK, usageIdentitiesPageResponse{
			Identities: response,
			TotalCount: result.Total,
			Page:       request.Page,
			PageSize:   request.PageSize,
			TotalPages: totalPages(result.Total, request.PageSize),
			TypeCounts: typeCounts,
		})
	})

	router.GET("/key-credentials/:id", func(c *gin.Context) {
		if _, _, ok := activeAPIKeyViewerContext(c); !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		reader, ok := usageIdentityProvider.(service.UsageIdentityReader)
		if !ok {
			c.JSON(http.StatusNotImplemented, gin.H{"error": "usage identity detail is not configured"})
			return
		}
		id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid usage identity id"})
			return
		}
		detail, err := reader.GetUsageIdentity(c.Request.Context(), id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "usage identity not found"})
				return
			}
			writeInternalError(c, "get key credential failed", err)
			return
		}
		if detail.Identity.AuthType != entities.UsageIdentityAuthTypeCredential || detail.Identity.IsDeleted {
			c.JSON(http.StatusNotFound, gin.H{"error": "usage identity not found"})
			return
		}
		c.JSON(http.StatusOK, mapKeyViewerUsageIdentityResponseWithHealth(detail.Identity, &detail.CredentialHealth))
	})
}

func mapKeyViewerUsageIdentityResponseWithHealth(item entities.UsageIdentity, health *service.UsageCredentialHealthSnapshot) usageIdentityResponse {
	resp := mapUsageIdentityResponseWithHealth(item, health)
	masked := helper.UsageIdentityMaskedDisplayName(item)
	resp.Name = masked
	resp.DisplayName = masked
	resp.FileName = nil
	resp.FilePath = nil
	resp.Note = nil
	if resp.Alias != nil && strings.Contains(*resp.Alias, "@") {
		resp.Alias = nil
	}
	return resp
}

func parseUsageIdentitiesPageRequest(c *gin.Context) (service.ListUsageIdentitiesRequest, bool) {
	// page/page_size 做宽松兜底，auth_type 做严格校验，避免前端分区拿到混合数据。
	page := positiveQueryInt(c, "page", 1)
	pageSize := positiveQueryInt(c, "page_size", 10)
	request := service.ListUsageIdentitiesRequest{Page: page, PageSize: pageSize, Sort: c.Query("sort"), Types: cleanUsageIdentityTypeFilters(c.QueryArray("type"))}
	if rawActiveOnly := c.Query("active_only"); rawActiveOnly != "" {
		activeOnly, err := strconv.ParseBool(rawActiveOnly)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "active_only must be true or false"})
			return service.ListUsageIdentitiesRequest{}, false
		}
		request.ActiveOnly = &activeOnly
	}
	if rawAuthType := c.Query("auth_type"); rawAuthType != "" {
		value, err := strconv.Atoi(rawAuthType)
		if err != nil || (value != int(entities.UsageIdentityAuthTypeCredential) && value != int(entities.UsageIdentityAuthTypeAIProvider)) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_type must be 1 or 2"})
			return service.ListUsageIdentitiesRequest{}, false
		}
		authType := entities.UsageIdentityAuthType(value)
		request.AuthType = &authType
	}
	return request, true
}

func cleanUsageIdentityTypeFilters(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	types := make([]string, 0, len(values))
	for _, value := range values {
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		types = append(types, value)
	}
	return types
}

func positiveQueryInt(c *gin.Context, key string, fallback int) int {
	value, err := strconv.Atoi(c.Query(key))
	if err != nil || value <= 0 {
		return fallback
	}
	return value
}

func totalPages(total int64, pageSize int) int {
	if total <= 0 || pageSize <= 0 {
		return 0
	}
	return int((total + int64(pageSize) - 1) / int64(pageSize))
}

func mapUsageIdentityResponse(item entities.UsageIdentity) usageIdentityResponse {
	return mapUsageIdentityResponseWithHealth(item, nil)
}

func mapUsageIdentityResponseWithHealth(item entities.UsageIdentity, health *service.UsageCredentialHealthSnapshot) usageIdentityResponse {
	// AI Provider identity 是稳定 auth-index；响应不直接发布原始 LookupKey，OpenAI Compatibility 仅按 Issue #281 在 displayName 中保留脱敏 Key 片段。
	var fileName *string
	var filePath *string
	if item.AuthType == entities.UsageIdentityAuthTypeCredential {
		fileName = item.FileName
		filePath = item.FilePath
	}

	disabled := false
	if item.Disabled != nil {
		disabled = *item.Disabled
	}

	return usageIdentityResponse{
		ID:                         strconv.FormatInt(item.ID, 10),
		Name:                       item.Name,
		Alias:                      item.Alias,
		DisplayName:                helper.UsageIdentityDisplayName(item),
		AuthType:                   item.AuthType,
		AuthTypeName:               item.AuthTypeName,
		Identity:                   item.Identity,
		Type:                       item.Type,
		Provider:                   item.Provider,
		Prefix:                     item.Prefix,
		FileName:                   fileName,
		FilePath:                   filePath,
		Priority:                   item.Priority,
		Disabled:                   disabled,
		Note:                       item.Note,
		SIWCBindSupported:          item.SIWCBindSupported,
		SIWCBound:                  item.SIWCBound,
		UseSIWC:                    item.UseSIWC,
		SIWCStatus:                 item.SIWCStatus,
		SIWCExpiresAt:              item.SIWCExpiresAt,
		Subscription:               quota.ResolveIdentitySubscription(item),
		ActiveStart:                item.ActiveStart,
		ActiveUntil:                item.ActiveUntil,
		TotalRequests:              item.TotalRequests,
		SuccessCount:               item.SuccessCount,
		FailureCount:               item.FailureCount,
		InputTokens:                item.InputTokens,
		OutputTokens:               item.OutputTokens,
		ReasoningTokens:            item.ReasoningTokens,
		CacheReadTokens:            item.CacheReadTokens,
		TotalTokens:                item.TotalTokens,
		LastAggregatedUsageEventID: strconv.FormatInt(item.LastAggregatedUsageEventID, 10),
		FirstUsedAt:                item.FirstUsedAt,
		LastUsedAt:                 item.LastUsedAt,
		StatsUpdatedAt:             item.StatsUpdatedAt,
		StatsResetAt:               item.StatsResetAt,
		PeriodStats: usageIdentityPeriodStats{
			TotalRequests:   item.TotalRequests - item.ResetTotalRequests,
			SuccessCount:    item.SuccessCount - item.ResetSuccessCount,
			FailureCount:    item.FailureCount - item.ResetFailureCount,
			InputTokens:     item.InputTokens - item.ResetInputTokens,
			CacheReadTokens: item.CacheReadTokens - item.ResetCacheReadTokens,
			TotalTokens:     item.TotalTokens - item.ResetTotalTokens,
		},
		IsDeleted:        item.IsDeleted,
		CreatedAt:        item.CreatedAt,
		UpdatedAt:        item.UpdatedAt,
		DeletedAt:        item.DeletedAt,
		CredentialHealth: mapUsageCredentialHealthResponse(health),
	}
}

func validateUsageIdentityAlias(value string) error {
	if utf8.RuneCountInString(value) > maxUsageIdentityAliasLength {
		return errors.New("alias is too long")
	}
	for _, r := range value {
		if unicode.IsControl(r) || isDisallowedUsageIdentityAliasFormatRune(r) {
			return errors.New("alias cannot contain control or invisible formatting characters")
		}
	}
	return nil
}

func parseUpdateUsageIdentityAliasRequest(c *gin.Context) (string, bool) {
	var payload map[string]json.RawMessage
	if err := c.ShouldBindJSON(&payload); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request body"})
		return "", false
	}
	rawAlias, ok := payload["alias"]
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "alias is required"})
		return "", false
	}
	if bytes.Equal(bytes.TrimSpace(rawAlias), []byte("null")) {
		return "", true
	}
	var alias string
	if err := json.Unmarshal(rawAlias, &alias); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "alias must be a string or null"})
		return "", false
	}
	alias = strings.TrimSpace(alias)
	if err := validateUsageIdentityAlias(alias); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return "", false
	}
	return alias, true
}

func isDisallowedUsageIdentityAliasFormatRune(r rune) bool {
	switch {
	case r == '\u061c' || r == '\u180e' || r == '\u200b' || r == '\u200c' || r == '\u2060' || r == '\ufeff':
		return true
	case r == '\u200e' || r == '\u200f':
		return true
	case r >= '\u202a' && r <= '\u202e':
		return true
	case r >= '\u2066' && r <= '\u2069':
		return true
	default:
		return false
	}
}

func mapUsageCredentialHealthResponse(snapshot *service.UsageCredentialHealthSnapshot) *usageCredentialHealthResponse {
	if snapshot == nil {
		return nil
	}
	buckets := make([]usageCredentialHealthBucket, 0, len(snapshot.Buckets))
	for _, bucket := range snapshot.Buckets {
		buckets = append(buckets, usageCredentialHealthBucket{
			StartTime: bucket.StartTime,
			EndTime:   bucket.EndTime,
			Success:   bucket.Success,
			Failure:   bucket.Failure,
			Rate:      bucket.Rate,
		})
	}
	return &usageCredentialHealthResponse{
		WindowSeconds:   snapshot.WindowSeconds,
		BucketSeconds:   snapshot.BucketSeconds,
		WindowStart:     snapshot.WindowStart,
		WindowEnd:       snapshot.WindowEnd,
		TotalSuccess:    snapshot.TotalSuccess,
		TotalFailure:    snapshot.TotalFailure,
		SuccessRate:     snapshot.SuccessRate,
		InputTokens:     snapshot.InputTokens,
		CacheReadTokens: snapshot.CacheReadTokens,
		Buckets:         buckets,
	}
}
