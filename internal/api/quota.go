package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"cpa-usage-keeper/internal/quota"
	"github.com/gin-gonic/gin"
	"github.com/sirupsen/logrus"
)

type quotaRequest struct {
	AuthIndexes []string `json:"auth_indexes"`
}

const quotaResetErrorFailed = "quota_reset_failed"
const quotaResetCreditsErrorFailed = "quota_reset_credits_failed"

func registerQuotaRoutes(router gin.IRoutes, provider QuotaProvider) {
	router.DELETE("/quota/history/:auth_index/cycles/:cycle_id", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		authIndex := strings.TrimSpace(c.Param("auth_index"))
		cycleID, err := strconv.ParseInt(c.Param("cycle_id"), 10, 64)
		if authIndex == "" || err != nil || cycleID <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index and positive cycle_id are required"})
			return
		}
		if err := provider.DeleteCodexQuotaHistoryCycle(c.Request.Context(), authIndex, cycleID); err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation), errors.Is(err, quota.ErrUnsupportedType):
				c.JSON(http.StatusBadRequest, gin.H{"error": "quota cycle delete request is invalid"})
			case errors.Is(err, quota.ErrNotFound):
				c.JSON(http.StatusNotFound, gin.H{"error": "quota cycle or auth identity not found"})
			default:
				writeInternalError(c, "quota cycle deletion failed", err)
			}
			return
		}
		c.Status(http.StatusNoContent)
	})

	router.GET("/quota/history/:auth_index", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		// 路径只接受详情抽屉当前 Credential 的稳定 auth_index，空白不能退化成宽查询。
		authIndex := strings.TrimSpace(c.Param("auth_index"))
		if authIndex == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index is required"})
			return
		}
		request := quota.CodexQuotaHistoryRequest{AuthIndex: authIndex}
		if rawRole, ok := c.GetQuery("window_role"); ok {
			role := strings.TrimSpace(rawRole)
			request.WindowRole = &role
		}
		response, err := provider.GetCodexQuotaHistory(c.Request.Context(), request)
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation), errors.Is(err, quota.ErrUnsupportedType):
				c.JSON(http.StatusBadRequest, gin.H{"error": "quota history request is invalid"})
			case errors.Is(err, quota.ErrNotFound):
				c.JSON(http.StatusNotFound, gin.H{"error": "quota auth identity not found"})
			default:
				writeInternalError(c, "quota history lookup failed", err)
			}
			return
		}
		c.JSON(http.StatusOK, response)
	})

	router.GET("/quota/auto-refresh/settings", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}

		response, err := provider.GetAutoRefreshSettings(c.Request.Context())
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation):
				c.JSON(http.StatusBadRequest, gin.H{"error": "quota auto refresh settings are invalid"})
			default:
				writeInternalError(c, "quota auto refresh settings lookup failed", err)
			}
			return
		}

		c.JSON(http.StatusOK, response)
	})

	router.PUT("/quota/auto-refresh/settings", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}

		var request quota.AutoRefreshSettings
		if err := c.ShouldBindJSON(&request); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "quota auto refresh settings are required"})
			return
		}

		response, err := provider.UpdateAutoRefreshSettings(c.Request.Context(), request)
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation):
				c.JSON(http.StatusBadRequest, gin.H{"error": "quota auto refresh settings are invalid"})
			default:
				writeInternalError(c, "quota auto refresh settings update failed", err)
			}
			return
		}

		c.JSON(http.StatusOK, response)
	})

	router.POST("/quota/cache", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}

		// 缓存读取只校验查询列表；列表返回多少 auth_index，就按相同数量读取缓存。
		var request quotaRequest
		if err := c.ShouldBindJSON(&request); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
			return
		}
		if len(request.AuthIndexes) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
			return
		}

		response, err := provider.GetCachedQuota(c.Request.Context(), quota.CacheRequest{AuthIndexes: request.AuthIndexes})
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation):
				c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
			default:
				writeInternalError(c, "quota cache lookup failed", err)
			}
			return
		}

		c.JSON(http.StatusOK, response)
	})

	router.GET("/quota/inspection", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}

		response, err := provider.GetInspectionStatus(c.Request.Context())
		if err != nil {
			writeInternalError(c, "quota inspection status lookup failed", err)
			return
		}

		c.JSON(http.StatusOK, response)
	})

	router.POST("/quota/inspection", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}

		response, err := provider.StartInspection(c.Request.Context())
		if err != nil {
			writeInternalError(c, "quota inspection start failed", err)
			return
		}

		c.JSON(http.StatusOK, response)
	})

	router.POST("/quota/refresh", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}

		var request quotaRequest
		if err := c.ShouldBindJSON(&request); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
			return
		}
		if len(request.AuthIndexes) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
			return
		}

		response, err := provider.Refresh(c.Request.Context(), quota.RefreshRequest{
			AuthIndexes: request.AuthIndexes,
			Source:      quota.RefreshSourceManual,
		})
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation):
				c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
			default:
				writeInternalError(c, "quota refresh failed", err)
			}
			return
		}

		c.JSON(http.StatusOK, response)
	})

	router.GET("/quota/refresh/:auth_index", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		authIndex := strings.TrimSpace(c.Param("auth_index"))
		if authIndex == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index is required"})
			return
		}

		// 前端轮询直接以 auth_index 查询任务状态，避免维护额外 taskId 映射。
		response, err := provider.GetRefreshTaskByAuthIndex(c.Request.Context(), authIndex)
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrTaskNotFound):
				c.JSON(http.StatusNotFound, gin.H{"error": "quota refresh task not found"})
			default:
				writeInternalError(c, "quota refresh task lookup failed", err)
			}
			return
		}

		c.JSON(http.StatusOK, response)
	})
	router.GET("/quota/reset-credits/:auth_index", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		authIndex := strings.TrimSpace(c.Param("auth_index"))
		if authIndex == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index is required"})
			return
		}
		response, err := provider.GetResetCredits(c.Request.Context(), quota.ResetCreditsRequest{AuthIndex: authIndex})
		if err != nil {
			writeQuotaResetCreditsError(c, quotaProviderErrorStatus(err), err)
			return
		}
		c.JSON(http.StatusOK, response)
	})
	// Claude 状态查询仅挂载在原管理员 quota 路由组，不扩展 Codex credits 合同。
	router.GET("/quota/claude-reset-grants/:auth_index", func(c *gin.Context) {
		reader, ok := provider.(interface {
			GetClaudeResetGrants(context.Context, string) (quota.ClaudeResetGrantsResponse, error)
		})
		if !ok {
			writeQuotaResetCreditsError(c, http.StatusBadRequest, quota.ErrUnsupportedType)
			return
		}
		response, err := reader.GetClaudeResetGrants(c.Request.Context(), c.Param("auth_index"))
		if err != nil {
			writeQuotaResetCreditsError(c, quotaProviderErrorStatus(err), err)
			return
		}
		c.JSON(http.StatusOK, response)
	})
	router.POST("/quota/reset", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}

		var request quota.ResetRequest
		if err := c.ShouldBindJSON(&request); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index is required"})
			return
		}
		request.AuthIndex = strings.TrimSpace(request.AuthIndex)
		if request.AuthIndex == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index is required"})
			return
		}

		response, err := provider.Reset(c.Request.Context(), request)
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation) && request.CreditID == nil:
				c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index is required"})
			case errors.Is(err, quota.ErrNotFound):
				writeQuotaResetError(c, http.StatusNotFound, err)
			case errors.Is(err, quota.ErrValidation), errors.Is(err, quota.ErrUnsupportedType):
				writeQuotaResetError(c, http.StatusBadRequest, err)
			case errors.Is(err, quota.ErrResetInProgress):
				writeQuotaResetError(c, http.StatusConflict, err)
			default:
				var httpErr quota.ProviderHTTPError
				if errors.As(err, &httpErr) && httpErr.StatusCode >= 100 && httpErr.StatusCode <= 599 {
					statusCode := httpErr.StatusCode
					if statusCode == http.StatusUnauthorized {
						// 这里的 401 来自 Codex 官方接口，不代表 dashboard 登录态失效，前端应按 reset 失败提示处理。
						statusCode = http.StatusBadGateway
					}
					writeQuotaResetError(c, statusCode, err)
					return
				}
				logrus.WithError(err).Error("quota reset failed")
				writeQuotaResetError(c, http.StatusInternalServerError, err)
			}
			return
		}

		c.JSON(http.StatusOK, response)
	})

}

