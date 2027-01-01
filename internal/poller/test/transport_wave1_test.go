package poller_test

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"cpa-usage-keeper/internal/cpa"
	"cpa-usage-keeper/internal/poller"
	servicedto "cpa-usage-keeper/internal/service/dto"
)

func TestRedisSubscribeDegradedPollingCoolsDownDeadRedisInsteadOf1HzStorm(t *testing.T) {
	writer := newFakeInboxWriter()
	redisSource := &fakePullSource{
		errs: []error{
			nil, // 初次 subscribe backfill 成功
			errors.New("redis down"),
			errors.New("redis still down"),
		},
	}
	httpSource := &fakePullSource{
		batches: [][]string{
			{`{"request_id":"http-1"}`},
			{`{"request_id":"http-2"}`},
			{`{"request_id":"http-3"}`},
		},
	}
	runner := poller.NewRedisIngestRunner(
		fakeSubscribeSource{sub: failingSubscription{err: io.EOF}},
		redisSource,
		httpSource,
		writer,
		poller.RedisIngestRunnerConfig{IdleInterval: 2 * time.Millisecond, BatchSize: 10, HTTPBackoffInitial: 2 * time.Millisecond, HTTPBackoffMax: 5 * time.Millisecond},
	)
	stop := startRedisIngestTestRunner(t, runner)

	// 连续完成 3 轮 HTTP 降级拉取期间，坏掉的 Redis 只应尝试 1 次（加上启动 backfill 共 2 次），绝不能每次 HTTP 轮询都打 Redis。
	for range 3 {
		entry := writer.waitForInsert(t)
		if entry.source != poller.RedisIngestSourceHTTPPull {
			t.Fatalf("expected HTTP degraded pull, got %q", entry.source)
		}
	}
	stop()
	if got := redisSource.callCount(); got != 2 {
		t.Fatalf("redisSource calls = %d, want 2 (1 backfill + 1 degraded failure before 30s cooldown)", got)
	}
}

func TestRedisIngestRunnerShortCircuitsRedisPullOnSubscribeTransportFailure(t *testing.T) {
	writer := newFakeInboxWriter()
	redisSource := &fakePullSource{batches: [][]string{{`{"request_id":"should-not-call"}`}}}
	httpSource := &fakePullSource{batches: [][]string{{`{"request_id":"http-fast"}`}}}
	runner := poller.NewRedisIngestRunner(
		fakeSubscribeSource{err: cpa.ErrRedisQueueAuth},
		redisSource,
		httpSource,
		writer,
		redisIngestTestConfig(10),
	)
	stop := startRedisIngestTestRunner(t, runner)

	entry := writer.waitForInsert(t)
	stop()
	if entry.source != poller.RedisIngestSourceHTTPPull {
		t.Fatalf("expected HTTP pull after auth failure short-circuit, got %q", entry.source)
	}
	if calls := redisSource.callCount(); calls != 0 {
		t.Fatalf("expected RedisPull to be skipped after auth failure, got %d calls", calls)
	}
}

func TestRedisIngestRunnerSubscribeAdaptiveBatchingAndNoLiveCloseRace(t *testing.T) {
	// 通过真实 RESP 服务端推送多轮突发消息 + 空闲间隔，验证：
	// 1. 满批与空闲窗口都不会误关健康连接（原 windowCtx cancel 竞态 bug）；
	// 2. 订阅连接持续复用完成全部 3 批投递。
	done := make(chan struct{})
	defer close(done)
	server := newRESPServer(t, func(t *testing.T, conn net.Conn) {
		reader := bufio.NewReader(conn)
		readRESPCommandForPollerTest(t, reader)
		fmt.Fprint(conn, "+OK\r\n")
		readRESPCommandForPollerTest(t, reader)
		fmt.Fprint(conn, redisSubscribeAckForPollerTest())
		// 第 1 批：满批 2 条立即刷盘；第 2 批：单条等待空闲窗口 15ms 刷盘；第 3 批：单条验证连接仍然存活。
		fmt.Fprint(conn, redisMessageForPollerTest(`{"request_id":"b1-1"}`))
		fmt.Fprint(conn, redisMessageForPollerTest(`{"request_id":"b1-2"}`))
		time.Sleep(35 * time.Millisecond)
		fmt.Fprint(conn, redisMessageForPollerTest(`{"request_id":"b2-1"}`))
		time.Sleep(35 * time.Millisecond)
		fmt.Fprint(conn, redisMessageForPollerTest(`{"request_id":"b3-1"}`))
		<-done
	})

	source := poller.NewRedisSubscribeSource(poller.RedisSubscribeOptions{
		RedisAddr:     server.addr,
		ManagementKey: "secret",
		Timeout:       time.Second,
	})
	writer := newFakeInboxWriter()
	runner := poller.NewRedisIngestRunner(
		source,
		&fakePullSource{},
		&fakePullSource{},
		writer,
		poller.RedisIngestRunnerConfig{
			IdleInterval:             10 * time.Millisecond,
			BatchSize:                2,
			SubscribeBatchIdleWindow: 15 * time.Millisecond,
			SubscribeBatchMaxWindow:  40 * time.Millisecond,
		},
	)
	stop := startRedisIngestTestRunner(t, runner)

	var received []string
	for len(received) < 4 {
		entry := writer.waitForInsert(t)
		if entry.source != poller.RedisIngestSourceSubscribe {
			t.Fatalf("unexpected source %q", entry.source)
		}
		received = append(received, entry.messages...)
	}
	stop()
	want := []string{`{"request_id":"b1-1"}`, `{"request_id":"b1-2"}`, `{"request_id":"b2-1"}`, `{"request_id":"b3-1"}`}
	if !slices.Equal(received, want) {
		t.Fatalf("received = %v, want %v", received, want)
	}
}

