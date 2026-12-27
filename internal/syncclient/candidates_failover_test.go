package syncclient

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/netproxy"
)

// Virtual hub addresses used by the LAN → Tailscale failover fixtures. They are
// never dialled directly: the test HTTP proxy routes each virtual host to a real
// httptest server, so netclass classification (LAN rank 2 vs Tailscale rank 1)
// runs against realistic hub URLs.
const (
	virtualLANHost       = "192.168.1.5:8787"
	virtualTailscaleHost = "100.64.1.5:8787"
)

// virtualRoute is one address of the simulated device network.
type virtualRoute struct {
	mu      sync.Mutex
	backend string
	delay   time.Duration
	down    bool
	probes  int
}

func (r *virtualRoute) setBackend(backend string) {
	r.mu.Lock()
	r.backend = backend
	r.mu.Unlock()
}

func (r *virtualRoute) setDown(down bool) {
	r.mu.Lock()
	r.down = down
	r.mu.Unlock()
}

func (r *virtualRoute) setDelay(d time.Duration) {
	r.mu.Lock()
	r.delay = d
	r.mu.Unlock()
}

func (r *virtualRoute) probeCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.probes
}

// virtualNetProxy simulates a phone that reaches the same hub through a home LAN
// address and a Tailscale address, where either address can be slow or gone.
type virtualNetProxy struct {
	routes    map[string]*virtualRoute
	srv       *httptest.Server
	proxyConf netproxy.ProxyConfig
}

func newVirtualNetProxy(t *testing.T) *virtualNetProxy {
	t.Helper()
	proxy := &virtualNetProxy{
		routes: map[string]*virtualRoute{
			virtualLANHost:       {},
			virtualTailscaleHost: {},
		},
	}
	proxy.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		route, ok := proxy.routes[r.Host]
		if !ok {
			http.Error(w, "no route for host "+r.Host, http.StatusBadGateway)
			return
		}
		route.mu.Lock()
		backend, delay, down := route.backend, route.delay, route.down
		if r.URL.Path == "/v1/healthz" {
			route.probes++
		}
		route.mu.Unlock()
		if down {
			// Abort the connection without a response so the client observes a
			// transport-layer failure (what a phone sees when leaving home).
			panic(http.ErrAbortHandler)
		}
		if backend == "" {
			http.Error(w, "route has no backend", http.StatusBadGateway)
			return
		}
		if delay > 0 {
			time.Sleep(delay)
		}
		target, err := url.Parse(backend)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		httputil.NewSingleHostReverseProxy(target).ServeHTTP(w, r)
	}))
	t.Cleanup(proxy.srv.Close)

	parsed, err := url.Parse(proxy.srv.URL)
	if err != nil {
		t.Fatalf("parse proxy URL: %v", err)
	}
	port, err := strconv.Atoi(parsed.Port())
	if err != nil {
		t.Fatalf("parse proxy port %q: %v", parsed.Port(), err)
	}
	proxy.proxyConf = netproxy.ProxyConfig{
		Enabled:          true,
		ActiveProfileID:  "test-proxy",
		BypassPrivateLAN: false, // route LAN and CGNAT addresses through the proxy
		ProxyForLANHub:   true,
		Profiles: []netproxy.ProxyProfile{{
			ID:   "test-proxy",
			Name: "test proxy",
			Type: netproxy.ProxyTypeHTTP,
			Host: parsed.Hostname(),
			Port: port,
		}},
	}
	return proxy
}

func (p *virtualNetProxy) config() netproxy.ProxyConfig { return p.proxyConf }

func (p *virtualNetProxy) route(host string) *virtualRoute { return p.routes[host] }

// healthzStub answers /v1/healthz with a fixed hub identity and a configurable
// status for every other endpoint.
type healthzStub struct {
	mu           sync.Mutex
	hubID        string
	status       int
	probeCount   int
	requestCount int
	dataRequests int
	srv          *httptest.Server
}

