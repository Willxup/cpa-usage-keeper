package api

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/service"
	servicedto "cpa-usage-keeper/internal/service/dto"
	"cpa-usage-keeper/internal/timeutil"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type usageEventsResponse struct {
	Events       []usageEventPayload `json:"events"`
	TotalCount   int64               `json:"total_count"`
	Page         int                 `json:"page"`
	PageSize     int                 `json:"page_size"`
	TotalPages   int                 `json:"total_pages"`
	NextCursor   string              `json:"next_cursor,omitempty"`
	HasMore      bool                `json:"has_more"`
	LiveCursor   string              `json:"live_cursor,omitempty"`
	RangeStart   string              `json:"range_start,omitempty"`
	RangeEnd     string              `json:"range_end,omitempty"`
	EndExclusive *bool               `json:"end_exclusive,omitempty"`
	SnapshotAt   string              `json:"snapshot_at,omitempty"`
}

type usageSourceFilterOption struct {
	Value       string `json:"value"`
	Label       string `json:"label"`
	DisplayName string `json:"displayName"`
}

type usageEventFilterOptionsResponse struct {
	Models  []string                  `json:"models"`
	Sources []usageSourceFilterOption `json:"sources"`
}

type usageEventPayload struct {
	ID                   string                 `json:"id,omitempty"`
	Timestamp            string                 `json:"timestamp"`
	APIKey               string                 `json:"api_key,omitempty"`
	Model                string                 `json:"model"`
	ModelAlias           string                 `json:"model_alias,omitempty"`
	ResponseModel        string                 `json:"response_model,omitempty"`
	ReasoningEffort      string                 `json:"reasoning_effort,omitempty"`
	ServiceTier          string                 `json:"service_tier,omitempty"`
	EffectiveServiceTier string                 `json:"effective_service_tier,omitempty"`
	ResponseServiceTier  string                 `json:"response_service_tier,omitempty"`
	ClientIP             *string                `json:"client_ip"`
	XForwardedFor        *string                `json:"x_forwarded_for"`
	UserAgent            *string                `json:"user_agent"`
	ExecutorType         string                 `json:"executor_type,omitempty"`
	Endpoint             string                 `json:"endpoint,omitempty"`
	Source               string                 `json:"source"`
	SourceRaw            string                 `json:"source_raw,omitempty"`
	SourceType           string                 `json:"source_type,omitempty"`
	AuthIndex            string                 `json:"auth_index,omitempty"`
	RequestID            string                 `json:"request_id,omitempty"`
	IsDelete             bool                   `json:"isDelete,omitempty"`
	Failed               bool                   `json:"failed"`
	StatusCode           *int                   `json:"status_code,omitempty"`
	Stream               *bool                  `json:"stream,omitempty"`
	LatencyMS            int64                  `json:"latency_ms"`
	TTFTMS               *int64                 `json:"ttft_ms,omitempty"`
	SpeedTPS             *float64               `json:"speed_tps,omitempty"`
	Tokens               usageEventTokenPayload `json:"tokens"`
	CostUSD              float64                `json:"cost_usd"`
	CostAvailable        bool                   `json:"cost_available"`
	PricingStyle         string                 `json:"pricing_style,omitempty"`
}

type usageEventTokenPayload struct {
	InputTokens         int64 `json:"input_tokens"`
	OutputTokens        int64 `json:"output_tokens"`
	ReasoningTokens     int64 `json:"reasoning_tokens"`
	CacheReadTokens     int64 `json:"cache_read_tokens"`
	CacheCreationTokens int64 `json:"cache_creation_tokens"`
	TotalTokens         int64 `json:"total_tokens"`
}

type usageEventRequestLogPayload struct {
	EventID      string                        `json:"event_id"`
	RequestID    string                        `json:"request_id,omitempty"`
	Filename     string                        `json:"filename,omitempty"`
	Available    bool                          `json:"available"`
	Previewable  bool                          `json:"previewable"`
	TooLarge     bool                          `json:"too_large,omitempty"`
	Downloadable bool                          `json:"downloadable,omitempty"`
	Sections     []usageEventRequestLogSection `json:"sections"`
}

type usageEventRequestLogSection struct {
	Title   string `json:"title"`
	Content string `json:"content"`
}

type usageEventRequestLogDownloadTokenPayload struct {
	DownloadURL string `json:"download_url"`
}

type usageEventExportPayload struct {
	ID                   string   `json:"id"`
	Timestamp            string   `json:"timestamp"`
	APIKey               string   `json:"api_key"`
	APIKeyAlias          string   `json:"api_key_alias"`
	CPAAPIKeyID          string   `json:"cpa_api_key_id"`
	Source               string   `json:"source"`
	SourceType           string   `json:"source_type"`
	AuthIndex            string   `json:"auth_index"`
	IsIdentityDeleted    bool     `json:"is_identity_deleted"`
	Model                string   `json:"model"`
	ModelAlias           string   `json:"model_alias"`
	ResponseModel        string   `json:"response_model"`
	ReasoningEffort      string   `json:"reasoning_effort"`
	ServiceTier          string   `json:"service_tier"`
	EffectiveServiceTier string   `json:"effective_service_tier"`
	ResponseServiceTier  string   `json:"response_service_tier"`
	ClientIP             *string  `json:"client_ip"`
	XForwardedFor        *string  `json:"x_forwarded_for"`
	UserAgent            *string  `json:"user_agent"`
	ExecutorType         string   `json:"executor_type"`
	Provider             string   `json:"provider"`
	Result               string   `json:"result"`
	StatusCode           *int     `json:"status_code,omitempty"`
	Stream               *bool    `json:"stream,omitempty"`
	Endpoint             string   `json:"endpoint"`
	RequestID            string   `json:"request_id"`
	ExecutionID          string   `json:"execution_id"`
	SessionID            string   `json:"session_id"`
	TTFTMS               *int64   `json:"ttft_ms"`
	LatencyMS            int64    `json:"latency_ms"`
	SpeedTPS             *float64 `json:"speed_tps"`
	InputTokens          int64    `json:"input_tokens"`
	OutputTokens         int64    `json:"output_tokens"`
	ReasoningTokens      int64    `json:"reasoning_tokens"`
	CacheReadTokens      int64    `json:"cache_read_tokens"`
	CacheCreationTokens  int64    `json:"cache_creation_tokens"`
	CacheReadRate        *float64 `json:"cache_read_rate"`
	TotalTokens          int64    `json:"total_tokens"`
	CostUSD              float64  `json:"cost_usd"`

	CacheCreationShortTokens *int64 `json:"cache_creation_short_tokens"`
	CacheCreationLongTokens  *int64 `json:"cache_creation_long_tokens"`
}

