package synchub

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
)

func fixedClock() func() time.Time {
	t := time.Date(2026, 4, 15, 10, 30, 0, 0, model.Shanghai)
	return func() time.Time { return t }
}

func TestJSONCompressionNegotiationAndThreshold(t *testing.T) {
	for _, tc := range []struct {
		method, accept string
		size           int
		gzip           bool
	}{
		{http.MethodGet, "gzip", 1023, false},
		{http.MethodGet, "gzip", 1024, true},
		{http.MethodGet, "br, GZip;q=0.5", 1024, true},
		{http.MethodGet, "br", 1024, false},
		{http.MethodGet, "", 1024, false},
		{http.MethodGet, "gzip;q=0, *;q=1", 1024, false},
		{http.MethodPost, "gzip", 1024, false},
	} {
		h := newHubHandler(nil)
		payload := strings.Repeat("x", tc.size-3) // two JSON quotes and a newline
		h.mux.HandleFunc("/json", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, http.StatusOK, payload) })
		req := httptest.NewRequest(tc.method, "/json", nil)
		req.Header.Set("Accept-Encoding", tc.accept)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "application/json; charset=utf-8" || (w.Header().Get("Content-Encoding") == "gzip") != tc.gzip {
			t.Fatalf("%+v: status %d, headers %v", tc, w.Code, w.Header())
		}
		if tc.method == http.MethodGet && w.Header().Get("Vary") != "Accept-Encoding" {
			t.Fatal("GET response missing Vary: Accept-Encoding")
		}
		var src io.Reader = w.Body
		if tc.gzip {
			gz, err := gzip.NewReader(src)
			if err != nil {
				t.Fatal(err)
			}
			defer gz.Close()
			src = gz
		}
		body, err := io.ReadAll(src)
		var decoded string
		if err != nil || len(body) != tc.size || json.Unmarshal(body, &decoded) != nil || decoded != payload {
			t.Fatalf("%+v: invalid response body (size %d, read error %v)", tc, len(body), err)
		}
	}
}

func TestManagerLifecycleAndAutoStart(t *testing.T) {
	cfgDir := t.TempDir()
	mgr := NewManager(cfgDir, fixedClock())

	// Initially stopped
	st := mgr.Status()
	if st.Running {
		t.Fatalf("expected stopped initially, got running")
	}
	if st.ListenAddr != DefaultListenAddr {
		t.Fatalf("ListenAddr = %q, want %q", st.ListenAddr, DefaultListenAddr)
	}
	if st.ReachableURLs == nil || len(st.ReachableURLs) != 0 {
		t.Fatalf("expected empty non-nil ReachableURLs when stopped, got %#v", st.ReachableURLs)
	}

	// Start on ephemeral loopback port
	st, err := mgr.Start("127.0.0.1:0")
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = mgr.Stop() }()

	if srv := mgr.server; srv.ReadHeaderTimeout != 10*time.Second || srv.IdleTimeout != 60*time.Second || srv.MaxHeaderBytes != 1<<20 {
		t.Fatalf("unexpected server limits: headers %v idle %v header bytes %d", srv.ReadHeaderTimeout, srv.IdleTimeout, srv.MaxHeaderBytes)
	}

	if !st.Running {
		t.Fatalf("expected Running=true after Start")
	}
	if st.BoundAddr == "" || !strings.HasPrefix(st.BoundAddr, "127.0.0.1:") {
		t.Fatalf("unexpected BoundAddr: %q", st.BoundAddr)
	}
	if len(st.ReachableURLs) == 0 {
		t.Fatalf("expected non-empty ReachableURLs, got %#v", st.ReachableURLs)
	}
	if st.StartedAt == "" {
		t.Fatalf("expected StartedAt to be populated")
	}

	// Verify /healthz returns exact JSON contract
	baseURL := st.ReachableURLs[0]
	resp, err := http.Get(baseURL + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /healthz status = %d, want 200", resp.StatusCode)
	}
	var health map[string]string
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		t.Fatalf("decode /healthz: %v", err)
	}
	if health["status"] != "ok" || health["service"] != HubServiceName || health["version"] != HubVersion {
		t.Fatalf("unexpected /healthz body: %#v", health)
	}

	// Persist auto-start and verify reload + MaybeAutoStart
	st, err = mgr.SetAutoStart(true, "127.0.0.1:0")
	if err != nil {
		t.Fatalf("SetAutoStart: %v", err)
	}
	if !st.AutoStart {
		t.Fatalf("expected AutoStart=true")
	}
	if err := mgr.Stop(); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if mgr.Status().Running {
		t.Fatalf("expected Running=false after Stop")
	}

	// New Manager reads persisted sync_hub.json and starts via MaybeAutoStart
	mgr2 := NewManager(cfgDir, fixedClock())
	if !mgr2.Status().AutoStart {
		t.Fatalf("expected reloaded Manager to have AutoStart=true")
	}
	st2, err := mgr2.MaybeAutoStart()
	if err != nil {
		t.Fatalf("MaybeAutoStart: %v", err)
	}
	defer func() { _ = mgr2.Stop() }()
	if !st2.Running || len(st2.ReachableURLs) == 0 {
		t.Fatalf("expected MaybeAutoStart to start hub: %+v", st2)
	}
}

