package api

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/pricing"
	repodto "cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/service"
	servicedto "cpa-usage-keeper/internal/service/dto"
	"cpa-usage-keeper/internal/timeutil"
	"github.com/gin-gonic/gin"
)

const (
	liveBatchSize                  = 100
	liveReplayLimit                = 10000
	liveWriteTimeout               = 5 * time.Second
	liveHeartbeatInterval          = 15 * time.Second
	liveRetryInterval              = 2 * time.Second
	liveReplayTimeout              = 30 * time.Second
	liveGlobalConnections          = 64
	liveMaxCursorAge               = 5 * time.Minute
	liveMaxStreamLifetime          = 30 * time.Minute
	usageEventsLiveCursorVersion   = "v1"
	usageEventsLiveCursorMaxLength = 512
)

var errLiveBusy = errors.New("costs busy")

type usageEventsLiveRuntime struct {
	now               func() time.Time
	batchSize         int
	replayLimit       int
	heartbeatInterval time.Duration
	retryInterval     time.Duration
	maxStreamLifetime time.Duration
}

var defaultUsageEventsLiveRuntime = usageEventsLiveRuntime{
	now:               time.Now,
	batchSize:         liveBatchSize,
	replayLimit:       liveReplayLimit,
	heartbeatInterval: liveHeartbeatInterval,
	retryInterval:     liveRetryInterval,
	maxStreamLifetime: liveMaxStreamLifetime,
}

var usageEventsLiveRuntimeOverride atomic.Pointer[usageEventsLiveRuntime]

func currentUsageEventsLiveRuntime() usageEventsLiveRuntime {
	if override := usageEventsLiveRuntimeOverride.Load(); override != nil {
		return *override
	}
	return defaultUsageEventsLiveRuntime
}

// setUsageEventsLiveRuntimeForTest 仅供内部测试替换时钟和调度参数，不扩大生产导出接口。
func setUsageEventsLiveRuntimeForTest(now func() time.Time, batchSize, replayLimit int, heartbeatInterval, retryInterval, maxStreamLifetime time.Duration) func() {
	next := defaultUsageEventsLiveRuntime
	if now != nil {
		next.now = now
	}
	if batchSize > 0 {
		next.batchSize = batchSize
	}
	if replayLimit > 0 {
		next.replayLimit = replayLimit
	}
	if heartbeatInterval > 0 {
		next.heartbeatInterval = heartbeatInterval
	}
	if retryInterval > 0 {
		next.retryInterval = retryInterval
	}
	if maxStreamLifetime > 0 {
		next.maxStreamLifetime = maxStreamLifetime
	}
	previous := usageEventsLiveRuntimeOverride.Swap(&next)
	return func() {
		usageEventsLiveRuntimeOverride.Store(previous)
	}
}

type usageEventsLiveCursor struct {
	ID     int64
	Anchor time.Time
}

type usageEventsLiveBounds struct {
	RangeStart   string `json:"range_start"`
	RangeEnd     string `json:"range_end"`
	EndExclusive bool   `json:"end_exclusive"`
}

// usageEventsLiveCatchUpState 保存单轮追赶断点，遇 costs_busy 后从精确位置续扫且保留预算。
type usageEventsLiveCatchUpState struct {
	active       bool
	targetHigh   int64
	targetAnchor time.Time
	oldFilter    servicedto.UsageFilter
	targetFilter servicedto.UsageFilter
	advancedID   bool
	timePhase    bool
	timeDone     bool
	lastTime     *time.Time
	lastID       int64
	scanned      int
	started      time.Time
}

type usageEventsLiveSlots struct {
	mu    sync.Mutex
	total int
}

func (s *usageEventsLiveSlots) acquire() (func(), bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.total >= liveGlobalConnections {
		return nil, false
	}
	s.total++
	return func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.total--
	}, true
}

func liveBounds(filter servicedto.UsageFilter) usageEventsLiveBounds {
	return usageEventsLiveBounds{RangeStart: timeutil.FormatStorageTime(*filter.StartTime), RangeEnd: timeutil.FormatStorageTime(*filter.EndTime), EndExclusive: filter.EndExclusive}
}