type usageEventStreamFunc func(func(servicedto.UsageEventRecord) error) error

const usageEventsExportMaxConcurrency = 2

func registerUsageEventsRoute(
	router gin.IRoutes,
	usageProvider service.UsageProvider,
	usageIdentityProvider service.UsageIdentityProvider,
	cpaAPIKeyProvider service.CPAAPIKeyProvider,
	requestLogProvider service.RequestLogProvider,
	requestLogDownloadTokens *requestLogDownloadTokenStore,
	requestLogAccessEnabled bool,
	usageEventsLiveEnabled bool,
) {
	exportSlots := make(chan struct{}, usageEventsExportMaxConcurrency)

	router.GET("/usage/events/filters/models", func(c *gin.Context) {
		models, err := loadUsageEventModelFilterOptions(c, usageProvider)
		if err != nil {
			writeInternalError(c, "list usage event model filter options failed", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"models": models})
	})

	router.GET("/usage/events/filters/sources", func(c *gin.Context) {
		sources, err := loadUsageEventSourceFilterOptions(c, usageIdentityProvider)
		if err != nil {
			writeInternalError(c, "list usage event source filter options failed", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"sources": sources})
	})

	router.GET("/usage/events", func(c *gin.Context) {
		if usageProvider == nil {
			c.JSON(http.StatusOK, usageEventsResponse{Events: []usageEventPayload{}, Page: 1, PageSize: servicedto.DefaultUsageEventsLimit})
			return
		}

		includeLive, err := parseUsageEventsIncludeLive(c.Request)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		anchor := timeutil.NormalizeStorageTime(currentUsageEventsLiveRuntime().now())
		filter, err := parseUsageFilterQuery(c.Request, anchor)
		if err != nil {
			writeUsageFilterParseError(c, err)
			return
		}
		if err := applyUsageEventsSourceFilter(&filter); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		if includeLive {
			if err := validateUsageEventsIncludeLiveQuery(c.Request, filter); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
			setNoStoreHeaders(c)
		}

		var rows *servicedto.UsageEventsPage
		var liveCursor string
		if liveProvider, ok := usageProvider.(service.UsageEventsLiveProvider); includeLive && usageEventsLiveEnabled && ok {
			// 在单一只读事务内同时拿到全局高水位与首屏，供后续 SSE 无重复 COUNT 续接。
			var high int64
			rows, high, err = liveProvider.LiveSnapshot(c.Request.Context(), filter)
			if err != nil {
				writeInternalError(c, "list usage events failed", err)
				return
			}
			liveCursor = encodeUsageEventsLiveCursor(high, anchor, usageEventsLiveScopeHash(filter))
		} else {
			rows, err = usageProvider.ListUsageEvents(c.Request.Context(), filter)
			if err != nil {
				writeInternalError(c, "list usage events failed", err)
				return
			}
		}

		identities, err := loadUsageResolutionData(c, usageIdentityProvider)
		if err != nil {
			writeInternalError(c, "load usage resolution data failed", err)
			return
		}
		resolver := newUsageIdentityResolver(identities)
		apiKeyInfos, err := loadCPAAPIKeyInfos(c, cpaAPIKeyProvider)
		if err != nil {
			return
		}
		nextCursor := ""
		if filter.CursorMode && rows.HasMore && len(rows.Events) > 0 {
			lastEvent := rows.Events[len(rows.Events)-1]
			nextCursor = encodeUsageEventsCursor(lastEvent.Timestamp, lastEvent.ID)
		}
		response := usageEventsResponse{
			Events:     buildUsageEventsPayload(rows.Events, resolver, apiKeyInfos),
			TotalCount: rows.TotalCount,
			Page:       rows.Page,
			PageSize:   rows.PageSize,
			TotalPages: rows.TotalPages,
			NextCursor: nextCursor,
			HasMore:    rows.HasMore,
		}
		if includeLive {
			endExclusive := filter.EndExclusive
			response.LiveCursor = liveCursor
			response.RangeStart = timeutil.FormatStorageTime(*filter.StartTime)
			response.RangeEnd = timeutil.FormatStorageTime(*filter.EndTime)
			response.EndExclusive = &endExclusive
			response.SnapshotAt = timeutil.FormatStorageTime(anchor)
		}
		c.JSON(http.StatusOK, response)
	})

	router.GET("/usage/events/:id/request-log", func(c *gin.Context) {
		if !requestLogAccessEnabled {
			writeUsageEventRequestLogAccessDisabled(c)
			return
		}
		if requestLogProvider == nil {
			writeInternalError(c, "request log provider is not configured", nil)
			return
		}
		eventID, ok := parseUsageEventRequestLogEventID(c)
		if !ok {
			return
		}
		response, err := requestLogProvider.GetUsageEventRequestLog(c.Request.Context(), eventID)
		if err != nil {
			writeUsageEventRequestLogError(c, err)
			return
		}
		setNoStoreHeaders(c)
		c.JSON(http.StatusOK, buildUsageEventRequestLogPayload(response))
	})

	router.POST("/usage/events/:id/request-log/download-token", func(c *gin.Context) {
		if !requestLogAccessEnabled {
			writeUsageEventRequestLogAccessDisabled(c)
			return
		}
		if requestLogProvider == nil {
			writeInternalError(c, "request log provider is not configured", nil)
			return
		}
		if requestLogDownloadTokens == nil {
			writeInternalError(c, "request log download token store is not configured", nil)
			return
		}
		eventID, ok := parseUsageEventRequestLogEventID(c)
		if !ok {
			return
		}
		token, err := requestLogDownloadTokens.issue(eventID)
		if err != nil {
			writeInternalError(c, "issue request log download token failed", err)
			return
		}
		downloadURL := strings.TrimSuffix(c.Request.URL.Path, "/download-token") + "/download-file?token=" + url.QueryEscape(token)
		setNoStoreHeaders(c)
		c.JSON(http.StatusOK, usageEventRequestLogDownloadTokenPayload{DownloadURL: downloadURL})
	})

	router.GET("/usage/events/export", func(c *gin.Context) {
		format := strings.ToLower(strings.TrimSpace(c.Query("format")))
		if format == "" {
			format = "csv"
		}
		if format != "csv" && format != "json" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid export format"})
			return
		}

		filter, err := parseUsageExportFilterQuery(c.Request, timeutil.NormalizeStorageTime(time.Now()))
		if err != nil {
			writeUsageFilterParseError(c, err)
			return
		}
		if err := applyUsageEventsSourceFilter(&filter); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		select {
		case exportSlots <- struct{}{}:
			defer func() { <-exportSlots }()
		default:
			c.JSON(http.StatusTooManyRequests, gin.H{"error": "usage events export capacity is full"})
			return
		}
		filter.Limit = 0
		filter.Page = 0
		filter.PageSize = 0
		filter.Offset = 0

		identities, err := loadUsageResolutionData(c, usageIdentityProvider)
		if err != nil {
			writeInternalError(c, "load usage resolution data failed", err)
			return
		}
		resolver := newUsageIdentityResolver(identities)
		apiKeyInfos, err := loadCPAAPIKeyInfos(c, cpaAPIKeyProvider)
		if err != nil {
			return
		}
		streamEvents := func(emit func(servicedto.UsageEventRecord) error) error {
			if usageProvider == nil {
				return nil
			}
			return usageProvider.StreamUsageEvents(c.Request.Context(), filter, emit)
		}
		if format == "json" {
			if err := writeUsageEventsJSONExport(c, streamEvents, resolver, apiKeyInfos); err != nil {
				writeUsageEventsExportError(c, err)
			}
			return
		}
		if err := writeUsageEventsCSVExport(c, streamEvents, resolver, apiKeyInfos); err != nil {
			writeUsageEventsExportError(c, err)
		}
	})
}

