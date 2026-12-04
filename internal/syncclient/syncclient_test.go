package syncclient_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
)

// ---- Real In-Memory yunshud + httptest Wire-Capturing Proxy Harness ----

var (
	buildYunshudOnce sync.Once
	yunshudBinPath   string
	yunshudBuildErr  error
)

func findRepoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for i := 0; i < 8; i++ {
		if _, err := os.Stat(filepath.Join(dir, "server", "cmd", "yunshud", "main.go")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	t.Fatalf("could not locate repo root containing server/cmd/yunshud/main.go from %s", file)
	return ""
}

func getYunshudBinary(t *testing.T) string {
	t.Helper()
	buildYunshudOnce.Do(func() {
		root := findRepoRoot(t)
		serverDir := filepath.Join(root, "server")
		tmpDir, err := os.MkdirTemp("", "yunshud-bin-*")
		if err != nil {
			yunshudBuildErr = err
			return
		}
		bin := filepath.Join(tmpDir, "yunshud")
		if runtime.GOOS == "windows" {
			bin += ".exe"
		}
		goBin := filepath.Join(runtime.GOROOT(), "bin", "go")
		if _, err := os.Stat(goBin); err != nil {
			goBin = "go"
		}
		cmd := exec.Command(goBin, "build", "-o", bin, "./cmd/yunshud")
		cmd.Dir = serverDir
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
		if out, err := cmd.CombinedOutput(); err != nil {
			yunshudBuildErr = fmt.Errorf("build yunshud failed: %w\n%s", err, string(out))
			return
		}
		yunshudBinPath = bin
	})
	if yunshudBuildErr != nil {
		t.Fatalf("%v", yunshudBuildErr)
	}
	return yunshudBinPath
}

type wireRecord struct {
	Method       string
	Path         string
	RawQuery     string
	StatusCode   int
	RequestBody  []byte
	ResponseBody []byte
}

type realSyncServer struct {
	URL     string
	proxy   *httptest.Server
	offline atomic.Bool
	mu      sync.Mutex
	wires   []wireRecord
}

func (s *realSyncServer) SetOffline(v bool) {
	s.offline.Store(v)
}

func (s *realSyncServer) Wires() []wireRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]wireRecord, len(s.wires))
	copy(out, s.wires)
	return out
}

func (s *realSyncServer) ResetWires() {
	s.mu.Lock()
	s.wires = nil
	s.mu.Unlock()
}

type responseRecorder struct {
	http.ResponseWriter
	status int
	buf    bytes.Buffer
}

func (r *responseRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *responseRecorder) Write(p []byte) (int, error) {
	r.buf.Write(p)
	return r.ResponseWriter.Write(p)
}

func startRealSyncServer(t *testing.T) *realSyncServer {
	t.Helper()
	bin := getYunshudBinary(t)

	var (
		backendURL *url.URL
		proc       *exec.Cmd
		logs       bytes.Buffer
	)

	for attempt := 0; attempt < 3; attempt++ {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatalf("allocate ephemeral port: %v", err)
		}
		addr := ln.Addr().String()
		_ = ln.Close()

		logs.Reset()
		cmd := exec.Command(bin, "-addr", addr, "-db", ":memory:")
		cmd.Stdout = &logs
		cmd.Stderr = &logs
		if err := cmd.Start(); err != nil {
			t.Fatalf("start yunshud: %v", err)
		}

		ready := false
		deadline := time.Now().Add(5 * time.Second)
		healthClient := &http.Client{Timeout: 300 * time.Millisecond}
		for time.Now().Before(deadline) {
			resp, err := healthClient.Get("http://" + addr + "/healthz")
			if err == nil {
				_ = resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					ready = true
					break
				}
			}
			time.Sleep(15 * time.Millisecond)
		}
		if ready {
			u, _ := url.Parse("http://" + addr)
			backendURL = u
			proc = cmd
			break
		}
		_ = cmd.Process.Kill()
		_, _ = cmd.Process.Wait()
	}
	if proc == nil || backendURL == nil {
		t.Fatalf("yunshud failed to become healthy:\n%s", logs.String())
	}

	srv := &realSyncServer{}
	rp := httputil.NewSingleHostReverseProxy(backendURL)

	srv.proxy = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if srv.offline.Load() {
			// Simulate real network disconnect by abruptly dropping the TCP connection.
			if hj, ok := w.(http.Hijacker); ok {
				if conn, _, err := hj.Hijack(); err == nil {
					_ = conn.Close()
					return
				}
			}
			http.Error(w, "offline", http.StatusServiceUnavailable)
			return
		}
		reqBody, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(reqBody))

		rec := &responseRecorder{ResponseWriter: w, status: http.StatusOK}
		rp.ServeHTTP(rec, r)

		srv.mu.Lock()
		srv.wires = append(srv.wires, wireRecord{
			Method:       r.Method,
			Path:         r.URL.Path,
			RawQuery:     r.URL.RawQuery,
			StatusCode:   rec.status,
			RequestBody:  reqBody,
			ResponseBody: append([]byte(nil), rec.buf.Bytes()...),
		})
		srv.mu.Unlock()
	}))
	srv.URL = srv.proxy.URL

	t.Cleanup(func() {
		srv.proxy.Close()
		_ = proc.Process.Signal(syscall.SIGTERM)
		done := make(chan struct{})
		go func() {
			_, _ = proc.Process.Wait()
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			_ = proc.Process.Kill()
			<-done
		}
	})

	return srv
}

type testDevice struct {
	Store  *store.Store
	App    *app.App
	Client *syncclient.Client
	Clock  *stepClock
	DBPath string
}

type stepClock struct {
	mu sync.Mutex
	t  time.Time
}

func newStepClock(start time.Time) *stepClock { return &stepClock{t: start} }
func (c *stepClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}
func (c *stepClock) Set(next time.Time) {
	c.mu.Lock()
	c.t = next
	c.mu.Unlock()
}

func newTestDevice(t *testing.T, serverURL, deviceName, dbPath string, start time.Time) *testDevice {
	t.Helper()
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatalf("OpenStore(%s): %v", dbPath, err)
	}
	t.Cleanup(func() { _ = st.Close() })

	clk := newStepClock(start)
	application := app.New(st, app.WithClock(clk.Now))
	cli, err := syncclient.New(st, syncclient.Config{
		ServerURL:      serverURL,
		DeviceName:     deviceName,
		DevicePlatform: "macos",
		Keychain:       syncclient.NewMemoryKeychain(),
		Clock:          clk.Now,
		// Lightweight Argon2id in multi-device integration tests; full 64 MiB default
		// is tested explicitly in TestE2EKeyWrapAndPayloadAES256GCM.
		KDFMemoryKiB:   4096,
		KDFTime:        1,
		KDFParallelism: 1,
	})
	if err != nil {
		t.Fatalf("syncclient.New: %v", err)
	}
	return &testDevice{
		Store:  st,
		App:    application,
		Client: cli,
		Clock:  clk,
		DBPath: dbPath,
	}
}

func strPtr(s string) *string { return &s }
func int64Ptr(v int64) *int64 { return &v }

// ---- Required Test 1: 两份独立本地库各自 push / pull 后数据一致 ----

func TestTwoDatabasesPushPullConsistency(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)

	dirA := t.TempDir()
	dirB := t.TempDir()
	baseTime := time.Date(2026, 11, 25, 10, 0, 0, 0, time.FixedZone("CST", 8*3600))

	devA := newTestDevice(t, srv.URL, "MacBook Air", filepath.Join(dirA, "a.db"), baseTime)
	devB := newTestDevice(t, srv.URL, "Mac mini", filepath.Join(dirB, "b.db"), baseTime)

	const email = "owner-sync-1@yunshu.app"
	const password = "maple-harbor-quartz-791!"

	authA, err := devA.Client.RegisterAndLogin(ctx, email, password, "MacBook Air")
	if err != nil {
		t.Fatalf("devA RegisterAndLogin: %v", err)
	}
	authB, err := devB.Client.Login(ctx, email, password, "Mac mini")
	if err != nil {
		t.Fatalf("devB Login: %v", err)
	}
	if authA.UserID != authB.UserID || authA.DeviceID == authB.DeviceID {
		t.Fatalf("expected same user (%s vs %s) and distinct devices (%s vs %s)", authA.UserID, authB.UserID, authA.DeviceID, authB.DeviceID)
	}

	// Device A writes: Account + LedgerEntry (recorded & confirmed) + Subscription + Goal.
	acctA, err := devA.App.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "a-acct-001",
		Name:           "招商银行工资卡",
		AccountType:    "bank",
		Currency:       "CNY",
		Last4:          strPtr("8848"),
	})
	if err != nil {
		t.Fatalf("devA CreateAccount: %v", err)
	}
	entryA, err := devA.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "a-entry-001",
		AmountMinor:    18550, // ¥185.50
		Currency:       "CNY",
		Direction:      "expense",
		AccountID:      acctA.AccountID,
		MerchantName:   strPtr("蓝瓶咖啡"),
		Note:           strPtr("团队咖啡"),
	})
	if err != nil {
		t.Fatalf("devA RecordEntry: %v", err)
	}
	if _, err := devA.App.ConfirmEntries(ctx, []string{entryA.EntryID}, app.WriteRequest{
		IdempotencyKey:   "a-confirm-001",
		ExpectedRevision: entryA.Revision,
	}); err != nil {
		t.Fatalf("devA ConfirmEntries: %v", err)
	}
	subA, err := devA.App.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey: "a-sub-001",
		AccountID:      strPtr(acctA.AccountID),
		MerchantName:   "iCloud+",
		PlanName:       strPtr("2TB"),
		PriceMinor:     int64Ptr(6800),
		BillingPeriod:  "monthly",
	})
	if err != nil {
		t.Fatalf("devA CreateSubscription: %v", err)
	}
	goalA, err := devA.App.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "a-goal-001",
		Name:              "应急储蓄金",
		TargetDate:        "2027-06-30",
		TargetAmountMinor: int64Ptr(12000000),
	})
	if err != nil {
		t.Fatalf("devA CreateGoal: %v", err)
	}

	// Device B independently writes: LedgerEntry + Venture.
	devB.Clock.Set(baseTime.Add(1 * time.Minute))
	entryB, err := devB.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "b-entry-001",
		AmountMinor:    42000, // ¥420.00
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   strPtr("盒马鲜生"),
		Note:           strPtr("周末采购"),
	})
	if err != nil {
		t.Fatalf("devB RecordEntry: %v", err)
	}
	ventureB, err := devB.App.CreateVenture(ctx, app.VentureWriteRequest{
		IdempotencyKey:     "b-vn-001",
		Name:               "独立开发工具",
		Kind:               "product",
		StartedOn:          "2026-11-01",
		RevenueTargetMinor: int64Ptr(5000000),
	})
	if err != nil {
		t.Fatalf("devB CreateVenture: %v", err)
	}

	// Round-trip sync: A PushPull -> B PushPull -> A PushPull.
	resA1, err := devA.Client.PushPull(ctx)
	if err != nil {
		t.Fatalf("devA PushPull #1: %v", err)
	}
	resB1, err := devB.Client.PushPull(ctx)
	if err != nil {
		t.Fatalf("devB PushPull #1: %v", err)
	}
	resA2, err := devA.Client.PushPull(ctx)
	if err != nil {
		t.Fatalf("devA PushPull #2: %v", err)
	}

	t.Logf("RoundTrip: A1(push=%d,pull=%d,conf=%d) -> B1(push=%d,pull=%d,conf=%d) -> A2(push=%d,pull=%d,conf=%d)",
		resA1.PushedCount, resA1.PulledCount, resA1.ConflictCount,
		resB1.PushedCount, resB1.PulledCount, resB1.ConflictCount,
		resA2.PushedCount, resA2.PulledCount, resA2.ConflictCount)

	if resA1.PushedCount != 4 || resB1.PushedCount != 2 || resB1.PulledCount != 4 || resA2.PulledCount != 2 {
		t.Fatalf("unexpected sync counts: A1=%+v B1=%+v A2=%+v", resA1, resB1, resA2)
	}
	if resA1.ConflictCount != 0 || resB1.ConflictCount != 0 || resA2.ConflictCount != 0 {
		t.Fatalf("expected 0 conflicts on disjoint writes")
	}

	// Verify exact entity equality between independent SQLite DB A and DB B!
	eaA, err := devA.App.GetEntry(ctx, entryA.EntryID)
	if err != nil {
		t.Fatalf("devA GetEntry A: %v", err)
	}
	eaB, err := devB.App.GetEntry(ctx, entryA.EntryID)
	if err != nil {
		t.Fatalf("devB GetEntry A: %v", err)
	}
	if eaA.AmountMinor != eaB.AmountMinor || eaA.Status != eaB.Status || *eaA.MerchantName != *eaB.MerchantName || *eaA.Note != *eaB.Note {
		t.Fatalf("entryA mismatch:\nA=%+v\nB=%+v", eaA, eaB)
	}
	if eaB.AmountMinor != 18550 || eaB.Status != "confirmed" {
		t.Fatalf("entryA unexpected values on B: %+v", eaB)
	}

	ebA, err := devA.App.GetEntry(ctx, entryB.EntryID)
	if err != nil {
		t.Fatalf("devA GetEntry B: %v", err)
	}
	ebB, err := devB.App.GetEntry(ctx, entryB.EntryID)
	if err != nil {
		t.Fatalf("devB GetEntry B: %v", err)
	}
	if ebA.AmountMinor != 42000 || ebA.AmountMinor != ebB.AmountMinor || *ebA.MerchantName != *ebB.MerchantName {
		t.Fatalf("entryB mismatch:\nA=%+v\nB=%+v", ebA, ebB)
	}

	subOnB, err := devB.App.GetSubscription(ctx, subA.SubscriptionID)
	if err != nil || subOnB.MerchantName != "iCloud+" || *subOnB.PriceMinor != 6800 {
		t.Fatalf("subscription mismatch on B: %+v err=%v", subOnB, err)
	}
	goalOnB, err := devB.App.GetGoal(ctx, goalA.GoalID)
	if err != nil || goalOnB.Name != "应急储蓄金" || *goalOnB.TargetAmountMinor != 12000000 {
		t.Fatalf("goal mismatch on B: %+v err=%v", goalOnB, err)
	}
	vnOnA, err := devA.App.GetVenture(ctx, ventureB.VentureID)
	if err != nil || vnOnA.Name != "独立开发工具" || *vnOnA.RevenueTargetMinor != 5000000 {
		t.Fatalf("venture mismatch on A: %+v err=%v", vnOnA, err)
	}
	acctOnB, err := devB.App.GetAccount(ctx, acctA.AccountID)
	if err != nil || acctOnB.Name != "招商银行工资卡" || *acctOnB.Last4 != "8848" {
		t.Fatalf("account mismatch on B: %+v err=%v", acctOnB, err)
	}

	// Both databases must pass full audit hash-chain verification.
	if repA, err := devA.App.VerifyAuditChain(ctx); err != nil || !repA.Valid {
		t.Fatalf("devA VerifyAuditChain failed: %+v err=%v", repA, err)
	}
	if repB, err := devB.App.VerifyAuditChain(ctx); err != nil || !repB.Valid {
		t.Fatalf("devB VerifyAuditChain failed: %+v err=%v", repB, err)
	}

	// Subsequent PushPull on both must be a no-op (0 pushed, 0 pulled, 0 conflicts).
	noopA, err := devA.Client.PushPull(ctx)
	if err != nil || noopA.PushedCount != 0 || noopA.PulledCount != 0 {
		t.Fatalf("expected noop on A: %+v err=%v", noopA, err)
	}
	noopB, err := devB.Client.PushPull(ctx)
	if err != nil || noopB.PushedCount != 0 || noopB.PulledCount != 0 {
		t.Fatalf("expected noop on B: %+v err=%v", noopB, err)
	}
}

