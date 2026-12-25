package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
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

func quotaCycleTarget(c *gin.Context) (string, int64, bool) {
	authIndex := strings.TrimSpace(c.Param("auth_index"))
	cycleID, err := strconv.ParseInt(c.Param("cycle_id"), 10, 64)
	if authIndex == "" || err != nil || cycleID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "auth_index and positive cycle_id are required"})
		return "", 0, false
	}
	return authIndex, cycleID, true
}

func registerQuotaRoutes(router gin.IRoutes, provider QuotaProvider) {
	router.PUT("/quota/history/:auth_index/cycles/:cycle_id/subscription-plan", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		authIndex, cycleID, ok := quotaCycleTarget(c)
		if !ok {
			return
		}
		// 只有显式的 plan:null 能恢复自动识别。字段缺失不能误清除人工值。
		var body map[string]*string
		decoder := json.NewDecoder(c.Request.Body)
		err := decoder.Decode(&body)
		plan, present := body["plan"]
		if err != nil || !present || len(body) != 1 || decoder.Decode(new(any)) != io.EOF {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid quota cycle plan request"})
			return
		}
		result, err := provider.SetQuotaCyclePlan(c.Request.Context(), authIndex, cycleID, plan)
		if err != nil {
			switch {
			case errors.Is(err, quota.ErrValidation):
				c.JSON(http.StatusBadRequest, gin.H{"error": "invalid quota cycle plan"})
			case errors.Is(err, quota.ErrNotFound):
				c.JSON(http.StatusNotFound, gin.H{"error": "quota cycle or auth identity not found"})
			default:
				writeInternalError(c, "quota cycle plan update failed", err)
			}
			return
		}
		c.JSON(http.StatusOK, result)
	})

	router.DELETE("/quota/history/:auth_index/cycles/:cycle_id", func(c *gin.Context) {
		if provider == nil {
			writeInternalError(c, "quota provider is not configured", nil)
			return
		}
		authIndex, cycleID, ok := quotaCycleTarget(c)
		if !ok {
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
		writeQuotaHistory(c, provider, authIndex)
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

func writeQuotaHistory(c *gin.Context, provider QuotaProvider, authIndex string) {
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
