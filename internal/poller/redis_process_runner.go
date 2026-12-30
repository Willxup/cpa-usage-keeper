package poller

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	servicedto "cpa-usage-keeper/internal/service/dto"
	"cpa-usage-keeper/internal/timeutil"
	"github.com/sirupsen/logrus"
)

// redisInboxProcessInterval 控制存在待重试行或异常恢复时的退避间隔；空闲且事件驱动唤醒模式下不再每秒盲轮询。
const redisInboxProcessInterval = time.Second

// redisInboxIdleSafetyInterval 在事件驱动模式下兜底巡检，防止外部直写 inbox 长时间不被发现。
const redisInboxIdleSafetyInterval = 30 * time.Second

// RedisProcessSyncer 抽象已有 service.ProcessRedisUsageInbox，避免 process runner 依赖完整 SyncService 类型。
type RedisProcessSyncer interface {
	ProcessRedisUsageInbox(ctx context.Context) (*servicedto.RedisBatchSyncResult, error)
}

// InboxPendingTracker 用原子代际号追踪 durable inbox 是否存在未排空消息，避免布尔标志的并发丢更新竞态。
// gen == 0 表示已确认排空；gen > 0 表示至少发生过一次尚未确认排空的写入。
type InboxPendingTracker struct {
	gen atomic.Uint64
}

// MarkPending 递增非零代际号，标记 durable inbox 存在待处理消息。
func (t *InboxPendingTracker) MarkPending() {
	if t == nil {
		return
	}
	for {
		cur := t.gen.Load()
		next := cur + 1
		if next == 0 {
			next = 1
		}
		if t.gen.CompareAndSwap(cur, next) {
			return
		}
	}
}

// Snapshot 在开始一次 ProcessRedisUsageInbox 之前采样当前写入代际。
func (t *InboxPendingTracker) Snapshot() uint64 {
	if t == nil {
		return 0
	}
	return t.gen.Load()
}

// MarkDrainedIfUnchanged 仅当本轮排空期间无新写入（代际未变）时清零挂起标记；返回是否真正转为空闲。
func (t *InboxPendingTracker) MarkDrainedIfUnchanged(startGen uint64) bool {
	if t == nil {
		return true
	}
	if startGen == 0 {
		return t.gen.Load() == 0
	}
	return t.gen.CompareAndSwap(startGen, 0)
}

// HasPending 返回内存级待处理状态，供聚合与插件 runner 零 SQLite 开销判断是否让路。
func (t *InboxPendingTracker) HasPending() bool {
	if t == nil {
		return false
	}
	return t.gen.Load() != 0
}

type RedisProcessRunner struct {
	syncer RedisProcessSyncer
	now    func() time.Time
	sleep  func(context.Context, time.Duration) bool

	wake        chan struct{}
	eventDriven atomic.Bool

	mu                  sync.Mutex
	running             bool
	processRunning      bool
	inboxPendingTracker *InboxPendingTracker
	onDrained           func()
	lastRunAt           time.Time
	lastError           string
	lastWarning         string
	lastStatus          string
}

func NewRedisProcessRunner(syncer RedisProcessSyncer) *RedisProcessRunner {
	return &RedisProcessRunner{
		syncer: syncer,
		now:    time.Now,
		sleep:  sleepContext,
		wake:   make(chan struct{}, 1),
	}
}

// EnableEventDriven 启用事件驱动空闲等待（收到 NotifyWork 时立即处理，空闲无待重试行时仅保留低频安全兜底）。
func (r *RedisProcessRunner) EnableEventDriven() {
	if r == nil {
		return
	}
	r.eventDriven.Store(true)
}

// SetInboxPendingTracker 绑定原子代际号追踪器：ProcessOnce 仅在采样代际未变更时清零挂起标记并触发 onDrained。
func (r *RedisProcessRunner) SetInboxPendingTracker(tracker *InboxPendingTracker) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.inboxPendingTracker = tracker
	r.mu.Unlock()
}

// SetOnDrained 注册本地 inbox 排空回调：每当一批处理完毕且既不满批也无待重试行（且期间无并发新写入）时触发，
// 供应用层通知聚合/插件 runner 停止让路。
func (r *RedisProcessRunner) SetOnDrained(fn func()) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.onDrained = fn
	r.mu.Unlock()
}

