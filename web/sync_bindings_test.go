package main

import (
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

	"yunshu/internal/app"
	"yunshu/internal/netproxy"
	"yunshu/internal/syncclient"
)

func TestSyncBindingsDemoIsolationAndReadQueries(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)
	t.Cleanup(func() { setSyncClient(nil) })

	// 1. Demo dataset mode rejects Sync.PushPull with YUNSHU_PERMISSION_DENIED,
	//    and returns safe empty Status/Conflicts with nil LastSyncedAt (unknown -> "—").
	useDataset(t, "demo")
	if _, err := (Sync{}).PushPull(); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo Sync.PushPull: expected YUNSHU_PERMISSION_DENIED, got %v", err)
	}
	demoSt, err := (Sync{}).Status()
	if err != nil {
		t.Fatalf("demo Sync.Status: %v", err)
	}
	if demoSt.LastSyncedAt != nil || demoSt.Authenticated || demoSt.Configured {
		t.Fatalf("unexpected demo Sync.Status: %+v", demoSt)
	}
	demoConfs, err := (Sync{}).Conflicts()
	if err != nil || len(demoConfs) != 0 {
		t.Fatalf("unexpected demo Sync.Conflicts: %+v err=%v", demoConfs, err)
	}

	// 2. Real mode exposes Sync.Status & Sync.Conflicts cleanly using memory keychain in test.
	useDataset(t, "real")
	cli, err := syncclient.New(s, syncclient.Config{
		Keychain: syncclient.NewMemoryKeychain(),
	})
	if err != nil {
		t.Fatalf("syncclient.New: %v", err)
	}
	setSyncClient(cli)

	if _, err := (Ledger{}).CreateEntry(app.WriteRequest{
		IdempotencyKey: "sync-bind-entry-1",
		AmountMinor:    3900,
		Currency:       "CNY",
	}); err != nil {
		t.Fatalf("Ledger.CreateEntry: %v", err)
	}

	realSt, err := (Sync{}).Status()
	if err != nil {
		t.Fatalf("real Sync.Status: %v", err)
	}
	if realSt.PendingChanges != 1 || realSt.LastSyncedAt != nil || realSt.ConflictCount != 0 {
		t.Fatalf("unexpected real Sync.Status: %+v", realSt)
	}
	realConfs, err := (Sync{}).Conflicts()
	if err != nil || len(realConfs) != 0 {
		t.Fatalf("unexpected real Sync.Conflicts: %+v err=%v", realConfs, err)
	}
}

