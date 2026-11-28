package ranking_test

import (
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
		case "/v1/leaderboards/overall/month":
			if boards.Add(1) == 1 {
				w.WriteHeader(503)
				io.WriteString(w, `{"error":{"code":"leaderboard_unavailable"}}`)
			} else {
				io.WriteString(w, `{"entries":[]}`)
			}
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
	if _, err := s.GetLeaderboard(ctx, "overall", "all"); !errors.Is(err, ranking.ErrInvalidRequest) {
		t.Fatal("invalid period accepted")
	}
	if _, err := s.GetLeaderboard(ctx, "overall", "month"); err == nil {
		t.Fatal("503 lost")
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if _, err := s.GetLeaderboard(ctx, "overall", "month"); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if boards.Load() != 2 {
		t.Fatal("cache did not coalesce requests")
	}
	now = now.Add(31 * time.Second)
	if _, err := s.GetLeaderboard(ctx, "overall", "month"); err != nil || boards.Load() != 3 {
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
