package synchub

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// testHub boots an isolated hub store + HTTP handler + one paired device.
type testHub struct {
	clock       *fakeClock
	store       *HubStore
	handler     *Handler
	server      *httptest.Server
	client      *http.Client
	deviceID    string
	sessionID   string
	accessToken string
}

func newTestHub(t *testing.T) *testHub {
	t.Helper()
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	if _, err := st.InitVault(context.Background(), "Test Hub", "hub-test-password", false, false, false); err != nil {
		t.Fatalf("InitVault: %v", err)
	}
	h, err := NewHandler(st, NewEventBroker(), clk.Now, HandlerOptions{
		MaxAuthFailures: 5,
		LockoutBase:     30 * time.Second,
		LockoutMax:      2 * time.Minute,
	})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	pair, err := st.RegisterDeviceAndSession(context.Background(), "Test iPhone", "ios", "ios-test-1", "127.0.0.1", "", "")
	if err != nil {
		t.Fatalf("RegisterDeviceAndSession: %v", err)
	}
	srv := httptest.NewServer(h)
	t.Cleanup(func() {
		srv.Close()
		_ = st.Close()
	})
	return &testHub{
		clock:       clk,
		store:       st,
		handler:     h,
		server:      srv,
		client:      &http.Client{Transport: &http.Transport{DisableCompression: true}, Timeout: 5 * time.Second},
		deviceID:    pair.DeviceID,
		sessionID:   pair.SessionID,
		accessToken: pair.AccessToken,
	}
}

type httpResult struct {
	status int
	header http.Header
	body   []byte
}

// do performs an HTTP request against the test server. bearer may be a session
// access token or an `yst_` automation token; extra headers are applied as-is.
func (h *testHub) do(t *testing.T, method, path, bearer string, body []byte, headers map[string]string) httpResult {
	t.Helper()
	var reader io.Reader
	if body != nil {
		reader = strings.NewReader(string(body))
	}
	req, err := http.NewRequest(method, h.server.URL+path, reader)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	return httpResult{status: resp.StatusCode, header: resp.Header, body: raw}
}

func (r httpResult) errCode(t *testing.T) string {
	t.Helper()
	var e ErrorResponse
	if err := json.Unmarshal(r.body, &e); err != nil {
		t.Fatalf("decode error envelope %q: %v", string(r.body), err)
	}
	return e.Code
}

func (h *testHub) createToken(t *testing.T, req CreateAutomationTokenRequest) CreateAutomationTokenResponse {
	t.Helper()
	out, err := h.store.CreateAutomationToken(context.Background(), req, h.deviceID)
	if err != nil {
		t.Fatalf("CreateAutomationToken: %v", err)
	}
	return out
}

func revPtr(v int) *int { return &v }

func mountSnapshotProvider(h *testHub, seen *[]WidgetSnapshotRequest) {
	h.handler.SetWidgetSnapshotProvider(func(_ context.Context, req WidgetSnapshotRequest) (WidgetSnapshotPayload, error) {
		if seen != nil {
			*seen = append(*seen, req)
		}
		return WidgetSnapshotPayload{
			Body:       []byte(`{"schema":"widget_snapshot_v1","content_rev":"41d07a9e2c55b183"}`),
			ContentRev: "41d07a9e2c55b183",
		}, nil
	})
}

func TestWidgetsSnapshotAuthSession(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)

	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", hub.accessToken, nil, nil)
	if res.status != http.StatusOK {
		t.Fatalf("status = %d body=%s", res.status, res.body)
	}
	if got := res.header.Get("ETag"); got != `W/"ws1-41d07a9e2c55b183"` {
		t.Fatalf("ETag = %q", got)
	}
	if got := res.header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q", got)
	}
	if got := res.header.Get("Vary"); !strings.Contains(got, "Authorization") || !strings.Contains(got, "Cookie") {
		t.Fatalf("Vary = %q", got)
	}
	if got := res.header.Get("X-Yunshu-Masked"); got != "0" {
		t.Fatalf("X-Yunshu-Masked = %q", got)
	}
	if got := res.header.Get("Content-Type"); got != "application/json; charset=utf-8" {
		t.Fatalf("Content-Type = %q", got)
	}
	if got := res.header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q", got)
	}
	if !strings.Contains(string(res.body), "widget_snapshot_v1") {
		t.Fatalf("unexpected body %s", res.body)
	}
}

