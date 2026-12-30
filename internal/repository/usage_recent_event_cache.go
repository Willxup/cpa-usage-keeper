package repository

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/timeutil"
	"gorm.io/gorm"
)

const (
	// 默认保留 70 分钟，覆盖 realtime 最大 60 分钟窗口和 Overview 当前右边界补偿余量。
	usageRecentEventCacheDefaultWindow = 70 * time.Minute
	// 队列按写入批次计数，100 个槽位可承接短时突发，又避免无界缓存批次拖垮内存。
	usageRecentEventCacheDefaultQueueSize = 100
	// 默认硬上限 25 万条（约 25-35 MiB）；超高突发溢出时主动禁用事件缓存读回退 DB，健康桶继续工作。
	usageRecentEventCacheDefaultMaxEvents = 250000
	// 头指针前移超过此阈值且占总长度一半以上时压缩底层数组，兼顾摊还 O(1) 剪枝与内存及时回收。
	usageRecentEventCacheCompactMinHead = 1024
	// 启动和费用重载共用投影。历史可空列沿用 GORM 零值，TTFT 和费用保留缺失语义。
	recentEventColumns = `COALESCE(api_group_key, ''), COALESCE(provider, ''), COALESCE(auth_type, ''),
		COALESCE(model, ''), COALESCE(model_alias, ''), timestamp, COALESCE(source, ''), COALESCE(auth_index, ''),
		COALESCE(failed, 0), generate, COALESCE(latency_ms, 0), ttft_ms,
		COALESCE(input_tokens, 0), COALESCE(output_tokens, 0), COALESCE(reasoning_tokens, 0),
		COALESCE(cached_tokens, 0), cache_read_tokens, cache_creation_tokens, COALESCE(total_tokens, 0),
		cost_usd, cost_available`
)

// RecentUsageIdentityKind 是最近事件缓存里的身份 fallback 类型。
type RecentUsageIdentityKind uint8

const (
	// RecentUsageIdentityUnknown 表示缓存事件没有可用于 current usage 的身份 fallback。
	RecentUsageIdentityUnknown RecentUsageIdentityKind = iota
	// RecentUsageIdentityCredential 表示 auth_type=oauth，fallback label 使用 source。
	RecentUsageIdentityCredential
	// RecentUsageIdentityAIProvider 表示 auth_type=apikey，fallback label 使用 provider。
	RecentUsageIdentityAIProvider
)

const (
	compactEventFlagFailed uint8 = 1 << iota
	compactEventFlagGenerate
	compactEventFlagHasTTFT
	compactEventFlagHasCostUSD
	compactEventFlagHasCostAvailable
	compactEventFlagCostAvailable
)

// RecentUsageEvent 是 Overview 边界补偿和 realtime 共用的最近事件最小投影。
type RecentUsageEvent struct {
	// Timestamp 是事件时间，所有入缓存路径都会先归一化到项目配置时区。
	Timestamp time.Time
	// APIGroupKey 保留 Overview / KeyOverview 的 API Key 作用域过滤条件。
	APIGroupKey string
	// Model 用于 realtime 当前模型占比及维度分组；费用直接使用事件已存金额。
	Model string
	// ModelAlias 保留 CPA 上报的请求来源别名，供现有维度筛选和展示使用。
	ModelAlias string
	// AuthIndex 用于关联 usage_identities，找不到身份时才使用 fallback。
	AuthIndex string
	// IdentityFallbackKind 记录 fallback 应落到 Credential 还是 AI Provider。
	IdentityFallbackKind RecentUsageIdentityKind
	// IdentityFallbackLabel 保存 source/provider 展示名，避免 realtime 再读 usage_events。
	IdentityFallbackLabel string
	// Failed 保留请求成功状态，realtime 请求水平统计需要成功和失败总量。
	Failed bool
	// Generate 标记请求是否要求实际生成；非生成请求不参与延迟散点。
	Generate bool
	// LatencyMS 保留总耗时，与 TTFT 配成实时散点。
	LatencyMS int64
	// TTFTMS 保留可空首 token 延迟样本，用指针区分缺失和 0。
	TTFTMS *int64
	// InputTokens 以下 token 字段覆盖 Overview 边界补偿和所有 realtime token 指标。
	InputTokens         int64
	OutputTokens        int64
	ReasoningTokens     int64
	CachedTokens        int64
	CacheReadTokens     int64
	CacheCreationTokens int64
	TotalTokens         int64
	// nil 表示历史费用尚未回填；明确的零金额和缺价 false 必须保留。
	CostUSD       *float64
	CostAvailable *bool
}

// compactRecentUsageEvent 在缓存内部以无指针值类型保存事件，避免每条事件额外分配 3 个堆指针（TTFT/CostUSD/CostAvailable）。
type compactRecentUsageEvent struct {
	timestamp             time.Time
	apiGroupKey           string
	model                 string
	modelAlias            string
	authIndex             string
	identityFallbackLabel string
	latencyMS             int64
	ttftMS                int64
	inputTokens           int64
	outputTokens          int64
	reasoningTokens       int64
	cachedTokens          int64
	cacheReadTokens       int64
	cacheCreationTokens   int64
	totalTokens           int64
	costUSD               float64
	identityFallbackKind  RecentUsageIdentityKind
	flags                 uint8
}

// recentUsageAppendItem 是 TryAppend 提前投影后的轻量批次条目，避免队列里克隆完整 entities.UsageEvent。
type recentUsageAppendItem struct {
	event      compactRecentUsageEvent
	healthAuth string
	healthIdx  string
}

