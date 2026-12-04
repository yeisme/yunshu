package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
)

func runSyncCLI(t *testing.T, db string, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	fullArgs := args
	if db != "" {
		fullArgs = append([]string{"--db", db}, args...)
	}
	code := runYunshu(context.Background(), fullArgs, cli.Options{
		Stdout: &stdout,
		Stderr: &stderr,
		Clock:  func() time.Time { return time.Date(2026, 12, 4, 15, 30, 0, 0, model.Shanghai) },
	})
	return code, stdout.String(), stderr.String()
}

func decodeSyncEnvelope[T any](t *testing.T, raw, wantScope string) T {
	t.Helper()
	var env model.Envelope[T]
	if err := json.Unmarshal([]byte(raw), &env); err != nil {
		t.Fatalf("unmarshal envelope: %v\nraw=%s", err, raw)
	}
	if env.Error != nil || env.Data == nil {
		t.Fatalf("expected success envelope, got err=%+v raw=%s", env.Error, raw)
	}
	if env.DataScope != wantScope {
		t.Fatalf("data_scope = %q, want %q", env.DataScope, wantScope)
	}
	if env.Timezone != model.Shanghai.String() {
		t.Fatalf("timezone = %q, want %q", env.Timezone, model.Shanghai.String())
	}
	return *env.Data
}

func setupIsolatedSyncEnv(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("XDG_CONFIG_HOME", root)
	t.Setenv("AppData", root)
	t.Setenv("YUNSHU_SYNC_HUB_DIR", filepath.Join(root, "hub"))
	t.Setenv("YUNSHU_AGENT_VAULT_DIR", filepath.Join(root, "vault"))

	kc := syncclient.NewMemoryKeychain()
	prev := syncTestKeychainFactory
	syncTestKeychainFactory = func() syncclient.KeychainStore { return kc }
	t.Cleanup(func() {
		syncTestKeychainFactory = prev
	})
	return filepath.Join(root, "yunshu.db")
}

