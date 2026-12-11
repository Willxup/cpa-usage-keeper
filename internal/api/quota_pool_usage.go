package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/service"
	"github.com/gin-gonic/gin"
)

// quotaPoolKeyUsageReader is the admin quota pool's read-only attribution input.
type quotaPoolKeyUsageReader interface {
	PoolKeyUsage(context.Context, quota.PoolKeyUsageRequest) (quota.PoolKeyUsageResponse, error)
}

// registerQuotaPoolKeyUsageRoute serves hourly per-key usage for the admin
// pool chart. It is registered on the admin group only and holds a cost-read
// permit itself, so cost recalculation blocks it like other cost reads.
func registerQuotaPoolKeyUsageRoute(router gin.IRoutes, reader quotaPoolKeyUsageReader, gate *service.CostReadGate) {
	router.GET("/quota/pool/key-usage", func(c *gin.Context) {
		setNoStoreHeaders(c)
		if reader == nil {
			writeInternalError(c, "quota pool usage is not configured", nil)
			return
		}
		if gate != nil {
			release, ok := gate.Acquire()
			if !ok {
				c.JSON(http.StatusServiceUnavailable, gin.H{"code": "costs_busy", "message": "Cost statistics are being updated. Please try again shortly."})
				return
			}
			defer release()
		}
		request := quota.PoolKeyUsageRequest{AuthIndexes: c.QueryArray("auth_index")}
		if raw := strings.TrimSpace(c.Query("days")); raw != "" {
			days, err := strconv.Atoi(raw)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": "days must be a number"})
				return
			}
			request.Days = days
		}
		response, err := reader.PoolKeyUsage(c.Request.Context(), request)
		if err != nil {
			if errors.Is(err, quota.ErrValidation) {
				c.JSON(http.StatusBadRequest, gin.H{"error": "quota pool usage request is invalid"})
				return
			}
			writeInternalError(c, "quota pool usage lookup failed", err)
			return
		}
		c.JSON(http.StatusOK, response)
	})
}
