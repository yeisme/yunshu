package netproxy_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/netproxy"
)

func TestProbeProxyEphemeralAndSSRFRedirectGuard(t *testing.T) {
	var internalHits atomic.Int32
	internalAdmin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		internalHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer internalAdmin.Close()

	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			w.WriteHeader(http.StatusOK)
		case "/redirect":
			http.Redirect(w, r, internalAdmin.URL+"/secret", http.StatusFound)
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

	// Ad-hoc ephemeral in-memory config (no store persistence).
	adhocCfg := netproxy.ProxyConfig{
		Enabled:          true,
		ActiveProfileID:  "__adhoc__",
		BypassPrivateLAN: false,
		Profiles: []netproxy.ProxyProfile{
			{
				ID:       "__adhoc__",
				Name:     "AdHoc HTTP",
				Type:     netproxy.ProxyTypeHTTP,
				Host:     pu.Hostname(),
				Port:     pPort,
				Username: "adhoc_u",
				Password: "adhoc_secret_password",
			},
		},
	}

	// 1. 200 OK through ephemeral proxy.
	resOK, err := netproxy.ProbeProxy(context.Background(), adhocCfg, netproxy.TestProxyRequest{
		TargetURL: target.URL + "/ok",
	}, fixedClock())
	if err != nil {
		t.Fatalf("ProbeProxy /ok: %v", err)
	}
	if !resOK.OK || resOK.RouteDecision != "proxy" || resOK.StatusCode != 200 || proxyHits.Load() != 1 {
		t.Fatalf("unexpected /ok result: %+v, hits=%d", resOK, proxyHits.Load())
	}
	if strings.Contains(resOK.ProxySummary, "adhoc_secret_password") {
		t.Fatalf("ProxySummary leaked secret: %q", resOK.ProxySummary)
	}

	// 2. 302 redirect is blocked and NOT followed to internal endpoint.
	resRedirect, err := netproxy.ProbeProxy(context.Background(), adhocCfg, netproxy.TestProxyRequest{
		TargetURL: target.URL + "/redirect",
	}, fixedClock())
	if err != nil {
		t.Fatalf("ProbeProxy /redirect: %v", err)
	}
	if resRedirect.OK || resRedirect.StatusCode != http.StatusFound || internalHits.Load() != 0 {
		t.Fatalf("redirect SSRF guard failed: res=%+v, internalHits=%d", resRedirect, internalHits.Load())
	}

	// 3. Missing ProfileID returns ErrProfileNotFound.
	if _, err := netproxy.ProbeProxy(context.Background(), adhocCfg, netproxy.TestProxyRequest{
		ProfileID: "missing",
	}, fixedClock()); !errors.Is(err, netproxy.ErrProfileNotFound) {
		t.Fatalf("expected ErrProfileNotFound, got %v", err)
	}

	// 4. Empty TargetURL with active proxy probes TCP reachability.
	resTCP, err := netproxy.ProbeProxy(context.Background(), adhocCfg, netproxy.TestProxyRequest{}, fixedClock())
	if err != nil || !resTCP.OK || resTCP.RouteDecision != "proxy" {
		t.Fatalf("ProbeProxy TCP = %+v, err=%v", resTCP, err)
	}
}