func TestWidgetsSnapshotAuthCookie(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)

	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", "", nil, map[string]string{
		"Cookie": SessionCookieName + "=" + hub.accessToken,
	})
	if res.status != http.StatusOK {
		t.Fatalf("cookie auth status = %d body=%s", res.status, res.body)
	}
}

func TestWidgetsSnapshotAuthAutomationToken(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "KWGT", Scopes: []string{ScopeWidgetsRead}})

	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", token.Token, nil, nil)
	if res.status != http.StatusOK {
		t.Fatalf("automation auth status = %d body=%s", res.status, res.body)
	}
	if !strings.HasPrefix(token.Token, AutomationTokenPrefix) {
		t.Fatalf("token = %q", token.Token)
	}
}

func TestWidgetsSnapshotNotModified(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)

	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", hub.accessToken, nil, map[string]string{
		"Accept-Encoding": "gzip",
		"If-None-Match":   `W/"ws1-41d07a9e2c55b183"`,
	})
	if res.status != http.StatusNotModified {
		t.Fatalf("status = %d body=%s", res.status, res.body)
	}
	if len(res.body) != 0 {
		t.Fatalf("304 body must be empty, got %q", res.body)
	}
	if enc := res.header.Get("Content-Encoding"); enc != "" {
		t.Fatalf("304 must not be compressed, got Content-Encoding=%q", enc)
	}
	if got := res.header.Get("ETag"); got != `W/"ws1-41d07a9e2c55b183"` {
		t.Fatalf("304 ETag = %q", got)
	}
	if got := res.header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("304 Cache-Control = %q", got)
	}

	// Weak comparison also accepts a plain (strong) form and a list.
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot", hub.accessToken, nil, map[string]string{
		"If-None-Match": `"other", "ws1-41d07a9e2c55b183"`,
	})
	if res.status != http.StatusNotModified {
		t.Fatalf("weak compare status = %d", res.status)
	}

	// A different validator must return a full body.
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot", hub.accessToken, nil, map[string]string{
		"If-None-Match": `W/"ws1-deadbeef"`,
	})
	if res.status != http.StatusOK || len(res.body) == 0 {
		t.Fatalf("mismatched ETag status = %d body=%q", res.status, res.body)
	}
}

func TestWidgetsSnapshotMaskedOverlay(t *testing.T) {
	hub := newTestHub(t)
	var seen []WidgetSnapshotRequest
	mountSnapshotProvider(hub, &seen)

	// masked=1 masks a session call.
	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot?masked=1", hub.accessToken, nil, nil)
	if res.status != http.StatusOK {
		t.Fatalf("masked=1 status = %d", res.status)
	}
	if len(seen) != 1 || !seen[0].Masked {
		t.Fatalf("masked=1 not forwarded: %+v", seen)
	}
	if got := res.header.Get("X-Yunshu-Masked"); got != "1" {
		t.Fatalf("X-Yunshu-Masked = %q", got)
	}

	// masked=0 for a force_masked token must still mask.
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "Shared", Scopes: []string{ScopeWidgetsRead}, ForceMasked: true})
	seen = nil
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot?masked=0", token.Token, nil, nil)
	if res.status != http.StatusOK {
		t.Fatalf("force_masked status = %d", res.status)
	}
	if len(seen) != 1 || !seen[0].Masked || !seen[0].Caller.ForceMasked {
		t.Fatalf("force_masked not honored: %+v", seen)
	}
	if got := res.header.Get("X-Yunshu-Masked"); got != "1" {
		t.Fatalf("force_masked X-Yunshu-Masked = %q", got)
	}

	// Server-side privacy prefs OR in: masked=0 cannot unmask.
	hub.handler.SetWidgetSnapshotProvider(func(_ context.Context, req WidgetSnapshotRequest) (WidgetSnapshotPayload, error) {
		return WidgetSnapshotPayload{Body: []byte(`{}`), ContentRev: "abc", PrivacyMasked: true}, nil
	})
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot?masked=0", hub.accessToken, nil, nil)
	if got := res.header.Get("X-Yunshu-Masked"); got != "1" {
		t.Fatalf("privacy_masked overlay X-Yunshu-Masked = %q", got)
	}

	// Invalid masked value is a 400.
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot?masked=abc", hub.accessToken, nil, nil)
	if res.status != http.StatusBadRequest || res.errCode(t) != CodeInvalidArgument {
		t.Fatalf("masked=abc = %d %s", res.status, res.body)
	}
}

