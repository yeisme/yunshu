package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
)

func runProxyCLI(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := runYunshu(context.Background(), args, cli.Options{
		Stdout: &stdout,
		Stderr: &stderr,
		Clock:  func() time.Time { return time.Date(2026, 11, 25, 12, 0, 0, 0, model.Shanghai) },
	})
	return code, stdout.String(), stderr.String()
}

func decodeProxyEnvelope[T any](t *testing.T, raw string, wantScope string) T {
	t.Helper()
	var env model.Envelope[T]
	if err := json.Unmarshal([]byte(raw), &env); err != nil {
		t.Fatalf("unmarshal proxy envelope: %v\nraw=%s", err, raw)
	}
	if env.Error != nil || env.Data == nil {
		t.Fatalf("expected success envelope, got err=%+v raw=%s", env.Error, raw)
	}
	if env.DataScope != wantScope {
		t.Fatalf("data_scope = %q, want %q", env.DataScope, wantScope)
	}
	return *env.Data
}

func TestProxyCLINonLedgerProfileIsolationAndConfigDirPrecedence(t *testing.T) {
	// Point HOME / config / YUNSHU_DB to broken/non-existent paths to prove `proxy`
	// never resolves active ledger profiles or opens SQLite.
	isolated := t.TempDir()
	t.Setenv("HOME", isolated)
	t.Setenv("XDG_CONFIG_HOME", isolated)
	t.Setenv("AppData", isolated)
	t.Setenv("YUNSHU_AGENT_VAULT_DIR", filepath.Join(isolated, "vault"))
	t.Setenv("YUNSHU_DB", filepath.Join(isolated, "missing_dir", "nonexistent.db"))

	envDir := filepath.Join(isolated, "env-proxy")
	flagDir := filepath.Join(isolated, "flag-proxy")
	t.Setenv("YUNSHU_SYNC_HUB_DIR", envDir)

	if usesActiveProfile([]string{"proxy", "status"}) {
		t.Fatal("usesActiveProfile must return false for proxy")
	}
	if !usesActiveProfile([]string{"tasks", "list"}) {
		t.Fatal("usesActiveProfile must return true for tasks")
	}

	// 1. Both `--proxy-dir <dir>` before and after `proxy` override YUNSHU_SYNC_HUB_DIR.
	code, out, errOut := runProxyCLI(t, "--proxy-dir", flagDir, "proxy", "save", "--name", "Flag Proxy", "--type", "socks5", "--host", "127.0.0.1", "--port", "7890", "--username", "alice", "--password", "super-secret-pw!", "--activate", "--json")
	if code != cli.ExitOK || errOut != "" {
		t.Fatalf("proxy save failed: code=%d stderr=%q out=%q", code, errOut, out)
	}
	if strings.Contains(out, "super-secret-pw!") {
		t.Fatalf("proxy save leaked plaintext password: %s", out)
	}
	savedView := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.save")
	if len(savedView.Profiles) != 1 || !savedView.Profiles[0].HasPassword || savedView.ActiveProfileID != savedView.Profiles[0].ID {
		t.Fatalf("unexpected saved proxy view: %+v", savedView)
	}
	profID := savedView.Profiles[0].ID

	// Verify sync_proxy.json written to flagDir (not envDir) with 0600 permissions.
	cfgPath := filepath.Join(flagDir, netproxy.ConfigFileName)
	info, err := os.Stat(cfgPath)
	if err != nil {
		t.Fatalf("expected sync_proxy.json at %s: %v", cfgPath, err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("sync_proxy.json perm = %o, want 0600", info.Mode().Perm())
	}
	if _, err := os.Stat(filepath.Join(envDir, netproxy.ConfigFileName)); !os.IsNotExist(err) {
		t.Fatalf("envDir must remain unused when --proxy-dir is passed")
	}

	// Trailing `--proxy-dir=<dir>` + alias `config` works identically.
	code, out, _ = runProxyCLI(t, "proxy", "config", "--proxy-dir="+flagDir, "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy config failed: code=%d out=%s", code, out)
	}
	cfgView := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.status")
	if len(cfgView.Profiles) != 1 || cfgView.Profiles[0].ID != profID || strings.Contains(out, "super-secret-pw!") {
		t.Fatalf("unexpected proxy config view: %+v", cfgView)
	}

	// Fallback to YUNSHU_SYNC_HUB_DIR when --proxy-dir is omitted.
	code, out, _ = runProxyCLI(t, "proxy", "status", "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy status env fallback failed: code=%d out=%s", code, out)
	}
	envView := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.status")
	if len(envView.Profiles) != 0 {
		t.Fatalf("expected empty default config in envDir, got %+v", envView)
	}

	// 2. Enable / disable / use / bypass preserve unspecified fields.
	code, out, _ = runProxyCLI(t, "proxy", "use", "--id", profID, "--proxy-dir", flagDir, "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy use failed: %d %s", code, out)
	}
	usedView := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.use")
	if !usedView.Enabled || usedView.ActiveProfileID != profID {
		t.Fatalf("proxy use mismatch: %+v", usedView)
	}

	code, out, _ = runProxyCLI(t, "proxy", "bypass", "--proxy-dir", flagDir, "--bypass-hosts", "*.corp.internal,100.64.0.0/10", "--proxy-for-lan-hub", "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy bypass failed: %d %s", code, out)
	}
	bypassView := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.bypass")
	if !bypassView.BypassPrivateLAN || !bypassView.ProxyForLANHub || len(bypassView.BypassHosts) != 2 {
		t.Fatalf("proxy bypass mismatch: %+v", bypassView)
	}

	// Update only bypass-private-lan=false, verifying bypass_hosts and proxy_for_lan_hub are preserved.
	code, out, _ = runProxyCLI(t, "proxy", "bypass", "--proxy-dir", flagDir, "--bypass-private-lan=false", "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy bypass partial update failed: %d %s", code, out)
	}
	bypassPartial := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.bypass")
	if bypassPartial.BypassPrivateLAN || !bypassPartial.ProxyForLANHub || len(bypassPartial.BypassHosts) != 2 {
		t.Fatalf("proxy bypass did not preserve unspecified fields: %+v", bypassPartial)
	}

	// Space-separated bool flags (`--bypass-private-lan true`, `--proxy-for-lan-hub false`, and vice versa).
	code, out, _ = runProxyCLI(t, "proxy", "bypass", "--proxy-dir", flagDir, "--bypass-private-lan", "true", "--proxy-for-lan-hub", "false", "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy bypass space bools (true/false) failed: %d %s", code, out)
	}
	bypassSpace1 := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.bypass")
	if !bypassSpace1.BypassPrivateLAN || bypassSpace1.ProxyForLANHub || len(bypassSpace1.BypassHosts) != 2 {
		t.Fatalf("proxy bypass space bools (true/false) mismatch: %+v", bypassSpace1)
	}
	code, out, _ = runProxyCLI(t, "proxy", "bypass", "--proxy-dir", flagDir, "--bypass-private-lan", "false", "--proxy-for-lan-hub", "true", "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy bypass space bools (false/true) failed: %d %s", code, out)
	}
	bypassSpace2 := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.bypass")
	if bypassSpace2.BypassPrivateLAN || !bypassSpace2.ProxyForLANHub || len(bypassSpace2.BypassHosts) != 2 {
		t.Fatalf("proxy bypass space bools (false/true) mismatch: %+v", bypassSpace2)
	}

	code, out, _ = runProxyCLI(t, "proxy", "disable", "--proxy-dir", flagDir, "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy disable failed: %d %s", code, out)
	}
	if disabled := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.disable"); disabled.Enabled {
		t.Fatalf("expected enabled=false, got %+v", disabled)
	}

	code, out, _ = runProxyCLI(t, "proxy", "enable", "--proxy-dir", flagDir, "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy enable failed: %d %s", code, out)
	}
	if enabled := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.enable"); !enabled.Enabled || enabled.ActiveProfileID != profID {
		t.Fatalf("expected enabled=true with active profile, got %+v", enabled)
	}

	// Clear password via save --clear-password.
	code, out, _ = runProxyCLI(t, "proxy", "save", "--proxy-dir", flagDir, "--id", profID, "--name", "Flag Proxy", "--type", "socks5", "--host", "127.0.0.1", "--port", "7890", "--clear-password", "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy save clear-password failed: %d %s", code, out)
	}
	clearedView := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.save")
	if clearedView.Profiles[0].HasPassword {
		t.Fatalf("expected has_password=false after --clear-password")
	}

	// Delete profile.
	code, out, _ = runProxyCLI(t, "proxy", "delete", "--proxy-dir", flagDir, "--id", profID, "--json")
	if code != cli.ExitOK {
		t.Fatalf("proxy delete failed: %d %s", code, out)
	}
	deletedView := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.delete")
	if len(deletedView.Profiles) != 0 || deletedView.Enabled || deletedView.ActiveProfileID != "" {
		t.Fatalf("unexpected view after delete: %+v", deletedView)
	}
}

