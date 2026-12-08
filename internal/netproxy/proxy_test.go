package netproxy_test

import (
	"bufio"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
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
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/netproxy"
)

func fixedClock() func() time.Time {
	t := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	return func() time.Time { return t }
}

func TestStorePersistenceMaskingAndValidation(t *testing.T) {
	dir := t.TempDir()
	st := netproxy.NewStore(dir, fixedClock())

	// Missing file returns safe defaults.
	cfg, err := st.Load()
	if err != nil {
		t.Fatalf("Load default: %v", err)
	}
	if cfg.Enabled || !cfg.BypassPrivateLAN || cfg.ProxyForLANHub || len(cfg.Profiles) != 0 || len(cfg.BypassHosts) != 0 {
		t.Fatalf("unexpected default config: %+v", cfg)
	}

	// Save SOCKS5 profile with secret password.
	cfg, saved, err := st.SaveProfile(netproxy.SaveProxyProfileRequest{
		Name:      "公司隧道",
		Type:      netproxy.ProxyTypeSOCKS5,
		Host:      "proxy.example.com",
		Port:      7890,
		Username:  "alice",
		Password:  "s3cr3t-pass!",
		SetActive: true,
	})
	if err != nil {
		t.Fatalf("SaveProfile: %v", err)
	}
	if saved.ID == "" || saved.Summary() != "socks5://proxy.example.com:7890" {
		t.Fatalf("unexpected saved profile: %+v", saved)
	}
	if strings.Contains(saved.Summary(), "alice") || strings.Contains(saved.Summary(), "s3cr3t") {
		t.Fatalf("Summary leaked credentials: %q", saved.Summary())
	}

	// Verify 0600 file permissions on Unix.
	info, err := os.Stat(filepath.Join(dir, netproxy.ConfigFileName))
	if err != nil {
		t.Fatalf("stat sync_proxy.json: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("sync_proxy.json mode = %o, want 0600", info.Mode().Perm())
	}

	// View masks password and exposes only HasPassword.
	view := cfg.View()
	if len(view.Profiles) != 1 || !view.Profiles[0].HasPassword || view.Profiles[0].Username != "alice" {
		t.Fatalf("unexpected view: %+v", view)
	}
	rawView, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawView), "s3cr3t-pass!") {
		t.Fatalf("ProxyConfigView JSON leaked plaintext password: %s", rawView)
	}

	// Updating profile without password preserves stored secret.
	cfg, _, err = st.SaveProfile(netproxy.SaveProxyProfileRequest{
		ID:       saved.ID,
		Name:     "公司隧道-更新",
		Type:     netproxy.ProxyTypeSOCKS5,
		Host:     "proxy.example.com",
		Port:     7891,
		Username: "alice",
	})
	if err != nil {
		t.Fatalf("update profile: %v", err)
	}
	if cfg.Profiles[0].Password != "s3cr3t-pass!" {
		t.Fatalf("expected password to be preserved on edit without Password")
	}

	// ClearPassword removes stored secret.
	cfg, _, err = st.SaveProfile(netproxy.SaveProxyProfileRequest{
		ID:            saved.ID,
		Name:          "公司隧道-更新",
		Type:          netproxy.ProxyTypeSOCKS5,
		Host:          "proxy.example.com",
		Port:          7891,
		Username:      "alice",
		ClearPassword: true,
	})
	if err != nil {
		t.Fatalf("clear password: %v", err)
	}
	if cfg.Profiles[0].Password != "" || cfg.View().Profiles[0].HasPassword {
		t.Fatalf("expected password cleared, got %+v", cfg.Profiles[0])
	}

	// Validation errors preserve prior config untouched.
	invalidReqs := []netproxy.SaveProxyProfileRequest{
		{Name: "   ", Type: netproxy.ProxyTypeHTTP, Host: "127.0.0.1", Port: 8080},
		{Name: strings.Repeat("a", 65), Type: netproxy.ProxyTypeHTTP, Host: "127.0.0.1", Port: 8080},
		{Name: "bad-type", Type: "ftp", Host: "127.0.0.1", Port: 8080},
		{Name: "bad-scheme", Type: netproxy.ProxyTypeHTTP, Host: "http://127.0.0.1", Port: 8080},
		{Name: "bad-port-in-host", Type: netproxy.ProxyTypeHTTP, Host: "127.0.0.1:8080", Port: 8080},
		{Name: "bad-space", Type: netproxy.ProxyTypeHTTP, Host: "proxy host", Port: 8080},
		{Name: "zero-port", Type: netproxy.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: 0},
		{Name: "huge-port", Type: netproxy.ProxyTypeSOCKS5, Host: "127.0.0.1", Port: 70000},
	}
	for _, bad := range invalidReqs {
		if _, _, err := st.SaveProfile(bad); err == nil {
			t.Fatalf("expected validation error for %+v", bad)
		}
	}
	if _, err := st.UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:         true,
		ActiveProfileID: "missing-id",
	}); !errors.Is(err, netproxy.ErrProfileNotFound) {
		t.Fatalf("expected ErrProfileNotFound, got %v", err)
	}
	if _, err := st.UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:         true,
		ActiveProfileID: saved.ID,
		BypassHosts:     []string{"192.168.1.0/99"},
	}); err == nil {
		t.Fatalf("expected invalid CIDR error")
	}

	// Prior profile remains intact.
	reloaded, err := st.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(reloaded.Profiles) != 1 || reloaded.Profiles[0].Port != 7891 {
		t.Fatalf("prior config was mutated after invalid updates: %+v", reloaded)
	}

	// UpdateSettings valid + DeleteProfile disables active proxy.
	cfg, err = st.UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  saved.ID,
		BypassPrivateLAN: true,
		BypassHosts:      []string{"*.Corp.Internal", "100.64.0.0/10", "*.corp.internal"},
		ProxyForLANHub:   false,
	})
	if err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}
	if !cfg.Enabled || len(cfg.BypassHosts) != 2 {
		t.Fatalf("unexpected updated settings: %+v", cfg)
	}

	cfg, err = st.DeleteProfile(saved.ID)
	if err != nil {
		t.Fatalf("DeleteProfile: %v", err)
	}
	if len(cfg.Profiles) != 0 || cfg.Enabled || cfg.ActiveProfileID != "" {
		t.Fatalf("expected active profile cleared and disabled on delete: %+v", cfg)
	}
	if _, err := st.DeleteProfile(saved.ID); !errors.Is(err, netproxy.ErrProfileNotFound) {
		t.Fatalf("expected ErrProfileNotFound on second delete, got %v", err)
	}
}