func singleCPAAPIKeyInfo(row entities.CPAAPIKey) analysisAPIKeyInfo {
	return analysisAPIKeyInfo{
		ID:        strconv.FormatInt(row.ID, 10),
		Label:     helper.CPAAPIKeyDisplayName(row),
		MaskedKey: helper.CPAAPIKeyMaskedDisplayKey(row),
		Alias:     strings.TrimSpace(row.KeyAlias),
	}
}

func registerKeyUsageEventsRoute(
	router gin.IRoutes,
	usageProvider service.UsageProvider,
	usageIdentityProvider service.UsageIdentityProvider,
	usageEventsLiveEnabled bool,
) {
	exportSlots := make(chan struct{}, usageEventsExportMaxConcurrency)

	router.GET("/key-events/filters/models", func(c *gin.Context) {
		session, _, ok := activeAPIKeyViewerContext(c)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		if usageProvider == nil {
			c.JSON(http.StatusOK, gin.H{"models": []string{}})
			return
		}
		options, err := usageProvider.ListUsageEventFilterOptions(c.Request.Context(), servicedto.UsageFilter{
			APIKeyID: strconv.FormatInt(session.CPAAPIKeyID, 10),
		})
		if err != nil {
			writeInternalError(c, "list key usage event model filter options failed", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"models": options.Models})
	})

	router.GET("/key-events/filters/sources", func(c *gin.Context) {
		session, _, ok := activeAPIKeyViewerContext(c)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		sources, err := loadScopedMaskedUsageEventSourceFilterOptions(c, usageProvider, usageIdentityProvider, session.CPAAPIKeyID)
		if err != nil {
			writeInternalError(c, "list key usage event source filter options failed", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"sources": sources})
	})

	router.GET("/key-events", func(c *gin.Context) {
		session, apiKey, ok := activeAPIKeyViewerContext(c)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		if usageProvider == nil {
			c.JSON(http.StatusOK, usageEventsResponse{Events: []usageEventPayload{}, Page: 1, PageSize: servicedto.DefaultUsageEventsLimit})
			return
		}

		includeLive, err := parseUsageEventsIncludeLive(c.Request)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		anchor := timeutil.NormalizeStorageTime(currentUsageEventsLiveRuntime().now())
		filter, err := parseUsageFilterQuery(c.Request, anchor)
		if err != nil {
			writeUsageFilterParseError(c, err)
			return
		}
		if err := applyUsageEventsSourceFilter(&filter); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		// Viewer 只能读取当前已登录 API Key 自身的请求事件，客户端 api_key_id 参数强制覆盖。
		filter.APIKeyID = strconv.FormatInt(session.CPAAPIKeyID, 10)
		if includeLive {
			if err := validateUsageEventsIncludeLiveQuery(c.Request, filter); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
			setNoStoreHeaders(c)
		}

		var rows *servicedto.UsageEventsPage
		var liveCursor string
		if liveProvider, ok := usageProvider.(service.UsageEventsLiveProvider); includeLive && usageEventsLiveEnabled && ok {
			var high int64
			rows, high, err = liveProvider.LiveSnapshot(c.Request.Context(), filter)
			if err != nil {
				writeInternalError(c, "list key usage events failed", err)
				return
			}
			liveCursor = encodeUsageEventsLiveCursor(high, anchor, usageEventsLiveScopeHash(filter))
		} else {
			rows, err = usageProvider.ListUsageEvents(c.Request.Context(), filter)
			if err != nil {
				writeInternalError(c, "list key usage events failed", err)
				return
			}
		}

		identities, err := loadUsageResolutionData(c, usageIdentityProvider)
		if err != nil {
			writeInternalError(c, "load usage resolution data failed", err)
			return
		}
		resolver := newMaskedUsageIdentityResolver(identities)
		apiKeyInfos := map[string]analysisAPIKeyInfo{
			apiKey.APIKey: singleCPAAPIKeyInfo(apiKey),
		}
		nextCursor := ""
		if filter.CursorMode && rows.HasMore && len(rows.Events) > 0 {
			lastEvent := rows.Events[len(rows.Events)-1]
			nextCursor = encodeUsageEventsCursor(lastEvent.Timestamp, lastEvent.ID)
		}
		response := usageEventsResponse{
			Events:     buildUsageEventsPayload(rows.Events, resolver, apiKeyInfos),
			TotalCount: rows.TotalCount,
			Page:       rows.Page,
			PageSize:   rows.PageSize,
			TotalPages: rows.TotalPages,
			NextCursor: nextCursor,
			HasMore:    rows.HasMore,
		}
		if includeLive {
			endExclusive := filter.EndExclusive
			response.LiveCursor = liveCursor
			response.RangeStart = timeutil.FormatStorageTime(*filter.StartTime)
			response.RangeEnd = timeutil.FormatStorageTime(*filter.EndTime)
			response.EndExclusive = &endExclusive
			response.SnapshotAt = timeutil.FormatStorageTime(anchor)
		}
		c.JSON(http.StatusOK, response)
	})

	router.GET("/key-events/export", func(c *gin.Context) {
		session, apiKey, ok := activeAPIKeyViewerContext(c)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		format := strings.ToLower(strings.TrimSpace(c.Query("format")))
		if format == "" {
			format = "csv"
		}
		if format != "csv" && format != "json" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid export format"})
			return
		}

		filter, err := parseUsageExportFilterQuery(c.Request, timeutil.NormalizeStorageTime(time.Now()))
		if err != nil {
			writeUsageFilterParseError(c, err)
			return
		}
		if err := applyUsageEventsSourceFilter(&filter); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		filter.APIKeyID = strconv.FormatInt(session.CPAAPIKeyID, 10)
		select {
		case exportSlots <- struct{}{}:
			defer func() { <-exportSlots }()
		default:
			c.JSON(http.StatusTooManyRequests, gin.H{"error": "usage events export capacity is full"})
			return
		}
		filter.Limit = 0
		filter.Page = 0
		filter.PageSize = 0
		filter.Offset = 0

		identities, err := loadUsageResolutionData(c, usageIdentityProvider)
		if err != nil {
			writeInternalError(c, "load usage resolution data failed", err)
			return
		}
		resolver := newMaskedUsageIdentityResolver(identities)
		apiKeyInfos := map[string]analysisAPIKeyInfo{
			apiKey.APIKey: singleCPAAPIKeyInfo(apiKey),
		}
		streamEvents := func(emit func(servicedto.UsageEventRecord) error) error {
			if usageProvider == nil {
				return nil
			}
			return usageProvider.StreamUsageEvents(c.Request.Context(), filter, emit)
		}
		if format == "json" {
			if err := writeUsageEventsJSONExport(c, streamEvents, resolver, apiKeyInfos); err != nil {
				writeUsageEventsExportError(c, err)
			}
			return
		}
		if err := writeUsageEventsCSVExport(c, streamEvents, resolver, apiKeyInfos); err != nil {
			writeUsageEventsExportError(c, err)
		}
	})
}