// ---- Required Test 2: 同 idempotency_key 重推只写一次 ----

func TestSameIdempotencyKeyWritesOnce(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)

	baseTime := time.Date(2026, 11, 25, 11, 0, 0, 0, time.FixedZone("CST", 8*3600))
	devA := newTestDevice(t, srv.URL, "MacBook Air", ":memory:", baseTime)
	devB := newTestDevice(t, srv.URL, "Mac mini", ":memory:", baseTime)

	const email = "owner-idem@yunshu.app"
	const password = "cobalt-lantern-spruce-482!"

	if _, err := devA.Client.RegisterAndLogin(ctx, email, password, "MacBook Air"); err != nil {
		t.Fatalf("devA RegisterAndLogin: %v", err)
	}
	if _, err := devB.Client.Login(ctx, email, password, "Mac mini"); err != nil {
		t.Fatalf("devB Login: %v", err)
	}

	if _, err := devA.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "idem-local-1",
		AmountMinor:    3300,
		Currency:       "CNY",
		MerchantName:   strPtr("幂等测试商户"),
	}); err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}

	srv.ResetWires()
	const fixedKey = "push-idempotency-test-key-0001"
	p1, err := devA.Client.PushWithIdempotencyKey(ctx, fixedKey)
	if err != nil {
		t.Fatalf("PushWithIdempotencyKey #1: %v", err)
	}
	if p1.Replayed || p1.PushedCount != 1 || p1.ServerSeq != 1 {
		t.Fatalf("first push unexpected: %+v", p1)
	}

	// Capture the exact HTTP POST /v1/sync/push wire body from push #1 and replay it directly
	// with the exact same idempotency_key (simulating a lost ACK retry).
	var capturedPushBody []byte
	for _, w := range srv.Wires() {
		if w.Method == http.MethodPost && w.Path == "/v1/sync/push" {
			capturedPushBody = w.RequestBody
			break
		}
	}
	if len(capturedPushBody) == 0 {
		t.Fatalf("failed to capture first /v1/sync/push request body")
	}
	tok, _ := devA.Client.Custody().AccessToken(devA.Clock.Now())
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, srv.URL+"/v1/sync/push", bytes.NewReader(capturedPushBody))
	if err != nil {
		t.Fatalf("build replay request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("replay POST /v1/sync/push: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("expected 200 replay, got %d: %s", resp.StatusCode, string(body))
	}
	var replayResp struct {
		IdempotencyKey string `json:"idempotency_key"`
		Replayed       bool   `json:"replayed"`
		ServerSeq      int64  `json:"server_seq"`
		Applied        []any  `json:"applied"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&replayResp); err != nil {
		t.Fatalf("decode replay response: %v", err)
	}
	if !replayResp.Replayed || replayResp.ServerSeq != 1 || len(replayResp.Applied) != 1 {
		t.Fatalf("expected replayed=true and server_seq=1, got %+v", replayResp)
	}

	// Device B pulls and must observe strictly 1 changelog record on server (server_seq == 1).
	pullB, err := devB.Client.Pull(ctx)
	if err != nil {
		t.Fatalf("devB Pull: %v", err)
	}
	if pullB.PulledCount != 1 || pullB.ServerSeq != 1 || pullB.CursorSeq != 1 {
		t.Fatalf("expected server to write once (1 pulled, seq=1), got %+v", pullB)
	}
}

// ---- Required Test 3: 两边改同一字段：后写覆盖，两边都能拉到 conflict 记录 + 审计 sync.lww ----

func TestConcurrentSameFieldConflictLWWAndBothPullConflict(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)

	t0 := time.Date(2026, 11, 25, 12, 0, 0, 0, time.FixedZone("CST", 8*3600))
	devA := newTestDevice(t, srv.URL, "MacBook Air", ":memory:", t0)
	devB := newTestDevice(t, srv.URL, "Mac mini", ":memory:", t0)

	const email = "owner-conflict@yunshu.app"
	const password = "velvet-cedar-horizon-639!"

	authA, err := devA.Client.RegisterAndLogin(ctx, email, password, "MacBook Air")
	if err != nil {
		t.Fatalf("devA RegisterAndLogin: %v", err)
	}
	authB, err := devB.Client.Login(ctx, email, password, "Mac mini")
	if err != nil {
		t.Fatalf("devB Login: %v", err)
	}

	// Step 1: Device A creates and confirms an entry, then both A and B sync rev=1.
	created, err := devA.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "conf-create-1",
		AmountMinor:    10000, // ¥100.00
		Currency:       "CNY",
		MerchantName:   strPtr("原始商户"),
		Note:           strPtr("原始备注"),
	})
	if err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}
	if _, err := devA.App.ConfirmEntries(ctx, []string{created.EntryID}, app.WriteRequest{
		IdempotencyKey:   "conf-confirm-1",
		ExpectedRevision: created.Revision,
	}); err != nil {
		t.Fatalf("ConfirmEntries: %v", err)
	}
	if _, err := devA.Client.PushPull(ctx); err != nil {
		t.Fatalf("devA initial PushPull: %v", err)
	}
	if _, err := devB.Client.PushPull(ctx); err != nil {
		t.Fatalf("devB initial PushPull: %v", err)
	}

	baseA, err := devA.App.GetEntry(ctx, created.EntryID)
	if err != nil {
		t.Fatalf("devA GetEntry: %v", err)
	}
	baseB, err := devB.App.GetEntry(ctx, created.EntryID)
	if err != nil {
		t.Fatalf("devB GetEntry: %v", err)
	}

	// Step 2: Concurrent edits to the SAME fields (amount_minor + note), PLUS a disjoint edit
	// on A (merchant_name). A writes at t0+1m; B writes LATER at t0+2m so B must win colliding fields,
	// while A's non-colliding merchant_name edit must survive field-level merge!
	devA.Clock.Set(t0.Add(1 * time.Minute))
	if _, err := devA.App.EditEntry(ctx, created.EntryID, app.WriteRequest{
		IdempotencyKey:   "conf-edit-a",
		ExpectedRevision: baseA.Revision,
		AmountMinor:      15000, // ¥150.00 (earlier write -> loses to B)
		Note:             strPtr("A写的备注"),
		MerchantName:     strPtr("A改的商户名"), // disjoint field -> preserved!
	}); err != nil {
		t.Fatalf("devA EditEntry: %v", err)
	}

	devB.Clock.Set(t0.Add(2 * time.Minute))
	if _, err := devB.App.EditEntry(ctx, created.EntryID, app.WriteRequest{
		IdempotencyKey:   "conf-edit-b",
		ExpectedRevision: baseB.Revision,
		AmountMinor:      22000, // ¥220.00 (later write -> LWW winner!)
		Note:             strPtr("B后写的备注"),
	}); err != nil {
		t.Fatalf("devB EditEntry: %v", err)
	}

	// Step 3: Device A pushes first (succeeds -> server_revision advances).
	if _, err := devA.Client.PushPull(ctx); err != nil {
		t.Fatalf("devA PushPull after edit: %v", err)
	}

	// Step 4: Verify raw Push from B hits real server 409 YUNSHU_REVISION_CONFLICT!
	_, pushBErr := devB.Client.Push(ctx)
	var revConflict *syncclient.RevisionConflictError
	if !errors.As(pushBErr, &revConflict) {
		t.Fatalf("expected RevisionConflictError (409) on devB Push, got: %v", pushBErr)
	}
	if len(revConflict.Conflicts) != 1 || revConflict.Conflicts[0].EntityID != created.EntryID {
		t.Fatalf("unexpected 409 conflict details: %+v", revConflict)
	}

	// Step 5: Device B runs PushPull -> resolves 409 via field-level LWW, writes audit with
	// permission_used="sync.lww", records sync_conflict, pushes merged entity + conflict record!
	resB, err := devB.Client.PushPull(ctx)
	if err != nil {
		t.Fatalf("devB PushPull conflict resolution: %v", err)
	}
	if resB.ConflictCount != 1 || len(resB.Conflicts) != 1 {
		t.Fatalf("expected 1 conflict resolved on B, got %+v", resB)
	}

	// Step 6: Device A runs PushPull -> pulls merged LWW winner AND the sync_conflict record!
	resA, err := devA.Client.PushPull(ctx)
	if err != nil {
		t.Fatalf("devA PushPull after resolution: %v", err)
	}
	if resA.PulledCount < 2 {
		t.Fatalf("expected A to pull merged entity + conflict record, got %+v", resA)
	}

	// Verify both devices converged to the EXACT field-level LWW result:
	//   amount_minor = 22000 (B won, later timestamp)
	//   note         = "B后写的备注" (B won, later timestamp)
	//   merchant     = "A改的商户名" (disjoint field from A preserved!)
	finalA, err := devA.App.GetEntry(ctx, created.EntryID)
	if err != nil {
		t.Fatalf("finalA GetEntry: %v", err)
	}
	finalB, err := devB.App.GetEntry(ctx, created.EntryID)
	if err != nil {
		t.Fatalf("finalB GetEntry: %v", err)
	}
	for label, e := range map[string]app.EntrySnapshot{"A": finalA, "B": finalB} {
		if e.AmountMinor != 22000 {
			t.Fatalf("%s amount_minor: got %d, want 22000", label, e.AmountMinor)
		}
		if e.Note == nil || *e.Note != "B后写的备注" {
			t.Fatalf("%s note: got %v, want B后写的备注", label, e.Note)
		}
		if e.MerchantName == nil || *e.MerchantName != "A改的商户名" {
			t.Fatalf("%s merchant_name: got %v, want A改的商户名 (field-level merge!)", label, e.MerchantName)
		}
	}

	// Verify BOTH devices have the exact same conflict record via Conflicts()!
	confsA, err := devA.Client.Conflicts(ctx, 0)
	if err != nil {
		t.Fatalf("devA Conflicts: %v", err)
	}
	confsB, err := devB.Client.Conflicts(ctx, 0)
	if err != nil {
		t.Fatalf("devB Conflicts: %v", err)
	}
	if len(confsA) != 1 || len(confsB) != 1 {
		t.Fatalf("expected 1 conflict on both sides, got A=%d B=%d", len(confsA), len(confsB))
	}
	if confsA[0].ConflictID != confsB[0].ConflictID {
		t.Fatalf("conflict IDs differ: A=%s B=%s", confsA[0].ConflictID, confsB[0].ConflictID)
	}
	if confsB[0].WinnerDeviceID != authB.DeviceID || confsB[0].RemoteDeviceID != authA.DeviceID {
		t.Fatalf("unexpected conflict device attribution: %+v", confsB[0])
	}
	if len(confsB[0].ConflictingFields) != 2 {
		t.Fatalf("expected 2 conflicting fields (amount_minor, note), got %+v", confsB[0].ConflictingFields)
	}

	// Verify audit_events on B contains permission_used="sync.lww" and hash chain is valid!
	auditsB, err := devB.App.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatalf("devB ListAuditEvents: %v", err)
	}
	foundLWW := false
	for _, ae := range auditsB {
		if ae.PermissionUsed == syncclient.PermissionSyncLWW && ae.Action == syncclient.ActionSyncConflictResolve {
			foundLWW = true
			if ae.BeforeHash == "" || ae.AfterHash == "" || ae.BeforeHash == ae.AfterHash {
				t.Fatalf("sync.lww audit must record before_hash and after_hash: %+v", ae)
			}
		}
	}
	if !foundLWW {
		t.Fatalf("expected audit event with permission_used=%q on devB", syncclient.PermissionSyncLWW)
	}
	if repA, err := devA.App.VerifyAuditChain(ctx); err != nil || !repA.Valid {
		t.Fatalf("devA audit chain broken: %+v err=%v", repA, err)
	}
	if repB, err := devB.App.VerifyAuditChain(ctx); err != nil || !repB.Valid {
		t.Fatalf("devB audit chain broken: %+v err=%v", repB, err)
	}
}

// ---- Required Test 4: 断网后恢复，积压的变更全部补推 ----

func TestOfflineBacklogRecoveredOnReconnect(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)

	t0 := time.Date(2026, 11, 25, 13, 0, 0, 0, time.FixedZone("CST", 8*3600))
	devA := newTestDevice(t, srv.URL, "MacBook Air", ":memory:", t0)
	devB := newTestDevice(t, srv.URL, "Mac mini", ":memory:", t0)

	const email = "owner-offline@yunshu.app"
	const password = "amber-glacier-orchid-517!"

	if _, err := devA.Client.RegisterAndLogin(ctx, email, password, "MacBook Air"); err != nil {
		t.Fatalf("devA RegisterAndLogin: %v", err)
	}
	if _, err := devB.Client.Login(ctx, email, password, "Mac mini"); err != nil {
		t.Fatalf("devB Login: %v", err)
	}

	// Disconnect network!
	srv.SetOffline(true)

	// Record offline mutations across multiple attempts; pushes fail cleanly without data loss.
	e1, err := devA.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "off-1",
		AmountMinor:    5600,
		Currency:       "CNY",
		MerchantName:   strPtr("离线早餐"),
	})
	if err != nil {
		t.Fatalf("offline RecordEntry #1: %v", err)
	}
	if _, err := devA.Client.Push(ctx); err == nil {
		t.Fatalf("expected Push to fail while offline")
	}

	// Add two more offline mutations after failed push.
	e2, err := devA.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "off-2",
		AmountMinor:    12800,
		Currency:       "CNY",
		MerchantName:   strPtr("离线午餐"),
	})
	if err != nil {
		t.Fatalf("offline RecordEntry #2: %v", err)
	}
	if _, err := devA.App.EditEntry(ctx, e1.EntryID, app.WriteRequest{
		IdempotencyKey:   "off-3-edit",
		ExpectedRevision: e1.Revision,
		AmountMinor:      6200,
		Note:             strPtr("离线修正金额"),
	}); err != nil {
		t.Fatalf("offline EditEntry #1: %v", err)
	}
	if _, err := devA.Client.PushPull(ctx); err == nil {
		t.Fatalf("expected PushPull to fail while offline")
	}

	// Pending changes must still be visible in Status while offline (zero data loss).
	stOff, err := devA.Client.Status(ctx)
	if err != nil {
		t.Fatalf("offline Status: %v", err)
	}
	if stOff.PendingChanges == 0 {
		t.Fatalf("expected non-zero pending changes while offline, got %+v", stOff)
	}

	// Restore network connectivity -> PushPull automatically flushes ALL backlogged changes!
	srv.SetOffline(false)

	resA, err := devA.Client.PushPull(ctx)
	if err != nil {
		t.Fatalf("reconnect devA PushPull: %v", err)
	}
	if resA.PushedCount < 2 {
		t.Fatalf("expected all offline backlog pushed, got %+v", resA)
	}
	stOn, err := devA.Client.Status(ctx)
	if err != nil {
		t.Fatalf("online Status: %v", err)
	}
	if stOn.PendingChanges != 0 {
		t.Fatalf("expected 0 pending changes after reconnect catch-up, got %+v", stOn)
	}

	// Device B pulls and sees BOTH offline entries with the latest offline edit applied!
	if _, err := devB.Client.PushPull(ctx); err != nil {
		t.Fatalf("devB PushPull: %v", err)
	}
	got1, err := devB.App.GetEntry(ctx, e1.EntryID)
	if err != nil || got1.AmountMinor != 6200 || got1.Note == nil || *got1.Note != "离线修正金额" {
		t.Fatalf("e1 after offline recovery mismatch: %+v err=%v", got1, err)
	}
	got2, err := devB.App.GetEntry(ctx, e2.EntryID)
	if err != nil || got2.AmountMinor != 12800 || got2.MerchantName == nil || *got2.MerchantName != "离线午餐" {
		t.Fatalf("e2 after offline recovery mismatch: %+v err=%v", got2, err)
	}
}

// ---- Required Test 5: 抓包层面的 payload 不含明文金额 ----

func TestWireCaptureContainsNoPlaintextAmounts(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)

	t0 := time.Date(2026, 11, 25, 14, 0, 0, 0, time.FixedZone("CST", 8*3600))
	devA := newTestDevice(t, srv.URL, "MacBook Air", ":memory:", t0)
	devB := newTestDevice(t, srv.URL, "Mac mini", ":memory:", t0)

	const email = "owner-wire@yunshu.app"
	const password = "quartz-cedar-beacon-842!"

	if _, err := devA.Client.RegisterAndLogin(ctx, email, password, "MacBook Air"); err != nil {
		t.Fatalf("RegisterAndLogin: %v", err)
	}
	if _, err := devB.Client.Login(ctx, email, password, "Mac mini"); err != nil {
		t.Fatalf("Login B: %v", err)
	}

	secrets := []string{
		"987654",
		"1234567",
		"绝密烘焙屋-SecretRoast",
		"私人医疗备注-ConfidentialMemo",
	}
	if _, err := devA.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "wire-e1",
		AmountMinor:    987654,
		Currency:       "CNY",
		MerchantName:   strPtr("绝密烘焙屋-SecretRoast"),
		Note:           strPtr("私人医疗备注-ConfidentialMemo"),
	}); err != nil {
		t.Fatalf("RecordEntry #1: %v", err)
	}
	if _, err := devA.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "wire-e2",
		AmountMinor:    1234567,
		Currency:       "CNY",
		MerchantName:   strPtr("绝密烘焙屋-SecretRoast"),
	}); err != nil {
		t.Fatalf("RecordEntry #2: %v", err)
	}

	srv.ResetWires()
	if _, err := devA.Client.PushPull(ctx); err != nil {
		t.Fatalf("devA PushPull: %v", err)
	}
	if _, err := devB.Client.PushPull(ctx); err != nil {
		t.Fatalf("devB PushPull: %v", err)
	}

	wires := srv.Wires()
	pushCount := 0
	pullCount := 0
	for _, w := range wires {
		if !strings.HasPrefix(w.Path, "/v1/sync/") {
			continue
		}
		if w.Path == "/v1/sync/push" {
			pushCount++
		}
		if w.Path == "/v1/sync/pull" {
			pullCount++
		}
		combined := string(w.RequestBody) + "\n" + string(w.ResponseBody)
		for _, secret := range secrets {
			if strings.Contains(combined, secret) {
				t.Fatalf("WIRE LEAK on %s %s: found plaintext %q in payload!", w.Method, w.Path, secret)
			}
		}
		if w.Path == "/v1/sync/push" {
			if !strings.Contains(string(w.RequestBody), `"ciphertext"`) || !strings.Contains(string(w.RequestBody), `"nonce"`) {
				t.Fatalf("expected encrypted ciphertext+nonce in push body: %s", string(w.RequestBody))
			}
		}
	}
	if pushCount == 0 || pullCount == 0 {
		t.Fatalf("expected wire captures for push (%d) and pull (%d)", pushCount, pullCount)
	}
}

// ---- Required Test 6: refresh token 不出现在任何落盘文件里 (+ Keychain 轮换) ----

func TestRefreshTokenNeverPersistedToDisk(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)

	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "yunshu-local.db")
	t0 := time.Date(2026, 11, 25, 15, 0, 0, 0, time.FixedZone("CST", 8*3600))
	dev := newTestDevice(t, srv.URL, "MacBook Air", dbPath, t0)

	const email = "owner-custody@yunshu.app"
	const password = "silver-fjord-compass-319!"

	if _, err := dev.Client.RegisterAndLogin(ctx, email, password, "MacBook Air"); err != nil {
		t.Fatalf("RegisterAndLogin: %v", err)
	}

	// Trigger a real refresh rotation (access cleared -> refreshes from Keychain).
	dev.Client.Custody().ClearAccessToken()
	if err := dev.Client.RefreshSession(ctx); err != nil {
		t.Fatalf("RefreshSession: %v", err)
	}

	// Do local writes + PushPull to ensure SQLite writes & checkpoints run.
	if _, err := dev.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "custody-e1",
		AmountMinor:    7700,
		Currency:       "CNY",
		MerchantName:   strPtr("托管测试"),
	}); err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}
	if _, err := dev.Client.PushPull(ctx); err != nil {
		t.Fatalf("PushPull: %v", err)
	}

	// Collect EVERY access_token and refresh_token ever issued by yunshud from wire logs.
	var issuedSecrets []string
	for _, w := range srv.Wires() {
		if w.Path == "/v1/auth/login" || w.Path == "/v1/auth/refresh" {
			var tokResp struct {
				AccessToken  string `json:"access_token"`
				RefreshToken string `json:"refresh_token"`
			}
			if err := json.Unmarshal(w.ResponseBody, &tokResp); err == nil {
				if tokResp.AccessToken != "" {
					issuedSecrets = append(issuedSecrets, tokResp.AccessToken)
				}
				if tokResp.RefreshToken != "" {
					issuedSecrets = append(issuedSecrets, tokResp.RefreshToken)
				}
			}
		}
	}
	if len(issuedSecrets) < 4 {
		t.Fatalf("expected >=4 issued tokens (login + refresh), got %d", len(issuedSecrets))
	}

	// Also verify SQLite schema has ZERO refresh/access token columns.
	if err := dev.Store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT name, coalesce(sql, '') FROM sqlite_master WHERE type = 'table'`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var name, ddl string
			if err := rows.Scan(&name, &ddl); err != nil {
				return err
			}
			lower := strings.ToLower(ddl)
			if strings.Contains(lower, "refresh_token") || strings.Contains(lower, "access_token") {
				return fmt.Errorf("table %s schema contains forbidden token column: %s", name, ddl)
			}
		}
		return rows.Err()
	}); err != nil {
		t.Fatalf("SQLite schema custody check failed: %v", err)
	}

	// Close DB to flush WAL into main file, then scan EVERY byte of EVERY file in tmpDir.
	if err := dev.Store.Close(); err != nil {
		t.Fatalf("Close store: %v", err)
	}
	filesScanned := 0
	if err := filepath.Walk(tmpDir, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return err
		}
		filesScanned++
		raw, rErr := os.ReadFile(path)
		if rErr != nil {
			return rErr
		}
		for _, secret := range issuedSecrets {
			if bytes.Contains(raw, []byte(secret)) {
				return fmt.Errorf("FORBIDDEN TOKEN LEAK: secret %q found on disk in %s", secret[:12]+"...", path)
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("disk forensic scan failed: %v", err)
	}
	if filesScanned == 0 {
		t.Fatalf("expected at least 1 database file scanned in %s", tmpDir)
	}
}

