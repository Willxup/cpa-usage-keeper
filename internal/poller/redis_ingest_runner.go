package poller

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"sync"
	"time"

	"cpa-usage-keeper/internal/cpa"
	"cpa-usage-keeper/internal/timeutil"
	"github.com/sirupsen/logrus"
)

var errRedisIngestInboxWrite = errors.New("redis ingest inbox write failed")

type RedisIngestRunnerConfig struct {
	// ShutdownWriter 只接收关停时尚未开始处理的原始消息，下次启动再消费。
	ShutdownWriter     RedisInboxWriter
	IdleInterval       time.Duration
	BatchSize          int
	HTTPBackoffInitial time.Duration
	HTTPBackoffMax     time.Duration
	// SubscribeBatchIdleWindow 与 SubscribeBatchMaxWindow 允许测试或调用方覆盖自适应批合并窗口；<=0 使用默认值。
	SubscribeBatchIdleWindow time.Duration
	SubscribeBatchMaxWindow  time.Duration
}

type RedisIngestRunner struct {
	subscribeSource         UsageSubscriptionSource
	redisSource             UsagePullSource
	httpSource              UsagePullSource
	writer                  RedisInboxWriter
	controlObserver         RedisControlMessageObserver
	config                  RedisIngestRunnerConfig
	now                     func() time.Time
	sleep                   func(context.Context, time.Duration) bool
	failureBackoff          *RedisIngestBackoff
	startupAllFailedBackoff *RedisIngestBackoff

	mu          sync.Mutex
	running     bool
	mode        RedisIngestSyncMode
	subState    RedisIngestSubState
	lastRunAt   time.Time
	lastError   string
	lastWarning string
	lastStatus  string
}

func NewRedisIngestRunner(sub UsageSubscriptionSource, redis UsagePullSource, http UsagePullSource, writer RedisInboxWriter, cfg RedisIngestRunnerConfig) *RedisIngestRunner {
	return &RedisIngestRunner{
		subscribeSource:         sub,
		redisSource:             redis,
		httpSource:              http,
		writer:                  writer,
		config:                  cfg,
		now:                     time.Now,
		sleep:                   sleepContext,
		failureBackoff:          NewRedisIngestBackoff(resolvePositiveDuration(cfg.HTTPBackoffInitial, time.Second), resolvePositiveDuration(cfg.HTTPBackoffMax, 30*time.Second)),
		startupAllFailedBackoff: NewRedisIngestBackoff(RedisIngestAllFailedRetryInitial, 30*time.Second),
		mode:                    RedisIngestSyncModeUnknown,
		subState:                RedisIngestSubStateStarting,
	}
}

func (r *RedisIngestRunner) SetControlMessageObserver(observer RedisControlMessageObserver) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.controlObserver = observer
}

func (r *RedisIngestRunner) onConnectionEstablished() {
	r.mu.Lock()
	observer := r.controlObserver
	r.mu.Unlock()
	if observer != nil {
		observer.NotifyIngestConnected()
	}
}

type redisIngestConnectionSource uint8

const (
	redisIngestConnectionNone redisIngestConnectionSource = iota
	redisIngestConnectionRedis
	redisIngestConnectionHTTP
)

func (r *RedisIngestRunner) markConnectionEstablished(current *redisIngestConnectionSource, source redisIngestConnectionSource) {
	if current == nil || *current == source {
		return
	}
	*current = source
	r.onConnectionEstablished()
}

func markConnectionUnavailable(current *redisIngestConnectionSource, source redisIngestConnectionSource) {
	if current != nil && *current == source {
		*current = redisIngestConnectionNone
	}
}

