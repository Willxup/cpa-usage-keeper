package ranking_test

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"cpa-usage-keeper/internal/ranking"
)

func TestPublicCacheAndAvatarAllowlist(t *testing.T) {
	var boards, catalogs atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("public request carried a credential")
		}
		switch r.URL.Path {
		case "/v1/leaderboards/usage/month":
			if boards.Add(1) == 1 {
				w.WriteHeader(503)
				io.WriteString(w, `{"error":{"code":"leaderboard_unavailable"}}`)
			} else {
				io.WriteString(w, `{"entries":[]}`)
			}
		case "/v1/leaderboards/cost/today":
			io.WriteString(w, `{"board":"cost","period":"today","entries":[{"metric":"1234.56"}]}`)
		case "/avatars/catalog.json":
			catalogs.Add(1)
			io.WriteString(w, `{"avatars":[{"path":"images/001.webp"}]}`)
		case "/avatars/images/001.webp":
			if r.Header.Get("If-None-Match") != `"v1"` {
				t.Error("missing conditional header")
			}
			w.Header().Set("ETag", `"v1"`)
			w.WriteHeader(304)
		default:
			t.Error("unexpected public path", r.URL.Path)
		}
	}))
	defer srv.Close()
	now := time.Now()
	s := ranking.NewService(nil, nil, ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return now }})
	ctx := t.Context()
	if _, err := s.GetLeaderboard(ctx, "usage", "all", false); !errors.Is(err, ranking.ErrInvalidRequest) {
		t.Fatal("invalid period accepted")
	}
	if _, err := s.GetLeaderboard(ctx, "unknown", "today", false); !errors.Is(err, ranking.ErrInvalidRequest) {
		t.Fatal("invalid board accepted")
	}
	if _, err := s.GetLeaderboard(ctx, "overall", "today", false); !errors.Is(err, ranking.ErrInvalidRequest) {
		t.Fatal("removed overall board accepted")
	}
	if costRes, err := s.GetLeaderboard(ctx, "cost", "today", false); err != nil || string(costRes.Body) != `{"board":"cost","period":"today","entries":[{"metric":"1234.56"}]}` {
		t.Fatal("cost board rejected", err)
	}
	if _, err := s.GetLeaderboard(ctx, "usage", "month", false); err == nil {
		t.Fatal("503 lost")
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if _, err := s.GetLeaderboard(ctx, "usage", "month", false); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if boards.Load() != 2 {
		t.Fatal("cache did not coalesce requests")
	}
	if _, err := s.GetLeaderboard(ctx, "usage", "month", true); err != nil || boards.Load() != 2 {
		t.Fatal("rapid refresh bypassed cooldown")
	}
	now = now.Add(4 * time.Second)
	if _, err := s.GetLeaderboard(ctx, "usage", "month", true); err != nil || boards.Load() != 3 {
		t.Fatal("manual refresh served stale board")
	}
	now = now.Add(31 * time.Second)
	if _, err := s.GetLeaderboard(ctx, "usage", "month", false); err != nil || boards.Load() != 4 {
		t.Fatal("stale board served")
	}
	for _, path := range []string{"../private", "images/missing.webp"} {
		if _, err := s.GetAvatarImage(ctx, path, ""); !errors.Is(err, ranking.ErrAvatarNotFound) {
			t.Fatal("accepted path", path)
		}
	}
	res, err := s.GetAvatarImage(ctx, "images/001.webp", `"v1"`)
	if err != nil || res.Status != 304 || res.Header.Get("ETag") != `"v1"` || catalogs.Load() != 1 {
		t.Fatal("bad conditional image response", err)
	}
}

func TestInsightsBackoffAllowsFreshSnapshot(t *testing.T) {
	for _, status := range []int{http.StatusServiceUnavailable, http.StatusTooManyRequests} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			const snapshot = `{"granularity":"day","series":[]}`
			var calls atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if calls.Add(1) == 1 {
					io.WriteString(w, snapshot)
					return
				}
				w.Header().Set("Retry-After", "60")
				w.WriteHeader(status)
				io.WriteString(w, `{"error":{"code":"busy"}}`)
			}))
			defer srv.Close()
			now := time.Now()
			s := ranking.NewService(nil, nil, ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return now }})
			check := func(refresh bool, retryAfter int) {
				t.Helper()
				res, err := s.GetModelInsights(t.Context(), "day", refresh)
				if retryAfter == 0 {
					if err != nil || string(res.Body) != snapshot {
						t.Fatal("expected fresh snapshot", err)
					}
					return
				}
				var limited *ranking.HTTPError
				if !errors.As(err, &limited) || limited.Status != status || limited.RetryAfter != retryAfter {
					t.Fatalf("expected %d with Retry-After %d, got %+v", status, retryAfter, limited)
				}
			}
			check(false, 0)
			now = now.Add(5 * time.Second)
			check(true, 60)
			now = now.Add(4 * time.Second)
			check(false, 0)
			check(true, 56)
			// 失败的手动刷新不能延长最初快照的 30 秒有效期。
			now = now.Add(21 * time.Second)
			check(false, 35)
			if calls.Load() != 2 {
				t.Fatal("retried upstream during backoff", calls.Load())
			}
		})
	}
}

func TestCancelSharedBoardWaiter(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			close(started)
		}
		<-release
		io.WriteString(w, `{"entries":[]}`)
	}))
	defer srv.Close()
	s := ranking.NewService(nil, nil, ranking.Options{BaseURL: srv.URL})
	ctx, cancel := context.WithCancel(t.Context())
	result := make(chan error, 1)
	go func() { _, err := s.GetLeaderboard(ctx, "usage", "today", false); result <- err }()
	<-started
	cancel()
	err := <-result
	close(release)
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := s.GetLeaderboard(t.Context(), "usage", "today", false); err != nil || calls.Load() != 1 {
		t.Fatal("shared fetch lost", err)
	}
}
