package ranking

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"slices"
	"strings"
	"time"
)

type cacheEntry struct {
	response Response
	fetched  time.Time
	attempt  time.Time
	err      error
}

func (e cacheEntry) fresh(now time.Time, ttl time.Duration) bool {
	return !e.fetched.IsZero() && now.Sub(e.fetched) < ttl
}

func (s *Service) cached(ctx context.Context, key string, ttl time.Duration, refresh bool, load func(context.Context) (Response, error)) (Response, error) {
	read := func() (Response, error, bool) {
		s.cacheMu.Lock()
		defer s.cacheMu.Unlock()
		entry, ok := s.cache[key]
		now := s.now()
		if refresh {
			return entry.response, entry.err, ok && now.Sub(entry.attempt) < 3*time.Second
		}
		return entry.response, nil, ok && entry.fresh(now, ttl)
	}
	if res, err, hit := read(); hit {
		return res, err
	}
	ch := s.flight.DoChan(key, func() (any, error) {
		if res, err, hit := read(); hit {
			return res, err
		}
		// 调用方只取消自己的等待；共享请求独立限时，供其他标签页继续使用。
		loadCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
		defer cancel()
		res, err := load(loadCtx)
		s.cacheMu.Lock()
		entry := s.cache[key]
		entry.attempt, entry.err = s.now(), err
		if err == nil {
			entry.response, entry.fetched = res, entry.attempt
		}
		s.cache[key] = entry
		s.cacheMu.Unlock()
		return res, err
	})
	select {
	case <-ctx.Done():
		return Response{}, ctx.Err()
	case result := <-ch:
		if result.Err != nil {
			return Response{}, result.Err
		}
		return result.Val.(Response), nil
	}
}
func (s *Service) GetLeaderboard(ctx context.Context, board, period string, refresh bool) (Response, error) {
	if !slices.Contains([]string{"usage", "cost", "cache", "success", "ttft"}, board) || !slices.Contains([]string{"today", "yesterday", "week", "month"}, period) {
		return Response{}, ErrInvalidRequest
	}
	return s.cached(ctx, board+"/"+period, 30*time.Second, refresh, func(ctx context.Context) (Response, error) { return s.client.FetchLeaderboard(ctx, board, period) })
}

func (s *Service) GetModelInsights(ctx context.Context, granularity string, refresh bool) (Response, error) {
	if granularity != "day" && granularity != "week" {
		return Response{}, ErrInvalidRequest
	}
	const ttl = 30 * time.Second
	key := "insights/" + granularity
	s.cacheMu.Lock()
	entry := s.cache[key]
	s.cacheMu.Unlock()
	var upstream *HTTPError
	if errors.As(entry.err, &upstream) && upstream.RetryAfter > 0 {
		// 退避只限制上游请求；手动刷新失败不影响普通请求读取仍有效的快照。
		now := s.now()
		if !refresh && entry.fresh(now, ttl) {
			return entry.response, nil
		}
		remaining := upstream.RetryAfter - int(now.Sub(entry.attempt).Seconds())
		if remaining > 0 {
			limited := *upstream
			limited.RetryAfter = remaining
			return Response{}, &limited
		}
	}
	return s.cached(ctx, key, ttl, refresh, func(ctx context.Context) (Response, error) {
		etag := entry.response.Header.Get("ETag")
		res, err := s.client.fetchModelInsights(ctx, granularity, etag)
		if err == nil && res.Status == http.StatusNotModified {
			if etag == "" {
				return Response{}, errors.New("unexpected ranking insights 304")
			}
			return entry.response, nil
		}
		return res, err
	})
}

func (s *Service) GetAvatarCatalog(ctx context.Context) (Response, error) {
	return s.cached(ctx, "avatars", time.Hour, false, s.client.FetchAvatarCatalog)
}
func (s *Service) GetAvatarImage(ctx context.Context, path, etag string) (Response, error) {
	if !fs.ValidPath(path) || strings.ContainsAny(path, "\\%?#") {
		return Response{}, ErrAvatarNotFound
	}
	res, err := s.GetAvatarCatalog(ctx)
	if err != nil {
		return Response{}, err
	}
	var catalog struct{ Avatars []struct{ Path string } }
	if err := json.Unmarshal(res.Body, &catalog); err != nil {
		return Response{}, err
	}
	for _, avatar := range catalog.Avatars {
		if path == avatar.Path {
			return s.client.FetchAvatarImage(ctx, path, etag)
		}
	}
	return Response{}, ErrAvatarNotFound
}
