package synchub

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"reflect"
	"sort"
	"strings"
	"testing"
)

type fakeIfaces struct {
	addrs []IfaceAddr
	calls int
}

func (f *fakeIfaces) enumerate() []IfaceAddr {
	f.calls++
	return f.addrs
}

func mustIPv4(t *testing.T, raw string) net.IP {
	t.Helper()
	ip := net.ParseIP(raw)
	if ip == nil {
		t.Fatalf("bad test IP %q", raw)
	}
	return ip
}

// realisticHost models a Mac mini with Tailscale, two physical LAN NICs, a
// docker bridge, and an IPv6 address that must never surface.
func realisticHost(t *testing.T) *fakeIfaces {
	t.Helper()
	return &fakeIfaces{addrs: []IfaceAddr{
		{Name: "docker0", IP: mustIPv4(t, "172.17.0.1")},
		{Name: "en0", IP: mustIPv4(t, "192.168.1.5")},
		{Name: "en0", IP: net.ParseIP("fe80::1")},
		{Name: "en0", IP: net.ParseIP("2001:db8::1")},
		{Name: "en1", IP: mustIPv4(t, "10.0.0.5")},
		{Name: "tailscale0", IP: mustIPv4(t, "100.101.102.103")},
		{Name: "eth9", IP: mustIPv4(t, "8.8.8.8")},
	}}
}

func TestHubURLCandidatesRankingAndExclusions(t *testing.T) {
	ifaces := realisticHost(t)
	candidates := BuildHubURLCandidates(CandidateOptions{
		Scheme:    "https",
		Port:      8787,
		PublicURL: "https://mac.tailnet-1234.ts.net/",
		Ifaces:    ifaces.enumerate,
	})
	if len(candidates) == 0 {
		t.Fatal("expected candidates")
	}

	byURL := map[string]HubURLCandidate{}
	for _, c := range candidates {
		byURL[c.URL] = c
	}

	// Explicit public_url takes rank 0 and is a secure PWA origin.
	pub, ok := byURL["https://mac.tailnet-1234.ts.net"]
	if !ok {
		t.Fatalf("missing normalized public_url candidate: %+v", candidates)
	}
	if pub.Rank != 0 || pub.Kind != string(HostKindTailscaleDNS) || !pub.InPairingURI || !pub.SecureContext {
		t.Fatalf("unexpected public candidate: %+v", pub)
	}
	if !reflect.DeepEqual(pub.RecommendedFor, []string{"native", "pwa"}) {
		t.Fatalf("public candidate recommended_for = %v", pub.RecommendedFor)
	}

	// Tailscale IP outranks plain LAN even though LAN is the physical default.
	ts := byURL["https://100.101.102.103:8787"]
	if ts.Kind != string(HostKindTailscaleIP) || ts.Rank != RankTailscale || ts.Interface != "tailscale0" {
		t.Fatalf("unexpected tailscale candidate: %+v", ts)
	}
	lan := byURL["https://192.168.1.5:8787"]
	if lan.Kind != string(HostKindLAN) || lan.Rank != RankLAN || lan.Interface != "en0" {
		t.Fatalf("unexpected LAN candidate: %+v", lan)
	}
	// https on a bare IP is not a secure context, so PWA is not recommended.
	if lan.SecureContext || !reflect.DeepEqual(lan.RecommendedFor, []string{"native"}) {
		t.Fatalf("LAN candidate security mismatch: %+v", lan)
	}

	// Virtual interfaces stay visible but are excluded from the pairing URI.
	vn := byURL["https://172.17.0.1:8787"]
	if vn.Kind != string(HostKindVirtual) || vn.InPairingURI || vn.Rank != RankVirtual {
		t.Fatalf("unexpected virtual candidate: %+v", vn)
	}
	if vn.Note == "" {
		t.Fatal("virtual candidate must explain why it is ignored")
	}

	other := byURL["https://8.8.8.8:8787"]
	if other.Kind != string(HostKindOther) || other.Rank != RankOther || other.Note != "" {
		t.Fatalf("unexpected other candidate: %+v", other)
	}
	if len(other.RecommendedFor) != 0 {
		t.Fatalf("rank-4 candidate must not be recommended: %+v", other)
	}

	// IPv6 must never surface.
	for _, c := range candidates {
		host := candidateHost(c.URL)
		if ip := net.ParseIP(host); ip != nil && ip.To4() == nil {
			t.Fatalf("IPv6 candidate leaked: %+v", c)
		}
	}

	// Ordering: rank ascending, then interface name, then URL.
	for i := 1; i < len(candidates); i++ {
		prev, cur := candidates[i-1], candidates[i]
		if prev.Rank > cur.Rank {
			t.Fatalf("candidates not rank-sorted: %+v", candidates)
		}
		if prev.Rank == cur.Rank && prev.Interface > cur.Interface {
			t.Fatalf("candidates not interface-sorted at equal rank: %+v", candidates)
		}
	}
}

