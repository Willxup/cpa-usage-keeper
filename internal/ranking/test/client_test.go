package ranking_test

import (
	"compress/gzip"
	"cpa-usage-keeper/internal/config"
	"cpa-usage-keeper/internal/ranking"
	"cpa-usage-keeper/internal/repository"
	"encoding/json"
	"errors"
	"fmt"
	"gorm.io/gorm"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := repository.OpenDatabase(config.Config{SQLitePath: filepath.Join(t.TempDir(), "app.db")})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return db
}
func TestProtocol(t *testing.T) {
	for _, tc := range []struct {
		status     int
		body, code string
	}{{200, `{"client_id":"42","display_name":"Alice","avatar_id":"1","avatar_url":"https://avatars.githubusercontent.com/u/42?v=4"}`, ""}, {201, `{"client_id":"42","display_name":"Alice","avatar_id":"1","avatar_url":"https://evil.example/a.png"}`, ""}, {202, "", ""}, {204, "", ""}, {409, `{"error":{"code":"revision_conflict"},"revision":"8"}`, "revision_conflict"}, {410, `{"error":{"code":"expired_day"}}`, "expired_day"}, {403, `<html>forbidden`, ""}} {
		t.Run(fmt.Sprint(tc.status), func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer test" {
					t.Error("missing credentials")
				}
				w.Header().Set("Retry-After", "5")
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			c := ranking.NewClient(srv.URL)
			var err error
			switch tc.status {
			case 204:
				err = c.Withdraw(t.Context(), "test")
			case 200, 201, 202:
				var receipt ranking.CompleteResponse
				receipt, err = c.CompleteRegistration(t.Context(), "test", "id")
				if receipt.Status != tc.status || (tc.status == 202 && receipt.RetryAfter != 5) || (tc.status != 202 && receipt.ClientID != "42") || (tc.status == 200 && receipt.AvatarURL != "https://avatars.githubusercontent.com/u/42?v=4") || (tc.status == 201 && receipt.AvatarURL != "") {
					t.Errorf("incorrect receipt: %+v", receipt)
				}
			default:
				err = c.PutDailyReport(t.Context(), "test", "2026-11-24", []byte(`{"revision":"1"}`))
				var e *ranking.HTTPError
				if !errors.As(err, &e) || e.Status != tc.status || e.Code != tc.code || (tc.status == 409 && e.Revision != "8") {
					t.Fatalf("unexpected protocol error: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}
func TestReportGzipAndReceipt(t *testing.T) {
	for _, ack := range []string{"1", "2"} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Content-Encoding") != "gzip" || r.Method != "PUT" {
				t.Error("expected compressed report")
			}
			z, err := gzip.NewReader(r.Body)
			if err != nil {
				t.Error(err)
				return
			}
			defer z.Close()
			data, _ := io.ReadAll(z)
			if !json.Valid(data) || len(data) <= 4096 {
				t.Error("invalid report")
			}
			fmt.Fprintf(w, `{"revision":%q}`, ack)
		}))
		err := ranking.NewClient(srv.URL).PutDailyReport(t.Context(), "secret", "2026-11-24", []byte(`{"revision":"001","padding":"`+strings.Repeat("a", 4100)+`"}`))
		srv.Close()
		if (err == nil) != (ack == "1") {
			t.Fatal("wrong receipt accepted/rejected", err)
		}
	}
}
func TestRedirectDoesNotSendSecret(t *testing.T) {
	dst := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("cross-origin redirect was followed") }))
	defer dst.Close()
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, dst.URL, 307) }))
	defer src.Close()
	if err := ranking.NewClient(src.URL).Withdraw(t.Context(), "secret"); err == nil {
		t.Fatal("expected redirect error")
	}
}
func TestSettings(t *testing.T) {
	db := testDB(t)
	s := ranking.NewSettings(db)
	ctx := t.Context()
	if err := s.SaveClient(ctx, ranking.ClientState{Status: "active", WriterSecret: "test"}); err != nil {
		t.Fatal(err)
	}
	c, err := ranking.NewSettings(db).LoadClient(ctx)
	if err != nil || c.WriterSecret != "test" {
		t.Fatal("client did not persist", err)
	}
	now := time.Date(2026, 11, 24, 0, 0, 0, 0, time.UTC)
	r := ranking.ReportState{Days: map[string]ranking.DayState{"2026-11-24": {Revision: 2}, "2026-11-23": {Revision: 1}, "2026-11-22": {}, "2026-11-25": {}}}
	if err := s.SaveReports(ctx, r, now); err != nil {
		t.Fatal(err)
	}
	r, err = s.LoadReports(ctx)
	if err != nil || len(r.Days) != 2 || r.Days["2026-11-24"].Revision != 2 || r.Days["2026-11-23"].Revision != 1 {
		t.Fatal(r, err)
	}
}