// usageEventsLiveScopeHash 对 applyUsageEventsSourceFilter 之后的有效筛选维度计算确定性摘要。
// 非 custom 范围不写入随 now 滑动的起止时间，避免短时交接或续流时误判摘要不一致。
func usageEventsLiveScopeHash(filter servicedto.UsageFilter) string {
	hasher := sha256.New()
	writeField := func(name, value string) {
		_, _ = io.WriteString(hasher, name)
		_, _ = io.WriteString(hasher, "=")
		_, _ = io.WriteString(hasher, strconv.Itoa(len(value)))
		_, _ = io.WriteString(hasher, ":")
		_, _ = io.WriteString(hasher, value)
		_, _ = io.WriteString(hasher, ";")
	}
	rangeValue := strings.TrimSpace(filter.Range)
	writeField("range", rangeValue)
	if rangeValue == "custom" {
		writeField("custom_unit", strings.TrimSpace(filter.CustomUnit))
		if filter.StartTime != nil {
			writeField("start", timeutil.FormatStorageTime(*filter.StartTime))
		} else {
			writeField("start", "")
		}
		if filter.EndTime != nil {
			writeField("end", timeutil.FormatStorageTime(*filter.EndTime))
		} else {
			writeField("end", "")
		}
		writeField("end_exclusive", strconv.FormatBool(filter.EndExclusive))
	}
	writeField("model", strings.TrimSpace(filter.Model))
	writeField("auth_index", strings.TrimSpace(filter.AuthIndex))
	writeField("auth_type", strings.TrimSpace(filter.AuthType))
	writeField("result", strings.TrimSpace(filter.Result))
	writeField("api_key_id", strings.TrimSpace(filter.APIKeyID))
	sum := hasher.Sum(nil)
	return hex.EncodeToString(sum[:8])
}

func encodeUsageEventsLiveCursor(high int64, anchor time.Time, scopeHash string) string {
	payload := usageEventsLiveCursorVersion + "|" +
		strconv.FormatInt(high, 10) + "|" +
		timeutil.FormatStorageTime(anchor) + "|" +
		scopeHash
	return base64.RawURLEncoding.EncodeToString([]byte(payload))
}

func decodeUsageEventsLiveCursor(raw string, expectedScopeHash string) (usageEventsLiveCursor, error) {
	if raw == "" || len(raw) > usageEventsLiveCursorMaxLength {
		return usageEventsLiveCursor{}, fmt.Errorf("invalid live_cursor")
	}
	decoded, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return usageEventsLiveCursor{}, fmt.Errorf("invalid live_cursor")
	}
	parts := strings.Split(string(decoded), "|")
	if len(parts) != 4 || parts[0] != usageEventsLiveCursorVersion {
		return usageEventsLiveCursor{}, fmt.Errorf("invalid live_cursor")
	}
	high, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || high < 0 || strconv.FormatInt(high, 10) != parts[1] {
		return usageEventsLiveCursor{}, fmt.Errorf("invalid live_cursor")
	}
	anchor, err := time.Parse(time.RFC3339Nano, parts[2])
	if err != nil {
		return usageEventsLiveCursor{}, fmt.Errorf("invalid live_cursor")
	}
	if expectedScopeHash == "" || parts[3] != expectedScopeHash {
		return usageEventsLiveCursor{}, fmt.Errorf("live_cursor scope mismatch")
	}
	return usageEventsLiveCursor{
		ID:     high,
		Anchor: timeutil.NormalizeStorageTime(anchor),
	}, nil
}

// liveRangeChanged 检查自然日换日或滚动窗口在存储文本序上发生倒退（如 DST 秋季回拨）。
func liveRangeChanged(old, current servicedto.UsageFilter) bool {
	if old.StartTime == nil || old.EndTime == nil || current.StartTime == nil || current.EndTime == nil {
		return true
	}
	if (current.Range == "today" || current.Range == "yesterday") && !current.StartTime.Equal(*old.StartTime) {
		return true
	}
	if _, rolling := timeutil.ParseUsageRollingRange(current.Range); rolling {
		oldBounds, currentBounds := liveBounds(old), liveBounds(current)
		if currentBounds.RangeStart < oldBounds.RangeStart || currentBounds.RangeEnd < oldBounds.RangeEnd {
			return true
		}
	}
	return false
}