func TestEnumerateReachableURLsWildcard(t *testing.T) {
	urls := EnumerateReachableURLs("0.0.0.0:8787")
	if len(urls) == 0 || urls[0] != "http://127.0.0.1:8787" {
		t.Fatalf("expected first URL to be http://127.0.0.1:8787, got %#v", urls)
	}
}

func TestTwoClientE2ESyncAndZeroPlaintextLeakage(t *testing.T) {
	ctx := context.Background()
	hubDir := t.TempDir()
	clk := fixedClock()

	mgr := NewManager(hubDir, clk)
	st, err := mgr.Start("127.0.0.1:0")
	if err != nil {
		t.Fatalf("Start hub: %v", err)
	}
	defer func() { _ = mgr.Stop() }()
	hubURL := st.ReachableURLs[0]

	// Open two independent local SQLite stores for Device A and Device B
	storeA, err := store.OpenStore(filepath.Join(t.TempDir(), "client_a.db"))
	if err != nil {
		t.Fatalf("open storeA: %v", err)
	}
	defer storeA.Close()

	storeB, err := store.OpenStore(filepath.Join(t.TempDir(), "client_b.db"))
	if err != nil {
		t.Fatalf("open storeB: %v", err)
	}
	defer storeB.Close()

	// Fast KDF params for unit test speed (still real Argon2id + AES-256-GCM E2E encryption)
	cliA, err := syncclient.New(storeA, syncclient.Config{
		ServerURL:      hubURL,
		DeviceName:     "MacBook Pro A",
		DevicePlatform: "macos",
		Keychain:       syncclient.NewMemoryKeychain(),
		Clock:          clk,
		KDFMemoryKiB:   8192,
		KDFTime:        1,
		KDFParallelism: 1,
	})
	if err != nil {
		t.Fatalf("new cliA: %v", err)
	}

	cliB, err := syncclient.New(storeB, syncclient.Config{
		ServerURL:      hubURL,
		DeviceName:     "Windows Desktop B",
		DevicePlatform: "windows",
		Keychain:       syncclient.NewMemoryKeychain(),
		Clock:          clk,
		KDFMemoryKiB:   8192,
		KDFTime:        1,
		KDFParallelism: 1,
	})
	if err != nil {
		t.Fatalf("new cliB: %v", err)
	}

	const (
		email      = "alice@yunshu.local"
		passphrase = "CorrectHorseBatteryStaple2026!"
	)

	// 1. Client A registers and logs in on the embedded Hub
	authA, err := cliA.RegisterAndLogin(ctx, email, passphrase, "MacBook Pro A")
	if err != nil {
		t.Fatalf("cliA RegisterAndLogin: %v", err)
	}
	if !authA.E2EUnlocked || authA.UserID == "" || authA.DeviceID == "" {
		t.Fatalf("unexpected authA: %+v", authA)
	}

	// 2. Client A creates a real ledger entry: "星巴克拿铁" ¥38.00 (3800 minor)
	merchant := "星巴克拿铁"
	note := "上午咖啡"
	appA := app.New(storeA, app.WithClock(clk))
	recRes, err := appA.RecordEntry(ctx, app.WriteRequest{
		OccurredAt:     "2026-04-15T10:30:00+08:00",
		Direction:      "expense",
		AmountMinor:    3800,
		Currency:       "CNY",
		MerchantName:   &merchant,
		Note:           &note,
		IdempotencyKey: "e2e-starbucks-latte-001",
	})
	if err != nil {
		t.Fatalf("appA RecordEntry: %v", err)
	}
	if recRes.Entry.EntryID == "" {
		t.Fatalf("expected non-empty entry ID")
	}

	// 3. Client A pushes encrypted batch to Hub
	pushA, err := cliA.PushPull(ctx)
	if err != nil {
		t.Fatalf("cliA PushPull: %v", err)
	}
	if pushA.PushedCount == 0 {
		t.Fatalf("expected cliA to push at least 1 change, got %+v", pushA)
	}

	// 4. Client B logs in with the same account + passphrase and pulls from Hub
	authB, err := cliB.Login(ctx, email, passphrase, "Windows Desktop B")
	if err != nil {
		t.Fatalf("cliB Login: %v", err)
	}
	if !authB.E2EUnlocked || authB.UserID != authA.UserID || authB.DeviceID == authA.DeviceID {
		t.Fatalf("unexpected authB: %+v", authB)
	}

	pullB, err := cliB.PushPull(ctx)
	if err != nil {
		t.Fatalf("cliB PushPull: %v", err)
	}
	if pullB.PulledCount == 0 {
		t.Fatalf("expected cliB to pull changes from hub, got %+v", pullB)
	}

	// 5. Verify Client B has the decrypted ledger entry ("星巴克拿铁", 3800 minor)
	appB := app.New(storeB, app.WithClock(clk))
	entriesB, err := appB.ListEntries(ctx, app.ListEntriesQuery{})
	if err != nil {
		t.Fatalf("appB ListEntries: %v", err)
	}
	found := false
	for _, e := range entriesB.Items {
		if e.MerchantName != nil && *e.MerchantName == "星巴克拿铁" && e.AmountMinor == 3800 {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("Client B missing synced entry 星巴克拿铁 3800; got %+v", entriesB.Items)
	}

	// 6. Verify Hub status counters
	hubSt := mgr.Status()
	if hubSt.UserCount != 1 {
		t.Fatalf("UserCount = %d, want 1", hubSt.UserCount)
	}
	if hubSt.DeviceCount != 2 {
		t.Fatalf("DeviceCount = %d, want 2", hubSt.DeviceCount)
	}
	if hubSt.PushCount < 1 || hubSt.PullCount < 2 {
		t.Fatalf("expected PushCount >= 1 and PullCount >= 2, got push=%d pull=%d", hubSt.PushCount, hubSt.PullCount)
	}
	t.Run("committed SQLite write reaches the other watcher", func(t *testing.T) {
		for _, cli := range []*syncclient.Client{cliA, cliB} {
			if err := cli.StartRealtime(t.Context()); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(cli.StopRealtime)
		}
		await := func(condition func() bool) {
			t.Helper()
			deadline := time.After(5 * time.Second)
			for !condition() {
				select {
				case <-deadline:
					t.Fatalf("timed out: A %+v, B %+v", cliA.RealtimeStatus(), cliB.RealtimeStatus())
				case <-time.After(10 * time.Millisecond):
				}
			}
		}
		await(func() bool { return cliA.RealtimeStatus().Connected && cliB.RealtimeStatus().Connected })
		entry, err := appA.RecordEntry(t.Context(), app.WriteRequest{
			OccurredAt: "2026-04-15T11:00:00+08:00", Direction: "expense", Currency: "CNY",
			AmountMinor: 1200, MerchantName: &merchant, IdempotencyKey: "realtime-coffee-002",
		})
		if err != nil {
			t.Fatal(err)
		}
		await(func() bool {
			if cliB.RealtimeStatus().LastCursor <= pushA.ServerSeq {
				return false
			}
			result, err := appB.ListEntries(t.Context(), app.ListEntriesQuery{})
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range result.Items {
				if item.EntryID == entry.Entry.EntryID && item.AmountMinor == 1200 {
					return true
				}
			}
			return false
		})
		if cliA.RealtimeStatus().LastCursor != 0 {
			t.Fatal("originating watcher accepted its own cursor event")
		}
	})

	// 7. Stop Hub cleanly so SQLite checkpoints WAL, then verify ZERO plaintext leakage in sync-hub.db!
	if err := mgr.Stop(); err != nil {
		t.Fatalf("Stop hub: %v", err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		p := st.HubDBPath + suffix
		raw, rErr := os.ReadFile(p)
		if rErr != nil {
			continue
		}
		if bytes.Contains(raw, []byte("星巴克拿铁")) {
			t.Fatalf("SECURITY VIOLATION: plaintext '星巴克拿铁' leaked into %s", p)
		}
		if bytes.Contains(raw, []byte("上午咖啡")) {
			t.Fatalf("SECURITY VIOLATION: plaintext '上午咖啡' leaked into %s", p)
		}
	}
}

func TestDeviceEndpointsAndRevocation(t *testing.T) {
	hubDir := t.TempDir()
	mgr := NewManager(hubDir, fixedClock())
	st, err := mgr.Start("127.0.0.1:0")
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = mgr.Stop() }()
	baseURL := st.ReachableURLs[0]

	doReq := func(method, path, bearer string, body any) (int, []byte) {
		t.Helper()
		var rdr io.Reader
		if body != nil {
			b, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			rdr = bytes.NewReader(b)
		}
		req, err := http.NewRequest(method, baseURL+path, rdr)
		if err != nil {
			t.Fatal(err)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		out, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, out
	}

	// Register + Login
	code, _ := doReq(http.MethodPost, "/v1/auth/register", "", map[string]any{
		"email":            "bob@yunshu.local",
		"password":         "StrongPassphrase2026!",
		"wrapped_data_key": "opaque-wrapped-key",
		"kdf_params":       map[string]any{"alg": "argon2id"},
	})
	if code != http.StatusCreated {
		t.Fatalf("register status = %d, want 201", code)
	}

	code, body := doReq(http.MethodPost, "/v1/auth/login", "", map[string]any{
		"email":           "bob@yunshu.local",
		"password":        "StrongPassphrase2026!",
		"device_name":     "Bob Mac",
		"device_platform": "macos",
	})
	if code != http.StatusOK {
		t.Fatalf("login status = %d, want 200: %s", code, body)
	}
	var loginResp struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		DeviceID     string `json:"device_id"`
	}
	if err := json.Unmarshal(body, &loginResp); err != nil {
		t.Fatal(err)
	}

	t.Run("pull gzip and identity", func(t *testing.T) {
		ciphertext := strings.Repeat("abcd", 512)
		status, _ := doReq(http.MethodPost, "/v1/sync/push", loginResp.AccessToken, map[string]any{
			"idempotency_key": "compression-test", "device_id": loginResp.DeviceID,
			"changes": []map[string]any{{"entity_type": "ledger_entry", "entity_id": "entry", "op": "create", "ciphertext": ciphertext}},
		})
		if status != http.StatusOK {
			t.Fatalf("push status = %d", status)
		}
		var plain []byte
		for _, encoding := range []string{"identity", "gzip"} {
			req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, baseURL+"/v1/sync/pull", nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Accept-Encoding", encoding)
			req.Header.Set("Authorization", "Bearer "+loginResp.AccessToken)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			var src io.Reader = resp.Body
			if resp.StatusCode != http.StatusOK || resp.Header.Get("Vary") != "Accept-Encoding" {
				t.Fatalf("pull: status %d, headers %v", resp.StatusCode, resp.Header)
			}
			if encoding == "gzip" {
				if resp.Header.Get("Content-Encoding") != encoding {
					t.Fatal("pull missing gzip encoding")
				}
				gz, err := gzip.NewReader(src)
				if err != nil {
					t.Fatal(err)
				}
				defer gz.Close()
				src = gz
			} else if resp.Header.Get("Content-Encoding") != "" {
				t.Fatal("identity pull has a Content-Encoding header")
			}
			body, err := io.ReadAll(src)
			var pull pullResponse
			if err != nil || json.Unmarshal(body, &pull) != nil || len(pull.Changes) != 1 || pull.Changes[0].Ciphertext != ciphertext {
				t.Fatalf("invalid %s pull", encoding)
			}
			if encoding == "identity" {
				plain = body
			} else if !bytes.Equal(plain, body) {
				t.Fatal("gzip changed the pull representation")
			}
		}
	})

	// GET /v1/auth/me
	code, body = doReq(http.MethodGet, "/v1/auth/me", loginResp.AccessToken, nil)
	if code != http.StatusOK || !strings.Contains(string(body), "bob@yunshu.local") {
		t.Fatalf("GET /v1/auth/me = %d %s", code, body)
	}

	// GET /v1/sync/status (alias for /v1/sync/state)
	code, _ = doReq(http.MethodGet, "/v1/sync/status", loginResp.AccessToken, nil)
	if code != http.StatusOK {
		t.Fatalf("GET /v1/sync/status = %d, want 200", code)
	}

	// POST /v1/devices/register
	code, body = doReq(http.MethodPost, "/v1/devices/register", loginResp.AccessToken, map[string]any{
		"device_name":     "Bob iPhone",
		"device_platform": "ios",
	})
	if code != http.StatusOK {
		t.Fatalf("POST /v1/devices/register = %d %s", code, body)
	}
	var devResp struct {
		DeviceID string `json:"device_id"`
	}
	if err := json.Unmarshal(body, &devResp); err != nil {
		t.Fatal(err)
	}

	// GET /v1/devices -> 2 devices
	code, body = doReq(http.MethodGet, "/v1/devices", loginResp.AccessToken, nil)
	if code != http.StatusOK || !strings.Contains(string(body), devResp.DeviceID) {
		t.Fatalf("GET /v1/devices = %d %s", code, body)
	}

	// POST /v1/devices/{id}/revoke on the logged-in device invalidates its bearer token
	code, body = doReq(http.MethodPost, "/v1/devices/"+loginResp.DeviceID+"/revoke", loginResp.AccessToken, nil)
	if code != http.StatusOK {
		t.Fatalf("revoke device = %d %s", code, body)
	}
	code, _ = doReq(http.MethodGet, "/v1/auth/me", loginResp.AccessToken, nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("revoked device token should return 401, got %d", code)
	}
}

func TestSyncEventsCommittedCursorAndShutdown(t *testing.T) {
	clk := fixedClock()
	st, err := openHubStore(filepath.Join(t.TempDir(), "hub.db"), clk)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	h := newHubHandler(st)
	h.heartbeat = 20 * time.Millisecond
	srv := httptest.NewServer(h)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	request := func(method, path, body, token string, want int) *http.Response {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, method, srv.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != want {
			resp.Body.Close()
			t.Fatalf("%s %s = %d, want %d", method, path, resp.StatusCode, want)
		}
		return resp
	}
	const events = "/v1/sync/events"
	request("GET", events, "", "", 401).Body.Close()
	const credentials = `"email":"watch@yunshu.local","password":"realtime-test-password"`
	request("POST", "/v1/auth/register", `{`+credentials+`,"wrapped_data_key":"wrapped","kdf_params":{"alg":"argon2id"}}`, "", 201).Body.Close()
	login := request("POST", "/v1/auth/login", `{`+credentials+`,"device_name":"writer"}`, "", 200)
	var auth authTokenResponse
	err = json.NewDecoder(login.Body).Decode(&auth)
	login.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	resp := request("GET", events, "", auth.AccessToken, 200)
	defer resp.Body.Close()
	for name, want := range map[string]string{"Content-Type": "text/event-stream", "Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"} {
		if got := resp.Header.Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	reader := bufio.NewReader(resp.Body)
	for _, want := range []string{": connected\n", "\n", ": ping\n", "\n"} {
		if line, err := reader.ReadString('\n'); err != nil || line != want {
			t.Fatalf("initial stream line = %q, %v; want %q", line, err, want)
		}
	}
	const push = `{"idempotency_key":"events-test","changes":[{"entity_type":"memo","entity_id":"m1","op":"create","ciphertext":"opaque"}]}`
	request("POST", "/v1/sync/push", push, auth.AccessToken, 200).Body.Close()
	frames := make(chan string, 4)
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		var lines []string
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				return
			}
			if line == "\n" {
				if len(lines) > 0 && lines[0] == "event: sync_cursor\n" {
					select {
					case frames <- strings.Join(lines[1:], ""):
					case <-ctx.Done():
						return
					}
				}
				lines = nil
			} else {
				lines = append(lines, line)
			}
		}
	}()
	select {
	case data := <-frames:
		var ev SyncCursorEvent
		if err := json.Unmarshal([]byte(strings.TrimPrefix(data, "data: ")), &ev); err != nil {
			t.Fatal(err)
		}
		want := SyncCursorEvent{AccountID: auth.UserID, Cursor: 1, ByDevice: auth.DeviceID, SentAt: formatTime(clk())}
		if ev != want {
			t.Fatalf("cursor event = %+v, want %+v", ev, want)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("no SSE cursor within 500ms of committed push")
	}
	request("POST", "/v1/sync/push", push, auth.AccessToken, 200).Body.Close()
	request("POST", "/v1/sync/push", strings.Replace(push, "events-test", "events-conflict", 1), auth.AccessToken, 409).Body.Close()
	if err := srv.Config.Shutdown(ctx); err != nil {
		t.Fatal(err)
	}
	<-ended
	if len(frames) != 0 || h.broker.SubscriberCount(auth.UserID) != 0 {
		t.Fatal("replay/conflict emitted another event or shutdown retained a subscriber")
	}
}
