package api

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/service"
	servicedto "cpa-usage-keeper/internal/service/dto"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func registerKeyCredentialDetails(router *gin.RouterGroup, identities service.UsageIdentityProvider, quotas QuotaProvider, usage service.UsageProvider, events service.ErrorEventProvider, keys service.CPAAPIKeyProvider) {
	reader, ok := identities.(service.GrantedCredentialReader)
	if !ok {
		return
	}
	// 每次翻页都从会话重新解析授权，游标只能限定时间和行号。
	detail := func(requireUniqueIndex bool, handle func(*gin.Context, service.UsageIdentityDetail)) gin.HandlerFunc {
		return func(c *gin.Context) {
			setNoStoreHeaders(c)
			_, key, ok := activeAPIKeyViewerContext(c)
			if !ok || !key.CanViewIdentityDetail {
				c.Status(http.StatusForbidden)
				return
			}
			id, err := strconv.ParseInt(c.Param("id"), 10, 64)
			if err != nil || id <= 0 {
				c.Status(http.StatusNotFound)
				return
			}
			file, err := reader.GrantedCredential(c.Request.Context(), key.ID, id, requireUniqueIndex)
			switch {
			case errors.Is(err, gorm.ErrRecordNotFound):
				c.Status(http.StatusNotFound)
			case errors.Is(err, service.ErrCredentialAccessConflict):
				c.JSON(http.StatusConflict, gin.H{"error": "credential history unavailable"})
			case err != nil:
				writeInternalError(c, "load granted credential failed", err)
			case strings.TrimSpace(file.Identity.Identity) == "":
				c.Status(http.StatusNotFound)
			default:
				handle(c, file)
			}
		}
	}
	router.GET("/:id", detail(false, func(c *gin.Context, file service.UsageIdentityDetail) {
		response := mapUsageIdentityPageRow(file.Identity, &file.CredentialHealth, subscriptionBillingClock(identities)(), quotas)
		response.FilePath = nil
		response.Note = nil
		response.LastAggregatedUsageEventID = ""
		c.JSON(http.StatusOK, response)
	}))
	models := usageIdentityModelsHandler(identities)
	errorEvents := errorEventsHandler(events)
	router.GET("/:id/models", detail(true, func(c *gin.Context, _ service.UsageIdentityDetail) { models(c) }))
	router.GET("/:id/errors", detail(true, func(c *gin.Context, _ service.UsageIdentityDetail) { errorEvents(c) }))
	router.GET("/:id/quota-history", detail(false, func(c *gin.Context, file service.UsageIdentityDetail) {
		if quotas == nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		writeQuotaHistory(c, quotas, file.Identity.Identity)
	}))
	router.GET("/:id/requests", detail(false, func(c *gin.Context, file service.UsageIdentityDetail) {
		writeGrantedRequests(c, usage, keys, file.Identity)
	}))
}

func writeGrantedRequests(c *gin.Context, usage service.UsageProvider, keys service.CPAAPIKeyProvider, file entities.UsageIdentity) {
	if usage == nil {
		c.Status(http.StatusServiceUnavailable)
		return
	}
	// 文件详情按来源共享，不按登录 Key 过滤；不解析通用事件查询的来源、导出或实时参数。
	filter := servicedto.UsageFilter{
		AuthIndex: file.Identity, AuthType: "oauth",
		CursorMode: true, SkipTotalCount: true,
		PageSize: min(positiveQueryInt(c, "page_size", 50), 50),
	}
	if raw := c.Query("cursor"); raw != "" {
		timestamp, id, err := decodeUsageEventsCursor(raw)
		if err != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		filter.CursorTimestamp = &timestamp
		filter.CursorID = id
	}
	rows, err := usage.ListUsageEvents(c.Request.Context(), filter)
	if err != nil {
		writeInternalError(c, "load granted credential requests failed", err)
		return
	}
	infos, err := loadCPAAPIKeyInfos(c, keys)
	if err != nil {
		return
	}
	response := usageEventsResponse{Events: buildUsageEventsPayload(rows.Events, newUsageIdentityResolver([]entities.UsageIdentity{file}), infos), HasMore: rows.HasMore, PageSize: rows.PageSize, Page: rows.Page}
	if rows.HasMore && len(rows.Events) > 0 {
		last := rows.Events[len(rows.Events)-1]
		response.NextCursor = encodeUsageEventsCursor(last.Timestamp, last.ID)
	}
	c.JSON(http.StatusOK, response)
}