// Run 执行“启动探测 → 选定长期模式 → 异常退出重探测”主状态机，由单一 goroutine 串行驱动远端拉取。
func (r *RedisIngestRunner) Run(parent context.Context) error {
	if err := r.validate(); err != nil {
		return err
	}
	ctx, finish := newIngestContext(parent)
	defer finish()
	r.setRunning(true)
	defer r.setRunning(false)
	defer r.closePullSources()

	for {
		if ctx.Err() != nil {
			return nil
		}
		r.recordState(RedisIngestSyncModeUnknown, RedisIngestSubStateStarting, "starting", "", "")

		// 启动探测 1：优先尝试 Redis SUBSCRIBE usage。
		sub, subErr := r.subscribeSource.Subscribe(ctx)
		if subErr == nil {
			r.startupAllFailedBackoff.Reset()
			r.onConnectionEstablished()
			r.recordState(RedisIngestSyncModeSubscribe, RedisIngestSubStateSubscribeBackfill, "subscribe_connected", "", "")
			if err := r.runSubscribeMode(ctx, sub); err != nil && !errors.Is(err, context.Canceled) {
				r.recordError("subscribe_stopped", err)
			}
			continue
		}
		r.recordWarning("subscribe_unavailable", subErr)

		// 启动探测 2：仅当 subscribe 不是传输层不可达或认证失败时再试 Redis LPOP，避免对同一黑洞地址重复等待超时。
		var redisErr error
		if shouldShortCircuitRedisPullAfterSubscribeFailure(subErr) {
			redisErr = fmt.Errorf("redis pull skipped after subscribe transport failure: %w", subErr)
		} else {
			var redisCount int
			redisCount, redisErr = r.pullAndWrite(ctx, RedisIngestSourceRedisPull, r.redisSource)
			if redisErr == nil {
				r.startupAllFailedBackoff.Reset()
				r.failureBackoff.Reset()
				r.onConnectionEstablished()
				r.recordState(RedisIngestSyncModeRedisPull, RedisIngestSubStateRedisPullActive, pullStatus(redisCount), "", "")
				if err := r.runRedisPullMode(ctx); err != nil && !errors.Is(err, context.Canceled) {
					r.recordError("redis_pull_stopped", err)
				}
				continue
			}
			if errors.Is(redisErr, errRedisIngestInboxWrite) {
				if !r.pauseAfterInboxWriteFailure(ctx, "redis_inbox_write_failed", redisErr) {
					return nil
				}
				continue
			}
			r.recordWarning("redis_pull_unavailable", redisErr)
		}

		// 启动探测 3：HTTP usage queue 作为最终兜底模式。
		httpCount, httpErr := r.pullAndWrite(ctx, RedisIngestSourceHTTPPull, r.httpSource)
		if httpErr == nil {
			r.startupAllFailedBackoff.Reset()
			r.failureBackoff.Reset()
			r.onConnectionEstablished()
			r.recordState(RedisIngestSyncModeHTTPPull, RedisIngestSubStateHTTPPullActive, pullStatus(httpCount), "", "")
			if err := r.runHTTPPullMode(ctx); err != nil && !errors.Is(err, context.Canceled) {
				r.recordError("http_pull_stopped", err)
			}
			continue
		}
		if errors.Is(httpErr, errRedisIngestInboxWrite) {
			if !r.pauseAfterInboxWriteFailure(ctx, "http_inbox_write_failed", httpErr) {
				return nil
			}
			continue
		}

		// 三入口全失败：独立从 10s 起指数退避至 30s。
		joined := errors.Join(subErr, redisErr, httpErr)
		delay := r.startupAllFailedBackoff.NextDelay()
		r.recordError("startup_failed", joined)
		logrus.WithError(joined).WithField("retry_after", delay.String()).Debug("redis ingest startup retry scheduled")
		if !r.sleep(ctx, delay) {
			return nil
		}
	}
}

func (r *RedisIngestRunner) closePullSources() {
	if closer, ok := r.redisSource.(interface{ Close() error }); ok {
		_ = closer.Close()
	}
}

// shouldShortCircuitRedisPullAfterSubscribeFailure 判断 subscribe 失败是否已证明同一 RESP 端点的
// 认证或 TCP 建连不可达，从而跳过对相同地址的重复 LPOP 探测；业务能力错误（如不支持 subscribe）仍会继续尝试 LPOP。
func shouldShortCircuitRedisPullAfterSubscribeFailure(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, cpa.ErrRedisQueueAuth) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return true
	}
	var opErr *net.OpError
	return errors.As(err, &opErr)
}

