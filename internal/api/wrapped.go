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
	Highlights(ctx context.Context, year int) (wrapped.Highlights, error)
}

func registerWrappedRoutes(router gin.IRoutes, provider WrappedProvider) {
	router.GET("/usage/wrapped", wrappedHandler(provider.Summary))
	router.GET("/usage/wrapped/highlights", wrappedHandler(provider.Highlights))
}

func wrappedHandler[T any](load func(context.Context, int) (T, error)) gin.HandlerFunc {
	return func(c *gin.Context) {
		year, err := strconv.Atoi(c.Query("year"))
		if err != nil || year < 2000 || year > 9999 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid year"})
			return
		}
		result, err := load(c.Request.Context(), year)
		if err != nil {
			writeInternalError(c, "load wrapped statistics failed", err)
			return
		}
		c.JSON(http.StatusOK, result)
	}
}