func liveFilter(c *gin.Context, anchor time.Time) (servicedto.UsageFilter, error) {
	filter, err := parseUsageFilterQuery(c.Request, anchor)
	if err != nil {
		return filter, err
	}
	if err = applyUsageEventsSourceFilter(&filter); err != nil {
		return filter, err
	}
	filter.CursorMode = true
	filter.CursorTimestamp = nil
	filter.CursorID = 0
	filter.Page = 1
	filter.Offset = 0
	return filter, nil
}

// liveSessionValid 不 Touch 会话，防止长连接自动延长或复活已撤销的管理员会话。
func liveSessionValid(c *gin.Context, handler *authHandler) bool {
	if handler == nil || !handler.config.Enabled {
		return true
	}
	value, ok := c.Get(authResolvedContextKey)
	resolved, valid := value.(resolvedSessionToken)
	if !ok || !valid || handler.sessions == nil {
		return false
	}
	session, valid := handler.sessions.Get(resolved.Token)
	return valid && session.Role == auth.RoleAdmin && sessionMatchesResolvedSource(session, resolved)
}

type usageEventsLiveRingResolver interface {
	LivePricingSnapshot() *pricing.Snapshot
	ResolveLiveAPIGroupKey(context.Context, string) (string, error)
}

type usageEventsLiveMetadataSnapshot struct {
	gen      uint64
	resolver usageIdentityResolver
	keyInfos map[string]analysisAPIKeyInfo
}

type usageEventsLiveMetadataFlight struct {
	gen      uint64
	done     chan struct{}
	snapshot usageEventsLiveMetadataSnapshot
	err      error
	waiters  int
	cancel   context.CancelFunc
}

// usageEventsLiveMetadataCache 在所有活跃 SSE 连接之间按提交代次共享身份与 API Key 展示映射，
// 并对同一代次的并发拉取做 singleflight 合并，同时支持单等待者取消与全等待者取消传播。
type usageEventsLiveMetadataCache struct {
	identities   service.UsageIdentityProvider
	keys         service.CPAAPIKeyProvider
	lifecycleCtx context.Context

	mu          sync.Mutex
	hasSnapshot bool
	snapshot    usageEventsLiveMetadataSnapshot
	flight      *usageEventsLiveMetadataFlight
}

func newUsageEventsLiveMetadataCache(identities service.UsageIdentityProvider, keys service.CPAAPIKeyProvider, lifecycleCtx context.Context) *usageEventsLiveMetadataCache {
	return &usageEventsLiveMetadataCache{
		identities:   identities,
		keys:         keys,
		lifecycleCtx: lifecycleCtx,
	}
}

func (c *usageEventsLiveMetadataCache) Load(ctx context.Context, gen uint64) (usageIdentityResolver, map[string]analysisAPIKeyInfo, error) {
	if c == nil || (c.identities == nil && c.keys == nil) {
		return usageIdentityResolver{}, nil, nil
	}
	if err := ctx.Err(); err != nil {
		return usageIdentityResolver{}, nil, err
	}

	c.mu.Lock()
	if c.hasSnapshot && c.snapshot.gen == gen {
		snap := c.snapshot
		c.mu.Unlock()
		return snap.resolver, snap.keyInfos, nil
	}
	flight := c.flight
	if flight != nil && flight.gen == gen {
		flight.waiters++
		c.mu.Unlock()
	} else {
		baseCtx := context.Background()
		if c.lifecycleCtx != nil {
			baseCtx = c.lifecycleCtx
		}
		fetchCtx, fetchCancel := context.WithTimeout(baseCtx, liveWriteTimeout)
		flight = &usageEventsLiveMetadataFlight{
			gen:     gen,
			done:    make(chan struct{}),
			waiters: 1,
			cancel:  fetchCancel,
		}
		c.flight = flight
		c.mu.Unlock()

		go func(f *usageEventsLiveMetadataFlight, fCtx context.Context, fCancel context.CancelFunc) {
			defer fCancel()
			snap, err := c.fetch(fCtx, f.gen)
			f.snapshot = snap
			f.err = err
			c.mu.Lock()
			if err == nil && (!c.hasSnapshot || f.gen >= c.snapshot.gen) {
				c.snapshot = snap
				c.hasSnapshot = true
			}
			if c.flight == f {
				c.flight = nil
			}
			c.mu.Unlock()
			close(f.done)
		}(flight, fetchCtx, fetchCancel)
	}

	select {
	case <-flight.done:
		if flight.err != nil {
			return usageIdentityResolver{}, nil, flight.err
		}
		return flight.snapshot.resolver, flight.snapshot.keyInfos, nil
	case <-ctx.Done():
		c.mu.Lock()
		flight.waiters--
		if flight.waiters == 0 {
			if c.flight == flight {
				c.flight = nil
			}
			flight.cancel()
		}
		c.mu.Unlock()
		return usageIdentityResolver{}, nil, ctx.Err()
	}
}