func TestHubURLCandidatesLoopbackListenerOnly(t *testing.T) {
	ifaces := realisticHost(t)
	candidates := BuildHubURLCandidates(CandidateOptions{
		Scheme:     "https",
		Port:       8787,
		BoundAddr:  "127.0.0.1:54321",
		ListenAddr: "0.0.0.0:8787",
		Ifaces:     ifaces.enumerate,
	})
	if ifaces.calls != 0 {
		t.Fatalf("loopback listener must not enumerate interfaces, got %d calls", ifaces.calls)
	}
	if len(candidates) != 1 {
		t.Fatalf("loopback listener must expose only loopback, got %+v", candidates)
	}
	only := candidates[0]
	if only.URL != "https://127.0.0.1:54321" || only.Kind != string(HostKindLoopback) || !only.InPairingURI {
		t.Fatalf("unexpected loopback candidate: %+v", only)
	}
	urls := PairingURLs(candidates)
	if !reflect.DeepEqual(urls, []string{"https://127.0.0.1:54321"}) {
		t.Fatalf("pairing urls = %v", urls)
	}
}

func TestPairingURLsCapsAtFourAndSkipsVirtual(t *testing.T) {
	var addrs []IfaceAddr
	for _, ip := range []string{"192.168.0.10", "192.168.0.11", "192.168.0.12", "192.168.0.13", "192.168.0.14", "192.168.0.15"} {
		addrs = append(addrs, IfaceAddr{Name: "en0", IP: mustIPv4(t, ip)})
	}
	addrs = append(addrs, IfaceAddr{Name: "docker0", IP: mustIPv4(t, "172.17.0.1")})
	candidates := BuildHubURLCandidates(CandidateOptions{
		Scheme: "http",
		Port:   8787,
		Ifaces: func() []IfaceAddr { return addrs },
	})
	urls := PairingURLs(candidates)
	if len(urls) != MaxPairingURLCandidates {
		t.Fatalf("pairing urls must be capped at %d, got %v", MaxPairingURLCandidates, urls)
	}
	for _, u := range urls {
		if strings.Contains(u, "172.17.0.1") {
			t.Fatalf("virtual address must never enter the pairing URI: %v", urls)
		}
	}
	if urls[0] != "http://192.168.0.10:8787" {
		t.Fatalf("unexpected first url: %v", urls)
	}
	var virtuals int
	for _, c := range candidates {
		if c.Kind == string(HostKindVirtual) {
			virtuals++
			if c.InPairingURI {
				t.Fatalf("virtual candidate flagged in_pairing_uri: %+v", c)
			}
		}
	}
	if virtuals != 1 {
		t.Fatalf("expected 1 virtual candidate, got %d", virtuals)
	}
}

func TestHubURLCandidatesCGNATWithoutTailscaleInterface(t *testing.T) {
	candidates := BuildHubURLCandidates(CandidateOptions{
		Scheme: "http",
		Port:   8787,
		Ifaces: func() []IfaceAddr {
			return []IfaceAddr{{Name: "en0", IP: mustIPv4(t, "100.101.102.103")}}
		},
	})
	if len(candidates) != 1 {
		t.Fatalf("expected 1 candidate, got %+v", candidates)
	}
	c := candidates[0]
	if c.Kind != string(HostKindTailscaleIP) {
		t.Fatalf("CGNAT range must classify as tailscale_ip, got %+v", c)
	}
	if c.Rank != RankCGNAT {
		t.Fatalf("100.64/10 on a non-Tailscale interface must rank %d, got %d", RankCGNAT, c.Rank)
	}
	if c.Note == "" {
		t.Fatal("suspected carrier CGNAT must carry a note")
	}
	if !c.InPairingURI {
		t.Fatal("suspected CGNAT still stays in the pairing URI (lowest reachable tier)")
	}
}