// ---- Additional Coverage: Remote-Wins LWW & Auto-Refresh Rotation ----

func TestRemoteWinsConflictAndAutoRefreshRotation(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)

	t0 := time.Date(2026, 11, 25, 16, 0, 0, 0, time.FixedZone("CST", 8*3600))
	devA := newTestDevice(t, srv.URL, "MacBook Air", ":memory:", t0)
	devB := newTestDevice(t, srv.URL, "Mac mini", ":memory:", t0)

	const email = "owner-remote-wins@yunshu.app"
	const password = "crimson-meadow-anchor-904!"

	authA, err := devA.Client.RegisterAndLogin(ctx, email, password, "MacBook Air")
	if err != nil {
		t.Fatalf("devA RegisterAndLogin: %v", err)
	}
	if _, err := devB.Client.Login(ctx, email, password, "Mac mini"); err != nil {
		t.Fatalf("devB Login: %v", err)
	}

	created, err := devA.App.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rw-create-1",
		AmountMinor:    5000,
		Currency:       "CNY",
		Note:           strPtr("初始备注"),
	})
	if err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}
	if _, err := devA.Client.PushPull(ctx); err != nil {
		t.Fatalf("devA sync #1: %v", err)
	}
	if _, err := devB.Client.PushPull(ctx); err != nil {
		t.Fatalf("devB sync #1: %v", err)
	}

	// B edits EARLIER (t0+1m), A edits LATER (t0+3m) -> A (remote) must win!
	devB.Clock.Set(t0.Add(1 * time.Minute))
	if _, err := devB.App.EditEntry(ctx, created.EntryID, app.WriteRequest{
		IdempotencyKey:   "rw-edit-b",
		ExpectedRevision: 1,
		AmountMinor:      6600,
		Note:             strPtr("B较早修改"),
	}); err != nil {
		t.Fatalf("devB EditEntry: %v", err)
	}
	devA.Clock.Set(t0.Add(3 * time.Minute))
	if _, err := devA.App.EditEntry(ctx, created.EntryID, app.WriteRequest{
		IdempotencyKey:   "rw-edit-a",
		ExpectedRevision: 1,
		AmountMinor:      9900,
		Note:             strPtr("A更晚修改胜出"),
	}); err != nil {
		t.Fatalf("devA EditEntry: %v", err)
	}

	if _, err := devA.Client.PushPull(ctx); err != nil {
		t.Fatalf("devA push later edit: %v", err)
	}

	// Wipe B's RAM access token to also verify automatic refresh via Keychain during PushPull!
	devB.Client.Custody().ClearAccessToken()
	resB, err := devB.Client.PushPull(ctx)
	if err != nil {
		t.Fatalf("devB PushPull after clearing RAM access token: %v", err)
	}
	if resB.ConflictCount != 1 {
		t.Fatalf("expected 1 conflict on B, got %+v", resB)
	}
	if _, err := devA.Client.PushPull(ctx); err != nil {
		t.Fatalf("devA pull conflict record: %v", err)
	}

	// Both sides must converge to A's later write (9900, "A更晚修改胜出") AND both pull the conflict!
	finalA, _ := devA.App.GetEntry(ctx, created.EntryID)
	finalB, _ := devB.App.GetEntry(ctx, created.EntryID)
	if finalA.AmountMinor != 9900 || finalB.AmountMinor != 9900 || *finalB.Note != "A更晚修改胜出" {
		t.Fatalf("remote-wins LWW mismatch: A=%+v B=%+v", finalA, finalB)
	}
	confsA, _ := devA.Client.Conflicts(ctx, 0)
	confsB, _ := devB.Client.Conflicts(ctx, 0)
	if len(confsA) != 1 || len(confsB) != 1 || confsA[0].ConflictID != confsB[0].ConflictID {
		t.Fatalf("expected both sides to see conflict: A=%d B=%d", len(confsA), len(confsB))
	}
	if confsB[0].WinnerDeviceID != authA.DeviceID {
		t.Fatalf("expected winner %s, got %s", authA.DeviceID, confsB[0].WinnerDeviceID)
	}
}