func TestWidgetsSnapshotProviderNotMounted(t *testing.T) {
	hub := newTestHub(t)

	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", hub.accessToken, nil, nil)
	if res.status != http.StatusNotFound || res.errCode(t) != CodeNotFound {
		t.Fatalf("unmounted provider = %d %s", res.status, res.body)
	}
	health := hub.do(t, http.MethodGet, "/v1/healthz", "", nil, nil)
	if strings.Contains(string(health.body), "widgets.v1") {
		t.Fatalf("healthz advertises widgets.v1 without provider: %s", health.body)
	}
	if !strings.Contains(string(health.body), "automation_tokens.v1") {
		t.Fatalf("healthz missing automation_tokens.v1: %s", health.body)
	}

	mountSnapshotProvider(hub, nil)
	health = hub.do(t, http.MethodGet, "/v1/healthz", "", nil, nil)
	if !strings.Contains(string(health.body), "widgets.v1") {
		t.Fatalf("healthz missing widgets.v1 after mount: %s", health.body)
	}
}

func TestWidgetsSnapshotMethodNotAllowed(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)

	res := hub.do(t, http.MethodPost, "/v1/widgets/snapshot", hub.accessToken, []byte(`{}`), nil)
	if res.status != http.StatusMethodNotAllowed || res.errCode(t) != CodeInvalidArgument {
		t.Fatalf("POST snapshot = %d %s", res.status, res.body)
	}
}

func TestWidgetsSnapshotScopeDenied(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "Capture only", Scopes: []string{ScopeCapturePending}})

	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", token.Token, nil, nil)
	if res.status != http.StatusForbidden || res.errCode(t) != CodeScopeDenied {
		t.Fatalf("scope denied = %d %s", res.status, res.body)
	}
}

func TestWidgetsSnapshotRateLimit(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "Rate", Scopes: []string{ScopeWidgetsRead}})

	for i := 0; i < 6; i++ {
		res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", token.Token, nil, map[string]string{
			"If-None-Match": `W/"ws1-41d07a9e2c55b183"`,
		})
		if res.status != http.StatusNotModified {
			t.Fatalf("request %d status = %d", i+1, res.status)
		}
	}

	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", token.Token, nil, nil)
	if res.status != http.StatusTooManyRequests || res.errCode(t) != CodeRateLimited {
		t.Fatalf("7th request = %d %s", res.status, res.body)
	}
	if got := res.header.Get("Retry-After"); got != "10" {
		t.Fatalf("Retry-After = %q, want 10", got)
	}

	// 10s of virtual time refills exactly one token.
	hub.clock.Advance(10 * time.Second)
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot", token.Token, nil, nil)
	if res.status != http.StatusOK {
		t.Fatalf("after refill status = %d body=%s", res.status, res.body)
	}
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot", token.Token, nil, nil)
	if res.status != http.StatusTooManyRequests {
		t.Fatalf("second request after single refill = %d", res.status)
	}
}

