package ranking_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/ranking"
	"gorm.io/gorm"
)

type identityFunc func(context.Context) (string, error)

func (f identityFunc) FetchServerID(ctx context.Context) (string, error) { return f(ctx) }

func TestRankingRegistrationLifecycle(t *testing.T) {
	db := testDB(t)
	ctx := t.Context()
	store := ranking.NewSettings(db)
	var status atomic.Int32
	var lastStartAvatar string
	status.Store(202)
	now := time.Now().UTC()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/clients/register/start":
			var body map[string]string
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode start body: %v", err)
			}
			if _, ok := body["return_to"]; ok {
				t.Error("start body included return_to")
			}
			lastStartAvatar = body["avatar_id"]
			c, err := store.LoadClient(r.Context())
			if err != nil || len(c.WriterSecret) != 43 || r.Header.Get("Authorization") != "Bearer "+c.WriterSecret {
				t.Error("secret not persisted before start")
			}
			io.WriteString(w, `{"request_id":"req","authorize_url":"https://ranking.example/auth"}`)
		case "/v1/clients/register/complete":
			w.Header().Set("Retry-After", "4")
			w.WriteHeader(int(status.Load()))
			switch status.Load() {
			case 410:
				io.WriteString(w, `{"error":{"code":"registration_request_expired"}}`)
			case 403:
				io.WriteString(w, `{"error":{"code":"github_authorization_denied"}}`)
			case 409:
				io.WriteString(w, `{"error":{"code":"github_account_seat_limit"}}`)
			case 503:
				io.WriteString(w, `{"error":{"code":"registration_closed"}}`)
			case 200, 201:
				io.WriteString(w, `{"client_id":"42","display_name":"Alice","avatar_id":"1"}`)
			}
		case "/v1/clients/withdraw":
			w.WriteHeader(204)
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
		}
	}))
	defer srv.Close()
	var cpaCalls int
	s := ranking.NewService(db, identityFunc(func(context.Context) (string, error) { cpaCalls++; return "", errors.New("old CPA") }), ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return now }})
	start := func() {
		t.Helper()
		out, err := s.StartRegistration(ctx, "1")
		if err != nil || !out.ExpiresAt.Equal(now.Add(10*time.Minute)) {
			t.Fatal(out, err)
		}
	}
	if err := store.SaveClient(ctx, ranking.ClientState{Status: "withdrawn"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Withdraw(ctx); err != nil {
		t.Fatal("repeat withdrawal of a withdrawn seat", err)
	}
	start()
	c, err := store.LoadClient(ctx)
	if err != nil || c.ServerIDSource != "fallback" || len(c.ServerID) != 36 || c.ServerID != c.FallbackServerID || c.ServerID[14] != '4' {
		t.Fatal("invalid fallback", err)
	}
	pending, err := s.CompleteRegistration(ctx)
	if err != nil || pending.RetryAfter != 4 {
		t.Fatal(pending, err)
	}
	now = now.Add(11 * time.Minute)
	st, err := s.Status(ctx)
	if err != nil || st.Status != "unregistered" || st.PendingAuthorizeURL != "" {
		t.Fatal(st, err)
	}
	if _, err := s.StartRegistration(ctx, ""); err != nil {
		t.Fatal("could not restart expired registration", err)
	}
	if lastStartAvatar != "" {
		t.Fatalf("expired pending avatar leaked: %q", lastStartAvatar)
	}
	if err := s.CancelPendingRegistration(ctx); err != nil {
		t.Fatal(err)
	}
	for _, code := range []int32{410, 403, 409, 503} {
		start()
		status.Store(code)
		var remote *ranking.HTTPError
		if _, err := s.CompleteRegistration(ctx); !errors.As(err, &remote) || remote.Status != int(code) {
			t.Fatalf("expected upstream registration error %d: %v", code, err)
		}
		v, err := store.LoadClient(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if v.Status != "unregistered" || v.PendingRequestID != "" || v.PendingAvatarID != "" || v.PendingAuthorizeURL != "" || v.PendingExpiresAt != nil {
			t.Fatalf("upstream error %d did not clear pending registration", code)
		}
		if v.WriterSecret != c.WriterSecret || v.ServerID != c.ServerID {
			t.Fatalf("upstream error %d changed unbound credentials", code)
		}
	}
	start()
	for range 2 {
		if err := s.CancelPendingRegistration(ctx); err != nil {
			t.Fatal(err)
		}
	}
	start()
	status.Store(201)
	if _, err := s.CompleteRegistration(ctx); err != nil {
		t.Fatal(err)
	}
	if out, err := s.CompleteRegistration(ctx); err != nil || out.Status != "active" || out.HTTPStatus != 200 {
		t.Fatal(out, err)
	}
	st, err = s.Status(ctx)
	raw, _ := json.Marshal(st)
	if err != nil || st.Status != "active" || st.ClientID != "42" || strings.Contains(string(raw), c.WriterSecret) || strings.Contains(string(raw), "writer_secret") {
		t.Fatal("status not redacted or not active", err)
	}
	if cpaCalls != 1 {
		t.Fatal("identity should be locked")
	}
	for range 2 {
		if err := s.Withdraw(ctx); err != nil {
			t.Fatal(err)
		}
	}
	v, _ := store.LoadClient(ctx)
	if v.WriterSecret != "" || v.Status != "unregistered" || v.FallbackServerID != c.FallbackServerID {
		t.Fatal("withdrawal failed to release credential")
	}
	start()
	v, _ = store.LoadClient(ctx)
	if v.WriterSecret == c.WriterSecret || v.ServerID != c.ServerID {
		t.Fatal("bad rejoin identity")
	}
	status.Store(200)
	if _, err := s.CompleteRegistration(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestRankingRegistrationReopenAndDisabledSeat(t *testing.T) {
	db := testDB(t)
	ctx := t.Context()
	store := ranking.NewSettings(db)
	var starts atomic.Int32
	var unbanned atomic.Bool
	credentials := make(chan string, 3)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/clients/register/start":
			n := starts.Add(1)
			var body ranking.StartRequest
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.AvatarID != "7" {
				t.Error("missing selected avatar", err)
			}
			credentials <- r.Header.Get("Authorization")
			fmt.Fprintf(w, `{"request_id":"req-%d","authorize_url":"https://ranking.example/auth/%d"}`, n, n)
		case "/v1/clients/register/complete":
			var body struct {
				RequestID string `json:"request_id"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || (body.RequestID != "req-2" && body.RequestID != "req-3") {
				t.Error("completion did not use the expected request", err)
			}
			if unbanned.Load() {
				io.WriteString(w, `{"client_id":"42","display_name":"Alice","avatar_id":"7"}`)
				return
			}
			w.WriteHeader(http.StatusForbidden)
			io.WriteString(w, `{"error":{"code":"client_disabled"}}`)
		default:
			t.Error("unexpected upstream path", r.URL.Path)
		}
	}))
	defer srv.Close()
	s := ranking.NewService(db, nil, ranking.Options{BaseURL: srv.URL})
	for i, avatar := range []string{"7", ""} {
		auth, err := s.StartRegistration(ctx, avatar)
		if err != nil || auth.AuthorizeURL != fmt.Sprintf("https://ranking.example/auth/%d", i+1) {
			t.Fatal("unexpected authorization URL", auth, err)
		}
	}
	first, second := <-credentials, <-credentials
	if first == "" || first != second {
		t.Fatal("reopened registration did not reuse the writer credential")
	}
	var remote *ranking.HTTPError
	if _, err := s.CompleteRegistration(ctx); !errors.As(err, &remote) || remote.Status != 403 || remote.Code != "client_disabled" {
		t.Fatal("expected upstream client_disabled", err)
	}
	c, err := store.LoadClient(ctx)
	if err != nil || c.Status != "unregistered" || c.PendingRequestID != "" || c.PendingAuthorizeURL != "" || c.PendingExpiresAt != nil || c.PendingAvatarID != "" || c.WriterSecret == "" {
		t.Fatal("unbound disabled rejection must reset to unregistered with credential intact", c, err)
	}
	unbanned.Store(true)
	if _, err := s.StartRegistration(ctx, "7"); err != nil {
		t.Fatal("could not retry registration after unban", err)
	}
	if third := <-credentials; third != first {
		t.Fatal("retry after unban did not reuse unbound writer credential")
	}
	if out, err := s.CompleteRegistration(ctx); err != nil || out.Status != "active" {
		t.Fatal("expected active seat after unban", out, err)
	}
}

func TestRankingWorkerSyncsTodayAfterYesterdayRejected(t *testing.T) {
	db := testDB(t)
	ctx := t.Context()
	now := time.Date(2026, 4, 15, 12, 0, 0, 0, time.UTC)
	today, yesterday := now.Format(time.DateOnly), now.AddDate(0, 0, -1).Format(time.DateOnly)
	store := ranking.NewSettings(db)
	if err := store.SaveClient(ctx, ranking.ClientState{Status: "active", WriterSecret: "writer"}); err != nil {
		t.Fatal(err)
	}
	for _, day := range []time.Time{now.AddDate(0, 0, -1), now} {
		if err := db.Create(&entities.UsageEvent{EventKey: day.Format(time.DateOnly), Model: "a", Timestamp: day}).Error; err != nil {
			t.Fatal(err)
		}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "PUT /v1/clients/report/" + yesterday:
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			io.WriteString(w, `{"error":{"code":"request_too_large"}}`)
		case "PUT /v1/clients/report/" + today:
			io.WriteString(w, `{"revision":"1"}`)
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
	}))
	defer srv.Close()
	s := ranking.NewService(db, nil, ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return now }})
	var remote *ranking.HTTPError
	if err := s.TriggerSync(ctx); !errors.As(err, &remote) || remote.Code != "request_too_large" {
		t.Fatalf("expected yesterday's rejection, got %v", err)
	}
	reports, err := store.LoadReports(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if d := reports.Days[yesterday]; d.Revision != 1 || d.AckedDigest != "" || d.LastSyncedAt != nil {
		t.Fatalf("unexpected rejected day state: %+v", d)
	}
	if d := reports.Days[today]; d.Revision != 1 || d.AckedDigest == "" || d.LastSyncedAt == nil {
		t.Fatalf("today was not acknowledged in the same round: %+v", d)
	}
}

func TestWorkerConflictGatewayAndSeatRecovery(t *testing.T) {
	db := testDB(t)
	ctx := t.Context()
	day := time.Now().UTC()
	store := ranking.NewSettings(db)
	if err := store.SaveClient(ctx, ranking.ClientState{Status: "active", WriterSecret: "writer"}); err != nil {
		t.Fatal(err)
	}
	var mode atomic.Int32
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/clients/report/"+day.Format(time.DateOnly) || r.Method != "PUT" {
			t.Error("wrong day or method", r.URL.Path)
		}
		var body struct {
			SchemaVersion   int    `json:"schema_version"`
			Revision        string `json:"revision"`
			ReportingClient string `json:"reporting_client"`
			Items           []struct {
				RequestCount string `json:"request_count"`
			} `json:"items"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.SchemaVersion != 1 || body.ReportingClient != "keeper" || len(body.Items) != 1 {
			t.Error("partial/empty report or wrong reporting_client", body, err)
			return
		}
		switch mode.Load() {
		case 1:
			w.WriteHeader(403)
			io.WriteString(w, "<html>forbidden")
		case 2:
			w.WriteHeader(409)
			io.WriteString(w, `{"error":{"code":"revision_conflict"},"revision":"8"}`)
			mode.Store(3)
			if err := db.Create(&entities.UsageEvent{EventKey: "new", Model: "a", Timestamp: day}).Error; err != nil {
				t.Error(err)
			}
		case 3:
			if body.Revision != "9" || body.Items[0].RequestCount != "2" {
				t.Error("conflict did not refresh entire snapshot", body)
			}
			fmt.Fprintf(w, `{"revision":%q}`, body.Revision)
		case 4:
			w.WriteHeader(403)
			io.WriteString(w, `{"error":{"code":"client_disabled"}}`)
		case 5:
			fmt.Fprintf(w, `{"revision":%q}`, body.Revision)
		case 6:
			w.WriteHeader(403)
			io.WriteString(w, `{"error":{"code":"client_withdrawn"}}`)
		default:
			t.Error("unexpected network request")
		}
	}))
	defer srv.Close()
	// 注入首次立即启动、下一轮即取消的计时器；每轮重建服务验证仅依赖本地持久状态。
	round := func(disabled bool) {
		t.Helper()
		run, cancel := context.WithCancel(ctx)
		defer cancel()
		s := ranking.NewService(db, nil, ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return day }, Jitter: func(lo, hi time.Duration) time.Duration {
			if lo == 10*time.Second && hi == 90*time.Second {
				return 0
			}
			if disabled && (lo != 30*time.Minute || hi != 40*time.Minute) || !disabled && (lo != 5*time.Minute || hi != 10*time.Minute) {
				t.Errorf("unexpected delay %v-%v", lo, hi)
			}
			cancel()
			return time.Hour
		}})
		if err := s.Run(run); err != nil {
			t.Fatal(err)
		}
	}
	add := func(key string) {
		t.Helper()
		if err := db.Create(&entities.UsageEvent{EventKey: key, Model: "a", Timestamp: day}).Error; err != nil {
			t.Fatal(err)
		}
	}
	round(false)
	add("first")
	mode.Store(1)
	round(false)
	c, _ := store.LoadClient(ctx)
	if c.Status != "active" || c.WriterSecret != "writer" {
		t.Fatal("HTML error changed seat")
	}
	mode.Store(2)
	round(false)
	before := calls.Load()
	if before != 3 {
		t.Fatal("conflict retry count", before)
	}
	round(false)
	if calls.Load() != before {
		t.Fatal("unchanged snapshot sent twice")
	}
	r, _ := store.LoadReports(ctx)
	if d := r.Days[day.Format(time.DateOnly)]; d.Revision != 9 || d.LastSyncedAt == nil || d.AckedDigest == "" {
		t.Fatal("ack not persisted")
	}
	add("third")
	mode.Store(4)
	round(true)
	mode.Store(5)
	round(false)
	c, _ = store.LoadClient(ctx)
	if c.Status != "active" {
		t.Fatal("not restored")
	}
	add("fourth")
	mode.Store(6)
	{
		// 被上游退榜后，worker 必须清除绑定并直接挂起等待唤醒，不再按 5-10 分钟定时轮询。
		runCtx, cancelRun := context.WithCancel(ctx)
		defer cancelRun()
		var jitterCalls atomic.Int32
		s := ranking.NewService(db, nil, ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return day }, Jitter: func(lo, hi time.Duration) time.Duration {
			if jitterCalls.Add(1) == 1 && lo == 10*time.Second && hi == 90*time.Second {
				return 0
			}
			t.Errorf("unexpected post-withdrawal polling jitter %v-%v", lo, hi)
			return time.Hour
		}})
		done := make(chan error, 1)
		go func() { done <- s.Run(runCtx) }()
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			cur, _ := store.LoadClient(ctx)
			if cur.Status == "withdrawn" {
				break
			}
			time.Sleep(5 * time.Millisecond)
		}
		cancelRun()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(time.Second):
			t.Fatal("withdrawn ranking worker did not exit after cancel")
		}
		if jitterCalls.Load() != 1 {
			t.Fatalf("expected only startup jitter before withdrawal park, got %d", jitterCalls.Load())
		}
	}
	c, _ = store.LoadClient(ctx)
	r, _ = store.LoadReports(ctx)
	if c.Status != "withdrawn" || c.WriterSecret != "" || len(r.Days) != 0 {
		t.Fatal("withdrawn state not cleared")
	}
	if err := store.SaveClient(ctx, ranking.ClientState{Status: "active", WriterSecret: "writer"}); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("DROP TABLE usage_events").Error; err != nil {
		t.Fatal(err)
	}
	before = calls.Load()
	round(false)
	if before != calls.Load() {
		t.Fatal("query failure sent a report")
	}
}