func (c *usageEventsLiveMetadataCache) fetch(ctx context.Context, gen uint64) (usageEventsLiveMetadataSnapshot, error) {
	resolver, err := loadUsageIdentityResolver(ctx, c.identities)
	if err != nil {
		return usageEventsLiveMetadataSnapshot{}, fmt.Errorf("load usage resolution data: %w", err)
	}
	var keyInfos map[string]analysisAPIKeyInfo
	if c.keys != nil {
		keys, err := c.keys.ListCPAAPIKeys(ctx)
		if err != nil {
			return usageEventsLiveMetadataSnapshot{}, fmt.Errorf("list api key options: %w", err)
		}
		keyInfos = make(map[string]analysisAPIKeyInfo, len(keys))
		for _, key := range keys {
			keyInfos[key.APIKey] = analysisAPIKeyInfo{ID: strconv.FormatInt(key.ID, 10), Label: helper.CPAAPIKeyDisplayName(key)}
		}
	}
	return usageEventsLiveMetadataSnapshot{
		gen:      gen,
		resolver: resolver,
		keyInfos: keyInfos,
	}, nil
}

func registerUsageEventsLiveRoute(router gin.IRoutes, usage service.UsageProvider, identities service.UsageIdentityProvider, keys service.CPAAPIKeyProvider, notifier *service.UsageEventsNotifier, gate *service.CostReadGate, handler *authHandler, lifecycleCtx context.Context) {
	slots := &usageEventsLiveSlots{}
	metadataCache := newUsageEventsLiveMetadataCache(identities, keys, lifecycleCtx)
	router.GET("/usage/events/live", func(c *gin.Context) {
		if lifecycleCtx != nil {
			// 仅长连接跟随应用取消；客户端断开仍通过原请求 context 传播。
			ctx, cancel := context.WithCancel(c.Request.Context())
			stop := context.AfterFunc(lifecycleCtx, cancel)
			defer func() { stop(); cancel() }()
			c.Request = c.Request.WithContext(ctx)
		}
		provider, ok := usage.(service.UsageEventsLiveProvider)
		if !ok || notifier == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": "live_unavailable"})
			return
		}
		rt := currentUsageEventsLiveRuntime()
		now := timeutil.NormalizeStorageTime(rt.now())
		filter, err := liveFilter(c, now)
		if err != nil {
			writeUsageFilterParseError(c, err)
			return
		}
		if filter.StartTime == nil || filter.EndTime == nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "usage range is required"})
			return
		}
		scopeHash := usageEventsLiveScopeHash(filter)
		rawCursors, hasLiveCursor := c.Request.URL.Query()["live_cursor"]
		var cursor usageEventsLiveCursor
		if hasLiveCursor {
			// 占槽前先完成游标静态校验与摘要匹配，拒绝非法请求占用并发连接槽位。
			if len(rawCursors) != 1 {
				c.JSON(http.StatusBadRequest, gin.H{"error": "invalid live_cursor"})
				return
			}
			cursor, err = decodeUsageEventsLiveCursor(rawCursors[0], scopeHash)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
		}
		releaseSlot, ok := slots.acquire()
		if !ok {
			c.Header("Retry-After", "5")
			c.JSON(http.StatusTooManyRequests, gin.H{"code": "live_capacity"})
			return
		}
		defer releaseSlot()
		// 先订阅再读取上界或发首帧；连接优先消费已提交环形缓冲，缺口无缝回退数据库。
		wake, unsubscribe := notifier.Subscribe()
		defer unsubscribe()
		ringResolver, _ := provider.(usageEventsLiveRingResolver)
		stream := &usageEventsLiveStream{
			c:             c,
			provider:      provider,
			ringResolver:  ringResolver,
			notifier:      notifier,
			metadataCache: metadataCache,
			gate:          gate,
			auth:          handler,
			scopeHash:     scopeHash,
			incremental:   hasLiveCursor,
			rt:            rt,
		}
		if hasLiveCursor {
			if cursor.Anchor.After(now) || now.Sub(cursor.Anchor) > liveMaxCursorAge {
				stream.open()
				_ = stream.send("reset", gin.H{"code": "stale_cursor"})
				return
			}
			old, oldErr := liveFilter(c, cursor.Anchor)
			if oldErr != nil || liveRangeChanged(old, filter) {
				stream.open()
				_ = stream.send("reset", gin.H{"code": "range_changed"})
				return
			}
			// 增量流在任何追赶查库前立即发送并 Flush ready 握手帧。
			stream.open()
			if err := stream.send("ready", liveBounds(old)); err != nil {
				return
			}
			stream.run(cursor, wake)
			return
		}
		cursor = usageEventsLiveCursor{Anchor: now}
		err = stream.batch(func(ctx context.Context) error {
			page, high, err := provider.LiveSnapshot(ctx, filter)
			if err != nil {
				return err
			}
			cursor.ID = high
			events, err := stream.buildEvents(ctx, page.Events)
			if err != nil {
				return err
			}
			next := ""
			if page.HasMore && len(page.Events) > 0 {
				last := page.Events[len(page.Events)-1]
				next = encodeUsageEventsCursor(last.Timestamp, last.ID)
			}
			bounds := liveBounds(filter)
			stream.open()
			return stream.send("snapshot", gin.H{
				"events": events, "total_count": page.TotalCount,
				"page": page.Page, "page_size": page.PageSize, "total_pages": page.TotalPages,
				"next_cursor": next, "has_more": page.HasMore, "range_start": bounds.RangeStart,
				"range_end": bounds.RangeEnd, "end_exclusive": bounds.EndExclusive, "snapshot_at": timeutil.FormatStorageTime(now),
			})
		})
		if err != nil {
			if errors.Is(err, errLiveBusy) {
				c.JSON(http.StatusServiceUnavailable, gin.H{"code": "costs_busy", "message": "Cost statistics are being updated. Please try again shortly."})
			} else if !c.Writer.Written() {
				writeInternalError(c, "load live usage snapshot failed", err)
			}
			return
		}
		stream.run(cursor, wake)
	})
}