func TestWidgetsSnapshotInvalidTokenLockout(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)

	for i := 0; i < 5; i++ {
		bogus, err := RandomToken(32)
		if err != nil {
			t.Fatal(err)
		}
		res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", AutomationTokenPrefix+bogus, nil, nil)
		if res.status != http.StatusUnauthorized || res.errCode(t) != CodeAuthInvalid {
			t.Fatalf("invalid token #%d = %d %s", i+1, res.status, res.body)
		}
	}

	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", hub.accessToken, nil, nil)
	if res.status != http.StatusTooManyRequests || res.errCode(t) != CodeAuthLocked {
		t.Fatalf("lockout = %d %s", res.status, res.body)
	}
	if res.header.Get("Retry-After") == "" {
		t.Fatal("lockout response missing Retry-After")
	}

	// Once the lockout expires the valid session works again.
	hub.clock.Advance(2 * time.Minute)
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot", hub.accessToken, nil, nil)
	if res.status != http.StatusOK {
		t.Fatalf("after lockout expiry status = %d body=%s", res.status, res.body)
	}
}

func TestWidgetsSnapshotRevokedAndExpiredTokens(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)

	revoked := hub.createToken(t, CreateAutomationTokenRequest{Label: "Revoked", Scopes: []string{ScopeWidgetsRead}})
	if err := hub.store.RevokeAutomationToken(context.Background(), revoked.TokenID); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", revoked.Token, nil, nil)
	if res.status != http.StatusUnauthorized || res.errCode(t) != CodeAuthInvalid {
		t.Fatalf("revoked token = %d %s", res.status, res.body)
	}

	expiring := hub.createToken(t, CreateAutomationTokenRequest{Label: "Expiring", Scopes: []string{ScopeWidgetsRead}, TTLDays: revPtr(1)})
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot", expiring.Token, nil, nil)
	if res.status != http.StatusOK {
		t.Fatalf("fresh token status = %d", res.status)
	}
	hub.clock.Advance(48 * time.Hour)
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot", expiring.Token, nil, nil)
	if res.status != http.StatusUnauthorized || res.errCode(t) != CodeAuthInvalid {
		t.Fatalf("expired token = %d %s", res.status, res.body)
	}
}

func TestWidgetsSnapshotTokenAfterDeviceRevoke(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "Device bound", Scopes: []string{ScopeWidgetsRead}})

	if err := hub.store.RevokeDevice(context.Background(), hub.deviceID); err != nil {
		t.Fatalf("RevokeDevice: %v", err)
	}
	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", token.Token, nil, nil)
	if res.status != http.StatusUnauthorized || res.errCode(t) != CodeAuthInvalid {
		t.Fatalf("token after device revoke = %d %s", res.status, res.body)
	}
}

func TestWidgetsSnapshotProviderErrors(t *testing.T) {
	hub := newTestHub(t)

	hub.handler.SetWidgetSnapshotProvider(func(context.Context, WidgetSnapshotRequest) (WidgetSnapshotPayload, error) {
		return WidgetSnapshotPayload{}, errors.New("sqlite exploded")
	})
	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", hub.accessToken, nil, nil)
	if res.status != http.StatusServiceUnavailable || res.errCode(t) != CodeStorageUnavailable {
		t.Fatalf("provider error = %d %s", res.status, res.body)
	}
	if got := res.header.Get("Retry-After"); got != "5" {
		t.Fatalf("Retry-After = %q", got)
	}

	hub.handler.SetWidgetSnapshotProvider(func(context.Context, WidgetSnapshotRequest) (WidgetSnapshotPayload, error) {
		return WidgetSnapshotPayload{}, ErrNotFound
	})
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot", hub.accessToken, nil, nil)
	if res.status != http.StatusNotFound || res.errCode(t) != CodeNotFound {
		t.Fatalf("provider not-found = %d %s", res.status, res.body)
	}
}