func TestIsPrivateOrLinkLocalIPAndMatchBypassHost(t *testing.T) {
	privateIPs := []string{
		"127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.254",
		"192.168.1.50", "169.254.10.20", "100.64.0.1", "100.127.255.254",
		"::1", "fe80::1", "fd12:3456:789a::1", "0.0.0.0",
	}
	for _, raw := range privateIPs {
		ip := net.ParseIP(raw)
		if !netproxy.IsPrivateOrLinkLocalIP(ip) {
			t.Fatalf("IsPrivateOrLinkLocalIP(%s) = false, want true", raw)
		}
	}

	publicIPs := []string{"8.8.8.8", "1.1.1.1", "100.128.0.1", "172.32.0.1", "2606:4700:4700::1111"}
	for _, raw := range publicIPs {
		ip := net.ParseIP(raw)
		if netproxy.IsPrivateOrLinkLocalIP(ip) {
			t.Fatalf("IsPrivateOrLinkLocalIP(%s) = true, want false", raw)
		}
	}

	bypassList := []string{"*.corp.internal", "198.51.100.0/24", "203.0.113.10-203.0.113.20", "sync.custom.org"}

	shouldBypass := []string{
		"localhost", "localhost:8787", "sub.localhost.",
		"nas.local", "printer.local:8080", "hub.internal", "router.lan", "sync-hub",
		"127.0.0.1:8080", "[::1]:8787", "192.168.1.50:8787", "10.0.0.5", "100.64.5.9:8787",
		"api.corp.internal", "198.51.100.42:443", "203.0.113.15", "SYNC.CUSTOM.ORG:443",
	}
	for _, host := range shouldBypass {
		ok, _ := netproxy.MatchBypassHost(host, bypassList, true)
		if !ok {
			t.Fatalf("MatchBypassHost(%q) = false, want true", host)
		}
	}

	shouldProxy := []string{
		"sync.yunshu.app:443", "8.8.8.8:443", "198.52.100.1", "203.0.113.21", "corp.internal.example.com",
	}
	for _, host := range shouldProxy {
		ok, reason := netproxy.MatchBypassHost(host, bypassList, true)
		if ok {
			t.Fatalf("MatchBypassHost(%q) = true (%s), want false", host, reason)
		}
	}

	// With bypassPrivateLAN=false, private IPs are not auto-bypassed unless in bypassList.
	if ok, _ := netproxy.MatchBypassHost("192.168.1.50:8787", nil, false); ok {
		t.Fatalf("expected 192.168.1.50 not bypassed when bypassPrivateLAN=false")
	}
}