func TestHubURLCandidatesFallbackLoopback(t *testing.T) {
	candidates := BuildHubURLCandidates(CandidateOptions{
		Scheme: "http",
		Port:   8787,
		Ifaces: func() []IfaceAddr { return nil },
	})
	if len(candidates) != 1 || candidates[0].URL != "http://127.0.0.1:8787" {
		t.Fatalf("expected loopback fallback, got %+v", candidates)
	}
}

// baselinePayloadFields is the frozen PairingPayload JSON field set.
var baselinePayloadFields = []string{"v", "hub_id", "hub_name", "urls", "cert_fp", "web_enabled", "issued_at"}

type strictPayload struct {
	V          int      `json:"v"`
	HubID      string   `json:"hub_id"`
	HubName    string   `json:"hub_name"`
	URLs       []string `json:"urls"`
	CertFP     string   `json:"cert_fp,omitempty"`
	WebEnabled bool     `json:"web_enabled"`
	IssuedAt   string   `json:"issued_at"`
}

func TestPairingPayloadFieldsUnchangedWithURLCandidates(t *testing.T) {
	candidates := BuildHubURLCandidates(CandidateOptions{
		Scheme: "https",
		Port:   8787,
		Ifaces: realisticHost(t).enumerate,
	})
	payload := PairingPayload{
		V:          2,
		HubID:      "hub_test",
		HubName:    "Mac mini",
		URLs:       PairingURLs(candidates),
		CertFP:     "sha256:" + strings.Repeat("a", 64),
		WebEnabled: true,
		IssuedAt:   "2026-12-15T09:00:00+08:00",
	}
	uri, err := EncodePairingURI(payload)
	if err != nil {
		t.Fatalf("EncodePairingURI: %v", err)
	}

	decoded, err := DecodePairingURI(uri)
	if err != nil {
		t.Fatalf("DecodePairingURI: %v", err)
	}
	if !reflect.DeepEqual(decoded, payload) {
		t.Fatalf("payload drift after round trip:\n got %+v\nwant %+v", decoded, payload)
	}
	reencoded, err := EncodePairingURI(decoded)
	if err != nil {
		t.Fatalf("re-encode: %v", err)
	}
	if reencoded != uri {
		t.Fatalf("URI is not stable across a round trip:\n%s\n%s", uri, reencoded)
	}

	_, data, ok := strings.Cut(uri, "?data=")
	if !ok {
		t.Fatalf("pairing URI missing data parameter: %s", uri)
	}
	body, err := base64.RawURLEncoding.DecodeString(data)
	if err != nil {
		t.Fatalf("decode payload base64: %v", err)
	}
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(body, &keys); err != nil {
		t.Fatalf("unmarshal payload: %v", err)
	}
	allowed := map[string]struct{}{}
	for _, f := range baselinePayloadFields {
		allowed[f] = struct{}{}
	}
	for key := range keys {
		if _, ok := allowed[key]; !ok {
			t.Fatalf("pairing payload gained a forbidden field %q: %s", key, string(body))
		}
	}
	for _, f := range []string{"v", "hub_id", "hub_name", "urls", "web_enabled", "issued_at"} {
		if _, ok := keys[f]; !ok {
			t.Fatalf("pairing payload lost required field %q: %s", f, string(body))
		}
	}

	withCandidates, err := json.Marshal(map[string]any{
		"v": 2, "hub_id": "hub_test", "hub_name": "Mac mini",
		"urls": []string{"https://192.168.1.5:8787"}, "web_enabled": true,
		"issued_at":      "2026-12-15T09:00:00+08:00",
		"url_candidates": []map[string]any{{"url": "https://192.168.1.5:8787"}},
	})
	if err != nil {
		t.Fatalf("marshal probe payload: %v", err)
	}
	probeURI := "yunshu-sync://v2?data=" + base64.RawURLEncoding.EncodeToString(withCandidates)
	if _, err := DecodePairingURI(probeURI); err == nil {
		t.Fatal("DecodePairingURI must reject unknown payload fields (url_candidates is not part of the payload)")
	}

	var strict strictPayload
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&strict); err != nil {
		t.Fatalf("strict decode of baseline payload: %v", err)
	}
	if dec.More() {
		t.Fatal("unexpected trailing JSON in payload")
	}
	keysList := make([]string, 0, len(keys))
	for key := range keys {
		keysList = append(keysList, key)
	}
	sort.Strings(keysList)
	want := append([]string(nil), baselinePayloadFields...)
	sort.Strings(want)
	if !reflect.DeepEqual(keysList, want) {
		t.Fatalf("payload field set drifted: got %v, want %v", keysList, want)
	}
}