// NotifyWork 在新消息落盘后非阻塞唤醒本地处理循环，消除 0–1000ms 轮询抖动。
func (r *RedisProcessRunner) NotifyWork() {
	if r == nil || r.wake == nil {
		return
	}
	r.eventDriven.Store(true)
	select {
	case r.wake <- struct{}{}:
	default:
	}
}

func (r *RedisProcessRunner) Run(ctx context.Context) error {
	if err := r.validate(); err != nil {
		return err
	}
	r.setRunning(true)
	defer r.setRunning(false)
	logrus.WithField("interval", redisInboxProcessInterval.String()).Info("redis inbox process task started")
	for {
		if ctx.Err() != nil {
			return nil
		}
		result, err := r.ProcessOnce(ctx)
		if err != nil && !errors.Is(err, ErrSyncCompletedWithWarnings) {
			if shouldLogRedisProcessBatchFailure(result, err) {
				r.logBatchFailure(result, err)
			}
		}
		// 满批成功或满批 warning 且无待重试行时立即继续 drain 积压。
		if shouldContinueRedisProcessImmediately(result, err) {
			continue
		}
		if !r.waitNextTurn(ctx, result, err) {
			return nil
		}
	}
}

func (r *RedisProcessRunner) waitNextTurn(ctx context.Context, result *servicedto.RedisBatchSyncResult, err error) bool {
	// 有待重试行或批次失败时必须保留完整 1s 退避间隔，防止短时间内耗尽五次重试机会。
	needsRetryBackoff := (result != nil && result.RetryPending) || (err != nil && !errors.Is(err, ErrSyncCompletedWithWarnings))
	if needsRetryBackoff {
		return r.sleep(ctx, redisInboxProcessInterval)
	}
	// 非事件驱动模式（或测试替换了 sleep hook）继续使用可唤醒的 1s 等待，保证现有测试契约稳定。
	delay := redisInboxProcessInterval
	if r.eventDriven.Load() {
		delay = redisInboxIdleSafetyInterval
	}
	if r.sleep != nil {
		// 若已有新数据写入且使用默认 sleep，立即返回避免无效等待。
		select {
		case <-r.wake:
			return ctx.Err() == nil
		default:
		}
	}
	return r.sleepOrWake(ctx, delay)
}

func (r *RedisProcessRunner) sleepOrWake(ctx context.Context, delay time.Duration) bool {
	// 测试通过替换 r.sleep 断言精确等待时长时，走 r.sleep；生产路径走可被 NotifyWork 打断的 timer+select。
	if r.sleep != nil && !r.eventDriven.Load() {
		return r.sleep(ctx, delay)
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-r.wake:
		return ctx.Err() == nil
	case <-timer.C:
		return true
	}
}

func shouldLogRedisProcessBatchFailure(result *servicedto.RedisBatchSyncResult, err error) bool {
	if !shouldLogSyncError(err) {
		return false
	}
	if result == nil {
		return true
	}
	if result.RetryPending || result.DiscardedRows > 0 {
		return false
	}
	return true
}

func shouldContinueRedisProcessImmediately(result *servicedto.RedisBatchSyncResult, err error) bool {
	if result == nil || !result.BatchFull || result.RetryPending {
		return false
	}
	if err != nil && !errors.Is(err, ErrSyncCompletedWithWarnings) {
		return false
	}
	return true
}

