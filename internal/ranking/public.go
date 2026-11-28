package ranking

import (
	"context"
	"encoding/json"
	"io/fs"
	"slices"
	"strings"
	"time"
)

type cacheEntry struct {
	response Response
	until    time.Time
}

func (s *Service) cached(ctx context.Context, key string, ttl time.Duration, load func(context.Context) (Response, error)) (Response, error) {
	read := func() (Response, bool) {
		s.cacheMu.Lock()
		defer s.cacheMu.Unlock()
		entry, ok := s.cache[key]
		return entry.response, ok && s.now().Before(entry.until)
	}
	if res, hit := read(); hit {
		return res, nil
	}
	ch := s.flight.DoChan(key, func() (any, error) {
		if res, hit := read(); hit {
			return res, nil
		}
		res, err := load(ctx)
		if err == nil {
			s.cacheMu.Lock()
			s.cache[key] = cacheEntry{res, s.now().Add(ttl)}
			s.cacheMu.Unlock()
		}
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
func (s *Service) GetLeaderboard(ctx context.Context, board, period string) (Response, error) {
	if !slices.Contains([]string{"overall", "usage", "cache", "success", "ttft"}, board) || !slices.Contains([]string{"today", "yesterday", "week", "month"}, period) {
		return Response{}, ErrInvalidRequest
	}
	return s.cached(ctx, board+"/"+period, 30*time.Second, func(ctx context.Context) (Response, error) { return s.client.FetchLeaderboard(ctx, board, period) })
}
func (s *Service) GetAvatarCatalog(ctx context.Context) (Response, error) {
	return s.cached(ctx, "avatars", time.Hour, s.client.FetchAvatarCatalog)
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
