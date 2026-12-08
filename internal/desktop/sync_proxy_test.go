package desktop

import (
	"context"
	"encoding/json"
	"io"
	"net"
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
	"yunshu/internal/obs"
)

func TestSyncProxyCRUDMaskingAndValidation(t *testing.T) {
	proxyDir := t.TempDir()
	t.Setenv("YUNSHU_SYNC_HUB_DIR", proxyDir)
	svc, _, logMgr := newTestService(t, openTestStore(t))

	// Default config.
	view, err := svc.GetSyncProxyConfig()
	if err != nil {
		t.Fatalf("GetSyncProxyConfig: %v", err)
	}
	if view.Enabled || !view.BypassPrivateLAN || view.ProxyForLANHub || len(view.Profiles) != 0 {
		t.Fatalf("unexpected default view: %+v", view)
	}

	// Save profile with password.
	view, err = svc.SaveSyncProxyProfile(netproxy.SaveProxyProfileRequest{
		Name:      "Home SOCKS5",
		Type:      netproxy.ProxyTypeSOCKS5,
		Host:      "127.0.0.1",
		Port:      7890,
		Username:  "alice",
		Password:  "topsecret-123",
		SetActive: true,
	})
	if err != nil {
		t.Fatalf("SaveSyncProxyProfile: %v", err)
	}
	if len(view.Profiles) != 1 || !view.Profiles[0].HasPassword || view.ActiveProfileID != view.Profiles[0].ID {
		t.Fatalf("unexpected saved view: %+v", view)
	}

	// Verify 0600 file and zero plaintext leak in view JSON & logs.
	cfgPath := filepath.Join(proxyDir, netproxy.ConfigFileName)
	info, err := os.Stat(cfgPath)
	if err != nil {
		t.Fatalf("stat %s: %v", cfgPath, err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("sync_proxy.json mode = %o, want 0600", info.Mode().Perm())
	}
	rawJSON, _ := json.Marshal(view)
	if strings.Contains(string(rawJSON), "topsecret-123") {
		t.Fatalf("view leaked plaintext secret: %s", rawJSON)
	}
	logs, _ := logMgr.QueryLogs(obs.LogFilter{Limit: 50})
	logsJSON, _ := json.Marshal(logs)
	if strings.Contains(string(logsJSON), "topsecret-123") {
		t.Fatalf("logs leaked plaintext secret: %s", logsJSON)
	}

	// Invalid save preserves prior profile.
	_, err = svc.SaveSyncProxyProfile(netproxy.SaveProxyProfileRequest{
		Name: "Broken",
		Type: netproxy.ProxyTypeHTTP,
		Host: "127.0.0.1",
		Port: 70000,
	})
	requireAppError(t, err, app.CodeInvalidArgument, false, "")

	afterInvalid, err := svc.GetSyncProxyConfig()
	if err != nil || len(afterInvalid.Profiles) != 1 || afterInvalid.Profiles[0].Port != 7890 {
		t.Fatalf("prior config mutated after validation error: %+v, %v", afterInvalid, err)
	}

	// Update settings with invalid profile returns NotFound.
	_, err = svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  "nonexistent",
		BypassPrivateLAN: true,
	})
	requireAppError(t, err, app.CodeNotFound, false, "")

	// Valid settings update + delete profile.
	view, err = svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  view.Profiles[0].ID,
		BypassPrivateLAN: true,
		BypassHosts:      []string{"*.corp.internal", "100.64.0.0/10"},
		ProxyForLANHub:   false,
	})
	if err != nil || !view.Enabled || len(view.BypassHosts) != 2 {
		t.Fatalf("UpdateSyncProxySettings = %+v, %v", view, err)
	}

	view, err = svc.DeleteSyncProxyProfile(view.Profiles[0].ID)
	if err != nil || len(view.Profiles) != 0 || view.Enabled || view.ActiveProfileID != "" {
		t.Fatalf("DeleteSyncProxyProfile = %+v, %v", view, err)
	}
	_, err = svc.DeleteSyncProxyProfile("missing")
	requireAppError(t, err, app.CodeNotFound, false, "")
}

