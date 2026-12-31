package app

import (
	"time"

	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/cpa"
	"cpa-usage-keeper/internal/poller"
	"gorm.io/gorm"
)

// newPricingBootstrapIngestRunner 在同一接收生命周期内先写实际旧 inbox 列，业务就绪后移交标准写列与通知。
func newPricingBootstrapIngestRunner(cfg config.Config, db *gorm.DB, cpaClient *cpa.Client, onBootstrapInserted func()) (*poller.RedisIngestRunner, *UsageIngestBridge) {
	bootstrapWriter := poller.NewPricingBootstrapInboxWriter(db)
	bootstrapWriter.SetOnInserted(onBootstrapInserted)
	bridge := NewUsageIngestBridge(bootstrapWriter)

	redisPullSource := poller.NewRedisPullSource(cpa.RedisQueueOptions{
		BaseURL: cfg.CPABaseURL, RedisAddr: cfg.RedisQueueAddr, ManagementKey: cfg.CPAManagementKey,
		Timeout: cfg.RequestTimeout, BatchSize: cfg.RedisQueueBatchSize,
		TLS: cfg.RedisQueueTLS, TLSSkipVerify: cfg.TLSSkipVerify,
	})
	// 共享应用级 CPA HTTP 客户端与连接池，避免拉取路径重复建立 Transport。
	httpPullSource := poller.NewHTTPPullSourceWithClient(cpaClient, cfg.RedisQueueBatchSize)
	redisSubscribeSource := poller.NewRedisSubscribeSource(poller.RedisSubscribeOptions{
		BaseURL: cfg.CPABaseURL, RedisAddr: cfg.RedisQueueAddr, ManagementKey: cfg.CPAManagementKey,
		Timeout: cfg.RequestTimeout, TLS: cfg.RedisQueueTLS, TLSSkipVerify: cfg.TLSSkipVerify,
	})
	filteredWriter := poller.NewControlAwareRedisInboxWriter(bridge, bridge)
	runner := poller.NewRedisIngestRunner(redisSubscribeSource, redisPullSource, httpPullSource, filteredWriter, poller.RedisIngestRunnerConfig{
		// 引导 writer 能识别迁移前后的物理列，关停只保存原始用量，不再调度元数据同步。
		ShutdownWriter: poller.NewControlAwareRedisInboxWriter(bootstrapWriter, nil),
		IdleInterval:   cfg.RedisQueueIdleInterval, BatchSize: cfg.RedisQueueBatchSize,
		HTTPBackoffInitial: time.Second, HTTPBackoffMax: 30 * time.Second,
	})
	runner.SetControlMessageObserver(bridge)
	return runner, bridge
}
