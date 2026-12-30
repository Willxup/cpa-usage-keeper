package service

import (
	"context"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/cpa"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/quota"
	"cpa-usage-keeper/internal/repository"
	repositorydto "cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/service/tokenprocessor"
	"cpa-usage-keeper/internal/timeutil"

	servicedto "cpa-usage-keeper/internal/service/dto"
	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
	"gorm.io/plugin/dbresolver"
)

// RecentUsageEventAppender 接收已提交入库的 usage_events，供最近窗口纯内存缓存异步维护。
type RecentUsageEventAppender interface {
	TryAppend([]entities.UsageEvent) bool
}

// recentUsageAcceptedDrainer 只等待停稳前已接受的异步缓存追加完成，不关闭共享缓存或清理健康桶。
type recentUsageAcceptedDrainer interface {
	DrainAcceptedAppends(context.Context) error
}

// UsageAggregationNotifier 把已提交 usage 或 identity 变化转成后台 runner 的非阻塞唤醒。
type UsageAggregationNotifier interface {
	// NotifyUsageEventsCommitted 只接收已经与 inbox processed 状态共同提交的事件。
	NotifyUsageEventsCommitted(events []entities.UsageEvent)
	// NotifyUsageIdentitiesChanged 只在三类 metadata 持久化全部成功后发送 identity 变化信号。
	NotifyUsageIdentitiesChanged()
}

// UsageHeaderSnapshotAppender 独立接收事务提交后的不可变 Header 结构化快照批次。
type UsageHeaderSnapshotAppender interface {
	// TryAppendUsageHeaderSnapshots 只转交共享指针；实现不得修改快照或其嵌套对象。
	TryAppendUsageHeaderSnapshots([]*quota.UsageHeaderSnapshot) bool
}

// PluginAPIKeyNotifier 只接受提交成功的轻量第三方身份，不接收事件或数据库水位。
type PluginAPIKeyNotifier interface {
	NotifyPluginAPIKeys([]entities.PluginAPIKeyIdentity)
}

const (
	redisInboxProcessLimit                = 1000
	redisUsageIdentityTypeLookupBatchSize = 500
	redisInboxFailureUpdateBatchSize      = 500
	usageIdentityTypeCacheMaxEntries      = 4096
)

const (
	syncMetadataOptional = false
	syncMetadataRequired = true
)

// SyncService 负责同步 CPA metadata，并处理已经落入本地 inbox 的 usage 原始消息。
type SyncService struct {
	usageWork             usageWorkGate
	db                    *gorm.DB
	client                CPAClientFetcher
	metadataFetcher       MetadataFetcher
	credentialMetadata    *CredentialMetadataCoordinator
	baseURL               string
	now                   func() time.Time
	recentUsage           RecentUsageEventAppender
	pricingCatalog        *pricing.Catalog
	usageRawRetentionDays int
	// usageAggregation 只接收提交后通知，不允许热路径同步调用聚合仓储函数。
	usageAggregation UsageAggregationNotifier
	usageEventsLive  *UsageEventsNotifier
	// usageHeaderQuota 与聚合 runner 解耦，在 Quota worker 内按一分钟窗口自行合并。
	usageHeaderQuota    UsageHeaderSnapshotAppender
	pluginAPIKeys       PluginAPIKeyNotifier
	onCredentialsSynced func([]entities.UsageIdentity)

	// configETagMu 保护本实例最近一次完整提交的配置快照 ETag 与对应凭据版本。
	configETagMu      sync.Mutex
	configETag        string
	configETagCredVer uint64

	// identityTypeMu 缓存已确认存在的 (auth_type, identity) -> type 映射（只缓存非空命中，metadata 变更即失效）。
	identityTypeMu    sync.RWMutex
	identityTypeCache map[usageEventIdentityKey]string
	identityTypeGen   uint64
}

// InvalidateIdentityTypeCache 清空进程内身份类型缓存；metadata 同步或身份写操作变更时调用。
func (s *SyncService) InvalidateIdentityTypeCache() {
	if s == nil {
		return
	}
	s.identityTypeMu.Lock()
	s.identityTypeGen++
	clear(s.identityTypeCache)
	s.identityTypeMu.Unlock()
}

// NewSyncService 按配置组装 metadata／维护服务；远端 usage 拉取由 poller 独立负责。
// 需要消费 inbox 的调用方使用 NewSyncServiceWithOptions 显式注入共享 PricingCatalog。
func NewSyncService(db *gorm.DB, cfg config.Config) *SyncService {
	return NewSyncServiceWithOptions(db, SyncServiceOptions{
		BaseURL:               cfg.CPABaseURL,
		UsageRawRetentionDays: cfg.UsageRawRetentionDays,
		Client:                cpa.NewClient(cfg.CPABaseURL, cfg.CPAManagementKey, cfg.RequestTimeout, cfg.TLSSkipVerify),
	})
}

// SyncServiceOptions 提供测试和局部调用需要替换的依赖。
type SyncServiceOptions struct {
	BaseURL         string
	Client          CPAClientFetcher
	MetadataFetcher MetadataFetcher
	// CredentialMetadata 与凭据修改服务共享；未注入时兼容独立同步调用。
	CredentialMetadata *CredentialMetadataCoordinator
	Now                func() time.Time
	RecentUsageEvents  RecentUsageEventAppender
	// PricingCatalog 与价格保存服务共享，消费批次只从中固定一次只读快照。
	PricingCatalog        *pricing.Catalog
	UsageRawRetentionDays int
	// UsageAggregationNotifier 注入 App 唯一的单 writer runner。
	UsageAggregationNotifier UsageAggregationNotifier
	UsageEventsLive          *UsageEventsNotifier
	// UsageHeaderQuota 独立接收原始 Header；是否配置聚合 notifier 不影响它。
	UsageHeaderQuota    UsageHeaderSnapshotAppender
	PluginAPIKeys       PluginAPIKeyNotifier
	OnCredentialsSynced func([]entities.UsageIdentity)
}

// NewSyncServiceWithOptions 是统一构造入口，负责填充默认时钟和 metadata fetcher。
// 仅 metadata／维护调用可不注入价格；事件消费必须与价格保存服务共享同一个 Catalog。
func NewSyncServiceWithOptions(db *gorm.DB, opts SyncServiceOptions) *SyncService {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	metadataFetcher := opts.MetadataFetcher
	if metadataFetcher == nil {
		metadataFetcher = opts.Client
	}
	return &SyncService{
		db:                    db,
		client:                opts.Client,
		metadataFetcher:       metadataFetcher,
		credentialMetadata:    opts.CredentialMetadata,
		baseURL:               strings.TrimSpace(opts.BaseURL),
		now:                   now,
		recentUsage:           opts.RecentUsageEvents,
		pricingCatalog:        opts.PricingCatalog,
		usageRawRetentionDays: opts.UsageRawRetentionDays,
		// 构造时只保存 notifier 接口，不启动额外 goroutine。
		usageAggregation: opts.UsageAggregationNotifier,
		usageEventsLive:  opts.UsageEventsLive,
		// Header appender 始终独立于聚合 notifier，生产 App 会同时注入两个接收方。
		usageHeaderQuota:    opts.UsageHeaderQuota,
		pluginAPIKeys:       opts.PluginAPIKeys,
		onCredentialsSynced: opts.OnCredentialsSynced,
	}
}

// NewSyncServiceWithClient 兼容只需要 metadata 同步的调用方和测试。
func NewSyncServiceWithClient(db *gorm.DB, baseURL string, client CPAClientFetcher) *SyncService {
	return NewSyncServiceWithOptions(db, SyncServiceOptions{
		BaseURL: baseURL,
		Client:  client,
	})
}