func (r *RedisIngestRunner) runSubscribeMode(ctx *ingestContext, sub UsageSubscription) error {
	current := sub
	defer func() { _ = current.Close() }()

	for {
		if err := r.backfillAfterSubscribe(ctx); err != nil {
			_ = current.Close()
			if !r.pauseAfterInboxWriteFailure(ctx, "redis_inbox_write_failed", err) {
				return context.Canceled
			}
			return nil
		}
		for {
			r.recordState(RedisIngestSyncModeSubscribe, RedisIngestSubStateSubscribeReceiving, "subscribing", "", "")
			err := r.receiveSubscribeBatches(ctx, current)
			if err == nil {
				continue
			}
			if errors.Is(err, context.Canceled) {
				return err
			}
			if errors.Is(err, errRedisIngestInboxWrite) {
				_ = current.Close()
				if !r.pauseAfterInboxWriteFailure(ctx, "redis_inbox_write_failed", err) {
					return context.Canceled
				}
				return nil
			}
			r.recordError("subscribe_disconnected", err)
			_ = current.Close()
			reconnected, err := r.runSubscribeDegradedPolling(ctx)
			if err != nil {
				return err
			}
			current = reconnected
			break
		}
	}
}

func (r *RedisIngestRunner) backfillAfterSubscribe(ctx *ingestContext) error {
	r.recordState(RedisIngestSyncModeSubscribe, RedisIngestSubStateSubscribeBackfill, "subscribe_backfill", "", "")
	redisCount, redisBatches, err := r.drainBackfillSource(ctx, RedisIngestSourceRedisPull, r.redisSource)
	if err == nil {
		r.failureBackoff.Reset()
		logrus.WithFields(logrus.Fields{"message_count": redisCount, "batch_count": redisBatches}).Info("redis subscribe backfill used redis pull")
		return nil
	}
	if errors.Is(err, errRedisIngestInboxWrite) {
		return err
	}
	r.recordWarning("subscribe_backfill_redis_failed", err)
	httpCount, httpBatches, err := r.drainBackfillSource(ctx, RedisIngestSourceHTTPPull, r.httpSource)
	if err == nil {
		r.failureBackoff.Reset()
		logrus.WithFields(logrus.Fields{"message_count": httpCount, "batch_count": httpBatches}).Info("redis subscribe backfill used http pull")
		return nil
	}
	if errors.Is(err, errRedisIngestInboxWrite) {
		return err
	}
	r.recordWarning("subscribe_backfill_failed", err)
	return nil
}

func (r *RedisIngestRunner) drainBackfillSource(ctx *ingestContext, sourceName string, source UsagePullSource) (int, int, error) {
	total := 0
	batches := 0
	for {
		count, err := r.pullAndWrite(ctx, sourceName, source)
		if err != nil {
			return total, batches, err
		}
		if count == 0 {
			return total, batches, nil
		}
		total += count
		batches++
		if !r.pulledFullBatch(count) {
			return total, batches, nil
		}
	}
}

