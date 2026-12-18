package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"cpa-usage-keeper/internal/ranking"
	"github.com/gin-gonic/gin"
	"github.com/sirupsen/logrus"
)

type RankingProvider interface {
	Status(context.Context) (ranking.Status, error)
	StartRegistration(context.Context, string) (ranking.Authorization, error)
	CompleteRegistration(context.Context) (ranking.Completion, error)
	CancelPendingRegistration(context.Context) error
	TriggerSync(context.Context) error
	Withdraw(context.Context) error
	GetLeaderboard(context.Context, string, string, bool) (ranking.Response, error)
	GetModelInsights(context.Context, string, bool) (ranking.Response, error)
	GetAvatarCatalog(context.Context) (ranking.Response, error)
	GetAvatarImage(context.Context, string, string) (ranking.Response, error)
}

func registerRankingRoutes(group *gin.RouterGroup, h *authHandler, p RankingProvider) {
	read := group.Group("", h.adminOrActiveAPIKeyViewerMiddleware())
	read.GET("/leaderboards/:board/:period", func(c *gin.Context) {
		res, err := p.GetLeaderboard(c.Request.Context(), c.Param("board"), c.Param("period"), c.Query("refresh") == "1")
		if err != nil {
			rankingError(c, err)
			return
		}
		c.Data(200, "application/json", res.Body)
	})
	read.GET("/insights/models", func(c *gin.Context) {
		res, err := p.GetModelInsights(c.Request.Context(), c.DefaultQuery("granularity", "day"), c.Query("refresh") == "1")
		if err != nil {
			rankingError(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-cache")
		if etag := res.Header.Get("ETag"); etag != "" {
			c.Header("ETag", etag)
			if c.GetHeader("If-None-Match") == etag {
				c.Status(http.StatusNotModified)
				return
			}
		}
		c.Data(http.StatusOK, "application/json", res.Body)
	})
	// Gin 不允许固定子路由与同级 catch-all 并存；catalog 使用同一只读权限分派。
	read.GET("/avatars/*filepath", func(c *gin.Context) {
		path := strings.TrimPrefix(c.Param("filepath"), "/")
		var res ranking.Response
		var err error
		etag := c.GetHeader("If-None-Match")
		if path == "catalog" {
			res, err = p.GetAvatarCatalog(c.Request.Context())
			if err == nil && etag != "" && etag == res.Header.Get("ETag") {
				res.Status = http.StatusNotModified
			}
		} else {
			res, err = p.GetAvatarImage(c.Request.Context(), path, etag)
		}
		if err != nil {
			rankingError(c, err)
			return
		}
		for _, key := range []string{"Cache-Control", "ETag", "Content-Type"} {
			if v := res.Header.Get(key); v != "" {
				c.Header(key, v)
			}
		}
		if res.Status == http.StatusNotModified {
			c.Status(res.Status)
			return
		}
		c.Data(res.Status, res.Header.Get("Content-Type"), res.Body)
	})
	admin := group.Group("", h.adminMiddleware())
	admin.GET("/status", func(c *gin.Context) {
		setNoStoreHeaders(c)
		out, err := p.Status(c.Request.Context())
		if err != nil {
			rankingError(c, err)
			return
		}
		c.JSON(200, out)
	})
	admin.POST("/register/start", func(c *gin.Context) {
		var body struct {
			AvatarID string `json:"avatar_id"`
		}
		if c.ShouldBindJSON(&body) != nil {
			rankingError(c, ranking.ErrInvalidRequest)
			return
		}
		out, err := p.StartRegistration(c.Request.Context(), body.AvatarID)
		if err != nil {
			rankingError(c, err)
			return
		}
		setNoStoreHeaders(c)
		c.JSON(200, out)
	})
	admin.POST("/register/complete", func(c *gin.Context) {
		out, err := p.CompleteRegistration(c.Request.Context())
		if err != nil {
			rankingError(c, err)
			return
		}
		if out.HTTPStatus == 202 && out.RetryAfter > 0 {
			c.Header("Retry-After", strconv.Itoa(out.RetryAfter))
		}
		c.JSON(out.HTTPStatus, out)
	})
	admin.POST("/register/cancel", func(c *gin.Context) {
		if err := p.CancelPendingRegistration(c.Request.Context()); err != nil {
			rankingError(c, err)
			return
		}
		c.Status(204)
	})
	admin.POST("/sync", func(c *gin.Context) {
		if err := p.TriggerSync(c.Request.Context()); err != nil {
			rankingError(c, err)
			return
		}
		c.Status(202)
	})
	admin.POST("/withdraw", func(c *gin.Context) {
		var body struct {
			Confirm bool `json:"confirm"`
		}
		if c.ShouldBindJSON(&body) != nil || !body.Confirm {
			rankingError(c, ranking.ErrInvalidRequest)
			return
		}
		if err := p.Withdraw(c.Request.Context()); err != nil {
			rankingError(c, err)
			return
		}
		c.Status(204)
	})
}

func rankingError(c *gin.Context, err error) {
	status, code := http.StatusBadGateway, "ranking_unavailable"
	var upstream *ranking.HTTPError
	switch {
	case errors.Is(err, ranking.ErrInvalidRequest):
		status, code = 400, "invalid_request"
	case errors.Is(err, ranking.ErrState):
		status, code = 409, "invalid_state"
	case errors.Is(err, ranking.ErrAvatarNotFound):
		status, code = 404, "avatar_not_found"
	default:
		logrus.WithError(err).Warn("ranking request failed")
		if errors.As(err, &upstream) {
			if upstream.RetryAfter > 0 {
				c.Header("Retry-After", strconv.Itoa(upstream.RetryAfter))
			}
			if upstream.Code != "" && upstream.Status >= 400 && upstream.Status <= 599 {
				code = upstream.Code
				// 401 仅表示 Keeper 会话失效，不用于排行榜凭据错误。
				if upstream.Status != http.StatusUnauthorized {
					status = upstream.Status
				}
			}
		}
	}
	c.JSON(status, gin.H{"error": gin.H{"code": code}})
}
