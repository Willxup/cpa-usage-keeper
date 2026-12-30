package cpa_test

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"cpa-usage-keeper/internal/cpa"
)

func TestRedisQueueClientReusesConnectionAndReportsInterruptedPop(t *testing.T) {
	var accepted atomic.Int32
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		// 先复用两次，第三次已经出队却只发回半帧。
		conn1, err := listener.Accept()
		if err != nil {
			return
		}
		accepted.Add(1)
		reader1 := bufio.NewReader(conn1)
		if got := readRESPCommand(t, reader1); strings.Join(got, " ") != "AUTH secret" {
			t.Errorf("conn1 auth = %v", got)
		}
		fmt.Fprint(conn1, "+OK\r\n")
		if got := readRESPCommand(t, reader1); strings.Join(got, " ") != "LPOP usage 2" {
			t.Errorf("conn1 pop1 = %v", got)
		}
		fmt.Fprint(conn1, "*1\r\n$3\r\none\r\n")
		if got := readRESPCommand(t, reader1); strings.Join(got, " ") != "LPOP usage 2" {
			t.Errorf("conn1 pop2 = %v", got)
		}
		fmt.Fprint(conn1, "*1\r\n$3\r\ntwo\r\n")
		_, _ = readRESPCommandErr(reader1)
		fmt.Fprint(conn1, "*1\r\n$5\r\nth")
		_ = conn1.Close()

		conn2, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn2.Close()
		accepted.Add(1)
		reader2 := bufio.NewReader(conn2)
		if got := readRESPCommand(t, reader2); strings.Join(got, " ") != "AUTH secret" {
			t.Errorf("conn2 auth = %v", got)
		}
		fmt.Fprint(conn2, "+OK\r\n")
		if got := readRESPCommand(t, reader2); strings.Join(got, " ") != "LPOP usage 2" {
			t.Errorf("conn2 pop = %v", got)
		}
		fmt.Fprint(conn2, "*1\r\n$5\r\nthree\r\n")
	}()
	t.Cleanup(func() {
		_ = listener.Close()
		<-done
	})

	client := cpa.NewRedisQueueClientWithOptions(cpa.RedisQueueOptions{
		RedisAddr:     listener.Addr().String(),
		ManagementKey: "secret",
		Timeout:       time.Second,
		QueueKey:      cpa.ManagementUsageQueueKey,
		BatchSize:     2,
	})
	defer func() { _ = client.Close() }()

	for _, want := range []string{"one", "two"} {
		msgs, err := client.PopUsage(ctxWithTimeout(t))
		if err != nil {
			t.Fatalf("PopUsage(%s) error: %v", want, err)
		}
		if !slices.Equal(msgs, []string{want}) {
			t.Fatalf("PopUsage(%s) = %v, want [%s]", want, msgs, want)
		}
	}
	if msgs, err := client.PopUsage(ctxWithTimeout(t)); err == nil || !strings.Contains(err.Error(), "read redis queue pop response") || len(msgs) != 0 {
		t.Fatalf("interrupted LPOP must report failure without consuming the next batch: %v, %v", msgs, err)
	}
	if msgs, err := client.PopUsage(ctxWithTimeout(t)); err != nil || !slices.Equal(msgs, []string{"three"}) {
		t.Fatalf("next explicit pop = %v, %v", msgs, err)
	}
	if got := accepted.Load(); got != 2 {
		t.Fatalf("accepted connections = %d, want 2", got)
	}
}

func TestRedisQueueClientCancelsBlockedHandshake(t *testing.T) {
	received := make(chan struct{})
	server := newRedisQueueTestServer(t, func(t *testing.T, conn net.Conn) {
		reader := bufio.NewReader(conn)
		_, _ = readRESPCommandErr(reader)
		close(received)
		var buf [1]byte
		_, _ = conn.Read(buf[:])
	})

	client := cpa.NewRedisQueueClientWithOptions(cpa.RedisQueueOptions{
		RedisAddr:     server.Addr,
		ManagementKey: "secret",
		Timeout:       5 * time.Second,
		QueueKey:      cpa.ManagementUsageQueueKey,
		BatchSize:     2,
	})
	defer func() { _ = client.Close() }()

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		_, err := client.PopUsage(ctx)
		errCh <- err
	}()
	<-received
	cancel()
	select {
	case err := <-errCh:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
	case <-time.After(300 * time.Millisecond):
		t.Fatal("PopUsage did not stop promptly on context cancel")
	}
}

