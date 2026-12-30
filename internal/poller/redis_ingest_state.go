package poller

import (
	"time"

	"cpa-usage-keeper/internal/cpa"
)

// RedisIngestSyncMode 表示启动探测后固定下来的长期远端拉取模式。
type RedisIngestSyncMode string

const (
	RedisIngestSyncModeUnknown   RedisIngestSyncMode = "unknown"
	RedisIngestSyncModeSubscribe RedisIngestSyncMode = "subscribe"
	RedisIngestSyncModeRedisPull RedisIngestSyncMode = "redis_pull"
	RedisIngestSyncModeHTTPPull  RedisIngestSyncMode = "http_pull"
)

// RedisIngestSubState 表示长期模式内部的临时阶段，用于日志排查状态机动作。
type RedisIngestSubState string

const (
	RedisIngestSubStateStarting                 RedisIngestSubState = "starting"
	RedisIngestSubStateSubscribeBackfill        RedisIngestSubState = "subscribe_backfill"
	RedisIngestSubStateSubscribeReceiving       RedisIngestSubState = "subscribe_receiving"
	RedisIngestSubStateSubscribeDegradedPolling RedisIngestSubState = "subscribe_degraded_polling"
	RedisIngestSubStateRedisPullActive          RedisIngestSubState = "redis_pull_active"
	RedisIngestSubStateRedisPullDegradedHTTP    RedisIngestSubState = "redis_pull_degraded_http"
	RedisIngestSubStateHTTPPullActive           RedisIngestSubState = "http_pull_active"
)

const (
	RedisIngestSourceSubscribe       = "redis_subscribe:" + cpa.ManagementUsageSubscribeChannel
	RedisIngestSourceRedisPullPrefix = "redis_pull:"
	RedisIngestSourceRedisPull       = RedisIngestSourceRedisPullPrefix + cpa.ManagementUsageQueueKey
	RedisIngestSourceHTTPPull        = "http_pull:usage_queue"
)

const (
	// RedisIngestAllFailedRetryInitial 是三条远端入口全部失败后的最小重试间隔。
	RedisIngestAllFailedRetryInitial = 10 * time.Second
	// redisIngestRecoveryRetryInterval 控制 subscribe/Redis 恢复探测间隔。
	redisIngestRecoveryRetryInterval = 30 * time.Second
	// 订阅批处理自适应合并窗口：低流量下 50ms 空闲即可落盘降低实时延迟，突发流量下最长聚合 250ms 减少写事务。
	redisIngestSubscribeBatchIdleWindow = 50 * time.Millisecond
	redisIngestSubscribeBatchMaxWindow  = 250 * time.Millisecond
)
