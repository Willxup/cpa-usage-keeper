package poller

import (
	"context"
	"fmt"
	"sync"
	"time"
	"unsafe"

	"cpa-usage-keeper/internal/repository"
	servicedto "cpa-usage-keeper/internal/service/dto"
	"gorm.io/gorm"
)

// InboxWorkNotifier 在新原始消息写入 inbox 后唤醒本地处理 runner，消除空闲 1s 轮询。
type InboxWorkNotifier interface {
	NotifyWork()
}

// DirectUsageBatchProcessor 定义直写优先、异常溢写 inbox 的批量处理接口，避免 poller 直接依赖 service。
type DirectUsageBatchProcessor interface {
	ProcessRawUsageBatch(ctx context.Context, source string, rawMessages [][]byte) (*servicedto.RedisBatchSyncResult, error)
}

// DirectUsageIngestWriter 在常态路径直接把远端原始 usage 批次送入 usage_events，
// 仅在暂停（价格重算）或失败溢写回 redis_usage_inboxes 时置位挂起标记并唤醒 inbox 处理 runner。
type DirectUsageIngestWriter struct {
	processor      DirectUsageBatchProcessor
	notifier       InboxWorkNotifier
	onInboxChanged func(hasPending bool)
}

func NewDirectUsageIngestWriter(processor DirectUsageBatchProcessor, notifier InboxWorkNotifier, onInboxChanged func(hasPending bool)) *DirectUsageIngestWriter {
	return &DirectUsageIngestWriter{
		processor:      processor,
		notifier:       notifier,
		onInboxChanged: onInboxChanged,
	}
}

