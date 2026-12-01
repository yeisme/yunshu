package e2e_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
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
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"yunshu/internal/app"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
)

var (
	buildServerOnce sync.Once
	serverBinPath   string
	serverBuildErr  error
)

func repoRoot(t *testing.T) string {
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
	t.Fatalf("repo root not found from %s", file)
	return ""
}

func yunshudBinary(t *testing.T) string {
	t.Helper()
	buildServerOnce.Do(func() {
		root := repoRoot(t)
		tmpDir, err := os.MkdirTemp("", "yunshud-e2e-*")
		if err != nil {
			serverBuildErr = err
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
		cmd.Dir = filepath.Join(root, "server")
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
		if out, err := cmd.CombinedOutput(); err != nil {
			serverBuildErr = fmt.Errorf("build yunshud: %w\n%s", err, string(out))
			return
		}
		serverBinPath = bin
	})
	if serverBuildErr != nil {
		t.Fatalf("%v", serverBuildErr)
	}
	return serverBinPath
}

type capturedHTTP struct {
	Method       string
	Path         string
	Status       int
	RequestBody  []byte
	ResponseBody []byte
}

type inMemoryServer struct {
	URL     string
	dbPath  string
	ts      *httptest.Server
	offline atomic.Bool
	mu      sync.Mutex
	logs    []capturedHTTP
}

func (s *inMemoryServer) SetOffline(v bool) { s.offline.Store(v) }

func (s *inMemoryServer) Logs() []capturedHTTP {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]capturedHTTP, len(s.logs))
	copy(out, s.logs)
	return out
}

func (s *inMemoryServer) ResetLogs() {
	s.mu.Lock()
	s.logs = nil
	s.mu.Unlock()
}

type captureWriter struct {
	http.ResponseWriter
	status int
	buf    bytes.Buffer
}

func (cw *captureWriter) WriteHeader(code int) {
	cw.status = code
	cw.ResponseWriter.WriteHeader(code)
}

func (cw *captureWriter) Write(p []byte) (int, error) {
	cw.buf.Write(p)
	return cw.ResponseWriter.Write(p)
}

// lockedBuffer synchronizes concurrent stdout/stderr writes from exec.Cmd
// pipe-copying goroutines with test reads and resets.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (b *lockedBuffer) Reset() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.Reset()
}

