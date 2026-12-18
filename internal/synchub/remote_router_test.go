package synchub

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/mcpserver"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func TestRemoteRouterBlindRelayVsHostLedgerMode(t *testing.T) {
	now := time.Date(2026, 12, 17, 16, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return now }
	ctx := context.Background()

	dir := t.TempDir()
	mgr, err := NewManager(HostConfig{
		DataDir:    filepath.Join(dir, "hub"),
		ListenAddr: "127.0.0.1:0",
		WebEnabled: true,
	}, clock, WithManagerStoreOptions(WithKDFParams(KDFParams{
		MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32,
	})))
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Stop(context.Background()) })

	if _, err := mgr.SetPassword(ctx, "router-master-pass", false); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	pair, err := mgr.Store().RegisterDeviceAndSession(ctx, "Owner Mac", "macos", "owner-1", "127.0.0.1", "", "")
	if err != nil {
		t.Fatalf("RegisterDeviceAndSession: %v", err)
	}

	root := mgr.Handler()

	// --- Phase 1: Blind Relay Mode (no Host Ledger attached) ---
	blind503 := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/v1/mcp", `{"jsonrpc":"2.0","id":1,"method":"ping"}`},
		{http.MethodPost, "/v1/cli/exec", `{"command":"today"}`},
		{http.MethodPost, "/v1/ingress/capture", `{"idempotency_key":"k1","text":"咖啡 20"}`},
		{http.MethodGet, "/v1/guest/summary", ``},
		{http.MethodGet, "/v1/guest/entries", ``},
	}
	for _, tc := range blind503 {
		req := httptest.NewRequest(tc.method, tc.path, bytes.NewReader([]byte(tc.body)))
		req.Header.Set("Authorization", "Bearer "+pair.AccessToken)
		rec := httptest.NewRecorder()
		root.ServeHTTP(rec, req)
		if rec.Code != http.StatusServiceUnavailable || !bytes.Contains(rec.Body.Bytes(), []byte(CodeHostLedgerRequired)) {
			t.Fatalf("Blind Relay %s %s expected 503 YUNSHU_HOST_LEDGER_REQUIRED, got %d %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// Metadata & policy endpoints MUST still succeed in Blind Relay mode.
	for _, path := range []string{"/v1/healthz", "/v1/security/status", "/v1/security/policies", "/v1/agents/nodes", "/v1/routines", "/v1/guest-passes", "/v1/ingress/tokens", "/v1/approvals"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Authorization", "Bearer "+pair.AccessToken)
		rec := httptest.NewRecorder()
		root.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("Blind Relay GET %s expected 200, got %d %s", path, rec.Code, rec.Body.String())
		}
	}

	// --- Phase 2: Attach Host Ledger Mode ---
	ledgerSt, err := store.OpenStore(filepath.Join(dir, "yunshu.db"))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = ledgerSt.Close() })
	ledgerApp := app.New(ledgerSt, app.WithClock(clock), app.WithConfig(app.Config{
		DefaultCurrency:   "CNY",
		DefaultEntrypoint: "ui",
		DefaultActorType:  "user",
		DefaultActorID:    "owner",
	}))

	vaultDir := filepath.Join(dir, "hub", "agent-vault")
	const vaultPass = "vault-pass-router-2026!"
	if _, err := agentauth.InitializeVault(vaultDir, vaultPass, agentauth.AgentAccessPolicy{RequireMCPKey: true, RequireCLIKey: true}, now); err != nil {
		t.Fatalf("InitializeVault: %v", err)
	}
	mcpKey, err := agentauth.CreateKey(vaultDir, vaultPass, agentauth.CreateKeyRequest{
		Name:    "Remote MCP Agent",
		Channel: agentauth.ChannelBoth,
		Scopes:  []string{"R", "D", "C"},
	}, now)
	if err != nil {
		t.Fatalf("CreateKey: %v", err)
	}

	if err := mgr.AttachRemoteHost(RemoteHostConfig{
		LedgerProvider: func(context.Context) (*app.App, *store.Store, error) {
			return ledgerApp, ledgerSt, nil
		},
		AgentVaultDir: vaultDir,
	}); err != nil {
		t.Fatalf("AttachRemoteHost: %v", err)
	}

	// Verify /v1/mcp works AND verify async_approval:false + real confirmation_token succeeds cleanly!
	merchant := "Oat Latte"
	draftRes, err := ledgerApp.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rr-draft-1",
		OccurredAt:     now.Format(time.RFC3339),
		AmountMinor:    3200,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   &merchant,
		Status:         "pending",
		PendingReason:  "missing_evidence",
	})
	if err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}
	confirmTok, err := ledgerApp.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
		Action:           app.ActionConfirmLedger,
		TargetID:         draftRes.EntryID,
		ExpectedRevision: draftRes.Revision,
		ActorType:        "user",
		ActorID:          "owner",
		Entrypoint:       "ui",
	})
	if err != nil {
		t.Fatalf("IssueConfirmationToken: %v", err)
	}

	callBody, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      7,
		"method":  "tools/call",
		"params": map[string]any{
			"name": mcpserver.ToolLedgerConfirm,
			"arguments": map[string]any{
				"draft_id":           draftRes.EntryID,
				"expected_revision":  draftRes.Revision,
				"confirmation_token": confirmTok.Token,
				"async_approval":     false,
			},
		},
	})
	mcpReq := httptest.NewRequest(http.MethodPost, "/v1/mcp", bytes.NewReader(callBody))
	mcpReq.Header.Set("Authorization", "Bearer "+mcpKey.PlaintextKey)
	mcpRec := httptest.NewRecorder()
	root.ServeHTTP(mcpRec, mcpReq)
	if mcpRec.Code != http.StatusOK {
		t.Fatalf("POST /v1/mcp status=%d body=%s", mcpRec.Code, mcpRec.Body.String())
	}
	if bytes.Contains(mcpRec.Body.Bytes(), []byte(`"isError":true`)) {
		t.Fatalf("expected async_approval:false + real confirmation_token to succeed, got %s", mcpRec.Body.String())
	}
	entry, err := ledgerApp.GetEntry(ctx, draftRes.EntryID)
	if err != nil || entry.Status != "confirmed" {
		t.Fatalf("expected confirmed entry, got (%+v, %v)", entry, err)
	}

	// Existing /v1/sync/state still routed untouched to Handler!
	syncReq := httptest.NewRequest(http.MethodGet, "/v1/sync/state", nil)
	syncReq.Header.Set("Authorization", "Bearer "+pair.AccessToken)
	syncRec := httptest.NewRecorder()
	root.ServeHTTP(syncRec, syncReq)
	if syncRec.Code != http.StatusOK {
		t.Fatalf("GET /v1/sync/state expected 200, got %d %s", syncRec.Code, syncRec.Body.String())
	}
}