func sanitizeKeyViewerCheckResponse(src *quota.CheckResponse) *quota.CheckResponse {
	if src == nil {
		return nil
	}
	copied := *src
	copied.RateLimitResetCreditsAvailableCount = nil
	copied.ClaudeResetGrants = nil
	return &copied
}

const (
	keyViewerQuotaRequestBodyLimit int64 = 16 << 10
	keyViewerQuotaMaxBatch               = 50
)

func bindKeyViewerQuotaRequest(c *gin.Context) (quotaRequest, bool) {
	if c.Request.ContentLength > keyViewerQuotaRequestBodyLimit {
		writeRequestEntityTooLarge(c)
		return quotaRequest{}, false
	}
	if c.Request.Body != nil {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, keyViewerQuotaRequestBodyLimit)
	}
	var request quotaRequest
	if err := c.ShouldBindJSON(&request); err != nil {
		if isRequestEntityTooLarge(err) {
			writeRequestEntityTooLarge(c)
			return quotaRequest{}, false
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
		return quotaRequest{}, false
	}
	if len(request.AuthIndexes) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
		return quotaRequest{}, false
	}
	if len(request.AuthIndexes) > keyViewerQuotaMaxBatch {
		c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes exceeds maximum batch size"})
		return quotaRequest{}, false
	}
	return request, true
}