func TestActivationDaySkipsPreJoinYesterdayAndCatchesUpNextDay(t *testing.T) {
	db := testDB(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	for _, ts := range []time.Time{
		time.Date(2026, 11, 29, 18, 0, 0, 0, time.UTC),
		time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC),
	} {
		if err := db.Create(&entities.UsageEvent{EventKey: ts.Format(time.RFC3339), Model: "gpt-5", Timestamp: ts}).Error; err != nil {
			t.Fatal(err)
		}
	}

	var synced []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "POST" && r.URL.Path == "/v1/clients/register/start":
			io.WriteString(w, `{"request_id":"req-1","authorize_url":"https://ranking.example/auth"}`)
		case r.Method == "POST" && r.URL.Path == "/v1/clients/register/complete":
			w.WriteHeader(http.StatusCreated)
			io.WriteString(w, `{"client_id":"42","display_name":"Alice","avatar_id":"1"}`)
		case r.Method == "POST" && r.URL.Path == "/v1/clients/withdraw":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == "PUT" && strings.HasPrefix(r.URL.Path, "/v1/clients/report/"):
			day := strings.TrimPrefix(r.URL.Path, "/v1/clients/report/")
			var body struct {
				Revision        string `json:"revision"`
				ReportingClient string `json:"reporting_client"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ReportingClient != "keeper" {
				t.Errorf("decode report: body=%+v err=%v", body, err)
				return
			}
			synced = append(synced, day)
			fmt.Fprintf(w, `{"revision":%q}`, body.Revision)
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
	}))
	defer srv.Close()

	s := ranking.NewService(db, nil, ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return now }})
	if _, err := s.StartRegistration(ctx, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CompleteRegistration(ctx); err != nil {
		t.Fatal(err)
	}
	if err := s.TriggerSync(ctx); err != nil {
		t.Fatal(err)
	}
	if strings.Join(synced, ",") != "2026-11-30" {
		t.Fatalf("expected only activation day 2026-11-30, got %v", synced)
	}

	// 跨过 UTC 零点后，激活日成为昨日，零点前尾段迟到事件仍正常补齐。
	late := time.Date(2026, 11, 30, 23, 58, 0, 0, time.UTC)
	nextMorning := time.Date(2026, 12, 1, 0, 5, 0, 0, time.UTC)
	for _, ts := range []time.Time{late, nextMorning} {
		if err := db.Create(&entities.UsageEvent{EventKey: ts.Format(time.RFC3339), Model: "gpt-5", Timestamp: ts}).Error; err != nil {
			t.Fatal(err)
		}
	}
	synced = nil
	now = nextMorning
	if err := s.TriggerSync(ctx); err != nil {
		t.Fatal(err)
	}
	if strings.Join(synced, ",") != "2026-11-30,2026-12-01" {
		t.Fatalf("expected yesterday catch-up + today sync, got %v", synced)
	}

	// 退榜并于次日重新加入后，再次以新激活日为下界，不回溯前一日。
	if err := s.Withdraw(ctx); err != nil {
		t.Fatal(err)
	}
	rejoinDay := time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)
	if err := db.Create(&entities.UsageEvent{EventKey: rejoinDay.Format(time.RFC3339), Model: "gpt-5", Timestamp: rejoinDay}).Error; err != nil {
		t.Fatal(err)
	}
	synced = nil
	now = rejoinDay
	if _, err := s.StartRegistration(ctx, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CompleteRegistration(ctx); err != nil {
		t.Fatal(err)
	}
	if err := s.TriggerSync(ctx); err != nil {
		t.Fatal(err)
	}
	if strings.Join(synced, ",") != "2026-12-02" {
		t.Fatalf("expected rejoin to skip pre-rejoin yesterday 2026-12-01, got %v", synced)
	}
}

func TestRankingWorkerParksWhenUnregisteredAndWakesOnRegistration(t *testing.T) {
	db := testDB(t)
	ctx := t.Context()
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	if err := db.Create(&entities.UsageEvent{EventKey: "park-wake-evt", Model: "gpt-5", Timestamp: now}).Error; err != nil {
		t.Fatal(err)
	}

	uploaded := make(chan string, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/clients/register/start":
			io.WriteString(w, `{"request_id":"req-park","authorize_url":"https://ranking.example/auth"}`)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/clients/register/complete":
			w.WriteHeader(http.StatusCreated)
			io.WriteString(w, `{"client_id":"99","display_name":"Bob","avatar_id":"2"}`)
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/v1/clients/report/"):
			uploaded <- strings.TrimPrefix(r.URL.Path, "/v1/clients/report/")
			io.WriteString(w, `{"revision":"1"}`)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
	}))
	defer srv.Close()

	var jitterCalls atomic.Int32
	s := ranking.NewService(db, nil, ranking.Options{
		BaseURL: srv.URL,
		Now:     func() time.Time { return now },
		Jitter: func(time.Duration, time.Duration) time.Duration {
			jitterCalls.Add(1)
			return time.Hour
		},
	})

	var totalQueries atomic.Int64
	const cb = "test:ranking_parked_idle_queries"
	if err := db.Callback().Query().Before("gorm:query").Register(cb, func(*gorm.DB) {
		totalQueries.Add(1)
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Callback().Query().Remove(cb) })

	runCtx, cancelRun := context.WithCancel(ctx)
	done := make(chan error, 1)
	go func() { done <- s.Run(runCtx) }()
	t.Cleanup(func() {
		cancelRun()
		<-done
	})

	// 等初始状态检查完成并进入挂起后观察数据库查询，确认未参榜期间零空轮询。
	deadline := time.Now().Add(time.Second)
	for totalQueries.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	beforeIdle := totalQueries.Load()
	time.Sleep(50 * time.Millisecond)
	if afterIdle := totalQueries.Load(); afterIdle != beforeIdle || jitterCalls.Load() != 0 {
		t.Fatalf("unregistered worker polled while parked: queries=%d->%d jitters=%d", beforeIdle, afterIdle, jitterCalls.Load())
	}

	// 完成注册后立即唤醒挂起中的 worker 并上报当日数据。
	if _, err := s.StartRegistration(ctx, "2"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CompleteRegistration(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case day := <-uploaded:
		if day != now.Format(time.DateOnly) {
			t.Fatalf("unexpected synced day %q", day)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("parked worker did not wake up and sync after registration completed")
	}
}

func TestRankingStatusAndWithdrawDoNotBlockOnSlowReportUpload(t *testing.T) {
	db := testDB(t)
	ctx := t.Context()
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	store := ranking.NewSettings(db)
	if err := store.SaveClient(ctx, ranking.ClientState{Status: "active", WriterSecret: "secret-1", ActivatedDay: now.Format(time.DateOnly)}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&entities.UsageEvent{EventKey: "slow-upload-evt", Model: "gpt-5", Timestamp: now}).Error; err != nil {
		t.Fatal(err)
	}

	uploadStarted := make(chan struct{})
	releaseUpload := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPut:
			close(uploadStarted)
			<-releaseUpload
			io.WriteString(w, `{"revision":"1"}`)
		case http.MethodPost:
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
	}))
	defer srv.Close()

	s := ranking.NewService(db, nil, ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return now }})
	syncDone := make(chan error, 1)
	go func() { syncDone <- s.TriggerSync(ctx) }()

	select {
	case <-uploadStarted:
	case <-time.After(2 * time.Second):
		close(releaseUpload)
		t.Fatal("report upload did not start")
	}

	// PutDailyReport 阻塞期间，Status 必须立即返回（不等待远端 HTTP RTT）。
	statusDone := make(chan ranking.Status, 1)
	go func() {
		st, err := s.Status(ctx)
		if err != nil {
			t.Errorf("Status during slow upload: %v", err)
			return
		}
		statusDone <- st
	}()
	select {
	case st := <-statusDone:
		if st.Status != "active" {
			t.Fatalf("unexpected status during slow upload: %+v", st)
		}
	case <-time.After(300 * time.Millisecond):
		close(releaseUpload)
		t.Fatal("Status blocked on slow PutDailyReport HTTP I/O")
	}

	// 在途上报期间并发退榜必须立即成功，且放行旧 HTTP 后不能把旧 ack 写回已清空状态。
	withdrawDone := make(chan error, 1)
	go func() { withdrawDone <- s.Withdraw(ctx) }()
	select {
	case err := <-withdrawDone:
		if err != nil {
			close(releaseUpload)
			t.Fatalf("Withdraw during slow upload failed: %v", err)
		}
	case <-time.After(300 * time.Millisecond):
		close(releaseUpload)
		t.Fatal("Withdraw blocked on slow PutDailyReport HTTP I/O")
	}

	close(releaseUpload)
	if err := <-syncDone; err != nil {
		t.Fatalf("TriggerSync returned unexpected error after concurrent withdraw: %v", err)
	}
	c, err := store.LoadClient(ctx)
	if err != nil || c.Status != "unregistered" || c.WriterSecret != "" {
		t.Fatalf("in-flight upload corrupted withdrawn client state: %+v err=%v", c, err)
	}
	reports, err := store.LoadReports(ctx)
	if err != nil || len(reports.Days) != 0 {
		t.Fatalf("in-flight upload wrote ack back after withdraw: %+v err=%v", reports, err)
	}
}

func TestRankingWorkerHandlesRateLimitRetryAfterAndMissingCredential(t *testing.T) {
	db := testDB(t)
	ctx := t.Context()
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	store := ranking.NewSettings(db)
	if err := store.SaveClient(ctx, ranking.ClientState{Status: "active", WriterSecret: "", ActivatedDay: now.Format(time.DateOnly)}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&entities.UsageEvent{EventKey: "retry-after-evt", Model: "gpt-5", Timestamp: now}).Error; err != nil {
		t.Fatal(err)
	}
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.Header().Set("Retry-After", "60")
		w.WriteHeader(http.StatusTooManyRequests)
		io.WriteString(w, `{"error":{"code":"rate_limited"}}`)
	}))
	defer srv.Close()

	s := ranking.NewService(db, nil, ranking.Options{BaseURL: srv.URL, Now: func() time.Time { return now }})
	if err := s.TriggerSync(ctx); err == nil || !strings.Contains(err.Error(), "credential missing") {
		t.Fatalf("expected missing credential error, got %v", err)
	}

	// 补齐密钥后收到 429 Retry-After 应记录退避时间；在退避窗口内再次触发不再打远端。
	if err := store.SaveClient(ctx, ranking.ClientState{Status: "active", WriterSecret: "secret-rl", ActivatedDay: now.Format(time.DateOnly)}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(15 * time.Second)
	var remote *ranking.HTTPError
	if err := s.TriggerSync(ctx); !errors.As(err, &remote) || remote.Status != http.StatusTooManyRequests {
		t.Fatalf("expected 429 error, got %v", err)
	}
	now = now.Add(15 * time.Second)
	if err := s.TriggerSync(ctx); err != nil {
		t.Fatalf("expected retry-after cooldown to skip sync without error, got %v", err)
	}
	if got := attempts.Load(); got != 1 {
		t.Fatalf("expected 1 remote attempt during retry-after window, got %d", got)
	}

	// 退榜后触发手动同步应直接静默返回，不再发起上报。
	if err := store.SaveClient(ctx, ranking.ClientState{Status: "unregistered"}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(2 * time.Minute)
	if err := s.TriggerSync(ctx); err != nil {
		t.Fatalf("expected unregistered TriggerSync to return nil, got %v", err)
	}
	if got := attempts.Load(); got != 1 {
		t.Fatalf("expected no remote attempt after unregister, got %d", got)
	}
}
