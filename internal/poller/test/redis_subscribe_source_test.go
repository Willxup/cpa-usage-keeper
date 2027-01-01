package poller_test

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"

	"cpa-usage-keeper/internal/cpa"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/poller"
	"cpa-usage-keeper/internal/pricing"
	"cpa-usage-keeper/internal/service"
)

func TestRedisIngestShutdownFinishesWriteAndSavesBufferedUsageOnce(t *testing.T) {
	db := openPollerTestDB(t)
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	// 占住唯一写连接，让首批 20 条在途，余下 40 条已进入订阅缓冲。
	lock := db.Begin()
	if lock.Error != nil {
		t.Fatal(lock.Error)
	}
	defer lock.Rollback()
	waits := pool.Stats().WaitCount
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	readDone := make(chan struct{})
	server := newRESPServer(t, func(t *testing.T, conn net.Conn) {
		reader := bufio.NewReader(conn)
		readRESPCommandForPollerTest(t, reader)
		fmt.Fprint(conn, "+OK\r\n")
		readRESPCommandForPollerTest(t, reader)
		fmt.Fprint(conn, redisSubscribeAckForPollerTest())
		for i := range 60 {
			// 等首批因空闲窗口到期而开始写库，再送出第二批。
			if i == 20 {
				for pool.Stats().WaitCount == waits {
					if ctx.Err() != nil {
						return
					}
					time.Sleep(time.Millisecond)
				}
			}
			fmt.Fprint(conn, redisMessageForPollerTest(fmt.Sprintf(`{"model":"gpt-5","executor_type":"CodexExecutor","execution_id":"e%d","tokens":{"input_tokens":20,"total_tokens":20}}`, i)))
		}
		fmt.Fprint(conn, redisMessageForPollerTest(`{"refresh":true}`))
		// 对端读完最后一帧并关闭连接后再取消，避免依赖网络调度或固定延时。
		_ = conn.(*net.TCPConn).CloseWrite()
		_, _ = reader.ReadByte()
		close(readDone)
	})
	source := poller.NewRedisSubscribeSource(poller.RedisSubscribeOptions{RedisAddr: server.addr, ManagementKey: "secret", Timeout: time.Second})
	svc := service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		PricingCatalog: pricing.NewCatalog(pricing.EmptySnapshot()), UsageAggregationNotifier: poller.NewUsageAggregationRunner(db),
	})
	cfg := redisIngestTestConfig(10000)
	cfg.ShutdownWriter = poller.NewControlAwareRedisInboxWriter(poller.NewPricingBootstrapInboxWriter(db), nil)
	runner := poller.NewRedisIngestRunner(source, &fakePullSource{}, &fakePullSource{}, poller.NewDirectUsageIngestWriter(svc, nil, nil), cfg)
	done := make(chan error, 1)
	go func() { done <- runner.Run(ctx) }()
	select {
	case <-readDone:
	case <-time.After(3 * time.Second):
		t.Fatal("subscription did not read the full burst")
	}
	cancel()
	if err := lock.Rollback().Error; err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}

	var committed int64
	if err := db.Model(&entities.UsageEvent{}).Count(&committed).Error; err != nil || committed != 20 {
		t.Fatalf("in-flight usage committed = %d, err = %v", committed, err)
	}
	for _, want := range []int{40, 0} {
		result, err := svc.ProcessRedisUsageInbox(context.Background())
		if err != nil || result.ProcessedRows != want || result.InsertedEvents != want {
			t.Fatalf("replaying pending usage = %+v, err = %v, want %d", result, err, want)
		}
	}
	var events []entities.UsageEvent
	if err := db.Order("id").Find(&events).Error; err != nil || len(events) != 60 {
		t.Fatalf("recovered usage = %d, err = %v", len(events), err)
	}
	for i, event := range events {
		if event.ExecutionID == nil || *event.ExecutionID != fmt.Sprintf("e%d", i) || event.TotalTokens != 20 {
			t.Fatalf("unexpected event at %d: %+v", i, event)
		}
	}
}

func TestRedisSubscribeSourceRejectsSubscribeError(t *testing.T) {
	server := newRESPServer(t, func(t *testing.T, conn net.Conn) {
		reader := bufio.NewReader(conn)
		if got := readRESPCommandForPollerTest(t, reader); strings.Join(got, " ") != cpa.ManagementRedisAuthCommand+" secret" {
			t.Fatalf("unexpected auth command: %v", got)
		}
		fmt.Fprint(conn, "+OK\r\n")
		if got := readRESPCommandForPollerTest(t, reader); strings.Join(got, " ") != cpa.ManagementRedisSubscribeCommand+" "+cpa.ManagementUsageSubscribeChannel {
			t.Fatalf("unexpected subscribe command: %v", got)
		}
		fmt.Fprint(conn, "-ERR subscribe disabled\r\n")
	})

	source := poller.NewRedisSubscribeSource(poller.RedisSubscribeOptions{RedisAddr: server.addr, ManagementKey: "secret", Timeout: time.Second})
	_, err := source.Subscribe(context.Background())
	if err == nil || !strings.Contains(err.Error(), "subscribe disabled") {
		t.Fatalf("expected subscribe error, got %v", err)
	}
}