// receiveSubscribeBatches 阻塞等待首条订阅推送，随后使用自适应空闲/最大窗口合并突发消息再批量落盘：
// 低负载下约 50ms 即可落盘，高并发下最长 250ms 或满 BatchSize 立即刷盘。
func (r *RedisIngestRunner) receiveSubscribeBatches(ctx *ingestContext, sub UsageSubscription) error {
	first, err := ctx.receive(ctx, sub)
	if err != nil {
		return err
	}
	batch := []string{first}
	if len(batch) >= r.config.BatchSize {
		return r.writeSubscribeBatch(ctx, batch)
	}

	idleWindow := resolvePositiveDuration(r.config.SubscribeBatchIdleWindow, redisIngestSubscribeBatchIdleWindow)
	maxWindow := resolvePositiveDuration(r.config.SubscribeBatchMaxWindow, redisIngestSubscribeBatchMaxWindow)
	if idleWindow > maxWindow {
		idleWindow = maxWindow
	}
	maxDeadline := time.Now().Add(maxWindow)

	for len(batch) < r.config.BatchSize {
		remaining := time.Until(maxDeadline)
		if remaining <= 0 {
			break
		}
		wait := min(idleWindow, remaining)
		stepCtx, cancel := context.WithTimeout(ctx, wait)
		message, recvErr := ctx.receive(stepCtx, sub)
		cancel()
		if recvErr != nil {
			// 空闲超时只结束本批。写库期间即使发生关停，也要继续接收已缓冲的下一批。
			if errors.Is(recvErr, context.DeadlineExceeded) {
				break
			}
			if writeErr := r.writeSubscribeBatch(ctx, batch); writeErr != nil {
				return writeErr
			}
			return recvErr
		}
		batch = append(batch, message)
	}
	return r.writeSubscribeBatch(ctx, batch)
}

func (r *RedisIngestRunner) writeSubscribeBatch(ctx *ingestContext, batch []string) error {
	if len(batch) == 0 {
		return nil
	}
	inserted, err := r.writeBatch(ctx, RedisIngestSourceSubscribe, batch)
	if err != nil {
		return fmt.Errorf("%w: %v", errRedisIngestInboxWrite, err)
	}
	if logrus.IsLevelEnabled(logrus.DebugLevel) {
		logrus.WithFields(logrus.Fields{"message_count": len(batch), "inserted_count": inserted}).Debug("redis subscribe messages received")
	}
	return nil
}

// runFallbackPolling 统一驱动“优先 Redis pull、失败降级 HTTP pull、按固定间隔探测恢复”的轮询循环，
// 同时服务于 subscribe_degraded_polling 和固定 redis_pull 两种长期模式。
type fallbackPollingPolicy struct {
	mode               RedisIngestSyncMode
	activeSubState     RedisIngestSubState
	degradedSubState   RedisIngestSubState
	activeStatus       string
	degradedStatus     string
	redisFailedStatus  string
	httpFailedStatus   string
	bothFailedStatus   string
	redisRecoverStatus string
	probeSubscribe     bool
}

func (r *RedisIngestRunner) runSubscribeDegradedPolling(ctx *ingestContext) (UsageSubscription, error) {
	return r.runFallbackPolling(ctx, fallbackPollingPolicy{
		mode:               RedisIngestSyncModeSubscribe,
		activeSubState:     RedisIngestSubStateSubscribeDegradedPolling,
		degradedSubState:   RedisIngestSubStateSubscribeDegradedPolling,
		activeStatus:       "subscribe_degraded_polling",
		degradedStatus:     "subscribe_degraded_polling",
		redisFailedStatus:  "subscribe_degraded_redis_failed",
		httpFailedStatus:   "subscribe_degraded_http_failed",
		bothFailedStatus:   "subscribe_degraded_failed",
		redisRecoverStatus: "subscribe_degraded_redis_recovery_failed",
		probeSubscribe:     true,
	}, redisIngestConnectionNone)
}

func (r *RedisIngestRunner) runRedisPullMode(ctx *ingestContext) error {
	_, err := r.runFallbackPolling(ctx, fallbackPollingPolicy{
		mode:               RedisIngestSyncModeRedisPull,
		activeSubState:     RedisIngestSubStateRedisPullActive,
		degradedSubState:   RedisIngestSubStateRedisPullDegradedHTTP,
		activeStatus:       "redis_pull",
		degradedStatus:     "redis_degraded_http",
		redisFailedStatus:  "redis_pull_failed",
		httpFailedStatus:   "redis_degraded_http_failed",
		bothFailedStatus:   "redis_pull_and_http_failed",
		redisRecoverStatus: "redis_recovery_failed",
		probeSubscribe:     false,
	}, redisIngestConnectionRedis)
	return err
}