func launchTestServer(t *testing.T) *inMemoryServer {
	t.Helper()
	bin := yunshudBinary(t)

	var (
		target *url.URL
		proc   *exec.Cmd
		outBuf lockedBuffer
		dbPath string
	)
	for attempt := 0; attempt < 3; attempt++ {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatalf("listen: %v", err)
		}
		addr := ln.Addr().String()
		_ = ln.Close()

		outBuf.Reset()
		dbPath = filepath.Join(t.TempDir(), "yunshud.db")
		cmd := exec.Command(bin, "-addr", addr, "-db", dbPath)
		cmd.Stdout = &outBuf
		cmd.Stderr = &outBuf
		if err := cmd.Start(); err != nil {
			t.Fatalf("start yunshud: %v", err)
		}

		hc := &http.Client{Timeout: 300 * time.Millisecond}
		deadline := time.Now().Add(5 * time.Second)
		ok := false
		for time.Now().Before(deadline) {
			if resp, err := hc.Get("http://" + addr + "/healthz"); err == nil {
				_ = resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					ok = true
					break
				}
			}
			time.Sleep(15 * time.Millisecond)
		}
		if ok {
			u, _ := url.Parse("http://" + addr)
			target = u
			proc = cmd
			break
		}
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	}
	if proc == nil || target == nil {
		t.Fatalf("yunshud did not become ready:\n%s", outBuf.String())
	}

	srv := &inMemoryServer{dbPath: dbPath}
	rp := httputil.NewSingleHostReverseProxy(target)
	srv.ts = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if srv.offline.Load() {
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
		cw := &captureWriter{ResponseWriter: w, status: http.StatusOK}
		rp.ServeHTTP(cw, r)

		srv.mu.Lock()
		srv.logs = append(srv.logs, capturedHTTP{
			Method:       r.Method,
			Path:         r.URL.Path,
			Status:       cw.status,
			RequestBody:  reqBody,
			ResponseBody: append([]byte(nil), cw.buf.Bytes()...),
		})
		srv.mu.Unlock()
	}))
	srv.URL = srv.ts.URL

	t.Cleanup(func() {
		srv.ts.Close()
		if err := proc.Process.Signal(syscall.SIGTERM); err != nil {
			_ = proc.Process.Kill()
		}
		done := make(chan struct{})
		go func() {
			_ = proc.Wait()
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

func jsonRequest(t *testing.T, srv *inMemoryServer, method, path string, body any, bearer string) (int, []byte) {
	t.Helper()
	var reqBody io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal %s %s: %v", method, path, err)
		}
		reqBody = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(context.Background(), method, srv.URL+path, reqBody)
	if err != nil {
		t.Fatalf("request %s %s: %v", method, path, err)
	}
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do %s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read %s %s: %v", method, path, err)
	}
	return resp.StatusCode, raw
}

type rawAuthTokens struct {
	UserID       string `json:"user_id"`
	DeviceID     string `json:"device_id"`
	SessionID    string `json:"session_id"`
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	Email        string `json:"email"`
}

func latestLoginTokens(t *testing.T, srv *inMemoryServer) rawAuthTokens {
	t.Helper()
	logs := srv.Logs()
	for i := len(logs) - 1; i >= 0; i-- {
		if logs[i].Path != "/v1/auth/login" || logs[i].Status != http.StatusOK {
			continue
		}
		var tok rawAuthTokens
		if err := json.Unmarshal(logs[i].ResponseBody, &tok); err != nil {
			t.Fatalf("decode login response: %v", err)
		}
		if tok.AccessToken != "" && tok.RefreshToken != "" {
			return tok
		}
	}
	t.Fatal("no successful login token response captured")
	return rawAuthTokens{}
}

type clockBox struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clockBox) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}
func (c *clockBox) Set(next time.Time) {
	c.mu.Lock()
	c.t = next
	c.mu.Unlock()
}

type node struct {
	st  *store.Store
	app *app.App
	cli *syncclient.Client
	clk *clockBox
}

func openNode(t *testing.T, serverURL, devName, dbPath string, start time.Time) *node {
	t.Helper()
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	clk := &clockBox{t: start}
	cli, err := syncclient.New(st, syncclient.Config{
		ServerURL:      serverURL,
		DeviceName:     devName,
		DevicePlatform: "macos",
		Keychain:       syncclient.NewMemoryKeychain(),
		Clock:          clk.Now,
		KDFMemoryKiB:   4096,
		KDFTime:        1,
		KDFParallelism: 1,
	})
	if err != nil {
		t.Fatalf("syncclient.New: %v", err)
	}
	return &node{st: st, app: app.New(st, app.WithClock(clk.Now)), cli: cli, clk: clk}
}

func strP(s string) *string { return &s }