func TestProbeAllProfilesBoundedParallelAndOrdered(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	entered := make(chan struct{}, 12)
	release := make(chan struct{})
	closed := make(chan struct{}, 12)
	proxy := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		entered <- struct{}{}
		select {
		case <-release:
			w.WriteHeader(http.StatusNoContent)
		case <-r.Context().Done():
		}
	}))
	proxy.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateClosed {
			closed <- struct{}{}
		}
	}
	proxy.Start()
	defer proxy.Close()
	defer cancel()
	addr := proxy.Listener.Addr().(*net.TCPAddr)
	cfg := netproxy.ProxyConfig{Enabled: true, ActiveProfileID: "7"}
	for i := range 12 {
		cfg.Profiles = append(cfg.Profiles, netproxy.ProxyProfile{
			ID: strconv.Itoa(i), Name: "Proxy " + strconv.Itoa(i), Type: netproxy.ProxyTypeHTTP,
			Host: addr.IP.String(), Port: addr.Port, Password: "probe-test-secret",
		})
	}
	cfg.Profiles[8].Host = "u:probe-test-secret@invalid"
	done := make(chan []netproxy.ProxyProfileProbeResult, 1)
	go func() { done <- netproxy.ProbeAllProfiles(ctx, cfg, "http://target.invalid/", fixedClock()) }()
	for range 6 {
		awaitProbeEvent(t, entered)
	}
	select {
	case <-entered:
		t.Fatal("a seventh request started before a probe slot was released")
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	results := <-done
	if len(results) != len(cfg.Profiles) {
		t.Fatalf("got %d results", len(results))
	}
	for i, result := range results {
		p := cfg.Profiles[i]
		if result.ProfileID != p.ID || result.Name != p.Name || result.Port != p.Port || result.Type != p.Type {
			t.Fatalf("incorrect metadata for index %d", i)
		}
		if i == 8 {
			if result.Reachable || result.Status != "unreachable" || !strings.Contains(result.Error, "配置无效") {
				t.Fatalf("expected invalid profile diagnostic at index %d", i)
			}
			continue
		}
		want := "available"
		if p.ID == cfg.ActiveProfileID {
			want = "connected"
		}
		if result.Status != want || !result.Reachable || result.Error != "" || result.Host != addr.IP.String() {
			t.Errorf("index %d: got status %q, error %q", i, result.Status, result.Error)
		}
		awaitProbeEvent(t, closed)
	}
	b, err := json.Marshal(results)
	if err != nil || strings.Contains(string(b), "probe-test-secret") {
		t.Fatal("probe results failed credential-safe JSON serialization")
	}
}

func awaitProbeEvent(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for probe connection")
	}
}

func TestProbeAllProfilesEmptyAndCanceled(t *testing.T) {
	if got := netproxy.ProbeAllProfiles(t.Context(), netproxy.DefaultConfig(), "", fixedClock()); got == nil || len(got) != 0 {
		t.Fatalf("empty config returned %#v", got)
	}
	entered := make(chan struct{}, 20)
	exited := make(chan struct{}, 20)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		entered <- struct{}{}
		<-r.Context().Done()
		exited <- struct{}{}
	}))
	defer target.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	cfg := netproxy.DefaultConfig()
	for i := range 20 {
		cfg.Profiles = append(cfg.Profiles, netproxy.ProxyProfile{ID: strconv.Itoa(i), Name: "Direct", Type: netproxy.ProxyTypeDirect})
	}
	done := make(chan []netproxy.ProxyProfileProbeResult, 1)
	go func() { done <- netproxy.ProbeAllProfiles(ctx, cfg, target.URL, fixedClock()) }()
	for range 6 {
		awaitProbeEvent(t, entered)
	}
	cancel()
	select {
	case results := <-done:
		if len(results) != len(cfg.Profiles) {
			t.Fatalf("got %d results after cancellation", len(results))
		}
		for i, result := range results {
			if result.ProfileID != cfg.Profiles[i].ID || result.Reachable || result.Status != "unreachable" || !strings.Contains(result.Error, "取消") {
				t.Fatalf("canceled result %d = %+v", i, result)
			}
		}
	case <-time.After(time.Second):
		t.Fatal("cancellation did not release the probe workers")
	}
	for range 6 {
		awaitProbeEvent(t, exited)
	}
	if len(entered) != 0 {
		t.Fatal("queued probes reached the server after cancellation")
	}
}

func TestProbeAllProfilesTimeoutClosesStalledSOCKSHandshake(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	closed := make(chan struct{})
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = io.Copy(io.Discard, conn) // Never answer the SOCKS greeting.
		close(closed)
	}()
	port := ln.Addr().(*net.TCPAddr).Port
	cfg := netproxy.ProxyConfig{Profiles: []netproxy.ProxyProfile{{
		ID: "slow", Name: "Slow", Type: netproxy.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: port,
	}}}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	result := netproxy.ProbeAllProfiles(ctx, cfg, "http://target.invalid/", fixedClock())[0]
	if ctx.Err() != nil || result.Reachable || !strings.Contains(result.Error, "超时") {
		t.Fatalf("per-profile timeout: %+v, outer context %v", result, ctx.Err())
	}
	awaitProbeEvent(t, closed)
}

func TestProbeProxyRequiresNonNilClock(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Fatal("ProbeProxy(..., nil) must panic")
		}
	}()
	_, _ = netproxy.ProbeProxy(context.Background(), netproxy.DefaultConfig(), netproxy.TestProxyRequest{}, nil)
}