func registerKeyQuotaRoutes(router gin.IRoutes, provider QuotaProvider) {
	router.GET("/key-quota/history/:auth_index", func(c *gin.Context) {
		if _, _, ok := activeAPIKeyViewerContext(c); !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		authIndex := strings.TrimSpace(c.Param("auth_index"))
		if authIndex == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index is required"})
			return
		}
		request := quota.CodexQuotaHistoryRequest{AuthIndex: authIndex}
		if rawRole, ok := c.GetQuery("window_role"); ok {
			role := strings.TrimSpace(rawRole)
			request.WindowRole = &role
		}
		response, err := provider.GetCodexQuotaHistory(c.Request.Context(), request)
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation), errors.Is(err, quota.ErrUnsupportedType):
				c.JSON(http.StatusBadRequest, gin.H{"error": "quota history request is invalid"})
			case errors.Is(err, quota.ErrNotFound):
				c.JSON(http.StatusNotFound, gin.H{"error": "quota auth identity not found"})
			default:
				writeInternalError(c, "quota history lookup failed", err)
			}
			return
		}
		c.JSON(http.StatusOK, response)
	})

	router.POST("/key-quota/cache", func(c *gin.Context) {
		if _, _, ok := activeAPIKeyViewerContext(c); !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		request, ok := bindKeyViewerQuotaRequest(c)
		if !ok {
			return
		}
		response, err := provider.GetCachedQuota(c.Request.Context(), quota.CacheRequest{AuthIndexes: request.AuthIndexes})
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation):
				c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
			default:
				writeInternalError(c, "quota cache lookup failed", err)
			}
			return
		}
		sanitized := quota.CacheResponse{Items: make([]quota.CachedQuotaItem, len(response.Items))}
		for i, item := range response.Items {
			item.FileName = nil
			item.Quota = sanitizeKeyViewerCheckResponse(item.Quota)
			item.UpstreamResponses = nil
			sanitized.Items[i] = item
		}
		c.JSON(http.StatusOK, sanitized)
	})

	router.POST("/key-quota/refresh", func(c *gin.Context) {
		if _, _, ok := activeAPIKeyViewerContext(c); !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		request, ok := bindKeyViewerQuotaRequest(c)
		if !ok {
			return
		}
		response, err := provider.Refresh(c.Request.Context(), quota.RefreshRequest{
			AuthIndexes: request.AuthIndexes,
			Source:      quota.RefreshSourceManual,
		})
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation):
				c.JSON(http.StatusBadRequest, gin.H{"error": "auth_indexes are required"})
			default:
				writeInternalError(c, "quota refresh failed", err)
			}
			return
		}
		c.JSON(http.StatusOK, response)
	})

	router.GET("/key-quota/refresh/:auth_index", func(c *gin.Context) {
		if _, _, ok := activeAPIKeyViewerContext(c); !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		authIndex := strings.TrimSpace(c.Param("auth_index"))
		if authIndex == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index is required"})
			return
		}
		response, err := provider.GetRefreshTaskByAuthIndex(c.Request.Context(), authIndex)
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrTaskNotFound):
				c.JSON(http.StatusNotFound, gin.H{"error": "quota refresh task not found"})
			default:
				writeInternalError(c, "quota refresh task lookup failed", err)
			}
			return
		}
		response.FileName = nil
		response.Quota = sanitizeKeyViewerCheckResponse(response.Quota)
		response.UpstreamResponses = nil
		c.JSON(http.StatusOK, response)
	})
}

func quotaProviderErrorStatus(err error) int {
	switch {
	case errors.Is(err, quota.ErrValidation), errors.Is(err, quota.ErrUnsupportedType):
		return http.StatusBadRequest
	case errors.Is(err, quota.ErrNotFound):
		return http.StatusNotFound
	}
	var httpErr quota.ProviderHTTPError
	if errors.As(err, &httpErr) && httpErr.StatusCode >= 100 && httpErr.StatusCode <= 599 {
		if httpErr.StatusCode == http.StatusUnauthorized {
			return http.StatusBadGateway
		}
		return httpErr.StatusCode
	}
	return http.StatusInternalServerError
}

func writeQuotaResetCreditsError(c *gin.Context, statusCode int, err error) {
	payload := gin.H{"error": quotaResetCreditsErrorFailed}
	if err != nil {
		payload["detail"] = err.Error()
	}
	c.JSON(statusCode, payload)
}

func writeQuotaResetError(c *gin.Context, statusCode int, err error) {
	payload := gin.H{"error": quotaResetErrorFailed}
	if err != nil {
		// detail 仅用于浏览器 Network/F12 排查，不作为前端展示文案。
		payload["detail"] = err.Error()
	}
	c.JSON(statusCode, payload)
}
