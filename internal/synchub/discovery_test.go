package synchub

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestValidatePrivateScanCIDR(t *testing.T) {
	for _, tc := range []struct{ input, network, kind string }{
		{"10.255.255.255/24", "10.255.255.0/24", "lan"},
		{"172.16.0.0/25", "172.16.0.0/25", "lan"},
		{"172.31.255.255", "172.31.255.255/32", "lan"},
		{"192.168.0.1/31", "192.168.0.0/31", "lan"},
		{"127.255.255.255", "127.255.255.255/32", "loopback"},
		{"100.64.0.0/24", "100.64.0.0/24", "tailscale"},
		{"100.127.255.255/32", "100.127.255.255/32", "tailscale"},
	} {
		n, kind, err := ValidatePrivateScanCIDR(tc.input)
		if err != nil || n.String() != tc.network || kind != tc.kind {
			t.Errorf("validate(%q) = %v, %q, %v", tc.input, n, kind, err)
		}
	}
	for _, input := range []string{"8.8.8.0/24", "1.1.1.1/32", "10.0.0.0/16", "127.0.0.0/23", "172.15.255.255", "172.32.0.0", "100.63.255.255", "100.128.0.0", "169.254.1.2", "0.0.0.0", "224.0.0.1", "::1", "::ffff:127.0.0.1/120", "localhost", "127.1", "", "10.0.0.1/33"} {
		if n, _, err := ValidatePrivateScanCIDR(input); err == nil || n != nil {
			t.Errorf("accepted %q as %v", input, n)
		}
	}
}

func TestLocalPrivateSubnets(t *testing.T) {
	subnets := LocalPrivateSubnets()
	for i, s := range subnets {
		n, kind, err := ValidatePrivateScanCIDR(s)
		if err != nil || n.String() != s || kind == "loopback" || !strings.HasSuffix(s, "/24") || (i > 0 && subnets[i-1] >= s) {
			t.Fatalf("invalid local subnet list: %v", subnets)
		}
	}
}

const radarHealthJSON = `{"status":"ok","service":"yunshu-hub","version":"1.4.0","host_name":"office","fingerprint":"sha256:test"}`

func scanTestClock() time.Time { return time.Unix(123, 0).UTC() }

func TestScanLANHubs(t *testing.T) {
	var hits atomic.Int32
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Method != http.MethodGet || r.URL.Path != "/healthz" {
			t.Errorf("unexpected probe: %s %s", r.Method, r.URL.Path)
		}
		io.WriteString(w, radarHealthJSON)
	})
	a, b := httptest.NewServer(handler), httptest.NewServer(handler)
	defer a.Close()
	defer b.Close()
	aPort, bPort := a.Listener.Addr().(*net.TCPAddr).Port, b.Listener.Addr().(*net.TCPAddr).Port
	req := ScanLANRequest{Subnets: []string{"127.0.0.1/32", "8.8.8.0/24", "127.0.0.1", "10.0.0.0/16"}, Ports: []int{bPort, aPort, bPort}}
	got, err := ScanLANHubs(t.Context(), req, scanTestClock)
	if err != nil || got.ScannedHosts != 1 || hits.Load() != 2 || !slices.Equal(got.Subnets, []string{"127.0.0.1/32"}) || !slices.Equal(got.RejectedCIDRs, []string{"8.8.8.0/24", "10.0.0.0/16"}) || !slices.Equal(got.ScannedPorts, []int{bPort, aPort}) {
		t.Fatalf("scan = %+v, err = %v, hits = %d", got, err, hits.Load())
	}
	urls := []string{a.URL, b.URL}
	slices.Sort(urls)
	if len(got.Hubs) != 2 {
		t.Fatalf("hubs = %v", got.Hubs)
	}
	for i, hub := range got.Hubs {
		if hub.HubURL != urls[i] || hub.IP != "127.0.0.1" || hub.NetworkKind != "loopback" || hub.Source != "local_probe" || hub.Version != "1.4.0" || hub.HostName != "office" || hub.Fingerprint != "sha256:test" || hub.LatencyMS != 0 {
			t.Errorf("hub = %+v", hub)
		}
	}
}