func (r *RedisIngestRunner) runFallbackPolling(ctx *ingestContext, policy fallbackPollingPolicy, initialSource redisIngestConnectionSource) (UsageSubscription, error) {
	connectionSource := initialSource
	redisDegraded := false
	nextRedisRetryAt := time.Time{}
	nextSubscribeRetryAt := time.Time{}
	if policy.probeSubscribe {
		nextSubscribeRetryAt = r.now().Add(redisIngestRecoveryRetryInterval)
	}

	nextRecoveryAt := func() time.Time {
		var earliest time.Time
		if policy.probeSubscribe && !nextSubscribeRetryAt.IsZero() {
			earliest = nextSubscribeRetryAt
		}
		if redisDegraded && !nextRedisRetryAt.IsZero() && (earliest.IsZero() || nextRedisRetryAt.Before(earliest)) {
			earliest = nextRedisRetryAt
		}
		return earliest
	}

	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}

		if redisDegraded {
			r.recordState(policy.mode, policy.degradedSubState, policy.degradedStatus, "", "")
		} else {
			r.recordState(policy.mode, policy.activeSubState, policy.activeStatus, "", "")
		}

		// 若处于订阅降级模式且已到恢复点，先探测重新建立 subscribe 连接。
		if policy.probeSubscribe && !r.now().Before(nextSubscribeRetryAt) {
			sub, err := r.subscribeSource.Subscribe(ctx)
			if err == nil {
				r.recordState(RedisIngestSyncModeSubscribe, RedisIngestSubStateSubscribeBackfill, "subscribe_reconnected", "", "")
				r.onConnectionEstablished()
				logrus.Debug("redis ingest subscribe reconnected")
				return sub, nil
			}
			r.recordWarning("subscribe_reconnect_failed", err)
			nextSubscribeRetryAt = r.now().Add(redisIngestRecoveryRetryInterval)
		}

		// 当 Redis 处于降级冷却期时，不再每 1s 拨号坏掉的 Redis，仅在到达 30s 恢复点时探测一次。
		if redisDegraded {
			if !r.now().Before(nextRedisRetryAt) {
				count, err := r.pullAndWrite(ctx, RedisIngestSourceRedisPull, r.redisSource)
				if err == nil {
					r.failureBackoff.Reset()
					redisDegraded = false
					nextRedisRetryAt = time.Time{}
					r.recordState(policy.mode, policy.activeSubState, pullStatus(count), "", "")
					r.recordAvailable(policy.mode, policy.activeSubState, pullStatus(count), count)
					r.markConnectionEstablished(&connectionSource, redisIngestConnectionRedis)
					if r.pulledFullBatch(count) {
						continue
					}
					if !r.sleepWithOptionalClamp(ctx, r.config.IdleInterval, nextRecoveryAt()) {
						return nil, context.Canceled
					}
					continue
				}
				if errors.Is(err, errRedisIngestInboxWrite) {
					if !r.pauseAfterInboxWriteFailure(ctx, "redis_inbox_write_failed", err) {
						return nil, context.Canceled
					}
					continue
				}
				r.recordWarning(policy.redisRecoverStatus, err)
				nextRedisRetryAt = r.now().Add(redisIngestRecoveryRetryInterval)
			}

			count, err := r.pullAndWrite(ctx, RedisIngestSourceHTTPPull, r.httpSource)
			if err == nil {
				r.markConnectionEstablished(&connectionSource, redisIngestConnectionHTTP)
				r.recordAvailable(policy.mode, policy.degradedSubState, pullStatus(count), count)
				r.failureBackoff.Reset()
				if r.pulledFullBatch(count) {
					continue
				}
				if !r.sleepWithOptionalClamp(ctx, r.config.IdleInterval, nextRecoveryAt()) {
					return nil, context.Canceled
				}
				continue
			}
			if errors.Is(err, errRedisIngestInboxWrite) {
				if !r.pauseAfterInboxWriteFailure(ctx, "redis_inbox_write_failed", err) {
					return nil, context.Canceled
				}
				continue
			}
			markConnectionUnavailable(&connectionSource, redisIngestConnectionHTTP)
			delay := r.failureBackoff.NextDelay()
			r.recordError(policy.httpFailedStatus, err)
			if !r.sleepWithOptionalClamp(ctx, delay, nextRecoveryAt()) {
				return nil, context.Canceled
			}
			continue
		}

		// 正常优先走 Redis pull。
		count, err := r.pullAndWrite(ctx, RedisIngestSourceRedisPull, r.redisSource)
		if err == nil {
			r.recordAvailable(policy.mode, policy.activeSubState, pullStatus(count), count)
			r.markConnectionEstablished(&connectionSource, redisIngestConnectionRedis)
			r.failureBackoff.Reset()
			if r.pulledFullBatch(count) {
				continue
			}
			if !r.sleepWithOptionalClamp(ctx, r.config.IdleInterval, nextRecoveryAt()) {
				return nil, context.Canceled
			}
			continue
		}
		if errors.Is(err, errRedisIngestInboxWrite) {
			if !r.pauseAfterInboxWriteFailure(ctx, "redis_inbox_write_failed", err) {
				return nil, context.Canceled
			}
			continue
		}

		redisErr := err
		markConnectionUnavailable(&connectionSource, redisIngestConnectionRedis)
		r.recordWarning(policy.redisFailedStatus, redisErr)

		// Redis 失败后立即切 HTTP 兜底，成功后进入 30s Redis 冷却期避免 1Hz 拨号风暴。
		count, err = r.pullAndWrite(ctx, RedisIngestSourceHTTPPull, r.httpSource)
		if err == nil {
			r.markConnectionEstablished(&connectionSource, redisIngestConnectionHTTP)
			r.failureBackoff.Reset()
			redisDegraded = true
			nextRedisRetryAt = r.now().Add(redisIngestRecoveryRetryInterval)
			r.recordState(policy.mode, policy.degradedSubState, pullStatus(count), "", "")
			r.recordAvailable(policy.mode, policy.degradedSubState, pullStatus(count), count)
			if r.pulledFullBatch(count) {
				continue
			}
			if !r.sleepWithOptionalClamp(ctx, r.config.IdleInterval, nextRecoveryAt()) {
				return nil, context.Canceled
			}
			continue
		}
		if errors.Is(err, errRedisIngestInboxWrite) {
			if !r.pauseAfterInboxWriteFailure(ctx, "redis_inbox_write_failed", err) {
				return nil, context.Canceled
			}
			continue
		}
		markConnectionUnavailable(&connectionSource, redisIngestConnectionHTTP)
		delay := r.failureBackoff.NextDelay()
		r.recordError(policy.bothFailedStatus, errors.Join(redisErr, err))
		if !r.sleepWithOptionalClamp(ctx, delay, nextRecoveryAt()) {
			return nil, context.Canceled
		}
	}
}

