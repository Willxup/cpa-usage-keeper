package cpa

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	respMaxBulkSize      = 4 * 1024 * 1024
	respMaxTotalBulkSize = 16 * 1024 * 1024
	respMaxLineLength    = 4096
	respMaxDepth         = 4
	respMaxPubSubArray   = 16
	respIOBufferSize     = 32 * 1024
)

// RESPValue 保存一次 RESP 协议帧解析结果，统一服务 pull 与 subscribe 客户端。
type RESPValue struct {
	Simple string
	Bulk   *string
	Array  []RESPValue
	Err    string
	Nil    bool
}

func (v RESPValue) StringValue() string {
	if v.Bulk != nil {
		return *v.Bulk
	}
	return v.Simple
}

func (v RESPValue) Strings() []string {
	if v.Nil {
		return nil
	}
	if v.Bulk != nil {
		return []string{*v.Bulk}
	}
	if len(v.Array) == 0 {
		return nil
	}
	items := make([]string, 0, len(v.Array))
	for _, item := range v.Array {
		if item.Bulk != nil {
			items = append(items, *item.Bulk)
		}
	}
	return items
}

// ResolveRedisAddress 根据显式 Redis 地址或 CPA BaseURL 推导 TCP 地址及默认 TLS 标记。
func ResolveRedisAddress(baseURL, redisAddr string) (string, bool) {
	if override := strings.TrimSpace(redisAddr); override != "" {
		if parsed, err := url.Parse(override); err == nil && parsed.Host != "" {
			return parsed.Host, parsed.Scheme == "rediss"
		}
		return override, false
	}
	trimmed := strings.TrimSpace(baseURL)
	if trimmed == "" {
		return "", false
	}
	if parsed, err := url.Parse(trimmed); err == nil && parsed.Host != "" {
		useTLS := parsed.Scheme == "https"
		if parsed.Port() != "" {
			return parsed.Host, useTLS
		}
		return net.JoinHostPort(parsed.Hostname(), ManagementRedisDefaultPort), useTLS
	}
	trimmed = strings.TrimPrefix(strings.TrimPrefix(trimmed, "http://"), "https://")
	if _, _, err := net.SplitHostPort(trimmed); err == nil {
		return trimmed, false
	}
	return net.JoinHostPort(trimmed, ManagementRedisDefaultPort), false
}

// NewRedisDialer 构造支持超时和可选 TLS 的统一 TCP 拨号器，供 pull 和 subscribe 共用。
func NewRedisDialer(timeout time.Duration, useTLS, tlsSkipVerify bool) func(ctx context.Context, network, addr string) (net.Conn, error) {
	netDialer := &net.Dialer{Timeout: timeout, KeepAlive: 30 * time.Second}
	if !useTLS {
		return netDialer.DialContext
	}
	tlsDialer := &tls.Dialer{
		NetDialer: netDialer,
		Config:    &tls.Config{InsecureSkipVerify: tlsSkipVerify},
	}
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if timeout > 0 {
			deadline := time.Now().Add(timeout)
			if existing, ok := ctx.Deadline(); !ok || deadline.Before(existing) {
				var cancel context.CancelFunc
				ctx, cancel = context.WithDeadline(ctx, deadline)
				defer cancel()
			}
		}
		return tlsDialer.DialContext(ctx, network, addr)
	}
}

// RESPConn 封装单条 RESP TCP 连接的缓冲读写，支持握手阶段流水线写命令并在取消时立即打断阻塞读。
type RESPConn struct {
	conn   net.Conn
	reader *bufio.Reader
	writer *bufio.Writer
}

func NewRESPConn(conn net.Conn) *RESPConn {
	return &RESPConn{
		conn:   conn,
		reader: bufio.NewReaderSize(conn, respIOBufferSize),
		writer: bufio.NewWriterSize(conn, 4096),
	}
}