func TestPingAllProxyProfilesUsesSavedSelection(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("YUNSHU_SYNC_HUB_DIR", dir)
	svc, _, _ := newTestService(t, openTestStore(t))
	if got, err := svc.PingAllProxyProfiles(""); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty profiles = %+v, %v", got, err)
	}
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer proxy.Close()
	addr := proxy.Listener.Addr().(*net.TCPAddr)
	for _, id := range []string{"other", "selected"} {
		_, err := svc.SaveSyncProxyProfile(netproxy.SaveProxyProfileRequest{
			ID: id, Name: id, Type: netproxy.ProxyTypeHTTP, Host: addr.IP.String(), Port: addr.Port,
			Password: "probe-config-test-value", SetActive: id == "selected",
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, enabled := range []bool{true, false} {
		_, err := svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{Enabled: enabled, ActiveProfileID: "selected"})
		if err != nil {
			t.Fatal(err)
		}
		results, err := svc.PingAllProxyProfiles("http://sync.invalid/healthz")
		if err != nil || len(results) != 2 {
			t.Fatalf("PingAllProxyProfiles returned %d profiles, %v", len(results), err)
		}
		selectedStatus := "available"
		if enabled {
			selectedStatus = "connected"
		}
		if results[0].Status != "available" || results[1].Status != selectedStatus || results[1].ProfileID != "selected" || !results[0].Reachable || !results[1].Reachable {
			t.Errorf("enabled=%t: unexpected profile statuses %+v", enabled, results)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, netproxy.ConfigFileName), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := svc.PingAllProxyProfiles("")
	requireAppError(t, err, app.CodeStorageUnavailable, true, "")
}

func TestSyncProxyProbeAndRelayAuthRequest(t *testing.T) {
	t.Setenv("YUNSHU_SYNC_HUB_DIR", t.TempDir())
	svc, _, logMgr := newTestService(t, openTestStore(t))

	var sawAuthHeader atomic.Value
	var sawBody atomic.Value
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		case "/v1/auth/login":
			b, _ := io.ReadAll(r.Body)
			sawBody.Store(string(b))
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"access_token":"tok_123"}`))
		case "/v1/sync/state":
			sawAuthHeader.Store(r.Header.Get("Authorization"))
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"server_seq":7}`))
		case "/v1/auth/huge":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(strings.Repeat("A", netproxy.MaxRelayResponseBodyBytes+128)))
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
		for k, vs := range resp.Header {
			for _, v := range vs {
				w.Header().Add(k, v)
			}
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
	}))
	defer proxySrv.Close()

	pu, _ := url.Parse(proxySrv.URL)
	pPort, _ := strconv.Atoi(pu.Port())

	view, err := svc.SaveSyncProxyProfile(netproxy.SaveProxyProfileRequest{
		Name:      "Mock HTTP Proxy",
		Type:      netproxy.ProxyTypeHTTP,
		Host:      pu.Hostname(),
		Port:      pPort,
		Username:  "proxyu",
		Password:  "proxypw!",
		SetActive: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	profID := view.Profiles[0].ID

	// 1. TestSyncProxy with BypassPrivateLAN=true reports direct_bypass and skips proxy.
	_, err = svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  profID,
		BypassPrivateLAN: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	resBypass, err := svc.TestSyncProxy(context.Background(), netproxy.TestProxyRequest{
		TargetURL: target.URL + "/healthz",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !resBypass.OK || resBypass.RouteDecision != "direct_bypass" || resBypass.StatusCode != 200 || proxyHits.Load() != 0 {
		t.Fatalf("unexpected bypass probe result: %+v, proxyHits=%d", resBypass, proxyHits.Load())
	}

	// 2. Disable BypassPrivateLAN -> routes through proxy.
	_, err = svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  profID,
		BypassPrivateLAN: false,
	})
	if err != nil {
		t.Fatal(err)
	}
	resProxy, err := svc.TestSyncProxy(context.Background(), netproxy.TestProxyRequest{
		TargetURL: target.URL + "/healthz",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !resProxy.OK || resProxy.RouteDecision != "proxy" || proxyHits.Load() != 1 {
		t.Fatalf("unexpected proxy probe result: %+v, proxyHits=%d", resProxy, proxyHits.Load())
	}
	if strings.Contains(resProxy.ProxySummary, "proxypw!") || strings.Contains(resProxy.ProxySummary, "proxyu") {
		t.Fatalf("ProxySummary leaked credentials: %q", resProxy.ProxySummary)
	}

	// 3. TestSyncProxy without TargetURL probes proxy TCP reachability cleanly.
	resNoTarget, err := svc.TestSyncProxy(context.Background(), netproxy.TestProxyRequest{ProfileID: profID})
	if err != nil || !resNoTarget.OK || resNoTarget.RouteDecision != "proxy" {
		t.Fatalf("TestSyncProxy without target = %+v, %v", resNoTarget, err)
	}

	// 4. RelayAuthRequest routes /v1/auth/* and /v1/sync/state through proxy and forwards bearer token.
	relayLogin, err := svc.RelayAuthRequest(netproxy.RelayRequest{
		Method: "POST",
		URL:    target.URL + "/v1/auth/login",
		Body:   `{"email":"demo@yunshu.app"}`,
	})
	if err != nil {
		t.Fatalf("RelayAuthRequest login: %v", err)
	}
	if relayLogin.StatusCode != 200 || !strings.Contains(relayLogin.Body, "tok_123") || proxyHits.Load() != 2 {
		t.Fatalf("relayLogin = %+v, hits=%d", relayLogin, proxyHits.Load())
	}
	if gotBody, _ := sawBody.Load().(string); gotBody != `{"email":"demo@yunshu.app"}` {
		t.Fatalf("relay body = %q", gotBody)
	}

	const secretBearer = "bearer-secret-xyz-987"
	relayState, err := svc.RelayAuthRequest(netproxy.RelayRequest{
		Method:      "GET",
		URL:         target.URL + "/v1/sync/state",
		BearerToken: secretBearer,
	})
	if err != nil || relayState.StatusCode != 200 || proxyHits.Load() != 3 {
		t.Fatalf("relayState = %+v, err=%v, hits=%d", relayState, err, proxyHits.Load())
	}
	if gotAuth, _ := sawAuthHeader.Load().(string); gotAuth != "Bearer "+secretBearer {
		t.Fatalf("Authorization = %q", gotAuth)
	}
	// Bearer token must never appear in logs.
	logs, _ := logMgr.QueryLogs(obs.LogFilter{Limit: 50})
	logsJSON, _ := json.Marshal(logs)
	if strings.Contains(string(logsJSON), secretBearer) {
		t.Fatalf("logs leaked bearer token: %s", logsJSON)
	}

	// 5. Reject disallowed schemes, paths, credentials, and oversized payloads.
	for _, badReq := range []netproxy.RelayRequest{
		{Method: "GET", URL: "file:///etc/passwd"},
		{Method: "GET", URL: target.URL + "/v1/admin"},
		{Method: "GET", URL: target.URL + "/v1/auth/../admin"},
		{Method: "GET", URL: target.URL + "//v1/auth/login"},
		{Method: "GET", URL: target.URL + "/v1/sync/state/"},
		{Method: "PUT", URL: target.URL + "/v1/auth/login"},
		{Method: "GET", URL: "http://u:p@127.0.0.1:8080/v1/sync/state"},
		{Method: "POST", URL: target.URL + "/v1/auth/login", Body: strings.Repeat("b", netproxy.MaxRelayRequestBodyBytes+1)},
	} {
		if _, err := svc.RelayAuthRequest(badReq); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("RelayAuthRequest(%+v) code = %q (%v), want %s", badReq, app.ErrorCode(err), err, app.CodeInvalidArgument)
		}
	}

	// Oversized response fails with CodeInvalidRange.
	if _, err := svc.RelayAuthRequest(netproxy.RelayRequest{
		Method: "GET",
		URL:    target.URL + "/v1/auth/huge",
	}); app.ErrorCode(err) != app.CodeInvalidRange {
		t.Fatalf("oversized response code = %q (%v), want %s", app.ErrorCode(err), err, app.CodeInvalidRange)
	}
}

func TestRelayAuthRequestDoesNotFollowRedirects(t *testing.T) {
	t.Setenv("YUNSHU_SYNC_HUB_DIR", t.TempDir())
	svc, _, _ := newTestService(t, openTestStore(t))

	var internalHits atomic.Int32
	internalAdmin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		internalHits.Add(1)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"admin":"leaked"}`))
	}))
	defer internalAdmin.Close()

	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/auth/login" {
			http.Redirect(w, r, internalAdmin.URL+"/v1/admin", http.StatusFound)
			return
		}
		http.NotFound(w, r)
	}))
	defer redirector.Close()

	resp, err := svc.RelayAuthRequest(netproxy.RelayRequest{
		Method:      "POST",
		URL:         redirector.URL + "/v1/auth/login",
		Body:        `{"email":"demo@yunshu.app"}`,
		BearerToken: "secret-bearer",
	})
	if err != nil {
		t.Fatalf("RelayAuthRequest redirect: %v", err)
	}
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("StatusCode = %d, want %d (redirect must not be followed)", resp.StatusCode, http.StatusFound)
	}
	if internalHits.Load() != 0 {
		t.Fatalf("internal admin endpoint was hit %d times via redirect", internalHits.Load())
	}
}

func TestSyncProxyTestConnectionDoesNotFollowRedirects(t *testing.T) {
	t.Setenv("YUNSHU_SYNC_HUB_DIR", t.TempDir())
	svc, _, _ := newTestService(t, openTestStore(t))

	var internalHits atomic.Int32
	internalAdmin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		internalHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer internalAdmin.Close()

	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, internalAdmin.URL+"/metadata", http.StatusFound)
	}))
	defer redirector.Close()

	res, err := svc.TestSyncProxy(context.Background(), netproxy.TestProxyRequest{
		TargetURL: redirector.URL + "/healthz",
	})
	if err != nil {
		t.Fatalf("TestSyncProxy redirect: %v", err)
	}
	if res.OK || res.StatusCode != http.StatusFound || internalHits.Load() != 0 {
		t.Fatalf("expected 302 redirect blocked/not followed, got res=%+v internalHits=%d", res, internalHits.Load())
	}
}
