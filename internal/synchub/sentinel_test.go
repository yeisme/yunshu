package synchub

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"yunshu/internal/model"
)

func newTestSentinelEnv(t *testing.T, start time.Time) (*HubStore, *EventBroker, *Handler, *Sentinel, *time.Time, string, string) {
	t.Helper()
	now := start
	clock := func() time.Time { return now }
	st, err := OpenHubStore(t.TempDir(), clock, WithKDFParams(KDFParams{MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32}))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	ctx := context.Background()
	if _, err := st.InitVault(ctx, "Sentinel Test Hub", "master-pass-123", false, true, false); err != nil {
		t.Fatalf("InitVault: %v", err)
	}
	pair1, err := st.RegisterDeviceAndSession(ctx, "Owner Mac", "macos", "cli-1", "127.0.0.1", "", "")
	if err != nil {
		t.Fatalf("RegisterDeviceAndSession 1: %v", err)
	}
	pair2, err := st.RegisterDeviceAndSession(ctx, "Other iPad", "ios", "cli-2", "192.168.1.50", "", "")
	if err != nil {
		t.Fatalf("RegisterDeviceAndSession 2: %v", err)
	}

	broker := NewEventBroker()
	t.Cleanup(broker.Close)
	h, err := NewHandler(st, broker, clock, HandlerOptions{})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	sentinel := NewSentinel(st, broker, clock, "", nil)
	return st, broker, h, sentinel, &now, pair1.AccessToken, pair2.AccessToken
}

func TestSentinelNetworkZoneQuotaRPMAndAutoTrip(t *testing.T) {
	start := time.Date(2026, 12, 17, 23, 59, 30, 0, model.Shanghai)
	_, _, _, sentinel, now, _, _ := newTestSentinelEnv(t, start)
	ctx := context.Background()

	daily := 2
	rpm := 2
	trip := 2
	_, err := sentinel.UpsertPolicy(ctx, "agk_worker1", UpdateSecurityPolicyRequest{
		SubjectKind:      string(PrincipalAgentKey),
		AllowedZones:     []string{NetworkZoneLAN, NetworkZoneTailscale},
		DailyQuota:       &daily,
		RPMLimit:         &rpm,
		AutoTripFailures: &trip,
	})
	if err != nil {
		t.Fatalf("UpsertPolicy: %v", err)
	}

	agent := &Principal{
		Kind:       PrincipalAgentKey,
		SubjectID:  "agk_worker1",
		ActorLabel: "Worker 1",
	}

	// Allowed zone (Tailscale): 2 calls pass within daily quota & RPM.
	if err := sentinel.Evaluate(ctx, agent, "mcp:tools/call", "100.64.1.10"); err != nil {
		t.Fatalf("call 1 expected nil, got %v", err)
	}
	if err := sentinel.Evaluate(ctx, agent, "mcp:tools/call", "192.168.1.20"); err != nil {
		t.Fatalf("call 2 expected nil, got %v", err)
	}

	// 3rd call hits RPM limit (2/min).
	err = sentinel.Evaluate(ctx, agent, "mcp:tools/call", "192.168.1.20")
	if !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("call 3 expected ErrQuotaExceeded (RPM), got %v", err)
	}

	// Advance 20 seconds (same day, RPM refills 0.66 tokens -> advance 40s for full refill, still same day? 23:59:30 + 25s = 23:59:55).
	// Use a fresh subject with higher RPM to test daily quota specifically.
	dailyOne := 1
	rpmTen := 10
	_, err = sentinel.UpsertPolicy(ctx, "agk_daily", UpdateSecurityPolicyRequest{
		SubjectKind: string(PrincipalAgentKey),
		DailyQuota:  &dailyOne,
		RPMLimit:    &rpmTen,
	})
	if err != nil {
		t.Fatalf("UpsertPolicy daily: %v", err)
	}
	dailyAgent := &Principal{Kind: PrincipalAgentKey, SubjectID: "agk_daily", ActorLabel: "Daily"}
	if err := sentinel.Evaluate(ctx, dailyAgent, "cli:today", "127.0.0.1"); err != nil {
		t.Fatalf("daily call 1: %v", err)
	}
	if err := sentinel.Evaluate(ctx, dailyAgent, "cli:today", "127.0.0.1"); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("daily call 2 expected ErrQuotaExceeded, got %v", err)
	}
	// Advance past Asia/Shanghai midnight -> daily quota resets cleanly!
	*now = now.Add(60 * time.Second) // 2026-12-18 00:00:30+08:00
	if err := sentinel.Evaluate(ctx, dailyAgent, "cli:today", "127.0.0.1"); err != nil {
		t.Fatalf("daily call after Shanghai midnight expected nil, got %v", err)
	}

	// Disallowed public zone -> ErrNetworkPolicyDenied twice -> auto-trips!
	if err := sentinel.Evaluate(ctx, agent, "mcp:tools/call", "8.8.8.8"); !errors.Is(err, ErrNetworkPolicyDenied) {
		t.Fatalf("public zone attempt 1 expected ErrNetworkPolicyDenied, got %v", err)
	}
	if err := sentinel.Evaluate(ctx, agent, "mcp:tools/call", "8.8.8.8"); !errors.Is(err, ErrNetworkPolicyDenied) {
		t.Fatalf("public zone attempt 2 expected ErrNetworkPolicyDenied, got %v", err)
	}

	// Now even LAN IP is blocked because subject auto-tripped!
	if err := sentinel.Evaluate(ctx, agent, "mcp:tools/call", "192.168.1.20"); !errors.Is(err, ErrScopeDenied) {
		t.Fatalf("tripped subject expected ErrScopeDenied, got %v", err)
	}

	// Owner resets trip via UpsertPolicy(reset_trip=true).
	pol, err := sentinel.UpsertPolicy(ctx, "agk_worker1", UpdateSecurityPolicyRequest{ResetTrip: true})
	if err != nil {
		t.Fatalf("reset trip: %v", err)
	}
	if pol.Tripped {
		t.Fatalf("expected tripped=false after reset_trip")
	}
	*now = now.Add(2 * time.Minute)
	if err := sentinel.Evaluate(ctx, agent, "mcp:tools/call", "192.168.1.20"); err != nil {
		t.Fatalf("call after reset_trip expected nil, got %v", err)
	}
}