// ProcessRedisUsageInbox 是 Redis 同步的本地处理阶段：只读取 pending/process_failed inbox 行并写入 usage_events。
// 成功处理后仅用 usage_event_key 记录 inbox 与最终事件的关联。
// 每批归一化后固定价格快照，USD 总费用／可用性随事件与 processed 标记原子提交，通知仅在提交后发送。
// 未注入 Catalog 属于装配错误，在读取 inbox 前返回，不把它当作缺价或消耗消息重试次数。
func (s *SyncService) ProcessRedisUsageInbox(ctx context.Context) (*servicedto.RedisBatchSyncResult, error) {
	if err := s.validate(syncMetadataOptional); err != nil {
		return nil, err
	}
	if s.pricingCatalog == nil {
		return nil, fmt.Errorf("sync service pricing catalog is nil")
	}
	// 许可从读待处理 inbox 前持有到事务提交后的 recent、聚合和 Header 通知返回；暂停不会改写重试状态。
	leave, err := s.usageWork.enter(ctx)
	if err != nil {
		return nil, err
	}
	defer leave()
	// 本操作虽然从 SELECT pending inbox 开始，但它决定随后 usage_events 与 processed 状态的原子写入。
	// 使用局部 Write scope 让列表、identity 解析、失败回读和事务都只依赖唯一 writer；普通页面查询仍自动走 reader。
	// Write clause 后重新创建 session，既保留 writer 选择，又保证每个仓储调用从干净 Statement 开始，不继承上一条查询条件。
	writeDB := s.db.Clauses(dbresolver.Write).Session(&gorm.Session{Context: ctx})
	fetchedAt := timeutil.NormalizeStorageTime(s.now())
	// process_failed 也在这里重试，避免临时 SQLite 锁或短暂解析外问题导致数据永久卡住。
	processableRows, err := repository.ListProcessableRedisUsageInbox(writeDB, redisInboxProcessLimit)
	if err != nil {
		// 列表失败时没有可靠取出行，返回 0 行失败结果供 runner 保守等待。
		return newRedisBatchSyncResult("failed", 0), fmt.Errorf("list processable redis usage inbox: %w", err)
	}
	if len(processableRows) == 0 {
		// 没有 notifier 的既有构造路径继续使用 main 的空批 catch-up，不静默停止派生统计。
		if s.usageAggregation == nil {
			// 一次读取固定目标和三个全局水位，避免为 Overview、Activity、Latency 分别重复查库。
			targetEventID, targetErr := repository.LoadUsageAggregationTargetEventID(ctx, writeDB)
			if targetErr != nil {
				result := newRedisBatchSyncResult("failed", 0)
				result.Empty = true
				return result, targetErr
			}
			snapshot, snapshotErr := repository.LoadUsageAggregationCheckpointSnapshot(ctx, writeDB)
			if snapshotErr != nil {
				result := newRedisBatchSyncResult("failed", 0)
				result.Empty = true
				return result, snapshotErr
			}
			pendingIdentity, identityErr := repository.HasPendingUsageIdentityAggregation(ctx, writeDB)
			if identityErr != nil {
				result := newRedisBatchSyncResult("failed", 0)
				result.Empty = true
				return result, identityErr
			}
			// 任一派生结果落后时运行兼容完整 catch-up；全部追平后继续保持空批静默。
			pendingRollup := snapshot.OverviewCursor < targetEventID || snapshot.ActivityCursor < targetEventID || snapshot.LatencyCursor < targetEventID
			if pendingRollup || pendingIdentity {
				if aggregateErr := s.aggregateUsageEventStatsFallback(ctx, writeDB, fetchedAt); aggregateErr != nil {
					result := newRedisBatchSyncResult("failed", 0)
					result.Empty = true
					return result, aggregateErr
				}
			}
		}
		// 空批成功时返回 0 行结果，避免 runner 误判为需要连续 drain。
		result := newRedisBatchSyncResult("empty", 0)
		// Empty 明确告诉调用方本轮没有 inbox 行参与处理。
		result.Empty = true
		// 返回空批结果，保持既有空轮次语义。
		return result, nil
	}
	logrus.WithField("row_count", len(processableRows)).Debug("redis usage inbox rows found for processing")
	return s.processRedisInboxRows(ctx, writeDB, processableRows, fetchedAt)
}

// PauseUsageWork 停稳本服务的事件处理和存储维护，并排空此前已接受的 recent 缓存追加。
// 返回的 resume 必须在重算结束或失败后调用；取消等待会自动恢复许可，不留下跨任务暂停状态。
func (s *SyncService) PauseUsageWork(ctx context.Context) (func(), error) {
	if err := s.validate(syncMetadataOptional); err != nil {
		return nil, err
	}
	resume, err := s.usageWork.pause(ctx)
	if err != nil {
		return nil, err
	}
	if drainer, ok := s.recentUsage.(recentUsageAcceptedDrainer); ok {
		if err := drainer.DrainAcceptedAppends(ctx); err != nil {
			resume()
			return nil, fmt.Errorf("drain accepted recent usage appends: %w", err)
		}
	}
	if err := ctx.Err(); err != nil {
		resume()
		return nil, err
	}
	return resume, nil
}

// CleanupRedisUsageInbox 只清理 Redis inbox 表，供测试和单独维护入口使用；每日任务使用 CleanupStorage 统一执行。
func (s *SyncService) CleanupRedisUsageInbox(ctx context.Context) error {
	if err := s.validate(syncMetadataOptional); err != nil {
		return err
	}
	leave, err := s.usageWork.enter(ctx)
	if err != nil {
		return err
	}
	defer leave()
	_, err = repository.CleanupRedisUsageInbox(s.db.WithContext(ctx), s.now())
	return err
}

// CleanupStorage 是每日 04:30 维护任务入口：归档过期 usage_events 后清理限期统计并按空闲页条件整理 SQLite。
func (s *SyncService) CleanupStorage(ctx context.Context) error {
	if err := s.validate(syncMetadataOptional); err != nil {
		return err
	}
	leave, err := s.usageWork.enter(ctx)
	if err != nil {
		return err
	}
	defer leave()
	result, err := repository.CleanupStorage(s.db.WithContext(ctx), s.now(), s.usageRawRetentionDays)
	entry := logrus.WithFields(logrus.Fields{
		"redis_processed_deleted":      result.RedisInbox.ProcessedDeleted,
		"redis_failed_deleted":         result.RedisInbox.FailedDeleted,
		"usage_events_archive_deleted": result.UsageEventsArchiveDeleted,
		"usage_raw_retention_days":     s.usageRawRetentionDays,
		"usage_events_archived":        result.UsageEventsArchived,
		"usage_events_archive_status":  result.UsageEventsArchiveStatus,
		"vacuum_performed":             result.Vacuum.Performed,
		"vacuum_skipped_reason":        result.Vacuum.SkippedReason,
		"sqlite_free_bytes":            result.Vacuum.FreeBytes,
		"sqlite_free_ratio":            result.Vacuum.FreeRatio,
	})
	if result.UsageEventsArchiveStatus == repositorydto.UsageEventArchiveStatusAggregationLagging {
		entry.Warn("usage event archive deferred because aggregations are lagging")
	} else {
		entry.Debug("storage cleanup finished")
	}
	return err
}