func registerUsageEventRequestLogDownloadTokenRoutes(
	router gin.IRoutes,
	requestLogProvider service.RequestLogProvider,
	requestLogDownloadTokens *requestLogDownloadTokenStore,
	requestLogAccessEnabled bool,
) {
	router.GET("/usage/events/:id/request-log/download-file", func(c *gin.Context) {
		if !requestLogAccessEnabled {
			writeUsageEventRequestLogAccessDisabled(c)
			return
		}
		if requestLogProvider == nil {
			writeInternalError(c, "request log provider is not configured", nil)
			return
		}
		if requestLogDownloadTokens == nil {
			writeInternalError(c, "request log download token store is not configured", nil)
			return
		}
		eventID, ok := parseUsageEventRequestLogEventID(c)
		if !ok {
			return
		}
		if !requestLogDownloadTokens.consume(strings.TrimSpace(c.Query("token")), eventID) {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid or expired request log download token"})
			return
		}
		streamUsageEventRequestLogDownload(c, requestLogProvider, eventID)
	})
}

func writeUsageEventRequestLogAccessDisabled(c *gin.Context) {
	c.JSON(http.StatusForbidden, gin.H{"error": "CPA request log access is disabled"})
}

func parseUsageEventRequestLogEventID(c *gin.Context) (int64, bool) {
	eventID, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
	if err != nil || eventID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid usage event id"})
		return 0, false
	}
	return eventID, true
}

func streamUsageEventRequestLogDownload(c *gin.Context, requestLogProvider service.RequestLogProvider, eventID int64) {
	response, err := requestLogProvider.DownloadUsageEventRequestLog(c.Request.Context(), eventID)
	if err != nil {
		writeUsageEventRequestLogError(c, err)
		return
	}
	contentType := strings.TrimSpace(response.ContentType)
	if contentType == "" {
		contentType = "text/plain; charset=utf-8"
	}
	filename := strings.TrimSpace(response.Filename)
	if filename == "" {
		requestID := strings.TrimSpace(response.RequestID)
		if requestID == "" {
			requestID = strconv.FormatInt(eventID, 10)
		}
		filename = "request-log-" + requestID + ".log"
	}
	if response.Body == nil {
		writeInternalError(c, "request log download body is empty", nil)
		return
	}
	defer response.Body.Close()
	contentLength := int64(-1)
	if response.ContentLength > 0 {
		contentLength = response.ContentLength
	}
	setNoStoreHeaders(c)
	c.Header("Content-Disposition", requestLogAttachmentDisposition(filename))
	c.DataFromReader(http.StatusOK, contentLength, contentType, response.Body, nil)
}

// Source 下拉提交的是 usage identity；为了兼容前端命名，API 收 source，但进入仓储前只转换成 auth_index 查询。
func applyUsageEventsSourceFilter(filter *servicedto.UsageFilter) error {
	if filter == nil {
		return nil
	}
	source := strings.TrimSpace(filter.Source)
	if source == "" {
		return nil
	}
	filter.AuthIndex = source
	filter.Source = ""
	return nil
}