func TestRedisSubscriptionReceiveHonorsContextCancel(t *testing.T) {
	for name, newContext := range map[string]func(context.Context) (context.Context, context.CancelFunc){
		"without deadline": context.WithCancel,
		"with deadline": func(ctx context.Context) (context.Context, context.CancelFunc) {
			return context.WithTimeout(ctx, time.Hour)
		},
	} {
		t.Run(name, func(t *testing.T) {
			done := make(chan struct{})
			defer close(done)
			server := newRESPServer(t, func(t *testing.T, conn net.Conn) {
				reader := bufio.NewReader(conn)
				readRESPCommandForPollerTest(t, reader)
				fmt.Fprint(conn, "+OK\r\n")
				readRESPCommandForPollerTest(t, reader)
				fmt.Fprint(conn, redisSubscribeAckForPollerTest())
				<-done
			})

			source := poller.NewRedisSubscribeSource(poller.RedisSubscribeOptions{RedisAddr: server.addr, ManagementKey: "secret", Timeout: time.Second})
			sub, err := source.Subscribe(context.Background())
			if err != nil {
				t.Fatalf("Subscribe returned error: %v", err)
			}
			defer sub.Close()

			ctx, cancel := newContext(context.Background())
			defer cancel()
			errCh := make(chan error, 1)
			go func() {
				_, err := sub.Receive(ctx)
				errCh <- err
			}()
			cancel()

			select {
			case err := <-errCh:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("expected context.Canceled, got %v", err)
				}
			case <-time.After(time.Second):
				t.Fatal("timed out waiting for canceled receive")
			}
		})
	}
}

func TestRedisSubscriptionReceiveHonorsContextDeadline(t *testing.T) {
	done := make(chan struct{})
	defer close(done)
	server := newRESPServer(t, func(t *testing.T, conn net.Conn) {
		reader := bufio.NewReader(conn)
		readRESPCommandForPollerTest(t, reader)
		fmt.Fprint(conn, "+OK\r\n")
		readRESPCommandForPollerTest(t, reader)
		fmt.Fprint(conn, redisSubscribeAckForPollerTest())
		fmt.Fprint(conn, redisMessageForPollerTest(`{"request_id":"x"}`))
		<-done
	})

	source := poller.NewRedisSubscribeSource(poller.RedisSubscribeOptions{RedisAddr: server.addr, ManagementKey: "secret", Timeout: time.Second})
	sub, err := source.Subscribe(context.Background())
	if err != nil {
		t.Fatalf("Subscribe returned error: %v", err)
	}
	defer sub.Close()

	message, err := sub.Receive(context.Background())
	if err != nil {
		t.Fatalf("first Receive returned error: %v", err)
	}
	if message != `{"request_id":"x"}` {
		t.Fatalf("unexpected message %q", message)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	_, err = sub.Receive(ctx)
	if err == nil || ctx.Err() == nil {
		t.Fatalf("expected receive to honor context deadline, got %v", err)
	}
}

type respTestServer struct {
	addr string
}

func newRESPServer(t *testing.T, handler func(*testing.T, net.Conn)) respTestServer {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	server := respTestServer{addr: listener.Addr().String()}
	accepted := make(chan struct{})
	go func() {
		defer close(accepted)
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		handler(t, conn)
	}()
	t.Cleanup(func() {
		_ = listener.Close()
		<-accepted
	})
	return server
}

func redisSubscribeAckForPollerTest() string {
	channel := cpa.ManagementUsageSubscribeChannel
	return fmt.Sprintf("*3\r\n$9\r\nsubscribe\r\n$%d\r\n%s\r\n:1\r\n", len(channel), channel)
}

func redisMessageForPollerTest(payload string) string {
	channel := cpa.ManagementUsageSubscribeChannel
	return fmt.Sprintf("*3\r\n$7\r\nmessage\r\n$%d\r\n%s\r\n$%d\r\n%s\r\n", len(channel), channel, len(payload), payload)
}

func readRESPCommandForPollerTest(t *testing.T, reader *bufio.Reader) []string {
	t.Helper()
	parts, err := readRedisPullRESPCommand(reader)
	if err != nil {
		t.Fatalf("read RESP command: %v", err)
	}
	return parts
}