// ProcessRawUsageBatch 是直写优先、异常落 inbox 兜底的批量入站入口，供 Wave 2 传输层复用。
// 常规健康路径绕过 redis_usage_inboxes 直接完成解码、Token 归一化、定价和入库；
// 当价格重算/维护暂停、出现坏消息、identity 查询失败或写库失败时，仅把未落库原始消息按源语义溢写到 inbox。
func (s *SyncService) ProcessRawUsageBatch(ctx context.Context, source string, rawMessages [][]byte) (*servicedto.RedisBatchSyncResult, error) {
	if err := s.validate(syncMetadataOptional); err != nil {
		return nil, err
	}
	if s.pricingCatalog == nil {
		return nil, fmt.Errorf("sync service pricing catalog is nil")
	}
	if len(rawMessages) == 0 {
		result := newRedisBatchSyncResult("empty", 0)
		result.Empty = true
		return result, nil
	}
	fetchedAt := timeutil.NormalizeStorageTime(s.now())
	writeDB := s.db.Clauses(dbresolver.Write).Session(&gorm.Session{Context: ctx})

	// 暂停期间（例如价格重算）不阻塞接收，整批原始消息直接溢写到 durable inbox，恢复后由标准消费路径接续。
	leave, err := s.usageWork.tryEnter(ctx)
	if err != nil {
		if err == ErrCostsBusy {
			if spillErr := spillRawUsageMessagesToInbox(writeDB, source, rawMessages, fetchedAt); spillErr != nil {
				return newRedisBatchSyncResult("failed", len(rawMessages)), spillErr
			}
			spilled := newRedisBatchSyncResult("spilled", len(rawMessages))
			spilled.RetryPending = true
			return spilled, nil
		}
		return nil, err
	}
	defer leave()

	processedRows := len(rawMessages)
	events := make([]entities.UsageEvent, 0, len(rawMessages))
	eventSnapshots := make([]*quota.UsageHeaderSnapshot, 0, len(rawMessages))
	eventIsPluginKey := make([]bool, 0, len(rawMessages))
	validRawIndexes := make([]int, 0, len(rawMessages))
	var decodeFailedRaws []string
	var decodeErrs []error

	for i, raw := range rawMessages {
		decoded, decodeErr := DecodeRedisUsageMessageBytesWithHeaders(raw, fetchedAt)
		if decodeErr != nil {
			decodeFailedRaws = append(decodeFailedRaws, string(raw))
			decodeErrs = append(decodeErrs, decodeErr)
			continue
		}
		validRawIndexes = append(validRawIndexes, i)
		events = append(events, decoded.Event)
		eventSnapshots = append(eventSnapshots, decoded.Snapshot)
		eventIsPluginKey = append(eventIsPluginKey, decoded.IsPluginKey)
	}
	if len(decodeFailedRaws) > 0 {
		// 坏消息整批落 inbox 并立即标记 decode_failed，保留排障审计与既有 7 天清理生命周期，同时避免畸形风暴造成 2N 事务。
		inserted, insertErr := repository.InsertRedisUsageInboxRawMessages(writeDB, source, decodeFailedRaws, fetchedAt)
		if insertErr != nil {
			return newRedisBatchSyncResult("failed", processedRows), fmt.Errorf("spill decode-failed usage messages: %w", insertErr)
		}
		for i, row := range inserted {
			if markErr := repository.MarkRedisUsageInboxDecodeFailed(writeDB, row.ID, decodeErrs[i]); markErr != nil {
				return newRedisBatchSyncResult("failed", processedRows), fmt.Errorf("mark spilled decode-failed usage message: %w", markErr)
			}
		}
		logrus.WithFields(logrus.Fields{
			"source": source, "batch_size": processedRows, "decode_failed": len(inserted),
		}).Warn("usage message decode failed, raw messages saved to inbox")
	}
	decodeErr := joinErrors(decodeErrs...)
	if len(events) == 0 {
		if decodeErr != nil {
			logTokenProcessingBatch(nil, "completed_with_warnings", processedRows, 0, len(decodeErrs), redisInboxFailureCounts{})
			return newRedisBatchSyncResult("completed_with_warnings", processedRows), decodeErr
		}
		return newRedisBatchSyncResult("empty", processedRows), nil
	}

	normalizedMeta, unresolvedIndexes, typeErr := s.normalizeRedisUsageEventsInPlace(ctx, writeDB, events)
	if typeErr != nil {
		// 依赖失败 identity 查询的 unresolved 消息溢写到 inbox 等待后续重试，不阻塞本批已知 executor 事件。
		unresolvedRaw := make([][]byte, 0, len(unresolvedIndexes))
		for _, idx := range unresolvedIndexes {
			unresolvedRaw = append(unresolvedRaw, rawMessages[validRawIndexes[idx]])
		}
		if spillErr := spillRawUsageMessagesToInbox(writeDB, source, unresolvedRaw, fetchedAt); spillErr != nil {
			return newRedisBatchSyncResult("failed", processedRows), joinErrors(decodeErr, typeErr, spillErr)
		}
	}

	readyEvents, readyMeta, headerSnapshots, pluginIdentities, readyRawIndexes := compactReadyDirectEvents(
		events, normalizedMeta, eventSnapshots, eventIsPluginKey, validRawIndexes, s.pluginAPIKeys != nil,
	)
	if len(readyEvents) == 0 {
		logTokenProcessingBatch(normalizedMeta, "failed", processedRows, 0, len(decodeErrs), redisInboxFailureCounts{processFailed: len(unresolvedIndexes)})
		failureResult := newRedisBatchSyncResult("failed", processedRows)
		failureResult.RetryPending = len(unresolvedIndexes) > 0
		return failureResult, joinErrors(decodeErr, typeErr)
	}

	feeResolver := s.pricingCatalog.NewResolver()
	if feeErr := applyBatchPricingFees(readyEvents, feeResolver); feeErr != nil {
		readyRaw := collectRawSliceByIndexes(rawMessages, readyRawIndexes)
		spillErr := spillRawUsageMessagesToInbox(writeDB, source, readyRaw, fetchedAt)
		failureResult := newRedisBatchSyncResult("failed", processedRows)
		failureResult.RetryPending = spillErr == nil
		return failureResult, joinErrors(decodeErr, typeErr, feeErr, spillErr)
	}

	result, persistErr := s.persistRedisUsageEvents(writeDB, readyEvents)
	if persistErr != nil || result == nil {
		// 直写数据库失败时溢写到 durable inbox，避免已从远端拉取的消息丢失。
		readyRaw := collectRawSliceByIndexes(rawMessages, readyRawIndexes)
		spillErr := spillRawUsageMessagesToInbox(writeDB, source, readyRaw, fetchedAt)
		logTokenProcessingBatch(normalizedMeta, "failed", processedRows, 0, len(decodeErrs), redisInboxFailureCounts{processFailed: len(readyRaw)})
		failureResult := newRedisBatchSyncResult("failed", processedRows)
		failureResult.RetryPending = spillErr == nil
		return failureResult, joinErrors(persistErr, spillErr)
	}

	logCommittedTokenProcessingEvents(readyEvents, readyMeta)
	if result.InsertedEvents > 0 {
		if fallbackErr := s.dispatchCommittedUsageEvents(ctx, writeDB, readyEvents, headerSnapshots, pluginIdentities); fallbackErr != nil {
			logTokenProcessingBatch(normalizedMeta, "failed", processedRows, result.InsertedEvents, len(decodeErrs), redisInboxFailureCounts{})
			return newRedisBatchSyncResult("failed", processedRows), fallbackErr
		}
	}

	status := result.Status
	returnErr := joinErrors(decodeErr, typeErr)
	if returnErr != nil {
		status = "completed_with_warnings"
	}
	logTokenProcessingBatch(normalizedMeta, status, processedRows, result.InsertedEvents, len(decodeErrs), redisInboxFailureCounts{})
	return &servicedto.RedisBatchSyncResult{
		Status:         status,
		InsertedEvents: result.InsertedEvents,
		DedupedEvents:  result.DedupedEvents,
		ProcessedRows:  processedRows,
		BatchFull:      processedRows >= redisInboxProcessLimit,
		RetryPending:   len(unresolvedIndexes) > 0,
	}, returnErr
}

func spillRawUsageMessagesToInbox(db *gorm.DB, source string, rawMessages [][]byte, receivedAt time.Time) error {
	if len(rawMessages) == 0 {
		return nil
	}
	messages := make([]string, len(rawMessages))
	for i, raw := range rawMessages {
		messages[i] = string(raw)
	}
	_, err := repository.InsertRedisUsageInboxRawMessages(db, source, messages, receivedAt)
	return err
}

func collectRawSliceByIndexes(rawMessages [][]byte, indexes []int) [][]byte {
	result := make([][]byte, 0, len(indexes))
	for _, idx := range indexes {
		result = append(result, rawMessages[idx])
	}
	return result
}

func compactReadyDirectEvents(
	events []entities.UsageEvent,
	meta []tokenProcessMeta,
	snapshots []*quota.UsageHeaderSnapshot,
	isPluginKey []bool,
	rawIndexes []int,
	trackPluginKeys bool,
) ([]entities.UsageEvent, []tokenProcessMeta, []*quota.UsageHeaderSnapshot, []entities.PluginAPIKeyIdentity, []int) {
	headerSnapshots := make([]*quota.UsageHeaderSnapshot, 0)
	var pluginIdentities []entities.PluginAPIKeyIdentity
	var pluginKeysSeen map[string]struct{}

	writePos := 0
	for i := range meta {
		if !meta[i].ready {
			continue
		}
		if writePos != i {
			events[writePos] = events[i]
			meta[writePos] = meta[i]
			rawIndexes[writePos] = rawIndexes[i]
		}
		if trackPluginKeys && isPluginKey[i] && events[writePos].AccessProvider != nil {
			if pluginKeysSeen == nil {
				pluginKeysSeen = make(map[string]struct{})
			}
			if _, exists := pluginKeysSeen[events[writePos].APIGroupKey]; !exists {
				pluginKeysSeen[events[writePos].APIGroupKey] = struct{}{}
				pluginIdentities = append(pluginIdentities, entities.PluginAPIKeyIdentity{APIGroupKey: events[writePos].APIGroupKey, AccessProvider: *events[writePos].AccessProvider})
			}
		}
		if snapshots[i] != nil {
			headerSnapshots = append(headerSnapshots, snapshots[i])
		}
		writePos++
	}
	return events[:writePos], meta[:writePos], headerSnapshots, pluginIdentities, rawIndexes[:writePos]
}

