package api

import (
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/service"

	"github.com/gin-gonic/gin"
)

const maxViewerQuotaTargets = 50

func registerKeyCredentials(router *gin.RouterGroup, access service.CredentialAccessProvider, identities service.UsageIdentityProvider, quotas QuotaProvider) {
	router.Use(func(c *gin.Context) {
		_, key, ok := activeAPIKeyViewerContext(c)
		if !ok || key.SourceType != entities.CPAAPIKeySourceNative {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		visible, err := access.HasGrantedCredentials(c.Request.Context(), key.ID)
		if err != nil {
			writeInternalError(c, "check credential grants failed", err)
			c.Abort()
			return
		}
		if !visible {
			c.AbortWithStatus(http.StatusForbidden)
		}
	})
	router.GET("/page", func(c *gin.Context) {
		_, key, _ := activeAPIKeyViewerContext(c)
		request, ok := parseUsageIdentitiesPageRequest(c)
		if !ok {
			return
		}
		files := entities.UsageIdentityAuthTypeCredential
		request.AuthType = &files
		request.ViewerKeyID = &key.ID
		request.PageSize = min(request.PageSize, maxViewerQuotaTargets)
		result, err := identities.ListActiveUsageIdentitiesPage(c.Request.Context(), request)
		if err != nil {
			writeInternalError(c, "list shared credentials failed", err)
			return
		}
		items := make([]gin.H, 0, len(result.Items))
		now := subscriptionBillingClock(identities)()
		for i, item := range result.Items {
			var health *service.UsageCredentialHealthSnapshot
			if i < len(result.CredentialHealth) {
				health = &result.CredentialHealth[i]
			}
			row := mapUsageIdentityPageRow(item, health, now, quotas)
			name := helper.RedactSensitiveValue(row.Identity)
			if row.Alias != nil && strings.TrimSpace(*row.Alias) != "" {
				name = row.DisplayName
			}
			// 使用列表白名单，不让管理员详情新增的字段自动出现在此接口。
			items = append(items, gin.H{"id": row.ID, "identity": row.Identity, "type": row.Type, "auth_type": row.AuthType, "auth_type_name": row.AuthTypeName,
				"displayName": name, "name": name, "provider": row.Provider, "priority": row.Priority, "disabled": row.Disabled, "plugin_quota_supported": row.PluginQuotaSupported, "quota_refresh_supported": row.QuotaRefreshSupported,
				"total_requests": row.TotalRequests, "success_count": row.SuccessCount, "failure_count": row.FailureCount, "input_tokens": row.InputTokens,
				"cache_read_tokens": row.CacheReadTokens, "total_tokens": row.TotalTokens, "period_stats": row.PeriodStats, "last_used_at": row.LastUsedAt, "credential_health": row.CredentialHealth})
		}
		counts := make([]usageIdentityTypeCount, 0, len(result.TypeCounts))
		for _, item := range result.TypeCounts {
			counts = append(counts, usageIdentityTypeCount{Type: item.Type, Count: item.Count})
		}
		c.JSON(200, gin.H{"identities": items, "total_count": result.Total, "page": request.Page, "page_size": request.PageSize, "total_pages": totalPages(result.Total, request.PageSize), "type_counts": counts, "timezone": time.Local.String(),
			"canViewDetail": key.CanViewIdentityDetail, "canRefreshQuota": key.CanRefreshQuota})
	})
	router.POST("/quota/cache", func(c *gin.Context) {
		indexes, ok := viewerQuotaIndexes(c, access, false)
		if !ok {
			return
		}
		if quotas == nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		result, err := quotas.GetCachedQuota(c.Request.Context(), quota.CacheRequest{AuthIndexes: indexes})
		if err != nil {
			writeInternalError(c, "load cached quota failed", err)
			return
		}
		items := make([]quota.CachedQuotaItem, 0, len(result.Items))
		for _, r := range result.Items {
			if !slices.Contains(indexes, r.AuthIndex) {
				continue
			}
			items = append(items, quota.CachedQuotaItem{AuthIndex: r.AuthIndex, Status: r.Status, Quota: viewerQuota(r.AuthIndex, r.Quota), RefreshedAt: r.RefreshedAt, ExpiresAt: r.ExpiresAt})
		}
		c.JSON(200, quota.CacheResponse{Items: items})
	})
	refresh := router.Group("/quota/refresh", func(c *gin.Context) {
		_, key, ok := activeAPIKeyViewerContext(c)
		if !ok || !key.CanRefreshQuota {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		if quotas == nil {
			c.AbortWithStatus(http.StatusServiceUnavailable)
		}
	})
	refresh.POST("", func(c *gin.Context) {
		indexes, ok := viewerQuotaIndexes(c, access, true)
		if !ok {
			return
		}
		result, err := quotas.Refresh(c.Request.Context(), quota.RefreshRequest{AuthIndexes: indexes, Source: quota.RefreshSourceManual})
		if err != nil {
			writeInternalError(c, "submit quota refresh failed", err)
			return
		}
		if result.Tasks == nil {
			result.Tasks = []quota.RefreshTaskRef{}
		}
		// 仅允许已知的队列拒绝原因；不将上游错误文本带回 Viewer。
		for i, r := range result.Rejected {
			switch r.Error {
			case "invalid", "duplicate_request", "duplicate", "not_found", "not_credential", "unsupported":
			default:
				result.Rejected[i].Error = "failed"
			}
		}
		c.JSON(http.StatusOK, result)
	})
	refresh.GET("/:auth_index", func(c *gin.Context) {
		index := c.Param("auth_index")
		if !validateQuotaTargets(c, access, []string{index}, true) {
			return
		}
		result, err := quotas.GetRefreshTaskByAuthIndex(c.Request.Context(), index)
		if errors.Is(err, quota.ErrTaskNotFound) {
			c.Status(http.StatusNotFound)
			return
		}
		if err != nil {
			writeInternalError(c, "get quota task failed", err)
			return
		}
		if result.AuthIndex != index {
			c.Status(http.StatusNotFound)
			return
		}
		c.JSON(http.StatusOK, quota.RefreshTaskResponse{AuthIndex: index, Status: result.Status, Quota: viewerQuota(index, result.Quota), RefreshedAt: result.RefreshedAt, ExpiresAt: result.ExpiresAt})
	})
}

func viewerQuota(index string, data *quota.CheckResponse) *quota.CheckResponse {
	if data == nil {
		return nil
	}
	return &quota.CheckResponse{ID: index, Quota: data.Quota}
}

func viewerQuotaIndexes(c *gin.Context, access service.CredentialAccessProvider, refresh bool) ([]string, bool) {
	var request quota.CacheRequest
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
	limit := maxViewerQuotaTargets
	if refresh {
		limit = 1
	}
	if err := c.ShouldBindJSON(&request); err != nil || len(request.AuthIndexes) == 0 || len(request.AuthIndexes) > limit {
		c.Status(http.StatusBadRequest)
		return nil, false
	}
	return request.AuthIndexes, validateQuotaTargets(c, access, request.AuthIndexes, refresh)
}

func validateQuotaTargets(c *gin.Context, access service.CredentialAccessProvider, indexes []string, refresh bool) bool {
	// 必须精确匹配整批，禁止配额服务再次规范化后指向其他文件。
	for _, index := range indexes {
		if index == "" || strings.TrimSpace(index) != index {
			c.Status(http.StatusBadRequest)
			return false
		}
	}
	_, key, _ := activeAPIKeyViewerContext(c)
	files, err := access.GrantedQuotaTargets(c.Request.Context(), key.ID, indexes)
	if err != nil {
		writeInternalError(c, "resolve credential targets failed", err)
		return false
	}
	if len(files) != len(indexes) {
		c.Status(http.StatusNotFound)
		return false
	}
	if refresh {
		for _, file := range files {
			if supported := quota.PluginQuotaSupported(file); supported != nil && !*supported {
				c.Status(http.StatusBadRequest)
				return false
			}
		}
	}
	return true
}