type usageEventsLiveStream struct {
	c             *gin.Context
	provider      service.UsageEventsLiveProvider
	ringResolver  usageEventsLiveRingResolver
	notifier      *service.UsageEventsNotifier
	metadataCache *usageEventsLiveMetadataCache
	gate          *service.CostReadGate
	auth          *authHandler
	scopeHash     string
	incremental   bool
	rt            usageEventsLiveRuntime
}

// 每批非空事件按当前提交代次复用共享展示映射，避免多连接与多批次重复全表扫描身份与 API Key。
func (s *usageEventsLiveStream) buildEvents(ctx context.Context, rows []servicedto.UsageEventRecord) ([]usageEventPayload, error) {
	if len(rows) == 0 {
		return []usageEventPayload{}, nil
	}
	gen := s.notifier.CommitGeneration()
	resolver, keyInfos, err := s.metadataCache.Load(ctx, gen)
	if err != nil {
		return nil, err
	}
	return buildUsageEventsPayload(rows, resolver, keyInfos), nil
}

// readIDBatch 优先从已提交事件环形缓冲直接服务连续 ID 批次，任意缺口无缝回退数据库查询。
func (s *usageEventsLiveStream) readIDBatch(ctx context.Context, filter servicedto.UsageFilter, after, upperHigh int64, limit int) ([]servicedto.UsageEventRecord, int64, int, error) {
	if s.notifier != nil && s.ringResolver != nil && s.notifier.CoversIDRange(after, upperHigh, limit) {
		apiGroupKey := ""
		if strings.TrimSpace(filter.APIKeyID) != "" {
			var err error
			apiGroupKey, err = s.ringResolver.ResolveLiveAPIGroupKey(ctx, filter.APIKeyID)
			if err != nil {
				return nil, after, 0, err
			}
		}
		query := repodto.UsageQueryFilter{
			Range:        filter.Range,
			CustomUnit:   filter.CustomUnit,
			StartTime:    filter.StartTime,
			EndTime:      filter.EndTime,
			EndExclusive: filter.EndExclusive,
			Model:        filter.Model,
			AuthIndex:    filter.AuthIndex,
			AuthType:     filter.AuthType,
			APIGroupKey:  apiGroupKey,
			Result:       filter.Result,
		}
		if rows, next, count, ok := s.notifier.ReadIDBatch(query, after, upperHigh, limit, s.ringResolver.LivePricingSnapshot()); ok {
			return rows, next, count, nil
		}
	}
	return s.provider.LiveIDBatch(ctx, filter, after, upperHigh, limit)
}