func TestSyncProxyBindingsCRUDMaskingAndValidation(t *testing.T) {
	proxyDir := t.TempDir()
	t.Setenv("YUNSHU_SYNC_HUB_DIR", proxyDir)
	s := testStore(t)
	installTestStore(t, s)
	t.Cleanup(func() { setSyncClient(nil) })

	// 1. Default config starts disabled with BypassPrivateLAN=true.
	cfg, err := (SyncProxy{}).Config()
	if err != nil {
		t.Fatalf("SyncProxy.Config: %v", err)
	}
	if cfg.Enabled || !cfg.BypassPrivateLAN || cfg.ProxyForLANHub || len(cfg.Profiles) != 0 {
		t.Fatalf("unexpected default SyncProxy.Config: %+v", cfg)
	}

	// 2. SaveProfile creates profile, masks password (has_password=true only), and writes 0600 file in temp dir.
	const secretPass = "binding-secret-pw!"
	cfg, err = (SyncProxy{}).SaveProfile(netproxy.SaveProxyProfileRequest{
		Name:      "Office SOCKS5",
		Type:      netproxy.ProxyTypeSOCKS5,
		Host:      "127.0.0.1",
		Port:      1080,
		Username:  "bob",
		Password:  secretPass,
		SetActive: true,
	})
	if err != nil {
		t.Fatalf("SyncProxy.SaveProfile: %v", err)
	}
	if len(cfg.Profiles) != 1 || !cfg.Profiles[0].HasPassword || cfg.ActiveProfileID != cfg.Profiles[0].ID {
		t.Fatalf("unexpected saved SyncProxy profile: %+v", cfg)
	}
	viewJSON, _ := json.Marshal(cfg)
	if strings.Contains(string(viewJSON), secretPass) {
		t.Fatalf("SyncProxy.SaveProfile leaked password in view JSON: %s", viewJSON)
	}
	cfgPath := filepath.Join(proxyDir, netproxy.ConfigFileName)
	info, err := os.Stat(cfgPath)
	if err != nil {
		t.Fatalf("stat %s: %v", cfgPath, err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("sync_proxy.json perm = %o, want 0600", info.Mode().Perm())
	}

	// 3. Invalid profiles/settings fail with YUNSHU_INVALID_ARGUMENT / YUNSHU_NOT_FOUND without corrupting state.
	if _, err := (SyncProxy{}).SaveProfile(netproxy.SaveProxyProfileRequest{
		Name: "Bad Port",
		Type: netproxy.ProxyTypeHTTP,
		Host: "127.0.0.1",
		Port: 0,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("invalid port error = %v, want %s", err, app.CodeInvalidArgument)
	}
	if _, err := (SyncProxy{}).SaveProfile(netproxy.SaveProxyProfileRequest{
		Name: "Missing Host",
		Type: netproxy.ProxyTypeHTTP,
		Host: "",
		Port: 8080,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("missing host error = %v, want %s", err, app.CodeInvalidArgument)
	}
	if _, err := (SyncProxy{}).UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  "missing-profile",
		BypassPrivateLAN: true,
	}); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("missing active profile error = %v, want %s", err, app.CodeNotFound)
	}

	// 4. UpdateSettings & DeleteProfile round-trip cleanly.
	cfg, err = (SyncProxy{}).UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  cfg.Profiles[0].ID,
		BypassPrivateLAN: true,
		BypassHosts:      []string{"*.corp.local", "192.168.50.0/24"},
		ProxyForLANHub:   false,
	})
	if err != nil || !cfg.Enabled || len(cfg.BypassHosts) != 2 {
		t.Fatalf("SyncProxy.UpdateSettings = %+v, err=%v", cfg, err)
	}
	cfg, err = (SyncProxy{}).DeleteProfile(cfg.Profiles[0].ID)
	if err != nil || len(cfg.Profiles) != 0 || cfg.Enabled || cfg.ActiveProfileID != "" {
		t.Fatalf("SyncProxy.DeleteProfile = %+v, err=%v", cfg, err)
	}
	if _, err := (SyncProxy{}).DeleteProfile("nonexistent"); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("delete missing profile error = %v, want %s", err, app.CodeNotFound)
	}
}