func TestHTTPProxyRoutingAndLANBypass(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok-target"))
	}))
	defer target.Close()

	var proxyHits atomic.Int32
	var seenAuth atomic.Value
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxyHits.Add(1)
		seenAuth.Store(r.Header.Get("Proxy-Authorization"))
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

	pu, err := url.Parse(proxySrv.URL)
	if err != nil {
		t.Fatal(err)
	}
	pPort, _ := strconv.Atoi(pu.Port())

	cfg := netproxy.ProxyConfig{
		Enabled:          true,
		ActiveProfileID:  "p1",
		BypassPrivateLAN: true,
		ProxyForLANHub:   false,
		Profiles: []netproxy.ProxyProfile{
			{
				ID:       "p1",
				Name:     "HTTP Proxy",
				Type:     netproxy.ProxyTypeHTTP,
				Host:     pu.Hostname(),
				Port:     pPort,
				Username: "u1",
				Password: "pw1",
			},
		},
	}

	// 1. With BypassPrivateLAN=true, 127.0.0.1 target bypasses HTTP proxy.
	decision, _, _, _, err := netproxy.ClassifyTarget(cfg, target.URL, false)
	if err != nil || decision != "direct_bypass" {
		t.Fatalf("ClassifyTarget bypass = %q, %v", decision, err)
	}
	tr, err := netproxy.NewHTTPTransport(cfg, netproxy.TransportOptions{IsLANHub: false})
	if err != nil {
		t.Fatal(err)
	}
	cli := &http.Client{Transport: tr, Timeout: 3 * time.Second}
	resp, err := cli.Get(target.URL)
	if err != nil {
		t.Fatalf("direct bypass GET: %v", err)
	}
	_ = resp.Body.Close()
	if proxyHits.Load() != 0 {
		t.Fatalf("expected 0 proxy hits on LAN bypass, got %d", proxyHits.Load())
	}

	// 2. With BypassPrivateLAN=false, target routes through HTTP proxy with auth header.
	cfgNoBypass := cfg.Clone()
	cfgNoBypass.BypassPrivateLAN = false
	decision, _, summary, _, err := netproxy.ClassifyTarget(cfgNoBypass, target.URL, false)
	if err != nil || decision != "proxy" || strings.Contains(summary, "pw1") {
		t.Fatalf("ClassifyTarget proxy = %q, %q, %v", decision, summary, err)
	}
	tr2, err := netproxy.NewHTTPTransport(cfgNoBypass, netproxy.TransportOptions{IsLANHub: false})
	if err != nil {
		t.Fatal(err)
	}
	resp2, err := (&http.Client{Transport: tr2, Timeout: 3 * time.Second}).Get(target.URL)
	if err != nil {
		t.Fatalf("proxied GET: %v", err)
	}
	_ = resp2.Body.Close()
	if proxyHits.Load() != 1 {
		t.Fatalf("expected 1 proxy hit, got %d", proxyHits.Load())
	}
	wantAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte("u1:pw1"))
	if gotAuth, _ := seenAuth.Load().(string); gotAuth != wantAuth {
		t.Fatalf("Proxy-Authorization = %q, want %q", gotAuth, wantAuth)
	}

	// 3. IsLANHub=true with ProxyForLANHub=false bypasses proxy even when BypassPrivateLAN=false.
	decision, _, _, _, err = netproxy.ClassifyTarget(cfgNoBypass, target.URL, true)
	if err != nil || decision != "direct_bypass" {
		t.Fatalf("ClassifyTarget LANHub = %q, %v", decision, err)
	}
	trHub, err := netproxy.NewHTTPTransport(cfgNoBypass, netproxy.TransportOptions{IsLANHub: true})
	if err != nil {
		t.Fatal(err)
	}
	resp3, err := (&http.Client{Transport: trHub, Timeout: 3 * time.Second}).Get(target.URL)
	if err != nil {
		t.Fatalf("LANHub bypass GET: %v", err)
	}
	_ = resp3.Body.Close()
	if proxyHits.Load() != 1 {
		t.Fatalf("expected LANHub probe not to hit proxy, hits=%d", proxyHits.Load())
	}

	// 4. ProxyForLANHub=true routes LANHub through proxy.
	cfgHubProxy := cfgNoBypass.Clone()
	cfgHubProxy.ProxyForLANHub = true
	trHubProxy, err := netproxy.NewHTTPTransport(cfgHubProxy, netproxy.TransportOptions{IsLANHub: true})
	if err != nil {
		t.Fatal(err)
	}
	resp4, err := (&http.Client{Transport: trHubProxy, Timeout: 3 * time.Second}).Get(target.URL)
	if err != nil {
		t.Fatalf("LANHub proxy GET: %v", err)
	}
	_ = resp4.Body.Close()
	if proxyHits.Load() != 2 {
		t.Fatalf("expected LANHub with ProxyForLANHub=true to hit proxy, hits=%d", proxyHits.Load())
	}
}

