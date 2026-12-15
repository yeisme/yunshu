package main

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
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

func writeFile(path, body string) error { return os.WriteFile(path, []byte(body), 0600) }
