package e2e_test

import (
	"bytes"
	"context"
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

func launchTestServer(t *testing.T) *inMemoryServer {
	t.Helper()
	bin := yunshudBinary(t)

	var (
		target *url.URL
		proc   *exec.Cmd
		outBuf bytes.Buffer
	)
	for attempt := 0; attempt < 3; attempt++ {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatalf("listen: %v", err)
		}
		addr := ln.Addr().String()
		_ = ln.Close()

		outBuf.Reset()
		cmd := exec.Command(bin, "-addr", addr, "-db", ":memory:")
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
		_, _ = cmd.Process.Wait()
	}
	if proc == nil || target == nil {
		t.Fatalf("yunshud did not become ready:\n%s", outBuf.String())
	}

	srv := &inMemoryServer{}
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

	eA, err := a.app.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-a-1",
		AmountMinor:    24500,
		Currency:       "CNY",
		MerchantName:   strP("星巴克"),
	})
	if err != nil {
		t.Fatalf("A record: %v", err)
	}
	eB, err := b.app.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-b-1",
		AmountMinor:    8800,
		Currency:       "CNY",
		MerchantName:   strP("全家便利店"),
	})
	if err != nil {
		t.Fatalf("B record: %v", err)
	}

	rA1, err := a.cli.PushPull(ctx)
	if err != nil {
		t.Fatalf("A pushpull #1: %v", err)
	}
	rB1, err := b.cli.PushPull(ctx)
	if err != nil {
		t.Fatalf("B pushpull #1: %v", err)
	}
	rA2, err := a.cli.PushPull(ctx)
	if err != nil {
		t.Fatalf("A pushpull #2: %v", err)
	}
	t.Logf("E2E RoundTrip: A1=%+v B1=%+v A2=%+v", rA1, rB1, rA2)

	gotAonB, err := b.app.GetEntry(ctx, eA.EntryID)
	if err != nil || gotAonB.AmountMinor != 24500 || *gotAonB.MerchantName != "星巴克" {
		t.Fatalf("A->B mismatch: %+v err=%v", gotAonB, err)
	}
	gotBonA, err := a.app.GetEntry(ctx, eB.EntryID)
	if err != nil || gotBonA.AmountMinor != 8800 || *gotBonA.MerchantName != "全家便利店" {
		t.Fatalf("B->A mismatch: %+v err=%v", gotBonA, err)
	}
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
}