func TestRedisSubscribePingKeepaliveAndCancelBlockedHandshake(t *testing.T) {
	t.Run("ping keepalive on idle", func(t *testing.T) {
		pingSeen := make(chan struct{})
		done := make(chan struct{})
		defer close(done)
		server := newRESPServer(t, func(t *testing.T, conn net.Conn) {
			reader := bufio.NewReader(conn)
			readRESPCommandForPollerTest(t, reader)
			fmt.Fprint(conn, "+OK\r\n")
			readRESPCommandForPollerTest(t, reader)
			fmt.Fprint(conn, redisSubscribeAckForPollerTest())
			cmd := readRESPCommandForPollerTest(t, reader)
			if len(cmd) == 1 && strings.EqualFold(cmd[0], cpa.ManagementRedisPingCommand) {
				close(pingSeen)
				fmt.Fprint(conn, "*2\r\n$4\r\npong\r\n$0\r\n\r\n")
				fmt.Fprint(conn, redisMessageForPollerTest(`{"request_id":"after-pong"}`))
			}
			<-done
		})

		source := poller.NewRedisSubscribeSource(poller.RedisSubscribeOptions{
			RedisAddr:     server.addr,
			ManagementKey: "secret",
			Timeout:       time.Second,
			PingInterval:  25 * time.Millisecond,
		})
		sub, err := source.Subscribe(context.Background())
		if err != nil {
			t.Fatalf("Subscribe error: %v", err)
		}
		defer sub.Close()

		select {
		case <-pingSeen:
		case <-time.After(time.Second):
			t.Fatal("expected idle subscription to send PING keepalive")
		}
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		msg, err := sub.Receive(ctx)
		if err != nil || msg != `{"request_id":"after-pong"}` {
			t.Fatalf("Receive after pong = (%q, %v)", msg, err)
		}
	})

	t.Run("cancels blocked usage subscribe handshake", func(t *testing.T) {
		authReceived := make(chan struct{})
		server := newRESPServer(t, func(t *testing.T, conn net.Conn) {
			reader := bufio.NewReader(conn)
			readRESPCommandForPollerTest(t, reader)
			close(authReceived)
			var buf [1]byte
			_, _ = conn.Read(buf[:])
		})

		source := poller.NewRedisSubscribeSource(poller.RedisSubscribeOptions{
			RedisAddr:     server.addr,
			ManagementKey: "secret",
			Timeout:       5 * time.Second,
		})
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		errCh := make(chan error, 1)
		go func() {
			_, err := source.Subscribe(ctx)
			errCh <- err
		}()
		<-authReceived
		cancel()
		select {
		case err := <-errCh:
			if !errors.Is(err, context.Canceled) {
				t.Fatalf("expected context.Canceled, got %v", err)
			}
		case <-time.After(300 * time.Millisecond):
			t.Fatal("Subscribe did not cancel promptly")
		}
	})
}