func parseUsageEventsIncludeLive(req *http.Request) (bool, error) {
	if req == nil {
		return false, nil
	}
	values, exists := req.URL.Query()["include_live"]
	if !exists {
		return false, nil
	}
	if len(values) != 1 {
		return false, fmt.Errorf("invalid include_live")
	}
	raw := strings.TrimSpace(values[0])
	parsed, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("invalid include_live %q", raw)
	}
	return parsed, nil
}

// include_live 只允许用于带固定时间范围的首屏游标请求，拒绝历史翻页、无范围详情或显式 page > 1。
func validateUsageEventsIncludeLiveQuery(req *http.Request, filter servicedto.UsageFilter) error {
	if !filter.CursorMode {
		return fmt.Errorf("include_live requires cursor_mode=true")
	}
	if filter.CursorTimestamp != nil || (req != nil && strings.TrimSpace(req.URL.Query().Get("cursor")) != "") {
		return fmt.Errorf("include_live cannot be combined with cursor")
	}
	if filter.StartTime == nil || filter.EndTime == nil {
		return fmt.Errorf("include_live requires a valid usage range")
	}
	if req != nil {
		if pageValue := strings.TrimSpace(req.URL.Query().Get("page")); pageValue != "" {
			page, err := strconv.Atoi(pageValue)
			if err != nil || page > 1 {
				return fmt.Errorf("include_live does not support page > 1")
			}
		}
	}
	return nil
}

// 列表结果先按 auth_index 解析展示名，再组装前端需要的事件 payload。
func buildUsageEventsPayload(rows []servicedto.UsageEventRecord, resolver usageIdentityResolver, apiKeyInfos map[string]analysisAPIKeyInfo) []usageEventPayload {
	if len(rows) == 0 {
		return []usageEventPayload{}
	}
	payload := make([]usageEventPayload, 0, len(rows))
	for _, row := range rows {
		identity, matched := resolver.resolveByAuthIndex(row.AuthIndex)
		source, isDelete := usageEventPublicSource(row, identity, matched, resolver.maskAccountNames)
		id := ""
		if row.ID != 0 {
			id = strconv.FormatInt(row.ID, 10)
		}
		payload = append(payload, usageEventPayload{
			ID:                   id,
			Timestamp:            timeutil.FormatStorageTime(row.Timestamp),
			APIKey:               usageEventAPIKeyLabel(row.APIGroupKey, apiKeyInfos),
			Model:                row.Model,
			ModelAlias:           strings.TrimSpace(row.ModelAlias),
			ResponseModel:        strings.TrimSpace(row.ResponseModel),
			ReasoningEffort:      strings.TrimSpace(row.ReasoningEffort),
			ServiceTier:          strings.TrimSpace(row.ServiceTier),
			EffectiveServiceTier: strings.TrimSpace(row.EffectiveServiceTier),
			ResponseServiceTier:  strings.TrimSpace(row.ResponseServiceTier),
			ClientIP:             row.ClientIP,
			XForwardedFor:        row.XForwardedFor,
			UserAgent:            row.UserAgent,
			ExecutorType:         strings.TrimSpace(row.ExecutorType),
			Endpoint:             strings.TrimSpace(row.Endpoint),
			Source:               source,
			SourceType:           identity.Type,
			AuthIndex:            row.AuthIndex,
			RequestID:            strings.TrimSpace(row.RequestID),
			IsDelete:             isDelete,
			Failed:               row.Failed,
			StatusCode:           row.StatusCode,
			Stream:               row.Stream,
			LatencyMS:            row.LatencyMS,
			TTFTMS:               row.TTFTMS,
			SpeedTPS:             usageEventSpeedTPS(row),
			CostUSD:              row.CostUSD,
			CostAvailable:        row.CostAvailable,
			PricingStyle:         strings.TrimSpace(row.PricingStyle),
			Tokens: usageEventTokenPayload{
				InputTokens:         row.InputTokens,
				OutputTokens:        row.OutputTokens,
				ReasoningTokens:     row.ReasoningTokens,
				CacheReadTokens:     row.CacheReadTokens,
				CacheCreationTokens: row.CacheCreationTokens,
				TotalTokens:         row.TotalTokens,
			},
		})
	}
	return payload
}

func buildUsageEventRequestLogPayload(response service.RequestLogResponse) usageEventRequestLogPayload {
	eventID := ""
	if response.EventID != 0 {
		eventID = strconv.FormatInt(response.EventID, 10)
	}
	sections := make([]usageEventRequestLogSection, 0, len(response.Sections))
	for _, section := range response.Sections {
		sections = append(sections, usageEventRequestLogSection{
			Title:   strings.TrimSpace(section.Title),
			Content: section.Content,
		})
	}
	return usageEventRequestLogPayload{
		EventID:      eventID,
		RequestID:    strings.TrimSpace(response.RequestID),
		Filename:     strings.TrimSpace(response.Filename),
		Available:    response.Available,
		Previewable:  response.Previewable,
		TooLarge:     response.TooLarge,
		Downloadable: response.Downloadable,
		Sections:     sections,
	}
}

func writeUsageEventRequestLogError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		c.JSON(http.StatusNotFound, gin.H{"error": "usage event not found"})
	case errors.Is(err, service.ErrRequestLogMissingID):
		c.JSON(http.StatusNotFound, gin.H{"error": "usage event request id missing"})
	case errors.Is(err, service.ErrRequestLogUnavailable):
		c.JSON(http.StatusNotFound, gin.H{"error": "request log unavailable"})
	default:
		writeInternalError(c, "load usage event request log failed", err)
	}
}

