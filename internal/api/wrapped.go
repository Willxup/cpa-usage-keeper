package api

import (
	"context"
	"net/http"
	"strconv"

	"cpa-usage-keeper/internal/wrapped"
	"github.com/gin-gonic/gin"
)

// WrappedProvider 提供年度回顾的只读统计。
type WrappedProvider interface {
	Summary(ctx context.Context, year int) (wrapped.Summary, error)
}

func registerWrappedRoutes(router gin.IRoutes, provider WrappedProvider) {
	router.GET("/usage/wrapped", func(c *gin.Context) {
		year, ok := wrappedYear(c)
		if !ok {
			return
		}
		summary, err := provider.Summary(c.Request.Context(), year)
		if err != nil {
			writeInternalError(c, "load wrapped summary failed", err)
			return
		}
		c.JSON(http.StatusOK, summary)
	})
}

func wrappedYear(c *gin.Context) (int, bool) {
	year, err := strconv.Atoi(c.Query("year"))
	if err != nil || year < 2000 || year > 9999 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid year"})
		return 0, false
	}
	return year, true
}
