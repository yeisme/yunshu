package syncclient_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/netproxy"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
)

func TestClientApplyProxyConfigRoutingAndConcurrency(t *testing.T) {
	st, err := store.OpenStore(filepath.Join(t.TempDir(), "sync.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()

	// Target sync server returning /v1/sync/state 200.
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/sync/state" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"user_id":"u1","server_seq":42,"total_entities":1,"active_entities":1,"voided_entities":0,"entity_counts":{},"device_count":1}`))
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

	kc := syncclient.NewMemoryKeychain()
	cli, err := syncclient.New(st, syncclient.Config{
		ServerURL: target.URL,
		Keychain:  kc,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cli.Custody().StoreSession("u1", "d1", "access-tok", time.Now().Add(time.Hour), "refresh-tok"); err != nil {
		t.Fatal(err)
	}

	// 1. Proxy enabled with BypassPrivateLAN=false routes Status(/v1/sync/state) via proxy.
	proxyCfg := netproxy.ProxyConfig{
		Enabled:          true,
		ActiveProfileID:  "p1",
		BypassPrivateLAN: false,
		Profiles: []netproxy.ProxyProfile{
			{ID: "p1", Name: "HTTP", Type: netproxy.ProxyTypeHTTP, Host: pu.Hostname(), Port: pPort},
		},
	}
	if err := cli.ApplyProxyConfig(proxyCfg); err != nil {
		t.Fatalf("ApplyProxyConfig: %v", err)
	}
	stRes, err := cli.Status(context.Background())
	if err != nil || stRes.ServerSeq != 42 {
		t.Fatalf("Status via proxy = %+v, %v", stRes, err)
	}
	if proxyHits.Load() != 1 {
		t.Fatalf("expected 1 proxy hit, got %d", proxyHits.Load())
	}

	// 2. Enabling BypassPrivateLAN bypasses proxy for 127.0.0.1 target.
	bypassCfg := proxyCfg.Clone()
	bypassCfg.BypassPrivateLAN = true
	if err := cli.ApplyProxyConfig(bypassCfg); err != nil {
		t.Fatalf("ApplyProxyConfig bypass: %v", err)
	}
	if _, err := cli.Status(context.Background()); err != nil {
		t.Fatalf("Status via bypass: %v", err)
	}
	if proxyHits.Load() != 1 {
		t.Fatalf("expected 127.0.0.1 to bypass proxy, hits=%d", proxyHits.Load())
	}

	// 3. Invalid proxy config returns error without breaking existing client.
	badCfg := netproxy.ProxyConfig{
		Enabled:         true,
		ActiveProfileID: "bad",
		Profiles: []netproxy.ProxyProfile{
			{ID: "bad", Name: "Bad", Type: netproxy.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: 0},
		},
	}
	if err := cli.ApplyProxyConfig(badCfg); err == nil {
		t.Fatalf("expected ApplyProxyConfig validation error")
	}

	// 4. Concurrent ApplyProxyConfig + Status calls stay data-race-free.
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if idx%2 == 0 {
				_ = cli.ApplyProxyConfig(bypassCfg)
			} else {
				_ = cli.ApplyProxyConfig(netproxy.DefaultConfig())
			}
			_, _ = cli.Status(context.Background())
		}(i)
	}
	wg.Wait()
}