func TestRESPConnPubSubFastPathAndFrameTypes(t *testing.T) {
	clientConn, serverConn := net.Pipe()
	defer clientConn.Close()
	defer serverConn.Close()

	rc := cpa.NewRESPConn(clientConn)
	go func() {
		// 覆盖：pong 2元素数组、非目标 channel、普通目标消息、带换行外大 payload、simple/integer、error 帧。
		large := strings.Repeat("x", 40*1024)
		_, _ = fmt.Fprint(serverConn,
			"*2\r\n$4\r\npong\r\n$0\r\n\r\n"+
				"*3\r\n$7\r\nmessage\r\n$5\r\nother\r\n$4\r\nskip\r\n"+
				"+OK\r\n"+
				":42\r\n"+
				"*3\r\n$7\r\nMESSAGE\r\n$5\r\nusage\r\n$9\r\n{\"id\":1}\n\r\n"+
				fmt.Sprintf("*3\r\n$7\r\nmessage\r\n$5\r\nusage\r\n$%d\r\n%s\r\n", len(large), large)+
				"-ERR server closed\r\n",
		)
	}()

	var got []string
	var respErr string
	for range 10 {
		payload, ok, errText, err := rc.ReadPubSubMessageFast("usage")
		if err != nil {
			t.Fatalf("ReadPubSubMessageFast error: %v", err)
		}
		if errText != "" {
			respErr = errText
			break
		}
		if ok {
			got = append(got, payload)
		}
	}
	if len(got) != 2 || got[0] != "{\"id\":1}\n" || len(got[1]) != 40*1024 {
		t.Fatalf("unexpected pubsub payloads: count=%d first=%q secondLen=%d", len(got), got[0], len(got[1]))
	}
	if respErr != "ERR server closed" {
		t.Fatalf("respErr = %q, want %q", respErr, "ERR server closed")
	}
}

func TestFetchConfigSnapshotParsesAllGroupsAndETag(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v8/management/config" {
			t.Errorf("unexpected path %q", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("ETag", `"sha256-abc"`)
		w.Header().Set("X-CPA-VERSION", "v8.1.2")
		_, _ = w.Write([]byte(`{
			"access": {"api-keys": ["client-key-1"]},
			"api-keys": {
				"gemini": [{"base-url":"https://gem.example","keys":[{"api-key":"g-key","auth_index":"gem-1"}]}],
				"meta": [{"keys":[{"api-key":"m-key","auth_index":"meta-1"}]}],
				"openai-compatibility": [{"name":"oa","base-url":"https://oa.example","keys":[{"api-key":"oa-key","auth_index":"oa-1"}]}]
			}
		}`))
	}))
	defer server.Close()

	client := cpa.NewClient(server.URL, "secret", time.Second, false)
	var observed string
	client.SetVersionObserver(func(v string) { observed = v })

	snap, err := client.FetchConfigSnapshot(context.Background())
	if err != nil {
		t.Fatalf("FetchConfigSnapshot error: %v", err)
	}
	if snap.ETag != `"sha256-abc"` {
		t.Fatalf("ETag = %q", snap.ETag)
	}
	if snap.APIKeysErr != nil || !slices.Equal(snap.APIKeys.Payload.APIKeys, []string{"client-key-1"}) {
		t.Fatalf("APIKeys = %+v err=%v", snap.APIKeys, snap.APIKeysErr)
	}
	if len(snap.Providers["gemini"].Payload) != 1 || snap.Providers["gemini"].Payload[0].AuthIndex != "gem-1" {
		t.Fatalf("gemini provider = %+v", snap.Providers["gemini"])
	}
	if len(snap.Providers["meta"].Payload) != 1 || snap.Providers["meta"].Payload[0].BaseURL != "https://api.meta.ai/v1" {
		t.Fatalf("meta default base URL missing: %+v", snap.Providers["meta"])
	}
	if len(snap.Providers["claude"].Payload) != 0 {
		t.Fatalf("missing provider should default to empty slice, got %+v", snap.Providers["claude"])
	}
	if snap.OpenAICompatErr != nil || len(snap.OpenAICompatibility.Payload) != 1 || snap.OpenAICompatibility.Payload[0].Name != "oa" {
		t.Fatalf("openai compat = %+v err=%v", snap.OpenAICompatibility, snap.OpenAICompatErr)
	}
	if observed != "v8.1.2" || client.ObservedCPAVersion() != "v8.1.2" {
		t.Fatalf("observed version = %q / %q, want v8.1.2", observed, client.ObservedCPAVersion())
	}

	// 已通过管理响应头被动观察到版本时，CheckMinimumVersionWithClient 应零额外网络请求直接返回。
	verified, err := cpa.CheckMinimumVersionWithClient(context.Background(), client)
	if !verified || err != nil {
		t.Fatalf("CheckMinimumVersionWithClient = (%v, %v), want (true, nil)", verified, err)
	}
}

