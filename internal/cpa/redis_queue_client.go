package cpa

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"
)

var ErrRedisQueueAuth = errors.New("redis queue auth failed")

// RedisQueueClient 复用已认证的 RESP 连接，不重放可能已经出队的 LPOP。
type RedisQueueClient struct {
	address       string
	managementKey string
	timeout       time.Duration
	queueKey      string
	batchSize     int
	batchSizeText string
	dial          func(ctx context.Context, network, addr string) (net.Conn, error)

	mu   sync.Mutex
	conn *RESPConn
}

type RedisQueueOptions struct {
	BaseURL       string
	RedisAddr     string
	ManagementKey string
	Timeout       time.Duration
	QueueKey      string
	BatchSize     int
	TLS           bool
	TLSSkipVerify bool
}

func NewRedisQueueClientWithOptions(opts RedisQueueOptions) *RedisQueueClient {
	addr, useTLS := ResolveRedisAddress(opts.BaseURL, opts.RedisAddr)
	if opts.TLS {
		useTLS = true
	}
	return &RedisQueueClient{
		address:       addr,
		managementKey: strings.TrimSpace(opts.ManagementKey),
		timeout:       opts.Timeout,
		queueKey:      strings.TrimSpace(opts.QueueKey),
		batchSize:     opts.BatchSize,
		batchSizeText: strconv.Itoa(opts.BatchSize),
		dial:          NewRedisDialer(opts.Timeout, useTLS, opts.TLSSkipVerify),
	}
}

func (c *RedisQueueClient) Close() error {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	conn := c.conn
	c.conn = nil
	c.mu.Unlock()
	if conn != nil {
		return conn.Close()
	}
	return nil
}

func (c *RedisQueueClient) PopUsage(ctx context.Context) ([]string, error) {
	if c == nil {
		return nil, fmt.Errorf("redis queue client is nil")
	}
	if c.queueKey == "" {
		return nil, fmt.Errorf("redis queue key is required")
	}
	if c.batchSize <= 0 {
		return nil, fmt.Errorf("redis queue batch size must be positive")
	}
	return c.popUsageOverRedis(ctx)
}

func (c *RedisQueueClient) popUsageOverRedis(ctx context.Context) ([]string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if c.conn != nil {
		messages, retryable, err := c.popOnExistingConnLocked(ctx, c.conn)
		if err == nil {
			return messages, nil
		}
		_ = c.conn.Close()
		c.conn = nil
		if !retryable || ctx.Err() != nil {
			return nil, err
		}
	}

	return c.dialAndPopPipelinedLocked(ctx)
}

func (c *RedisQueueClient) popOnExistingConnLocked(ctx context.Context, rc *RESPConn) ([]string, bool, error) {
	stopCancel := WatchConnCancel(ctx, rc.Conn())
	defer stopCancel()
	if c.timeout > 0 {
		_ = rc.SetDeadline(time.Now().Add(c.timeout))
	}
	if err := writeAndFlushRESP(rc, []string{ManagementRedisPopCommand, c.queueKey, c.batchSizeText}); err != nil {
		// 只有命令仍有部分字节未发出，才能确认对端未收到完整的 LPOP。
		return nil, rc.writer.Buffered() > 0, wrapContextOrOp(ctx, "write redis queue pop command", err)
	}
	popResponse, err := rc.ReadValue(c.batchSize)
	if err != nil {
		return nil, false, wrapContextOrOp(ctx, "read redis queue pop response (LPOP may have removed messages)", err)
	}
	// 已读完整的批次必须交给写入端，即使关停信号同时到达。
	stopCancel()
	_ = rc.SetDeadline(time.Time{})
	if popResponse.Err != "" {
		return nil, false, fmt.Errorf("redis queue pop failed: %s", popResponse.Err)
	}
	return popResponse.Strings(), false, nil
}

func (c *RedisQueueClient) dialAndPopPipelinedLocked(ctx context.Context) ([]string, error) {
	if c.address == "" {
		return nil, fmt.Errorf("redis queue address is required")
	}
	if c.managementKey == "" {
		return nil, fmt.Errorf("redis queue management key is required")
	}

	rawConn, err := c.dial(ctx, cpaManagementRedisNetwork, c.address)
	if err != nil {
		return nil, fmt.Errorf("connect redis queue: %w", err)
	}
	rc := NewRESPConn(rawConn)
	stopCancel := WatchConnCancel(ctx, rawConn)
	keepConn := false
	defer func() {
		stopCancel()
		if !keepConn {
			_ = rc.Close()
		}
	}()
	if c.timeout > 0 {
		_ = rc.SetDeadline(time.Now().Add(c.timeout))
	}

	// 单次 Flush 同时发出 AUTH 与 LPOP，把新连接冷启动压缩为 1 个网络 RTT。
	if err := writeAndFlushRESP(rc,
		[]string{ManagementRedisAuthCommand, c.managementKey},
		[]string{ManagementRedisPopCommand, c.queueKey, c.batchSizeText},
	); err != nil {
		return nil, wrapContextOrOp(ctx, "write redis queue auth command", err)
	}

	authResponse, err := rc.ReadValue(16)
	if err != nil {
		return nil, wrapContextOrOp(ctx, "read redis queue auth response (pipelined LPOP may have removed messages)", err)
	}
	if authResponse.Err != "" {
		return nil, fmt.Errorf("%w: %s", ErrRedisQueueAuth, authResponse.Err)
	}

	popResponse, err := rc.ReadValue(c.batchSize)
	if err != nil {
		return nil, wrapContextOrOp(ctx, "read redis queue pop response (LPOP may have removed messages)", err)
	}
	stopCancel()
	_ = rc.SetDeadline(time.Time{})
	c.conn = rc
	keepConn = true
	if popResponse.Err != "" {
		return nil, fmt.Errorf("redis queue pop failed: %s", popResponse.Err)
	}
	return popResponse.Strings(), nil
}

func writeAndFlushRESP(rc *RESPConn, commands ...[]string) error {
	for _, cmd := range commands {
		if err := rc.WriteCommand(cmd...); err != nil {
			return err
		}
	}
	return rc.Flush()
}

func wrapContextOrOp(ctx context.Context, op string, err error) error {
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	return fmt.Errorf("%s: %w", op, err)
}

// redisQueueAddress 保留包内兼容入口供现有链接测试验证默认端口与 TLS 推导。
func redisQueueAddress(baseURL, redisQueueAddr string) (string, bool) {
	return ResolveRedisAddress(baseURL, redisQueueAddr)
}