// processRedisInboxRows 只从已落库的原始消息解码和写入事件，坏消息会标记为 decode_failed，不阻塞同批其它数据。
// 可解码但入库失败的消息标记为 process_failed，后续 ProcessRedisUsageInbox 会按 id 顺序重试。
func (s *SyncService) processRedisInboxRows(ctx context.Context, writeDB *gorm.DB, inboxRows []entities.RedisUsageInbox, fetchedAt time.Time) (*servicedto.RedisBatchSyncResult, error) {
	logrus.WithField("row_count", len(inboxRows)).Debug("redis usage inbox processing started")
	// processedRows 记录本轮实际取出的原始 inbox 行数，包含后续 decode_failed/process_failed 行。
	processedRows := len(inboxRows)
	validRows := make([]entities.RedisUsageInbox, 0, len(inboxRows))
	events := make([]entities.UsageEvent, 0, len(inboxRows))
	// snapshot 与 event 保持同一索引；部分成功时只能通知已提交 ready item 对应的 snapshot。
	eventSnapshots := make([]*quota.UsageHeaderSnapshot, 0, len(inboxRows))
	eventIsPluginKey := make([]bool, 0, len(inboxRows))
	var decodeErrs []error
	// 先完整解码本批数据，坏消息单独标记，不阻断同批其它可用消息。
	for _, row := range inboxRows {
		decoded, decodeErr := decodeRedisUsageMessageStringFast(row.RawMessage, fetchedAt)
		if decodeErr != nil {
			logrus.WithError(decodeErr).WithField("inbox_id", row.ID).Error("redis usage message decode failed")
			if markErr := repository.MarkRedisUsageInboxDecodeFailed(writeDB, row.ID, decodeErr); markErr != nil {
				// 标记坏消息失败时保留本轮已取行数，runner 仍按真正失败路径等待。
				return newRedisBatchSyncResult("failed", processedRows), fmt.Errorf("mark redis usage inbox decode failed: %w", markErr)
			}
			decodeErrs = append(decodeErrs, decodeErr)
			continue
		}
		validRows = append(validRows, row)
		events = append(events, decoded.Event)
		// nil 也占据当前 event 的索引，防止 ready/unresolved 分区后 snapshot 串行。
		eventSnapshots = append(eventSnapshots, decoded.Snapshot)
		eventIsPluginKey = append(eventIsPluginKey, decoded.IsPluginKey)
	}
	decodeErr := joinErrors(decodeErrs...)
	logrus.WithFields(logrus.Fields{
		"row_count":           len(inboxRows),
		"valid_event_count":   len(events),
		"decode_failed_count": len(decodeErrs),
	}).Debug("redis usage inbox rows decoded")
	if len(events) == 0 {
		if decodeErr != nil {
			// 全部消息解码失败时也算本轮已消耗这些 inbox 行，避免满批坏消息误触发 sleep。
			logTokenProcessingBatch(nil, "completed_with_warnings", processedRows, 0, len(decodeErrs), redisInboxFailureCounts{})
			return newRedisBatchSyncResult("completed_with_warnings", processedRows), decodeErr
		}
		// 非空输入却没有事件且没有错误时保留已取行数供诊断。
		result := newRedisBatchSyncResult("empty", processedRows)
		// Empty 只表示本轮没有取到 inbox 行，因此这里不标记为空批。
		return result, nil
	}
	// executor-first 原地归一化保留已知 executor 的 ready 结果，并只为 unresolved 事件查询 identity。
	normalizedMeta, unresolvedIndexes, typeErr := s.normalizeRedisUsageEventsInPlace(ctx, writeDB, events)

	failureCounts := redisInboxFailureCounts{}
	if typeErr != nil {
		// identity 查询错误只影响真正依赖该查询的 unresolved 行，已知 executor ready 行继续处理。
		unresolvedRows := make([]entities.RedisUsageInbox, 0, len(unresolvedIndexes))
		for _, index := range unresolvedIndexes {
			unresolvedRows = append(unresolvedRows, validRows[index])
		}
		failureCounts = markRedisInboxRowsProcessFailed(writeDB, unresolvedRows, typeErr)
	}

	// 绝大多数批次全员 ready：零拷贝复用原切片；仅在混合失败批次中原地压缩 ready 子集。
	var readyRows []entities.RedisUsageInbox
	var readyEvents []entities.UsageEvent
	var readyMeta []tokenProcessMeta
	var headerSnapshots []*quota.UsageHeaderSnapshot
	var pluginIdentities []entities.PluginAPIKeyIdentity
	var pluginKeysSeen map[string]struct{}

	if typeErr == nil {
		readyRows = validRows
		readyEvents = events
		readyMeta = normalizedMeta
		for index := range readyEvents {
			if s.pluginAPIKeys != nil && eventIsPluginKey[index] && readyEvents[index].AccessProvider != nil {
				if pluginKeysSeen == nil {
					pluginKeysSeen = make(map[string]struct{})
				}
				if _, exists := pluginKeysSeen[readyEvents[index].APIGroupKey]; !exists {
					pluginKeysSeen[readyEvents[index].APIGroupKey] = struct{}{}
					pluginIdentities = append(pluginIdentities, entities.PluginAPIKeyIdentity{APIGroupKey: readyEvents[index].APIGroupKey, AccessProvider: *readyEvents[index].AccessProvider})
				}
			}
			if eventSnapshots[index] != nil {
				headerSnapshots = append(headerSnapshots, eventSnapshots[index])
			}
		}
	} else {
		readyRows = make([]entities.RedisUsageInbox, 0, len(events))
		readyEvents = make([]entities.UsageEvent, 0, len(events))
		readyMeta = make([]tokenProcessMeta, 0, len(events))
		for index := range normalizedMeta {
			if !normalizedMeta[index].ready {
				continue
			}
			readyRows = append(readyRows, validRows[index])
			readyEvents = append(readyEvents, events[index])
			readyMeta = append(readyMeta, normalizedMeta[index])
			if s.pluginAPIKeys != nil && eventIsPluginKey[index] && events[index].AccessProvider != nil {
				if pluginKeysSeen == nil {
					pluginKeysSeen = make(map[string]struct{})
				}
				if _, exists := pluginKeysSeen[events[index].APIGroupKey]; !exists {
					pluginKeysSeen[events[index].APIGroupKey] = struct{}{}
					pluginIdentities = append(pluginIdentities, entities.PluginAPIKeyIdentity{APIGroupKey: events[index].APIGroupKey, AccessProvider: *events[index].AccessProvider})
				}
			}
			if eventSnapshots[index] != nil {
				// 只收集已准备入库事件的 snapshot，unresolved snapshot 不得提前通知 quota worker。
				headerSnapshots = append(headerSnapshots, eventSnapshots[index])
			}
		}
		if len(readyEvents) == 0 {
			// 本批没有任何可独立提交的 ready 事件时保持原有 failed 语义，等待 unresolved 重试。
			logTokenProcessingBatch(normalizedMeta, "failed", processedRows, 0, len(decodeErrs), failureCounts)
			failureResult := newRedisBatchSyncResult("failed", processedRows)
			// 即使失败状态无法确认，结果也要明确要求等待，不能把未知状态解释成“没有待重试行”。
			failureResult.RetryPending = failureCounts.requiresRetryWait()
			// 已确认丢弃由 service 输出唯一终态告警，runner 读取计数后不得重复输出批次错误。
			failureResult.DiscardedRows = failureCounts.discarded
			return failureResult, joinErrors(decodeErr, typeErr)
		}
	}
	// 后续事务只处理 ready 子集；成功行一旦提交就不会在 unresolved 重试时重复入库。
	validRows = readyRows
	events = readyEvents
	// 单批只固定一个已编译价格快照；普通改价可并发发布下一份，当前批次仍按原价写完。
	feeResolver := s.pricingCatalog.NewResolver()
	if feeErr := applyBatchPricingFees(events, feeResolver); feeErr != nil {
		readyFailures := markRedisInboxRowsProcessFailed(writeDB, validRows, feeErr)
		failureCounts = failureCounts.add(readyFailures)
		failureResult := newRedisBatchSyncResult("failed", processedRows)
		failureResult.RetryPending = failureCounts.requiresRetryWait()
		failureResult.DiscardedRows = failureCounts.discarded
		return failureResult, joinErrors(decodeErr, typeErr, feeErr)
	}

	// usage_events 入库和 inbox processed 标记必须同事务提交，避免标记失败后同一 inbox 重试造成重复事件。
	logrus.WithField("event_count", len(events)).Debug("redis usage events persistence started")
	var result *servicedto.SyncResult
	err := writeDB.Transaction(func(tx *gorm.DB) error {
		var persistErr error
		result, persistErr = s.persistRedisUsageEvents(tx, events)
		if persistErr != nil {
			return persistErr
		}
		// validRows 和 events 按同一循环 append，先固定一一对应关系，再由仓储层按 SQLite 变量上限分批标记。
		processedUpdates := make([]repository.RedisUsageInboxProcessedUpdate, len(validRows))
		for i, row := range validRows {
			processedUpdates[i] = repository.RedisUsageInboxProcessedUpdate{ID: row.ID, EventKey: events[i].EventKey}
		}
		// 所有子批次仍在当前外层事务内；任意标记失败都会连同 usage_events 和前序标记一起回滚。
		if markErr := repository.MarkRedisUsageInboxProcessedBatch(tx, processedUpdates, fetchedAt); markErr != nil {
			return fmt.Errorf("mark redis usage inbox processed: %w", markErr)
		}
		return nil
	})
	// 事务错误或未产出持久化结果时统一走失败路径，避免两个等价分支后续漂移。
	if err != nil || result == nil {
		// 有具体错误时把可重试行标成 process_failed，异常空结果也复用同一保守返回。
		readyFailures := markRedisInboxRowsProcessFailed(writeDB, validRows, err)
		failureCounts = failureCounts.add(readyFailures)
		// 失败返回仍保留本轮已取行数，但不允许 runner 立即忙循环。
		logTokenProcessingBatch(normalizedMeta, "failed", processedRows, 0, len(decodeErrs), failureCounts)
		failureResult := newRedisBatchSyncResult("failed", processedRows)
		// UPDATE 或回读失败时同样保持等待信号，避免调用方仅凭零计数误判已经终止。
		failureResult.RetryPending = failureCounts.requiresRetryWait()
		// 已确认丢弃由逐行日志负责，批次结果只传递真实计数供 runner 去重。
		failureResult.DiscardedRows = failureCounts.discarded
		return failureResult, err
	}
	// 事务已经同时提交 usage_events 与对应 inbox processed，只有此时事件级 Token 日志才代表真实入库事件。
	logCommittedTokenProcessingEvents(events, readyMeta)
	if result.InsertedEvents > 0 {
		if aggregateErr := s.dispatchCommittedUsageEvents(ctx, writeDB, events, headerSnapshots, pluginIdentities); aggregateErr != nil {
			logTokenProcessingBatch(normalizedMeta, "failed", processedRows, result.InsertedEvents, len(decodeErrs), failureCounts)
			failureResult := newRedisBatchSyncResult("failed", processedRows)
			failureResult.RetryPending = failureCounts.requiresRetryWait()
			failureResult.DiscardedRows = failureCounts.discarded
			return failureResult, aggregateErr
		}
	}
	logrus.WithFields(logrus.Fields{
		"processed_rows":  processedRows,
		"inserted_events": result.InsertedEvents,
		"deduped_events":  result.DedupedEvents,
		"status":          result.Status,
	}).Debug("redis usage inbox rows processed")

	// 批次可部分成功：事件正常入库时仍返回 completed_with_warnings 暴露 decode 错误。
	status := result.Status
	returnErr := err
	if decodeErr != nil || typeErr != nil {
		status = "completed_with_warnings"
		// decode 与 identity 查询警告可以同时存在，全部返回给 runner 日志但不回滚已提交 ready 事件。
		returnErr = joinErrors(returnErr, decodeErr, typeErr)
	}
	// 批次汇总同时包含 inbox 处理状态与 Token outcome，字段名明确区分两套状态机。
	logTokenProcessingBatch(normalizedMeta, status, processedRows, result.InsertedEvents, len(decodeErrs), failureCounts)
	return &servicedto.RedisBatchSyncResult{
		// Status 保持原有 completed/completed_with_warnings 语义。
		Status: status,
		// InsertedEvents 保持原有 usage_events 新增数量语义。
		InsertedEvents: result.InsertedEvents,
		// DedupedEvents 保持原有 usage_events 去重数量语义。
		DedupedEvents: result.DedupedEvents,
		// ProcessedRows 使用本轮取出的 inbox 行数，而不是最终写入事件数。
		ProcessedRows: processedRows,
		// BatchFull 只表示本轮取数达到上限，供 runner 判断是否继续 drain。
		BatchFull: processedRows >= redisInboxProcessLimit,
		// 仍有可重试失败行时必须让 runner 等待，避免满批 warning 在毫秒级耗尽五次机会。
		RetryPending: failureCounts.requiresRetryWait(),
		// 已确认丢弃只在 service 逐行告警一次，runner 使用该计数避免重复批次告警。
		DiscardedRows: failureCounts.discarded,
	}, returnErr
}

