package netproxy_test

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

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

func TestProbeProxyRequiresNonNilClock(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Fatal("ProbeProxy(..., nil) must panic")
		}
	}()
	_, _ = netproxy.ProbeProxy(context.Background(), netproxy.DefaultConfig(), netproxy.TestProxyRequest{}, nil)
}