func TestSyncProxyBindingsProbeLANBypassAndRelayAllowlist(t *testing.T) {
	t.Setenv("YUNSHU_SYNC_HUB_DIR", t.TempDir())
	s := testStore(t)
	installTestStore(t, s)
	t.Cleanup(func() { setSyncClient(nil) })

	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		case "/v1/auth/login":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"access_token":"tok_bind"}`))
		case "/v1/sync/state":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"server_seq":3}`))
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
		for k, vs := range r.Header {
			for _, v := range vs {
				req.Header.Add(k, v)
			}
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

	cfg, err := (SyncProxy{}).SaveProfile(netproxy.SaveProxyProfileRequest{
		Name:      "Binding HTTP Proxy",
		Type:      netproxy.ProxyTypeHTTP,
		Host:      pu.Hostname(),
		Port:      pPort,
		Username:  "u1",
		Password:  "p1secret",
		SetActive: true,
	})
	if err != nil {
		t.Fatalf("SyncProxy.SaveProfile: %v", err)
	}
	profID := cfg.Profiles[0].ID

	// 1. LAN / loopback target with BypassPrivateLAN=true routes direct_bypass (0 proxy hits).
	if _, err := (SyncProxy{}).UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  profID,
		BypassPrivateLAN: true,
		ProxyForLANHub:   false,
	}); err != nil {
		t.Fatal(err)
	}
	bypassProbe, err := (SyncProxy{}).TestConnection(netproxy.TestProxyRequest{
		TargetURL: target.URL + "/healthz",
	})
	if err != nil || !bypassProbe.OK || bypassProbe.RouteDecision != "direct_bypass" || proxyHits.Load() != 0 {
		t.Fatalf("LAN bypass probe = %+v, err=%v, hits=%d", bypassProbe, err, proxyHits.Load())
	}

	// 2. ForLANHub=true with ProxyForLANHub=false always bypasses even when BypassPrivateLAN=false.
	if _, err := (SyncProxy{}).UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  profID,
		BypassPrivateLAN: false,
		ProxyForLANHub:   false,
	}); err != nil {
		t.Fatal(err)
	}
	hubBypassProbe, err := (SyncProxy{}).TestConnection(netproxy.TestProxyRequest{
		TargetURL: target.URL + "/healthz",
		ForLANHub: true,
	})
	if err != nil || !hubBypassProbe.OK || hubBypassProbe.RouteDecision != "direct_bypass" || proxyHits.Load() != 0 {
		t.Fatalf("LAN hub bypass probe = %+v, err=%v, hits=%d", hubBypassProbe, err, proxyHits.Load())
	}

	// 3. With BypassPrivateLAN=false and ForLANHub=false, probe and RelayAuthRequest route via proxy.
	proxyProbe, err := (SyncProxy{}).TestConnection(netproxy.TestProxyRequest{
		TargetURL: target.URL + "/healthz",
	})
	if err != nil || !proxyProbe.OK || proxyProbe.RouteDecision != "proxy" || proxyHits.Load() != 1 {
		t.Fatalf("proxy probe = %+v, err=%v, hits=%d", proxyProbe, err, proxyHits.Load())
	}
	if strings.Contains(proxyProbe.ProxySummary, "p1secret") || strings.Contains(proxyProbe.ProxySummary, "u1") {
		t.Fatalf("ProxySummary leaked credentials: %q", proxyProbe.ProxySummary)
	}

	relayAuth, err := (SyncProxy{}).RelayAuthRequest(netproxy.RelayRequest{
		Method: "POST",
		URL:    target.URL + "/v1/auth/login",
		Body:   `{"email":"test@yunshu.app"}`,
	})
	if err != nil || relayAuth.StatusCode != 200 || !strings.Contains(relayAuth.Body, "tok_bind") || proxyHits.Load() != 2 {
		t.Fatalf("RelayAuthRequest /v1/auth/login = %+v, err=%v, hits=%d", relayAuth, err, proxyHits.Load())
	}

	relayState, err := (SyncProxy{}).RelayAuthRequest(netproxy.RelayRequest{
		Method:      "GET",
		URL:         target.URL + "/v1/sync/state",
		BearerToken: "tok_bind",
	})
	if err != nil || relayState.StatusCode != 200 || !strings.Contains(relayState.Body, `"server_seq":3`) || proxyHits.Load() != 3 {
		t.Fatalf("RelayAuthRequest /v1/sync/state = %+v, err=%v, hits=%d", relayState, err, proxyHits.Load())
	}

	// 4. Disallowed relay paths/schemes/methods are rejected cleanly.
	for _, bad := range []netproxy.RelayRequest{
		{Method: "GET", URL: target.URL + "/v1/entries"},
		{Method: "GET", URL: "file:///etc/passwd"},
		{Method: "DELETE", URL: target.URL + "/v1/auth/logout"},
		{Method: "GET", URL: target.URL + "/v1/auth/../secret"},
	} {
		if _, err := (SyncProxy{}).RelayAuthRequest(bad); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("RelayAuthRequest(%+v) code = %q (%v), want %s", bad, app.ErrorCode(err), err, app.CodeInvalidArgument)
		}
	}
}