// applyBatchPricingFees 使用整批连续切片承载费用指针目标，将 2N 次小堆分配合并为 2 次连续切片分配。
func applyBatchPricingFees(events []entities.UsageEvent, feeResolver pricing.Resolver) error {
	costs := make([]float64, len(events))
	avails := make([]bool, len(events))
	for index := range events {
		event := &events[index]
		modelAlias := ""
		if event.ModelAlias != nil {
			modelAlias = *event.ModelAlias
		}
		subject := pricing.NewCanonicalCostSubject(pricing.UsageDimensions{
			APIGroupKey:         event.APIGroupKey,
			Model:               event.Model,
			AuthIndex:           event.AuthIndex,
			ModelAlias:          modelAlias,
			ServiceTier:         event.ServiceTier,
			ResponseServiceTier: event.ResponseServiceTier,
			ReasoningEffort:     event.ReasoningEffort,
			Endpoint:            event.Endpoint,
			ExecutorType:        event.ExecutorType,
		}, helper.UsageTokenCostInput{
			InputTokens:              event.InputTokens,
			OutputTokens:             event.OutputTokens,
			CacheReadTokens:          event.CacheReadTokens,
			CacheCreationTokens:      event.CacheCreationTokens,
			CacheCreationShortTokens: event.CacheCreationShortTokens,
			CacheCreationLongTokens:  event.CacheCreationLongTokens,
		}, event.Timestamp)
		fee := feeResolver.CalculateFee(subject)
		if math.IsNaN(fee.TotalCostUSD) || math.IsInf(fee.TotalCostUSD, 0) {
			return fmt.Errorf("calculate usage event fee: non-finite amount")
		}
		costs[index] = fee.TotalCostUSD
		avails[index] = fee.Available
		event.CostUSD = &costs[index]
		event.CostAvailable = &avails[index]
	}
	return nil
}

// dispatchCommittedUsageEvents 统一在 usage_events 事务提交后分发实时订阅、插件 Key、最近缓存、聚合及配额 Header 快照。
func (s *SyncService) dispatchCommittedUsageEvents(
	ctx context.Context,
	writeDB *gorm.DB,
	events []entities.UsageEvent,
	headerSnapshots []*quota.UsageHeaderSnapshot,
	pluginIdentities []entities.PluginAPIKeyIdentity,
) error {
	// 实时订阅接收已提交事件（缓存热窗摘要并唤醒订阅者）；冷窗或异常仍由数据库补齐。
	if s.usageEventsLive != nil {
		s.usageEventsLive.NotifyUsageEventsCommitted(events)
	}
	if s.pluginAPIKeys != nil && len(pluginIdentities) > 0 {
		// 独立切片只包含真正提交的 ready 事件身份；登记失败不影响用量提交。
		s.pluginAPIKeys.NotifyPluginAPIKeys(append([]entities.PluginAPIKeyIdentity(nil), pluginIdentities...))
	}
	// usage_events 事务已经提交后才通知最近事件缓存，避免缓存看到未落库的数据。
	if s.recentUsage != nil && !s.recentUsage.TryAppend(events) {
		// 缓存队列满只影响 realtime/边界缓存的新鲜度，不能反向阻塞或回滚写入链路。
		logrus.WithField("event_count", len(events)).Warn("recent usage event cache append skipped")
	}
	// usage 与 inbox 状态已经提交后，生产 notifier 只更新 rollups/Identity 内存目标并立即返回。
	if s.usageAggregation != nil {
		// runner 只接收带自增 ID 的事件，不再持有 Header、Quota 或 auth_index 合并状态。
		s.usageAggregation.NotifyUsageEventsCommitted(events)
	} else {
		// 没有 notifier 的兼容构造路径恢复 main 的同步聚合结果。
		if aggregateErr := s.aggregateUsageEventStatsFallback(ctx, writeDB, timeutil.NormalizeStorageTime(s.now())); aggregateErr != nil {
			return aggregateErr
		}
	}
	// 不可变结构化快照交给 Quota service；cache/history fan-out 属于其内部消费职责。
	if s.usageHeaderQuota != nil && len(headerSnapshots) > 0 && !s.usageHeaderQuota.TryAppendUsageHeaderSnapshots(headerSnapshots) {
		// 队列拒绝只影响 quota 新鲜度，不能回滚已经提交的 usage/inbox 状态。
		logrus.WithField("snapshot_count", len(headerSnapshots)).Warn("usage header quota cache append skipped")
	}
	return nil
}