func TestFetchConfigSnapshotHandlesPartialErrorsAndMissingAPIKeys(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-CPA-VERSION", "v8.1.2")
		_, _ = w.Write([]byte(`{
			"access": {},
			"api-keys": {
				"gemini": "not-an-array",
				"openai-compatibility": "not-an-array"
			}
		}`))
	}))
	defer server.Close()

	client := cpa.NewClient(server.URL, "secret", time.Second, false)
	snap, err := client.FetchConfigSnapshot(context.Background())
	if err != nil {
		t.Fatalf("unexpected top-level error: %v", err)
	}
	if snap.APIKeysErr == nil {
		t.Fatal("expected missing access.api-keys to return APIKeysErr")
	}
	if snap.ProviderErrs["gemini"] == nil {
		t.Fatal("expected malformed gemini section to populate ProviderErrs")
	}
	if snap.OpenAICompatErr == nil {
		t.Fatal("expected malformed openai-compatibility section to populate OpenAICompatErr")
	}
}

func TestVersionCheckAndPassiveObserverEdgeCases(t *testing.T) {
	var nilClient *cpa.Client
	if v, err := cpa.CheckMinimumVersionWithClient(context.Background(), nilClient); v || err != nil {
		t.Fatalf("nil client CheckMinimumVersionWithClient = (%v, %v)", v, err)
	}
	if got := nilClient.ObservedCPAVersion(); got != "" {
		t.Fatalf("nil client ObservedCPAVersion = %q", got)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-CPA-VERSION", "v8.0.12")
		w.Header().Set("Content-Length", "2")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}))
	defer server.Close()

	client := cpa.NewClient(server.URL, "secret", time.Second, false)
	if v, err := cpa.CheckMinimumVersionWithClient(context.Background(), client); !v || err != nil {
		t.Fatalf("CheckMinimumVersionWithClient fallback = (%v, %v)", v, err)
	}
	var observed string
	client.SetVersionObserver(func(v string) { observed = v })
	if observed != "v8.0.12" {
		t.Fatalf("SetVersionObserver should replay already-observed version, got %q", observed)
	}
}