func TestProxyCLIProbePersistedAdHocAndValidation(t *testing.T) {
	proxyDir := t.TempDir()

	var internalHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		case "/redir":
			http.Redirect(w, r, "/internal", http.StatusFound)
		case "/internal":
			internalHits.Add(1)
			w.WriteHeader(http.StatusOK)
		default:
			http.NotFound(w, r)
		}
	}))
	defer target.Close()

	var proxyHits atomic.Int32
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxyHits.Add(1)
		req, err := http.NewRequestWithContext(r.Context(), r.Method, r.URL.String(), r.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		resp, err := http.DefaultTransport.RoundTrip(req)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
	}))
	defer proxySrv.Close()

	pu, _ := url.Parse(proxySrv.URL)
	pPort, _ := strconv.Atoi(pu.Port())

	// 1. Ad-hoc test succeeds without persisting sync_proxy.json or leaking password.
	code, out, errOut := runProxyCLI(t, "--proxy-dir", proxyDir, "proxy", "test",
		"--type", "http", "--host", pu.Hostname(), "--port", strconv.Itoa(pPort),
		"--username", "adhocuser", "--password", "adhoc-secret-999",
		"--target-url", target.URL+"/healthz", "--json")
	if code != cli.ExitOK || errOut != "" {
		t.Fatalf("adhoc proxy test failed: code=%d stderr=%q out=%q", code, errOut, out)
	}
	if strings.Contains(out, "adhoc-secret-999") || strings.Contains(out, "adhocuser") {
		t.Fatalf("proxy test leaked adhoc credentials: %s", out)
	}
	resAdhoc := decodeProxyEnvelope[netproxy.ProxyTestResult](t, out, "proxy.test")
	if !resAdhoc.OK || resAdhoc.RouteDecision != "direct_bypass" || resAdhoc.StatusCode != 200 {
		t.Fatalf("unexpected adhoc probe result: %+v", resAdhoc)
	}
	if _, err := os.Stat(filepath.Join(proxyDir, netproxy.ConfigFileName)); !os.IsNotExist(err) {
		t.Fatalf("adhoc proxy test must not persist sync_proxy.json")
	}

	// 2. Save profile + disable LAN bypass -> test routes through mock proxy.
	code, out, _ = runProxyCLI(t, "--proxy-dir", proxyDir, "proxy", "save", "--name", "Mock", "--type", "http", "--host", pu.Hostname(), "--port", strconv.Itoa(pPort), "--activate", "--json")
	if code != cli.ExitOK {
		t.Fatalf("save failed: %d %s", code, out)
	}
	saved := decodeProxyEnvelope[netproxy.ProxyConfigView](t, out, "proxy.save")
	profID := saved.Profiles[0].ID

	if c, _, _ := runProxyCLI(t, "--proxy-dir", proxyDir, "proxy", "bypass", "--bypass-private-lan=false"); c != cli.ExitOK {
		t.Fatalf("bypass update failed")
	}
	if c, _, _ := runProxyCLI(t, "--proxy-dir", proxyDir, "proxy", "enable", "--id", profID); c != cli.ExitOK {
		t.Fatalf("enable failed")
	}

	code, out, _ = runProxyCLI(t, "--proxy-dir", proxyDir, "proxy", "test", "--id", profID, "--target-url", target.URL+"/healthz", "--json")
	if code != cli.ExitOK {
		t.Fatalf("persisted proxy test failed: %d %s", code, out)
	}
	resProxy := decodeProxyEnvelope[netproxy.ProxyTestResult](t, out, "proxy.test")
	if !resProxy.OK || resProxy.RouteDecision != "proxy" || proxyHits.Load() != 1 {
		t.Fatalf("expected routed proxy probe, got %+v proxyHits=%d", resProxy, proxyHits.Load())
	}

	// 3. Redirect target is blocked (no SSRF redirect following).
	code, out, _ = runProxyCLI(t, "--proxy-dir", proxyDir, "proxy", "test", "--id", profID, "--target-url", target.URL+"/redir", "--json")
	if code != cli.ExitOK {
		t.Fatalf("redirect probe command failed: %d %s", code, out)
	}
	resRedir := decodeProxyEnvelope[netproxy.ProxyTestResult](t, out, "proxy.test")
	if resRedir.OK || resRedir.StatusCode != http.StatusFound || internalHits.Load() != 0 {
		t.Fatalf("redirect must not be followed: res=%+v internalHits=%d", resRedir, internalHits.Load())
	}

	// 4. Negative cases.
	for _, tc := range []struct {
		want int
		args []string
	}{
		{cli.ExitInvalidInput, []string{"proxy", "unknown"}},
		{cli.ExitInvalidInput, []string{"--proxy-dir", proxyDir, "proxy", "save", "--name", "bad", "--type", "ftp", "--host", "1.2.3.4", "--port", "80"}},
		{cli.ExitInvalidInput, []string{"--proxy-dir", proxyDir, "proxy", "save", "--name", "bad", "--type", "http", "--host", "1.2.3.4", "--port", "80", "--password", "pw", "--clear-password"}},
		{cli.ExitInvalidInput, []string{"--proxy-dir", proxyDir, "proxy", "test", "--id", profID, "--type", "http", "--host", "1.2.3.4", "--port", "80"}},
		{cli.ExitInvalidInput, []string{"--proxy-dir", proxyDir, "proxy", "test", "--type", "http", "--host", "bad host", "--port", "80"}},
		{cli.ExitInvalidInput, []string{"--proxy-dir", proxyDir, "proxy", "use", "--id", "px_missing"}},
		{cli.ExitInvalidInput, []string{"--proxy-dir", proxyDir, "proxy", "delete", "--id", "px_missing"}},
	} {
		c, stdout, stderr := runProxyCLI(t, append(tc.args, "--json")...)
		if c != tc.want {
			t.Fatalf("%v: exit=%d, want %d; stdout=%s stderr=%s", tc.args, c, tc.want, stdout, stderr)
		}
		if strings.Contains(stdout, "adhoc-secret-999") {
			t.Fatalf("error leaked password: %s", stdout)
		}
	}
	// Check ErrProfileNotFound returns YUNSHU_NOT_FOUND in error envelope.
	_, outMissing, _ := runProxyCLI(t, "--proxy-dir", proxyDir, "proxy", "delete", "--id", "px_missing", "--json")
	var errEnv model.Envelope[any]
	if err := json.Unmarshal([]byte(outMissing), &errEnv); err != nil || errEnv.Error == nil || errEnv.Error.Code != app.CodeNotFound {
		t.Fatalf("expected YUNSHU_NOT_FOUND for missing profile delete, got %s", outMissing)
	}
}
