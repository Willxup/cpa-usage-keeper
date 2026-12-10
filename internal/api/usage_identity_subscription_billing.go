package api

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"cpa-usage-keeper/internal/service"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type subscriptionBillingRequest struct {
	AutoRenew        *bool   `json:"auto_renew"`
	Interval         *string `json:"interval"`
	IntervalCount    *int    `json:"interval_count"`
	CurrentPeriodEnd *string `json:"current_period_end"`
	// ExpectedPeriodEnd 是编辑框打开时看到的到期时间，未设置订阅时为 null；与当前不一致时返回冲突。
	ExpectedPeriodEnd *time.Time `json:"expected_period_end"`
}

type subscriptionBillingRenewRequest struct {
	ExpectedPeriodEnd *time.Time `json:"expected_period_end"`
}

// subscriptionBillingSnapshot 是续订前状态；续订响应返回它，撤销请求原样带回。
type subscriptionBillingSnapshot struct {
	CurrentPeriodEnd *time.Time `json:"current_period_end"`
	AnchorDay        int        `json:"anchor_day"`
	LastRenewedAt    *time.Time `json:"last_renewed_at"`
	LastRenewedBy    *string    `json:"last_renewed_by"`
}

type subscriptionBillingUndoRequest struct {
	ExpectedPeriodEnd *time.Time                   `json:"expected_period_end"`
	Previous          *subscriptionBillingSnapshot `json:"previous"`
}

type subscriptionBillingRenewResponse struct {
	Identity usageIdentityResponse       `json:"identity"`
	Undo     subscriptionBillingSnapshot `json:"undo"`
}

func registerUsageIdentitySubscriptionBillingRoutes(router gin.IRoutes, usageIdentityProvider service.UsageIdentityProvider) {
	manager, _ := usageIdentityProvider.(service.UsageIdentitySubscriptionBillingManager)
	clock := subscriptionBillingClock(usageIdentityProvider)
	// 四个写接口共用同一套身份解析和错误映射，处理函数只负责各自的请求体。
	handle := func(run func(*gin.Context, service.UsageIdentitySubscriptionBillingManager, int64)) gin.HandlerFunc {
		return func(c *gin.Context) {
			if manager == nil {
				c.JSON(http.StatusNotImplemented, gin.H{"error": "usage identity subscription billing is not configured"})
				return
			}
			id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
			if err != nil || id <= 0 {
				c.JSON(http.StatusBadRequest, gin.H{"error": "invalid usage identity id"})
				return
			}
			run(c, manager, id)
		}
	}

	router.PUT("/usage/identities/:id/subscription-billing", handle(func(c *gin.Context, manager service.UsageIdentitySubscriptionBillingManager, id int64) {
		input, ok := parseSubscriptionBillingRequest(c)
		if !ok {
			return
		}
		row, err := manager.SetUsageIdentitySubscriptionBilling(c.Request.Context(), id, input)
		if err != nil {
			writeSubscriptionBillingError(c, "update usage identity subscription billing failed", err)
			return
		}
		c.JSON(http.StatusOK, mapUsageIdentityResponse(row, clock()))
	}))
	router.DELETE("/usage/identities/:id/subscription-billing", handle(func(c *gin.Context, manager service.UsageIdentitySubscriptionBillingManager, id int64) {
		row, err := manager.ClearUsageIdentitySubscriptionBilling(c.Request.Context(), id)
		if err != nil {
			writeSubscriptionBillingError(c, "clear usage identity subscription billing failed", err)
			return
		}
		c.JSON(http.StatusOK, mapUsageIdentityResponse(row, clock()))
	}))
	router.POST("/usage/identities/:id/subscription-billing/renew", handle(func(c *gin.Context, manager service.UsageIdentitySubscriptionBillingManager, id int64) {
		var payload subscriptionBillingRenewRequest
		if err := c.ShouldBindJSON(&payload); err != nil || payload.ExpectedPeriodEnd == nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "expected_period_end is required"})
			return
		}
		row, previous, err := manager.RenewUsageIdentitySubscriptionBilling(c.Request.Context(), id, *payload.ExpectedPeriodEnd)
		if err != nil {
			writeSubscriptionBillingError(c, "renew usage identity subscription billing failed", err)
			return
		}
		c.JSON(http.StatusOK, subscriptionBillingRenewResponse{Identity: mapUsageIdentityResponse(row, clock()), Undo: mapSubscriptionBillingSnapshot(previous)})
	}))
	router.POST("/usage/identities/:id/subscription-billing/undo", handle(func(c *gin.Context, manager service.UsageIdentitySubscriptionBillingManager, id int64) {
		var payload subscriptionBillingUndoRequest
		if err := c.ShouldBindJSON(&payload); err != nil || payload.ExpectedPeriodEnd == nil || payload.Previous == nil || payload.Previous.CurrentPeriodEnd == nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "expected_period_end and previous are required"})
			return
		}
		row, err := manager.UndoUsageIdentitySubscriptionBillingRenewal(c.Request.Context(), id, *payload.ExpectedPeriodEnd, parseSubscriptionBillingSnapshot(*payload.Previous))
		if err != nil {
			writeSubscriptionBillingError(c, "undo usage identity subscription billing renewal failed", err)
			return
		}
		c.JSON(http.StatusOK, mapUsageIdentityResponse(row, clock()))
	}))
}

