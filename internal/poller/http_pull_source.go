package poller

import (
	"context"
	"fmt"
	"time"

	"cpa-usage-keeper/internal/cpa"
)

type HTTPPullSource struct {
	client    *cpa.Client
	batchSize int
}

// NewHTTPPullSource 保持原构造函数兼容；内部委托给共享客户端入口。
func NewHTTPPullSource(baseURL, managementKey string, timeout time.Duration, tlsSkipVerify bool, batchSize int) *HTTPPullSource {
	return NewHTTPPullSourceWithClient(cpa.NewClient(baseURL, managementKey, timeout, tlsSkipVerify), batchSize)
}

// NewHTTPPullSourceWithClient 复用应用级 CPA HTTP 客户端与连接池，避免额外创建冗余 Transport。
func NewHTTPPullSourceWithClient(client *cpa.Client, batchSize int) *HTTPPullSource {
	return &HTTPPullSource{
		client:    client,
		batchSize: batchSize,
	}
}

func (s *HTTPPullSource) Pull(ctx context.Context) ([]string, error) {
	if s == nil || s.client == nil {
		return nil, fmt.Errorf("http pull source client is nil")
	}
	result, err := s.client.FetchUsageQueue(ctx, s.batchSize)
	if err != nil {
		return nil, err
	}
	// source 层保留 null 占位，确保 runner 的满批判断按远端实际返回数量计算。
	messages := make([]string, 0, len(result.Payload))
	for _, item := range result.Payload {
		messages = append(messages, httpRawUsageMessage(item))
	}
	return messages, nil
}

func httpRawUsageMessage(item []byte) string {
	start, end := trimJSONRawMessageBounds(item)
	if start == end {
		return ""
	}
	if isRawJSONNull(item[start:end]) {
		return "null"
	}
	return string(item[start:end])
}

func trimJSONRawMessageBounds(item []byte) (int, int) {
	start := 0
	for start < len(item) && isJSONWhitespaceByte(item[start]) {
		start++
	}
	end := len(item)
	for end > start && isJSONWhitespaceByte(item[end-1]) {
		end--
	}
	return start, end
}

func isJSONWhitespaceByte(b byte) bool {
	switch b {
	case ' ', '\n', '\r', '\t':
		return true
	default:
		return false
	}
}

func isRawJSONNull(item []byte) bool {
	return len(item) == len("null") && item[0] == 'n' && item[1] == 'u' && item[2] == 'l' && item[3] == 'l'
}
