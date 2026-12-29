package poller

import (
	"context"
	"fmt"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"cpa-usage-keeper/internal/cpa"
)

const (
	// 订阅后台读通道容量：远大于 CPA 服务端 256 槽位，避免 backfill 或 SQLite 短暂抖动导致 CPA 丢事件断开。
	redisUsageSubscriptionBufferSize = 4096
	redisErrorSubscriptionBufferSize = 1024
	// 订阅连接长期空闲时发送轻量 PING，及时感知半开代理/NAT 断链。
	redisSubscriptionPingIntervalDefault = 60 * time.Second
)

type RedisSubscribeOptions struct {
	BaseURL       string
	RedisAddr     string
	ManagementKey string
	Timeout       time.Duration
	TLS           bool
	TLSSkipVerify bool
	// PingInterval 控制订阅空闲保活周期；<=0 使用默认 60s。
	PingInterval time.Duration
}

type RedisSubscribeSource struct {
	address       string
	managementKey string
	timeout       time.Duration
	pingInterval  time.Duration
	dial          func(ctx context.Context, network, addr string) (net.Conn, error)
}

func NewRedisSubscribeSource(opts RedisSubscribeOptions) *RedisSubscribeSource {
	addr, useTLS := cpa.ResolveRedisAddress(opts.BaseURL, opts.RedisAddr)
	if opts.TLS {
		useTLS = true
	}
	pingInterval := opts.PingInterval
	if pingInterval <= 0 {
		pingInterval = redisSubscriptionPingIntervalDefault
	}
	return &RedisSubscribeSource{
		address:       addr,
		managementKey: strings.TrimSpace(opts.ManagementKey),
		timeout:       opts.Timeout,
		pingInterval:  pingInterval,
		dial:          cpa.NewRedisDialer(opts.Timeout, useTLS, opts.TLSSkipVerify),
	}
}

func (s *RedisSubscribeSource) Subscribe(ctx context.Context) (UsageSubscription, error) {
	if s == nil {
		return nil, fmt.Errorf("redis subscribe source is nil")
	}
	return dialRESPSubscription(ctx, respSubscribeParams{
		address:       s.address,
		managementKey: s.managementKey,
		timeout:       s.timeout,
		pingInterval:  s.pingInterval,
		dial:          s.dial,
		channel:       cpa.ManagementUsageSubscribeChannel,
		bufferSize:    redisUsageSubscriptionBufferSize,
		kindLabel:     "redis subscribe",
	})
}

type respSubscribeParams struct {
	address             string
	managementKey       string
	timeout             time.Duration
	pingInterval        time.Duration
	dial                func(ctx context.Context, network, addr string) (net.Conn, error)
	channel             string
	bufferSize          int
	kindLabel           string
	classifyUnsupported bool
}

// dialRESPSubscription 统一实现 usage / errors 两条订阅连接的握手与后台读循环：
// 1. 流水线发送 AUTH + SUBSCRIBE，将建连握手压缩为 1 RTT；
// 2. 用 context.AfterFunc 覆盖完整握手阶段，防止慢/挂死对端阻塞关停；
// 3. 握手完成后交由唯一后台读 goroutine 持续读取，消费侧纯 select，彻底消除逐条 goroutine、SetReadDeadline 帧撕裂和误关活连接竞态。
func dialRESPSubscription(ctx context.Context, params respSubscribeParams) (*redisChannelSubscription, error) {
	if params.address == "" {
		return nil, fmt.Errorf("%s address is required", params.kindLabel)
	}
	if params.managementKey == "" {
		return nil, fmt.Errorf("%s management key is required", params.kindLabel)
	}
	rawConn, err := params.dial(ctx, "tcp", params.address)
	if err != nil {
		return nil, fmt.Errorf("connect %s: %w", params.kindLabel, err)
	}

	rc := cpa.NewRESPConn(rawConn)
	stopCancel := cpa.WatchConnCancel(ctx, rawConn)
	handedOff := false
	defer func() {
		if !handedOff {
			stopCancel()
			_ = rc.Close()
		}
	}()

	if params.timeout > 0 {
		_ = rc.SetDeadline(time.Now().Add(params.timeout))
	}

	// 单次 Flush 同时发出 AUTH 与 SUBSCRIBE，节省 1 个握手 RTT。
	if err := rc.WriteCommand(cpa.ManagementRedisAuthCommand, params.managementKey); err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		return nil, fmt.Errorf("write %s auth command: %w", params.kindLabel, err)
	}
	if err := rc.WriteCommand(cpa.ManagementRedisSubscribeCommand, params.channel); err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		return nil, fmt.Errorf("write %s command: %w", params.kindLabel, err)
	}
	if err := rc.Flush(); err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		return nil, fmt.Errorf("write %s auth command: %w", params.kindLabel, err)
	}

	authResponse, err := rc.ReadPubSubValue()
	if err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		return nil, fmt.Errorf("read %s auth response: %w", params.kindLabel, err)
	}
	if authResponse.Err != "" {
		return nil, fmt.Errorf("%w: %s", cpa.ErrRedisQueueAuth, authResponse.Err)
	}

	subscribeResponse, err := rc.ReadPubSubValue()
	if err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		return nil, fmt.Errorf("read %s response: %w", params.kindLabel, err)
	}
	if subscribeResponse.Err != "" {
		if params.classifyUnsupported && strings.Contains(strings.ToLower(subscribeResponse.Err), "unsupported channel") {
			return nil, fmt.Errorf("%w: %s", ErrRedisErrorSubscribeUnsupported, subscribeResponse.Err)
		}
		return nil, fmt.Errorf("%s failed: %s", params.kindLabel, subscribeResponse.Err)
	}
	if !respSubscribeAck(subscribeResponse, params.channel) {
		return nil, fmt.Errorf("%s returned unexpected response", params.kindLabel)
	}

	if ctxErr := ctx.Err(); ctxErr != nil {
		return nil, ctxErr
	}
	_ = rc.SetDeadline(time.Time{})

	// 取消监听跟随整个订阅，单批 Receive 的超时不影响连接。
	sub := newRedisChannelSubscription(rc, params.channel, params.bufferSize, params.pingInterval, params.timeout, stopCancel)
	handedOff = true
	return sub, nil
}