func TestSyncCLICommandStatusAndPair(t *testing.T) {
	db := setupIsolatedSyncEnv(t)

	// 1. Initial status is unconfigured and unauthenticated.
	code, out, errOut := runSyncCLI(t, db, "sync", "status", "--json")
	if code != cli.ExitOK || errOut != "" {
		t.Fatalf("sync status failed: code=%d stderr=%q out=%q", code, errOut, out)
	}
	st := decodeSyncEnvelope[syncclient.Status](t, out, "sync.status")
	if st.Configured || st.Authenticated || st.E2EUnlocked || st.ServerURL != "" {
		t.Fatalf("unexpected initial sync status: %+v", st)
	}

	// 2. Pair via yunshu-sync://v1 URI persists server_url and returns structured payload.
	uri, err := synchub.EncodePairingURI(synchub.PairingPayload{
		Version:  1,
		HubURL:   "http://192.168.1.10:8787",
		HubName:  "Home Hub",
		IssuedAt: "2026-12-04T15:30:00+08:00",
	})
	if err != nil {
		t.Fatal(err)
	}

	code, out, errOut = runSyncCLI(t, db, "sync", "pair", "--uri", uri, "--json")
	if code != cli.ExitOK || errOut != "" {
		t.Fatalf("sync pair failed: code=%d stderr=%q out=%q", code, errOut, out)
	}
	pairRes := decodeSyncEnvelope[syncPairResult](t, out, "sync.pair")
	if !pairRes.Configured || pairRes.ProfileID != "default" || pairRes.Payload.HubURL != "http://192.168.1.10:8787" || pairRes.Payload.HubName != "Home Hub" {
		t.Fatalf("unexpected pair result: %+v", pairRes)
	}

	// 3. Subsequent sync status reflects configured server_url.
	code, out, errOut = runSyncCLI(t, db, "sync", "status", "--json")
	if code != cli.ExitOK || errOut != "" {
		t.Fatalf("sync status after pair failed: code=%d stderr=%q out=%q", code, errOut, out)
	}
	stAfter := decodeSyncEnvelope[syncclient.Status](t, out, "sync.status")
	if !stAfter.Configured || stAfter.ServerURL != "http://192.168.1.10:8787" {
		t.Fatalf("expected configured status after pair, got %+v", stAfter)
	}

	// 4. Pair with --probe against a live /healthz endpoint.
	hubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			_, _ = w.Write([]byte(`{"ok":true,"version":"1.3.0"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer hubSrv.Close()

	liveURI, err := synchub.EncodePairingURI(synchub.PairingPayload{
		Version: 1,
		HubURL:  hubSrv.URL,
		HubName: "Probe Hub",
	})
	if err != nil {
		t.Fatal(err)
	}
	code, out, errOut = runSyncCLI(t, db, "sync", "pair", "--uri", liveURI, "--probe", "--json")
	if code != cli.ExitOK || errOut != "" {
		t.Fatalf("sync pair --probe failed: code=%d stderr=%q out=%q", code, errOut, out)
	}
	probeRes := decodeSyncEnvelope[syncPairResult](t, out, "sync.pair")
	if probeRes.Probe == nil || !probeRes.Probe.Reachable || probeRes.Probe.Version != "1.3.0" {
		t.Fatalf("expected reachable probe, got %+v", probeRes.Probe)
	}

	// 5. Human-readable output works for status and pair.
	code, out, errOut = runSyncCLI(t, db, "sync", "status")
	if code != cli.ExitOK || errOut != "" || !strings.Contains(out, "configured=true") {
		t.Fatalf("human sync status failed: code=%d stderr=%q out=%q", code, errOut, out)
	}
	code, out, errOut = runSyncCLI(t, db, "sync", "pair", "--uri", liveURI)
	if code != cli.ExitOK || errOut != "" || !strings.Contains(out, "paired") || !strings.Contains(out, hubSrv.URL) {
		t.Fatalf("human sync pair failed: code=%d stderr=%q out=%q", code, errOut, out)
	}

	// 6. Profile-scoped DB path resolves prf_<hex> profile_id.
	profDB := filepath.Join(filepath.Dir(db), "profiles", "prf_0123456789abcdef", "yunshu.db")
	code, out, errOut = runSyncCLI(t, profDB, "sync", "pair", liveURI, "--json")
	if code != cli.ExitOK || errOut != "" {
		t.Fatalf("profile sync pair failed: code=%d stderr=%q out=%q", code, errOut, out)
	}
	profRes := decodeSyncEnvelope[syncPairResult](t, out, "sync.pair")
	if profRes.ProfileID != "prf_0123456789abcdef" {
		t.Fatalf("profile_id = %q, want prf_0123456789abcdef", profRes.ProfileID)
	}
}

func TestSyncCLIRejectionsAndEdgeCases(t *testing.T) {
	db := setupIsolatedSyncEnv(t)

	// Help / bare `yunshu sync`.
	for _, helpArgs := range [][]string{
		{"sync"},
		{"sync", "--help"},
		{"sync", "help"},
	} {
		code, out, errOut := runSyncCLI(t, db, helpArgs...)
		if code != cli.ExitOK || errOut != "" || !strings.Contains(out, "yunshu sync status") {
			t.Fatalf("help %v: code=%d stderr=%q out=%q", helpArgs, code, errOut, out)
		}
	}

	// Unknown subcommand.
	code, out, _ := runSyncCLI(t, db, "sync", "bogus", "--json")
	if code != cli.ExitInvalidInput || !strings.Contains(out, app.CodeInvalidArgument) {
		t.Fatalf("unknown subcommand: code=%d out=%q", code, out)
	}

	// Reject tg://socks, yunshu-proxy://, empty, missing, and malformed pairing URIs.
	for _, badArgs := range [][]string{
		{"sync", "pair", "--json"},
		{"sync", "pair", "--uri", "   ", "--json"},
		{"sync", "pair", "--uri", "tg://socks?server=1.2.3.4&port=1080", "--json"},
		{"sync", "pair", "--uri", "tg://socks://1.2.3.4:1080", "--json"},
		{"sync", "pair", "--uri", "yunshu-proxy://socks5://1.2.3.4:1080", "--json"},
		{"sync", "pair", "--uri", "https://hub.example.com/pair", "--json"},
		{"sync", "pair", "--uri", "yunshu-sync://v1", "--json"},
		{"sync", "pair", "--uri", "yunshu-sync://v1?data=not-valid!", "--json"},
		{"sync", "pair", "--uri", "yunshu-sync://v1?data=abc", "extra-arg", "--json"},
		{"sync", "status", "unexpected-arg", "--json"},
		{"sync", "push-pull", "unexpected-arg", "--json"},
	} {
		code, out, _ := runSyncCLI(t, db, badArgs...)
		if code != cli.ExitInvalidInput || !strings.Contains(out, app.CodeInvalidArgument) {
			t.Fatalf("badArgs %v: code=%d out=%q, want ExitInvalidInput/%s", badArgs, code, out, app.CodeInvalidArgument)
		}
	}

	// push-pull fails cleanly with PermissionDenied when E2E data key is locked.
	code, out, _ = runSyncCLI(t, db, "sync", "push-pull", "--json")
	if code != cli.ExitPermissionDenied || !strings.Contains(out, app.CodePermissionDenied) {
		t.Fatalf("locked push-pull: code=%d out=%q, want ExitPermissionDenied/%s", code, out, app.CodePermissionDenied)
	}
}