func buildUsageEventExportPayload(row servicedto.UsageEventRecord, resolver usageIdentityResolver, apiKeyInfos map[string]analysisAPIKeyInfo) usageEventExportPayload {
	identity, matched := resolver.resolveByAuthIndex(row.AuthIndex)
	source, isIdentityDeleted := usageEventPublicSource(row, identity, matched, resolver.maskAccountNames)
	id := ""
	if row.ID != 0 {
		id = strconv.FormatInt(row.ID, 10)
	}
	result := "success"
	if row.Failed {
		result = "failed"
	}
	return usageEventExportPayload{
		ID:                   id,
		Timestamp:            timeutil.FormatStorageTime(row.Timestamp),
		APIKey:               usageEventExportAPIKey(row.APIGroupKey, apiKeyInfos),
		APIKeyAlias:          usageEventAPIKeyAlias(row.APIGroupKey, apiKeyInfos),
		CPAAPIKeyID:          usageEventCPAAPIKeyID(row.APIGroupKey, apiKeyInfos),
		Source:               source,
		SourceType:           identity.Type,
		AuthIndex:            strings.TrimSpace(row.AuthIndex),
		IsIdentityDeleted:    isIdentityDeleted,
		Model:                row.Model,
		ModelAlias:           strings.TrimSpace(row.ModelAlias),
		ResponseModel:        strings.TrimSpace(row.ResponseModel),
		ReasoningEffort:      strings.TrimSpace(row.ReasoningEffort),
		ServiceTier:          strings.TrimSpace(row.ServiceTier),
		EffectiveServiceTier: strings.TrimSpace(row.EffectiveServiceTier),
		ResponseServiceTier:  strings.TrimSpace(row.ResponseServiceTier),
		ClientIP:             row.ClientIP,
		XForwardedFor:        row.XForwardedFor,
		UserAgent:            row.UserAgent,
		ExecutorType:         strings.TrimSpace(row.ExecutorType),
		Provider:             strings.TrimSpace(row.Provider),
		Result:               result,
		StatusCode:           row.StatusCode,
		Stream:               row.Stream,
		Endpoint:             strings.TrimSpace(row.Endpoint),
		RequestID:            strings.TrimSpace(row.RequestID),
		ExecutionID:          strings.TrimSpace(row.ExecutionID),
		SessionID:            strings.TrimSpace(row.SessionID),
		TTFTMS:               row.TTFTMS,
		LatencyMS:            row.LatencyMS,
		SpeedTPS:             usageEventSpeedTPS(row),
		InputTokens:          row.InputTokens,
		OutputTokens:         row.OutputTokens,
		ReasoningTokens:      row.ReasoningTokens,
		CacheReadTokens:      row.CacheReadTokens,
		CacheCreationTokens:  row.CacheCreationTokens,
		CacheReadRate:        usageEventCacheReadRate(row),
		TotalTokens:          row.TotalTokens,
		CostUSD:              row.CostUSD,

		CacheCreationShortTokens: row.CacheCreationShortTokens,
		CacheCreationLongTokens:  row.CacheCreationLongTokens,
	}
}

func usageEventSpeedTPS(row servicedto.UsageEventRecord) *float64 {
	if row.LatencyMS <= 0 || row.OutputTokens <= 0 {
		return nil
	}
	// Speed 使用完整 output_tokens 除以总延迟（秒），不依赖 TTFT。
	speed := float64(row.OutputTokens) / (float64(row.LatencyMS) / 1000)
	return &speed
}

func usageEventCacheReadRate(row servicedto.UsageEventRecord) *float64 {
	if row.InputTokens <= 0 {
		return nil
	}
	rate := float64(row.CacheReadTokens) / float64(row.InputTokens) * 100
	return &rate
}

var usageEventsExportCSVHeader = []string{
	"id",
	"timestamp",
	"api_key",
	"api_key_alias",
	"cpa_api_key_id",
	"source",
	"source_type",
	"auth_index",
	"is_identity_deleted",
	"model",
	"model_alias",
	"response_model",
	"reasoning_effort",
	"service_tier",
	"effective_service_tier",
	"response_service_tier",
	"executor_type",
	"provider",
	"result",
	"status_code",
	"stream",
	"endpoint",
	"request_id",
	"execution_id",
	"session_id",
	"ttft_ms",
	"latency_ms",
	"speed_tps",
	"client_ip",
	"x_forwarded_for",
	"user_agent",
	"input_tokens",
	"output_tokens",
	"reasoning_tokens",
	"cache_read_tokens",
	"cache_creation_tokens",
	"cache_creation_short_tokens",
	"cache_creation_long_tokens",
	"cache_read_rate",
	"total_tokens",
	"cost_usd",
}

func writeUsageEventsJSONExport(c *gin.Context, stream usageEventStreamFunc, resolver usageIdentityResolver, apiKeyInfos map[string]analysisAPIKeyInfo) error {
	encoder := json.NewEncoder(c.Writer)
	encoder.SetEscapeHTML(false)
	started := false
	begin := func() error {
		if started {
			return nil
		}
		c.Header("Content-Disposition", `attachment; filename="`+usageEventsExportFilename("json")+`"`)
		c.Header("Content-Type", "application/json; charset=utf-8")
		c.Status(http.StatusOK)
		if _, err := c.Writer.Write([]byte(`{"events":[`)); err != nil {
			return err
		}
		started = true
		return nil
	}
	var count int64
	if err := stream(func(row servicedto.UsageEventRecord) error {
		if err := begin(); err != nil {
			return err
		}
		if count > 0 {
			if _, err := c.Writer.Write([]byte(",")); err != nil {
				return err
			}
		}
		if err := encoder.Encode(buildUsageEventExportPayload(row, resolver, apiKeyInfos)); err != nil {
			return err
		}
		count++
		return nil
	}); err != nil {
		return err
	}
	if err := begin(); err != nil {
		return err
	}
	if _, err := c.Writer.Write([]byte(`],"total_count":` + strconv.FormatInt(count, 10) + `}`)); err != nil {
		return err
	}
	c.Writer.Flush()
	return nil
}

func writeUsageEventsCSVExport(c *gin.Context, stream usageEventStreamFunc, resolver usageIdentityResolver, apiKeyInfos map[string]analysisAPIKeyInfo) error {
	var writer *csv.Writer
	started := false
	begin := func() error {
		if started {
			return nil
		}
		c.Header("Content-Disposition", `attachment; filename="`+usageEventsExportFilename("csv")+`"`)
		c.Header("Content-Type", "text/csv; charset=utf-8")
		c.Status(http.StatusOK)
		writer = csv.NewWriter(c.Writer)
		if err := writer.Write(usageEventsExportCSVHeader); err != nil {
			return err
		}
		started = true
		return nil
	}
	var count int64
	if err := stream(func(row servicedto.UsageEventRecord) error {
		if err := begin(); err != nil {
			return err
		}
		if err := writer.Write(usageEventExportCSVRecord(buildUsageEventExportPayload(row, resolver, apiKeyInfos))); err != nil {
			return err
		}
		count++
		if count%100 == 0 {
			writer.Flush()
			if err := writer.Error(); err != nil {
				return err
			}
			c.Writer.Flush()
		}
		return nil
	}); err != nil {
		return err
	}
	if err := begin(); err != nil {
		return err
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		return err
	}
	c.Writer.Flush()
	return nil
}