func (r *RedisIngestRunner) runHTTPPullMode(ctx *ingestContext) error {
	connectionSource := redisIngestConnectionHTTP
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		r.recordState(RedisIngestSyncModeHTTPPull, RedisIngestSubStateHTTPPullActive, "http_pull", "", "")
		count, err := r.pullAndWrite(ctx, RedisIngestSourceHTTPPull, r.httpSource)
		if err == nil {
			r.markConnectionEstablished(&connectionSource, redisIngestConnectionHTTP)
			r.recordRecovery(RedisIngestSyncModeHTTPPull, RedisIngestSubStateHTTPPullActive, "http_pull_recovered", count)
			r.failureBackoff.Reset()
			if r.pulledFullBatch(count) {
				continue
			}
			if !r.sleep(ctx, r.config.IdleInterval) {
				return context.Canceled
			}
			continue
		}
		if !errors.Is(err, errRedisIngestInboxWrite) {
			markConnectionUnavailable(&connectionSource, redisIngestConnectionHTTP)
		}
		delay := r.failureBackoff.NextDelay()
		r.recordError("http_pull_failed", err)
		if !r.sleep(ctx, delay) {
			return context.Canceled
		}
	}
}

func (r *RedisIngestRunner) writeBatch(ctx *ingestContext, source string, messages []string) (int, error) {
	writer := r.writer
	if ctx.Err() != nil && r.config.ShutdownWriter != nil {
		writer = r.config.ShutdownWriter
	}
	return writer.Insert(ctx.write, source, messages, timeutil.NormalizeStorageTime(r.now()))
}

