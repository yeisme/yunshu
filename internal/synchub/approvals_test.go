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

type testLedgerAndVault struct {
	hubStore  *HubStore
	broker    *EventBroker
	handler   *Handler
	ledgerDB  *store.Store
	ledgerApp *app.App
	vaultDir  string
	ownerTok  string
	agent1Key string
	agent1ID  string
	agent2Key string
	agent2ID  string
	cliKey    string
	cliKeyID  string
	now       *time.Time
	clock     func() time.Time
	sentinel  *Sentinel
	approvals *ApprovalManager
}

func newTestLedgerAndVault(t *testing.T) *testLedgerAndVault {
	t.Helper()
	nowVal := time.Date(2026, 12, 17, 14, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return nowVal }
	ctx := context.Background()

	dir := t.TempDir()
	hubSt, err := OpenHubStore(filepath.Join(dir, "hub"), clock, WithKDFParams(KDFParams{MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32}))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	t.Cleanup(func() { _ = hubSt.Close() })
	if _, err := hubSt.InitVault(ctx, "Test Hub", "hub-master-pass-2026", false, true, false); err != nil {
		t.Fatalf("InitVault: %v", err)
	}
	pair, err := hubSt.RegisterDeviceAndSession(ctx, "Owner Mac", "macos", "owner-mac", "127.0.0.1", "", "")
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

	vaultDir := filepath.Join(dir, "agent-vault")
	const vaultPass = "agent-vault-passphrase-2026!"
	if _, err := agentauth.InitializeVault(vaultDir, vaultPass, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		RequireCLIKey: true,
	}, nowVal); err != nil {
		t.Fatalf("InitializeVault: %v", err)
	}
	k1, err := agentauth.CreateKey(vaultDir, vaultPass, agentauth.CreateKeyRequest{
		Name:    "Agent One",
		Channel: agentauth.ChannelBoth,
		Scopes:  []string{"R", "D", "C"},
	}, nowVal)
	if err != nil {
		t.Fatalf("CreateKey 1: %v", err)
	}
	k2, err := agentauth.CreateKey(vaultDir, vaultPass, agentauth.CreateKeyRequest{
		Name:    "Agent Two",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R", "D", "C"},
	}, nowVal)
	if err != nil {
		t.Fatalf("CreateKey 2: %v", err)
	}
	kCLI, err := agentauth.CreateKey(vaultDir, vaultPass, agentauth.CreateKeyRequest{
		Name:            "CLI Worker",
		Channel:         agentauth.ChannelCLI,
		Scopes:          []string{"R", "D", "C"},
		AllowedCommands: []string{"today", "ledger list", "ledger confirm"},
	}, nowVal)
	if err != nil {
		t.Fatalf("CreateKey CLI: %v", err)
	}

	broker := NewEventBroker()
	t.Cleanup(broker.Close)
	h, err := NewHandler(hubSt, broker, clock, HandlerOptions{})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	sentinel := NewSentinel(hubSt, broker, clock, vaultDir, nil)
	approvals := NewApprovalManager(ApprovalManagerConfig{
		Store:    hubSt,
		Broker:   broker,
		Clock:    clock,
		Sentinel: sentinel,
		LedgerProvider: func(context.Context) (*app.App, *store.Store, error) {
			return ledgerApp, ledgerSt, nil
		},
		AgentVaultDir: vaultDir,
	})

	return &testLedgerAndVault{
		hubStore:  hubSt,
		broker:    broker,
		handler:   h,
		ledgerDB:  ledgerSt,
		ledgerApp: ledgerApp,
		vaultDir:  vaultDir,
		ownerTok:  pair.AccessToken,
		agent1Key: k1.PlaintextKey,
		agent1ID:  k1.Key.KeyID,
		agent2Key: k2.PlaintextKey,
		agent2ID:  k2.Key.KeyID,
		cliKey:    kCLI.PlaintextKey,
		cliKeyID:  kCLI.Key.KeyID,
		now:       &nowVal,
		clock:     clock,
		sentinel:  sentinel,
		approvals: approvals,
	}
}