func TestSentinelHTTPEndpointsAndEmergencyFreeze(t *testing.T) {
	start := time.Date(2026, 12, 17, 10, 0, 0, 0, model.Shanghai)
	st, broker, h, sentinel, _, ownerToken1, ownerToken2 := newTestSentinelEnv(t, start)
	ctx := context.Background()

	// Create an active automation token and active guest pass to verify freeze cascades.
	if _, err := st.CreateAutomationToken(ctx, CreateAutomationTokenRequest{Label: "Shortcut", Scopes: []string{ScopeCapturePending}}, "dev_1"); err != nil {
		t.Fatalf("CreateAutomationToken: %v", err)
	}
	_, err := st.db.ExecContext(ctx, `
		INSERT INTO guest_passes (pass_id, label, token_hash, profile_id, account_ids_json, status, expires_at, created_at)
		VALUES ('gsp_test1', 'Accountant', 'hash1', 'default', '[]', 'active', '2026-12-20T00:00:00+08:00', '2026-12-17T10:00:00+08:00')`)
	if err != nil {
		t.Fatalf("insert guest pass: %v", err)
	}

	// Agent key attempting to read /v1/security/status MUST get 403 YUNSHU_SCOPE_DENIED.
	req := httptest.NewRequest(http.MethodGet, "/v1/security/status", nil)
	req.Header.Set("Authorization", "Bearer ys_mcp_fakeagentkey")
	rec := httptest.NewRecorder()
	sentinel.ServeHTTP(rec, req, h)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("agent on /v1/security/status got %d, want 403 (%s)", rec.Code, rec.Body.String())
	}

	// Enable require_passkey_for_freeze and verify freeze without step-up returns 403 YUNSHU_PASSKEY_REQUIRED.
	reqFreeze := true
	if _, err := sentinel.UpsertPolicy(ctx, "global", UpdateSecurityPolicyRequest{RequirePasskeyForFreeze: &reqFreeze}); err != nil {
		t.Fatalf("UpsertPolicy freeze passkey: %v", err)
	}
	fReq := httptest.NewRequest(http.MethodPost, "/v1/security/emergency-freeze", bytes.NewReader([]byte(`{"reason":"lost laptop"}`)))
	fReq.Header.Set("Authorization", "Bearer "+ownerToken1)
	fRec := httptest.NewRecorder()
	sentinel.ServeHTTP(fRec, fReq, h)
	if fRec.Code != http.StatusForbidden || !bytes.Contains(fRec.Body.Bytes(), []byte(CodePasskeyRequired)) {
		t.Fatalf("expected 403 YUNSHU_PASSKEY_REQUIRED, got %d %s", fRec.Code, fRec.Body.String())
	}

	// Inject step-up verifier accepting "valid-step-up" and subscribe to SSE security_alert.
	sentinel.stepUpVerifier = func(_ context.Context, _ string, tok string, _ json.RawMessage) error {
		if tok != "valid-step-up" {
			return ErrPasskeyRequired
		}
		return nil
	}
	subCh, unsub := broker.Subscribe("")
	defer unsub()

	fReq2 := httptest.NewRequest(http.MethodPost, "/v1/security/emergency-freeze", bytes.NewReader([]byte(`{"reason":"lost laptop","step_up_token":"valid-step-up"}`)))
	fReq2.Header.Set("Authorization", "Bearer "+ownerToken1)
	fRec2 := httptest.NewRecorder()
	sentinel.ServeHTTP(fRec2, fReq2, h)
	if fRec2.Code != http.StatusOK {
		t.Fatalf("emergency freeze failed: %d %s", fRec2.Code, fRec2.Body.String())
	}
	var freezeResp EmergencyFreezeResponse
	if err := json.Unmarshal(fRec2.Body.Bytes(), &freezeResp); err != nil {
		t.Fatalf("decode freeze resp: %v", err)
	}
	if !freezeResp.OK || !freezeResp.KillSwitch || freezeResp.RevokedSessions != 1 || freezeResp.PausedGuestPasses != 1 || freezeResp.PausedIngressTokens != 1 {
		t.Fatalf("unexpected freezeResp: %+v", freezeResp)
	}

	// Other session (ownerToken2) MUST be revoked; caller's session (ownerToken1) MUST remain active.
	if _, err := st.AuthenticateAccessToken(ctx, ownerToken2, "192.168.1.50"); !errors.Is(err, ErrDeviceRevoked) {
		t.Fatalf("other session expected ErrDeviceRevoked, got %v", err)
	}
	if _, err := st.AuthenticateAccessToken(ctx, ownerToken1, "127.0.0.1"); err != nil {
		t.Fatalf("caller session should remain active, got %v", err)
	}

	// Agent request is immediately blocked by global freeze!
	err = sentinel.Evaluate(ctx, &Principal{Kind: PrincipalAgentKey, SubjectID: "agk_any"}, "mcp:tools/call", "127.0.0.1")
	if !errors.Is(err, ErrScopeDenied) {
		t.Fatalf("agent after freeze expected ErrScopeDenied, got %v", err)
	}

	// SSE security_alert received.
	sawAlert := false
	timeout := time.After(2 * time.Second)
	for !sawAlert {
		select {
		case ev := <-subCh:
			if ev.Type == EventSecurityAlert {
				sawAlert = true
			}
		case <-timeout:
			t.Fatal("timed out waiting for EventSecurityAlert")
		}
	}

	// GET /v1/security/status reports kill_switch=true.
	stReq := httptest.NewRequest(http.MethodGet, "/v1/security/status", nil)
	stReq.Header.Set("Authorization", "Bearer "+ownerToken1)
	stRec := httptest.NewRecorder()
	sentinel.ServeHTTP(stRec, stReq, h)
	if stRec.Code != http.StatusOK {
		t.Fatalf("status got %d %s", stRec.Code, stRec.Body.String())
	}
	var status SecurityStatusResponse
	_ = json.Unmarshal(stRec.Body.Bytes(), &status)
	if !status.KillSwitch || status.ActiveSessions != 1 || status.ActiveGuestPasses != 0 || status.RecentAlerts24h < 1 {
		t.Fatalf("unexpected security status: %+v", status)
	}
}