func TestRESPConnErrorAndProtocolEdgeCases(t *testing.T) {
	clientConn, serverConn := net.Pipe()
	defer clientConn.Close()
	defer serverConn.Close()

	rc := cpa.NewRESPConn(clientConn)
	_ = rc.SetWriteDeadline(time.Now().Add(time.Second))
	go func() {
		_, _ = fmt.Fprint(serverConn,
			"*-1\r\n"+
				"*3\r\n+message\r\n+usage\r\n$-1\r\n"+
				"*3\r\n$7\r\nmessage\r\n$70\r\n"+strings.Repeat("c", 70)+"\r\n$2\r\n{}\r\n"+
				"*1\r\n$2\r\nok\r\n",
		)
	}()
	for range 3 {
		if _, ok, errText, err := rc.ReadPubSubMessageFast("usage"); err != nil || ok || errText != "" {
			t.Fatalf("unexpected skipped frame result: ok=%v errText=%q err=%v", ok, errText, err)
		}
	}
	val, err := rc.ReadPubSubValue()
	if err != nil || len(val.Array) != 1 || val.Array[0].StringValue() != "ok" {
		t.Fatalf("ReadPubSubValue = (%+v, %v)", val, err)
	}
	if got := (cpa.RESPValue{Simple: "simple"}).StringValue(); got != "simple" {
		t.Fatalf("StringValue(simple) = %q", got)
	}
	if got := (cpa.RESPValue{Nil: true}).Strings(); got != nil {
		t.Fatalf("Strings(nil) = %v", got)
	}
	if got := (cpa.RESPValue{Bulk: new(string)}).Strings(); len(got) != 1 {
		t.Fatalf("Strings(bulk) = %v", got)
	}
	// ResolveRedisAddress 缺省和无 scheme 路径覆盖。
	if addr, useTLS := cpa.ResolveRedisAddress("", ""); addr != "" || useTLS {
		t.Fatalf("empty ResolveRedisAddress = (%q, %v)", addr, useTLS)
	}
	if addr, useTLS := cpa.ResolveRedisAddress("example.com:6379", ""); addr != "example.com:6379" || useTLS {
		t.Fatalf("host:port ResolveRedisAddress = (%q, %v)", addr, useTLS)
	}
	if addr, useTLS := cpa.ResolveRedisAddress("example.com", ""); addr != "example.com:"+cpa.ManagementRedisDefaultPort || useTLS {
		t.Fatalf("bare host ResolveRedisAddress = (%q, %v)", addr, useTLS)
	}

	// 畸形协议帧错误分支覆盖：无 CR、超长行、坏整数、超深嵌套、畸形 bulk CRLF、超限总 bulk。
	for _, tc := range []struct {
		name string
		raw  string
	}{
		{"missing_cr", "+OK\n"},
		{"oversized_line", "+" + strings.Repeat("a", 5000) + "\r\n"},
		{"bad_bulk_len", "$abc\r\n"},
		{"empty_int", "$\r\n"},
		{"dash_only_int", "$-\r\n"},
		{"bad_array_len", "*xyz\r\n"},
		{"deep_nesting", "*1\r\n*1\r\n*1\r\n*1\r\n*1\r\n*1\r\n$1\r\na\r\n"},
		{"bad_bulk_crlf_buffered", "$3\r\nabcXX"},
		{"bad_bulk_crlf_large", fmt.Sprintf("$%d\r\n%sXX", 40*1024, strings.Repeat("z", 40*1024))},
		{"pubsub_array_too_long", "*17\r\n"},
		{"pubsub_small_field_bad_crlf", "*3\r\n$7\r\nmessageXX"},
		{"pubsub_bad_prefix", "!bad\r\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c1, c2 := net.Pipe()
			defer c1.Close()
			defer c2.Close()
			go func() {
				_, _ = fmt.Fprint(c2, tc.raw)
				_ = c2.Close()
			}()
			r := cpa.NewRESPConn(c1)
			if strings.HasPrefix(tc.name, "pubsub_") {
				if _, _, _, err := r.ReadPubSubMessageFast("usage"); err == nil {
					t.Fatalf("expected error for %s", tc.name)
				}
			} else {
				if _, err := r.ReadValue(10); err == nil {
					t.Fatalf("expected error for %s", tc.name)
				}
			}
		})
	}
}