func TestManagerURLCandidatesFeedURLsStatusAndPairingInfo(t *testing.T) {
	clk := newFakeClock()
	mgr, err := NewManager(HostConfig{
		DataDir:       t.TempDir(),
		ListenAddr:    "127.0.0.1:0",
		HubName:       "Desktop Hub",
		TLSSelfSigned: true,
	}, clk.Now, WithManagerStoreOptions(WithKDFParams(testKDFParams())))
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Stop(context.Background()) })
	if _, err := mgr.SetPassword(context.Background(), "desktop-secret", false); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	if err := mgr.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = mgr.Stop(context.Background()) }()

	info, err := mgr.PairingInfo(context.Background())
	if err != nil {
		t.Fatalf("PairingInfo: %v", err)
	}
	status, err := mgr.Status(context.Background())
	if err != nil {
		t.Fatalf("Status: %v", err)
	}

	if len(info.Payload.URLs) != 1 || !strings.HasPrefix(info.Payload.URLs[0], "https://127.0.0.1:") {
		t.Fatalf("unexpected pairing urls: %v", info.Payload.URLs)
	}
	if len(info.URLCandidates) != 1 || info.URLCandidates[0].Kind != string(HostKindLoopback) {
		t.Fatalf("unexpected candidates: %+v", info.URLCandidates)
	}
	if !reflect.DeepEqual(status.URLs, info.Payload.URLs) {
		t.Fatalf("HostStatus.URLs %v != pairing urls %v", status.URLs, info.Payload.URLs)
	}
	if !reflect.DeepEqual(status.URLCandidates, info.URLCandidates) {
		t.Fatalf("HostStatus.URLCandidates %+v != PairingInfo.URLCandidates %+v", status.URLCandidates, info.URLCandidates)
	}
	if !reflect.DeepEqual(status.URLs, mgr.URLs()) {
		t.Fatalf("Manager.URLs() %v != HostStatus.URLs %v", mgr.URLs(), status.URLs)
	}

	decoded, err := DecodePairingURI(info.URI)
	if err != nil {
		t.Fatalf("DecodePairingURI: %v", err)
	}
	if !reflect.DeepEqual(decoded.URLs, status.URLs) {
		t.Fatalf("URI urls %v != HostStatus.URLs %v", decoded.URLs, status.URLs)
	}
}

func TestManagerURLCandidatesWithInjectedInterfaces(t *testing.T) {
	ifaces := realisticHost(t)
	clk := newFakeClock()
	mgr, err := NewManager(HostConfig{
		DataDir:    t.TempDir(),
		ListenAddr: ":8787",
		HubName:    "Desktop Hub",
		PublicURL:  "https://mac.tailnet-1234.ts.net",
	}, clk.Now,
		WithManagerStoreOptions(WithKDFParams(testKDFParams())),
		WithManagerIfaceEnumerator(ifaces.enumerate),
	)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Stop(context.Background()) })

	status, err := mgr.Status(context.Background())
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if len(status.URLCandidates) == 0 {
		t.Fatal("expected candidates from injected enumerator")
	}
	if status.URLCandidates[0].URL != "https://mac.tailnet-1234.ts.net" || status.URLCandidates[0].Rank != 0 {
		t.Fatalf("public_url must be the first candidate: %+v", status.URLCandidates)
	}
	if !reflect.DeepEqual(status.URLs, PairingURLs(status.URLCandidates)) {
		t.Fatalf("HostStatus.URLs %v does not mirror candidates", status.URLs)
	}
	if len(status.URLs) > MaxPairingURLCandidates {
		t.Fatalf("HostStatus.URLs exceeds %d entries: %v", MaxPairingURLCandidates, status.URLs)
	}
	tsIdx, lanIdx := -1, -1
	for i, u := range status.URLs {
		if strings.Contains(u, "100.101.102.103") {
			tsIdx = i
		}
		if strings.Contains(u, "192.168.1.5") {
			lanIdx = i
		}
	}
	if tsIdx < 0 || lanIdx < 0 {
		t.Fatalf("expected both Tailscale and LAN urls, got %v", status.URLs)
	}
	if tsIdx > lanIdx {
		t.Fatalf("Tailscale must rank before LAN: %v", status.URLs)
	}
	var virtualInURI bool
	for _, c := range status.URLCandidates {
		if c.Kind != string(HostKindVirtual) {
			continue
		}
		for _, u := range status.URLs {
			if u == c.URL {
				virtualInURI = true
			}
		}
	}
	if virtualInURI {
		t.Fatalf("virtual candidate leaked into the URI: %v", status.URLs)
	}
}

