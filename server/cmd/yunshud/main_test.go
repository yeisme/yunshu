package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/synchub"
)

func testRunCfg(stdin string) (runConfig, *bytes.Buffer, *bytes.Buffer) {
	var out, errBuf bytes.Buffer
	cfg := runConfig{
		stdin:  strings.NewReader(stdin),
		stdout: &out,
		stderr: &errBuf,
		getenv: func(string) string { return "" },
		clock:  func() time.Time { return time.Date(2026, 12, 10, 9, 0, 0, 0, model.Shanghai) },
		storeOpts: []synchub.StoreOption{
			synchub.WithKDFParams(synchub.KDFParams{MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32}),
		},
	}
	return cfg, &out, &errBuf
}

func TestYunshudCLISubcommandsAndDefaultWebDisabled(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "hubdata")
	pwFile := filepath.Join(t.TempDir(), "vault.pass")
	if err := os.WriteFile(pwFile, []byte("cli-master-pass-1\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	// 1. version
	cfg, out, errBuf := testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"version"}, cfg); code != 0 {
		t.Fatalf("version exit=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "yunshud 2.0.0") {
		t.Fatalf("unexpected version output: %q", out.String())
	}

	// 2. init
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{
		"init", "--data-dir", dataDir, "--password-file", pwFile, "--public-url", "https://hub.example.com",
	}, cfg); code != 0 {
		t.Fatalf("init exit=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "yunshu-sync://v2?data=") {
		t.Fatalf("expected pairing URI in init output: %s", out.String())
	}

	// 3. qr
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{
		"qr", "--data-dir", dataDir, "--public-url", "https://hub.example.com",
	}, cfg); code != 0 {
		t.Fatalf("qr exit=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "yunshu-sync://v2?data=") {
		t.Fatalf("expected pairing URI in qr output: %s", out.String())
	}

	// 4. serve (default --enable-web=false): verify /v1/healthz 200, pair succeeds, /api/rpc/* rejected with 403 YUNSHU_WEB_DISABLED, graceful shutdown
	serveCtx, cancelServe := context.WithCancel(context.Background())
	defer cancelServe()

	readyCh := make(chan string, 1)
	cfg, out, errBuf = testRunCfg("")
	cfg.onReady = func(addr string, _ *synchub.Manager) {
		readyCh <- addr
	}

	serveDone := make(chan int, 1)
	go func() {
		serveDone <- runWithConfig(serveCtx, []string{"serve", "--data-dir", dataDir, "--listen", "127.0.0.1:0"}, cfg)
	}()

	var boundAddr string
	select {
	case boundAddr = <-readyCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("yunshud serve failed to become ready; stderr=%s", errBuf.String())
	}

	baseURL := "http://" + boundAddr
	resp, err := http.Get(baseURL + "/v1/healthz")
	if err != nil {
		t.Fatal(err)
	}
	var health synchub.HealthResponse
	_ = json.NewDecoder(resp.Body).Decode(&health)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !health.OK || !health.Initialized || health.WebEnabled {
		t.Fatalf("unexpected healthz: status=%d %+v", resp.StatusCode, health)
	}

	// Negative: default --enable-web=false rejects /api/rpc/Ledger/Today with 403 YUNSHU_WEB_DISABLED
	rpcResp, err := http.Post(baseURL+"/api/rpc/Ledger/Today", "application/json", strings.NewReader(`[]`))
	if err != nil {
		t.Fatal(err)
	}
	rpcBytes, _ := io.ReadAll(rpcResp.Body)
	rpcResp.Body.Close()
	if rpcResp.StatusCode != http.StatusForbidden || !strings.Contains(string(rpcBytes), synchub.CodeWebDisabled) {
		t.Fatalf("expected 403 %s when --enable-web=false, got %d %s", synchub.CodeWebDisabled, rpcResp.StatusCode, string(rpcBytes))
	}

	// Pair one device so we can test `devices list` & `devices revoke`
	salt, _ := base64.RawURLEncoding.DecodeString(health.KDFSalt)
	authKey, _, err := synchub.DeriveFromPassword("cli-master-pass-1", salt, health.KDFParams)
	if err != nil {
		t.Fatal(err)
	}
	pairBody, _ := json.Marshal(synchub.PairRequest{
		AuthProof:  base64.RawURLEncoding.EncodeToString(authKey),
		DeviceName: "Test CLI Device",
		Platform:   "macos",
	})
	pResp, err := http.Post(baseURL+"/v1/vault/pair", "application/json", bytes.NewReader(pairBody))
	if err != nil {
		t.Fatal(err)
	}
	var paired synchub.PairResponse
	_ = json.NewDecoder(pResp.Body).Decode(&paired)
	pResp.Body.Close()
	if pResp.StatusCode != http.StatusOK || paired.DeviceID == "" {
		t.Fatalf("pair failed: %d", pResp.StatusCode)
	}

	// Graceful shutdown
	cancelServe()
	select {
	case code := <-serveDone:
		if code != 0 {
			t.Fatalf("serve exit=%d stderr=%s", code, errBuf.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not shut down gracefully")
	}

	// 5. devices list --json
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"devices", "list", "--data-dir", dataDir, "--json"}, cfg); code != 0 {
		t.Fatalf("devices list exit=%d stderr=%s", code, errBuf.String())
	}
	var devsResp synchub.DevicesResponse
	if err := json.Unmarshal(out.Bytes(), &devsResp); err != nil || len(devsResp.Devices) != 1 || devsResp.Devices[0].DeviceID != paired.DeviceID {
		t.Fatalf("unexpected devices list output: %q err=%v", out.String(), err)
	}

	// 6. devices revoke
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"devices", "revoke", "--data-dir", dataDir, paired.DeviceID}, cfg); code != 0 {
		t.Fatalf("devices revoke exit=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "Revoked device "+paired.DeviceID) {
		t.Fatalf("unexpected revoke output: %q", out.String())
	}

	// 7. passwd rotation -> new password works, old password rejected
	newPWFile := filepath.Join(t.TempDir(), "vault-new.pass")
	if err := os.WriteFile(newPWFile, []byte("cli-master-pass-2\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"passwd", "--data-dir", dataDir, "--password-file", newPWFile}, cfg); code != 0 {
		t.Fatalf("passwd exit=%d stderr=%s", code, errBuf.String())
	}

	// Start serve again briefly to confirm new password authenticates and old password fails
	serveCtx2, cancelServe2 := context.WithCancel(context.Background())
	defer cancelServe2()
	ready2 := make(chan string, 1)
	cfg, out, errBuf = testRunCfg("")
	cfg.onReady = func(addr string, _ *synchub.Manager) { ready2 <- addr }
	go func() {
		_ = runWithConfig(serveCtx2, []string{"serve", "--data-dir", dataDir, "--listen", "127.0.0.1:0"}, cfg)
	}()
	addr2 := <-ready2

	// Old password fails
	oldFailResp, err := http.Post("http://"+addr2+"/v1/vault/pair", "application/json", bytes.NewReader(pairBody))
	if err != nil {
		t.Fatal(err)
	}
	oldFailResp.Body.Close()
	if oldFailResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected old password to return 401 after passwd, got %d", oldFailResp.StatusCode)
	}

	// New password succeeds
	newAuthKey, _, err := synchub.DeriveFromPassword("cli-master-pass-2", salt, health.KDFParams)
	if err != nil {
		t.Fatal(err)
	}
	newPairBody, _ := json.Marshal(synchub.PairRequest{
		AuthProof:  base64.RawURLEncoding.EncodeToString(newAuthKey),
		DeviceName: "New Auth Device",
		Platform:   "macos",
	})
	newOKResp, err := http.Post("http://"+addr2+"/v1/vault/pair", "application/json", bytes.NewReader(newPairBody))
	if err != nil {
		t.Fatal(err)
	}
	newOKResp.Body.Close()
	if newOKResp.StatusCode != http.StatusOK {
		t.Fatalf("expected new password to return 200, got %d", newOKResp.StatusCode)
	}
	cancelServe2()
}