func TestRedisQueueClientReportsResetAndReconnectsOnNextPop(t *testing.T) {
	// 1. 参数校验与 nil Close 覆盖。
	var nilClient *cpa.RedisQueueClient
	if err := nilClient.Close(); err != nil {
		t.Fatalf("nil Close = %v", err)
	}
	if _, err := nilClient.PopUsage(context.Background()); err == nil {
		t.Fatal("expected nil client error")
	}
	if _, err := cpa.NewRedisQueueClientWithOptions(cpa.RedisQueueOptions{BatchSize: 1}).PopUsage(context.Background()); err == nil {
		t.Fatal("expected empty queue key error")
	}
	if _, err := cpa.NewRedisQueueClientWithOptions(cpa.RedisQueueOptions{QueueKey: "usage"}).PopUsage(context.Background()); err == nil {
		t.Fatal("expected non-positive batch size error")
	}
	if _, err := cpa.NewRedisQueueClientWithOptions(cpa.RedisQueueOptions{QueueKey: "usage", BatchSize: 1}).PopUsage(context.Background()); err == nil {
		t.Fatal("expected empty address error")
	}
	if _, err := cpa.NewRedisQueueClientWithOptions(cpa.RedisQueueOptions{RedisAddr: "127.0.0.1:1", QueueKey: "usage", BatchSize: 1}).PopUsage(context.Background()); err == nil {
		t.Fatal("expected empty management key error")
	}

	// 2. 对端已读到 LPOP 才重置连接，即使没有收到一个响应字节也不能重发。
	var accepted atomic.Int32
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		conn1, err := listener.Accept()
		if err != nil {
			return
		}
		accepted.Add(1)
		r1 := bufio.NewReader(conn1)
		_, _ = readRESPCommandErr(r1) // AUTH
		fmt.Fprint(conn1, "+OK\r\n")
		_, _ = readRESPCommandErr(r1) // LPOP 1
		fmt.Fprint(conn1, "*1\r\n$5\r\nfirst\r\n")
		// 读取第二个 LPOP 到来后以 TCP RST 强制中止，确保客户端收到 ECONNRESET。
		_, _ = readRESPCommandErr(r1)
		if tcpConn, ok := conn1.(*net.TCPConn); ok {
			_ = tcpConn.SetLinger(0)
		}
		_ = conn1.Close()

		conn2, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn2.Close()
		accepted.Add(1)
		r2 := bufio.NewReader(conn2)
		_, _ = readRESPCommandErr(r2) // AUTH
		fmt.Fprint(conn2, "+OK\r\n")
		_, _ = readRESPCommandErr(r2) // 下次独立拉取
		fmt.Fprint(conn2, "*1\r\n$9\r\nafter-rst\r\n")
		// 复用同一连接返回业务错误（不重拨）。
		_, _ = readRESPCommandErr(r2)
		fmt.Fprint(conn2, "-ERR unsupported channel 'usage'\r\n")
	}()
	t.Cleanup(func() {
		_ = listener.Close()
		<-done
	})

	client := cpa.NewRedisQueueClientWithOptions(cpa.RedisQueueOptions{
		RedisAddr:     listener.Addr().String(),
		ManagementKey: "secret",
		Timeout:       time.Second,
		QueueKey:      cpa.ManagementUsageQueueKey,
		BatchSize:     2,
	})
	defer func() { _ = client.Close() }()

	msgs, err := client.PopUsage(ctxWithTimeout(t))
	if err != nil || !slices.Equal(msgs, []string{"first"}) {
		t.Fatalf("first PopUsage = (%v, %v)", msgs, err)
	}
	if _, err := client.PopUsage(ctxWithTimeout(t)); err == nil || !strings.Contains(err.Error(), "read redis queue pop response") {
		t.Fatalf("expected failed pop on TCP reset, got %v", err)
	}
	msgs, err = client.PopUsage(ctxWithTimeout(t))
	if err != nil || !slices.Equal(msgs, []string{"after-rst"}) {
		t.Fatalf("PopUsage after TCP RST = (%v, %v)", msgs, err)
	}
	if _, err := client.PopUsage(ctxWithTimeout(t)); err == nil || !strings.Contains(err.Error(), "unsupported channel") {
		t.Fatalf("expected pop error on reused conn, got %v", err)
	}
	if got := accepted.Load(); got != 2 {
		t.Fatalf("accepted = %d, want 2", got)
	}
}