// ---- D3: Saved Device Name Restored On Every Platform ----

// defaultDeviceNameIn returns the literal that file's build-tagged
// defaultDeviceName() returns. Reading the source exercises the Windows and
// Other defaults on any host and fails here if one drifts from client.go.
func defaultDeviceNameIn(t *testing.T, file string) string {
	t.Helper()
	f, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.SkipObjectResolution)
	if err != nil {
		t.Fatalf("parse %s: %v", file, err)
	}
	for _, decl := range f.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Name.Name != "defaultDeviceName" || len(fn.Body.List) != 1 {
			continue
		}
		if ret, ok := fn.Body.List[0].(*ast.ReturnStmt); ok && len(ret.Results) == 1 {
			if lit, ok := ret.Results[0].(*ast.BasicLit); ok && lit.Kind == token.STRING {
				name, err := strconv.Unquote(lit.Value)
				if err == nil && name != "" {
					return name
				}
			}
		}
	}
	t.Fatalf("%s: defaultDeviceName() must return a single non-empty string literal", file)
	return ""
}

// restartedLoginDeviceName simulates an app restart: it saves saved as the
// device name of an earlier session, builds a new client with configured as
// Config.DeviceName, and returns the device_name sent by Login("") on it.
func restartedLoginDeviceName(t *testing.T, saved, configured string) string {
	t.Helper()
	ctx := context.Background()
	clock := func() time.Time { return time.Date(2026, 11, 29, 9, 0, 0, 0, time.UTC) }
	st, err := store.OpenStore(":memory:")
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	// The first client creates the sync_state row that Login later updates.
	if _, err := syncclient.New(st, syncclient.Config{Keychain: syncclient.NewMemoryKeychain(), Clock: clock}); err != nil {
		t.Fatalf("first syncclient.New: %v", err)
	}
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE sync_state SET device_name = ? WHERE profile_id = 'default'`, saved)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n != 1 {
			return fmt.Errorf("saved device name on %d sync_state rows (%v), want 1", n, err)
		}
		return nil
	}); err != nil {
		t.Fatalf("save device name: %v", err)
	}

	var mu sync.Mutex
	var sent []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			DeviceName string `json:"device_name"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		sent = append(sent, r.URL.Path+" "+body.DeviceName)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"error":{"code":"YUNSHU_TEST_CAPTURED","message":"login captured"}}`)
	}))
	t.Cleanup(srv.Close)

	cli, err := syncclient.New(st, syncclient.Config{
		ServerURL:  srv.URL,
		DeviceName: configured,
		Keychain:   syncclient.NewMemoryKeychain(),
		Clock:      clock,
	})
	if err != nil {
		t.Fatalf("restarted syncclient.New: %v", err)
	}
	if _, err := cli.Login(ctx, "restore@yunshu.app", "unused-password", ""); err == nil {
		t.Fatal("Login against the capturing server must fail")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(sent) != 1 || !strings.HasPrefix(sent[0], "/v1/auth/login ") {
		t.Fatalf("captured requests = %q, want exactly one /v1/auth/login", sent)
	}
	return strings.TrimPrefix(sent[0], "/v1/auth/login ")
}

func TestRestartRestoresSavedDeviceNameOverAnyPlatformDefault(t *testing.T) {
	darwin := defaultDeviceNameIn(t, "custody_darwin.go")
	windows := defaultDeviceNameIn(t, "custody_windows.go")
	other := defaultDeviceNameIn(t, "custody_other.go")
	const saved = "Study ThinkPad"
	const custom = "Living Room Mini"

	cases := []struct {
		name, saved, configured, want string
	}{
		// Production callers leave DeviceName empty, so this case runs the real
		// defaultDeviceName() of the host: darwin locally, ubuntu and windows-go in CI.
		{"unset name falls back to this platform's default", saved, "", saved},
		{"macOS default", saved, darwin, saved},
		{"Windows default", saved, windows, saved},
		{"Other default", saved, other, saved},
		{"configured custom name is kept", saved, custom, custom},
		{"nothing saved keeps the default", "", windows, windows},
		// The server keeps a device's first name for its device_id, so a
		// database moved between platforms keeps the saved name, even a default.
		{"saved default from another platform is restored", windows, darwin, windows},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := restartedLoginDeviceName(t, tc.saved, tc.configured); got != tc.want {
				t.Fatalf("saved %q, configured %q: Login sent device_name %q, want %q", tc.saved, tc.configured, got, tc.want)
			}
		})
	}
}

func seedTestConflict(t *testing.T, st *store.Store, conflictID, status string) {
	t.Helper()
	ctx := context.Background()
	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO sync_conflicts(
				conflict_id, entity_type, entity_id, base_revision, server_revision, resolved_revision,
				local_device_id, remote_device_id, winner_device_id, conflicting_fields_json,
				local_snapshot_json, remote_snapshot_json, merged_snapshot_json,
				audit_id, resolution, status, created_at
			) VALUES (?, 'ledger_entry', 'led_test_1', 1, 2, 3, 'dev_a', 'dev_b', 'dev_b', '[{"field":"note","base_value":"a","local_value":"b","remote_value":"c","winner":"remote","winning_value":"c","losing_value":"b"}]',
				'{"note":"b"}', '{"note":"c"}', '{"note":"c"}', 'aud_seed_1', 'lww', ?, '2026-12-04T02:00:00Z')`,
			conflictID, status,
		)
		return err
	})
	if err != nil {
		t.Fatalf("seedTestConflict(%s): %v", conflictID, err)
	}
}