func (r *RedisProcessRunner) ProcessOnce(ctx context.Context) (*servicedto.RedisBatchSyncResult, error) {
	if err := r.validate(); err != nil {
		return nil, err
	}
	r.mu.Lock()
	if r.processRunning {
		r.mu.Unlock()
		return nil, ErrSyncAlreadyRunning
	}
	r.processRunning = true
	tracker := r.inboxPendingTracker
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.processRunning = false
		r.mu.Unlock()
	}()
	// 在读取 inbox 之前先采样写入代际，防止中途并发溢写被本轮排空回调误清零。
	startGen := tracker.Snapshot()
	result, err := r.syncer.ProcessRedisUsageInbox(ctx)
	returnErr := err
	if err != nil && result != nil && result.Status != "" && result.Status != "failed" {
		returnErr = fmt.Errorf("%w: %v", ErrSyncCompletedWithWarnings, err)
	}
	if result == nil && ctx.Err() != nil && errors.Is(err, ctx.Err()) {
		return nil, err
	}
	r.recordProcessResult(result, err)
	if result != nil && !result.BatchFull && !result.RetryPending && (returnErr == nil || errors.Is(returnErr, ErrSyncCompletedWithWarnings)) {
		if tracker == nil || tracker.MarkDrainedIfUnchanged(startGen) {
			r.mu.Lock()
			onDrained := r.onDrained
			r.mu.Unlock()
			if onDrained != nil {
				onDrained()
			}
		}
	}
	return result, returnErr
}

func (r *RedisProcessRunner) Status() Status {
	r.mu.Lock()
	defer r.mu.Unlock()
	return Status{
		Running:     r.running,
		LastRunAt:   r.lastRunAt,
		LastError:   r.lastError,
		LastWarning: r.lastWarning,
		LastStatus:  r.lastStatus,
		SyncRunning: r.processRunning,
	}
}

func (r *RedisProcessRunner) recordProcessResult(result *servicedto.RedisBatchSyncResult, err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lastRunAt = timeutil.NormalizeStorageTime(r.now())
	status := ""
	if result != nil {
		status = result.Status
	}
	if status == "" && err == nil {
		status = "completed"
	}
	r.lastStatus = status
	r.lastError = ""
	r.lastWarning = ""
	if err != nil {
		if result != nil && result.Status != "" && result.Status != "failed" {
			r.lastWarning = err.Error()
		} else {
			r.lastError = err.Error()
		}
	}
}

func (r *RedisProcessRunner) logBatchFailure(result *servicedto.RedisBatchSyncResult, err error) {
	fields := logrus.Fields{"status": "", "empty": false, "inserted_events": 0, "deduped_events": 0, "processed_rows": 0, "batch_full": false}
	if result != nil {
		fields["status"] = result.Status
		fields["empty"] = result.Empty
		fields["inserted_events"] = result.InsertedEvents
		fields["deduped_events"] = result.DedupedEvents
		fields["processed_rows"] = result.ProcessedRows
		fields["batch_full"] = result.BatchFull
	}
	logrus.WithError(err).WithFields(fields).Error("redis process batch failed")
}

func (r *RedisProcessRunner) setRunning(running bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.running = running
}

func (r *RedisProcessRunner) validate() error {
	if r == nil {
		return fmt.Errorf("redis process runner is nil")
	}
	if r.syncer == nil {
		return fmt.Errorf("redis process syncer is nil")
	}
	if r.now == nil {
		r.now = time.Now
	}
	if r.sleep == nil {
		r.sleep = sleepContext
	}
	if r.wake == nil {
		r.wake = make(chan struct{}, 1)
	}
	return nil
}

type RedisPoller struct {
	ingest  *RedisIngestRunner
	process *RedisProcessRunner
}

func NewRedisPoller(ingest *RedisIngestRunner, process *RedisProcessRunner) *RedisPoller {
	return &RedisPoller{ingest: ingest, process: process}
}

func (p *RedisPoller) Status() Status {
	if p == nil {
		return Status{}
	}
	ingestStatus := Status{}
	if p.ingest != nil {
		ingestStatus = p.ingest.Status()
	}
	processStatus := Status{}
	if p.process != nil {
		processStatus = p.process.Status()
	}
	status := ingestStatus
	if processStatus.LastRunAt.After(status.LastRunAt) {
		status.LastRunAt = processStatus.LastRunAt
		status.LastStatus = processStatus.LastStatus
	}
	if status.LastError != "" && processStatus.LastError != "" {
		status.LastError += "; " + processStatus.LastError
	} else if processStatus.LastError != "" {
		status.LastError = processStatus.LastError
	}
	if processStatus.LastWarning != "" {
		status.LastWarning = processStatus.LastWarning
	}
	status.Running = ingestStatus.Running || processStatus.Running
	status.SyncRunning = ingestStatus.SyncRunning || processStatus.SyncRunning
	return status
}

func sleepContext(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