func (c *RESPConn) Conn() net.Conn                     { return c.conn }
func (c *RESPConn) Close() error                       { return c.conn.Close() }
func (c *RESPConn) SetDeadline(t time.Time) error      { return c.conn.SetDeadline(t) }
func (c *RESPConn) SetWriteDeadline(t time.Time) error { return c.conn.SetWriteDeadline(t) }
func (c *RESPConn) Flush() error                       { return c.writer.Flush() }

// WriteCommand 将单条 RESP 数组命令编码后写入发送缓冲，配合 Flush 支持单命令或流水线发送。
func (c *RESPConn) WriteCommand(parts ...string) error {
	var stack [128]byte
	buf := append(stack[:0], '*')
	buf = strconv.AppendInt(buf, int64(len(parts)), 10)
	buf = append(buf, '\r', '\n')
	for _, part := range parts {
		buf = append(buf, '$')
		buf = strconv.AppendInt(buf, int64(len(part)), 10)
		buf = append(buf, '\r', '\n')
		buf = append(buf, part...)
		buf = append(buf, '\r', '\n')
	}
	_, err := c.writer.Write(buf)
	return err
}

// ReadValue 读取完整 RESP 值，限制最大数组长度和单帧总 bulk 大小，防止异常响应耗尽内存。
func (c *RESPConn) ReadValue(maxArrayLength int) (RESPValue, error) {
	return readRESPValueWithLimits(c.reader, maxArrayLength, respMaxTotalBulkSize)
}

// ReadPubSubValue 读取订阅握手或控制帧。
func (c *RESPConn) ReadPubSubValue() (RESPValue, error) {
	return readRESPValueWithLimits(c.reader, respMaxPubSubArray, respMaxBulkSize+4096)
}

// ReadPubSubMessageFast 在订阅热路径直接读取 3 元素 ["message", channel, payload] 帧，
// 避免每条消息分配 RESPValue 切片；其余帧类型（如 pong、subscribe ack）正常消费并忽略。
func (c *RESPConn) ReadPubSubMessageFast(expectedChannel string) (payload string, isMessage bool, respErr string, err error) {
	reader := c.reader
	prefix, err := reader.ReadByte()
	if err != nil {
		return "", false, "", err
	}
	remaining := respMaxBulkSize + 4096
	if prefix != '*' {
		val, err := readRESPValueBody(reader, prefix, respMaxPubSubArray, &remaining, 0)
		return "", false, val.Err, err
	}

	count, err := readRESPInt(reader)
	if err != nil || count < 0 {
		return "", false, "", err
	}
	if count > respMaxPubSubArray {
		return "", false, "", fmt.Errorf("redis array exceeds maximum length")
	}
	if count != 3 {
		// 非 3 元素帧（如 PING 回复 ["pong", ""]）完整消费后跳过，维持流同步。
		for range count {
			if _, err := readRESPValueLimited(reader, respMaxPubSubArray, &remaining, 1); err != nil {
				return "", false, "", err
			}
		}
		return "", false, "", nil
	}

	var kindBuf, chanBuf [64]byte
	kindBytes, kindErr, err := readRESPFieldSmall(reader, kindBuf[:0], &remaining)
	if err != nil || kindErr != "" {
		return "", false, kindErr, err
	}
	chanBytes, chanErr, err := readRESPFieldSmall(reader, chanBuf[:0], &remaining)
	if err != nil || chanErr != "" {
		return "", false, chanErr, err
	}

	val, err := readRESPValueLimited(reader, respMaxPubSubArray, &remaining, 1)
	if err != nil || val.Err != "" || val.Nil {
		return "", false, val.Err, err
	}
	if equalFoldASCII(kindBytes, "message") && string(chanBytes) == expectedChannel {
		return val.StringValue(), true, "", nil
	}
	return "", false, "", nil
}

// WatchConnCancel 在 context 取消时关闭连接，结束该 context 管理的 I/O 时调用返回的 stop。
func WatchConnCancel(ctx context.Context, conn net.Conn) func() {
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	return func() { stop() }
}