func writeUsageEventsExportError(c *gin.Context, err error) {
	if err == nil {
		return
	}
	if c.Writer.Written() {
		_ = c.Error(err)
		return
	}
	c.Writer.Header().Del("Content-Disposition")
	writeInternalError(c, "export usage events failed", err)
}

func usageEventsExportFilename(format string) string {
	timestamp := timeutil.NormalizeStorageTime(time.Now()).Format("20060102-150405")
	return "usage-events-" + timestamp + "." + format
}

func sanitizeAttachmentFilename(filename string) string {
	filename = strings.TrimSpace(filename)
	var builder strings.Builder
	for _, r := range filename {
		if r < 0x20 || r == 0x7f || r > 0x7e {
			builder.WriteByte('_')
			continue
		}
		switch r {
		case '\\', '/', '"', ';', ':':
			builder.WriteByte('_')
		default:
			builder.WriteRune(r)
		}
	}
	sanitized := strings.TrimSpace(builder.String())
	if sanitized == "" {
		return "request-log.log"
	}
	return sanitized
}

func sanitizeAttachmentFilenameStar(filename string) string {
	filename = strings.TrimSpace(filename)
	var builder strings.Builder
	for _, r := range filename {
		if r < 0x20 || r == 0x7f {
			builder.WriteByte('_')
			continue
		}
		switch r {
		case '\\', '/', '"', ';', ':':
			builder.WriteByte('_')
		default:
			builder.WriteRune(r)
		}
	}
	sanitized := strings.TrimSpace(builder.String())
	if sanitized == "" {
		return "request-log.log"
	}
	return sanitized
}

func requestLogAttachmentDisposition(filename string) string {
	original := strings.TrimSpace(filename)
	fallback := sanitizeAttachmentFilename(original)
	if original == "" {
		original = fallback
	}
	return `attachment; filename="` + fallback + `"; filename*=UTF-8''` + url.PathEscape(sanitizeAttachmentFilenameStar(original))
}

func usageEventExportCSVRecord(event usageEventExportPayload) []string {
	return []string{
		event.ID,
		event.Timestamp,
		event.APIKey,
		formatOptionalCSVText(&event.APIKeyAlias),
		event.CPAAPIKeyID,
		event.Source,
		event.SourceType,
		event.AuthIndex,
		strconv.FormatBool(event.IsIdentityDeleted),
		event.Model,
		event.ModelAlias,
		event.ResponseModel,
		event.ReasoningEffort,
		event.ServiceTier,
		formatOptionalCSVText(&event.EffectiveServiceTier),
		event.ResponseServiceTier,
		event.ExecutorType,
		formatOptionalCSVText(&event.Provider),
		event.Result,
		formatOptionalInt(event.StatusCode),
		formatOptionalBool(event.Stream),
		event.Endpoint,
		formatOptionalCSVText(&event.RequestID),
		formatOptionalCSVText(&event.ExecutionID),
		formatOptionalCSVText(&event.SessionID),
		formatOptionalInt64(event.TTFTMS),
		strconv.FormatInt(event.LatencyMS, 10),
		formatOptionalFloat64(event.SpeedTPS),
		formatOptionalCSVText(event.ClientIP),
		formatOptionalCSVText(event.XForwardedFor),
		formatOptionalCSVText(event.UserAgent),
		strconv.FormatInt(event.InputTokens, 10),
		strconv.FormatInt(event.OutputTokens, 10),
		strconv.FormatInt(event.ReasoningTokens, 10),
		strconv.FormatInt(event.CacheReadTokens, 10),
		strconv.FormatInt(event.CacheCreationTokens, 10),
		formatOptionalInt64(event.CacheCreationShortTokens),
		formatOptionalInt64(event.CacheCreationLongTokens),
		formatOptionalFloat64(event.CacheReadRate),
		strconv.FormatInt(event.TotalTokens, 10),
		strconv.FormatFloat(event.CostUSD, 'f', -1, 64),
	}
}

func formatOptionalInt64(value *int64) string {
	if value == nil {
		return ""
	}
	return strconv.FormatInt(*value, 10)
}

func formatOptionalInt(value *int) string {
	if value == nil {
		return ""
	}
	return strconv.Itoa(*value)
}

func formatOptionalBool(value *bool) string {
	if value == nil {
		return ""
	}
	return strconv.FormatBool(*value)
}

func formatOptionalCSVText(value *string) string {
	if value == nil {
		return ""
	}
	raw := *value
	candidate := strings.TrimLeft(raw, " \t\r\n")
	if candidate == "" {
		return raw
	}
	switch candidate[0] {
	case '=', '+', '-', '@':
		// CSV 引号不会阻止表格软件解析公式；前置单引号让外部请求元数据按字符串显示。
		return "'" + raw
	default:
		return raw
	}
}

func formatOptionalFloat64(value *float64) string {
	if value == nil {
		return ""
	}
	return strconv.FormatFloat(*value, 'f', -1, 64)
}

func usageEventAPIKeyLabel(apiGroupKey string, apiKeyInfos map[string]analysisAPIKeyInfo) string {
	apiKey := strings.TrimSpace(apiGroupKey)
	if apiKey == "" {
		return ""
	}
	return analysisAPIKeyLabel(apiKey, apiKeyInfos)
}

// usageEventExportAPIKey 导出始终输出脱敏后的密钥本身，与 api_key_alias 分列便于导回核验。
func usageEventExportAPIKey(apiGroupKey string, apiKeyInfos map[string]analysisAPIKeyInfo) string {
	apiKey := strings.TrimSpace(apiGroupKey)
	if apiKey == "" {
		return ""
	}
	if info, ok := apiKeyInfos[apiKey]; ok && info.MaskedKey != "" {
		return info.MaskedKey
	}
	return helper.RedactSensitiveValue(apiKey)
}