func TestScanLANHubsRejectsUnrelatedAndRedirectedResponses(t *testing.T) {
	var redirected atomic.Bool
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirected.Store(true)
		io.WriteString(w, radarHealthJSON)
	}))
	defer destination.Close()
	for _, tc := range []struct {
		status int
		body   string
	}{
		{301, ""}, {503, radarHealthJSON}, {200, `{"ok":true}`},
		{200, strings.Replace(radarHealthJSON, "yunshu-hub", "other", 1)},
		{200, strings.Replace(radarHealthJSON, "1.4.0", "", 1)},
		{200, strings.Replace(radarHealthJSON, "ok", "degraded", 1)},
		{200, radarHealthJSON + "{}"}, {200, radarHealthJSON + strings.Repeat(" ", 64<<10)},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", destination.URL)
			w.WriteHeader(tc.status)
			io.WriteString(w, tc.body)
		}))
		got, err := ScanLANHubs(t.Context(), ScanLANRequest{Subnets: []string{"127.0.0.1"}, Ports: []int{srv.Listener.Addr().(*net.TCPAddr).Port}}, scanTestClock)
		srv.Close()
		if err != nil || len(got.Hubs) != 0 || redirected.Load() {
			t.Fatalf("status %d, hubs %v, err %v, followed redirect %v", tc.status, got.Hubs, err, redirected.Load())
		}
	}
}

func TestScanLANHubsLimits(t *testing.T) {
	for ms, want := range map[int]int{-1: 100, 0: 250, 1: 100, 700: 700, 2001: 2000} {
		if got := scanTimeout(ms); got != time.Duration(want)*time.Millisecond {
			t.Errorf("timeout(%d) = %v", ms, got)
		}
	}
	got, err := ScanLANHubs(t.Context(), ScanLANRequest{Subnets: []string{"1.1.1.1/32"}}, scanTestClock)
	if err == nil || got.ScannedHosts != 0 || !slices.Equal(got.RejectedCIDRs, []string{"1.1.1.1/32"}) || !slices.Equal(got.ScannedPorts, []int{8787}) {
		t.Fatalf("public-only scan: %+v, %v", got, err)
	}
	for _, ports := range [][]int{{0}, {-1}, {65536}, {1, 2, 3, 4, 5}} {
		got, err := ScanLANHubs(t.Context(), ScanLANRequest{Subnets: []string{"127.0.0.1"}, Ports: ports}, scanTestClock)
		if err == nil || got.ScannedHosts != 0 {
			t.Fatalf("ports %v: %+v, %v", ports, got, err)
		}
	}
	prefixes, _, err := scanPrefixes([]string{"10.0.0.127", "10.0.0.0/26", "10.0.0.1/24", "10.0.1.2/31"})
	if err != nil || len(prefixes) != 2 || prefixes[0].String() != "10.0.0.0/24" || prefixes[1].String() != "10.0.1.2/31" {
		t.Fatalf("overlapping prefixes: %v, %v", prefixes, err)
	}
}

func TestScanLANHubsCancellation(t *testing.T) {
	stopped, stop := context.WithCancel(t.Context())
	stop()
	partial, err := ScanLANHubs(stopped, ScanLANRequest{Subnets: []string{"127.0.0.1"}}, scanTestClock)
	if !errors.Is(err, context.Canceled) || partial.ScannedHosts != 0 {
		t.Fatalf("scan cancelled before dispatch: %+v, %v", partial, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cancel()
		<-r.Context().Done()
	}))
	defer srv.Close()
	got, err := ScanLANHubs(ctx, ScanLANRequest{Subnets: []string{"127.0.0.1"}, Ports: []int{srv.Listener.Addr().(*net.TCPAddr).Port}}, scanTestClock)
	if !errors.Is(err, context.Canceled) || len(got.Hubs) != 0 {
		t.Fatalf("cancelled scan: %+v, %v", got, err)
	}
}