func TestDiscoverInterfaceAddrsIsIPv4Only(t *testing.T) {
	for _, ia := range DiscoverInterfaceAddrs() {
		if ia.IP == nil || ia.IP.To4() == nil {
			t.Fatalf("DiscoverInterfaceAddrs returned a non-IPv4 address: %+v", ia)
		}
		if ia.IP.IsLoopback() || ia.IP.IsLinkLocalUnicast() || ia.IP.IsMulticast() {
			t.Fatalf("DiscoverInterfaceAddrs returned a non-routable address: %+v", ia)
		}
		if strings.TrimSpace(ia.Name) == "" {
			t.Fatalf("DiscoverInterfaceAddrs returned an empty interface name: %+v", ia)
		}
	}
	ips := DiscoverLANIPs()
	ifaces := DiscoverInterfaceAddrs()
	if len(ifaces) > 0 {
		candidates := BuildHubURLCandidates(CandidateOptions{
			Scheme:     "http",
			Port:       8787,
			ListenAddr: "0.0.0.0:8787",
		})
		if len(candidates) != len(ips) {
			t.Fatalf("DiscoverLANIPs returned %d ips but %d candidates: %v vs %+v", len(ips), len(candidates), ips, candidates)
		}
		for i, c := range candidates {
			if got, want := ips[i].String(), candidateHost(c.URL); got != want {
				t.Fatalf("DiscoverLANIPs is not rank-ordered at %d: got %s, want %s (%+v)", i, got, want, candidates)
			}
		}
	}
	urls := DiscoverLANURLs("http", 8787)
	if len(urls) != len(ips) {
		t.Fatalf("DiscoverLANURLs returned %d urls for %d ips", len(urls), len(ips))
	}
}

func TestClassifyNetworkZone(t *testing.T) {
	cases := []struct {
		input string
		want  string
	}{
		// Loopback
		{"127.0.0.1", NetworkZoneLoopback},
		{"127.0.1.42", NetworkZoneLoopback},
		{"127.0.0.1:8787", NetworkZoneLoopback},
		{"::1", NetworkZoneLoopback},
		{"[::1]:8787", NetworkZoneLoopback},
		{"::ffff:127.0.0.1", NetworkZoneLoopback},
		{"localhost", NetworkZoneLoopback},
		{"hub.localhost", NetworkZoneLoopback},

		// RFC 1918 LAN + IPv6 ULA
		{"10.0.0.1", NetworkZoneLAN},
		{"10.255.255.254", NetworkZoneLAN},
		{"172.16.0.1", NetworkZoneLAN},
		{"172.31.255.254", NetworkZoneLAN},
		{"192.168.1.50", NetworkZoneLAN},
		{"192.168.1.50:51234", NetworkZoneLAN},
		{"::ffff:192.168.1.50", NetworkZoneLAN},
		{"fd00::1234", NetworkZoneLAN},

		// Tailscale CGNAT (100.64.0.0/10) + Tailscale IPv6 ULA
		{"100.64.0.0", NetworkZoneTailscale},
		{"100.100.100.100", NetworkZoneTailscale},
		{"100.127.255.255", NetworkZoneTailscale},
		{"100.101.102.103:8787", NetworkZoneTailscale},
		{"::ffff:100.101.102.103", NetworkZoneTailscale},
		{"fd7a:115c:a1e0::ab12", NetworkZoneTailscale},

		// Public + CGNAT/RFC1918 boundaries + fail-closed invalid inputs
		{"100.63.255.255", NetworkZonePublic},
		{"100.128.0.0", NetworkZonePublic},
		{"172.15.255.255", NetworkZonePublic},
		{"172.32.0.0", NetworkZonePublic},
		{"8.8.8.8", NetworkZonePublic},
		{"1.1.1.1:443", NetworkZonePublic},
		{"2001:db8::1", NetworkZonePublic},
		{"", NetworkZonePublic},
		{"   ", NetworkZonePublic},
		{"not-an-ip", NetworkZonePublic},
		{"hub.example.com", NetworkZonePublic},
	}

	for _, tc := range cases {
		if got := ClassifyNetworkZone(tc.input); got != tc.want {
			t.Errorf("ClassifyNetworkZone(%q) = %q, want %q", tc.input, got, tc.want)
		}
	}
}