func (w *DirectUsageIngestWriter) Insert(ctx context.Context, source string, messages []string, _ time.Time) (int, error) {
	if len(messages) == 0 {
		return 0, nil
	}
	if w == nil || w.processor == nil {
		return 0, fmt.Errorf("direct usage batch processor is nil")
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	// 只读视图切片：ProcessRawUsageBatch 仅读取字节并在需要溢写时复制为 string，避免热路径二次拷贝。
	rawBytes := make([][]byte, len(messages))
	for i, msg := range messages {
		if msg != "" {
			rawBytes[i] = unsafe.Slice(unsafe.StringData(msg), len(msg))
		}
	}
	result, err := w.processor.ProcessRawUsageBatch(ctx, source, rawBytes)
	if result != nil && (result.Status == "spilled" || result.RetryPending) {
		if w.onInboxChanged != nil {
			w.onInboxChanged(true)
		}
		if w.notifier != nil {
			w.notifier.NotifyWork()
		}
		// 批次已安全溢写至 durable inbox，不得返回写入失败以免触发订阅断开或暂停拉取。
		return len(messages), nil
	}
	if err != nil && (result == nil || (result.Status != "completed" && result.Status != "completed_with_warnings" && result.Status != "empty")) {
		return 0, err
	}
	return len(messages), nil
}

type RepositoryRedisInboxWriter struct {
	db         *gorm.DB
	mu         sync.RWMutex
	notifier   InboxWorkNotifier
	onInserted func()
}

// PricingBootstrapInboxWriter 仅供首次升级接收使用，按物理 inbox 列写原始消息。
// 业务就绪后必须改用标准业务 writer，不把旧 queue_key 路径带到日常处理。
type PricingBootstrapInboxWriter struct {
	db         *gorm.DB
	mu         sync.RWMutex
	onInserted func()
}

func NewPricingBootstrapInboxWriter(db *gorm.DB) *PricingBootstrapInboxWriter {
	return &PricingBootstrapInboxWriter{db: db}
}

func (w *PricingBootstrapInboxWriter) SetOnInserted(fn func()) {
	if w == nil {
		return
	}
	w.mu.Lock()
	w.onInserted = fn
	w.mu.Unlock()
}

// Insert 只持久化原消息；列切换与历史 migration 使用同一个 writer 池串行执行。
func (w *PricingBootstrapInboxWriter) Insert(ctx context.Context, source string, messages []string, receivedAt time.Time) (int, error) {
	if len(messages) == 0 {
		return 0, nil
	}
	if w == nil || w.db == nil {
		return 0, fmt.Errorf("pricing bootstrap inbox writer database is nil")
	}
	inserted, err := repository.InsertPricingBootstrapInboxRawMessages(ctx, w.db, source, messages, receivedAt)
	if err == nil && inserted > 0 {
		w.mu.RLock()
		onInserted := w.onInserted
		w.mu.RUnlock()
		if onInserted != nil {
			onInserted()
		}
	}
	return inserted, err
}

func NewRedisInboxWriter(db *gorm.DB) *RepositoryRedisInboxWriter {
	return &RepositoryRedisInboxWriter{db: db}
}

func (w *RepositoryRedisInboxWriter) SetNotifier(notifier InboxWorkNotifier) {
	if w == nil {
		return
	}
	w.mu.Lock()
	w.notifier = notifier
	w.mu.Unlock()
}

func (w *RepositoryRedisInboxWriter) SetOnInserted(fn func()) {
	if w == nil {
		return
	}
	w.mu.Lock()
	w.onInserted = fn
	w.mu.Unlock()
}

func (w *RepositoryRedisInboxWriter) Insert(ctx context.Context, source string, messages []string, receivedAt time.Time) (int, error) {
	if len(messages) == 0 {
		return 0, nil
	}
	if w == nil || w.db == nil {
		return 0, fmt.Errorf("redis inbox writer database is nil")
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	rows, err := repository.InsertRedisUsageInboxRawMessages(w.db.WithContext(ctx), source, messages, receivedAt)
	if err != nil {
		return 0, err
	}
	if len(rows) > 0 {
		w.mu.RLock()
		onInserted := w.onInserted
		notifier := w.notifier
		w.mu.RUnlock()
		if onInserted != nil {
			onInserted()
		}
		if notifier != nil {
			notifier.NotifyWork()
		}
	}
	return len(rows), nil
}

type ControlAwareRedisInboxWriter struct {
	delegate RedisInboxWriter
	observer RedisControlMessageObserver
}

func NewControlAwareRedisInboxWriter(delegate RedisInboxWriter, observer RedisControlMessageObserver) *ControlAwareRedisInboxWriter {
	return &ControlAwareRedisInboxWriter{delegate: delegate, observer: observer}
}

func (w *ControlAwareRedisInboxWriter) Insert(ctx context.Context, source string, messages []string, receivedAt time.Time) (int, error) {
	if w == nil || w.delegate == nil {
		return 0, fmt.Errorf("redis inbox writer delegate is nil")
	}
	if len(messages) == 0 {
		return 0, nil
	}

	// usageMessages 只在遇到需过滤消息时创建，usage-only 热路径直接委托原 slice。
	var usageMessages []string
	filtered := false
	for i, message := range messages {
		if isIgnorableRawPayload(message) {
			if !filtered {
				usageMessages = cloneUsagePrefix(messages, i)
				filtered = true
			}
			continue
		}
		control := ClassifyRedisControlMessage(message)
		if !control.IsControl {
			if filtered {
				usageMessages = append(usageMessages, message)
			}
			continue
		}

		if !filtered {
			usageMessages = cloneUsagePrefix(messages, i)
			filtered = true
		}
		// 控制消息只驱动 metadata 调度状态，不进入 redis_usage_inboxes。
		if w.observer != nil && control.SupportRefresh {
			w.observer.MarkRefreshSupported()
		}
		if w.observer != nil && control.Refresh {
			w.observer.RequestMetadataRefresh()
		}
	}
	if !filtered {
		return w.delegate.Insert(ctx, source, messages, receivedAt)
	}
	if len(usageMessages) == 0 {
		return 0, nil
	}

	return w.delegate.Insert(ctx, source, usageMessages, receivedAt)
}

func cloneUsagePrefix(messages []string, end int) []string {
	usageMessages := make([]string, end, len(messages))
	copy(usageMessages, messages[:end])
	return usageMessages
}

func isIgnorableRawPayload(raw string) bool {
	i := skipJSONWhitespace(raw, 0)
	if i == len(raw) {
		return true
	}
	if !hasLiteralAt(raw, i, "null") {
		return false
	}
	return skipJSONWhitespace(raw, i+len("null")) == len(raw)
}