func parseSubscriptionBillingRequest(c *gin.Context) (service.SubscriptionBillingInput, bool) {
	var payload subscriptionBillingRequest
	if err := c.ShouldBindJSON(&payload); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request body"})
		return service.SubscriptionBillingInput{}, false
	}
	if payload.AutoRenew == nil || payload.Interval == nil || payload.IntervalCount == nil || payload.CurrentPeriodEnd == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "auto_renew, interval, interval_count and current_period_end are required"})
		return service.SubscriptionBillingInput{}, false
	}
	periodEnd, err := service.ParseSubscriptionBillingPeriodEnd(*payload.CurrentPeriodEnd)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return service.SubscriptionBillingInput{}, false
	}
	return service.SubscriptionBillingInput{
		AutoRenew:         *payload.AutoRenew,
		Interval:          service.SubscriptionBillingInterval(strings.TrimSpace(*payload.Interval)),
		IntervalCount:     *payload.IntervalCount,
		PeriodEnd:         periodEnd,
		ExpectedPeriodEnd: payload.ExpectedPeriodEnd,
	}, true
}

func mapSubscriptionBillingSnapshot(snapshot service.SubscriptionBillingSnapshot) subscriptionBillingSnapshot {
	periodEnd := snapshot.PeriodEnd
	response := subscriptionBillingSnapshot{CurrentPeriodEnd: &periodEnd, AnchorDay: snapshot.AnchorDay, LastRenewedAt: snapshot.LastRenewedAt}
	if snapshot.LastRenewedBy != nil {
		renewedBy := string(*snapshot.LastRenewedBy)
		response.LastRenewedBy = &renewedBy
	}
	return response
}

func parseSubscriptionBillingSnapshot(snapshot subscriptionBillingSnapshot) service.SubscriptionBillingSnapshot {
	// 撤销把时间统一换回项目时区，后续周期加法按同一墙钟计算。
	parsed := service.SubscriptionBillingSnapshot{PeriodEnd: snapshot.CurrentPeriodEnd.In(time.Local), AnchorDay: snapshot.AnchorDay}
	if snapshot.LastRenewedAt != nil {
		lastRenewedAt := snapshot.LastRenewedAt.In(time.Local)
		parsed.LastRenewedAt = &lastRenewedAt
	}
	if snapshot.LastRenewedBy != nil {
		renewedBy := service.SubscriptionRenewedBy(*snapshot.LastRenewedBy)
		parsed.LastRenewedBy = &renewedBy
	}
	return parsed
}

func writeSubscriptionBillingError(c *gin.Context, message string, err error) {
	switch {
	case errors.Is(err, service.ErrInvalidID):
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid usage identity id"})
	case errors.Is(err, service.ErrInvalidSubscriptionBilling):
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
	case errors.Is(err, gorm.ErrRecordNotFound):
		c.JSON(http.StatusNotFound, gin.H{"error": "usage identity not found"})
	case errors.Is(err, service.ErrSubscriptionBillingUnsupported):
		c.JSON(http.StatusConflict, gin.H{"error": err.Error(), "code": "subscription_billing_unsupported"})
	case errors.Is(err, service.ErrSubscriptionBillingConflict):
		c.JSON(http.StatusConflict, gin.H{"error": err.Error(), "code": "subscription_billing_conflict"})
	default:
		writeInternalError(c, message, err)
	}
}
