package synchub

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/mcpserver"
	"yunshu/internal/store"
)

func TestRemoteCLIExecAuthAllowedCommandsAndAsyncApproval(t *testing.T) {
	env := newTestLedgerAndVault(t)
	ctx := context.Background()

	merchant := "Remote CLI Draft"
	draftRes, err := env.ledgerApp.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "cli-exec-draft-1",
		OccurredAt:     env.now.Format(time.RFC3339),
		AmountMinor:    5200,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   &merchant,
		Status:         "pending",
		PendingReason:  "missing_evidence",
	})
	if err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}

	re := NewRemoteExecHandler(RemoteExecConfig{
		Store:         env.hubStore,
		Clock:         env.clock,
		Sentinel:      env.sentinel,
		Approvals:     env.approvals,
		AgentVaultDir: env.vaultDir,
		LedgerProvider: func(context.Context) (*app.App, *store.Store, error) {
			return env.ledgerApp, env.ledgerDB, nil
		},
	})

	// 1. CLI key runs allowed "today" command -> 200 Envelope.
	req := httptest.NewRequest(http.MethodPost, "/v1/cli/exec", bytes.NewReader([]byte(`{"command":"today"}`)))
	req.Header.Set("Authorization", "Bearer "+env.cliKey)
	rec := httptest.NewRecorder()
	re.ServeHTTP(rec, req, env.handler)
	if rec.Code != http.StatusOK || !bytes.Contains(rec.Body.Bytes(), []byte(`"request_id"`)) {
		t.Fatalf("cli today failed: %d %s", rec.Code, rec.Body.String())
	}

	// 2. CLI key runs disallowed command ("tags list") -> 403 YUNSHU_SCOPE_DENIED.
	denyReq := httptest.NewRequest(http.MethodPost, "/v1/cli/exec", bytes.NewReader([]byte(`{"command":"tags list"}`)))
	denyReq.Header.Set("Authorization", "Bearer "+env.cliKey)
	denyRec := httptest.NewRecorder()
	re.ServeHTTP(denyRec, denyReq, env.handler)
	if denyRec.Code != http.StatusForbidden || !bytes.Contains(denyRec.Body.Bytes(), []byte(CodeScopeDenied)) {
		t.Fatalf("disallowed CLI command expected 403, got %d %s", denyRec.Code, denyRec.Body.String())
	}

	// 3. MCP-only key (agent2Key) rejected on /v1/cli/exec -> 403!
	mcpOnlyReq := httptest.NewRequest(http.MethodPost, "/v1/cli/exec", bytes.NewReader([]byte(`{"command":"today"}`)))
	mcpOnlyReq.Header.Set("Authorization", "Bearer "+env.agent2Key)
	mcpOnlyRec := httptest.NewRecorder()
	re.ServeHTTP(mcpOnlyRec, mcpOnlyReq, env.handler)
	if mcpOnlyRec.Code != http.StatusForbidden {
		t.Fatalf("mcp-only key on /v1/cli/exec expected 403, got %d %s", mcpOnlyRec.Code, mcpOnlyRec.Body.String())
	}

	// 4. CLI key runs allowed C-level "ledger confirm" -> 202 YUNSHU_APPROVAL_PENDING!
	confirmBody, _ := json.Marshal(map[string]any{
		"command": "ledger confirm",
		"arguments": map[string]any{
			"draft_id":          draftRes.EntryID,
			"expected_revision": draftRes.Revision,
		},
	})
	cReq := httptest.NewRequest(http.MethodPost, "/v1/cli/exec", bytes.NewReader(confirmBody))
	cReq.Header.Set("Authorization", "Bearer "+env.cliKey)
	cRec := httptest.NewRecorder()
	re.ServeHTTP(cRec, cReq, env.handler)
	if cRec.Code != http.StatusAccepted {
		t.Fatalf("CLI C-level confirm expected 202, got %d %s", cRec.Code, cRec.Body.String())
	}
	var envPayload struct {
		State string                        `json:"state"`
		Data  mcpserver.ApprovalPendingData `json:"data"`
		Error *mcpserver.MCPError           `json:"error"`
	}
	if err := json.Unmarshal(cRec.Body.Bytes(), &envPayload); err != nil {
		t.Fatalf("decode 202 envelope: %v", err)
	}
	if envPayload.State != mcpserver.StateAwaitingApproval || envPayload.Error == nil || envPayload.Error.Code != CodeApprovalPending || envPayload.Data.ApprovalID == "" {
		t.Fatalf("unexpected 202 payload: %+v", envPayload)
	}

	// 5. Owner device_session can run "ledger list" directly -> 200 OK.
	ownerReq := httptest.NewRequest(http.MethodPost, "/v1/cli/exec", bytes.NewReader([]byte(`{"command":"ledger list","arguments":{"status":"pending"}}`)))
	ownerReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	ownerRec := httptest.NewRecorder()
	re.ServeHTTP(ownerRec, ownerReq, env.handler)
	if ownerRec.Code != http.StatusOK || !bytes.Contains(ownerRec.Body.Bytes(), []byte(draftRes.EntryID)) {
		t.Fatalf("owner ledger list failed: %d %s", ownerRec.Code, ownerRec.Body.String())
	}
}