func readRESPValueWithLimits(reader *bufio.Reader, maxArrayLength int, maxTotalBulkBytes int) (RESPValue, error) {
	if maxArrayLength <= 0 || maxArrayLength > ManagementUsageQueueMaxBatchSize {
		maxArrayLength = ManagementUsageQueueMaxBatchSize
	}
	remainingBulkBytes := maxTotalBulkBytes
	return readRESPValueLimited(reader, maxArrayLength, &remainingBulkBytes, 0)
}

func readRESPValueLimited(reader *bufio.Reader, maxArrayLength int, remainingBulkBytes *int, depth int) (RESPValue, error) {
	if depth > respMaxDepth {
		return RESPValue{}, fmt.Errorf("redis queue response nesting exceeds maximum depth")
	}
	prefix, err := reader.ReadByte()
	if err != nil {
		return RESPValue{}, err
	}
	return readRESPValueBody(reader, prefix, maxArrayLength, remainingBulkBytes, depth)
}

func readRESPValueBody(reader *bufio.Reader, prefix byte, maxArrayLength int, remainingBulkBytes *int, depth int) (RESPValue, error) {
	switch prefix {
	case '+', ':':
		line, err := readRESPLineString(reader)
		return RESPValue{Simple: line}, err
	case '-':
		line, err := readRESPLineString(reader)
		return RESPValue{Err: line}, err
	case '$':
		text, ok, err := readRESPBulkStringDirect(reader, remainingBulkBytes)
		if err != nil {
			return RESPValue{}, err
		}
		if !ok {
			return RESPValue{Nil: true}, nil
		}
		return RESPValue{Bulk: &text}, nil
	case '*':
		return readRESPArray(reader, maxArrayLength, remainingBulkBytes, depth)
	default:
		return RESPValue{}, fmt.Errorf("unexpected RESP prefix %q", prefix)
	}
}

func readRESPBulkHeader(reader *bufio.Reader, remainingBulkBytes *int) (int, error) {
	size, err := readRESPInt(reader)
	if err != nil {
		return 0, fmt.Errorf("parse bulk size: %w", err)
	}
	if size < 0 {
		return size, nil
	}
	if size > respMaxBulkSize {
		return 0, fmt.Errorf("redis queue bulk string exceeds maximum size")
	}
	if size > *remainingBulkBytes {
		return 0, fmt.Errorf("redis queue response exceeds maximum total bulk size")
	}
	*remainingBulkBytes -= size
	return size, nil
}

func readRESPBulkStringDirect(reader *bufio.Reader, remainingBulkBytes *int) (string, bool, error) {
	size, err := readRESPBulkHeader(reader, remainingBulkBytes)
	if err != nil || size < 0 {
		return "", false, err
	}
	// 当完整 bulk 已在 bufio 缓冲区内时直接拷贝成 string，省去中间拷贝分配。
	if reader.Buffered() >= size+2 {
		if peeked, err := reader.Peek(size + 2); err == nil {
			if peeked[size] != '\r' || peeked[size+1] != '\n' {
				return "", false, fmt.Errorf("malformed redis queue bulk string")
			}
			value := string(peeked[:size])
			_, _ = reader.Discard(size + 2)
			return value, true, nil
		}
	}
	var sb strings.Builder
	sb.Grow(size)
	if _, err := io.CopyN(&sb, reader, int64(size)); err != nil {
		return "", false, err
	}
	var crlf [2]byte
	if _, err := io.ReadFull(reader, crlf[:]); err != nil {
		return "", false, err
	}
	if crlf[0] != '\r' || crlf[1] != '\n' {
		return "", false, fmt.Errorf("malformed redis queue bulk string")
	}
	return sb.String(), true, nil
}