func (r *RedisIngestRunner) pullAndWrite(ctx *ingestContext, sourceName string, source UsagePullSource) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if source == nil {
		return 0, fmt.Errorf("%s source is nil", sourceName)
	}
	messages, err := source.Pull(ctx)
	if err != nil {
		return 0, err
	}
	writeSourceName := sourceName
	if sourceNamer, ok := source.(UsagePullSourceNamer); ok {
		if dynamicSourceName := strings.TrimSpace(sourceNamer.SourceName()); dynamicSourceName != "" {
			writeSourceName = dynamicSourceName
		}
	}
	if logrus.IsLevelEnabled(logrus.DebugLevel) {
		logrus.WithFields(logrus.Fields{"source": writeSourceName, "message_count": len(messages)}).Debug("redis ingest pulled usage messages")
	}
	if len(messages) == 0 {
		return 0, nil
	}
	inserted, err := r.writeBatch(ctx, writeSourceName, messages)
	if err != nil {
		return 0, fmt.Errorf("%w: %v", errRedisIngestInboxWrite, err)
	}
	if logrus.IsLevelEnabled(logrus.DebugLevel) {
		logrus.WithFields(logrus.Fields{"source": writeSourceName, "message_count": len(messages), "inserted_count": inserted}).Debug("redis ingest wrote usage messages")
	}
	return len(messages), nil
}

func (r *RedisIngestRunner) Status() Status {
	r.mu.Lock()
	defer r.mu.Unlock()
	return Status{
		Running:     r.running,
		LastRunAt:   r.lastRunAt,
		LastError:   r.lastError,
		LastWarning: r.lastWarning,
		LastStatus:  r.lastStatus,
		SyncRunning: r.running && r.lastError == "",
	}
}

func (r *RedisIngestRunner) validate() error {
	if r == nil {
		return fmt.Errorf("redis ingest runner is nil")
	}
	if r.subscribeSource == nil {
		return fmt.Errorf("redis ingest subscribe source is nil")
	}
	if r.redisSource == nil {
		return fmt.Errorf("redis ingest redis source is nil")
	}
	if r.httpSource == nil {
		return fmt.Errorf("redis ingest http source is nil")
	}
	if r.writer == nil {
		return fmt.Errorf("redis ingest writer is nil")
	}
	if r.config.IdleInterval <= 0 {
		r.config.IdleInterval = time.Second
	}
	if r.config.BatchSize <= 0 {
		r.config.BatchSize = 1000
	}
	if r.now == nil {
		r.now = time.Now
	}
	if r.sleep == nil {
		r.sleep = sleepContext
	}
	if r.failureBackoff == nil {
		r.failureBackoff = NewRedisIngestBackoff(time.Second, 30*time.Second)
	}
	if r.startupAllFailedBackoff == nil {
		r.startupAllFailedBackoff = NewRedisIngestBackoff(RedisIngestAllFailedRetryInitial, 30*time.Second)
	}
	return nil
}

func (r *RedisIngestRunner) setRunning(running bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.running = running
}

func (r *RedisIngestRunner) recordState(mode RedisIngestSyncMode, subState RedisIngestSubState, status string, lastError string, lastWarning string) {
	r.mu.Lock()
	modeChanged := r.mode != mode || r.subState != subState
	nextError := r.lastError
	nextWarning := r.lastWarning
	if lastError != "" || lastWarning != "" {
		nextError = lastError
		nextWarning = lastWarning
	} else if modeChanged && redisIngestHealthyState(subState) {
		nextError = ""
		nextWarning = ""
	}
	changed := modeChanged || r.lastStatus != status || r.lastError != nextError || r.lastWarning != nextWarning
	if !changed {
		r.mu.Unlock()
		return
	}
	r.mode = mode
	r.subState = subState
	r.lastRunAt = timeutil.NormalizeStorageTime(r.now())
	r.lastStatus = status
	r.lastError = nextError
	r.lastWarning = nextWarning
	r.mu.Unlock()
	fields := logrus.Fields{"mode": mode, "state": subState, "status": status}
	if modeChanged {
		logrus.WithFields(fields).Info("redis ingest state changed")
		return
	}
	if changed {
		logrus.WithFields(fields).Debug("redis ingest state updated")
	}
}