func TestFetchConfigSnapshotErrorPaths(t *testing.T) {
	for _, tc := range []struct {
		name           string
		status         int
		body           string
		wantTopErr     bool
		wantAPIKeysErr bool
		wantProvErr    bool
		wantOpenAIErr  bool
	}{
		{"http_500", http.StatusInternalServerError, `{"error":"boom"}`, true, false, false, false},
		{"bad_root_json", http.StatusOK, `{not-json`, true, false, false, false},
		{"bad_api_keys_json", http.StatusOK, `{"access":{"api-keys":{}},"api-keys":{}}`, false, true, false, false},
		{"provider_projection_err", http.StatusOK, `{"access":{"api-keys":[]},"api-keys":{"gemini":[{"keys":[{"api-key":true}]}]}}`, false, false, true, false},
		{"openai_projection_err", http.StatusOK, `{"access":{"api-keys":[]},"api-keys":{"openai-compatibility":[{"name":true,"keys":[]}]}}`, false, false, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			client := cpa.NewClient(server.URL, "secret", time.Second, false)
			snap, err := client.FetchConfigSnapshot(context.Background())
			if (err != nil) != tc.wantTopErr {
				t.Fatalf("top err = %v, want=%v", err, tc.wantTopErr)
			}
			if tc.wantTopErr {
				return
			}
			if (snap.APIKeysErr != nil) != tc.wantAPIKeysErr {
				t.Fatalf("APIKeysErr = %v, want=%v", snap.APIKeysErr, tc.wantAPIKeysErr)
			}
			if (snap.ProviderErrs["gemini"] != nil) != tc.wantProvErr {
				t.Fatalf("ProviderErrs[gemini] = %v, want=%v", snap.ProviderErrs["gemini"], tc.wantProvErr)
			}
			if (snap.OpenAICompatErr != nil) != tc.wantOpenAIErr {
				t.Fatalf("OpenAICompatErr = %v, want=%v", snap.OpenAICompatErr, tc.wantOpenAIErr)
			}
		})
	}
}

func TestFetchUsageQueueStreamingEdgeCases(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    int
		body      string
		wantCount int
		wantErr   bool
	}{
		{"empty_array", http.StatusOK, `[]`, 0, false},
		{"blank_body", http.StatusOK, `   `, 0, false},
		{"null_body", http.StatusOK, `null`, 0, false},
		{"mixed_null_items", http.StatusOK, `[{"request_id":"1"}, null, {"request_id":"2"}]`, 3, false},
		{"trailing_garbage", http.StatusOK, `[] {}`, 0, true},
		{"not_array", http.StatusOK, `{"a":1}`, 0, true},
		{"http_error", http.StatusServiceUnavailable, `{"error":"down"}`, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()

			client := cpa.NewClient(server.URL, "secret", time.Second, false)
			res, err := client.FetchUsageQueue(context.Background(), 10)
			if (err != nil) != tc.wantErr {
				t.Fatalf("err = %v, wantErr=%v", err, tc.wantErr)
			}
			if !tc.wantErr && len(res.Payload) != tc.wantCount {
				t.Fatalf("len(Payload) = %d, want %d", len(res.Payload), tc.wantCount)
			}
		})
	}
}

func readRESPCommandErr(reader *bufio.Reader) ([]string, error) {
	line, err := reader.ReadString('\n')
	if err != nil {
		return nil, err
	}
	var count int
	if _, err := fmt.Sscanf(line, "*%d\r\n", &count); err != nil {
		return nil, err
	}
	parts := make([]string, 0, count)
	for range count {
		hdr, err := reader.ReadString('\n')
		if err != nil {
			return nil, err
		}
		var size int
		if _, err := fmt.Sscanf(hdr, "$%d\r\n", &size); err != nil {
			return nil, err
		}
		buf := make([]byte, size+2)
		if _, err := reader.Read(buf); err != nil {
			return nil, err
		}
		parts = append(parts, string(buf[:size]))
	}
	return parts, nil
}
