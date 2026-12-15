package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"yunshu/internal/app"
	"yunshu/internal/store"
	"yunshu/internal/synchub"
)

func TestWidgetsE2ENoLedgerAndTokenDefaults(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "hub")
	pw := filepath.Join(t.TempDir(), "pw")
	if err := writeFile(pw, "e2e-password\n"); err != nil {
		t.Fatal(err)
	}
	cfg, _, _ := testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"init", "--data-dir", dataDir, "--password-file", pw}, cfg); code != 0 {
		t.Fatalf("init=%d", code)
	}
	cfg, out, errOut := testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"tokens", "create", "--data-dir", dataDir, "--label", "e2e"}, cfg); code != 0 {
		t.Fatalf("tokens create=%d stderr=%s", code, errOut.String())
	}
	raw := strings.TrimSpace(out.String())
	if strings.Count(raw, "yst_") != 1 {
		t.Fatalf("token stdout=%q", raw)
	}
	token := raw
	cfg, out, errOut = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"tokens", "list", "--data-dir", dataDir}, cfg); code != 0 {
		t.Fatalf("tokens list=%d", code)
	}
	if strings.Contains(out.String(), token) || strings.Contains(out.String(), "hash") {
		t.Fatalf("list leaked secret: %s", out.String())
	}
	var listed []synchub.AutomationToken
	if err := json.Unmarshal(out.Bytes(), &listed); err != nil || len(listed) != 1 || listed[0].TokenID == "" {
		t.Fatalf("token list=%s err=%v", out.String(), err)
	}
	serveCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ready := make(chan string, 1)
	cfg, _, errOut = testRunCfg("")
	cfg.onReady = func(addr string, _ *synchub.Manager) { ready <- addr }
	done := make(chan int, 1)
	go func() {
		done <- runWithConfig(serveCtx, []string{"serve", "--data-dir", dataDir, "--listen", "127.0.0.1:0", "--enable-web"}, cfg)
	}()
	var addr string
	select {
	case addr = <-ready:
	case <-time.After(5 * time.Second):
		t.Fatalf("serve timeout: %s", errOut.String())
	}
	resp, err := http.Get("http://" + addr + "/v1/widgets/snapshot")
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("snapshot without ledger status=%d", resp.StatusCode)
	}
	_ = resp.Body.Close()
	cancel()
	<-done
}

func TestWidgetsE2EWithLedger(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "hub")
	ledgerDB := filepath.Join(t.TempDir(), "ledger.db")
	pw := filepath.Join(t.TempDir(), "pw")
	if err := writeFile(pw, "e2e-password\n"); err != nil {
		t.Fatal(err)
	}
	if st, err := store.OpenStore(ledgerDB); err != nil {
		t.Fatal(err)
	} else {
		_ = st.Close()
	}
	cfg, _, _ := testRunCfg("")
	if runWithConfig(context.Background(), []string{"init", "--data-dir", dataDir, "--password-file", pw}, cfg) != 0 {
		t.Fatal("init failed")
	}
	create := func(label, scope string) string {
		args := []string{"tokens", "create", "--data-dir", dataDir, "--label", label}
		if scope != "" {
			args = append(args, "--scope", scope)
		}
		c, o, e := testRunCfg("")
		if runWithConfig(context.Background(), args, c) != 0 {
			t.Fatalf("create %s: %s", label, e.String())
		}
		return strings.TrimSpace(o.String())
	}
	widgetToken := create("e2e", "")
	serveCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ready := make(chan string, 1)
	cfg, _, errOut := testRunCfg("")
	cfg.onReady = func(addr string, _ *synchub.Manager) { ready <- addr }
	done := make(chan int, 1)
	go func() {
		done <- runWithConfig(serveCtx, []string{"serve", "--data-dir", dataDir, "--ledger-db", ledgerDB, "--listen", "127.0.0.1:0"}, cfg)
	}()
	var addr string
	select {
	case addr = <-ready:
	case <-time.After(5 * time.Second):
		t.Fatalf("serve timeout: %s", errOut.String())
	}
	get := func(token, etag string) *http.Response {
		req, _ := http.NewRequest(http.MethodGet, "http://"+addr+"/v1/widgets/snapshot", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		if etag != "" {
			req.Header.Set("If-None-Match", etag)
		}
		r, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		return r
	}
	r := get(widgetToken, "")
	if r.StatusCode != http.StatusOK {
		t.Fatalf("snapshot=%d", r.StatusCode)
	}
	etag := r.Header.Get("ETag")
	if !strings.HasPrefix(etag, "W/\"") {
		t.Fatalf("etag=%q", etag)
	}
	_ = r.Body.Close()
	r = get(widgetToken, etag)
	b, _ := io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusNotModified || len(b) != 0 || r.Header.Get("Content-Encoding") != "" {
		t.Fatalf("304 status=%d body=%q encoding=%q", r.StatusCode, b, r.Header.Get("Content-Encoding"))
	}
	qcToken := create("qc", "widgets:read,quick-capture:write")
	post := func(body any) map[string]any {
		raw, _ := json.Marshal(body)
		req, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/v1/shortcuts/quick-capture", bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+qcToken)
		req.Header.Set("Content-Type", "application/json")
		rr, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer rr.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(rr.Body).Decode(&out)
		out["_status"] = rr.StatusCode
		return out
	}
	out := post(map[string]any{"idempotency_key": "e2e-confirm", "amount_minor": 777, "currency": "CNY", "direction": "expense", "confirm": true})
	if out["_status"] != http.StatusOK || out["status"] != "confirmed" || len(out["audit_ids"].([]any)) != 2 {
		t.Fatalf("confirm=%v", out)
	}
	out = post(map[string]any{"idempotency_key": "e2e-text", "text": "午餐 12 CNY"})
	if out["_status"] != http.StatusOK || out["status"] != "pending" {
		t.Fatalf("text=%v", out)
	}
	cfg, outBuf, errBuf := testRunCfg("")
	var listed []synchub.AutomationToken
	if runWithConfig(context.Background(), []string{"tokens", "list", "--data-dir", dataDir}, cfg) != 0 {
		t.Fatal(errBuf.String())
	}
	if err := json.Unmarshal(outBuf.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	var qcID string
	for _, item := range listed {
		if item.Label == "qc" {
			qcID = item.TokenID
		}
	}
	if qcID == "" {
		t.Fatal("missing qc token")
	}
	cfg, _, _ = testRunCfg("")
	if runWithConfig(context.Background(), []string{"tokens", "revoke", "--data-dir", dataDir, qcID}, cfg) != 0 {
		t.Fatal("revoke failed")
	}
	r = get(qcToken, "")
	if r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked status=%d", r.StatusCode)
	}
	_ = r.Body.Close()
	cancel()
	<-done
	st, err := store.OpenStore(ledgerDB)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	events, err := app.New(st, app.WithClock(cfg.clock)).ListAuditEvents(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) < 2 {
		t.Fatalf("audit events=%d", len(events))
	}
}

func writeFile(path, body string) error { return os.WriteFile(path, []byte(body), 0600) }