func (e compactRecentUsageEvent) toPublic() RecentUsageEvent {
	out := RecentUsageEvent{
		Timestamp:             e.timestamp,
		APIGroupKey:           e.apiGroupKey,
		Model:                 e.model,
		ModelAlias:            e.modelAlias,
		AuthIndex:             e.authIndex,
		IdentityFallbackKind:  e.identityFallbackKind,
		IdentityFallbackLabel: e.identityFallbackLabel,
		Failed:                e.flags&compactEventFlagFailed != 0,
		Generate:              e.flags&compactEventFlagGenerate != 0,
		LatencyMS:             e.latencyMS,
		InputTokens:           e.inputTokens,
		OutputTokens:          e.outputTokens,
		ReasoningTokens:       e.reasoningTokens,
		CachedTokens:          e.cachedTokens,
		CacheReadTokens:       e.cacheReadTokens,
		CacheCreationTokens:   e.cacheCreationTokens,
		TotalTokens:           e.totalTokens,
	}
	if e.flags&compactEventFlagHasTTFT != 0 {
		v := e.ttftMS
		out.TTFTMS = &v
	}
	if e.flags&compactEventFlagHasCostUSD != 0 {
		v := e.costUSD
		out.CostUSD = &v
	}
	if e.flags&compactEventFlagHasCostAvailable != 0 {
		v := e.flags&compactEventFlagCostAvailable != 0
		out.CostAvailable = &v
	}
	return out
}

// UsageRecentEventCacheOptions 控制最近事件缓存的时钟、窗口、容量上限和投递队列大小。
type UsageRecentEventCacheOptions struct {
	// Now 允许测试固定时钟；生产默认 time.Now 并统一走 timeutil.NormalizeStorageTime。
	Now func() time.Time
	// Window 控制缓存保留时长；为空时使用 70 分钟默认值。
	Window time.Duration
	// QueueSize 控制异步投递缓冲；为空时使用小队列默认值。
	QueueSize int
	// MaxEvents 控制内存中保留的最近事件硬上限；<=0 时使用默认 250000。
	MaxEvents int
}

// UsageRecentEventCache 保存最近窗口内 usage_events 的最小投影。
type UsageRecentEventCache struct {
	// mu 保护 events 和字符串池；读路径可并发，追加/剪枝独占。
	mu sync.RWMutex
	// events 以头指针 + 紧凑值类型保存最近 usage event 投影，配合惰性压缩实现摊还 O(1) 剪枝。
	events       []compactRecentUsageEvent
	eventHead    int
	maxEventTime time.Time
	outOfOrder   bool
	// maxEvents 为内存中允许保留的最大事件数；超过时主动降级事件读回退 DB，保护内存有界。
	maxEvents int
	// eventReadsValid 为 false 时费用事件读路径回退 DB，健康桶和追加仍照常工作。
	eventReadsValid bool
	// pool 复用重复的 model/api/auth 字符串，降低 10w 级事件缓存内存。
	pool recentUsageStringPool
	// credentialHealth 保存 Credentials / AI Provider 最近 5h 的成功/失败 10 分钟桶。
	credentialHealth credentialHealthCache
	// window 是缓存保留时长，只在创建时确定。
	window time.Duration
	// now 只用于启动加载和剪枝，不参与 Overview 边界是否 fallback 的判断。
	now func() time.Time

	// appendCh 接收事务提交后的非阻塞紧凑投影投递，不再克隆完整 entities.UsageEvent。
	appendCh chan []recentUsageAppendItem
	// appendSlots 在复制事件前预留队列槽位，队列满时直接丢弃，避免满队列还复制整批事件。
	appendSlots chan struct{}
	// appendStateMu 保护成功投递和完成处理的批次水位，以及等待排空的通知通道。
	appendStateMu    sync.Mutex
	acceptedAppends  uint64
	completedAppends uint64
	appendProgressCh chan struct{}
	// stopCh 通知 worker 退出。
	stopCh chan struct{}
	// doneCh 在 worker 完全退出后关闭，Close 用它等待资源释放。
	doneCh chan struct{}
	// closeOnce 保证 stopCh 只关闭一次，避免并发 Close 重复 close channel。
	closeOnce sync.Once
}

type recentUsageStringPool struct {
	// values 以字符串内容为 key，保存当前缓存窗口内仍被引用的唯一字符串。
	values map[string]*recentUsageInternedString
}

type recentUsageInternedString struct {
	// value 是 strings.Clone 后由池持有的稳定字符串。
	value string
	// refs 记录当前缓存事件里还有多少字段引用该字符串。
	refs int
}

// NewUsageRecentEventCache 用单次流式扫描同时水合最近 5h 健康桶与最近窗口事件投影，并启动异步增量 worker。
func NewUsageRecentEventCache(db *gorm.DB, opts UsageRecentEventCacheOptions) (*UsageRecentEventCache, error) {
	// 先创建空缓存和 worker；如果后续初始化失败，会 Close 掉避免 goroutine 泄漏。
	cache := newEmptyUsageRecentEventCache(opts)
	// DB 不存在属于缓存创建失败，上层可以选择不注入缓存并走 DB 旧路径。
	if db == nil {
		cache.Close()
		return nil, fmt.Errorf("database is nil")
	}
	// 启动加载基于缓存自己的时钟，合并健康图 5h 与事件窗口为一次范围扫描，避免重复扫表和 GORM ScanRows 反射。
	now := timeutil.NormalizeStorageTime(cache.now())
	eventStart := now.Add(-cache.window)
	healthStart := now.Add(-credentialHealthWindow)
	if err := cache.hydrateStartupSinglePass(context.Background(), db, eventStart, healthStart, now); err != nil {
		cache.Close()
		return nil, err
	}
	return cache, nil
}