func TestAcceptAndReopenConflictsPersistAcrossReopen(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "conflicts.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}

	clk := newStepClock(time.Date(2026, 12, 4, 10, 0, 0, 0, time.FixedZone("CST", 8*3600)))
	cli, err := syncclient.New(st, syncclient.Config{
		Keychain: syncclient.NewMemoryKeychain(),
		Clock:    clk.Now,
	})
	if err != nil {
		t.Fatalf("syncclient.New: %v", err)
	}

	seedTestConflict(t, st, "conf_accept_01", "recorded")
	seedTestConflict(t, st, "conf_accept_02", "recorded")

	// Empty slice is a clean no-op.
	if n, err := cli.AcceptConflicts(ctx, nil); err != nil || n != 0 {
		t.Fatalf("AcceptConflicts(nil) = (%d, %v), want (0, nil)", n, err)
	}
	if n, err := cli.AcceptConflicts(ctx, []string{}); err != nil || n != 0 {
		t.Fatalf("AcceptConflicts(empty) = (%d, %v), want (0, nil)", n, err)
	}

	// Accept both conflicts.
	n, err := cli.AcceptConflicts(ctx, []string{"conf_accept_01", "conf_accept_02"})
	if err != nil || n != 2 {
		t.Fatalf("AcceptConflicts = (%d, %v), want (2, nil)", n, err)
	}

	// Verify status and audit_events.
	confs, err := cli.Conflicts(ctx, 0)
	if err != nil || len(confs) != 2 {
		t.Fatalf("Conflicts = (%d, %v), want 2", len(confs), err)
	}
	for _, c := range confs {
		if c.Status != "accepted" {
			t.Fatalf("conflict %s status = %q, want accepted", c.ConflictID, c.Status)
		}
	}

	application := app.New(st, app.WithClock(clk.Now))
	audits, err := application.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	if len(audits) != 1 || audits[0].Action != syncclient.ActionSyncConflictAccept {
		t.Fatalf("unexpected audits after accept: %+v", audits)
	}
	if !strings.HasSuffix(audits[0].OccurredAt, "+08:00") {
		t.Fatalf("expected +08:00 Shanghai occurred_at, got %q", audits[0].OccurredAt)
	}
	if rep, err := application.VerifyAuditChain(ctx); err != nil || !rep.Valid {
		t.Fatalf("VerifyAuditChain failed: %+v, %v", rep, err)
	}

	// Idempotent re-accept writes no duplicate audit event.
	if n, err := cli.AcceptConflicts(ctx, []string{"conf_accept_01"}); err != nil || n != 0 {
		t.Fatalf("idempotent AcceptConflicts = (%d, %v), want (0, nil)", n, err)
	}
	auditsAfterIdem, err := application.ListAuditEvents(ctx, 0)
	if err != nil || len(auditsAfterIdem) != 1 {
		t.Fatalf("expected 1 audit after idempotent accept, got %d (%v)", len(auditsAfterIdem), err)
	}

	// Close and reopen store + client to verify persistence.
	if err := st.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	st2, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatalf("reopen OpenStore: %v", err)
	}
	defer func() { _ = st2.Close() }()

	cli2, err := syncclient.New(st2, syncclient.Config{
		Keychain: syncclient.NewMemoryKeychain(),
		Clock:    clk.Now,
	})
	if err != nil {
		t.Fatalf("reopen syncclient.New: %v", err)
	}
	confs2, err := cli2.Conflicts(ctx, 0)
	if err != nil || len(confs2) != 2 {
		t.Fatalf("reopened Conflicts = (%d, %v), want 2", len(confs2), err)
	}
	for _, c := range confs2 {
		if c.Status != "accepted" {
			t.Fatalf("reopened conflict %s status = %q, want accepted", c.ConflictID, c.Status)
		}
	}

	// Reopen one conflict back to recorded and verify audit + persistence.
	clk.Set(clk.Now().Add(5 * time.Minute))
	reopened, err := cli2.ReopenConflicts(ctx, []string{"conf_accept_01"})
	if err != nil || reopened != 1 {
		t.Fatalf("ReopenConflicts = (%d, %v), want (1, nil)", reopened, err)
	}
	// Idempotent repeat reopen returns (0, nil).
	if n, err := cli2.ReopenConflicts(ctx, []string{"conf_accept_01"}); err != nil || n != 0 {
		t.Fatalf("idempotent ReopenConflicts = (%d, %v), want (0, nil)", n, err)
	}

	confs3, err := cli2.Conflicts(ctx, 0)
	if err != nil {
		t.Fatalf("Conflicts after reopen: %v", err)
	}
	statusByID := map[string]string{}
	for _, c := range confs3 {
		statusByID[c.ConflictID] = c.Status
	}
	if statusByID["conf_accept_01"] != "recorded" || statusByID["conf_accept_02"] != "accepted" {
		t.Fatalf("unexpected statuses after reopen: %+v", statusByID)
	}

	// Cycling recorded -> accepted -> recorded -> accepted must succeed without audit key collisions.
	clk.Set(clk.Now().Add(1 * time.Minute))
	if n, err := cli2.AcceptConflicts(ctx, []string{"conf_accept_01"}); err != nil || n != 1 {
		t.Fatalf("re-accept after reopen = (%d, %v), want (1, nil)", n, err)
	}

	app2 := app.New(st2, app.WithClock(clk.Now))
	audits2, err := app2.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatalf("ListAuditEvents #2: %v", err)
	}
	if len(audits2) != 3 {
		t.Fatalf("expected 3 audit events (accept, reopen, re-accept), got %d", len(audits2))
	}
	if audits2[1].Action != syncclient.ActionSyncConflictReopen || audits2[2].Action != syncclient.ActionSyncConflictAccept {
		t.Fatalf("unexpected audit actions: %+v", audits2)
	}
	if rep, err := app2.VerifyAuditChain(ctx); err != nil || !rep.Valid {
		t.Fatalf("VerifyAuditChain after reopen failed: %+v, %v", rep, err)
	}
}

func TestAcceptAndReopenConflictsEdgeCases(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenStore(":memory:")
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	defer func() { _ = st.Close() }()

	clk := newStepClock(time.Date(2026, 12, 4, 11, 0, 0, 0, time.FixedZone("CST", 8*3600)))
	cli, err := syncclient.New(st, syncclient.Config{
		Keychain: syncclient.NewMemoryKeychain(),
		Clock:    clk.Now,
	})
	if err != nil {
		t.Fatalf("syncclient.New: %v", err)
	}

	seedTestConflict(t, st, "conf_edge_01", "recorded")
	seedTestConflict(t, st, "conf_edge_02", "overridden")

	// Empty slice on ReopenConflicts returns (0, nil).
	if n, err := cli.ReopenConflicts(ctx, []string{}); err != nil || n != 0 {
		t.Fatalf("ReopenConflicts(empty) = (%d, %v), want (0, nil)", n, err)
	}

	// Blank ID is rejected without mutating valid IDs in the same slice.
	if n, err := cli.AcceptConflicts(ctx, []string{"conf_edge_01", "   "}); app.ErrorCode(err) != app.CodeInvalidArgument || n != 0 {
		t.Fatalf("AcceptConflicts(blank) = (%d, %v), want code %s", n, err, app.CodeInvalidArgument)
	}
	if n, err := cli.ReopenConflicts(ctx, []string{""}); app.ErrorCode(err) != app.CodeInvalidArgument || n != 0 {
		t.Fatalf("ReopenConflicts(blank) = (%d, %v), want code %s", n, err, app.CodeInvalidArgument)
	}

	// Unknown conflict ID (alone or mixed with valid ID) rolls back cleanly with CodeNotFound.
	if n, err := cli.AcceptConflicts(ctx, []string{"conf_missing"}); app.ErrorCode(err) != app.CodeNotFound || n != 0 {
		t.Fatalf("AcceptConflicts(missing) = (%d, %v), want code %s", n, err, app.CodeNotFound)
	}
	if n, err := cli.AcceptConflicts(ctx, []string{"conf_edge_01", "conf_missing"}); app.ErrorCode(err) != app.CodeNotFound || n != 0 {
		t.Fatalf("AcceptConflicts(mixed missing) = (%d, %v), want code %s", n, err, app.CodeNotFound)
	}
	if n, err := cli.ReopenConflicts(ctx, []string{"conf_missing"}); app.ErrorCode(err) != app.CodeNotFound || n != 0 {
		t.Fatalf("ReopenConflicts(missing) = (%d, %v), want code %s", n, err, app.CodeNotFound)
	}

	// Overridden conflict cannot be transitioned via AcceptConflicts or ReopenConflicts.
	if n, err := cli.AcceptConflicts(ctx, []string{"conf_edge_02"}); app.ErrorCode(err) != app.CodeInvalidArgument || n != 0 {
		t.Fatalf("AcceptConflicts(overridden) = (%d, %v), want code %s", n, err, app.CodeInvalidArgument)
	}
	if n, err := cli.ReopenConflicts(ctx, []string{"conf_edge_02"}); app.ErrorCode(err) != app.CodeInvalidArgument || n != 0 {
		t.Fatalf("ReopenConflicts(overridden) = (%d, %v), want code %s", n, err, app.CodeInvalidArgument)
	}

	// Verify conf_edge_01 is still recorded and conf_edge_02 is still overridden, and 0 audits written.
	confs, err := cli.Conflicts(ctx, 0)
	if err != nil {
		t.Fatalf("Conflicts: %v", err)
	}
	gotStatus := map[string]string{}
	for _, c := range confs {
		gotStatus[c.ConflictID] = c.Status
	}
	if gotStatus["conf_edge_01"] != "recorded" || gotStatus["conf_edge_02"] != "overridden" {
		t.Fatalf("unexpected statuses after failed edge cases: %+v", gotStatus)
	}

	// Duplicate IDs in a single call are deduplicated cleanly.
	if n, err := cli.AcceptConflicts(ctx, []string{"conf_edge_01", " conf_edge_01 "}); err != nil || n != 1 {
		t.Fatalf("AcceptConflicts(duplicate) = (%d, %v), want (1, nil)", n, err)
	}
}

// ---- v1.3 P2-1 & P2-2 Tests ----

const (
	testKDFMemKiB      uint32 = 4096
	testKDFTime        uint32 = 1
	testKDFParallelism uint8  = 1
)