func (s *usageEventsLiveStream) open() {
	s.c.Header("Content-Type", "text/event-stream; charset=utf-8")
	s.c.Header("Cache-Control", "no-cache, no-transform")
	s.c.Header("X-Accel-Buffering", "no")
}

func (s *usageEventsLiveStream) send(event string, payload any) error {
	if !liveSessionValid(s.c, s.auth) {
		return context.Canceled
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	controller := http.NewResponseController(s.c.Writer)
	if err := controller.SetWriteDeadline(time.Now().Add(liveWriteTimeout)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return err
	}
	defer controller.SetWriteDeadline(time.Time{})
	if _, err = fmt.Fprintf(s.c.Writer, "event: %s\ndata: %s\n\n", event, data); err != nil {
		return err
	}
	return controller.Flush()
}

// batch 的许可覆盖查询、编码和限时写入，不能延续到心跳或通知等待。
func (s *usageEventsLiveStream) batch(fn func(context.Context) error) error {
	if !liveSessionValid(s.c, s.auth) {
		return context.Canceled
	}
	release, ok := s.gate.Acquire()
	if !ok {
		return errLiveBusy
	}
	defer release()
	ctx, cancel := context.WithTimeout(s.c.Request.Context(), liveWriteTimeout)
	defer cancel()
	return fn(ctx)
}

func (s *usageEventsLiveStream) run(cursor usageEventsLiveCursor, wake <-chan struct{}) {
	heartbeat := time.NewTicker(s.rt.heartbeatInterval)
	defer heartbeat.Stop()
	retry := time.NewTicker(s.rt.retryInterval)
	defer retry.Stop()
	var lifetimeChannel <-chan time.Time
	if s.incremental && s.rt.maxStreamLifetime > 0 {
		lifetime := time.NewTimer(s.rt.maxStreamLifetime)
		defer lifetime.Stop()
		lifetimeChannel = lifetime.C
	}
	busy := false
	var catchUp usageEventsLiveCatchUpState
	lastAnchorRefresh := cursor.Anchor
	for {
		if lifetimeChannel != nil && !catchUp.active {
			select {
			case <-lifetimeChannel:
				return
			default:
			}
		}
		if !catchUp.active {
			// 仅在即将重查 LiveHighID 的新轮次开始前排空唤醒；续扫旧 targetHigh 期间保留 wake，
			// 防止 costs_busy 期间提交的 ID > H1 新事件丢失实时推送。
			select {
			case <-wake:
			default:
			}
		}
		err := s.catchUp(&cursor, &catchUp, &lastAnchorRefresh)
		if err != nil {
			if !errors.Is(err, errLiveBusy) {
				return
			}
			if !busy {
				if s.send("busy", gin.H{"code": "costs_busy", "retry_ms": 2000}) != nil {
					return
				}
				busy = true
			}
		} else {
			if busy {
				now := timeutil.NormalizeStorageTime(s.rt.now())
				filter, filterErr := liveFilter(s.c, now)
				old, oldErr := liveFilter(s.c, cursor.Anchor)
				if filterErr != nil || oldErr != nil || liveRangeChanged(old, filter) {
					_ = s.send("reset", gin.H{"code": "range_changed"})
					return
				}
				bounds := liveBounds(filter)
				// busy 恢复补发不含 total_count 的即时心跳，避免客户端提前清零稳定退避。
				if s.send("heartbeat", gin.H{
					"range_start":   bounds.RangeStart,
					"range_end":     bounds.RangeEnd,
					"end_exclusive": bounds.EndExclusive,
					"busy":          false,
				}) != nil {
					return
				}
			}
			busy = false
		}
		var retryChannel <-chan time.Time
		var wakeChannel <-chan struct{} = wake
		if busy {
			retryChannel = retry.C
			wakeChannel = nil
		}
		select {
		case <-s.c.Request.Context().Done():
			return
		case <-lifetimeChannel:
			return
		case <-wakeChannel:
		case <-retryChannel:
		case <-heartbeat.C:
			now := timeutil.NormalizeStorageTime(s.rt.now())
			filter, err := liveFilter(s.c, now)
			if err != nil {
				_ = s.send("reset", gin.H{"code": "range_changed"})
				return
			}
			// 心跳查总数前先拦截换日与边界文本序倒退，防止把新一天计数发给旧表。
			old, oldErr := liveFilter(s.c, cursor.Anchor)
			if oldErr != nil || liveRangeChanged(old, filter) {
				_ = s.send("reset", gin.H{"code": "range_changed"})
				return
			}
			bounds := liveBounds(filter)
			payload := gin.H{
				"range_start":   bounds.RangeStart,
				"range_end":     bounds.RangeEnd,
				"end_exclusive": bounds.EndExclusive,
				"busy":          busy,
			}
			// 总数只在既有心跳节奏下查询，许可不跨越下一次通知等待。
			err = s.batch(func(ctx context.Context) error {
				total, countErr := s.provider.LiveCount(ctx, filter)
				if countErr != nil {
					return countErr
				}
				payload["total_count"] = total
				return s.send("heartbeat", payload)
			})
			if errors.Is(err, errLiveBusy) {
				payload["busy"] = true
				err = s.send("heartbeat", payload)
			}
			if err != nil {
				return
			}
		}
	}
}

func (s *usageEventsLiveStream) catchUp(cursor *usageEventsLiveCursor, state *usageEventsLiveCatchUpState, lastAnchorRefresh *time.Time) error {
	if !state.active {
		started := s.rt.now()
		now := timeutil.NormalizeStorageTime(started)
		current, err := liveFilter(s.c, now)
		if err != nil {
			_ = s.send("reset", gin.H{"code": "range_changed"})
			return err
		}
		old, err := liveFilter(s.c, cursor.Anchor)
		if err != nil {
			_ = s.send("reset", gin.H{"code": "range_changed"})
			return err
		}
		if liveRangeChanged(old, current) {
			_ = s.send("reset", gin.H{"code": "range_changed"})
			return context.Canceled
		}
		var high int64
		if err = s.batch(func(ctx context.Context) error {
			var e error
			high, e = s.provider.LiveHighID(ctx)
			return e
		}); err != nil {
			return err
		}
		if cursor.ID > high {
			_ = s.send("reset", gin.H{"code": "invalid_cursor"})
			return context.Canceled
		}
		*state = usageEventsLiveCatchUpState{
			active:       true,
			targetHigh:   high,
			targetAnchor: now,
			oldFilter:    old,
			targetFilter: current,
			started:      started,
		}
	}

	// 阶段 1：在固定上界 H1 内按旧窗口 W0 顺序补齐新增 ID，每批确认后只推进 ID、不提前推进锚点。
	for !state.timePhase && cursor.ID < state.targetHigh {
		if state.scanned >= s.rt.replayLimit || s.rt.now().Sub(state.started) > liveReplayTimeout {
			_ = s.send("reset", gin.H{"code": "replay_limit"})
			return context.Canceled
		}
		var targetMissing bool
		err := s.batch(func(ctx context.Context) error {
			rows, next, count, e := s.readIDBatch(ctx, state.oldFilter, cursor.ID, state.targetHigh, s.rt.batchSize)
			if e != nil {
				return e
			}
			if count == 0 {
				targetMissing = true
				return context.Canceled
			}
			state.scanned += count
			nextCursor := *cursor
			nextCursor.ID = next
			bounds := liveBounds(state.oldFilter)
			payload := gin.H{
				"range_start":   bounds.RangeStart,
				"range_end":     bounds.RangeEnd,
				"end_exclusive": bounds.EndExclusive,
				"live_cursor":   encodeUsageEventsLiveCursor(nextCursor.ID, nextCursor.Anchor, s.scopeHash),
			}
			kind := "checkpoint"
			if len(rows) > 0 {
				events, buildErr := s.buildEvents(ctx, rows)
				if buildErr != nil {
					return buildErr
				}
				kind = "append"
				payload["events"] = events
			}
			if e = s.send(kind, payload); e != nil {
				return e
			}
			*cursor = nextCursor
			state.advancedID = true
			return nil
		})
		if targetMissing {
			_ = s.send("reset", gin.H{"code": "invalid_cursor"})
			return context.Canceled
		}
		if err != nil {
			return err
		}
	}

	// 阶段 2：滚动范围右移时补查已存在但此前位于未来的事件；直到整个窄窗完成才确认新锚点。
	_, rolling := timeutil.ParseUsageRollingRange(state.targetFilter.Range)
	if rolling && state.targetFilter.EndTime.After(*state.oldFilter.EndTime) {
		state.timePhase = true
		for !state.timeDone {
			if state.scanned >= s.rt.replayLimit || s.rt.now().Sub(state.started) > liveReplayTimeout {
				_ = s.send("reset", gin.H{"code": "replay_limit"})
				return context.Canceled
			}
			var count int
			err := s.batch(func(ctx context.Context) error {
				rows, nextTime, nextID, readCount, e := s.provider.LiveTimeBatch(
					ctx, state.targetFilter, state.targetHigh,
					*state.oldFilter.EndTime, *state.targetFilter.EndTime,
					state.lastTime, state.lastID, s.rt.batchSize,
				)
				if e != nil {
					return e
				}
				count = readCount
				state.scanned += count
				if len(rows) > 0 {
					events, buildErr := s.buildEvents(ctx, rows)
					if buildErr != nil {
						return buildErr
					}
					bounds := liveBounds(state.targetFilter)
					// 中间时间批省略 live_cursor，避免未扫完窄窗前提前确认新锚点。
					if e = s.send("append", gin.H{
						"events":        events,
						"range_start":   bounds.RangeStart,
						"range_end":     bounds.RangeEnd,
						"end_exclusive": bounds.EndExclusive,
					}); e != nil {
						return e
					}
				}
				state.lastTime, state.lastID = nextTime, nextID
				return nil
			})
			if err != nil {
				return err
			}
			if count < s.rt.batchSize {
				state.timeDone = true
			}
		}
		next := usageEventsLiveCursor{ID: state.targetHigh, Anchor: state.targetAnchor}
		bounds := liveBounds(state.targetFilter)
		if err := s.send("checkpoint", gin.H{
			"range_start":   bounds.RangeStart,
			"range_end":     bounds.RangeEnd,
			"end_exclusive": bounds.EndExclusive,
			"live_cursor":   encodeUsageEventsLiveCursor(next.ID, next.Anchor, s.scopeHash),
		}); err != nil {
			return err
		}
		*cursor = next
		*lastAnchorRefresh = state.targetAnchor
		*state = usageEventsLiveCatchUpState{}
		return nil
	}

	// 非滚动固定窗口在推进过 ID 或满一个心跳周期后发送 checkpoint 续期锚点，避免长开 5m 后重连误判过期。
	if !rolling && cursor.ID == state.targetHigh && state.targetAnchor.After(cursor.Anchor) &&
		(state.advancedID || state.targetAnchor.Sub(*lastAnchorRefresh) >= s.rt.heartbeatInterval) {
		next := usageEventsLiveCursor{ID: state.targetHigh, Anchor: state.targetAnchor}
		bounds := liveBounds(state.targetFilter)
		if err := s.send("checkpoint", gin.H{
			"range_start":   bounds.RangeStart,
			"range_end":     bounds.RangeEnd,
			"end_exclusive": bounds.EndExclusive,
			"live_cursor":   encodeUsageEventsLiveCursor(next.ID, next.Anchor, s.scopeHash),
		}); err != nil {
			return err
		}
		*cursor = next
		*lastAnchorRefresh = state.targetAnchor
	}
	*state = usageEventsLiveCatchUpState{}
	return nil
}
