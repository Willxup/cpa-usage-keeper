package poller

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"cpa-usage-keeper/internal/cpa"
)

// ErrRedisErrorSubscribeUnsupported 表示 CPA 明确不支持 errors channel；重试无法改变该进程的上游能力。
var ErrRedisErrorSubscribeUnsupported = errors.New("CPA errors subscription is unsupported")

// ErrorSubscription 是 Errors runner 需要的最小长连接接口，与现有 UsageSubscription 完全隔离。
type ErrorSubscription interface {
	Receive(context.Context) (string, error)
	Close() error
}

// ErrorSubscriptionSource 只负责建立固定 errors channel 订阅，不承担重试或持久化。
type ErrorSubscriptionSource interface {
	SubscribeErrors(context.Context) (ErrorSubscription, error)
}

// RedisErrorSubscribeSource 保存 Errors 专用 RESP 连接配置；构造阶段不主动联网。
type RedisErrorSubscribeSource struct {
	address       string
	managementKey string
	timeout       time.Duration
	pingInterval  time.Duration
	dial          func(context.Context, string, string) (net.Conn, error)
}

// NewRedisErrorSubscribeSource 创建固定订阅 errors channel 的独立 source。
func NewRedisErrorSubscribeSource(opts RedisSubscribeOptions) *RedisErrorSubscribeSource {
	addr, useTLS := cpa.ResolveRedisAddress(opts.BaseURL, opts.RedisAddr)
	if opts.TLS {
		useTLS = true
	}
	pingInterval := opts.PingInterval
	if pingInterval <= 0 {
		pingInterval = redisSubscriptionPingIntervalDefault
	}
	return &RedisErrorSubscribeSource{
		address:       addr,
		managementKey: strings.TrimSpace(opts.ManagementKey),
		timeout:       opts.Timeout,
		pingInterval:  pingInterval,
		dial:          cpa.NewRedisDialer(opts.Timeout, useTLS, opts.TLSSkipVerify),
	}
}

// SubscribeErrors 建立独立连接，完成流水线 AUTH+SUBSCRIBE 握手后返回带后台读缓冲的长期订阅。
func (s *RedisErrorSubscribeSource) SubscribeErrors(ctx context.Context) (ErrorSubscription, error) {
	if s == nil {
		return nil, fmt.Errorf("redis error subscribe source is nil")
	}
	return dialRESPSubscription(ctx, respSubscribeParams{
		address:             s.address,
		managementKey:       s.managementKey,
		timeout:             s.timeout,
		pingInterval:        s.pingInterval,
		dial:                s.dial,
		channel:             cpa.ManagementErrorsSubscribeChannel,
		bufferSize:          redisErrorSubscriptionBufferSize,
		kindLabel:           "redis errors subscription",
		classifyUnsupported: true,
	})
}