func TestBatch1EntitiesEndToEndSyncAndNaturalKeyConvergence(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)

	clkA := newStepClock(time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC))
	clkB := newStepClock(time.Date(2026, 12, 4, 10, 0, 5, 0, time.UTC))

	stA, err := store.OpenStore(filepath.Join(t.TempDir(), "batch1_a.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stA.Close() }()

	stB, err := store.OpenStore(filepath.Join(t.TempDir(), "batch1_b.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stB.Close() }()

	cliA, err := syncclient.New(stA, syncclient.Config{
		ServerURL:      srv.URL,
		DeviceName:     "Device-A",
		Keychain:       syncclient.NewMemoryKeychain(),
		Clock:          clkA.Now,
		KDFMemoryKiB:   testKDFMemKiB,
		KDFTime:        testKDFTime,
		KDFParallelism: testKDFParallelism,
	})
	if err != nil {
		t.Fatal(err)
	}
	cliB, err := syncclient.New(stB, syncclient.Config{
		ServerURL:      srv.URL,
		DeviceName:     "Device-B",
		Keychain:       syncclient.NewMemoryKeychain(),
		Clock:          clkB.Now,
		KDFMemoryKiB:   testKDFMemKiB,
		KDFTime:        testKDFTime,
		KDFParallelism: testKDFParallelism,
	})
	if err != nil {
		t.Fatal(err)
	}

	const email = "batch1@yunshu.app"
	const pass = "StrongPass#2026!"
	if _, err := cliA.RegisterAndLogin(ctx, email, pass, "Device-A"); err != nil {
		t.Fatalf("RegisterAndLogin A: %v", err)
	}
	if _, err := cliB.Login(ctx, email, pass, "Device-B"); err != nil {
		t.Fatalf("Login B: %v", err)
	}

	appA := app.New(stA, app.WithClock(clkA.Now))
	appB := app.New(stB, app.WithClock(clkB.Now))

	// Create category & account first on A.
	catRes, err := appA.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "cat-b1-1",
		Name:           "差旅",
		Kind:           "expense",
	})
	if err != nil {
		t.Fatalf("CreateCategory: %v", err)
	}
	acctRes, err := appA.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "acct-b1-1",
		Name:           "招行主卡",
		AccountType:    "bank",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}

	// 1. classification_rule
	if _, err := appA.CreateClassificationRule(ctx, app.ClassificationRuleWriteRequest{
		IdempotencyKey: "rule-b1-1",
		MatcherType:    "merchant_contains",
		MatcherValue:   "高铁",
		CategoryID:     catRes.CategoryID,
		Priority:       intPtr(10),
	}); err != nil {
		t.Fatalf("CreateClassificationRule: %v", err)
	}
	// 2. budget
	if _, err := appA.UpsertBudget(ctx, app.BudgetUpsertRequest{
		Scope:      "category",
		CategoryID: catRes.CategoryID,
		Month:      "2026-12",
		LimitMinor: 500000,
		WarnPct:    80,
	}); err != nil {
		t.Fatalf("UpsertBudget: %v", err)
	}
	// 3. planning_task & 4. planning_subtask
	task, err := appA.CreateTask(ctx, app.PlanningTaskCreateRequest{
		SubjectKind: "standalone",
		Title:       "年度对账",
		Priority:    "high",
	})
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	subtask, err := appA.AddSubtask(ctx, task.TaskID, app.PlanningSubtaskCreateRequest{Title: "核对银行流水"})
	if err != nil {
		t.Fatalf("AddSubtask: %v", err)
	}
	// 5. fx_default_rate & 6. fx_rate_snapshot
	if _, err := appA.UpsertDefaultFXRate(ctx, app.FXDefaultRateUpsertRequest{
		IdempotencyKey: "fx-def-b1-1",
		BaseCurrency:   "USD",
		RateNum:        720,
		RateDen:        100,
	}); err != nil {
		t.Fatalf("UpsertDefaultFXRate: %v", err)
	}
	if _, err := appA.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-snap-b1-1",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "pboc:2026-12-04",
		RateTimestamp:     "2026-12-04T09:30:00+08:00",
		StaleAfterSeconds: 86400,
	}); err != nil {
		t.Fatalf("RecordFXSnapshot: %v", err)
	}
	// 7. entity_appearance & 10. entity_memo (plus concurrent create on B earlier than A on same natural key!)
	if _, err := appB.UpsertEntityAppearance(ctx, app.EntityAppearanceUpsertRequest{
		EntityType: "account",
		EntityID:   acctRes.AccountID,
		IconMode:   "preset",
		IconValue:  "bank:icbc",
		CardStyle:  "classic",
	}); err != nil {
		t.Fatalf("UpsertEntityAppearance B: %v", err)
	}
	if _, err := appB.UpsertEntityMemo(ctx, app.EntityMemoUpsertRequest{
		EntityType:   "account",
		EntityID:     acctRes.AccountID,
		Tags:         []string{"备用"},
		MemoMarkdown: "B 端备忘",
	}); err != nil {
		t.Fatalf("UpsertEntityMemo B: %v", err)
	}
	time.Sleep(2 * time.Millisecond)
	if _, err := appA.UpsertEntityAppearance(ctx, app.EntityAppearanceUpsertRequest{
		EntityType: "account",
		EntityID:   acctRes.AccountID,
		IconMode:   "preset",
		IconValue:  "bank:cmb",
		CardStyle:  "obsidian",
	}); err != nil {
		t.Fatalf("UpsertEntityAppearance A: %v", err)
	}
	if _, err := appA.UpsertEntityMemo(ctx, app.EntityMemoUpsertRequest{
		EntityType:   "account",
		EntityID:     acctRes.AccountID,
		Tags:         []string{"工资卡"},
		Location:     "上海",
		MemoMarkdown: "主账户备忘",
	}); err != nil {
		t.Fatalf("UpsertEntityMemo A: %v", err)
	}
	// 8. account_balance_snapshot & 9. recurring_cashflow
	if err := stA.WithTx(ctx, func(tx *sql.Tx) error {
		if err := store.RecordBalanceSnapshotTx(ctx, tx, store.BalanceSnapshotRecord{
			SnapshotID:        "abs_b1_1",
			AccountID:         acctRes.AccountID,
			AsOf:              "2026-12-04T09:00:00+08:00",
			AsOfEpochMS:       time.Date(2026, 12, 4, 9, 0, 0, 0, time.FixedZone("CST", 8*3600)).UnixMilli(),
			BalanceMinor:      250000,
			Currency:          "CNY",
			SourceRef:         "manual:cmb",
			StaleAfterSeconds: 86400,
			CreatedAt:         "2026-12-04T09:00:00+08:00",
		}); err != nil {
			return err
		}
		return store.UpsertRecurringCashflowTx(ctx, tx, store.RecurringCashflowRecord{
			RecurringID: "rcf_b1_1",
			Kind:        "income",
			Label:       "月薪",
			AmountMinor: 2000000,
			Currency:    "CNY",
			Cadence:     "monthly",
			AnchorDate:  "2026-12-10",
			Status:      "active",
			CreatedAt:   "2026-12-04T09:00:00+08:00",
			UpdatedAt:   "2026-12-04T09:00:00+08:00",
		})
	}); err != nil {
		t.Fatalf("seed cashflow on A: %v", err)
	}

	if _, err := cliA.PushPull(ctx); err != nil {
		t.Fatalf("PushPull A: %v", err)
	}
	if _, err := cliB.PushPull(ctx); err != nil {
		t.Fatalf("PushPull B (must converge natural keys without UNIQUE error): %v", err)
	}

	// Verify all 10 Batch 1 entity types exist on B.
	rulesB, err := appB.ListClassificationRules(ctx, app.ListClassificationRulesQuery{})
	if err != nil || rulesB.Total != 1 || rulesB.Items[0].MatcherValue != "高铁" {
		t.Fatalf("rules on B = (%+v, %v)", rulesB, err)
	}
	budgetsB, err := appB.ListBudgets(ctx)
	if err != nil || len(budgetsB) != 1 || budgetsB[0].LimitMinor != 500000 {
		t.Fatalf("budgets on B = (%+v, %v)", budgetsB, err)
	}
	taskB, err := appB.GetTask(ctx, task.TaskID, false)
	if err != nil || len(taskB.Subtasks) != 1 || taskB.Subtasks[0].SubtaskID != subtask.SubtaskID {
		t.Fatalf("task on B = (%+v, %v)", taskB, err)
	}
	defRatesB, err := appB.ListDefaultFXRates(ctx)
	if err != nil {
		t.Fatalf("fx_default_rates on B err = %v", err)
	}
	var usdRate *model.FXDefaultRate
	for i := range defRatesB {
		if defRatesB[i].BaseCurrency == "USD" {
			usdRate = &defRatesB[i]
			break
		}
	}
	if usdRate == nil || usdRate.RateNum != 720 || usdRate.RateDen != 100 {
		t.Fatalf("USD fx_default_rate on B = %+v (all=%+v)", usdRate, defRatesB)
	}
	snapsB, err := appB.ListFXSnapshots(ctx, "USD", "CNY")
	if err != nil || len(snapsB) != 1 || snapsB[0].RateNum != 725 {
		t.Fatalf("fx_rate_snapshot on B = (%+v, %v)", snapsB, err)
	}
	aprB, err := appB.GetEntityAppearance(ctx, "account", acctRes.AccountID)
	if err != nil || aprB == nil || aprB.IconValue != "bank:cmb" {
		t.Fatalf("entity_appearance on B = (%+v, %v)", aprB, err)
	}
	memoB, err := appB.GetEntityMemo(ctx, "account", acctRes.AccountID)
	if err != nil || memoB == nil || memoB.MemoMarkdown != "主账户备忘" {
		t.Fatalf("entity_memo on B = (%+v, %v)", memoB, err)
	}
	if err := stB.WithReadTx(ctx, func(tx *sql.Tx) error {
		latest, err := store.LatestBalanceSnapshotsTx(ctx, tx, time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC).UnixMilli())
		if err != nil || len(latest) != 1 || latest[0].BalanceMinor != 250000 {
			return fmt.Errorf("balance snapshot on B = %+v, err=%v", latest, err)
		}
		recs, err := store.ListActiveRecurringCashflowsTx(ctx, tx)
		if err != nil || len(recs) != 1 || recs[0].AmountMinor != 2000000 {
			return fmt.Errorf("recurring cashflow on B = %+v, err=%v", recs, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestMixedVersionHydrationAndOutOfOrderFKDeferral(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)

	clk := newStepClock(time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC))
	stA, err := store.OpenStore(filepath.Join(t.TempDir(), "skew_a.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stA.Close() }()
	stB, err := store.OpenStore(filepath.Join(t.TempDir(), "skew_b.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stB.Close() }()

	cliA, err := syncclient.New(stA, syncclient.Config{
		ServerURL: srv.URL, Keychain: syncclient.NewMemoryKeychain(), Clock: clk.Now,
		KDFMemoryKiB: testKDFMemKiB, KDFTime: testKDFTime, KDFParallelism: testKDFParallelism,
	})
	if err != nil {
		t.Fatal(err)
	}
	cliB, err := syncclient.New(stB, syncclient.Config{
		ServerURL: srv.URL, Keychain: syncclient.NewMemoryKeychain(), Clock: clk.Now,
		KDFMemoryKiB: testKDFMemKiB, KDFTime: testKDFTime, KDFParallelism: testKDFParallelism,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cliA.RegisterAndLogin(ctx, "skew@yunshu.app", "StrongPass#2026!", "A"); err != nil {
		t.Fatal(err)
	}
	if _, err := cliB.Login(ctx, "skew@yunshu.app", "StrongPass#2026!", "B"); err != nil {
		t.Fatal(err)
	}

	// 1. Seed a future unknown entity and an out-of-order planning_subtask in A's changelog
	//    (without pushing parent planning_task yet).
	if err := stA.WithTx(ctx, func(tx *sql.Tx) error {
		aud, err := (&app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
			ActorID: "owner", ActorType: "user", Entrypoint: "cli",
			Action: "future.create", PermissionUsed: "C",
			ResourceRefs: []string{"fut_1"}, AfterHash: "sha256:fut",
			OccurredAt: clk.Now().Format(time.RFC3339Nano),
		})
		if err != nil {
			return err
		}
		if _, err := tx.Exec(`
			INSERT INTO changelog(change_id, entity_type, entity_id, op, revision, payload_json, audit_id, idempotency_key, actor_id, entrypoint, occurred_at)
			VALUES('chg_fut_1', 'future_v99_widget', 'fut_1', 'create', 1, '{"after":{"widget":"x"}}', ?, 'k_fut_1', 'owner', 'cli', ?)`,
			aud.AuditID, clk.Now().Format(time.RFC3339Nano),
		); err != nil {
			return err
		}
		subSnap := `{"after":{"subtask_id":"subt_ooo_1","task_id":"tsk_ooo_1","title":"先到子任务","done":false,"status":"active","sort_order":0,"created_at":"2026-12-04T12:00:00Z","updated_at":"2026-12-04T12:00:00Z"}}`
		_, err = tx.Exec(`
			INSERT INTO changelog(change_id, entity_type, entity_id, op, revision, payload_json, audit_id, idempotency_key, actor_id, entrypoint, occurred_at)
			VALUES('chg_sub_ooo', 'planning_subtask', 'subt_ooo_1', 'create', 1, ?, ?, 'k_sub_ooo', 'owner', 'cli', ?)`,
			subSnap, aud.AuditID, clk.Now().Format(time.RFC3339Nano),
		)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := cliA.Push(ctx); err != nil {
		t.Fatalf("Push A: %v", err)
	}
	if _, err := cliB.Pull(ctx); err != nil {
		t.Fatalf("Pull B with unknown + FK-deferred entities: %v", err)
	}

	// Both entities must have hydrated_at IS NULL on B.
	var futHydrated, subHydrated sql.NullString
	if err := stB.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRow(`SELECT hydrated_at FROM sync_entity_state WHERE entity_type='future_v99_widget' AND entity_id='fut_1'`).Scan(&futHydrated); err != nil {
			return err
		}
		return tx.QueryRow(`SELECT hydrated_at FROM sync_entity_state WHERE entity_type='planning_subtask' AND entity_id='subt_ooo_1'`).Scan(&subHydrated)
	}); err != nil {
		t.Fatal(err)
	}
	if futHydrated.Valid || subHydrated.Valid {
		t.Fatalf("expected hydrated_at IS NULL for deferred entities, got fut=%v sub=%v", futHydrated, subHydrated)
	}

	// Now create parent planning_task on B (simulating upgrade/parent arrival) and call RehydrateDeferredEntities.
	if err := stB.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`
			INSERT INTO planning_tasks(task_id, subject_kind, subject_id, title, notes, priority, starred, done, status, sort_order, created_at, updated_at)
			VALUES('tsk_ooo_1', 'standalone', '', '父任务', '', 'normal', 0, 0, 'active', 0, '2026-12-04T12:00:00Z', '2026-12-04T12:00:00Z')`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	n, err := cliB.RehydrateDeferredEntities(ctx)
	if err != nil || n != 1 {
		t.Fatalf("RehydrateDeferredEntities = (%d, %v), want (1, nil)", n, err)
	}
	if err := stB.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRow(`SELECT hydrated_at FROM sync_entity_state WHERE entity_type='planning_subtask' AND entity_id='subt_ooo_1'`).Scan(&subHydrated); err != nil {
			return err
		}
		var title string
		if err := tx.QueryRow(`SELECT title FROM planning_subtasks WHERE subtask_id='subt_ooo_1'`).Scan(&title); err != nil {
			return err
		}
		if title != "先到子任务" {
			return fmt.Errorf("unexpected subtask title %q", title)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if !subHydrated.Valid || subHydrated.String == "" {
		t.Fatalf("expected hydrated_at stamped after rehydration")
	}
}

func TestMultiProfileKeychainAndSyncStateIsolation(t *testing.T) {
	ctx := context.Background()
	kc := syncclient.NewMemoryKeychain()
	clk := newStepClock(time.Date(2026, 12, 4, 13, 0, 0, 0, time.UTC))

	stDef, err := store.OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stDef.Close() }()
	stWork, err := store.OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stWork.Close() }()

	cliDef, err := syncclient.New(stDef, syncclient.Config{ProfileID: "default", Keychain: kc, Clock: clk.Now})
	if err != nil {
		t.Fatal(err)
	}
	cliWork, err := syncclient.New(stWork, syncclient.Config{ProfileID: "prf_work", Keychain: kc, Clock: clk.Now})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := cliDef.Custody().StoreSession("usr_shared", "dev_1", "at_def", clk.Now().Add(time.Hour), "rt_default_secret"); err != nil {
		t.Fatal(err)
	}
	if _, err := cliWork.Custody().StoreSession("usr_shared", "dev_1", "at_work", clk.Now().Add(time.Hour), "rt_work_secret"); err != nil {
		t.Fatal(err)
	}

	rtDef, err := cliDef.Custody().LoadRefreshToken()
	if err != nil || rtDef != "rt_default_secret" {
		t.Fatalf("default refresh token = (%q, %v)", rtDef, err)
	}
	rtWork, err := cliWork.Custody().LoadRefreshToken()
	if err != nil || rtWork != "rt_work_secret" {
		t.Fatalf("work refresh token = (%q, %v)", rtWork, err)
	}

	// Clearing work profile credential must NOT affect default profile credential.
	if err := cliWork.Custody().ClearAll(); err != nil {
		t.Fatal(err)
	}
	if _, err := cliWork.Custody().LoadRefreshToken(); !errors.Is(err, syncclient.ErrKeychainItemNotFound) {
		t.Fatalf("expected work token cleared, got %v", err)
	}
	if rtDef2, err := cliDef.Custody().LoadRefreshToken(); err != nil || rtDef2 != "rt_default_secret" {
		t.Fatalf("default refresh token was contaminated: (%q, %v)", rtDef2, err)
	}

	// Verify sync_state.profile_id isolation.
	var pidWork string
	if err := stWork.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT profile_id FROM sync_state`).Scan(&pidWork)
	}); err != nil || pidWork != "prf_work" {
		t.Fatalf("work sync_state.profile_id = %q, err=%v", pidWork, err)
	}
}

func TestOverrideConflictFieldsConvergesAndValidates(t *testing.T) {
	ctx := context.Background()
	srv := startRealSyncServer(t)
	clk := newStepClock(time.Date(2026, 12, 4, 14, 0, 0, 0, time.UTC))

	stA, err := store.OpenStore(filepath.Join(t.TempDir(), "ovr_a.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stA.Close() }()
	stB, err := store.OpenStore(filepath.Join(t.TempDir(), "ovr_b.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stB.Close() }()

	cliA, err := syncclient.New(stA, syncclient.Config{
		ServerURL: srv.URL, Keychain: syncclient.NewMemoryKeychain(), Clock: clk.Now,
		KDFMemoryKiB: testKDFMemKiB, KDFTime: testKDFTime, KDFParallelism: testKDFParallelism,
	})
	if err != nil {
		t.Fatal(err)
	}
	cliB, err := syncclient.New(stB, syncclient.Config{
		ServerURL: srv.URL, Keychain: syncclient.NewMemoryKeychain(), Clock: clk.Now,
		KDFMemoryKiB: testKDFMemKiB, KDFTime: testKDFTime, KDFParallelism: testKDFParallelism,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cliA.RegisterAndLogin(ctx, "ovr@yunshu.app", "StrongPass#2026!", "A"); err != nil {
		t.Fatal(err)
	}
	if _, err := cliB.Login(ctx, "ovr@yunshu.app", "StrongPass#2026!", "B"); err != nil {
		t.Fatal(err)
	}

	appA := app.New(stA, app.WithClock(clk.Now))
	appB := app.New(stB, app.WithClock(clk.Now))

	created, err := appA.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "ovr-base-1",
		AmountMinor:    1000,
		Currency:       "CNY",
		MerchantName:   strPtr("BaseCoffee"),
		Note:           strPtr("base note"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cliA.PushPull(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := cliB.PushPull(ctx); err != nil {
		t.Fatal(err)
	}

	// Concurrent edits on same note field (B later -> LWW picks B's note).
	clk.Set(clk.Now().Add(10 * time.Second))
	if _, err := appA.EditEntry(ctx, created.EntryID, app.WriteRequest{
		IdempotencyKey:   "ovr-edit-a",
		ExpectedRevision: 1,
		Note:             strPtr("A-preferred-note"),
	}); err != nil {
		t.Fatal(err)
	}
	clk.Set(clk.Now().Add(20 * time.Second))
	if _, err := appB.EditEntry(ctx, created.EntryID, app.WriteRequest{
		IdempotencyKey:   "ovr-edit-b",
		ExpectedRevision: 1,
		Note:             strPtr("B-winning-note"),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := cliB.PushPull(ctx); err != nil {
		t.Fatal(err)
	}
	resA, err := cliA.PushPull(ctx)
	if err != nil || len(resA.Conflicts) != 1 {
		t.Fatalf("PushPull A conflict = (%+v, %v)", resA, err)
	}
	confID := resA.Conflicts[0].ConflictID

	// Validation errors.
	if _, err := cliA.OverrideConflictFields(ctx, "conf_missing", []syncclient.ConflictFieldChoice{{Field: "note", Side: "local"}}); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("expected CodeNotFound, got %v", err)
	}
	if _, err := cliA.OverrideConflictFields(ctx, confID, []syncclient.ConflictFieldChoice{{Field: "note", Side: "bogus"}}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument for invalid side, got %v", err)
	}
	if _, err := cliA.OverrideConflictFields(ctx, confID, []syncclient.ConflictFieldChoice{{Field: "entry_id", Side: "local"}}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument for immutable field, got %v", err)
	}

	// Override note back to local ("A-preferred-note").
	ovrRes, err := cliA.OverrideConflictFields(ctx, confID, []syncclient.ConflictFieldChoice{{Field: "note", Side: "local"}})
	if err != nil || ovrRes.Status != "overridden" || ovrRes.AuditID == "" {
		t.Fatalf("OverrideConflictFields = (%+v, %v)", ovrRes, err)
	}

	// Push A -> Pull B so B converges to overridden value and entry still exists.
	if _, err := cliA.PushPull(ctx); err != nil {
		t.Fatalf("PushPull A after override: %v", err)
	}
	if _, err := cliB.PushPull(ctx); err != nil {
		t.Fatalf("PushPull B after override: %v", err)
	}
	entryB, err := appB.GetEntry(ctx, created.EntryID)
	if err != nil || entryB.Note == nil || *entryB.Note != "A-preferred-note" {
		t.Fatalf("entry on B after override = (%+v, %v)", entryB, err)
	}
}

func TestHubDeviceAndSessionManagement(t *testing.T) {
	ctx := context.Background()
	clk := newStepClock(time.Date(2026, 12, 4, 15, 0, 0, 0, time.UTC))

	type devState struct {
		ID       string
		Name     string
		Platform string
		Status   string
	}
	type sessState struct {
		ID       string
		DeviceID string
		Status   string
	}
	var mu sync.Mutex
	devices := []devState{
		{ID: "dev_a", Name: "Mac-A", Platform: "macos", Status: "active"},
		{ID: "dev_b", Name: "Mac-B", Platform: "windows", Status: "active"},
	}
	sessions := []sessState{
		{ID: "ses_a", DeviceID: "dev_a", Status: "active"},
		{ID: "ses_b", DeviceID: "dev_b", Status: "active"},
	}

	hubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		defer mu.Unlock()
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/devices":
			out := make([]map[string]any, 0, len(devices))
			for _, d := range devices {
				out = append(out, map[string]any{
					"device_id":       d.ID,
					"device_name":     d.Name,
					"device_platform": d.Platform,
					"status":          d.Status,
					"created_at":      "2026-12-04T15:00:00Z",
					"last_seen_at":    "2026-12-04T15:01:00Z",
				})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"devices": out})
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/v1/devices/") && strings.HasSuffix(r.URL.Path, "/revoke"):
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/devices/"), "/revoke")
			found := false
			for i := range devices {
				if devices[i].ID == id {
					devices[i].Status = "revoked"
					found = true
				}
			}
			if !found {
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"error":{"code":"YUNSHU_NOT_FOUND","message":"device not found"}}`))
				return
			}
			_, _ = w.Write([]byte(`{"ok":true}`))
		case r.Method == http.MethodGet && r.URL.Path == "/v1/auth/sessions":
			out := make([]map[string]any, 0, len(sessions))
			for _, s := range sessions {
				out = append(out, map[string]any{
					"session_id":         s.ID,
					"device_id":          s.DeviceID,
					"status":             s.Status,
					"created_at":         "2026-12-04T15:00:00Z",
					"access_expires_at":  "2026-12-04T15:15:00Z",
					"refresh_expires_at": "2027-01-03T15:00:00Z",
				})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"sessions": out})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/auth/sessions/revoke":
			var req struct {
				SessionID string `json:"session_id"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			found := false
			for i := range sessions {
				if sessions[i].ID == req.SessionID {
					sessions[i].Status = "revoked"
					found = true
				}
			}
			if !found {
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"error":{"code":"YUNSHU_NOT_FOUND","message":"session not found"}}`))
				return
			}
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer hubSrv.Close()

	stA, err := store.OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stA.Close() }()

	cliA, err := syncclient.New(stA, syncclient.Config{
		ServerURL: hubSrv.URL, Keychain: syncclient.NewMemoryKeychain(), Clock: clk.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cliA.Custody().StoreSession("usr_1", "dev_a", "yat_a", clk.Now().Add(time.Hour), "yrt_a"); err != nil {
		t.Fatal(err)
	}

	devs, err := cliA.ListDevices(ctx)
	if err != nil || len(devs) != 2 || devs[0].Platform != "macos" || devs[1].Platform != "windows" {
		t.Fatalf("ListDevices = (%+v, %v), want 2 with mapped platforms", devs, err)
	}
	sessList, err := cliA.ListSessions(ctx)
	if err != nil || len(sessList) != 2 || sessList[0].ExpiresAt == "" {
		t.Fatalf("ListSessions = (%+v, %v), want 2 with ExpiresAt", sessList, err)
	}
	if err := cliA.RevokeSession(ctx, "ses_b"); err != nil {
		t.Fatalf("RevokeSession B: %v", err)
	}
	if err := cliA.RevokeDevice(ctx, "dev_b"); err != nil {
		t.Fatalf("RevokeDevice B: %v", err)
	}
	devsAfter, err := cliA.ListDevices(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range devsAfter {
		if d.DeviceID == "dev_b" && d.Status != "revoked" {
			t.Fatalf("expected device B revoked, got %+v", d)
		}
	}
	sessAfter, err := cliA.ListSessions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range sessAfter {
		if s.SessionID == "ses_b" && s.Status != "revoked" {
			t.Fatalf("expected session B revoked, got %+v", s)
		}
	}
	if err := cliA.RevokeDevice(ctx, "../bad"); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument for bad device_id, got %v", err)
	}
	if err := cliA.RevokeSession(ctx, "   "); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument for blank session_id, got %v", err)
	}
}

