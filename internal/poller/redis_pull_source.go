package poller

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"cpa-usage-keeper/internal/cpa"
	"github.com/sirupsen/logrus"
)

type RedisPullSource struct {
	mu       sync.Mutex
	clients  []redisPullQueueClient
	selected *redisPullQueueClient
}

type redisPullQueueClient struct {
	queueKey string
	client   *cpa.RedisQueueClient
}

func NewRedisPullSource(opts cpa.RedisQueueOptions) *RedisPullSource {
	keys := redisPullQueueKeyCandidates()
	clients := make([]redisPullQueueClient, 0, len(keys))
	for _, key := range keys {
		candidateOpts := opts
		candidateOpts.QueueKey = key
		clients = append(clients, redisPullQueueClient{
			queueKey: key,
			client:   cpa.NewRedisQueueClientWithOptions(candidateOpts),
		})
	}
	return &RedisPullSource{clients: clients}
}

func (s *RedisPullSource) Close() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	clients := append([]redisPullQueueClient(nil), s.clients...)
	s.mu.Unlock()
	var closeErr error
	for _, item := range clients {
		if item.client != nil {
			closeErr = errors.Join(closeErr, item.client.Close())
		}
	}
	return closeErr
}

func (s *RedisPullSource) Pull(ctx context.Context) ([]string, error) {
	if s == nil {
		return nil, cpa.ErrRedisQueueAuth
	}
	s.mu.Lock()
	if s.selected != nil {
		// 已固化路径锁外执行网络拉取，保证 SourceName 不会被网络 I/O 阻塞。
		selected := s.selected
		s.mu.Unlock()
		messages, err := selected.client.PopUsage(ctx)
		if err == nil {
			return messages, nil
		}
		if !redisPullCanTryNextQueueKey(err) {
			return nil, err
		}
		// 若 CPA 原地升级导致已固化的旧 key 不再受支持，则重置 selected 并立即重新探测 usage -> queue。
		s.mu.Lock()
		if s.selected == selected {
			s.selected = nil
		}
		defer s.mu.Unlock()
		return s.probeCandidatesLocked(ctx)
	}
	defer s.mu.Unlock()
	return s.probeCandidatesLocked(ctx)
}

func (s *RedisPullSource) probeCandidatesLocked(ctx context.Context) ([]string, error) {
	var pullErrs []error
	for i := range s.clients {
		candidate := &s.clients[i]
		messages, err := candidate.client.PopUsage(ctx)
		if err == nil {
			s.selected = candidate
			logrus.WithField("redis_key", candidate.queueKey).Info("redis usage key selected")
			return messages, nil
		}
		pullErrs = append(pullErrs, fmt.Errorf("%s: %w", candidate.queueKey, err))
		if !redisPullCanTryNextQueueKey(err) {
			// 非 key 不支持类错误（如认证失败、网络/超时）不再尝试第二个候选 key。
			break
		}
	}
	return nil, errors.Join(pullErrs...)
}

func (s *RedisPullSource) SourceName() string {
	if s == nil {
		return RedisIngestSourceRedisPull
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.selected == nil || strings.TrimSpace(s.selected.queueKey) == "" {
		return RedisIngestSourceRedisPull
	}
	return RedisIngestSourceRedisPullPrefix + strings.TrimSpace(s.selected.queueKey)
}

func redisPullQueueKeyCandidates() []string {
	// 新版 CPA 使用 usage，旧版 CPA 使用 queue；顺序固定为 usage -> queue。
	return []string{cpa.ManagementUsageQueueKey, cpa.ManagementUsageLegacyQueueKey}
}

func redisPullCanTryNextQueueKey(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "unsupported channel") || strings.Contains(message, "unsupported queue")
}