func startMockSOCKS5Server(t *testing.T, wantUser, wantPass string) (string, *atomic.Int32) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var hits atomic.Int32
	var wg sync.WaitGroup
	var connsMu sync.Mutex
	conns := make(map[net.Conn]struct{})
	t.Cleanup(func() {
		_ = ln.Close()
		connsMu.Lock()
		for c := range conns {
			_ = c.Close()
		}
		connsMu.Unlock()
		wg.Wait()
	})

	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			connsMu.Lock()
			conns[conn] = struct{}{}
			connsMu.Unlock()
			wg.Add(1)
			go func(c net.Conn) {
				defer wg.Done()
				defer func() {
					connsMu.Lock()
					delete(conns, c)
					connsMu.Unlock()
					_ = c.Close()
				}()
				hits.Add(1)
				br := bufio.NewReader(c)

				// Greeting: VER, NMETHODS, METHODS...
				ver, err := br.ReadByte()
				if err != nil || ver != 0x05 {
					return
				}
				nMethods, err := br.ReadByte()
				if err != nil {
					return
				}
				methods := make([]byte, nMethods)
				if _, err := io.ReadFull(br, methods); err != nil {
					return
				}
				if wantUser != "" || wantPass != "" {
					_, _ = c.Write([]byte{0x05, 0x02}) // user/pass auth
					authVer, err := br.ReadByte()
					if err != nil || authVer != 0x01 {
						return
					}
					uLen, err := br.ReadByte()
					if err != nil {
						return
					}
					uBuf := make([]byte, uLen)
					if _, err := io.ReadFull(br, uBuf); err != nil {
						return
					}
					pLen, err := br.ReadByte()
					if err != nil {
						return
					}
					pBuf := make([]byte, pLen)
					if _, err := io.ReadFull(br, pBuf); err != nil {
						return
					}
					if string(uBuf) != wantUser || string(pBuf) != wantPass {
						_, _ = c.Write([]byte{0x01, 0x01})
						return
					}
					_, _ = c.Write([]byte{0x01, 0x00})
				} else {
					_, _ = c.Write([]byte{0x05, 0x00})
				}

				// Request: VER, CMD, RSV, ATYP, DST.ADDR, DST.PORT
				hdr := make([]byte, 4)
				if _, err := io.ReadFull(br, hdr); err != nil || hdr[0] != 0x05 || hdr[1] != 0x01 {
					return
				}
				var host string
				switch hdr[3] {
				case 0x01: // IPv4
					ipBuf := make([]byte, 4)
					if _, err := io.ReadFull(br, ipBuf); err != nil {
						return
					}
					host = net.IP(ipBuf).String()
				case 0x03: // Domain
					dLen, err := br.ReadByte()
					if err != nil {
						return
					}
					dBuf := make([]byte, dLen)
					if _, err := io.ReadFull(br, dBuf); err != nil {
						return
					}
					host = string(dBuf)
				case 0x04: // IPv6
					ipBuf := make([]byte, 16)
					if _, err := io.ReadFull(br, ipBuf); err != nil {
						return
					}
					host = net.IP(ipBuf).String()
				default:
					return
				}
				var portBuf [2]byte
				if _, err := io.ReadFull(br, portBuf[:]); err != nil {
					return
				}
				port := binary.BigEndian.Uint16(portBuf[:])
				upstream, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(int(port))), 3*time.Second)
				if err != nil {
					_, _ = c.Write([]byte{0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
					return
				}
				defer upstream.Close()
				_, _ = c.Write([]byte{0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0})

				var relayWG sync.WaitGroup
				relayWG.Add(2)
				go func() {
					defer relayWG.Done()
					_, _ = io.Copy(upstream, br)
				}()
				go func() {
					defer relayWG.Done()
					_, _ = io.Copy(c, upstream)
				}()
				relayWG.Wait()
			}(conn)
		}
	}()
	return ln.Addr().String(), &hits
}