func intPtr(v int) *int { return &v }

func TestNaturalKeyConcurrentConvergenceAppearanceMemoAndBudget(t *testing.T) {
	ctx := context.Background()

	newPair := func(t *testing.T, email string) (*store.Store, *store.Store, *syncclient.Client, *syncclient.Client, *stepClock, *stepClock) {
		t.Helper()
		srv := startRealSyncServer(t)
		clkA := newStepClock(time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC))
		clkB := newStepClock(time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC))

		stA, err := store.OpenStore(filepath.Join(t.TempDir(), "nat_a.db"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = stA.Close() })
		stB, err := store.OpenStore(filepath.Join(t.TempDir(), "nat_b.db"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = stB.Close() })

		cliA, err := syncclient.New(stA, syncclient.Config{
			ServerURL: srv.URL, DeviceName: "A", Keychain: syncclient.NewMemoryKeychain(), Clock: clkA.Now,
			KDFMemoryKiB: testKDFMemKiB, KDFTime: testKDFTime, KDFParallelism: testKDFParallelism,
		})
		if err != nil {
			t.Fatal(err)
		}
		cliB, err := syncclient.New(stB, syncclient.Config{
			ServerURL: srv.URL, DeviceName: "B", Keychain: syncclient.NewMemoryKeychain(), Clock: clkB.Now,
			KDFMemoryKiB: testKDFMemKiB, KDFTime: testKDFTime, KDFParallelism: testKDFParallelism,
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := cliA.RegisterAndLogin(ctx, email, "StrongPass#2026!", "A"); err != nil {
			t.Fatal(err)
		}
		if _, err := cliB.Login(ctx, email, "StrongPass#2026!", "B"); err != nil {
			t.Fatal(err)
		}
		return stA, stB, cliA, cliB, clkA, clkB
	}

	t.Run("entity_appearance_A_newer_then_B_newer", func(t *testing.T) {
		stA, stB, cliA, cliB, clkA, clkB := newPair(t, "nat-apr@yunshu.app")
		appA := app.New(stA, app.WithClock(clkA.Now))
		appB := app.New(stB, app.WithClock(clkB.Now))

		// Case 1: B older (t=10:00:01), A newer (t=10:00:02); A pushes first -> B pushes/pulls -> A pushes/pulls.
		clkB.Set(time.Date(2026, 12, 4, 10, 0, 1, 0, time.UTC))
		aprB1, err := appB.UpsertEntityAppearance(ctx, app.EntityAppearanceUpsertRequest{
			EntityType: "account", EntityID: "acct_nat_1", IconMode: "preset", IconValue: "bank:icbc", CardStyle: "classic",
		})
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Millisecond)
		clkA.Set(time.Date(2026, 12, 4, 10, 0, 2, 0, time.UTC))
		aprA1, err := appA.UpsertEntityAppearance(ctx, app.EntityAppearanceUpsertRequest{
			EntityType: "account", EntityID: "acct_nat_1", IconMode: "preset", IconValue: "bank:cmb", CardStyle: "obsidian",
		})
		if err != nil {
			t.Fatal(err)
		}

		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatalf("A.PushPull #1: %v", err)
		}
		if _, err := cliB.PushPull(ctx); err != nil {
			t.Fatalf("B.PushPull #1: %v", err)
		}
		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatalf("A.PushPull #2: %v", err)
		}

		gotA, err := appA.GetEntityAppearance(ctx, "account", "acct_nat_1")
		if err != nil || gotA == nil {
			t.Fatalf("appA.GetEntityAppearance: (%+v, %v)", gotA, err)
		}
		gotB, err := appB.GetEntityAppearance(ctx, "account", "acct_nat_1")
		if err != nil || gotB == nil {
			t.Fatalf("appB.GetEntityAppearance: (%+v, %v)", gotB, err)
		}
		if gotA.IconValue != "bank:cmb" || gotB.IconValue != "bank:cmb" ||
			gotA.AppearanceID != aprA1.AppearanceID || gotB.AppearanceID != aprA1.AppearanceID {
			t.Fatalf("split-brain on appearance (A newer): A=%+v B=%+v (want %s bank:cmb, B was %s)", gotA, gotB, aprA1.AppearanceID, aprB1.AppearanceID)
		}

		// Subsequent edit on B reuses winning PK apr_A and converges cleanly to A.
		time.Sleep(2 * time.Millisecond)
		clkB.Set(time.Date(2026, 12, 4, 10, 0, 3, 0, time.UTC))
		if _, err := appB.UpsertEntityAppearance(ctx, app.EntityAppearanceUpsertRequest{
			EntityType: "account", EntityID: "acct_nat_1", IconMode: "preset", IconValue: "bank:boc", CardStyle: "emerald",
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := cliB.PushPull(ctx); err != nil {
			t.Fatalf("B.PushPull followup: %v", err)
		}
		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatalf("A.PushPull followup: %v", err)
		}
		gotA2, _ := appA.GetEntityAppearance(ctx, "account", "acct_nat_1")
		gotB2, _ := appB.GetEntityAppearance(ctx, "account", "acct_nat_1")
		if gotA2 == nil || gotB2 == nil || gotA2.IconValue != "bank:boc" || gotB2.IconValue != "bank:boc" || gotA2.AppearanceID != gotB2.AppearanceID {
			t.Fatalf("followup edit did not converge: A=%+v B=%+v", gotA2, gotB2)
		}

		// Case 2 (reverse ordering): A older (t=10:01:01), B newer (t=10:01:02), A pushes first -> B pushes/pulls -> A pulls.
		clkA.Set(time.Date(2026, 12, 4, 10, 1, 1, 0, time.UTC))
		if _, err := appA.UpsertEntityAppearance(ctx, app.EntityAppearanceUpsertRequest{
			EntityType: "account", EntityID: "acct_nat_2", IconMode: "preset", IconValue: "bank:cmb",
		}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Millisecond)
		clkB.Set(time.Date(2026, 12, 4, 10, 1, 2, 0, time.UTC))
		aprB2, err := appB.UpsertEntityAppearance(ctx, app.EntityAppearanceUpsertRequest{
			EntityType: "account", EntityID: "acct_nat_2", IconMode: "preset", IconValue: "bank:icbc",
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliB.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliA.Pull(ctx); err != nil {
			t.Fatal(err)
		}
		revA, _ := appA.GetEntityAppearance(ctx, "account", "acct_nat_2")
		revB, _ := appB.GetEntityAppearance(ctx, "account", "acct_nat_2")
		if revA == nil || revB == nil || revA.IconValue != "bank:icbc" || revB.IconValue != "bank:icbc" ||
			revA.AppearanceID != aprB2.AppearanceID || revB.AppearanceID != aprB2.AppearanceID {
			t.Fatalf("reverse ordering failed (B newer): A=%+v B=%+v", revA, revB)
		}
	})

	t.Run("entity_memo_A_newer_then_B_newer", func(t *testing.T) {
		stA, stB, cliA, cliB, clkA, clkB := newPair(t, "nat-memo@yunshu.app")
		appA := app.New(stA, app.WithClock(clkA.Now))
		appB := app.New(stB, app.WithClock(clkB.Now))

		// Case 1: B older (t=10:00:01), A newer (t=10:00:02)
		clkB.Set(time.Date(2026, 12, 4, 10, 0, 1, 0, time.UTC))
		if _, err := appB.UpsertEntityMemo(ctx, app.EntityMemoUpsertRequest{
			EntityType: "account", EntityID: "acct_memo_1", Tags: []string{"old"}, MemoMarkdown: "B-old-memo",
		}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Millisecond)
		clkA.Set(time.Date(2026, 12, 4, 10, 0, 2, 0, time.UTC))
		memA1, err := appA.UpsertEntityMemo(ctx, app.EntityMemoUpsertRequest{
			EntityType: "account", EntityID: "acct_memo_1", Tags: []string{"new"}, MemoMarkdown: "A-new-memo",
		})
		if err != nil {
			t.Fatal(err)
		}

		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliB.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatal(err)
		}

		gotA, err := appA.GetEntityMemo(ctx, "account", "acct_memo_1")
		if err != nil || gotA == nil {
			t.Fatalf("appA.GetEntityMemo: (%+v, %v)", gotA, err)
		}
		gotB, err := appB.GetEntityMemo(ctx, "account", "acct_memo_1")
		if err != nil || gotB == nil {
			t.Fatalf("appB.GetEntityMemo: (%+v, %v)", gotB, err)
		}
		if gotA.MemoMarkdown != "A-new-memo" || gotB.MemoMarkdown != "A-new-memo" ||
			gotA.MemoID != memA1.MemoID || gotB.MemoID != memA1.MemoID {
			t.Fatalf("split-brain on memo (A newer): A=%+v B=%+v", gotA, gotB)
		}

		// Case 2 (reverse ordering): A older (t=10:01:01), B newer (t=10:01:02)
		clkA.Set(time.Date(2026, 12, 4, 10, 1, 1, 0, time.UTC))
		if _, err := appA.UpsertEntityMemo(ctx, app.EntityMemoUpsertRequest{
			EntityType: "account", EntityID: "acct_memo_2", MemoMarkdown: "A-old-memo",
		}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Millisecond)
		clkB.Set(time.Date(2026, 12, 4, 10, 1, 2, 0, time.UTC))
		memB2, err := appB.UpsertEntityMemo(ctx, app.EntityMemoUpsertRequest{
			EntityType: "account", EntityID: "acct_memo_2", MemoMarkdown: "B-new-memo",
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliB.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliA.Pull(ctx); err != nil {
			t.Fatal(err)
		}
		revA, _ := appA.GetEntityMemo(ctx, "account", "acct_memo_2")
		revB, _ := appB.GetEntityMemo(ctx, "account", "acct_memo_2")
		if revA == nil || revB == nil || revA.MemoMarkdown != "B-new-memo" || revB.MemoMarkdown != "B-new-memo" ||
			revA.MemoID != memB2.MemoID || revB.MemoID != memB2.MemoID {
			t.Fatalf("reverse ordering failed on memo (B newer): A=%+v B=%+v", revA, revB)
		}
	})

	t.Run("budget_A_newer_then_B_newer", func(t *testing.T) {
		stA, stB, cliA, cliB, clkA, clkB := newPair(t, "nat-bdg@yunshu.app")
		appA := app.New(stA, app.WithClock(clkA.Now))
		appB := app.New(stB, app.WithClock(clkB.Now))

		// Case 1: B older (t=10:00:01), A newer (t=10:00:02) on overall 2026-12 budget
		clkB.Set(time.Date(2026, 12, 4, 10, 0, 1, 0, time.UTC))
		if _, err := appB.UpsertBudget(ctx, app.BudgetUpsertRequest{
			Scope: "overall", Month: "2026-12", LimitMinor: 100000, WarnPct: 70,
		}); err != nil {
			t.Fatal(err)
		}
		clkA.Set(time.Date(2026, 12, 4, 10, 0, 2, 0, time.UTC))
		bdgA1, err := appA.UpsertBudget(ctx, app.BudgetUpsertRequest{
			Scope: "overall", Month: "2026-12", LimitMinor: 250000, WarnPct: 85,
		})
		if err != nil {
			t.Fatal(err)
		}

		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliB.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatal(err)
		}

		listA, err := appA.ListBudgets(ctx)
		if err != nil || len(listA) != 1 {
			t.Fatalf("listA = (%+v, %v)", listA, err)
		}
		listB, err := appB.ListBudgets(ctx)
		if err != nil || len(listB) != 1 {
			t.Fatalf("listB = (%+v, %v)", listB, err)
		}
		if listA[0].LimitMinor != 250000 || listB[0].LimitMinor != 250000 ||
			listA[0].BudgetID != bdgA1.BudgetID || listB[0].BudgetID != bdgA1.BudgetID {
			t.Fatalf("split-brain on budget (A newer): A=%+v B=%+v", listA[0], listB[0])
		}

		// Case 2 (reverse ordering): A older (t=10:01:01), B newer (t=10:01:02) on overall 2026-11 budget
		clkA.Set(time.Date(2026, 12, 4, 10, 1, 1, 0, time.UTC))
		if _, err := appA.UpsertBudget(ctx, app.BudgetUpsertRequest{
			Scope: "overall", Month: "2026-11", LimitMinor: 120000, WarnPct: 75,
		}); err != nil {
			t.Fatal(err)
		}
		clkB.Set(time.Date(2026, 12, 4, 10, 1, 2, 0, time.UTC))
		bdgB2, err := appB.UpsertBudget(ctx, app.BudgetUpsertRequest{
			Scope: "overall", Month: "2026-11", LimitMinor: 320000, WarnPct: 90,
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := cliA.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliB.PushPull(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := cliA.Pull(ctx); err != nil {
			t.Fatal(err)
		}
		listA2, _ := appA.ListBudgets(ctx)
		listB2, _ := appB.ListBudgets(ctx)
		findMonth := func(items []app.BudgetItem, month string) *app.BudgetItem {
			for i := range items {
				if items[i].Month == month {
					return &items[i]
				}
			}
			return nil
		}
		bA := findMonth(listA2, "2026-11")
		bB := findMonth(listB2, "2026-11")
		if bA == nil || bB == nil || bA.LimitMinor != 320000 || bB.LimitMinor != 320000 ||
			bA.BudgetID != bdgB2.BudgetID || bB.BudgetID != bdgB2.BudgetID {
			t.Fatalf("reverse ordering failed on budget (B newer): A=%+v B=%+v", bA, bB)
		}
	})
}