func newHealthzStub(t *testing.T, hubID string, status int) *healthzStub {
	t.Helper()
	stub := &healthzStub{hubID: hubID, status: status}
	stub.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stub.mu.Lock()
		stub.requestCount++
		if r.URL.Path == "/v1/healthz" {
			stub.probeCount++
		} else {
			stub.dataRequests++
		}
		hubID, status := stub.hubID, stub.status
		stub.mu.Unlock()
		if r.URL.Path == "/v1/healthz" {
			_ = json.NewEncoder(w).Encode(HubHealth{
				OK:        true,
				Service:   "yunshu-hub",
				Version:   "2.0.0",
				HubID:     hubID,
				HubName:   "Stub Hub",
				KDFSalt:   base64.RawURLEncoding.EncodeToString([]byte("0123456789abcdef")),
				KDFParams: fastTestKDFParams(),
			})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"error":"boom","code":"YUNSHU_INTERNAL"}`))
	}))
	t.Cleanup(stub.srv.Close)
	return stub
}

func (s *healthzStub) probes() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.probeCount
}

// failoverClock is an injected, manually advanced clock (never time.Now).
type failoverClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFailoverClock() *failoverClock {
	return &failoverClock{now: time.Date(2026, 12, 10, 10, 0, 0, 0, model.Shanghai)}
}

func (c *failoverClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *failoverClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

func newFailoverClient(t *testing.T, clock *failoverClock, proxyCfg netproxy.ProxyConfig) *Client {
	t.Helper()
	client, err := New(openTempStore(t), Options{
		Custody:     NewMemoryCustody(),
		Clock:       clock.Now,
		ProxyConfig: proxyCfg,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return client
}

// seedPairedClient writes a paired sync_state plus the candidate set directly, so
// failover can be exercised without a full pairing handshake.
func seedPairedClient(t *testing.T, client *Client, hubID, hubURL, certFP string, candidates []string) {
	t.Helper()
	ctx := context.Background()
	if err := client.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO sync_state(profile_id, hub_id, hub_url, cert_fp, status, last_error)
			VALUES (?, ?, ?, ?, 'idle', '')
			ON CONFLICT(profile_id) DO UPDATE SET
				hub_id = excluded.hub_id,
				hub_url = excluded.hub_url,
				cert_fp = excluded.cert_fp,
				status = 'idle',
				last_error = ''`,
			client.profileID, hubID, hubURL, certFP); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM sync_hub_candidates WHERE profile_id = ?`, client.profileID); err != nil {
			return err
		}
		for _, cand := range candidates {
			if err := persistCandidateTx(ctx, tx, client.profileID, cand, true, 0, ""); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("seed sync_state: %v", err)
	}
	// A cached access token keeps the seeded tests on the real endpoint instead of
	// bouncing through /v1/vault/refresh.
	client.mu.Lock()
	client.accessToken = "seeded-access-token"
	client.accessExp = time.Time{}
	client.hubActive = activeHub{}
	client.failoverAt = time.Time{}
	client.mu.Unlock()
	client.setActiveHubURL(hubID, hubURL)
}

func loadPersistedHubURL(t *testing.T, client *Client) string {
	t.Helper()
	state, err := client.loadSyncState(context.Background())
	if err != nil {
		t.Fatalf("loadSyncState: %v", err)
	}
	return state.HubURL
}

func TestProbeRankedPrefersSlowTailscaleOverFastLAN(t *testing.T) {
	lan := newHealthzStub(t, "hub_rank_01", http.StatusOK)
	ts := newHealthzStub(t, "hub_rank_01", http.StatusOK)
	vnet := newVirtualNetProxy(t)
	vnet.route(virtualLANHost).setBackend(lan.srv.URL)
	vnet.route(virtualTailscaleHost).setBackend(ts.srv.URL)
	vnet.route(virtualTailscaleHost).setDelay(250 * time.Millisecond)

	lanURL := "http://" + virtualLANHost
	tsURL := "http://" + virtualTailscaleHost
	outcomes := ProbeRanked(context.Background(), []string{lanURL, tsURL}, "", vnet.config(), time.Now, ProbeOptions{})

	if len(outcomes) != 2 {
		t.Fatalf("expected 2 probe outcomes, got %d: %+v", len(outcomes), outcomes)
	}
	best, ok := bestProbeOutcome(outcomes)
	if !ok {
		t.Fatalf("expected a reachable candidate: %+v", outcomes)
	}
	if best.Result.URL != tsURL {
		// Roaming-safe selection: a slower Tailscale address still wins over a
		// faster LAN address, because the LAN address dies when leaving home.
		t.Fatalf("expected Tailscale candidate %s to win, got %s (outcomes %+v)", tsURL, best.Result.URL, outcomes)
	}
	if best.Rank >= hubCandidateRank(lanURL) {
		t.Fatalf("expected Tailscale rank < LAN rank, got %d vs %d", best.Rank, hubCandidateRank(lanURL))
	}
	var lanOutcome ProbeOutcome
	for _, out := range outcomes {
		if out.Result.URL == lanURL {
			lanOutcome = out
		}
	}
	if !lanOutcome.Reachable() {
		t.Fatalf("expected the fast LAN candidate to stay reachable: %+v", lanOutcome)
	}
	if lanOutcome.Result.LatencyMS >= best.Result.LatencyMS {
		t.Fatalf("fixture expects the LAN candidate to be faster (lan=%dms ts=%dms)",
			lanOutcome.Result.LatencyMS, best.Result.LatencyMS)
	}
}

func TestProbeRankedRejectsMismatchedHubIDAndCertFingerprint(t *testing.T) {
	ctx := context.Background()
	hub := newHealthzStub(t, "hub_expected", http.StatusOK)

	outcomes := ProbeRanked(ctx, []string{hub.srv.URL}, "", netproxy.ProxyConfig{}, time.Now, ProbeOptions{ExpectHubID: "hub_somebody_else"})
	if len(outcomes) != 1 {
		t.Fatalf("expected 1 outcome, got %+v", outcomes)
	}
	if !errors.Is(outcomes[0].Err, ErrHubIDMismatch) {
		t.Fatalf("expected ErrHubIDMismatch, got %v", outcomes[0].Err)
	}
	if outcomes[0].Reachable() {
		t.Fatalf("a foreign hub_id candidate must never be reachable: %+v", outcomes[0])
	}
	if _, ok := bestProbeOutcome(outcomes); ok {
		t.Fatal("a foreign hub_id candidate must never be selected")
	}

	tlsSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(HubHealth{OK: true, HubID: "hub_pinned", Service: "yunshu-hub"})
	}))
	defer tlsSrv.Close()
	wrongFP := "sha256:" + strings.Repeat("0", 64)
	if wrongFP == CertFingerprintFromDER(tlsSrv.Certificate().Raw) {
		wrongFP = "sha256:" + strings.Repeat("1", 64)
	}
	pinned := ProbeRanked(ctx, []string{tlsSrv.URL}, wrongFP, netproxy.ProxyConfig{}, time.Now, ProbeOptions{})
	if len(pinned) != 1 {
		t.Fatalf("expected 1 pinned outcome, got %+v", pinned)
	}
	if !errors.Is(pinned[0].Err, ErrCertFingerprintMismatch) {
		t.Fatalf("expected ErrCertFingerprintMismatch, got %v", pinned[0].Err)
	}
	if pinned[0].Reachable() {
		t.Fatalf("a certificate mismatch must never be selected: %+v", pinned[0])
	}
}

func TestPairPersistsRankedCandidates(t *testing.T) {
	ctx := context.Background()
	clock := newFailoverClock()
	hub := newMockSyncHub(t, "vault-password")
	vnet := newVirtualNetProxy(t)
	vnet.route(virtualLANHost).setBackend(hub.srv.URL)
	vnet.route(virtualTailscaleHost).setBackend(hub.srv.URL)
	// Tailscale answers slower, yet must still win the roaming-safe selection.
	vnet.route(virtualTailscaleHost).setDelay(120 * time.Millisecond)

	client := newFailoverClient(t, clock, vnet.config())
	status, err := client.Pair(ctx, PairConfig{
		HubURL:        "http://" + virtualLANHost,
		CandidateURLs: []string{"http://" + virtualTailscaleHost},
		Password:      "vault-password",
		DeviceName:    "Pixel",
		Platform:      "android",
	})
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}
	if status.HubURL != "http://"+virtualTailscaleHost {
		t.Fatalf("expected the Tailscale candidate to be selected, got %q", status.HubURL)
	}

	candidates, err := client.loadCandidates(ctx)
	if err != nil {
		t.Fatalf("loadCandidates: %v", err)
	}
	if len(candidates) != 2 {
		t.Fatalf("expected both hub candidates to be persisted, got %+v", candidates)
	}
	if candidates[0].URL != "http://"+virtualTailscaleHost {
		t.Fatalf("expected Tailscale candidate first by rank, got %+v", candidates)
	}
	byURL := map[string]candidateRecord{}
	for _, cand := range candidates {
		byURL[cand.URL] = cand
	}
	lan := byURL["http://"+virtualLANHost]
	if lan.Kind != "lan" {
		t.Fatalf("expected LAN candidate kind lan, got %q", lan.Kind)
	}
	ts := byURL["http://"+virtualTailscaleHost]
	if ts.Kind != "tailscale_ip" {
		t.Fatalf("expected Tailscale candidate kind tailscale_ip, got %q", ts.Kind)
	}
	if ts.Rank >= lan.Rank {
		t.Fatalf("expected Tailscale rank < LAN rank, got %d vs %d", ts.Rank, lan.Rank)
	}
	if ts.LastOKAt == "" {
		t.Fatalf("expected probe evidence for the selected candidate: %+v", ts)
	}
}

func TestFailoverSwitchesToTailscaleWhenLANDown(t *testing.T) {
	ctx := context.Background()
	clock := newFailoverClock()
	hub := newMockSyncHub(t, "vault-password")
	vnet := newVirtualNetProxy(t)
	vnet.route(virtualLANHost).setBackend(hub.srv.URL)
	vnet.route(virtualTailscaleHost).setBackend(hub.srv.URL)
	// Pairing happens at home: only the LAN address reaches the hub.
	vnet.route(virtualTailscaleHost).setDown(true)

	client := newFailoverClient(t, clock, vnet.config())
	if _, err := client.Pair(ctx, PairConfig{
		HubURL:        "http://" + virtualLANHost,
		CandidateURLs: []string{"http://" + virtualTailscaleHost},
		Password:      "vault-password",
		DeviceName:    "Pixel",
		Platform:      "android",
	}); err != nil {
		t.Fatalf("Pair: %v", err)
	}
	if got := loadPersistedHubURL(t, client); got != "http://"+virtualLANHost {
		t.Fatalf("expected pairing over LAN, got %q", got)
	}

	// One local change so the next PushPull really pushes and pulls.
	nowStr := clock.Now().Format(time.RFC3339)
	if err := client.store.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO tags(tag_id, name, color_token, created_at) VALUES('tag_office', '办公', 'blue', ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "tag", "tag_office", "create", 1, map[string]any{"tag_id": "tag_office"}, nowStr)
		return nil
	}); err != nil {
		t.Fatalf("seed local change: %v", err)
	}

	// Leave home: LAN gone, Tailscale reachable again.
	vnet.route(virtualLANHost).setDown(true)
	vnet.route(virtualTailscaleHost).setDown(false)
	clock.Advance(time.Second)

	res, err := client.PushPull(ctx)
	if err != nil {
		t.Fatalf("PushPull after leaving the LAN: %v", err)
	}
	if res.PushedCount == 0 {
		t.Fatalf("expected the pending local change to be pushed through the new address: %+v", res)
	}
	if got := loadPersistedHubURL(t, client); got != "http://"+virtualTailscaleHost {
		t.Fatalf("expected sync_state.hub_url switched to Tailscale, got %q", got)
	}

	// The next cycle must keep working from the Tailscale address.
	clock.Advance(time.Second)
	if _, err := client.PushPull(ctx); err != nil {
		t.Fatalf("second PushPull over Tailscale: %v", err)
	}
}

func TestFailoverSkippedOnHTTPError(t *testing.T) {
	clock := newFailoverClock()
	broken := newHealthzStub(t, "hub_http_500", http.StatusInternalServerError)
	healthy := newHealthzStub(t, "hub_http_500", http.StatusOK)

	client := newFailoverClient(t, clock, netproxy.ProxyConfig{})
	seedPairedClient(t, client, "hub_http_500", broken.srv.URL, "", []string{broken.srv.URL, healthy.srv.URL})

	_, err := client.ListDevices(context.Background())
	if err == nil {
		t.Fatal("expected the HTTP 500 to surface as an error")
	}
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusInternalServerError {
		t.Fatalf("expected an APIError 500, got %v", err)
	}
	if got := loadPersistedHubURL(t, client); got != broken.srv.URL {
		t.Fatalf("HTTP 5xx must never trigger a failover, hub_url became %q", got)
	}
	if healthy.probes() != 0 {
		t.Fatalf("HTTP 5xx must not probe other candidates, got %d probes", healthy.probes())
	}
}

func TestFailoverRejectsHubIDMismatch(t *testing.T) {
	clock := newFailoverClock()
	current := newHealthzStub(t, "hub_owner", http.StatusOK)
	foreign := newHealthzStub(t, "hub_intruder", http.StatusOK)
	current.srv.Close() // the paired address stops answering

	client := newFailoverClient(t, clock, netproxy.ProxyConfig{})
	seedPairedClient(t, client, "hub_owner", current.srv.URL, "", []string{current.srv.URL, foreign.srv.URL})

	_, err := client.ListDevices(context.Background())
	if err == nil {
		t.Fatal("expected the transport failure to surface")
	}
	if got := loadPersistedHubURL(t, client); got != current.srv.URL {
		t.Fatalf("a candidate with a different hub_id must never be selected, hub_url became %q", got)
	}
	if foreign.dataRequests != 0 {
		t.Fatalf("expected only a healthz probe against the foreign hub, got %d data requests", foreign.dataRequests)
	}
}

func TestFailoverRejectsTLSCertFingerprintMismatch(t *testing.T) {
	clock := newFailoverClock()
	current := newHealthzStub(t, "hub_tls_owner", http.StatusOK)
	current.srv.Close()
	tlsSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(HubHealth{OK: true, Service: "yunshu-hub", HubID: "hub_tls_owner"})
	}))
	defer tlsSrv.Close()

	pinned := "sha256:" + strings.Repeat("a", 64)
	if pinned == CertFingerprintFromDER(tlsSrv.Certificate().Raw) {
		pinned = "sha256:" + strings.Repeat("b", 64)
	}
	client := newFailoverClient(t, clock, netproxy.ProxyConfig{})
	seedPairedClient(t, client, "hub_tls_owner", current.srv.URL, pinned, []string{current.srv.URL, tlsSrv.URL})

	_, err := client.ListDevices(context.Background())
	if err == nil {
		t.Fatal("expected the transport failure to surface")
	}
	if got := loadPersistedHubURL(t, client); got != current.srv.URL {
		t.Fatalf("a certificate mismatch must never trigger a switch, hub_url became %q", got)
	}
}

func TestFailoverThrottledWithinThirtySeconds(t *testing.T) {
	ctx := context.Background()
	clock := newFailoverClock()
	dead := newHealthzStub(t, "hub_throttle", http.StatusOK)
	dead.srv.Close()
	healthy := newHealthzStub(t, "hub_throttle", http.StatusOK)

	client := newFailoverClient(t, clock, netproxy.ProxyConfig{})
	seedPairedClient(t, client, "hub_throttle", dead.srv.URL, "", []string{dead.srv.URL, healthy.srv.URL})
	state, err := client.loadSyncState(ctx)
	if err != nil {
		t.Fatalf("loadSyncState: %v", err)
	}

	if _, switched := client.failover(ctx, state); !switched {
		t.Fatal("expected the first failover to switch to the healthy candidate")
	}
	firstProbes := healthy.probes()
	if firstProbes == 0 {
		t.Fatal("expected the first failover to probe the healthy candidate")
	}

	clock.Advance(10 * time.Second)
	if _, switched := client.failover(ctx, state); switched {
		t.Fatal("expected the second failover inside the 30s window to be throttled")
	}
	if probes := healthy.probes(); probes != firstProbes {
		t.Fatalf("expected no re-probe within 30s, probes went %d → %d", firstProbes, probes)
	}

	clock.Advance(21 * time.Second)
	// Point the failed address back at the dead hub to force a new attempt window.
	seedPairedClient(t, client, "hub_throttle", dead.srv.URL, "", []string{dead.srv.URL, healthy.srv.URL})
	state, err = client.loadSyncState(ctx)
	if err != nil {
		t.Fatalf("loadSyncState: %v", err)
	}
	if _, switched := client.failover(ctx, state); !switched {
		t.Fatal("expected the failover to probe again once the 30s window elapsed")
	}
	if probes := healthy.probes(); probes <= firstProbes {
		t.Fatalf("expected a new probe after the throttle window, probes stayed at %d", probes)
	}
}

func TestFailoverAllCandidatesUnreachableReturnsOriginalError(t *testing.T) {
	clock := newFailoverClock()
	current := newHealthzStub(t, "hub_offline", http.StatusOK)
	other := newHealthzStub(t, "hub_offline", http.StatusOK)
	current.srv.Close()
	other.srv.Close()

	client := newFailoverClient(t, clock, netproxy.ProxyConfig{})
	seedPairedClient(t, client, "hub_offline", current.srv.URL, "", []string{current.srv.URL, other.srv.URL})

	_, err := client.ListDevices(context.Background())
	if err == nil {
		t.Fatal("expected a transport error when every candidate is unreachable")
	}
	if !isTransportError(err) {
		t.Fatalf("expected the original transport error, got %v", err)
	}
	if got := loadPersistedHubURL(t, client); got != current.srv.URL {
		t.Fatalf("expected hub_url to stay on the original address, got %q", got)
	}
}

func TestCandidatesSchemaAndTransportClassification(t *testing.T) {
	client := newFailoverClient(t, newFailoverClock(), netproxy.ProxyConfig{})
	seedPairedClient(t, client, "hub_schema", "http://"+virtualLANHost, "", []string{"http://" + virtualLANHost, "http://" + virtualTailscaleHost})
	rows, err := client.loadCandidates(context.Background())
	if err != nil {
		t.Fatalf("loadCandidates: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("expected 2 persisted candidates, got %+v", rows)
	}
	if rows[0].Rank > rows[1].Rank {
		t.Fatalf("candidates must be ordered by rank, got %+v", rows)
	}
	for _, row := range rows {
		if row.Kind == "" {
			t.Fatalf("candidate %s lost its netclass kind", row.URL)
		}
	}

	cases := []struct {
		name string
		err  error
		want bool
	}{
		{"nil", nil, false},
		{"api 500", &APIError{StatusCode: 500, Code: "YUNSHU_INTERNAL"}, false},
		{"cert mismatch", fmt.Errorf("wrapped: %w", ErrCertFingerprintMismatch), false},
		{"hub id mismatch", fmt.Errorf("wrapped: %w", ErrHubIDMismatch), false},
		{"ctx canceled", context.Canceled, false},
		{"deadline", fmt.Errorf("dial: %w", context.DeadlineExceeded), true},
		{"eof", fmt.Errorf("read: %w", io.EOF), true},
	}
	for _, tc := range cases {
		if got := isTransportError(tc.err); got != tc.want {
			t.Fatalf("isTransportError(%s) = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestCandidatesRequestRewriteKeepsHubBasePath(t *testing.T) {
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "http://192.168.1.5:8787/v1/sync/pull?since_seq=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	retry, err := rebuildRequestForHub(req, "http://192.168.1.5:8787", "https://hub.tailnet.ts.net:8787")
	if err != nil {
		t.Fatalf("rebuildRequestForHub: %v", err)
	}
	want := "https://hub.tailnet.ts.net:8787/v1/sync/pull?since_seq=1"
	if retry.URL.String() != want {
		t.Fatalf("retry URL = %q, want %q", retry.URL.String(), want)
	}
}