func TestRedisPullSourceResetsSelectedKeyOnCPAInPlaceUpgrade(t *testing.T) {
	// 首次命中旧 key "queue"；第二次调用返回 unsupported channel（模拟 CPA 升级至仅支持 "usage"）；
	// source 应自动重置 selected 并重新切到 "usage"。
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	done := make(chan error, 1)
	go func() {
		defer close(done)
		// 连接 1：usage 拒绝 -> 保持连接并收 queue 请求？注意两客户端各自建连：
		// step1: usage client 收到 unsupported channel
		connUsage1, err := listener.Accept()
		if err != nil {
			done <- err
			return
		}
		go func() {
			defer connUsage1.Close()
			r := bufio.NewReader(connUsage1)
			_, _ = readRedisPullRESPCommand(r) // AUTH
			fmt.Fprint(connUsage1, "+OK\r\n")
			_, _ = readRedisPullRESPCommand(r) // LPOP usage 1
			fmt.Fprint(connUsage1, "-ERR unsupported channel 'usage'\r\n")
			// 升级后再次 LPOP usage 1 成功
			if cmd, err := readRedisPullRESPCommand(r); err == nil && strings.Join(cmd, " ") == "LPOP usage 1" {
				fmt.Fprint(connUsage1, redisPullArrayResponse("upgraded-usage"))
			}
		}()

		// step2: queue client 第一次成功，第二次（升级后）返回 unsupported channel
		connQueue, err := listener.Accept()
		if err != nil {
			done <- err
			return
		}
		defer connQueue.Close()
		r := bufio.NewReader(connQueue)
		_, _ = readRedisPullRESPCommand(r) // AUTH
		fmt.Fprint(connQueue, "+OK\r\n")
		_, _ = readRedisPullRESPCommand(r) // LPOP queue 1
		fmt.Fprint(connQueue, redisPullArrayResponse("legacy-one"))
		_, _ = readRedisPullRESPCommand(r) // LPOP queue 1 (after upgrade)
		fmt.Fprint(connQueue, "-ERR unsupported channel 'queue'\r\n")
	}()
	t.Cleanup(func() {
		_ = listener.Close()
		<-done
	})

	source := poller.NewRedisPullSource(cpa.RedisQueueOptions{
		RedisAddr:     listener.Addr().String(),
		ManagementKey: "secret",
		Timeout:       time.Second,
		BatchSize:     1,
	})
	defer func() { _ = source.Close() }()

	msgs, err := source.Pull(context.Background())
	if err != nil || !slices.Equal(msgs, []string{"legacy-one"}) || source.SourceName() != "redis_pull:queue" {
		t.Fatalf("first pull = (%v, %v, %q)", msgs, err, source.SourceName())
	}
	msgs, err = source.Pull(context.Background())
	if err != nil || !slices.Equal(msgs, []string{"upgraded-usage"}) || source.SourceName() != "redis_pull:usage" {
		t.Fatalf("second pull after upgrade = (%v, %v, %q)", msgs, err, source.SourceName())
	}
}

func TestRedisProcessRunnerEventDrivenWakeupAndWriterNotification(t *testing.T) {
	var calls atomic.Int32
	secondCall := make(chan struct{})
	syncer := &callbackProcessSyncer{
		fn: func(context.Context) (*servicedto.RedisBatchSyncResult, error) {
			if calls.Add(1) == 2 {
				close(secondCall)
			}
			return &servicedto.RedisBatchSyncResult{Status: "empty", Empty: true}, nil
		},
	}
	runner := poller.NewRedisProcessRunner(syncer)
	runner.EnableEventDriven()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = runner.Run(ctx)
	}()

	// 等待首次启动扫描完成，确认空闲期不会高频空转。
	deadline := time.Now().Add(time.Second)
	for calls.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(2 * time.Millisecond)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected 1 startup check, got %d", calls.Load())
	}

	// 通过带 notifier 的 inbox writer 写入一行后，process runner 应在毫秒级立即唤醒。
	db := openPollerTestDB(t)
	writer := poller.NewRedisInboxWriter(db)
	writer.SetNotifier(runner)
	start := time.Now()
	inserted, err := writer.Insert(context.Background(), poller.RedisIngestSourceSubscribe, []string{`{"request_id":"wake-1"}`}, time.Now())
	if err != nil || inserted != 1 {
		t.Fatalf("Insert = (%d, %v)", inserted, err)
	}
	select {
	case <-secondCall:
		if elapsed := time.Since(start); elapsed > 250*time.Millisecond {
			t.Fatalf("expected immediate event-driven wakeup, took %s", elapsed)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for NotifyWork wakeup")
	}

	// 验证聚合状态展示。
	combined := poller.NewRedisPoller(nil, runner)
	status := combined.Status()
	if !status.Running || status.LastStatus != "empty" {
		t.Fatalf("unexpected combined status: %+v", status)
	}

	cancel()
	<-done
}