func newRedisBatchSyncResult(status string, processedRows int) *servicedto.RedisBatchSyncResult {
	// 负数输入没有业务意义，统一收敛为 0，避免调用方误报批次大小。
	if processedRows < 0 {
		// 只修正异常输入，不影响正常批次行数。
		processedRows = 0
	}
	// BatchFull 只看取出的原始行数是否达到 service 批次上限。
	batchFull := processedRows >= redisInboxProcessLimit
	// 返回统一填充批次信号的 Redis 处理结果。
	return &servicedto.RedisBatchSyncResult{Status: status, ProcessedRows: processedRows, BatchFull: batchFull}
}

type usageEventTypeResolver struct {
	byIdentity map[usageEventIdentityKey]string
}

type usageEventIdentityKey struct {
	authType entities.UsageIdentityAuthType
	identity string
}

// tokenProcessMeta 只保存路由证明、纯 Token 结果和就绪标志，与 events 切片并行索引，避免按值复制大结构体。
type tokenProcessMeta struct {
	resolution tokenprocessor.HandlerResolution
	result     tokenprocessor.ProcessResult
	ready      bool
}

func (s *SyncService) normalizeRedisUsageEventsInPlace(ctx context.Context, db *gorm.DB, events []entities.UsageEvent) ([]tokenProcessMeta, []int, error) {
	// 结果切片与输入索引一一对应，后续 row/event/snapshot 分区不依赖 append 顺序猜测。
	meta := make([]tokenProcessMeta, len(events))
	var unresolvedIndexes []int
	for index := range events {
		event := &events[index]
		// 已知 executor 保持原合同；未匹配时先尝试完整 accounting，再查询凭证 identity。
		resolution, err := tokenprocessor.ResolveExecutorWithBreakdown(event.ExecutorType, tokenValuesFromUsageEvent(event), event.AccountingVersion, event.TokenBreakdown)
		if err != nil {
			// registry 错误影响全部事件，返回所有索引让调用方按 process_failed 保守处理。
			allIndexes := make([]int, len(events))
			for itemIndex := range events {
				allIndexes[itemIndex] = itemIndex
			}
			return meta, allIndexes, err
		}
		if resolution.NeedsIdentity() {
			// unresolved 槽位也保存初始 resolution，identity 查询失败时仍能统计和记录 unknown executor。
			meta[index] = tokenProcessMeta{resolution: resolution}
			// 只有 executor 未匹配且 accounting 不可用时才进入原有联合键 identity 批量查询。
			unresolvedIndexes = append(unresolvedIndexes, index)
			continue
		}
		// executor 或完整 accounting 已解决的事件原地处理，不受其它事件的 identity 查询失败影响。
		meta[index] = processResolvedUsageEventInPlace(event, resolution)
	}

	if len(unresolvedIndexes) == 0 {
		// 全部事件已解决时完全跳过 usage_identities 查询。
		return meta, nil, nil
	}
	// unresolved 仍按 auth_type+auth_index、active→deleted、每组 500 条执行批量查询，并复用有界内存缓存减少重复扫表。
	resolver, err := s.buildUsageEventTypeResolverByIndexes(ctx, db, events, unresolvedIndexes)
	if err != nil {
		// 返回已完成 ready 槽位和准确 unresolved 索引，调用方可以部分提交而不重复成功事件。
		return meta, unresolvedIndexes, err
	}

	for _, index := range unresolvedIndexes {
		event := &events[index]
		// OAuth 缺 identity 时沿用 provider，API Key 缺 identity 时保持空值并进入 strict default。
		identityType := resolveUsageEventType(event, resolver)
		// 空 executor 与 CPA 固定 unknown 保留原有缺 identity 告警；真正未注册 executor 改由信息更完整的 routing observation 告警一次。
		if identityType == "" && !meta[index].resolution.UnknownExecutor() {
			logrus.WithFields(logrus.Fields{
				"auth_type": event.AuthType,
				"event_key": event.EventKey,
			}).Warn("usage identity type not found for redis usage event")
		}
		// ResolveIdentity 内部再次保证 executor 优先，并只授予 identity_hint 而非 parser_contract。
		resolution, resolveErr := tokenprocessor.ResolveIdentity(event.ExecutorType, identityType)
		if resolveErr != nil {
			return meta, unresolvedIndexes, resolveErr
		}
		meta[index] = processResolvedUsageEventInPlace(event, resolution)
	}
	return meta, nil, nil
}

func processResolvedUsageEventInPlace(event *entities.UsageEvent, resolution tokenprocessor.HandlerResolution) tokenProcessMeta {
	// service 层只做 UsageEvent 与 TokenValues 的机械字段拷贝，协议语义全部进入 tokenprocessor.Process。
	result := tokenprocessor.Process(tokenValuesFromUsageEvent(event), resolution)
	applyTokenProcessResultInPlace(event, result)
	// 归一化阶段只返回纯处理结果；事件日志必须等待 usage_events 与 inbox processed 的共同事务提交。
	return tokenProcessMeta{resolution: resolution, result: result, ready: true}
}

func logCommittedTokenProcessingEvents(events []entities.UsageEvent, meta []tokenProcessMeta) {
	// events 与 meta 保持一一对应，只为已经提交的 ready 事件输出异常告警。
	for i := range meta {
		if !meta[i].ready {
			continue
		}
		logTokenProcessingEvent(&events[i], meta[i])
	}
}

func tokenValuesFromUsageEvent(event *entities.UsageEvent) tokenprocessor.TokenValues {
	// Token-only DTO 明确阻断 model/provider/request 等非 Token 字段进入处理包。
	return tokenprocessor.TokenValues{
		InputTokens:         event.InputTokens,
		OutputTokens:        event.OutputTokens,
		ReasoningTokens:     event.ReasoningTokens,
		CachedTokens:        event.CachedTokens,
		CacheReadTokens:     event.CacheReadTokens,
		CacheReadPresent:    event.CacheReadPresent,
		CacheCreationTokens: event.CacheCreationTokens,
		TotalTokens:         event.TotalTokens,
	}
}

func applyTokenProcessResultInPlace(event *entities.UsageEvent, result tokenprocessor.ProcessResult) {
	// 这里只把纯 Token 结果写回原事件，其他业务字段保持 DecodeRedisUsageMessage 的原值。
	event.InputTokens = result.Tokens.InputTokens
	event.OutputTokens = result.Tokens.OutputTokens
	event.ReasoningTokens = result.Tokens.ReasoningTokens
	event.CachedTokens = result.Tokens.CachedTokens
	event.CacheReadTokens = result.Tokens.CacheReadTokens
	event.CacheCreationTokens = result.Tokens.CacheCreationTokens
	event.TotalTokens = result.Tokens.TotalTokens
	// 下游通知只接收最终统一字段，避免携带已消费的原始 accounting 或再次应用它。
	event.AccountingVersion = nil
	event.TokenBreakdown = nil
}

func logTokenProcessingEvent(event *entities.UsageEvent, item tokenProcessMeta) {
	// 未注册 executor 已有通过校验的 breakdown 时，路由信息只进入批次统计。
	requiresAttention := item.result.Outcome == tokenprocessor.TokenOutcomeCorrected ||
		item.result.Outcome == tokenprocessor.TokenOutcomeAmbiguous ||
		item.result.Outcome == tokenprocessor.TokenOutcomeOverflow ||
		(item.resolution.UnknownExecutor() &&
			item.resolution.EvidenceSource() != tokenprocessor.EvidenceTokenBreakdown)
	if !requiresAttention {
		return
	}

	// 字段只来自已提交事件、opaque 路由证明和纯 Token 结果，不读取 raw message、API key 或 auth_index。
	fields := logrus.Fields{
		"event_key":        event.EventKey,
		"executor_type":    event.ExecutorType,
		"handler_id":       item.resolution.HandlerID(),
		"evidence_source":  item.resolution.EvidenceSource(),
		"token_outcome":    item.result.Outcome,
		"token_actions":    tokenActionLogDetails(item.result.Actions),
		"token_violations": tokenViolationCodes(item.result.Violations),
		"unknown_executor": item.resolution.UnknownExecutor(),
	}
	// identity_type 只有实际执行 fallback 查询时才记录；不输出 auth_index、API key 或凭证正文。
	if item.resolution.EvidenceSource() == tokenprocessor.EvidenceIdentity && item.resolution.IdentityType() != "" {
		fields["identity_type"] = item.resolution.IdentityType()
	}
	logrus.WithFields(fields).Warn("redis usage token event requires attention")
}

func tokenActionLogDetails(actions []tokenprocessor.Action) []logrus.Fields {
	// action 日志只包含 Token 字段、规则和前后数值，不携带请求正文或凭证。
	details := make([]logrus.Fields, 0, len(actions))
	for _, action := range actions {
		details = append(details, logrus.Fields{
			"code":   action.Code,
			"field":  action.Field,
			"before": action.Before,
			"after":  action.After,
			"rule":   action.Rule,
		})
	}
	return details
}