func TestApprovalsEndToEndLongPollAndRedTeam(t *testing.T) {
	env := newTestLedgerAndVault(t)
	ctx := context.Background()

	// Create a pending ledger draft to confirm via C-level async approval.
	merchant := "Manner Coffee"
	draftRes, err := env.ledgerApp.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "draft-apr-1",
		ActorType:      "agent",
		ActorID:        env.agent1ID,
		Entrypoint:     "mcp",
		OccurredAt:     env.now.Format(time.RFC3339),
		AmountMinor:    2800,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   &merchant,
		Status:         "pending",
		PendingReason:  "missing_evidence",
	})
	if err != nil {
		t.Fatalf("RecordEntry pending: %v", err)
	}

	// Simulate remote MCP C-level call without confirmation_token -> creates pending approval voucher.
	mcpHandler, err := mcpserver.NewHTTPHandler(mcpserver.HTTPHandlerConfig{
		App:             env.ledgerApp,
		Store:           env.ledgerDB,
		VaultDir:        env.vaultDir,
		Clock:           env.clock,
		ApprovalHandler: env.approvals,
		PolicyEvaluator: env.sentinel,
	})
	if err != nil {
		t.Fatalf("NewHTTPHandler: %v", err)
	}

	callBody, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name": mcpserver.ToolLedgerConfirm,
			"arguments": map[string]any{
				"draft_id":          draftRes.EntryID,
				"expected_revision": draftRes.Revision,
				"reason":            "confirm morning coffee",
			},
		},
	})
	mcpReq := httptest.NewRequest(http.MethodPost, "/v1/mcp", bytes.NewReader(callBody))
	mcpReq.Header.Set("Authorization", "Bearer "+env.agent1Key)
	mcpReq.Header.Set("Content-Type", "application/json")
	mcpRec := httptest.NewRecorder()
	mcpHandler.ServeHTTP(mcpRec, mcpReq)
	if mcpRec.Code != http.StatusOK {
		t.Fatalf("MCP call status=%d body=%s", mcpRec.Code, mcpRec.Body.String())
	}

	var rpcResp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(mcpRec.Body.Bytes(), &rpcResp); err != nil || len(rpcResp.Result.Content) == 0 {
		t.Fatalf("decode MCP response failed: %v body=%s", err, mcpRec.Body.String())
	}
	var envPayload struct {
		State string                        `json:"state"`
		Data  mcpserver.ApprovalPendingData `json:"data"`
		Error *mcpserver.MCPError           `json:"error"`
	}
	if err := json.Unmarshal([]byte(rpcResp.Result.Content[0].Text), &envPayload); err != nil {
		t.Fatalf("decode envelope: %v", err)
	}
	if envPayload.State != mcpserver.StateAwaitingApproval || envPayload.Error == nil || envPayload.Error.Code != CodeApprovalPending || envPayload.Data.ApprovalID == "" {
		t.Fatalf("expected YUNSHU_APPROVAL_PENDING, got %+v", envPayload)
	}
	approvalID := envPayload.Data.ApprovalID

	// Red-team 1: Originating agent attempting to self-approve MUST get 403 YUNSHU_SCOPE_DENIED!
	selfReq := httptest.NewRequest(http.MethodPost, "/v1/approvals/"+approvalID+"/decide", bytes.NewReader([]byte(`{"decision":"approve"}`)))
	selfReq.Header.Set("Authorization", "Bearer "+env.agent1Key)
	selfRec := httptest.NewRecorder()
	env.approvals.ServeHTTP(selfRec, selfReq, env.handler)
	if selfRec.Code != http.StatusForbidden {
		t.Fatalf("agent self-approve expected 403, got %d %s", selfRec.Code, selfRec.Body.String())
	}

	// Red-team 2: Another agent key polling agent1's approval MUST get 403!
	otherReq := httptest.NewRequest(http.MethodGet, "/v1/approvals/"+approvalID, nil)
	otherReq.Header.Set("Authorization", "Bearer "+env.agent2Key)
	otherRec := httptest.NewRecorder()
	env.approvals.ServeHTTP(otherRec, otherReq, env.handler)
	if otherRec.Code != http.StatusForbidden {
		t.Fatalf("other agent poll expected 403, got %d %s", otherRec.Code, otherRec.Body.String())
	}

	// Red-team 3: Tampered summary_hash on /decide MUST fail with 409!
	badHashReq := httptest.NewRequest(http.MethodPost, "/v1/approvals/"+approvalID+"/decide", bytes.NewReader([]byte(`{"decision":"approve","summary_hash":"sha256:tampered"}`)))
	badHashReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	badHashRec := httptest.NewRecorder()
	env.approvals.ServeHTTP(badHashRec, badHashReq, env.handler)
	if badHashRec.Code != http.StatusConflict {
		t.Fatalf("bad summary_hash expected 409, got %d %s", badHashRec.Code, badHashRec.Body.String())
	}

	// Start concurrent long-poll by originating agent1 (?wait=5s).
	pollDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		pReq := httptest.NewRequest(http.MethodGet, "/v1/approvals/"+approvalID+"?wait=5s", nil)
		pReq.Header.Set("Authorization", "Bearer "+env.agent1Key)
		pRec := httptest.NewRecorder()
		env.approvals.ServeHTTP(pRec, pReq, env.handler)
		pollDone <- pRec
	}()

	time.Sleep(40 * time.Millisecond)

	// Owner approves with matching summary_hash!
	decideBody, _ := json.Marshal(DecideApprovalRequest{
		Decision:    "approve",
		Reason:      "looks good",
		SummaryHash: envPayload.Data.SummaryHash,
	})
	decReq := httptest.NewRequest(http.MethodPost, "/v1/approvals/"+approvalID+"/decide", bytes.NewReader(decideBody))
	decReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	decRec := httptest.NewRecorder()
	env.approvals.ServeHTTP(decRec, decReq, env.handler)
	if decRec.Code != http.StatusOK {
		t.Fatalf("owner approve failed: %d %s", decRec.Code, decRec.Body.String())
	}
	var decResp DecideApprovalResponse
	if err := json.Unmarshal(decRec.Body.Bytes(), &decResp); err != nil {
		t.Fatalf("decode decide resp: %v", err)
	}
	if !decResp.OK || decResp.State != "executed" || decResp.AuditID == "" {
		t.Fatalf("unexpected decide resp: %+v", decResp)
	}

	// Verify waiting agent poller woke up promptly and received executed + receipt + audit_id!
	select {
	case pRec := <-pollDone:
		if pRec.Code != http.StatusOK {
			t.Fatalf("agent poll failed: %d %s", pRec.Code, pRec.Body.String())
		}
		var polled RemoteApprovalRecord
		if err := json.Unmarshal(pRec.Body.Bytes(), &polled); err != nil {
			t.Fatalf("decode polled approval: %v", err)
		}
		if polled.State != "executed" || polled.AuditID != decResp.AuditID || len(polled.Receipt) == 0 {
			t.Fatalf("unexpected polled approval: %+v", polled)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("agent long-poll did not wake up after owner approval")
	}

	// Verify ledger entry actually transitioned to confirmed!
	entry, err := env.ledgerApp.GetEntry(ctx, draftRes.EntryID)
	if err != nil {
		t.Fatalf("GetEntry: %v", err)
	}
	if entry.Status != "confirmed" {
		t.Fatalf("expected entry confirmed, got %q", entry.Status)
	}

	// Replay /decide MUST return 409 Conflict.
	replayReq := httptest.NewRequest(http.MethodPost, "/v1/approvals/"+approvalID+"/decide", bytes.NewReader(decideBody))
	replayReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	replayRec := httptest.NewRecorder()
	env.approvals.ServeHTTP(replayRec, replayReq, env.handler)
	if replayRec.Code != http.StatusConflict {
		t.Fatalf("replay decide expected 409, got %d", replayRec.Code)
	}
}