func usageEventAPIKeyAlias(apiGroupKey string, apiKeyInfos map[string]analysisAPIKeyInfo) string {
	apiKey := strings.TrimSpace(apiGroupKey)
	if apiKey == "" {
		return ""
	}
	if info, ok := apiKeyInfos[apiKey]; ok {
		return info.Alias
	}
	return ""
}

func usageEventCPAAPIKeyID(apiGroupKey string, apiKeyInfos map[string]analysisAPIKeyInfo) string {
	apiKey := strings.TrimSpace(apiGroupKey)
	if apiKey == "" {
		return ""
	}
	if info, ok := apiKeyInfos[apiKey]; ok {
		return info.ID
	}
	return ""
}

func usageEventPublicSource(row servicedto.UsageEventRecord, identity resolvedUsageIdentity, matched bool, maskAccountNames bool) (string, bool) {
	if matched {
		return identity.DisplayName, false
	}
	isDelete := strings.TrimSpace(row.AuthIndex) != ""
	switch strings.TrimSpace(row.AuthType) {
	case "apikey":
		return strings.TrimSpace(row.Provider), isDelete
	case "oauth":
		source := strings.TrimSpace(row.Source)
		if maskAccountNames {
			source = helper.MaskAccountName(source)
		}
		return source, isDelete
	default:
		return strings.TrimSpace(row.Provider), isDelete
	}
}

func loadUsageEventModelFilterOptions(c *gin.Context, usageProvider service.UsageProvider) ([]string, error) {
	if usageProvider == nil {
		return []string{}, nil
	}
	options, err := usageProvider.ListUsageEventFilterOptions(c.Request.Context(), servicedto.UsageFilter{})
	if err != nil {
		return nil, err
	}
	return options.Models, nil
}

func loadUsageEventSourceFilterOptions(c *gin.Context, usageIdentityProvider service.UsageIdentityProvider) ([]usageSourceFilterOption, error) {
	identities, err := loadUsageResolutionData(c, usageIdentityProvider)
	if err != nil {
		return nil, err
	}
	return buildUsageSourceFilterOptions(identities, false), nil
}

func loadScopedMaskedUsageEventSourceFilterOptions(
	c *gin.Context,
	usageProvider service.UsageProvider,
	usageIdentityProvider service.UsageIdentityProvider,
	cpaAPIKeyID int64,
) ([]usageSourceFilterOption, error) {
	sourceProvider, ok := usageProvider.(service.UsageEventSourceFilterProvider)
	if !ok || cpaAPIKeyID <= 0 {
		return []usageSourceFilterOption{}, nil
	}
	authIndexes, err := sourceProvider.ListUsageEventAuthIndexes(c.Request.Context(), servicedto.UsageFilter{
		APIKeyID: strconv.FormatInt(cpaAPIKeyID, 10),
	})
	if err != nil {
		return nil, err
	}
	if len(authIndexes) == 0 {
		return []usageSourceFilterOption{}, nil
	}
	allowed := make(map[string]struct{}, len(authIndexes))
	for _, authIndex := range authIndexes {
		if trimmed := strings.TrimSpace(authIndex); trimmed != "" {
			allowed[trimmed] = struct{}{}
		}
	}
	identities, err := loadUsageResolutionData(c, usageIdentityProvider)
	if err != nil {
		return nil, err
	}
	return buildScopedMaskedUsageSourceFilterOptions(identities, allowed), nil
}

// buildScopedMaskedUsageSourceFilterOptions 仅保留当前 API Key 事件中出现过的活跃身份，并脱敏展示名。
func buildScopedMaskedUsageSourceFilterOptions(identities []entities.UsageIdentity, allowedAuthIndexes map[string]struct{}) []usageSourceFilterOption {
	if len(identities) == 0 || len(allowedAuthIndexes) == 0 {
		return []usageSourceFilterOption{}
	}
	options := make([]usageSourceFilterOption, 0, len(allowedAuthIndexes))
	seen := make(map[string]struct{}, len(allowedAuthIndexes))
	for _, identity := range identities {
		if identity.IsDeleted {
			continue
		}
		if _, ok := allowedAuthIndexes[strings.TrimSpace(identity.Identity)]; !ok {
			continue
		}
		option, ok := usageSourceFilterOptionFromIdentity(identity, true)
		if !ok {
			continue
		}
		if _, exists := seen[option.Value]; exists {
			continue
		}
		seen[option.Value] = struct{}{}
		options = append(options, option)
	}
	return options
}

// Source 筛选项从活跃身份生成，避免把 usage_events.source 当成可选项暴露给页面。
func buildUsageSourceFilterOptions(identities []entities.UsageIdentity, maskAccountNames bool) []usageSourceFilterOption {
	if len(identities) == 0 {
		return []usageSourceFilterOption{}
	}
	options := make([]usageSourceFilterOption, 0, len(identities))
	seen := make(map[string]struct{}, len(identities))
	for _, identity := range identities {
		// Source 下拉只展示活跃且有流量的身份，避免已删除身份继续出现在筛选项里。
		if identity.IsDeleted || identity.TotalRequests == 0 {
			continue
		}
		option, ok := usageSourceFilterOptionFromIdentity(identity, maskAccountNames)
		if !ok {
			continue
		}
		if _, exists := seen[option.Value]; exists {
			continue
		}
		seen[option.Value] = struct{}{}
		options = append(options, option)
	}
	return options
}

func usageSourceFilterOptionFromIdentity(identity entities.UsageIdentity, maskAccountNames bool) (usageSourceFilterOption, bool) {
	switch identity.AuthType {
	case entities.UsageIdentityAuthTypeCredential, entities.UsageIdentityAuthTypeAIProvider:
		value := strings.TrimSpace(identity.Identity)
		if value == "" {
			return usageSourceFilterOption{}, false
		}
		displayName := helper.UsageIdentityDisplayName(identity)
		if maskAccountNames {
			displayName = helper.UsageIdentityMaskedDisplayName(identity)
		}
		return usageSourceFilterOption{Value: value, Label: displayName, DisplayName: displayName}, true
	default:
		return usageSourceFilterOption{}, false
	}
}
