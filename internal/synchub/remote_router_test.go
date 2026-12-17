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
