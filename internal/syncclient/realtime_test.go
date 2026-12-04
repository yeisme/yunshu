package syncclient

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/store"
)

type realtimeTransport struct {
	base http.RoundTripper
}

func (tr realtimeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("X-Test-Transport", "configured")
	return tr.base.RoundTrip(r)
}

func realtimeTestClient(t *testing.T, srv *httptest.Server) *Client {
	t.Helper()
	st, err := store.OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	clock := func() time.Time { return time.Date(2026, 12, 4, 0, 0, 0, 0, time.UTC) }
	cli, err := New(st, Config{ServerURL: srv.URL, Keychain: NewMemoryKeychain(), Clock: clock,
		HTTPClient: &http.Client{Transport: realtimeTransport{srv.Client().Transport}, Timeout: 100 * time.Millisecond}})
	if err != nil {
		t.Fatal(err)
	}
	cli.userID, cli.deviceID = "account", "own"
	if _, err := cli.custody.StoreSession(cli.userID, cli.deviceID, "test-session", clock().Add(time.Hour), "test-refresh"); err != nil {
		t.Fatal(err)
	}
	if err := cli.keys.SetDataKey(make([]byte, 32), 1); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(cli.StopRealtime)
	return cli
}

func awaitRealtime(t *testing.T, condition func() bool) {
	t.Helper()
	timeout := time.After(3 * time.Second)
	for !condition() {
		select {
		case <-timeout:
			t.Fatal("timed out waiting for realtime state")
		case <-time.After(5 * time.Millisecond):
		}
	}
}

func TestRealtimeWatcherDebouncesRemoteAndLocalWrites(t *testing.T) {
	frames := make(chan string, 16)
	closed := make(chan struct{}, 2)
	var pulls, connections atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Test-Transport") != "configured" || r.Header.Get("Authorization") != "Bearer test-session" {
			http.Error(w, "missing configured transport or bearer", http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/v1/sync/events":
			connections.Add(1)
			defer func() { closed <- struct{}{} }()
			if r.Method != "GET" || r.Header.Get("Accept") != "text/event-stream" {
				t.Error("invalid SSE request")
			}
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			fmt.Fprint(w, ": connected\n\n")
			w.(http.Flusher).Flush()
			for {
				select {
				case <-r.Context().Done():
					return
				case frame := <-frames:
					fmt.Fprint(w, frame)
					w.(http.Flusher).Flush()
				}
			}
		case "/v1/sync/pull":
			pulls.Add(1)
			fmt.Fprint(w, `{"changes":[],"next_seq":0}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	cli := realtimeTestClient(t, srv)
	cli.NotifyLocalWrite() // A stopped watcher must not retain this wake.
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	if err := cli.StartRealtime(ctx); err != nil {
		t.Fatal(err)
	}
	if err := cli.StartRealtime(ctx); err != nil {
		t.Fatal(err)
	}
	awaitRealtime(t, func() bool { return cli.RealtimeStatus().Connected })
	frame := func(dev string, n int) string {
		return fmt.Sprintf("event: sync_cursor\r\ndata: {\"account_id\":\"account\",\r\ndata: \"cursor\":%d,\"by_device\":%q}\r\n\r\n", n, dev)
	}
	frames <- frame("own", 1)
	frames <- strings.Replace(frame("other", 2), "sync_cursor", "unknown", 1)
	frames <- strings.Replace(frame("other", 3), `:"account"`, `:"another"`, 1)
	frames <- ": ping\n\nevent: sync_cursor\ndata: malformed\n\n"
	time.Sleep(250 * time.Millisecond)
	if st := cli.RealtimeStatus(); !st.Connected || st.LastCursor != 0 || pulls.Load() != 0 || connections.Load() != 1 {
		t.Fatalf("self/unrelated frames affected idle watcher: %+v, pulls %d, streams %d", st, pulls.Load(), connections.Load())
	}
	for i := 4; i <= 10; i++ {
		frames <- frame("other", i)
	}
	awaitRealtime(t, func() bool { return cli.RealtimeStatus().LastCursor == 10 })
	if pulls.Load() != 0 {
		t.Fatal("remote burst triggered immediate pull")
	}
	awaitRealtime(t, func() bool { return pulls.Load() == 1 })
	if st := cli.RealtimeStatus(); st.LastEventAt != cli.nowRFC3339() || !st.AutoPushEnabled {
		t.Fatalf("remote status %+v", st)
	}
	for range 3 {
		for range 10 {
			cli.NotifyLocalWrite()
		}
		time.Sleep(60 * time.Millisecond)
	}
	time.Sleep(200 * time.Millisecond)
	if pulls.Load() != 1 {
		t.Fatalf("local debounce fired early: %d pulls", pulls.Load())
	}
	awaitRealtime(t, func() bool { return pulls.Load() == 2 })
	cli.NotifyLocalWrite()
	cli.StopRealtime()
	cli.StopRealtime()
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("Stop left the SSE request open")
	}
	if st := cli.RealtimeStatus(); st.Running || st.Connected || st.AutoPushEnabled {
		t.Fatalf("stopped status %+v", st)
	}
	if err := cli.StartRealtime(ctx); err != nil {
		t.Fatal(err)
	}
	awaitRealtime(t, func() bool { return connections.Load() == 2 && cli.RealtimeStatus().Connected })
	cancel()
	awaitRealtime(t, func() bool { return !cli.RealtimeStatus().Running })
	if pulls.Load() != 2 {
		t.Fatal("duplicate sync or stale wake after restart")
	}
}

func TestRealtimeReconnectCatchesUpAndStopCancelsInFlightPull(t *testing.T) {
	var connections atomic.Int32
	pullStarted := make(chan struct{})
	pullClosed := make(chan struct{})
	disconnect := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/sync/events":
			first := connections.Add(1) == 1
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, ": connected\n\n")
			w.(http.Flusher).Flush()
			if first {
				select {
				case <-disconnect:
				case <-r.Context().Done():
				}
				return
			}
			<-r.Context().Done()
		case "/v1/sync/pull":
			close(pullStarted)
			<-r.Context().Done()
			close(pullClosed)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	cli := realtimeTestClient(t, srv)
	// Keep the regular pull pending until Stop cancels its request context.
	cli.SetHTTPClient(srv.Client())
	if err := cli.StartRealtime(t.Context()); err != nil {
		t.Fatal(err)
	}
	awaitRealtime(t, func() bool { return cli.RealtimeStatus().Connected })
	close(disconnect)
	awaitRealtime(t, func() bool { return cli.RealtimeStatus().ReconnectAttempts == 1 })
	if st := cli.RealtimeStatus(); st.Connected || st.LastError != io.EOF.Error() {
		t.Fatalf("disconnected status %+v", st)
	}
	select {
	case <-pullStarted:
	case <-time.After(3 * time.Second):
		t.Fatal("reconnect did not reconcile the durable cursor")
	}
	if st := cli.RealtimeStatus(); !st.Connected || connections.Load() != 2 || st.LastError != "" {
		t.Fatalf("reconnected status %+v", st)
	}
	cli.StopRealtime()
	select {
	case <-pullClosed:
	case <-time.After(time.Second):
		t.Fatal("Stop did not cancel in-flight pull")
	}
}