func tokenViolationCodes(violations []tokenprocessor.Violation) []string {
	// 批次与事件日志使用稳定 violation code，详细原因保留在纯结果中供测试和未来诊断扩展。
	codes := make([]string, 0, len(violations))
	for _, violation := range violations {
		codes = append(codes, violation.Code)
	}
	return codes
}

func logTokenProcessingBatch(items []tokenProcessMeta, inboxStatus string, processedRows, successfulEvents, decodeFailed int, failures redisInboxFailureCounts) {
	// 默认 Info 不消费批次汇总，提前跳过逐事件计数和日志 map 分配。
	if !logrus.IsLevelEnabled(logrus.DebugLevel) {
		return
	}
	// outcome map 预先放入全部枚举，零计数也稳定出现在结构化日志中，便于监控直接聚合。
	outcomeCounts := map[string]int{
		string(tokenprocessor.TokenOutcomeValid):         0,
		string(tokenprocessor.TokenOutcomeNormalized):    0,
		string(tokenprocessor.TokenOutcomeCompatibility): 0,
		string(tokenprocessor.TokenOutcomeCorrected):     0,
		string(tokenprocessor.TokenOutcomeAmbiguous):     0,
		string(tokenprocessor.TokenOutcomeOverflow):      0,
	}
	actionCounts := map[string]int{}
	violationCounts := map[string]int{}
	readyCount := 0
	unknownExecutorCount := 0
	for _, item := range items {
		if item.resolution.UnknownExecutor() {
			unknownExecutorCount++
		}
		if !item.ready {
			continue
		}
		readyCount++
		outcomeCounts[string(item.result.Outcome)]++
		for _, action := range item.result.Actions {
			actionCounts[action.Code]++
		}
		for _, violation := range item.result.Violations {
			violationCounts[violation.Code]++
		}
	}

	// 批次统计只供主动排障和本地分析，固定使用 Debug，不能在生产默认 Info 下形成每批日志。
	logrus.WithFields(logrus.Fields{
		"inbox_status":               inboxStatus,
		"inbox_row_count":            processedRows,
		"token_ready_count":          readyCount,
		"token_success_count":        successfulEvents,
		"token_decode_failed_count":  decodeFailed,
		"token_process_failed_count": failures.processFailed,
		"token_discarded_count":      failures.discarded,
		"token_outcome_counts":       outcomeCounts,
		"token_action_counts":        actionCounts,
		"token_violation_counts":     violationCounts,
		"unknown_executor_count":     unknownExecutorCount,
	}).Debug("redis usage token processing summary")
}

func (s *SyncService) buildUsageEventTypeResolverByIndexes(ctx context.Context, db *gorm.DB, events []entities.UsageEvent, indexes []int) (usageEventTypeResolver, error) {
	// 联合键同时包含 auth_type 与 identity，避免相同 auth_index 在 OAuth/API Key 两类凭证间串用类型。
	resolver := usageEventTypeResolver{byIdentity: map[usageEventIdentityKey]string{}}
	keys := redisUsageIdentityKeysByIndexes(events, indexes)
	if len(keys) == 0 {
		return resolver, nil
	}
	if db == nil {
		return resolver, fmt.Errorf("database is nil")
	}

	// 先读取进程内有界身份类型缓存；只缓存已命中的非空映射，未命中键回退 SQLite 批量查询。
	var uncachedKeys []usageEventIdentityKey
	s.identityTypeMu.RLock()
	cacheGen := s.identityTypeGen
	if len(s.identityTypeCache) > 0 {
		for _, key := range keys {
			if usageType, ok := s.identityTypeCache[key]; ok {
				resolver.byIdentity[key] = usageType
			} else {
				uncachedKeys = append(uncachedKeys, key)
			}
		}
	} else {
		uncachedKeys = keys
	}
	s.identityTypeMu.RUnlock()
	if len(uncachedKeys) == 0 {
		return resolver, nil
	}

	// active identity 是当前配置事实，必须先查并拥有高于历史 deleted identity 的优先级。
	activeRows, err := loadRedisUsageIdentityTypeRows(ctx, db, uncachedKeys, false)
	if err != nil {
		return resolver, fmt.Errorf("load active usage identity types for redis usage: %w", err)
	}
	loaded := make(map[usageEventIdentityKey]string, len(activeRows))
	addRedisUsageIdentityTypes(loaded, activeRows)

	// 只为 active 未命中的联合键查历史记录，避免 deleted 数据覆盖仍有效的当前配置。
	missing := missingRedisUsageIdentityKeys(uncachedKeys, loaded)
	if len(missing) > 0 {
		// deleted fallback 只服务历史 inbox；没有历史记录仍由 OAuth/provider 或 API Key strict 规则决定，不能猜测。
		deletedRows, err := loadRedisUsageIdentityTypeRows(ctx, db, missing, true)
		if err != nil {
			return resolver, fmt.Errorf("load deleted usage identity types for redis usage: %w", err)
		}
		addRedisUsageIdentityTypes(loaded, deletedRows)
	}

	if len(loaded) > 0 {
		for key, usageType := range loaded {
			resolver.byIdentity[key] = usageType
		}
		s.identityTypeMu.Lock()
		if s.identityTypeGen == cacheGen {
			if s.identityTypeCache == nil || len(s.identityTypeCache)+len(loaded) > usageIdentityTypeCacheMaxEntries {
				s.identityTypeCache = make(map[usageEventIdentityKey]string, len(loaded))
			}
			for key, usageType := range loaded {
				s.identityTypeCache[key] = usageType
			}
		}
		s.identityTypeMu.Unlock()
	}
	return resolver, nil
}

// Redis usage payload 只有 auth_type/auth_index，这里按 keeper identity 类型批量查出真实 provider type。
func loadRedisUsageIdentityTypeRows(ctx context.Context, db *gorm.DB, keys []usageEventIdentityKey, isDeleted bool) ([]entities.UsageIdentity, error) {
	rows := make([]entities.UsageIdentity, 0)
	// 不同 auth_type 必须拆开查询，SQL 条件才能保持联合键语义而不是只按 identity 匹配。
	keysByAuthType := groupRedisUsageIdentityKeysByAuthType(keys)
	for authType, identities := range keysByAuthType {
		// 每组再按 500 条切分，既保留批量性能，也不触发 SQLite 变量上限导致整批重试。
		for start := 0; start < len(identities); start += redisUsageIdentityTypeLookupBatchSize {
			end := start + redisUsageIdentityTypeLookupBatchSize
			if end > len(identities) {
				end = len(identities)
			}
			var batchRows []entities.UsageIdentity
			// Redis inbox 单批最多可达 1000+ 条，SELECT IN 必须单独限批，避免 SQLite 变量上限导致整批反复 process_failed。
			if err := db.WithContext(ctx).
				Select("auth_type, identity, type, is_deleted").
				Where("auth_type = ? AND identity IN ? AND is_deleted = ?", authType, identities[start:end], isDeleted).
				Find(&batchRows).Error; err != nil {
				return nil, err
			}
			rows = append(rows, batchRows...)
		}
	}
	return rows, nil
}

func addRedisUsageIdentityTypes(byIdentity map[usageEventIdentityKey]string, rows []entities.UsageIdentity) {
	for _, row := range rows {
		identity := strings.TrimSpace(row.Identity)
		usageType := strings.TrimSpace(row.Type)
		if identity != "" && usageType != "" {
			byIdentity[usageEventIdentityKey{authType: row.AuthType, identity: identity}] = usageType
		}
	}
}

func redisUsageIdentityKeysByIndexes(events []entities.UsageEvent, indexes []int) []usageEventIdentityKey {
	seen := make(map[usageEventIdentityKey]struct{}, len(indexes))
	keys := make([]usageEventIdentityKey, 0, len(indexes))
	for _, idx := range indexes {
		event := &events[idx]
		authIndex := strings.TrimSpace(event.AuthIndex)
		if authIndex == "" {
			continue
		}
		authType, ok := redisUsageIdentityAuthType(event.AuthType)
		if !ok {
			continue
		}
		key := usageEventIdentityKey{authType: authType, identity: authIndex}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		keys = append(keys, key)
	}
	return keys
}

func redisUsageIdentityAuthType(authType string) (entities.UsageIdentityAuthType, bool) {
	switch normalizeRedisAuthType(authType) {
	case "oauth":
		return entities.UsageIdentityAuthTypeCredential, true
	case "apikey":
		return entities.UsageIdentityAuthTypeAIProvider, true
	default:
		return 0, false
	}
}