func TestApprovalsPasskeyStepUpAndBlindRelay(t *testing.T) {
	env := newTestLedgerAndVault(t)
	ctx := context.Background()

	// Create pending approval directly.
	res, err := env.approvals.CreatePendingApproval(ctx, mcpserver.PendingApprovalInput{
		ToolName:         mcpserver.ToolLedgerConfirm,
		Action:           app.ActionConfirmLedger,
		TargetID:         "led_nonexistent",
		ExpectedRevision: 1,
		ArgumentsJSON:    json.RawMessage(`{"draft_id":"led_nonexistent","expected_revision":1}`),
		SummaryHash:      "sha256:abc",
		AgentKeyID:       env.agent1ID,
		AgentName:        "Agent One",
	})
	if err != nil {
		t.Fatalf("CreatePendingApproval: %v", err)
	}

	// Require Passkey step-up for C-level.
	reqC := true
	if _, err := env.sentinel.UpsertPolicy(ctx, "global", UpdateSecurityPolicyRequest{RequirePasskeyForCLevel: &reqC}); err != nil {
		t.Fatalf("UpsertPolicy: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/approvals/"+res.ApprovalID+"/decide", bytes.NewReader([]byte(`{"decision":"approve"}`)))
	req.Header.Set("Authorization", "Bearer "+env.ownerTok)
	rec := httptest.NewRecorder()
	env.approvals.ServeHTTP(rec, req, env.handler)
	if rec.Code != http.StatusForbidden || !bytes.Contains(rec.Body.Bytes(), []byte(CodePasskeyRequired)) {
		t.Fatalf("expected 403 YUNSHU_PASSKEY_REQUIRED, got %d %s", rec.Code, rec.Body.String())
	}

	// Blind relay mode (no ledgerProvider) MUST return 503 YUNSHU_HOST_LEDGER_REQUIRED on approve!
	blindMgr := NewApprovalManager(ApprovalManagerConfig{
		Store:         env.hubStore,
		Broker:        env.broker,
		Clock:         env.clock,
		AgentVaultDir: env.vaultDir,
	})
	bReq := httptest.NewRequest(http.MethodPost, "/v1/approvals/"+res.ApprovalID+"/decide", bytes.NewReader([]byte(`{"decision":"approve"}`)))
	bReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	bRec := httptest.NewRecorder()
	blindMgr.ServeHTTP(bRec, bReq, env.handler)
	if bRec.Code != http.StatusServiceUnavailable || !bytes.Contains(bRec.Body.Bytes(), []byte(CodeHostLedgerRequired)) {
		t.Fatalf("expected 503 YUNSHU_HOST_LEDGER_REQUIRED, got %d %s", bRec.Code, bRec.Body.String())
	}

	// Reject works even without passkey step-up or ledger!
	rejReq := httptest.NewRequest(http.MethodPost, "/v1/approvals/"+res.ApprovalID+"/decide", bytes.NewReader([]byte(`{"decision":"reject","reason":"not mine"}`)))
	rejReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	rejRec := httptest.NewRecorder()
	blindMgr.ServeHTTP(rejRec, rejReq, env.handler)
	if rejRec.Code != http.StatusOK {
		t.Fatalf("reject expected 200, got %d %s", rejRec.Code, rejRec.Body.String())
	}
}