func TestRemoteRouterRealPasskeyStepUpBridgeE2E(t *testing.T) {
	now := time.Date(2026, 12, 17, 17, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return now }
	ctx := context.Background()

	dir := t.TempDir()
	const origin = "https://hub.yunshu.test"
	const rpID = "hub.yunshu.test"

	mgr, err := NewManager(
		HostConfig{
			DataDir:    filepath.Join(dir, "hub"),
			ListenAddr: "127.0.0.1:0",
			WebEnabled: true,
		},
		clock,
		WithManagerStoreOptions(WithKDFParams(KDFParams{
			MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32,
		})),
		WithManagerHandlerOptions(HandlerOptions{
			AllowedOrigins:  []string{origin},
			WebAuthnRPID:    rpID,
			WebAuthnOrigins: []string{origin},
		}),
	)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Stop(context.Background()) })

	if _, err := mgr.SetPassword(ctx, "passkey-bridge-master", false); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	owner, err := mgr.Store().RegisterDeviceAndSession(ctx, "Owner Mac", "macos", "owner-pk-1", "127.0.0.1", "", "")
	if err != nil {
		t.Fatalf("RegisterDeviceAndSession: %v", err)
	}

	ledgerSt, err := store.OpenStore(filepath.Join(dir, "yunshu.db"))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = ledgerSt.Close() })
	ledgerApp := app.New(ledgerSt, app.WithClock(clock), app.WithConfig(app.Config{
		DefaultCurrency:   "CNY",
		DefaultEntrypoint: "ui",
		DefaultActorType:  "user",
		DefaultActorID:    "owner",
	}))
	vaultDir := filepath.Join(dir, "hub", "agent-vault")
	const vaultPass = "vault-pass-stepup-2026!"
	if _, err := agentauth.InitializeVault(vaultDir, vaultPass, agentauth.AgentAccessPolicy{RequireMCPKey: true, RequireCLIKey: true}, now); err != nil {
		t.Fatalf("InitializeVault: %v", err)
	}
	mcpKey, err := agentauth.CreateKey(vaultDir, vaultPass, agentauth.CreateKeyRequest{
		Name:    "StepUp MCP Agent",
		Channel: agentauth.ChannelBoth,
		Scopes:  []string{"R", "D", "C"},
	}, now)
	if err != nil {
		t.Fatalf("CreateKey: %v", err)
	}
	if err := mgr.AttachRemoteHost(RemoteHostConfig{
		LedgerProvider: func(context.Context) (*app.App, *store.Store, error) {
			return ledgerApp, ledgerSt, nil
		},
		AgentVaultDir: vaultDir,
		// Leave StepUpVerifier nil intentionally to prove default HubStore Passkey bridge auto-wires!
	}); err != nil {
		t.Fatalf("AttachRemoteHost: %v", err)
	}

	root := mgr.Handler()
	doReq := func(method, path, token string, body any) *httptest.ResponseRecorder {
		t.Helper()
		var rBody []byte
		if body != nil {
			rBody, _ = json.Marshal(body)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(rBody))
		req.Host = rpID
		req.Header.Set("Origin", origin)
		req.Header.Set("X-Forwarded-Proto", "https")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		root.ServeHTTP(rec, req)
		return rec
	}

	// 1. Register a real P-256 Passkey for the Owner session.
	auth := newP256Authenticator(t, 1)
	regBeginRec := doReq(http.MethodPost, "/v1/auth/passkey/register/begin", owner.AccessToken, map[string]any{"label": "Mac Touch ID"})
	if regBeginRec.Code != http.StatusOK {
		t.Fatalf("passkey register begin: %d %s", regBeginRec.Code, regBeginRec.Body.String())
	}
	var regBegin PasskeyRegisterBeginResponse
	if err := json.Unmarshal(regBeginRec.Body.Bytes(), &regBegin); err != nil {
		t.Fatalf("decode register begin: %v", err)
	}
	att := auth.buildAttestation(rpID, origin, regBegin.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV|webAuthnFlagAT)
	regFinRec := doReq(http.MethodPost, "/v1/auth/passkey/register/finish", owner.AccessToken, PasskeyRegisterFinishRequest{
		ChallengeID: regBegin.ChallengeID,
		Label:       "Mac Touch ID",
		Credential:  att,
	})
	if regFinRec.Code != http.StatusOK {
		t.Fatalf("passkey register finish: %d %s", regFinRec.Code, regFinRec.Body.String())
	}

	// 2. Enable require_passkey_for_c_level & require_passkey_for_freeze on Security Sentinel.
	polRec := doReq(http.MethodPut, "/v1/security/policies", owner.AccessToken, map[string]any{
		"require_passkey_for_c_level": true,
		"require_passkey_for_freeze":  true,
	})
	if polRec.Code != http.StatusOK {
		t.Fatalf("update security policy: %d %s", polRec.Code, polRec.Body.String())
	}
	// Verify RemoteRouter applies AllowedOrigins CORS headers too!
	if polRec.Header().Get("Access-Control-Allow-Origin") != origin {
		t.Fatalf("expected CORS ACAO=%q on /v1/security/policies, got %q", origin, polRec.Header().Get("Access-Control-Allow-Origin"))
	}

	// 3. Create pending entry & trigger C-level approval via /v1/mcp.
	merchant := "StepUp Coffee"
	draft, err := ledgerApp.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "pk-stepup-draft-1",
		OccurredAt:     now.Format(time.RFC3339),
		AmountMinor:    4500,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   &merchant,
		Status:         "pending",
		PendingReason:  "missing_evidence",
	})
	if err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}
	mcpRec := doReq(http.MethodPost, "/v1/mcp", mcpKey.PlaintextKey, map[string]any{
		"jsonrpc": "2.0",
		"id":      11,
		"method":  "tools/call",
		"params": map[string]any{
			"name": mcpserver.ToolLedgerConfirm,
			"arguments": map[string]any{
				"draft_id":          draft.EntryID,
				"expected_revision": draft.Revision,
			},
		},
	})
	if mcpRec.Code != http.StatusOK {
		t.Fatalf("POST /v1/mcp status=%d body=%s", mcpRec.Code, mcpRec.Body.String())
	}
	listRec := doReq(http.MethodGet, "/v1/approvals?state=pending", owner.AccessToken, nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list approvals: %d %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		Approvals []RemoteApprovalRecord `json:"approvals"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil || len(listResp.Approvals) != 1 {
		t.Fatalf("expected 1 pending approval, got %+v err=%v", listResp, err)
	}
	voucher := listResp.Approvals[0]

	// 4. Approving WITHOUT Passkey step-up MUST fail with 403 YUNSHU_PASSKEY_REQUIRED.
	noStepUpRec := doReq(http.MethodPost, "/v1/approvals/"+voucher.ApprovalID+"/decide", owner.AccessToken, map[string]any{
		"decision":     "approve",
		"summary_hash": voucher.SummaryHash,
	})
	if noStepUpRec.Code != http.StatusForbidden || !bytes.Contains(noStepUpRec.Body.Bytes(), []byte(CodePasskeyRequired)) {
		t.Fatalf("expected 403 YUNSHU_PASSKEY_REQUIRED, got %d %s", noStepUpRec.Code, noStepUpRec.Body.String())
	}

	// 5. Run real Passkey step-up/begin -> step-up/finish -> step_up_token -> approve C-level voucher.
	suBeginRec := doReq(http.MethodPost, "/v1/auth/passkey/step-up/begin", owner.AccessToken, map[string]any{})
	if suBeginRec.Code != http.StatusOK {
		t.Fatalf("step-up begin: %d %s", suBeginRec.Code, suBeginRec.Body.String())
	}
	var suBegin PasskeyLoginBeginResponse
	if err := json.Unmarshal(suBeginRec.Body.Bytes(), &suBegin); err != nil {
		t.Fatalf("decode step-up begin: %v", err)
	}
	assertion1 := auth.buildAssertion(t, rpID, origin, suBegin.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 2, false, "webauthn.get")
	suFinRec := doReq(http.MethodPost, "/v1/auth/passkey/step-up/finish", owner.AccessToken, PasskeyStepUpFinishRequest{
		ChallengeID: suBegin.ChallengeID,
		Credential:  assertion1,
	})
	if suFinRec.Code != http.StatusOK {
		t.Fatalf("step-up finish: %d %s", suFinRec.Code, suFinRec.Body.String())
	}
	var suFin PasskeyStepUpFinishResponse
	if err := json.Unmarshal(suFinRec.Body.Bytes(), &suFin); err != nil || suFin.StepUpToken == "" {
		t.Fatalf("decode step-up finish: %+v err=%v", suFin, err)
	}

	approveRec := doReq(http.MethodPost, "/v1/approvals/"+voucher.ApprovalID+"/decide", owner.AccessToken, map[string]any{
		"decision":      "approve",
		"summary_hash":  voucher.SummaryHash,
		"step_up_token": suFin.StepUpToken,
	})
	if approveRec.Code != http.StatusOK {
		t.Fatalf("approve with step_up_token failed: %d %s", approveRec.Code, approveRec.Body.String())
	}
	var decideResp DecideApprovalResponse
	if err := json.Unmarshal(approveRec.Body.Bytes(), &decideResp); err != nil || !decideResp.OK || decideResp.State != "executed" {
		t.Fatalf("unexpected decide response: %+v err=%v", decideResp, err)
	}

	// 6. Replaying the consumed step_up_token on /v1/security/emergency-freeze MUST fail with 403 YUNSHU_PASSKEY_REQUIRED.
	replayFreezeRec := doReq(http.MethodPost, "/v1/security/emergency-freeze", owner.AccessToken, map[string]any{
		"reason":        "replay attempt",
		"step_up_token": suFin.StepUpToken,
	})
	if replayFreezeRec.Code != http.StatusForbidden || !bytes.Contains(replayFreezeRec.Body.Bytes(), []byte(CodePasskeyRequired)) {
		t.Fatalf("replayed step_up_token expected 403 YUNSHU_PASSKEY_REQUIRED, got %d %s", replayFreezeRec.Code, replayFreezeRec.Body.String())
	}

	// 7. Inline passkey_assertion (without intermediate step-up/finish) ALSO works cleanly on /v1/security/emergency-freeze!
	suBeginRec2 := doReq(http.MethodPost, "/v1/auth/passkey/step-up/begin", owner.AccessToken, map[string]any{})
	if suBeginRec2.Code != http.StatusOK {
		t.Fatalf("step-up begin 2: %d %s", suBeginRec2.Code, suBeginRec2.Body.String())
	}
	var suBegin2 PasskeyLoginBeginResponse
	_ = json.Unmarshal(suBeginRec2.Body.Bytes(), &suBegin2)
	assertion2 := auth.buildAssertion(t, rpID, origin, suBegin2.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 3, false, "webauthn.get")

	freezeRec := doReq(http.MethodPost, "/v1/security/emergency-freeze", owner.AccessToken, map[string]any{
		"reason":            "passkey verified freeze",
		"passkey_assertion": assertion2,
	})
	if freezeRec.Code != http.StatusOK {
		t.Fatalf("emergency freeze with inline passkey_assertion failed: %d %s", freezeRec.Code, freezeRec.Body.String())
	}
}