func TestTwoDBsPushPullConverge(t *testing.T) {
	ctx := context.Background()
	srv := launchTestServer(t)
	t0 := time.Date(2026, 11, 25, 10, 0, 0, 0, time.FixedZone("CST", 8*3600))

	a := openNode(t, srv.URL, "MacBook Air", filepath.Join(t.TempDir(), "a.db"), t0)
	b := openNode(t, srv.URL, "Mac mini", filepath.Join(t.TempDir(), "b.db"), t0)

	if _, err := a.cli.RegisterAndLogin(ctx, "e2e-sync-1@yunshu.app", "maple-harbor-quartz-791!", "MacBook Air"); err != nil {
		t.Fatalf("A register/login: %v", err)
	}
	if _, err := b.cli.Login(ctx, "e2e-sync-1@yunshu.app", "maple-harbor-quartz-791!", "Mac mini"); err != nil {
		t.Fatalf("B login: %v", err)
	}

	entries := make([]app.WriteResult, 0, 3)
	for i, item := range []struct {
		amount   int64
		merchant string
		date     string
	}{
		{24500, "星巴克", "2026-11-23T10:00:00+08:00"},
		{8800, "全家便利店", "2026-11-24T12:30:00+08:00"},
		{1560, "地铁", "2026-11-25T08:15:00+08:00"},
	} {
		entry, err := a.app.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: fmt.Sprintf("e2e-a-%d", i+1),
			OccurredAt:     item.date,
			AmountMinor:    item.amount,
			Currency:       "CNY",
			MerchantName:   strP(item.merchant),
		})
		if err != nil {
			t.Fatalf("A record %d: %v", i+1, err)
		}
		entries = append(entries, entry)
	}

	rA1, err := a.cli.PushPull(ctx)
	if err != nil {
		t.Fatalf("A pushpull #1: %v", err)
	}
	rB1, err := b.cli.PushPull(ctx)
	if err != nil {
		t.Fatalf("B pushpull #1: %v", err)
	}
	if got, err := b.app.GetEntry(ctx, entries[0].EntryID); err != nil || got.AmountMinor != 24500 || *got.MerchantName != "星巴克" || got.OccurredAt != "2026-11-23T10:00:00+08:00" {
		t.Fatalf("A entry 1 mismatch on B: %+v err=%v", got, err)
	}
	if got, err := b.app.GetEntry(ctx, entries[1].EntryID); err != nil || got.AmountMinor != 8800 || *got.MerchantName != "全家便利店" || got.OccurredAt != "2026-11-24T12:30:00+08:00" {
		t.Fatalf("A entry 2 mismatch on B: %+v err=%v", got, err)
	}
	if got, err := b.app.GetEntry(ctx, entries[2].EntryID); err != nil || got.AmountMinor != 1560 || *got.MerchantName != "地铁" || got.OccurredAt != "2026-11-25T08:15:00+08:00" {
		t.Fatalf("A entry 3 mismatch on B: %+v err=%v", got, err)
	}

	if _, err := a.app.EditEntry(ctx, entries[0].EntryID, app.WriteRequest{
		IdempotencyKey:   "e2e-a-edit-1",
		ExpectedRevision: 1,
		AmountMinor:      26000,
		OccurredAt:       "2026-11-23T10:00:00+08:00",
	}); err != nil {
		t.Fatalf("A edit amount: %v", err)
	}
	rA2, err := a.cli.PushPull(ctx)
	if err != nil {
		t.Fatalf("A pushpull #2: %v", err)
	}
	rB2, err := b.cli.PushPull(ctx)
	if err != nil {
		t.Fatalf("B pull edited amount: %v", err)
	}
	gotEdited, err := b.app.GetEntry(ctx, entries[0].EntryID)
	if err != nil || gotEdited.AmountMinor != 26000 || *gotEdited.MerchantName != "星巴克" {
		t.Fatalf("edited A entry mismatch on B: %+v err=%v", gotEdited, err)
	}
	t.Logf("E2E RoundTrip: A1=%+v B1=%+v A2=%+v B2=%+v", rA1, rB1, rA2, rB2)
	t.Logf("two-db compare: B received 3 entries exact amount/merchant/date, edited entry amount=%d merchant=%q", gotEdited.AmountMinor, *gotEdited.MerchantName)
}