func TestSOCKS5RoutingAndBypass(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("socks5-ok"))
	}))
	defer target.Close()

	socksAddr, hits := startMockSOCKS5Server(t, "socksuser", "sockspass")
	host, portStr, _ := net.SplitHostPort(socksAddr)
	port, _ := strconv.Atoi(portStr)

	cfg := netproxy.ProxyConfig{
		Enabled:          true,
		ActiveProfileID:  "s1",
		BypassPrivateLAN: false,
		Profiles: []netproxy.ProxyProfile{
			{
				ID:       "s1",
				Name:     "Local SOCKS5",
				Type:     netproxy.ProxyTypeSOCKS5,
				Host:     host,
				Port:     port,
				Username: "socksuser",
				Password: "sockspass",
			},
		},
	}

	tr, err := netproxy.NewHTTPTransport(cfg, netproxy.TransportOptions{IsLANHub: false})
	if err != nil {
		t.Fatal(err)
	}
	resp, err := (&http.Client{Transport: tr, Timeout: 3 * time.Second}).Get(target.URL)
	if err != nil {
		t.Fatalf("SOCKS5 GET: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if string(body) != "socks5-ok" || hits.Load() != 1 {
		t.Fatalf("body=%q hits=%d, want socks5-ok hits=1", string(body), hits.Load())
	}

	// With BypassPrivateLAN=true, 127.0.0.1 skips SOCKS5 listener.
	cfgBypass := cfg.Clone()
	cfgBypass.BypassPrivateLAN = true
	trBypass, err := netproxy.NewHTTPTransport(cfgBypass, netproxy.TransportOptions{IsLANHub: false})
	if err != nil {
		t.Fatal(err)
	}
	resp2, err := (&http.Client{Transport: trBypass, Timeout: 3 * time.Second}).Get(target.URL)
	if err != nil {
		t.Fatalf("SOCKS5 bypass GET: %v", err)
	}
	_ = resp2.Body.Close()
	if hits.Load() != 1 {
		t.Fatalf("expected SOCKS5 bypass not to hit listener, hits=%d", hits.Load())
	}
}