func groupRedisUsageIdentityKeysByAuthType(keys []usageEventIdentityKey) map[entities.UsageIdentityAuthType][]string {
	grouped := make(map[entities.UsageIdentityAuthType][]string)
	for _, key := range keys {
		grouped[key.authType] = append(grouped[key.authType], key.identity)
	}
	return grouped
}

func missingRedisUsageIdentityKeys(keys []usageEventIdentityKey, byIdentity map[usageEventIdentityKey]string) []usageEventIdentityKey {
	missing := make([]usageEventIdentityKey, 0)
	for _, key := range keys {
		if _, ok := byIdentity[key]; ok {
			continue
		}
		missing = append(missing, key)
	}
	return missing
}

// OAuth 优先信任已同步的 credential type；查不到时再沿用历史 provider 兜底。
func resolveUsageEventType(event *entities.UsageEvent, resolver usageEventTypeResolver) string {
	switch normalizeRedisAuthType(event.AuthType) {
	case "oauth":
		if authIndex := strings.TrimSpace(event.AuthIndex); authIndex != "" {
			key := usageEventIdentityKey{authType: entities.UsageIdentityAuthTypeCredential, identity: authIndex}
			if usageType := strings.TrimSpace(resolver.byIdentity[key]); usageType != "" {
				return usageType
			}
		}
		return strings.TrimSpace(event.Provider)
	case "apikey":
		key := usageEventIdentityKey{authType: entities.UsageIdentityAuthTypeAIProvider, identity: strings.TrimSpace(event.AuthIndex)}
		return strings.TrimSpace(resolver.byIdentity[key])
	default:
		return "default"
	}
}

// aggregateUsageEventStatsFallback 只供未注入后台 notifier 的兼容构造路径保留 main 聚合语义。
func (s *SyncService) aggregateUsageEventStatsFallback(ctx context.Context, writeDB *gorm.DB, now time.Time) error {
	// 兼容路径同样逐类尝试；任一结果失败只保留自己的旧水位，不能阻止其它派生结果追赶。
	errs := make([]error, 0, 4)
	if err := repository.AggregateUsageOverviewStats(ctx, writeDB, now); err != nil {
		errs = append(errs, fmt.Errorf("aggregate usage overview stats after redis inbox processing: %w", err))
	}
	if err := repository.AggregateUsageActivityStats(ctx, writeDB, now); err != nil {
		errs = append(errs, fmt.Errorf("aggregate usage activity stats after redis inbox processing: %w", err))
	}
	if err := repository.AggregateUsageLatencyStats(ctx, writeDB, now); err != nil {
		errs = append(errs, fmt.Errorf("aggregate usage latency stats after redis inbox processing: %w", err))
	}
	// Identity 仍使用每行 cursor，但它自己的失败不再反向阻塞三个全局 rollup。
	if err := repository.AggregateUsageIdentityStats(ctx, writeDB, now); err != nil {
		errs = append(errs, fmt.Errorf("aggregate usage identity stats after redis inbox processing: %w", err))
	}
	return joinErrors(errs...)
}

// persistRedisUsageEvents 写入 Redis inbox 解码出的 usage_events。
func (s *SyncService) persistRedisUsageEvents(db *gorm.DB, events []entities.UsageEvent) (*servicedto.SyncResult, error) {
	logrus.WithField("event_count", len(events)).Debug("usage events insert started")
	// InsertUsageEvents 当前不再按 request_id/event_key 去重，Redis 队列中每条消息都入库为独立事件。
	inserted, deduped, err := repository.InsertUsageEvents(db, events)
	if err != nil {
		return &servicedto.SyncResult{Status: "failed"}, fmt.Errorf("insert usage events: %w", err)
	}
	logrus.WithFields(logrus.Fields{
		"inserted_events": inserted,
		"deduped_events":  deduped,
	}).Debug("usage events insert finished")
	return &servicedto.SyncResult{Status: "completed", InsertedEvents: inserted, DedupedEvents: deduped}, nil
}

// validate 只校验当前入口真正需要的依赖；Redis pull/process 不强制要求 metadata client。
func (s *SyncService) validate(syncMetadata bool) error {
	if s == nil {
		return fmt.Errorf("sync service is nil")
	}
	if s.db == nil {
		return fmt.Errorf("sync service database is nil")
	}
	if syncMetadata {
		// 老构造入口可能只传 client，没有单独传 metadataFetcher，这里在使用前补齐。
		if s.metadataFetcher == nil && s.client != nil {
			s.metadataFetcher = s.client
		}
		if s.metadataFetcher == nil {
			return fmt.Errorf("sync service metadata fetcher is nil")
		}
	}
	return nil
}

// redisInboxFailureCounts 同时保存批次计数与逐行真实状态，避免重试判断和事件日志各自猜测数据库结果。
type redisInboxFailureCounts struct {
	processFailed   int
	discarded       int
	statusUncertain bool
}

func (counts redisInboxFailureCounts) add(other redisInboxFailureCounts) redisInboxFailureCounts {
	// 同批 identity 失败与 ready 事务失败可以同时存在，汇总时必须分别累加而不是覆盖。
	counts.processFailed += other.processFailed
	counts.discarded += other.discarded
	// 任一行状态无法确认都必须传递到最终批次，不能被其它成功行或确认计数覆盖。
	counts.statusUncertain = counts.statusUncertain || other.statusUncertain
	return counts
}

func (counts redisInboxFailureCounts) requiresRetryWait() bool {
	// 已确认 process_failed 表示确实要重试；状态未知则按“仍可能要重试”保守等待。
	return counts.processFailed > 0 || counts.statusUncertain
}

// markRedisInboxRowsProcessFailed 复用仓储层批量失败更新接口，将 2N 次逐行往返收敛为批量更新加一次状态回读。
// 达到仓储阈值后会转为 discarded 并逐行输出唯一终态日志；分片失败时保持 statusUncertain 保守语义。
func markRedisInboxRowsProcessFailed(db *gorm.DB, rows []entities.RedisUsageInbox, err error) redisInboxFailureCounts {
	counts := redisInboxFailureCounts{}
	if err == nil || len(rows) == 0 {
		return counts
	}
	updates := make([]repository.RedisUsageInboxFailedUpdate, len(rows))
	ids := make([]int64, len(rows))
	for i, row := range rows {
		updates[i] = repository.RedisUsageInboxFailedUpdate{ID: row.ID, Err: err}
		ids[i] = row.ID
	}
	if markErr := repository.MarkRedisUsageInboxProcessFailedBatch(db, updates); markErr != nil {
		counts.statusUncertain = true
		logrus.WithError(markErr).WithField("inbox_count", len(rows)).Warn("failed to mark redis usage inbox process failure batch")
		return counts
	}
	for start := 0; start < len(ids); start += redisInboxFailureUpdateBatchSize {
		chunkIDs := ids[start:min(start+redisInboxFailureUpdateBatchSize, len(ids))]
		var storedRows []entities.RedisUsageInbox
		if loadErr := db.Select("id, source, message_hash, status, attempt_count, last_error, popped_at").
			Where("id IN ?", chunkIDs).
			Order("id ASC").
			Find(&storedRows).Error; loadErr != nil {
			counts.statusUncertain = true
			logrus.WithError(loadErr).WithField("inbox_count", len(chunkIDs)).Warn("failed to load redis usage inbox after process failure batch")
			continue
		}
		if len(storedRows) != len(chunkIDs) {
			counts.statusUncertain = true
		}
		for _, stored := range storedRows {
			if stored.Status == repository.RedisUsageInboxStatusDiscarded {
				counts.discarded++
				logrus.WithFields(logrus.Fields{
					"inbox_id":      stored.ID,
					"source":        stored.Source,
					"message_hash":  stored.MessageHash,
					"attempt_count": stored.AttemptCount,
					"last_error":    stored.LastError,
					"popped_at":     stored.PoppedAt,
				}).Warn("discarded redis usage inbox row after repeated process failures")
				continue
			}
			if stored.Status == repository.RedisUsageInboxStatusProcessFailed {
				counts.processFailed++
			}
		}
	}
	return counts
}

// firstNonEmpty 返回第一个非空字符串，用于统一处理 CPA 字段缺省优先级。
func firstNonEmpty(values ...string) string {
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed != "" {
			return trimmed
		}
	}
	return ""
}

// joinErrors 合并多个独立同步错误，保留同一轮部分成功/部分失败的上下文。
func joinErrors(errs ...error) error {
	messages := make([]string, 0, len(errs))
	for _, err := range errs {
		if err == nil {
			continue
		}
		messages = append(messages, strings.TrimSpace(err.Error()))
	}
	if len(messages) == 0 {
		return nil
	}
	return fmt.Errorf("%s", strings.Join(messages, "; "))
}