func TestHTTPPullSourceWithSharedClient(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[{"request_id":"shared-1"}]`))
	}))
	defer server.Close()

	client := cpa.NewClient(server.URL, "secret", time.Second, false)
	source := poller.NewHTTPPullSourceWithClient(client, 5)
	msgs, err := source.Pull(context.Background())
	if err != nil || !slices.Equal(msgs, []string{`{"request_id":"shared-1"}`}) {
		t.Fatalf("Pull = (%v, %v)", msgs, err)
	}
}

type callbackProcessSyncer struct {
	mu sync.Mutex
	fn func(context.Context) (*servicedto.RedisBatchSyncResult, error)
}

func (s *callbackProcessSyncer) ProcessRedisUsageInbox(ctx context.Context) (*servicedto.RedisBatchSyncResult, error) {
	return s.fn(ctx)
}

func TestDirectUsageIngestWriterAndProcessRunnerOnDrained(t *testing.T) {
	t.Run("direct commit does not wake inbox", func(t *testing.T) {
		var woke, pendingCalls atomic.Int32
		proc := &fakeDirectProcessor{
			res: &servicedto.RedisBatchSyncResult{Status: "completed", ProcessedRows: 2, InsertedEvents: 2},
		}
		writer := poller.NewDirectUsageIngestWriter(proc, funcNotifier(func() { woke.Add(1) }), func(bool) { pendingCalls.Add(1) })
		n, err := writer.Insert(context.Background(), poller.RedisIngestSourceSubscribe, []string{`{"a":1}`, `{"a":2}`}, time.Now())
		if err != nil || n != 2 {
			t.Fatalf("Insert = (%d, %v)", n, err)
		}
		if woke.Load() != 0 || pendingCalls.Load() != 0 {
			t.Fatalf("healthy direct commit should not wake inbox: woke=%d pending=%d", woke.Load(), pendingCalls.Load())
		}
	})

	t.Run("spilled or retry-pending wakes inbox and succeeds durably", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			res  *servicedto.RedisBatchSyncResult
			err  error
		}{
			{"paused spill", &servicedto.RedisBatchSyncResult{Status: "spilled", ProcessedRows: 1, RetryPending: true}, nil},
			{"persist fail spilled", &servicedto.RedisBatchSyncResult{Status: "failed", ProcessedRows: 1, RetryPending: true}, errors.New("db busy")},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var woke atomic.Int32
				var gotPending atomic.Bool
				proc := &fakeDirectProcessor{res: tc.res, err: tc.err}
				writer := poller.NewDirectUsageIngestWriter(proc, funcNotifier(func() { woke.Add(1) }), func(p bool) { gotPending.Store(p) })
				n, err := writer.Insert(context.Background(), poller.RedisIngestSourceHTTPPull, []string{`{"a":1}`}, time.Now())
				if err != nil || n != 1 {
					t.Fatalf("spilled Insert = (%d, %v), want (1, nil)", n, err)
				}
				if woke.Load() != 1 || !gotPending.Load() {
					t.Fatalf("expected inbox wake + pending=true, got woke=%d pending=%v", woke.Load(), gotPending.Load())
				}
			})
		}
	})

	t.Run("unspilled failure returns error to ingest runner", func(t *testing.T) {
		proc := &fakeDirectProcessor{res: &servicedto.RedisBatchSyncResult{Status: "failed"}, err: errors.New("disk full")}
		writer := poller.NewDirectUsageIngestWriter(proc, nil, nil)
		if _, err := writer.Insert(context.Background(), poller.RedisIngestSourceHTTPPull, []string{`{"a":1}`}, time.Now()); err == nil {
			t.Fatal("expected unspilled error to propagate")
		}
	})

	t.Run("SetOnDrained fires only when drained cleanly", func(t *testing.T) {
		var drained atomic.Int32
		results := []*servicedto.RedisBatchSyncResult{
			{Status: "completed", ProcessedRows: 1000, BatchFull: true},
			{Status: "completed_with_warnings", ProcessedRows: 10, RetryPending: true},
			{Status: "completed", ProcessedRows: 5},
		}
		idx := 0
		runner := poller.NewRedisProcessRunner(&callbackProcessSyncer{
			fn: func(context.Context) (*servicedto.RedisBatchSyncResult, error) {
				r := results[idx]
				idx++
				return r, nil
			},
		})
		runner.SetOnDrained(func() { drained.Add(1) })
		_, _ = runner.ProcessOnce(context.Background())
		_, _ = runner.ProcessOnce(context.Background())
		if drained.Load() != 0 {
			t.Fatalf("expected 0 drained callbacks for BatchFull/RetryPending, got %d", drained.Load())
		}
		_, _ = runner.ProcessOnce(context.Background())
		if drained.Load() != 1 {
			t.Fatalf("expected 1 drained callback after clean non-full batch, got %d", drained.Load())
		}
	})

	t.Run("InboxPendingTracker preserves pending state across mid-ProcessOnce spill", func(t *testing.T) {
		tracker := &poller.InboxPendingTracker{}
		tracker.MarkPending()
		var drained atomic.Int32
		entered := make(chan struct{})
		release := make(chan struct{})
		runner := poller.NewRedisProcessRunner(&callbackProcessSyncer{
			fn: func(context.Context) (*servicedto.RedisBatchSyncResult, error) {
				select {
				case <-entered:
				default:
					close(entered)
					<-release
				}
				return &servicedto.RedisBatchSyncResult{Status: "empty", Empty: true}, nil
			},
		})
		runner.SetInboxPendingTracker(tracker)
		runner.SetOnDrained(func() { drained.Add(1) })

		done := make(chan error, 1)
		go func() {
			_, err := runner.ProcessOnce(context.Background())
			done <- err
		}()
		<-entered
		// 在 ProcessOnce 已完成代际采样后模拟一次并发溢写。
		tracker.MarkPending()
		close(release)
		if err := <-done; err != nil {
			t.Fatalf("first ProcessOnce failed: %v", err)
		}
		if !tracker.HasPending() {
			t.Fatal("mid-ProcessOnce spill was erroneously cleared by stale drain")
		}
		if drained.Load() != 0 {
			t.Fatalf("expected onDrained not to fire while newer spill is pending, got %d", drained.Load())
		}

		// 下一轮 ProcessOnce 期间无新溢写，必须清零挂起标记并触发 onDrained。
		if _, err := runner.ProcessOnce(context.Background()); err != nil {
			t.Fatalf("second ProcessOnce failed: %v", err)
		}
		if tracker.HasPending() {
			t.Fatal("expected tracker to clear after clean drain without concurrent spill")
		}
		if drained.Load() != 1 {
			t.Fatalf("expected 1 drained callback after second ProcessOnce, got %d", drained.Load())
		}
	})

	t.Run("RepositoryRedisInboxWriter SetOnInserted notifies callback", func(t *testing.T) {
		db := openPollerTestDB(t)
		writer := poller.NewRedisInboxWriter(db)
		var insertedCB atomic.Int32
		writer.SetOnInserted(func() { insertedCB.Add(1) })
		if _, err := writer.Insert(context.Background(), poller.RedisIngestSourceSubscribe, []string{`{"request_id":"cb-1"}`}, time.Now()); err != nil {
			t.Fatal(err)
		}
		if insertedCB.Load() != 1 {
			t.Fatalf("onInserted calls = %d, want 1", insertedCB.Load())
		}
	})
}

func TestRedisErrorIngestCoalescesBurstIntoBatchSink(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sub := &fakeErrorSubscription{messages: []string{`{"id":1}`, `{"id":2}`, `{"id":3}`}}
	source := &fakeErrorSubscribeSource{subscription: sub}
	sink := &fakeBatchErrorEventSink{
		onBatch: func(payloads []string) {
			if len(payloads) == 3 {
				cancel()
			}
		},
	}
	runner := poller.NewRedisErrorIngestRunnerWithOptions(source, sink, poller.RedisErrorIngestRunnerOptions{
		RetryDelays: []time.Duration{0},
	})
	if err := runner.Run(ctx); err != nil {
		t.Fatalf("Run error: %v", err)
	}
	if sink.batchCalls != 1 || len(sink.lastPayloads) != 3 {
		t.Fatalf("expected 1 coalesced batch of 3 errors, got calls=%d len=%d", sink.batchCalls, len(sink.lastPayloads))
	}
}

type funcNotifier func()

func (f funcNotifier) NotifyWork() { f() }

type fakeDirectProcessor struct {
	res *servicedto.RedisBatchSyncResult
	err error
}

func (p *fakeDirectProcessor) ProcessRawUsageBatch(context.Context, string, [][]byte) (*servicedto.RedisBatchSyncResult, error) {
	return p.res, p.err
}

type fakeBatchErrorEventSink struct {
	batchCalls   int
	lastPayloads []string
	onBatch      func([]string)
}

func (s *fakeBatchErrorEventSink) StoreErrorEvent(context.Context, string, time.Time) error {
	return errors.New("single store should not be called when batch sink is implemented")
}

func (s *fakeBatchErrorEventSink) StoreErrorEvents(_ context.Context, payloads []string, _ []time.Time) error {
	s.batchCalls++
	s.lastPayloads = append([]string(nil), payloads...)
	if s.onBatch != nil {
		s.onBatch(payloads)
	}
	return nil
}