func TestNewStoreRequiresNonNilClock(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Fatal("NewStore(dir, nil) must panic")
		}
	}()
	netproxy.NewStore(t.TempDir(), nil)
}

func TestProxyTransportIdleBoundsAndConnectionDiagnostics(t *testing.T) {
	socksAddr, _ := startMockSOCKS5Server(t, "user", "correct-test-value")
	host, portText, _ := net.SplitHostPort(socksAddr)
	port, _ := strconv.Atoi(portText)
	p := netproxy.ProxyProfile{ID: "s", Name: "S", Host: host, Port: port, Username: "user", Password: "incorrect-test-value"}
	cfg := netproxy.ProxyConfig{Enabled: true, ActiveProfileID: p.ID}
	for _, kind := range []netproxy.ProxyType{netproxy.ProxyTypeDirect, netproxy.ProxyTypeHTTP, netproxy.ProxyTypeHTTPS, netproxy.ProxyTypeSOCKS5} {
		p.Type = kind
		cfg.Profiles = []netproxy.ProxyProfile{p}
		tr, err := netproxy.NewHTTPTransport(cfg, netproxy.TransportOptions{})
		if err != nil {
			t.Fatal(err)
		}
		if tr.MaxIdleConns <= 0 || tr.MaxIdleConnsPerHost <= 0 || tr.MaxIdleConnsPerHost > tr.MaxIdleConns || tr.IdleConnTimeout <= 0 {
			t.Errorf("%s has invalid idle pool bounds", kind)
		}
		tr.CloseIdleConnections()
	}
	result := netproxy.ProbeAllProfiles(t.Context(), cfg, "http://target.invalid/", fixedClock())[0]
	if result.Reachable || !strings.Contains(result.Error, "SOCKS5 认证失败") || strings.Contains(result.Error, p.Password) {
		t.Fatal("expected credential-safe SOCKS5 authentication diagnostic")
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg.Profiles[0].Port = ln.Addr().(*net.TCPAddr).Port
	if err := ln.Close(); err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{"", "http://target.invalid/"} {
		result = netproxy.ProbeAllProfiles(t.Context(), cfg, target, fixedClock())[0]
		if result.Reachable || !strings.Contains(result.Error, "连接被拒绝") || strings.Contains(result.Error, p.Password) {
			t.Fatal("expected credential-safe refused connection diagnostic")
		}
	}
}

func TestSanitizeErrorScrubsSecrets(t *testing.T) {
	prof := netproxy.ProxyProfile{Username: "secretuser", Password: "secretpassword!"}
	rawErr := &url.Error{
		Op:  "Get",
		URL: "https://sync.example.com/v1/sync/state",
		Err: errors.New("proxyconnect tcp: http://secretuser:secretpassword%21@127.0.0.1:7890 failed"),
	}
	scrubbed := netproxy.SanitizeError(rawErr, prof)
	if strings.Contains(scrubbed, "secretpassword") || strings.Contains(scrubbed, "secretuser") {
		t.Fatalf("SanitizeError leaked credentials: %q", scrubbed)
	}

	// Short 1-char password must NOT over-redact ordinary English words like "failed",
	// while still stripping URL userinfo@ patterns.
	shortProf := netproxy.ProxyProfile{Username: "u", Password: "a"}
	shortMsg := netproxy.SanitizeError(errors.New("dial tcp: lookup failed"), shortProf)
	if shortMsg != "dial tcp: lookup failed" {
		t.Fatalf("1-char password over-redacted ordinary text: %q", shortMsg)
	}
	shortURLMsg := netproxy.SanitizeError(errors.New("proxyconnect tcp: http://u:a@127.0.0.1:7890 failed"), shortProf)
	if strings.Contains(shortURLMsg, "u:a@") || !strings.Contains(shortURLMsg, "failed") {
		t.Fatalf("unexpected short userinfo sanitization: %q", shortURLMsg)
	}
}

func TestValidateRelayRequest(t *testing.T) {
	for _, valid := range []netproxy.RelayRequest{
		{Method: "post", URL: "https://sync.example.com/v1/auth/login", Body: `{"email":"a@b.c"}`},
		{Method: "GET", URL: "http://127.0.0.1:8787/v1/sync/state", BearerToken: "tok"},
		{Method: "POST", URL: "https://sync.example.com/v1/auth/refresh"},
		{Method: "GET", URL: "https://sync.example.com/v1/auth/sessions", BearerToken: "tok"},
		{Method: "POST", URL: "https://sync.example.com/v1/auth/sessions/revoke", BearerToken: "tok"},
		{Method: "GET", URL: "https://sync.example.com/v1/devices", BearerToken: "tok"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/dev_1/revoke", BearerToken: "tok"},
		{Method: "post", URL: "http://127.0.0.1:8787/v1/devices/device-abc-123/revoke", Body: `{}`},
	} {
		if _, _, err := netproxy.ValidateRelayRequest(valid); err != nil {
			t.Fatalf("ValidateRelayRequest(%+v) unexpected error: %v", valid, err)
		}
	}

	oversized := strings.Repeat("x", netproxy.MaxRelayRequestBodyBytes+1)
	for _, invalid := range []netproxy.RelayRequest{
		{Method: "DELETE", URL: "https://sync.example.com/v1/auth/login"},
		{Method: "DELETE", URL: "https://sync.example.com/v1/devices/dev_1"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices"},
		{Method: "GET", URL: "https://sync.example.com/v1/devices/"},
		{Method: "GET", URL: "https://sync.example.com/v1/devices/dev_1"},
		{Method: "GET", URL: "https://sync.example.com/v1/devices/dev_1/revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices//revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/./revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/../admin/revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/a/b/revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/a%2Fb/revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/a%2fb/revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/%2e%2e/revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/dev%2e1/revoke"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/a%5Cb/revoke"},
		{Method: "GET", URL: "https://sync.example.com/v1/devices?next=/v1/admin"},
		{Method: "POST", URL: "https://sync.example.com/v1/devices/dev_1/revoke?admin=1"},
		{Method: "GET", URL: "https://sync.example.com/v1/sync/pull"},
		{Method: "GET", URL: "https://sync.example.com/v1/sync/state?redirect=1"},
		{Method: "GET", URL: "https://sync.example.com/v1/sync/state#frag"},
		{Method: "GET", URL: "file:///etc/passwd"},
		{Method: "GET", URL: "ftp://sync.example.com/v1/sync/state"},
		{Method: "GET", URL: "https://user:pass@sync.example.com/v1/sync/state"},
		{Method: "GET", URL: "https://sync.example.com/v1/admin"},
		{Method: "GET", URL: "https://sync.example.com/v1/auth/../admin"},
		{Method: "GET", URL: "https://sync.example.com//v1/auth/login"},
		{Method: "GET", URL: "https://sync.example.com/v1/sync/state/"},
		{Method: "GET", URL: `https://sync.example.com/v1/auth/\admin`},
		{Method: "POST", URL: "https://sync.example.com/v1/auth/login", Body: oversized},
	} {
		if _, _, err := netproxy.ValidateRelayRequest(invalid); err == nil {
			t.Fatalf("ValidateRelayRequest(%+v) expected error", invalid)
		}
	}
}