func TestIdempotencyReplayWritesOnce(t *testing.T) {
	ctx := context.Background()
	srv := launchTestServer(t)
	t0 := time.Date(2026, 11, 25, 10, 30, 0, 0, time.FixedZone("CST", 8*3600))

	a := openNode(t, srv.URL, "MacBook Air", ":memory:", t0)
	b := openNode(t, srv.URL, "Mac mini", ":memory:", t0)

	if _, err := a.cli.RegisterAndLogin(ctx, "e2e-idem@yunshu.app", "cobalt-lantern-spruce-482!", "MacBook Air"); err != nil {
		t.Fatalf("register: %v", err)
	}
	if _, err := b.cli.Login(ctx, "e2e-idem@yunshu.app", "cobalt-lantern-spruce-482!", "Mac mini"); err != nil {
		t.Fatalf("login B: %v", err)
	}
	if _, err := a.app.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-idem-1",
		AmountMinor:    5100,
		Currency:       "CNY",
	}); err != nil {
		t.Fatalf("record: %v", err)
	}

	srv.ResetLogs()
	p1, err := a.cli.PushWithIdempotencyKey(ctx, "e2e-push-idem-0001")
	if err != nil || p1.Replayed || p1.ServerSeq != 1 {
		t.Fatalf("first push: %+v err=%v", p1, err)
	}
	var body []byte
	for _, l := range srv.Logs() {
		if l.Path == "/v1/sync/push" {
			body = l.RequestBody
			break
		}
	}
	tok, _ := a.cli.Custody().AccessToken(a.clk.Now())
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, srv.URL+"/v1/sync/push", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("replay do: %v", err)
	}
	defer resp.Body.Close()
	var parsed struct {
		Replayed  bool  `json:"replayed"`
		ServerSeq int64 `json:"server_seq"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&parsed)
	if resp.StatusCode != http.StatusOK || !parsed.Replayed || parsed.ServerSeq != 1 {
		t.Fatalf("expected replay=true seq=1, got status=%d %+v", resp.StatusCode, parsed)
	}
	t.Logf("idempotency replay: first server_seq=1, replayed=%t, replay server_seq=%d", parsed.Replayed, parsed.ServerSeq)

	pullB, err := b.cli.Pull(ctx)
	if err != nil || pullB.PulledCount != 1 || pullB.ServerSeq != 1 {
		t.Fatalf("expected 1 pulled on B, got %+v err=%v", pullB, err)
	}
}

func TestSameFieldConflictLWWBothPullConflictAndAudit(t *testing.T) {
	ctx := context.Background()
	srv := launchTestServer(t)
	t0 := time.Date(2026, 11, 25, 11, 0, 0, 0, time.FixedZone("CST", 8*3600))

	a := openNode(t, srv.URL, "MacBook Air", ":memory:", t0)
	b := openNode(t, srv.URL, "Mac mini", ":memory:", t0)

	if _, err := a.cli.RegisterAndLogin(ctx, "e2e-conf@yunshu.app", "velvet-cedar-horizon-639!", "MacBook Air"); err != nil {
		t.Fatalf("register: %v", err)
	}
	if _, err := b.cli.Login(ctx, "e2e-conf@yunshu.app", "velvet-cedar-horizon-639!", "Mac mini"); err != nil {
		t.Fatalf("login B: %v", err)
	}

	rec, err := a.app.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-c-init",
		AmountMinor:    10000,
		Currency:       "CNY",
		Note:           strP("初始"),
	})
	if err != nil {
		t.Fatalf("record: %v", err)
	}
	if _, err := a.cli.PushPull(ctx); err != nil {
		t.Fatalf("A sync 1: %v", err)
	}
	if _, err := b.cli.PushPull(ctx); err != nil {
		t.Fatalf("B sync 1: %v", err)
	}

	a.clk.Set(t0.Add(1 * time.Minute))
	if _, err := a.app.EditEntry(ctx, rec.EntryID, app.WriteRequest{
		IdempotencyKey:   "e2e-c-edit-a",
		ExpectedRevision: 1,
		AmountMinor:      12000,
		Note:             strP("A先改"),
	}); err != nil {
		t.Fatalf("A edit: %v", err)
	}
	b.clk.Set(t0.Add(2 * time.Minute))
	if _, err := b.app.EditEntry(ctx, rec.EntryID, app.WriteRequest{
		IdempotencyKey:   "e2e-c-edit-b",
		ExpectedRevision: 1,
		AmountMinor:      19900,
		Note:             strP("B后写覆盖"),
	}); err != nil {
		t.Fatalf("B edit: %v", err)
	}

	if _, err := a.cli.PushPull(ctx); err != nil {
		t.Fatalf("A push edit: %v", err)
	}
	if _, err := b.cli.Push(ctx); err == nil {
		t.Fatalf("expected 409 conflict on B Push")
	} else {
		var rc *syncclient.RevisionConflictError
		if !errors.As(err, &rc) {
			t.Fatalf("expected RevisionConflictError, got %v", err)
		}
		t.Logf("conflict push: B received 409 code=%s server_revision=%d", rc.Code, rc.ServerRevision)
	}

	resB, err := b.cli.PushPull(ctx)
	if err != nil || resB.ConflictCount != 1 {
		t.Fatalf("B PushPull conflict resolution: %+v err=%v", resB, err)
	}
	if _, err := a.cli.PushPull(ctx); err != nil {
		t.Fatalf("A PushPull receive merge+conflict: %v", err)
	}

	ea, _ := a.app.GetEntry(ctx, rec.EntryID)
	eb, _ := b.app.GetEntry(ctx, rec.EntryID)
	if ea.AmountMinor != 19900 || eb.AmountMinor != 19900 || *ea.Note != "B后写覆盖" || *eb.Note != "B后写覆盖" {
		t.Fatalf("LWW convergence failed: A=%+v B=%+v", ea, eb)
	}

	ca, _ := a.cli.Conflicts(ctx, 0)
	cb, _ := b.cli.Conflicts(ctx, 0)
	if len(ca) != 1 || len(cb) != 1 || ca[0].ConflictID != cb[0].ConflictID {
		t.Fatalf("both sides must pull same conflict: A=%+v B=%+v", ca, cb)
	}
	t.Logf("conflict convergence: conflict_id=%s A_note=%q B_note=%q", ca[0].ConflictID, *ea.Note, *eb.Note)

	audits, _ := b.app.ListAuditEvents(ctx, 0)
	hasLWW := false
	for _, ae := range audits {
		if ae.PermissionUsed == syncclient.PermissionSyncLWW {
			hasLWW = true
			break
		}
	}
	if !hasLWW {
		t.Fatalf("missing permission_used=%q in audit_events", syncclient.PermissionSyncLWW)
	}
}

func TestOfflineBacklogWireEncryptionAndNoRefreshOnDisk(t *testing.T) {
	ctx := context.Background()
	srv := launchTestServer(t)
	t0 := time.Date(2026, 11, 25, 12, 0, 0, 0, time.FixedZone("CST", 8*3600))

	dirA := t.TempDir()
	a := openNode(t, srv.URL, "MacBook Air", filepath.Join(dirA, "a.db"), t0)
	b := openNode(t, srv.URL, "Mac mini", ":memory:", t0)

	if _, err := a.cli.RegisterAndLogin(ctx, "e2e-off-wire@yunshu.app", "amber-glacier-orchid-517!", "MacBook Air"); err != nil {
		t.Fatalf("register: %v", err)
	}
	if _, err := b.cli.Login(ctx, "e2e-off-wire@yunshu.app", "amber-glacier-orchid-517!", "Mac mini"); err != nil {
		t.Fatalf("login B: %v", err)
	}

	var refreshTokens []string
	for _, l := range srv.Logs() {
		if l.Path == "/v1/auth/login" {
			var tr struct {
				RefreshToken string `json:"refresh_token"`
			}
			_ = json.Unmarshal(l.ResponseBody, &tr)
			if tr.RefreshToken != "" {
				refreshTokens = append(refreshTokens, tr.RefreshToken)
			}
		}
	}
	if len(refreshTokens) == 0 {
		t.Fatalf("expected captured refresh token")
	}

	srv.SetOffline(true)
	e1, err := a.app.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-off-1",
		AmountMinor:    765432,
		Currency:       "CNY",
		MerchantName:   strP("保密咖啡馆-NoLeak"),
	})
	if err != nil {
		t.Fatalf("record 1: %v", err)
	}
	if _, err := a.cli.Push(ctx); err == nil {
		t.Fatalf("expected push error while offline")
	}
	e2, err := a.app.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-off-2",
		AmountMinor:    876543,
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatalf("record 2: %v", err)
	}

	srv.ResetLogs()
	srv.SetOffline(false)
	if _, err := a.cli.PushPull(ctx); err != nil {
		t.Fatalf("reconnect A PushPull: %v", err)
	}
	if _, err := b.cli.PushPull(ctx); err != nil {
		t.Fatalf("reconnect B PushPull: %v", err)
	}

	if g1, err := b.app.GetEntry(ctx, e1.EntryID); err != nil || g1.AmountMinor != 765432 {
		t.Fatalf("e1 missing/mismatch on B: %+v err=%v", g1, err)
	}
	if g2, err := b.app.GetEntry(ctx, e2.EntryID); err != nil || g2.AmountMinor != 876543 {
		t.Fatalf("e2 missing/mismatch on B: %+v err=%v", g2, err)
	}

	for _, l := range srv.Logs() {
		if !strings.HasPrefix(l.Path, "/v1/sync/") {
			continue
		}
		wire := string(l.RequestBody) + "\n" + string(l.ResponseBody)
		for _, plain := range []string{"765432", "876543", "保密咖啡馆-NoLeak"} {
			if strings.Contains(wire, plain) {
				t.Fatalf("wire leak of %q on %s %s", plain, l.Method, l.Path)
			}
		}
	}

	_ = a.st.Close()
	if err := filepath.Walk(dirA, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return err
		}
		raw, rErr := os.ReadFile(p)
		if rErr != nil {
			return rErr
		}
		for _, rt := range refreshTokens {
			if bytes.Contains(raw, []byte(rt)) {
				return fmt.Errorf("refresh token leaked to disk file %s", p)
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("%v", err)
	}
	t.Logf("offline backlog: reconnect delivered entries amount=%d and amount=%d, refresh token disk scan=0 matches", 765432, 876543)
}

func TestAuthEmailNormalizationLockoutAndRefreshRotation(t *testing.T) {
	ctx := context.Background()
	srv := launchTestServer(t)
	a := openNode(t, srv.URL, "MacBook Air", ":memory:", time.Date(2026, 11, 25, 13, 0, 0, 0, time.FixedZone("CST", 8*3600)))

	registered, err := a.cli.RegisterAndLogin(ctx, "  E2E-LOCKOUT@YUNSHU.APP ", "maple-harbor-quartz-791!", "MacBook Air")
	if err != nil {
		t.Fatalf("register/login: %v", err)
	}
	if registered.Email != "e2e-lockout@yunshu.app" {
		t.Fatalf("email was not normalized: %+v", registered)
	}

	for i := 1; i <= 5; i++ {
		status, body := jsonRequest(t, srv, http.MethodPost, "/v1/auth/login", map[string]any{
			"email": "E2E-LOCKOUT@YUNSHU.APP", "password": "wrong-password-000!", "device_name": "lockout-check",
		}, "")
		if i < 5 && status != http.StatusUnauthorized {
			t.Fatalf("wrong password attempt %d: status=%d body=%s", i, status, body)
		}
		if i == 5 && status != http.StatusTooManyRequests {
			t.Fatalf("fifth wrong password must lock account: status=%d body=%s", status, body)
		}
	}
	status, body := jsonRequest(t, srv, http.MethodPost, "/v1/auth/login", map[string]any{
		"email": "e2e-lockout@yunshu.app", "password": "maple-harbor-quartz-791!", "device_name": "locked-device",
	}, "")
	if status != http.StatusTooManyRequests || !bytes.Contains(body, []byte("YUNSHU_AUTH_LOCKED")) {
		t.Fatalf("correct password must remain locked for 15 minutes: status=%d body=%s", status, body)
	}

	b := openNode(t, srv.URL, "Mac mini", ":memory:", time.Date(2026, 11, 25, 13, 1, 0, 0, time.FixedZone("CST", 8*3600)))
	other, err := b.cli.RegisterAndLogin(ctx, "E2E-ROTATE@YUNSHU.APP", "cobalt-lantern-spruce-482!", "Mac mini")
	if err != nil {
		t.Fatalf("second account login: %v", err)
	}
	old := latestLoginTokens(t, srv)
	if old.DeviceID != other.DeviceID {
		t.Fatalf("latest login device mismatch: got %s want %s", old.DeviceID, other.DeviceID)
	}

	status, body = jsonRequest(t, srv, http.MethodPost, "/v1/auth/refresh", map[string]string{"refresh_token": old.RefreshToken}, "")
	if status != http.StatusOK {
		t.Fatalf("refresh: status=%d body=%s", status, body)
	}
	var rotated rawAuthTokens
	if err := json.Unmarshal(body, &rotated); err != nil {
		t.Fatalf("decode rotated tokens: %v", err)
	}
	if rotated.AccessToken == old.AccessToken || rotated.RefreshToken == old.RefreshToken {
		t.Fatalf("refresh did not rotate both tokens")
	}
	status, body = jsonRequest(t, srv, http.MethodPost, "/v1/auth/refresh", map[string]string{"refresh_token": old.RefreshToken}, "")
	if status != http.StatusUnauthorized {
		t.Fatalf("old refresh token must be invalid: status=%d body=%s", status, body)
	}
	status, body = jsonRequest(t, srv, http.MethodGet, "/v1/sync/state", nil, old.AccessToken)
	if status != http.StatusUnauthorized {
		t.Fatalf("old access token must be invalid after refresh: status=%d body=%s", status, body)
	}
	status, body = jsonRequest(t, srv, http.MethodGet, "/v1/sync/state", nil, rotated.AccessToken)
	if status != http.StatusOK {
		t.Fatalf("new access token must work: status=%d body=%s", status, body)
	}
	t.Logf("auth flow: normalized_email=%s lockout_after=5 failures status=429 refresh_old=401 old_access=401 new_access=200", registered.Email)
}

func TestPasswordChangeRevokesAllSessions(t *testing.T) {
	ctx := context.Background()
	srv := launchTestServer(t)
	a := openNode(t, srv.URL, "MacBook Air", ":memory:", time.Date(2026, 11, 25, 14, 0, 0, 0, time.FixedZone("CST", 8*3600)))
	b := openNode(t, srv.URL, "Mac mini", ":memory:", time.Date(2026, 11, 25, 14, 0, 0, 0, time.FixedZone("CST", 8*3600)))
	account := "e2e-password@yunshu.app"
	oldPassword := "maple-harbor-quartz-791!"
	newPassword := "cobalt-lantern-spruce-482!"
	authA, err := a.cli.RegisterAndLogin(ctx, account, oldPassword, "MacBook Air")
	if err != nil {
		t.Fatalf("A register/login: %v", err)
	}
	authB, err := b.cli.Login(ctx, account, oldPassword, "Mac mini")
	if err != nil {
		t.Fatalf("B login: %v", err)
	}
	var tokensA, tokensB rawAuthTokens
	for _, l := range srv.Logs() {
		if l.Path != "/v1/auth/login" || l.Status != http.StatusOK {
			continue
		}
		var tok rawAuthTokens
		if err := json.Unmarshal(l.ResponseBody, &tok); err == nil {
			switch tok.DeviceID {
			case authA.DeviceID:
				tokensA = tok
			case authB.DeviceID:
				tokensB = tok
			}
		}
	}
	if tokensA.AccessToken == "" || tokensB.AccessToken == "" {
		t.Fatalf("could not capture both session tokens: A=%+v B=%+v", tokensA, tokensB)
	}

	status, body := jsonRequest(t, srv, http.MethodPost, "/v1/auth/password", map[string]string{
		"current_password": oldPassword,
		"new_password":     newPassword,
	}, tokensA.AccessToken)
	if status != http.StatusOK || !bytes.Contains(body, []byte(`"revoked_sessions":2`)) {
		t.Fatalf("password change must revoke both sessions: status=%d body=%s", status, body)
	}
	for name, token := range map[string]string{"A": tokensA.AccessToken, "B": tokensB.AccessToken} {
		status, body = jsonRequest(t, srv, http.MethodGet, "/v1/sync/state", nil, token)
		if status != http.StatusUnauthorized {
			t.Fatalf("session %s remained valid after password change: status=%d body=%s", name, status, body)
		}
	}
	status, body = jsonRequest(t, srv, http.MethodPost, "/v1/auth/login", map[string]string{
		"email": account, "password": newPassword, "device_name": "new-password-login",
	}, "")
	if status != http.StatusOK {
		t.Fatalf("new password login: status=%d body=%s", status, body)
	}
	t.Logf("password change: revoked_sessions=2 old_access_A=401 old_access_B=401 new_password_login=200")
}

func TestServerChangeLogCiphertextDecryptsOnlyWithCorrectPassword(t *testing.T) {
	ctx := context.Background()
	srv := launchTestServer(t)
	t0 := time.Date(2026, 11, 25, 15, 0, 0, 0, time.FixedZone("CST", 8*3600))
	a := openNode(t, srv.URL, "MacBook Air", ":memory:", t0)
	if _, err := a.cli.RegisterAndLogin(ctx, "e2e-cipher@yunshu.app", "amber-glacier-orchid-517!", "MacBook Air"); err != nil {
		t.Fatalf("register/login: %v", err)
	}
	entry, err := a.app.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-cipher-entry-1",
		AmountMinor:    765432,
		Currency:       "CNY",
		MerchantName:   strP("密文咖啡馆"),
	})
	if err != nil {
		t.Fatalf("record: %v", err)
	}
	if _, err := a.cli.PushPull(ctx); err != nil {
		t.Fatalf("pushpull: %v", err)
	}

	db, err := sql.Open("sqlite", srv.dbPath)
	if err != nil {
		t.Fatalf("open server sqlite: %v", err)
	}
	defer db.Close()
	var ciphertext, nonce, entityType, entityID string
	var keyVersion int
	if err := db.QueryRowContext(ctx, `
		SELECT ciphertext, nonce, key_version, entity_type, entity_id
		FROM change_log WHERE entity_id = ? ORDER BY seq DESC LIMIT 1`, entry.EntryID).
		Scan(&ciphertext, &nonce, &keyVersion, &entityType, &entityID); err != nil {
		t.Fatalf("query server change_log: %v", err)
	}
	for _, cleartext := range []string{"765432", "密文咖啡馆"} {
		if strings.Contains(ciphertext, cleartext) || strings.Contains(nonce, cleartext) {
			t.Fatalf("server ciphertext leaked cleartext %q: ciphertext=%s", cleartext, ciphertext)
		}
	}
	plain, err := a.cli.KeyRing().Decrypt(entityType, entityID, keyVersion, ciphertext, nonce)
	if err != nil {
		t.Fatalf("correct in-memory data key could not decrypt payload: %v", err)
	}
	if !bytes.Contains(plain, []byte("765432")) || !bytes.Contains(plain, []byte("密文咖啡馆")) {
		t.Fatalf("decrypted payload missing expected fields: %s", plain)
	}

	var kdfJSON, wrapped string
	if err := a.st.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT kdf_params_json, wrapped_data_key FROM sync_state WHERE profile_id = 'default'`).Scan(&kdfJSON, &wrapped)
	}); err != nil {
		t.Fatalf("read local E2E metadata: %v", err)
	}
	var params syncclient.KDFParams
	if err := json.Unmarshal([]byte(kdfJSON), &params); err != nil {
		t.Fatalf("decode kdf params: %v", err)
	}
	wrongMaster, err := syncclient.DeriveMasterKey("wrong-password-000!", params)
	if err != nil {
		t.Fatalf("derive wrong-password key: %v", err)
	}
	defer syncclient.ZeroBytes(wrongMaster)
	if _, err := syncclient.UnwrapDataKey(wrongMaster, wrapped); err == nil {
		t.Fatal("wrong password unexpectedly unwrapped data key")
	}
	t.Logf("server change_log: ciphertext_prefix=%s cleartext_amount=false cleartext_merchant=false correct_key=decrypt_ok wrong_password=decrypt_failed", ciphertext[:minInt(32, len(ciphertext))])
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func TestLockedBufferConcurrent(t *testing.T) {
	var buf lockedBuffer
	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 100; i++ {
				_, _ = fmt.Fprintf(&buf, "g=%d,i=%d\n", id, i)
				_ = buf.String()
				if i%25 == 0 {
					buf.Reset()
				}
			}
		}(g)
	}
	wg.Wait()
}