func (r *RedisIngestRunner) pauseAfterInboxWriteFailure(ctx context.Context, status string, err error) bool {
	delay := r.failureBackoff.NextDelay()
	r.recordError(status, err)
	logrus.WithError(err).WithField("retry_after", delay.String()).Debug("redis ingest inbox write retry scheduled")
	return r.sleep(ctx, delay)
}

func (r *RedisIngestRunner) recordAvailable(mode RedisIngestSyncMode, subState RedisIngestSubState, status string, count int) {
	r.mu.Lock()
	hadError := r.lastError != ""
	hadFailure := hadError || r.lastWarning != ""
	if hadFailure {
		r.lastRunAt = timeutil.NormalizeStorageTime(r.now())
		r.lastStatus = status
		r.lastError = ""
		r.lastWarning = ""
	}
	r.mu.Unlock()
	if hadError {
		logrus.WithFields(logrus.Fields{"mode": mode, "state": subState, "status": status, "message_count": count}).Info("redis ingest recovered")
	}
}

func (r *RedisIngestRunner) recordRecovery(mode RedisIngestSyncMode, subState RedisIngestSubState, status string, count int) {
	r.recordAvailable(mode, subState, status, count)
}

func (r *RedisIngestRunner) recordWarning(status string, err error) {
	r.recordFailure(status, err, false)
}

func (r *RedisIngestRunner) recordError(status string, err error) {
	r.recordFailure(status, err, true)
}

func (r *RedisIngestRunner) recordFailure(status string, err error, final bool) {
	if !shouldLogSyncError(err) {
		return
	}
	r.markRefreshPollingRequired(status)
	r.mu.Lock()
	r.lastRunAt = timeutil.NormalizeStorageTime(r.now())
	r.lastStatus = status
	errMessage := ""
	if err != nil {
		errMessage = err.Error()
	}
	if final {
		r.lastError = errMessage
		r.lastWarning = ""
	} else {
		r.lastWarning = errMessage
	}
	r.mu.Unlock()
	entry := logrus.WithError(err).WithField("status", status)
	if final {
		entry.Error("redis ingest failed")
		return
	}
	entry.Warn("redis ingest fallback failed")
}

func (r *RedisIngestRunner) markRefreshPollingRequired(reason string) {
	r.mu.Lock()
	observer := r.controlObserver
	r.mu.Unlock()
	if observer != nil {
		observer.MarkRefreshPollingRequired(reason)
	}
}

func (r *RedisIngestRunner) sleepWithOptionalClamp(ctx context.Context, delay time.Duration, retryAt time.Time) bool {
	if !retryAt.IsZero() {
		remaining := retryAt.Sub(r.now())
		if remaining > 0 && remaining < delay {
			delay = remaining
		}
	}
	return r.sleep(ctx, delay)
}

func redisIngestHealthyState(subState RedisIngestSubState) bool {
	switch subState {
	case RedisIngestSubStateSubscribeBackfill, RedisIngestSubStateSubscribeReceiving, RedisIngestSubStateRedisPullActive, RedisIngestSubStateHTTPPullActive:
		return true
	default:
		return false
	}
}

func pullStatus(count int) string {
	if count > 0 {
		return "completed"
	}
	return "empty"
}

func (r *RedisIngestRunner) pulledFullBatch(count int) bool {
	return count >= r.config.BatchSize
}

func resolvePositiveDuration(value time.Duration, fallback time.Duration) time.Duration {
	if value > 0 {
		return value
	}
	return fallback
}