// hydrateStartupSinglePass 一次流式扫描 [min(healthStart, eventStart), +inf) 并直接 rows.Scan 填充健康桶与最近事件缓存。
func (c *UsageRecentEventCache) hydrateStartupSinglePass(ctx context.Context, db *gorm.DB, eventStart, healthStart, now time.Time) error {
	scanStart := healthStart
	if eventStart.Before(scanStart) {
		scanStart = eventStart
	}
	scanRead := usageEventTimeReadSince(scanStart, now)
	eventRead := usageEventTimeReadSince(eventStart, now)
	healthRead := usageEventTimeReadSince(healthStart, now)

	rows, err := scanRead.query(db.WithContext(ctx).Model(&entities.UsageEvent{})).
		Select(recentEventColumns).
		Order("timestamp asc, id asc").
		Rows()
	if err != nil {
		return fmt.Errorf("load usage recent event cache rows: %w", err)
	}
	defer rows.Close()

	healthBatch := make([]credentialHealthLoadRow, 0, credentialHealthStartupBatchSize)
	eventBatch := make([]compactRecentUsageEvent, 0, 1024)
	flushBatches := func() {
		if len(healthBatch) == 0 && len(eventBatch) == 0 {
			return
		}
		c.mu.Lock()
		if len(healthBatch) > 0 {
			c.appendCredentialHealthRowsLocked(healthBatch)
		}
		if len(eventBatch) > 0 {
			c.appendCompactEventsLocked(eventBatch)
		}
		c.mu.Unlock()
		healthBatch = healthBatch[:0]
		eventBatch = eventBatch[:0]
	}

	for rows.Next() {
		scanned, authType, authIndex, err := scanRecentCacheStartupRow(rows)
		if err != nil {
			return fmt.Errorf("scan usage recent event cache row: %w", err)
		}
		if healthRead.contains(scanned.timestamp) {
			healthBatch = append(healthBatch, credentialHealthLoadRow{
				AuthType:        authType,
				AuthIndex:       authIndex,
				Timestamp:       scanned.timestamp,
				Failed:          scanned.flags&compactEventFlagFailed != 0,
				InputTokens:     scanned.inputTokens,
				CacheReadTokens: scanned.cacheReadTokens,
			})
		}
		if eventRead.contains(scanned.timestamp) {
			eventBatch = append(eventBatch, scanned)
		}
		if len(healthBatch) >= credentialHealthStartupBatchSize || len(eventBatch) >= 4096 {
			flushBatches()
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate usage recent event cache rows: %w", err)
	}
	flushBatches()

	c.mu.Lock()
	c.pruneLocked(now)
	c.pruneCredentialHealthLocked(now, nil)
	c.mu.Unlock()
	return nil
}

func scanRecentCacheStartupRow(rows *sql.Rows) (compactRecentUsageEvent, string, string, error) {
	var (
		apiGroupKey, provider, authType, model, modelAlias, source, authIndex string
		rawTimestamp                                                          any
		failed, generate                                                      bool
		latencyMS                                                             int64
		ttftMS                                                                sql.NullInt64
		inputTokens, outputTokens, reasoningTokens                            int64
		cachedTokens, cacheReadTokens, cacheCreationTokens, totalTokens       int64
		costUSD                                                               sql.NullFloat64
		costAvailable                                                         sql.NullBool
	)
	if err := rows.Scan(
		&apiGroupKey, &provider, &authType, &model, &modelAlias,
		&rawTimestamp, &source, &authIndex, &failed, &generate, &latencyMS, &ttftMS,
		&inputTokens, &outputTokens, &reasoningTokens, &cachedTokens, &cacheReadTokens, &cacheCreationTokens, &totalTokens,
		&costUSD, &costAvailable,
	); err != nil {
		return compactRecentUsageEvent{}, "", "", err
	}
	ts, err := parseScannedStorageTimestamp(rawTimestamp)
	if err != nil {
		return compactRecentUsageEvent{}, "", "", err
	}
	identityKind, fallbackLabel := usageRecentIdentityFallback(authType, source, provider)
	var flags uint8
	if failed {
		flags |= compactEventFlagFailed
	}
	if generate {
		flags |= compactEventFlagGenerate
	}
	if ttftMS.Valid {
		flags |= compactEventFlagHasTTFT
	}
	if costUSD.Valid {
		flags |= compactEventFlagHasCostUSD
	}
	if costAvailable.Valid {
		flags |= compactEventFlagHasCostAvailable
		if costAvailable.Bool {
			flags |= compactEventFlagCostAvailable
		}
	}
	return compactRecentUsageEvent{
		timestamp:             ts,
		apiGroupKey:           strings.TrimSpace(apiGroupKey),
		model:                 strings.TrimSpace(model),
		modelAlias:            strings.TrimSpace(modelAlias),
		authIndex:             strings.TrimSpace(authIndex),
		identityFallbackLabel: fallbackLabel,
		latencyMS:             latencyMS,
		ttftMS:                ttftMS.Int64,
		inputTokens:           inputTokens,
		outputTokens:          outputTokens,
		reasoningTokens:       reasoningTokens,
		cachedTokens:          cachedTokens,
		cacheReadTokens:       cacheReadTokens,
		cacheCreationTokens:   cacheCreationTokens,
		totalTokens:           totalTokens,
		costUSD:               costUSD.Float64,
		identityFallbackKind:  identityKind,
		flags:                 flags,
	}, authType, authIndex, nil
}

func parseScannedStorageTimestamp(raw any) (time.Time, error) {
	switch value := raw.(type) {
	case time.Time:
		return timeutil.NormalizeStorageTime(value), nil
	case string:
		parsed, err := timeutil.ParseStorageTime(value)
		if err != nil {
			return time.Time{}, err
		}
		return timeutil.NormalizeStorageTime(parsed), nil
	case []byte:
		parsed, err := timeutil.ParseStorageTime(string(value))
		if err != nil {
			return time.Time{}, err
		}
		return timeutil.NormalizeStorageTime(parsed), nil
	default:
		return time.Time{}, fmt.Errorf("unsupported scanned timestamp type %T", raw)
	}
}

// newEmptyUsageRecentEventCache 创建空缓存，供启动加载和增量追加共用。
func newEmptyUsageRecentEventCache(opts UsageRecentEventCacheOptions) *UsageRecentEventCache {
	// 未传 Now 时使用真实时钟，生产路径再由 timeutil 统一到项目时区。
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	// 未配置或配置非法时回到 70 分钟默认窗口。
	window := opts.Window
	if window <= 0 {
		window = usageRecentEventCacheDefaultWindow
	}
	// 未配置或配置非法时回到默认批次队列宽度，保持写入链路轻量且能吸收短时突发。
	queueSize := opts.QueueSize
	if queueSize <= 0 {
		queueSize = usageRecentEventCacheDefaultQueueSize
	}
	maxEvents := opts.MaxEvents
	if maxEvents <= 0 {
		maxEvents = usageRecentEventCacheDefaultMaxEvents
	}
	// 初始化空事件切片和字符串池，避免首次 append/read 遇到 nil map。
	cache := &UsageRecentEventCache{
		events:          []compactRecentUsageEvent{},
		maxEvents:       maxEvents,
		eventReadsValid: true,
		pool:            recentUsageStringPool{values: map[string]*recentUsageInternedString{}},
		credentialHealth: credentialHealthCache{
			bucketsByCredential: map[credentialHealthKey]map[int64]credentialHealthBucketCounts{},
		},
		window:      window,
		now:         now,
		appendCh:    make(chan []recentUsageAppendItem, queueSize),
		appendSlots: make(chan struct{}, queueSize),
		stopCh:      make(chan struct{}),
		doneCh:      make(chan struct{}),
	}
	for index := 0; index < queueSize; index++ {
		// 每个 token 代表一个可用队列槽位，TryAppend 必须先拿 token 再复制事件。
		cache.appendSlots <- struct{}{}
	}
	// worker 专门处理事务提交后的异步追加，调用方不等待缓存更新完成。
	go cache.run()
	return cache
}

// Close 停止最近事件缓存 worker。
func (c *UsageRecentEventCache) Close() {
	// nil cache 允许上层 defer 调用，简化错误路径。
	if c == nil {
		return
	}
	// closeOnce 保证并发 Close 只有一个调用者关闭 stopCh。
	c.closeOnce.Do(func() {
		close(c.stopCh)
	})
	// 所有 Close 调用都等待 worker 退出，避免调用方看到半关闭状态。
	<-c.doneCh
}

func (c *UsageRecentEventCache) run() {
	// worker 退出时关闭 doneCh，通知 Close 可以返回。
	defer close(c.doneCh)
	for {
		select {
		case items := <-c.appendCh:
			// worker 已经取出一个批次，立即释放队列槽位，让后续写入可继续投递。
			c.releaseAppendSlot()
			c.appendProjectedItems(items)
			c.appendStateMu.Lock()
			c.completedAppends++
			if c.appendProgressCh != nil {
				close(c.appendProgressCh)
				c.appendProgressCh = nil
			}
			c.appendStateMu.Unlock()
		case <-c.stopCh:
			// 收到停止信号后直接退出；队列里未处理的事件不再阻塞关闭。
			return
		}
	}
}

// TryAppend 非阻塞投递新增事件。队列满时只丢弃本次投递信号，不阻塞写入链路。
func (c *UsageRecentEventCache) TryAppend(events []entities.UsageEvent) bool {
	// 没有缓存或没有事件时视为成功，调用方无需为 nil cache 写特殊分支。
	if c == nil || len(events) == 0 {
		return true
	}
	if !c.acquireAppendSlot() {
		// 队列满只说明这批增量没有进入缓存，不能把整个缓存标记为坏。
		return false
	}
	projected := projectUsageEventsForRecentCache(events)
	// 投递与水位递增保持同一顺序；并发调用不能让后投递批次先计数。
	c.appendStateMu.Lock()
	defer c.appendStateMu.Unlock()
	select {
	case <-c.stopCh:
		c.releaseAppendSlot()
		return false
	default:
	}
	select {
	case c.appendCh <- projected:
		// 投递成功即可返回，真正写入缓存由 worker 异步完成。
		c.acceptedAppends++
		return true
	case <-c.stopCh:
		// 关闭过程中放弃投递，并归还刚才预留的槽位。
		c.releaseAppendSlot()
		return false
	default:
		// 理论上拿到槽位后 appendCh 应可写；保留防御分支，避免异常状态阻塞写入链路。
		c.releaseAppendSlot()
		return false
	}
}

// DrainAcceptedAppends 等待调用时已成功投递的批次写入缓存，不关闭 worker 或清除事件及健康桶。
// nil 缓存表示未启用最近事件缓存，排空直接成功；关闭时若仍有未处理批次则返回错误。
func (c *UsageRecentEventCache) DrainAcceptedAppends(ctx context.Context) error {
	if c == nil {
		return nil
	}
	c.appendStateMu.Lock()
	target := c.acceptedAppends
	c.appendStateMu.Unlock()
	for {
		c.appendStateMu.Lock()
		if c.completedAppends >= target {
			c.appendStateMu.Unlock()
			return nil
		}
		if c.appendProgressCh == nil {
			c.appendProgressCh = make(chan struct{})
		}
		progress := c.appendProgressCh
		c.appendStateMu.Unlock()

		select {
		case <-progress:
			// worker 每处理完一个批次都会通知等待者重新检查目标水位。
		case <-c.doneCh:
			c.appendStateMu.Lock()
			complete := c.completedAppends >= target
			c.appendStateMu.Unlock()
			if complete {
				return nil
			}
			return fmt.Errorf("recent event cache closed before accepted appends drained")
		case <-ctx.Done():
			// 只取消这次等待，worker 和已投递的批次继续运行。
			return ctx.Err()
		}
	}
}

// ReloadStoredCostEvents 在处理和聚合停稳、已接受追加排空后，从 DB 重载最近窗口的已存费用事件。
// 成功时只原子替换事件投影并保留健康桶、字符串池及追加 worker；失败时禁用事件缓存读供调用方回退 DB，后续成功可恢复。
func (c *UsageRecentEventCache) ReloadStoredCostEvents(ctx context.Context, db *gorm.DB) error {
	if c == nil {
		return fmt.Errorf("recent event cache is nil")
	}
	if db == nil {
		c.invalidateEventReads()
		return fmt.Errorf("database is nil")
	}
	if err := ctx.Err(); err != nil {
		c.invalidateEventReads()
		return err
	}
	now := timeutil.NormalizeStorageTime(c.now())
	rows, err := loadUsageRecentEventCacheRows(ctx, db, now.Add(-c.window), now)
	if err != nil {
		c.invalidateEventReads()
		return err
	}
	for _, row := range rows {
		if row.flags&compactEventFlagHasCostUSD == 0 || row.flags&compactEventFlagHasCostAvailable == 0 || math.IsNaN(row.costUSD) || math.IsInf(row.costUSD, 0) {
			c.invalidateEventReads()
			return fmt.Errorf("recent event stored cost is incomplete or non-finite")
		}
	}
	if err := ctx.Err(); err != nil {
		c.invalidateEventReads()
		return err
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if err := ctx.Err(); err != nil {
		c.eventReadsValid = false
		return err
	}
	c.clearEventsLocked()
	c.eventReadsValid = true
	c.appendCompactEventsLocked(rows)
	c.pruneLocked(timeutil.NormalizeStorageTime(c.now()))
	return nil
}

// invalidateEventReads 让事件读者走数据库回退，不影响健康桶或已接受的异步追加。
func (c *UsageRecentEventCache) invalidateEventReads() {
	c.mu.Lock()
	c.eventReadsValid = false
	c.mu.Unlock()
}

func (c *UsageRecentEventCache) acquireAppendSlot() bool {
	// 先检查停止信号，避免关闭后的投递继续占用槽位。
	select {
	case <-c.stopCh:
		return false
	default:
	}
	select {
	case <-c.appendSlots:
		return true
	default:
		return false
	}
}

func (c *UsageRecentEventCache) releaseAppendSlot() {
	select {
	case c.appendSlots <- struct{}{}:
	default:
		// 槽位已满说明释放重复发生，忽略即可保持 Close/测试路径幂等。
	}
}

// appendEvents 同步写入缓存事件，供测试直接追加和内部复用。
func (c *UsageRecentEventCache) appendEvents(events []entities.UsageEvent) {
	if c == nil || len(events) == 0 {
		return
	}
	c.appendProjectedItems(projectUsageEventsForRecentCache(events))
}

func (c *UsageRecentEventCache) appendProjectedItems(items []recentUsageAppendItem) {
	if c == nil || len(items) == 0 {
		return
	}
	now := timeutil.NormalizeStorageTime(c.now())
	c.mu.Lock()
	if c.eventReadsValid {
		// 仅在可能扩容或超出有效事件上限时提前清理，平时留到追加后统一处理乱序和过期。
		nextLen := len(c.events) + len(items)
		if nextLen > cap(c.events) || nextLen-c.eventHead > c.maxEvents {
			c.pruneLocked(now)
		}
		// 历史补录仍参与下方的健康统计，但不能占用最近事件的名额。
		cutoff := now.Add(-c.window)
		for index := range items {
			if items[index].event.timestamp.Before(cutoff) {
				continue
			}
			c.appendOneCompactEventLocked(items[index].event)
			if !c.eventReadsValid {
				break
			}
		}
	}
	touchedHealthKeys := c.appendCredentialHealthProjectedLocked(items)
	c.pruneLocked(now)
	c.pruneCredentialHealthLocked(now, touchedHealthKeys)
	c.mu.Unlock()
}

func (c *UsageRecentEventCache) appendCredentialHealthProjectedLocked(items []recentUsageAppendItem) map[credentialHealthKey]struct{} {
	if c.credentialHealth.bucketsByCredential == nil {
		c.credentialHealth.bucketsByCredential = map[credentialHealthKey]map[int64]credentialHealthBucketCounts{}
	}
	touched := map[credentialHealthKey]struct{}{}
	for index := range items {
		item := &items[index]
		key, ok := newCredentialHealthKey(item.healthAuth, item.healthIdx)
		if !ok {
			continue
		}
		bucketUnix := credentialHealthBucketUnix(item.event.timestamp)
		buckets := c.credentialHealth.bucketsByCredential[key]
		if buckets == nil {
			buckets = map[int64]credentialHealthBucketCounts{}
			c.credentialHealth.bucketsByCredential[key] = buckets
		}
		counts := buckets[bucketUnix]
		if item.event.flags&compactEventFlagFailed != 0 {
			counts.failure++
		} else {
			counts.success++
		}
		counts.inputTokens = saturatingAddCredentialHealthTokens(counts.inputTokens, max(item.event.inputTokens, 0))
		counts.cacheReadTokens = saturatingAddCredentialHealthTokens(counts.cacheReadTokens, max(item.event.cacheReadTokens, 0))
		buckets[bucketUnix] = counts
		touched[key] = struct{}{}
	}
	return touched
}

// Events 返回缓存中落在指定窗口内的事件；覆盖判断由调用方按 queryNow 统一调度。
func (c *UsageRecentEventCache) Events(start, end time.Time, includeEnd bool, apiGroupKey string) ([]RecentUsageEvent, bool) {
	// nil cache 表示缓存对象不可用，调用方可以按自己的策略 fallback。
	if c == nil {
		return nil, false
	}
	// 查询边界先归一化到项目存储时区，避免 time.Location 差异影响比较。
	start = timeutil.NormalizeStorageTime(start)
	end = timeutil.NormalizeStorageTime(end)
	// 读锁覆盖 events 遍历，允许多个 Overview/realtime 请求并发读取。
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.eventReadsValid {
		return nil, false
	}
	// 空半开窗口没有事件，但 cache 本身仍然可用。
	if end.Before(start) || (!includeEnd && end.Equal(start)) {
		return nil, true
	}
	// API Group 过滤在缓存内完成，KeyOverview 和 Overview 共用同一份缓存。
	apiGroupKey = strings.TrimSpace(apiGroupKey)
	active := c.events[c.eventHead:]
	result := make([]RecentUsageEvent, 0)
	for index := range active {
		event := active[index]
		// 左边界始终是闭区间。
		if event.timestamp.Before(start) {
			continue
		}
		// DB 历史边界需要尊重 includeEnd；当前右边界会走 EventsSince。
		if includeEnd {
			if event.timestamp.After(end) {
				continue
			}
		} else if !event.timestamp.Before(end) {
			continue
		}
		// 有 API Key 限定时，只返回对应 API Group 的事件。
		if apiGroupKey != "" && event.apiGroupKey != apiGroupKey {
			continue
		}
		result = append(result, event.toPublic())
	}
	return result, true
}

// UsedAPIKeys 在读锁内收集窗口内的 Key，不复制事件，也不暴露缓存内部切片。
// openEnd 仅供 Overview 当前右边界使用；Realtime 始终尊重明确的 end。
func (c *UsageRecentEventCache) UsedAPIKeys(start, end time.Time, includeEnd, openEnd bool) (map[string]struct{}, bool) {
	if c == nil {
		return nil, false
	}
	start, end = timeutil.NormalizeStorageTime(start), timeutil.NormalizeStorageTime(end)
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.eventReadsValid {
		return nil, false
	}
	keys := make(map[string]struct{})
	active := c.events[c.eventHead:]
	for index := range active {
		event := active[index]
		if event.timestamp.Before(start) {
			continue
		}
		if !openEnd && (event.timestamp.After(end) || (!includeEnd && event.timestamp.Equal(end))) {
			continue
		}
		if event.apiGroupKey != "" {
			keys[event.apiGroupKey] = struct{}{}
		}
	}
	return keys, true
}

// EventsSince 返回从 start 起的缓存事件，供 Overview 当前右边界规避 now/end 轻微漂移。
func (c *UsageRecentEventCache) EventsSince(start time.Time, apiGroupKey string) ([]RecentUsageEvent, bool) {
	// nil cache 表示缓存对象不可用，Overview 当前右边界可回到 DB 旧路径。
	if c == nil {
		return nil, false
	}
	// start 是当前右边界补偿起点，必须使用项目存储时区比较。
	start = timeutil.NormalizeStorageTime(start)
	// Open-ended 读取仍然只遍历内存缓存，不访问数据库。
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.eventReadsValid {
		return nil, false
	}
	// API Group 过滤在缓存层完成。
	apiGroupKey = strings.TrimSpace(apiGroupKey)
	active := c.events[c.eventHead:]
	result := make([]RecentUsageEvent, 0)
	for index := range active {
		event := active[index]
		// 当前右边界只要求 timestamp >= start，不添加 end 上限。
		if event.timestamp.Before(start) {
			continue
		}
		// KeyOverview 只读取当前 API Key 对应的事件。
		if apiGroupKey != "" && event.apiGroupKey != apiGroupKey {
			continue
		}
		result = append(result, event.toPublic())
	}
	return result, true
}

// Window 返回缓存保留时长，供调用方用自己的 queryNow 判断覆盖范围。
func (c *UsageRecentEventCache) Window() time.Duration {
	// nil cache 没有覆盖窗口，调用方会自然走 fallback。
	if c == nil {
		return 0
	}
	// window 创建后不再变化，不需要加锁读取。
	return c.window
}

func loadUsageRecentEventCacheRows(ctx context.Context, db *gorm.DB, start, anchor time.Time) ([]compactRecentUsageEvent, error) {
	read := usageEventTimeReadSince(start, anchor)
	query := read.query(db.WithContext(ctx).Model(&entities.UsageEvent{})).
		Select(recentEventColumns).
		Order("timestamp asc, id asc")
	// 若调用方注册了自定义 GORM Query 回调（例如测试故障注入），走 Find 路径以触发 Query 回调而非仅 Row 回调。
	if hasCustomGORMCallbacks(db.Callback().Query()) {
		var entitiesRows []entities.UsageEvent
		if err := query.Select("api_group_key, provider, auth_type, model, model_alias, timestamp, source, auth_index, failed, generate, latency_ms, ttft_ms, input_tokens, output_tokens, reasoning_tokens, cached_tokens, cache_read_tokens, cache_creation_tokens, total_tokens, cost_usd, cost_available").Find(&entitiesRows).Error; err != nil {
			return nil, fmt.Errorf("load usage recent event cache rows: %w", err)
		}
		projected := projectUsageEventsForRecentCache(entitiesRows)
		result := make([]compactRecentUsageEvent, 0, len(projected))
		for index := range projected {
			if read.contains(projected[index].event.timestamp) {
				result = append(result, projected[index].event)
			}
		}
		return result, nil
	}
	rows, err := query.Rows()
	if err != nil {
		return nil, fmt.Errorf("load usage recent event cache rows: %w", err)
	}
	defer rows.Close()

	result := make([]compactRecentUsageEvent, 0, 256)
	for rows.Next() {
		event, _, _, err := scanRecentCacheStartupRow(rows)
		if err != nil {
			return nil, fmt.Errorf("scan usage recent event cache row: %w", err)
		}
		if read.contains(event.timestamp) {
			result = append(result, event)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate usage recent event cache rows: %w", err)
	}
	return result, nil
}

func (c *UsageRecentEventCache) appendCompactEventsLocked(events []compactRecentUsageEvent) {
	if !c.eventReadsValid {
		return
	}
	for index := range events {
		c.appendOneCompactEventLocked(events[index])
		if !c.eventReadsValid {
			return
		}
	}
}

func (c *UsageRecentEventCache) appendOneCompactEventLocked(event compactRecentUsageEvent) {
	activeLen := len(c.events) - c.eventHead
	if c.maxEvents > 0 && activeLen >= c.maxEvents {
		// 触及内存硬上限：释放事件投影并关闭事件读回退 DB，健康桶保持正常运行。
		c.clearEventsLocked()
		c.events = nil
		c.eventReadsValid = false
		return
	}
	event.timestamp = timeutil.NormalizeStorageTime(event.timestamp)
	if len(c.events) > c.eventHead {
		if event.timestamp.Before(c.maxEventTime) {
			c.outOfOrder = true
		} else {
			c.maxEventTime = event.timestamp
		}
	} else {
		c.maxEventTime = event.timestamp
		c.outOfOrder = false
	}
	event.apiGroupKey = c.pool.intern(event.apiGroupKey)
	event.model = c.pool.intern(event.model)
	event.modelAlias = c.pool.intern(event.modelAlias)
	event.authIndex = c.pool.intern(event.authIndex)
	event.identityFallbackLabel = c.pool.intern(event.identityFallbackLabel)
	c.events = append(c.events, event)
}

func (c *UsageRecentEventCache) clearEventsLocked() {
	for index := c.eventHead; index < len(c.events); index++ {
		c.releaseEventStringsLocked(c.events[index])
		c.events[index] = compactRecentUsageEvent{}
	}
	c.events = c.events[:0]
	c.eventHead = 0
	c.maxEventTime = time.Time{}
	c.outOfOrder = false
}

func (c *UsageRecentEventCache) pruneLocked(now time.Time) {
	if c.eventHead >= len(c.events) {
		c.events = c.events[:0]
		c.eventHead = 0
		c.maxEventTime = time.Time{}
		c.outOfOrder = false
		return
	}
	cutoff := now.Add(-c.window)
	// 快路径：先推进有序前缀头指针，避免绝大多数有序场景复制整段数组。
	for c.eventHead < len(c.events) && c.events[c.eventHead].timestamp.Before(cutoff) {
		c.releaseEventStringsLocked(c.events[c.eventHead])
		c.events[c.eventHead] = compactRecentUsageEvent{}
		c.eventHead++
	}
	if c.eventHead >= len(c.events) {
		c.events = c.events[:0]
		c.eventHead = 0
		c.maxEventTime = time.Time{}
		c.outOfOrder = false
		return
	}
	// 仅在追加出现过乱序时间戳时才扫描尾部，正常单调到达场景保持 O(过期前缀) 零全表扫描。
	if c.outOfOrder {
		write := c.eventHead
		var maxTS time.Time
		stillOutOfOrder := false
		for read := c.eventHead; read < len(c.events); read++ {
			ts := c.events[read].timestamp
			if ts.Before(cutoff) {
				c.releaseEventStringsLocked(c.events[read])
				c.events[read] = compactRecentUsageEvent{}
				continue
			}
			if write > c.eventHead && ts.Before(maxTS) {
				stillOutOfOrder = true
			} else if write == c.eventHead || ts.After(maxTS) {
				maxTS = ts
			}
			if write != read {
				c.events[write] = c.events[read]
				c.events[read] = compactRecentUsageEvent{}
			}
			write++
		}
		c.events = c.events[:write]
		c.maxEventTime = maxTS
		c.outOfOrder = stillOutOfOrder
	}
	// 头指针跳过大量死槽位时回搬到数组头部并清零尾部，防止底层数组持续漂移扩容。
	if c.eventHead >= usageRecentEventCacheCompactMinHead && c.eventHead*2 >= len(c.events) {
		activeCount := len(c.events) - c.eventHead
		copy(c.events[:activeCount], c.events[c.eventHead:])
		for index := activeCount; index < len(c.events); index++ {
			c.events[index] = compactRecentUsageEvent{}
		}
		c.events = c.events[:activeCount]
		c.eventHead = 0
	}
}

func (c *UsageRecentEventCache) releaseEventStringsLocked(event compactRecentUsageEvent) {
	// 每个池化字段都按引用计数释放，计数归零后才删除底层字符串。
	c.pool.release(event.apiGroupKey)
	c.pool.release(event.model)
	c.pool.release(event.modelAlias)
	c.pool.release(event.authIndex)
	c.pool.release(event.identityFallbackLabel)
}

func usageRecentIdentityFallback(authType, source, provider string) (RecentUsageIdentityKind, string) {
	// 先把历史兼容的 auth_type 写法归一，再决定 fallback 维度。
	switch normalizeRecentUsageAuthType(authType) {
	case "oauth":
		// Credential 没有 identity 命中时，展示 source 作为兜底名称。
		return RecentUsageIdentityCredential, strings.TrimSpace(source)
	case "apikey":
		// AI Provider 没有 identity 命中时，展示 provider 作为兜底名称。
		return RecentUsageIdentityAIProvider, strings.TrimSpace(provider)
	default:
		// 未知类型不做 fallback，避免把无意义字符串展示成身份。
		return RecentUsageIdentityUnknown, ""
	}
}

func normalizeRecentUsageAuthType(value string) string {
	// auth_type 来自不同历史路径，先小写并去空白。
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "oauth":
		return "oauth"
	case "apikey", "api_key":
		return "apikey"
	default:
		return ""
	}
}

func (p *recentUsageStringPool) intern(value string) string {
	// 空字符串不进池，减少 map key 和引用计数噪音。
	if value == "" {
		return ""
	}
	// 已存在的字符串只增加引用计数，返回同一份 value。
	if item, ok := p.values[value]; ok {
		item.refs++
		return item.value
	}
	// 新字符串 clone 一份由池持有，避免引用到较大的原始字符串底层数组。
	cloned := strings.Clone(value)
	// 初次进入池时引用计数为 1。
	p.values[cloned] = &recentUsageInternedString{value: cloned, refs: 1}
	return cloned
}

func (p *recentUsageStringPool) release(value string) {
	// 空字符串没有进入池，无需释放。
	if value == "" {
		return
	}
	// 找不到说明不是池化值或已释放，直接忽略保持剪枝幂等。
	item, ok := p.values[value]
	if !ok {
		return
	}
	// 每移出一个事件，就释放它持有的一次引用。
	item.refs--
	if item.refs <= 0 {
		// 引用归零后删除池项，让字符串可被 GC 回收。
		delete(p.values, value)
	}
}

func projectUsageEventsForRecentCache(events []entities.UsageEvent) []recentUsageAppendItem {
	// 入队前直接投影为紧凑无指针值结构，消除队列克隆整批 entities.UsageEvent 与 5 个堆指针的分配。
	result := make([]recentUsageAppendItem, len(events))
	for index := range events {
		event := &events[index]
		identityKind, fallbackLabel := usageRecentIdentityFallback(event.AuthType, event.Source, event.Provider)
		var modelAlias string
		if event.ModelAlias != nil {
			modelAlias = strings.TrimSpace(*event.ModelAlias)
		}
		var flags uint8
		if event.Failed {
			flags |= compactEventFlagFailed
		}
		if usageEventGenerateEnabled(event.Generate) {
			flags |= compactEventFlagGenerate
		}
		var ttftMS int64
		if event.TTFTMS != nil {
			flags |= compactEventFlagHasTTFT
			ttftMS = *event.TTFTMS
		}
		var costUSD float64
		if event.CostUSD != nil {
			flags |= compactEventFlagHasCostUSD
			costUSD = *event.CostUSD
		}
		if event.CostAvailable != nil {
			flags |= compactEventFlagHasCostAvailable
			if *event.CostAvailable {
				flags |= compactEventFlagCostAvailable
			}
		}
		result[index] = recentUsageAppendItem{
			event: compactRecentUsageEvent{
				timestamp:             timeutil.NormalizeStorageTime(event.Timestamp),
				apiGroupKey:           strings.TrimSpace(event.APIGroupKey),
				model:                 strings.TrimSpace(event.Model),
				modelAlias:            modelAlias,
				authIndex:             strings.TrimSpace(event.AuthIndex),
				identityFallbackLabel: fallbackLabel,
				latencyMS:             event.LatencyMS,
				ttftMS:                ttftMS,
				inputTokens:           event.InputTokens,
				outputTokens:          event.OutputTokens,
				reasoningTokens:       event.ReasoningTokens,
				cachedTokens:          event.CachedTokens,
				cacheReadTokens:       event.CacheReadTokens,
				cacheCreationTokens:   event.CacheCreationTokens,
				totalTokens:           event.TotalTokens,
				costUSD:               costUSD,
				identityFallbackKind:  identityKind,
				flags:                 flags,
			},
			healthAuth: event.AuthType,
			healthIdx:  event.AuthIndex,
		}
	}
	return result
}

func cloneFloat64Ptr(value *float64) *float64 {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}

func cloneBoolPtr(value *bool) *bool {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}

func recentUsageEventToEntity(event RecentUsageEvent) entities.UsageEvent {
	// Overview 聚合已有实体处理函数，这里把缓存投影还原成最小 UsageEvent。
	generate := event.Generate
	result := entities.UsageEvent{
		APIGroupKey:         event.APIGroupKey,
		Model:               event.Model,
		Timestamp:           event.Timestamp,
		AuthIndex:           event.AuthIndex,
		Failed:              event.Failed,
		Generate:            &generate,
		LatencyMS:           event.LatencyMS,
		TTFTMS:              cloneInt64Ptr(event.TTFTMS),
		InputTokens:         event.InputTokens,
		OutputTokens:        event.OutputTokens,
		ReasoningTokens:     event.ReasoningTokens,
		CachedTokens:        event.CachedTokens,
		CacheReadTokens:     event.CacheReadTokens,
		CacheCreationTokens: event.CacheCreationTokens,
		TotalTokens:         event.TotalTokens,
		CostUSD:             cloneFloat64Ptr(event.CostUSD),
		CostAvailable:       cloneBoolPtr(event.CostAvailable),
	}
	if modelAlias := strings.TrimSpace(event.ModelAlias); modelAlias != "" {
		result.ModelAlias = &modelAlias
	}
	return result
}

func cloneInt64Ptr(value *int64) *int64 {
	// nil 表示原始事件没有该样本，必须原样保留。
	if value == nil {
		return nil
	}
	// 非 nil 时复制数值，避免调用方通过指针修改缓存内容。
	cloned := *value
	return &cloned
}