func readRESPFieldSmall(reader *bufio.Reader, dst []byte, remainingBulkBytes *int) ([]byte, string, error) {
	prefix, err := reader.ReadByte()
	if err != nil {
		return nil, "", err
	}
	if prefix == '$' {
		size, err := readRESPBulkHeader(reader, remainingBulkBytes)
		if err != nil || size < 0 {
			return nil, "", err
		}
		if size+2 <= cap(dst) {
			buf := dst[:size+2]
			if _, err := io.ReadFull(reader, buf); err != nil {
				return nil, "", err
			}
			if buf[size] != '\r' || buf[size+1] != '\n' {
				return nil, "", fmt.Errorf("malformed redis queue bulk string")
			}
			return buf[:size], "", nil
		}
		// 超过栈缓冲时丢弃内容（正常 channel/kind 不会超过 62 字节）。
		_, err = io.CopyN(io.Discard, reader, int64(size+2))
		return nil, "", err
	}
	val, err := readRESPValueBody(reader, prefix, respMaxPubSubArray, remainingBulkBytes, 1)
	if err != nil || val.Err != "" {
		return nil, val.Err, err
	}
	return append(dst[:0], val.StringValue()...), "", nil
}

func readRESPArray(reader *bufio.Reader, maxArrayLength int, remainingBulkBytes *int, depth int) (RESPValue, error) {
	count, err := readRESPInt(reader)
	if err != nil {
		return RESPValue{}, fmt.Errorf("parse array size: %w", err)
	}
	if count < 0 {
		return RESPValue{Nil: true}, nil
	}
	if count > maxArrayLength {
		return RESPValue{}, fmt.Errorf("redis queue array exceeds maximum length")
	}
	items := make([]RESPValue, 0, count)
	for range count {
		item, err := readRESPValueLimited(reader, maxArrayLength, remainingBulkBytes, depth+1)
		if err != nil {
			return RESPValue{}, err
		}
		items = append(items, item)
	}
	return RESPValue{Array: items}, nil
}

func readRESPLineString(reader *bufio.Reader) (string, error) {
	line, err := readRESPLineBytes(reader)
	if err != nil {
		return "", err
	}
	return string(line), nil
}

func readRESPLineBytes(reader *bufio.Reader) ([]byte, error) {
	part, err := reader.ReadSlice('\n')
	if err != nil {
		if errors.Is(err, bufio.ErrBufferFull) {
			return nil, fmt.Errorf("redis queue line exceeds maximum length")
		}
		return nil, err
	}
	if len(part) > respMaxLineLength {
		return nil, fmt.Errorf("redis queue line exceeds maximum length")
	}
	if len(part) < 2 || part[len(part)-2] != '\r' {
		return nil, fmt.Errorf("malformed redis queue line")
	}
	return part[:len(part)-2], nil
}

func readRESPInt(reader *bufio.Reader) (int, error) {
	line, err := readRESPLineBytes(reader)
	if err != nil {
		return 0, err
	}
	return parseRESPIntBytes(line)
}

func parseRESPIntBytes(raw []byte) (int, error) {
	if len(raw) == 0 {
		return 0, strconv.ErrSyntax
	}
	neg := raw[0] == '-'
	start := 0
	if neg {
		start = 1
		if len(raw) == 1 {
			return 0, strconv.ErrSyntax
		}
	}
	var n int64
	for i := start; i < len(raw); i++ {
		c := raw[i]
		if c < '0' || c > '9' {
			return 0, strconv.ErrSyntax
		}
		n = n*10 + int64(c-'0')
		if n > 1<<30 {
			return strconv.Atoi(string(raw))
		}
	}
	if neg {
		return -int(n), nil
	}
	return int(n), nil
}

func equalFoldASCII(raw []byte, target string) bool {
	if len(raw) != len(target) {
		return false
	}
	for i := range len(raw) {
		b := raw[i]
		if b >= 'A' && b <= 'Z' {
			b += 'a' - 'A'
		}
		if b != target[i] {
			return false
		}
	}
	return true
}