func respSubscribeAck(value cpa.RESPValue, channel string) bool {
	if len(value.Array) < 3 {
		return false
	}
	return strings.EqualFold(value.Array[0].StringValue(), "subscribe") && value.Array[1].StringValue() == channel
}

// redisChannelSubscription 用单个后台读 goroutine 持续拉空 TCP 缓冲并写入有界通道；
// 消费侧调用 Receive(ctx) 时只做纯 channel select，不会触碰 socket deadline 或误关活连接。
type redisChannelSubscription struct {
	rc           *cpa.RESPConn
	channel      string
	pingInterval time.Duration
	pingTimeout  time.Duration

	messages chan string
	done     chan struct{}
	closed   chan struct{}

	closeOnce sync.Once
	writeMu   sync.Mutex

	errMu      sync.Mutex
	readErr    error
	lastRecvNs atomic.Int64
}

func newRedisChannelSubscription(rc *cpa.RESPConn, channel string, bufferSize int, pingInterval, pingTimeout time.Duration, stopCancel func()) *redisChannelSubscription {
	if bufferSize <= 0 {
		bufferSize = redisUsageSubscriptionBufferSize
	}
	sub := &redisChannelSubscription{
		rc:           rc,
		channel:      channel,
		pingInterval: pingInterval,
		pingTimeout:  pingTimeout,
		messages:     make(chan string, bufferSize),
		done:         make(chan struct{}),
		closed:       make(chan struct{}),
	}
	sub.lastRecvNs.Store(time.Now().UnixNano())
	go sub.readLoop(stopCancel)
	if pingInterval > 0 {
		go sub.pingLoop()
	}
	return sub
}

func (s *redisChannelSubscription) readLoop(stopCancel func()) {
	defer close(s.done)
	defer stopCancel()
	defer func() {
		_ = s.rc.Close()
	}()

	for {
		payload, ok, respErr, err := s.rc.ReadPubSubMessageFast(s.channel)
		if err != nil {
			s.setReadErr(err)
			return
		}
		s.lastRecvNs.Store(time.Now().UnixNano())
		if respErr != "" {
			s.setReadErr(fmt.Errorf("redis subscription error: %s", respErr))
			return
		}
		if !ok || strings.TrimSpace(payload) == "" {
			continue
		}
		select {
		case s.messages <- payload:
		case <-s.closed:
			return
		}
	}
}

func (s *redisChannelSubscription) pingLoop() {
	ticker := time.NewTicker(s.pingInterval)
	defer ticker.Stop()

	for {
		select {
		case <-s.closed:
			return
		case <-s.done:
			return
		case <-ticker.C:
			// 仅在连接持续空闲达到 pingInterval 时才发 PING，活跃期间零额外流量。
			lastRecv := time.Unix(0, s.lastRecvNs.Load())
			if time.Since(lastRecv) < s.pingInterval {
				continue
			}
			if err := s.sendPing(); err != nil {
				_ = s.rc.Close()
				return
			}
		}
	}
}

func (s *redisChannelSubscription) sendPing() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.pingTimeout > 0 {
		_ = s.rc.SetWriteDeadline(time.Now().Add(s.pingTimeout))
		defer func() { _ = s.rc.SetWriteDeadline(time.Time{}) }()
	}
	if err := s.rc.WriteCommand(cpa.ManagementRedisPingCommand); err != nil {
		return err
	}
	return s.rc.Flush()
}

func (s *redisChannelSubscription) setReadErr(err error) {
	if err == nil {
		return
	}
	s.errMu.Lock()
	if s.readErr == nil {
		s.readErr = err
	}
	s.errMu.Unlock()
}

func (s *redisChannelSubscription) loadReadErr() error {
	s.errMu.Lock()
	defer s.errMu.Unlock()
	if s.readErr != nil {
		return s.readErr
	}
	return net.ErrClosed
}

// Receive 非侵入式等待下一条订阅消息：ctx 超时/取消只会返回 ctx.Err()，不会破坏底层连接。
func (s *redisChannelSubscription) Receive(ctx context.Context) (string, error) {
	if s == nil {
		return "", fmt.Errorf("redis subscription is nil")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	// 先非阻塞优先读取已缓冲消息，保证批处理窗口内突发消息零额外调度延迟。
	select {
	case msg := <-s.messages:
		return msg, nil
	default:
	}
	select {
	case msg := <-s.messages:
		return msg, nil
	case <-ctx.Done():
		return "", ctx.Err()
	case <-s.done:
		// 连接关闭前已读入通道的消息仍需排空返回，避免断线瞬间丢失尾部数据。
		select {
		case msg := <-s.messages:
			return msg, nil
		default:
			if ctxErr := ctx.Err(); ctxErr != nil {
				return "", ctxErr
			}
			return "", s.loadReadErr()
		}
	}
}

func (s *redisChannelSubscription) Close() error {
	if s == nil {
		return nil
	}
	var closeErr error
	s.closeOnce.Do(func() {
		close(s.closed)
		if s.rc != nil {
			closeErr = s.rc.Close()
		}
	})
	return closeErr
}
