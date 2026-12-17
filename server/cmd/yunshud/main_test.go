package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/mcpserver"
	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/synchub"
)

func testRunCfg(stdin string) (runConfig, *bytes.Buffer, *bytes.Buffer) {
	var out, errBuf bytes.Buffer
	cfg := runConfig{
		stdin:  strings.NewReader(stdin),
		stdout: &out,
		stderr: &errBuf,
		getenv: func(string) string { return "" },
		clock:  func() time.Time { return time.Date(2026, 12, 10, 9, 0, 0, 0, model.Shanghai) },
		storeOpts: []synchub.StoreOption{
			synchub.WithKDFParams(synchub.KDFParams{MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32}),
		},
	}
	return cfg, &out, &errBuf
}

func TestYunshudCLISubcommandsAndDefaultWebDisabled(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "hubdata")
	pwFile := filepath.Join(t.TempDir(), "vault.pass")
	if err := os.WriteFile(pwFile, []byte("cli-master-pass-1\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	// 1. version
	cfg, out, errBuf := testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"version"}, cfg); code != 0 {
		t.Fatalf("version exit=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "yunshud 2.0.0") {
		t.Fatalf("unexpected version output: %q", out.String())
	}

	// 2. init
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{
		"init", "--data-dir", dataDir, "--password-file", pwFile, "--public-url", "https://hub.example.com",
	}, cfg); code != 0 {
		t.Fatalf("init exit=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "yunshu-sync://v2?data=") {
		t.Fatalf("expected pairing URI in init output: %s", out.String())
	}

	// 3. qr
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{
		"qr", "--data-dir", dataDir, "--public-url", "https://hub.example.com",
	}, cfg); code != 0 {
		t.Fatalf("qr exit=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "yunshu-sync://v2?data=") {
		t.Fatalf("expected pairing URI in qr output: %s", out.String())
	}

	// 4. serve (default --enable-web=false): verify /v1/healthz 200, pair succeeds, /api/rpc/* rejected with 403 YUNSHU_WEB_DISABLED, graceful shutdown
	serveCtx, cancelServe := context.WithCancel(context.Background())
	defer cancelServe()

	readyCh := make(chan string, 1)
	cfg, out, errBuf = testRunCfg("")
	cfg.onReady = func(addr string, _ *synchub.Manager) {
		readyCh <- addr
	}

	serveDone := make(chan int, 1)
	go func() {
		serveDone <- runWithConfig(serveCtx, []string{"serve", "--data-dir", dataDir, "--listen", "127.0.0.1:0"}, cfg)
	}()

	var boundAddr string
	select {
	case boundAddr = <-readyCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("yunshud serve failed to become ready; stderr=%s", errBuf.String())
	}

	baseURL := "http://" + boundAddr
	resp, err := http.Get(baseURL + "/v1/healthz")
	if err != nil {
		t.Fatal(err)
	}
	var health synchub.HealthResponse
	_ = json.NewDecoder(resp.Body).Decode(&health)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !health.OK || !health.Initialized || health.WebEnabled {
		t.Fatalf("unexpected healthz: status=%d %+v", resp.StatusCode, health)
	}

	// Negative: default --enable-web=false rejects /api/rpc/Ledger/Today with 403 YUNSHU_WEB_DISABLED
	rpcResp, err := http.Post(baseURL+"/api/rpc/Ledger/Today", "application/json", strings.NewReader(`[]`))
	if err != nil {
		t.Fatal(err)
	}
	rpcBytes, _ := io.ReadAll(rpcResp.Body)
	rpcResp.Body.Close()
	if rpcResp.StatusCode != http.StatusForbidden || !strings.Contains(string(rpcBytes), synchub.CodeWebDisabled) {
		t.Fatalf("expected 403 %s when --enable-web=false, got %d %s", synchub.CodeWebDisabled, rpcResp.StatusCode, string(rpcBytes))
	}

	// Pair one device so we can test `devices list` & `devices revoke`
	salt, _ := base64.RawURLEncoding.DecodeString(health.KDFSalt)
	authKey, _, err := synchub.DeriveFromPassword("cli-master-pass-1", salt, health.KDFParams)
	if err != nil {
		t.Fatal(err)
	}
	pairBody, _ := json.Marshal(synchub.PairRequest{
		AuthProof:  base64.RawURLEncoding.EncodeToString(authKey),
		DeviceName: "Test CLI Device",
		Platform:   "macos",
	})
	pResp, err := http.Post(baseURL+"/v1/vault/pair", "application/json", bytes.NewReader(pairBody))
	if err != nil {
		t.Fatal(err)
	}
	var paired synchub.PairResponse
	_ = json.NewDecoder(pResp.Body).Decode(&paired)
	pResp.Body.Close()
	if pResp.StatusCode != http.StatusOK || paired.DeviceID == "" {
		t.Fatalf("pair failed: %d", pResp.StatusCode)
	}

	// Graceful shutdown
	cancelServe()
	select {
	case code := <-serveDone:
		if code != 0 {
			t.Fatalf("serve exit=%d stderr=%s", code, errBuf.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not shut down gracefully")
	}

	// 5. devices list --json
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"devices", "list", "--data-dir", dataDir, "--json"}, cfg); code != 0 {
		t.Fatalf("devices list exit=%d stderr=%s", code, errBuf.String())
	}
	var devsResp synchub.DevicesResponse
	if err := json.Unmarshal(out.Bytes(), &devsResp); err != nil || len(devsResp.Devices) != 1 || devsResp.Devices[0].DeviceID != paired.DeviceID {
		t.Fatalf("unexpected devices list output: %q err=%v", out.String(), err)
	}

	// 6. devices revoke
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"devices", "revoke", "--data-dir", dataDir, paired.DeviceID}, cfg); code != 0 {
		t.Fatalf("devices revoke exit=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "Revoked device "+paired.DeviceID) {
		t.Fatalf("unexpected revoke output: %q", out.String())
	}

	// 7. passwd rotation -> new password works, old password rejected
	newPWFile := filepath.Join(t.TempDir(), "vault-new.pass")
	if err := os.WriteFile(newPWFile, []byte("cli-master-pass-2\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, out, errBuf = testRunCfg("")
	if code := runWithConfig(context.Background(), []string{"passwd", "--data-dir", dataDir, "--password-file", newPWFile}, cfg); code != 0 {
		t.Fatalf("passwd exit=%d stderr=%s", code, errBuf.String())
	}

	// Start serve again briefly to confirm new password authenticates and old password fails
	serveCtx2, cancelServe2 := context.WithCancel(context.Background())
	defer cancelServe2()
	ready2 := make(chan string, 1)
	cfg, out, errBuf = testRunCfg("")
	cfg.onReady = func(addr string, _ *synchub.Manager) { ready2 <- addr }
	go func() {
		_ = runWithConfig(serveCtx2, []string{"serve", "--data-dir", dataDir, "--listen", "127.0.0.1:0"}, cfg)
	}()
	addr2 := <-ready2

	// Old password fails
	oldFailResp, err := http.Post("http://"+addr2+"/v1/vault/pair", "application/json", bytes.NewReader(pairBody))
	if err != nil {
		t.Fatal(err)
	}
	oldFailResp.Body.Close()
	if oldFailResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected old password to return 401 after passwd, got %d", oldFailResp.StatusCode)
	}

	// New password succeeds
	newAuthKey, _, err := synchub.DeriveFromPassword("cli-master-pass-2", salt, health.KDFParams)
	if err != nil {
		t.Fatal(err)
	}
	newPairBody, _ := json.Marshal(synchub.PairRequest{
		AuthProof:  base64.RawURLEncoding.EncodeToString(newAuthKey),
		DeviceName: "New Auth Device",
		Platform:   "macos",
	})
	newOKResp, err := http.Post("http://"+addr2+"/v1/vault/pair", "application/json", bytes.NewReader(newPairBody))
	if err != nil {
		t.Fatal(err)
	}
	newOKResp.Body.Close()
	if newOKResp.StatusCode != http.StatusOK {
		t.Fatalf("expected new password to return 200, got %d", newOKResp.StatusCode)
	}
	cancelServe2()
}

func doJSONReq(t *testing.T, method, url, bearer string, body any) (*http.Response, []byte) {
	t.Helper()
	var r io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		r = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, r)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	rawResp, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	return resp, rawResp
}

func pairTestDevice(t *testing.T, baseURL, password, deviceName string) synchub.PairResponse {
	t.Helper()
	hResp, hBytes := doJSONReq(t, http.MethodGet, baseURL+"/v1/healthz", "", nil)
	if hResp.StatusCode != http.StatusOK {
		t.Fatalf("healthz %d: %s", hResp.StatusCode, string(hBytes))
	}
	var health synchub.HealthResponse
	if err := json.Unmarshal(hBytes, &health); err != nil {
		t.Fatalf("decode healthz: %v", err)
	}
	salt, _ := base64.RawURLEncoding.DecodeString(health.KDFSalt)
	authKey, _, err := synchub.DeriveFromPassword(password, salt, health.KDFParams)
	if err != nil {
		t.Fatalf("DeriveFromPassword: %v", err)
	}
	pResp, pBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/vault/pair", "", synchub.PairRequest{
		AuthProof:  base64.RawURLEncoding.EncodeToString(authKey),
		DeviceName: deviceName,
		Platform:   "macos",
	})
	if pResp.StatusCode != http.StatusOK {
		t.Fatalf("pair %s failed %d: %s", deviceName, pResp.StatusCode, string(pBytes))
	}
	var paired synchub.PairResponse
	if err := json.Unmarshal(pBytes, &paired); err != nil {
		t.Fatalf("decode pair: %v", err)
	}
	return paired
}

func TestYunshudRemoteAgentMCPApprovalsGuestPassAndSentinelE2E(t *testing.T) {
	tmp := t.TempDir()
	dataDir := filepath.Join(tmp, "hubdata")
	ledgerPath := filepath.Join(tmp, "yunshu.db")
	pwFile := filepath.Join(tmp, "vault.pass")
	const masterPass = "yunshud-e2e-master-2026!"
	if err := os.WriteFile(pwFile, []byte(masterPass+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	// Pre-seed ledger accounts so Guest Pass scoping & redaction can be verified cleanly.
	now := time.Date(2026, 12, 10, 9, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return now }
	seedStore, err := store.OpenStore(ledgerPath)
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	seedApp := app.New(seedStore, app.WithClock(clock), app.WithConfig(app.Config{
		DefaultCurrency:   "CNY",
		DefaultEntrypoint: "ui",
		DefaultActorType:  "user",
		DefaultActorID:    "owner",
	}))
	last4 := "9988"
	acctA, err := seedApp.CreateAccount(context.Background(), app.AccountWriteRequest{
		IdempotencyKey: "e2e-acct-a",
		Name:           "Primary Card 41119988",
		AccountType:    "card",
		Currency:       "CNY",
		Last4:          &last4,
	})
	if err != nil {
		t.Fatalf("CreateAccount A: %v", err)
	}
	acctB, err := seedApp.CreateAccount(context.Background(), app.AccountWriteRequest{
		IdempotencyKey: "e2e-acct-b",
		Name:           "Private Vault",
		AccountType:    "bank",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatalf("CreateAccount B: %v", err)
	}
	merchB := "Hidden Bonus"
	resB, err := seedApp.RecordEntry(context.Background(), app.WriteRequest{
		IdempotencyKey: "e2e-hidden-b",
		AccountID:      acctB.AccountID,
		OccurredAt:     now.Format(time.RFC3339),
		AmountMinor:    888800,
		Currency:       "CNY",
		Direction:      "income",
		MerchantName:   &merchB,
		Status:         "pending",
		PendingReason:  "missing_evidence",
	})
	if err != nil {
		t.Fatalf("RecordEntry B: %v", err)
	}
	if _, err := seedApp.ConfirmEntries(context.Background(), []string{resB.EntryID}, app.WriteRequest{
		IdempotencyKey:   "e2e-hidden-b-confirm",
		ExpectedRevision: resB.Revision,
	}); err != nil {
		t.Fatalf("ConfirmEntries B: %v", err)
	}
	_ = seedStore.Close()

	// Initialize agentauth vault under <dataDir>/agent-vault.
	vaultDir := filepath.Join(dataDir, "agent-vault")
	const vaultPass = "e2e-agent-vault-pass-2026!"
	if _, err := agentauth.InitializeVault(vaultDir, vaultPass, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		RequireCLIKey: true,
	}, now); err != nil {
		t.Fatalf("InitializeVault: %v", err)
	}
	mcpAgent, err := agentauth.CreateKey(vaultDir, vaultPass, agentauth.CreateKeyRequest{
		Name:    "E2E Remote Agent",
		Channel: agentauth.ChannelBoth,
		Scopes:  []string{"R", "D", "C"},
	}, now)
	if err != nil {
		t.Fatalf("CreateKey mcpAgent: %v", err)
	}
	quotaAgent, err := agentauth.CreateKey(vaultDir, vaultPass, agentauth.CreateKeyRequest{
		Name:    "Quota Limited Agent",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	}, now)
	if err != nil {
		t.Fatalf("CreateKey quotaAgent: %v", err)
	}
	cliAgent, err := agentauth.CreateKey(vaultDir, vaultPass, agentauth.CreateKeyRequest{
		Name:            "CLI Reader",
		Channel:         agentauth.ChannelCLI,
		Scopes:          []string{"R"},
		AllowedCommands: []string{"today"},
	}, now)
	if err != nil {
		t.Fatalf("CreateKey cliAgent: %v", err)
	}

	// Start yunshud serve WITH --ledger-db and --enable-web.
	serveCtx, cancelServe := context.WithCancel(context.Background())
	defer cancelServe()
	readyCh := make(chan string, 1)
	cfg, _, errBuf := testRunCfg("")
	cfg.onReady = func(addr string, _ *synchub.Manager) { readyCh <- addr }

	serveDone := make(chan int, 1)
	go func() {
		serveDone <- runWithConfig(serveCtx, []string{
			"serve",
			"--data-dir", dataDir,
			"--password-file", pwFile,
			"--ledger-db", ledgerPath,
			"--enable-web",
			"--listen", "127.0.0.1:0",
		}, cfg)
	}()

	var boundAddr string
	select {
	case boundAddr = <-readyCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("yunshud serve failed to start: %s", errBuf.String())
	}
	baseURL := "http://" + boundAddr

	// Pair two Owner devices so emergency-freeze can verify revoking other sessions.
	owner1 := pairTestDevice(t, baseURL, masterPass, "Owner Mac")
	owner2 := pairTestDevice(t, baseURL, masterPass, "Owner Phone")

	// 1. Remote MCP /v1/mcp: initialize + R call + D call (draft entry on acctA).
	initResp, initBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/mcp", mcpAgent.PlaintextKey, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params":  map[string]any{"protocolVersion": mcpserver.LatestProtocolVersion},
	})
	if initResp.StatusCode != http.StatusOK || initResp.Header.Get(mcpserver.HeaderMCPSessionID) == "" {
		t.Fatalf("MCP initialize failed: %d %s", initResp.StatusCode, string(initBytes))
	}

	// R-level query
	rResp, rBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/mcp", mcpAgent.PlaintextKey, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      mcpserver.ToolLedgerQuery,
			"arguments": map[string]any{"status": "all"},
		},
	})
	if rResp.StatusCode != http.StatusOK || bytes.Contains(rBytes, []byte(`"isError":true`)) {
		t.Fatalf("MCP R-level query failed: %d %s", rResp.StatusCode, string(rBytes))
	}

	// D-level draft entry in acctA (with merchant + note for Guest Pass redaction check later)
	dResp, dBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/mcp", mcpAgent.PlaintextKey, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params": map[string]any{
			"name": mcpserver.ToolLedgerDraft,
			"arguments": map[string]any{
				"idempotency_key": "mcp-e2e-draft-1",
				"account_id":      acctA.AccountID,
				"occurred_at":     now.Format(time.RFC3339),
				"amount_minor":    6800,
				"currency":        "CNY",
				"direction":       "expense",
				"merchant":        "Secret Bistro 41119988",
				"note":            "Confidential client dinner",
			},
		},
	})
	if dResp.StatusCode != http.StatusOK || bytes.Contains(dBytes, []byte(`"isError":true`)) {
		t.Fatalf("MCP D-level draft failed: %d %s", dResp.StatusCode, string(dBytes))
	}
	var dRPC struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	_ = json.Unmarshal(dBytes, &dRPC)
	var draftEnv struct {
		Data struct {
			DraftID  string `json:"draft_id"`
			EntryID  string `json:"entry_id"`
			Revision int    `json:"revision"`
		} `json:"data"`
	}
	_ = json.Unmarshal([]byte(dRPC.Result.Content[0].Text), &draftEnv)
	draftID := draftEnv.Data.DraftID
	if draftID == "" {
		draftID = draftEnv.Data.EntryID
	}
	if draftID == "" {
		t.Fatalf("missing draft_id in D-level response: %s", dRPC.Result.Content[0].Text)
	}
	if draftEnv.Data.Revision <= 0 {
		draftEnv.Data.Revision = 1
	}

	// 2. C-level async approval via /v1/mcp -> YUNSHU_APPROVAL_PENDING -> Agent self-approve blocked (403) -> Owner approves -> Agent receives receipt!
	cResp, cBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/mcp", mcpAgent.PlaintextKey, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/call",
		"params": map[string]any{
			"name": mcpserver.ToolLedgerConfirm,
			"arguments": map[string]any{
				"draft_id":          draftID,
				"expected_revision": draftEnv.Data.Revision,
				"reason":            "e2e async confirm",
			},
		},
	})
	if cResp.StatusCode != http.StatusOK {
		t.Fatalf("MCP C-level call failed: %d %s", cResp.StatusCode, string(cBytes))
	}
	var cRPC struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	_ = json.Unmarshal(cBytes, &cRPC)
	var pendingEnv struct {
		State string                        `json:"state"`
		Data  mcpserver.ApprovalPendingData `json:"data"`
		Error *mcpserver.MCPError           `json:"error"`
	}
	_ = json.Unmarshal([]byte(cRPC.Result.Content[0].Text), &pendingEnv)
	if pendingEnv.State != mcpserver.StateAwaitingApproval || pendingEnv.Error == nil || pendingEnv.Error.Code != synchub.CodeApprovalPending || pendingEnv.Data.ApprovalID == "" {
		t.Fatalf("expected YUNSHU_APPROVAL_PENDING, got %s", cRPC.Result.Content[0].Text)
	}
	approvalID := pendingEnv.Data.ApprovalID

	// Red-team: Agent self-approve MUST return 403!
	selfResp, selfBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/approvals/"+approvalID+"/decide", mcpAgent.PlaintextKey, map[string]any{
		"decision": "approve",
	})
	if selfResp.StatusCode != http.StatusForbidden {
		t.Fatalf("agent self-approve expected 403, got %d %s", selfResp.StatusCode, string(selfBytes))
	}

	// Owner approves!
	decResp, decBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/approvals/"+approvalID+"/decide", owner1.AccessToken, map[string]any{
		"decision":     "approve",
		"summary_hash": pendingEnv.Data.SummaryHash,
		"reason":       "approved in e2e",
	})
	if decResp.StatusCode != http.StatusOK {
		t.Fatalf("owner approve failed: %d %s", decResp.StatusCode, string(decBytes))
	}
	var decided synchub.DecideApprovalResponse
	_ = json.Unmarshal(decBytes, &decided)
	if !decided.OK || decided.State != "executed" || decided.AuditID == "" {
		t.Fatalf("unexpected decide response: %+v", decided)
	}

	// Originating Agent polls GET /v1/approvals/{id} and receives final receipt + audit_id!
	pollResp, pollBytes := doJSONReq(t, http.MethodGet, baseURL+"/v1/approvals/"+approvalID, mcpAgent.PlaintextKey, nil)
	if pollResp.StatusCode != http.StatusOK {
		t.Fatalf("agent poll failed: %d %s", pollResp.StatusCode, string(pollBytes))
	}
	var polled synchub.RemoteApprovalRecord
	_ = json.Unmarshal(pollBytes, &polled)
	if polled.State != "executed" || polled.AuditID != decided.AuditID || len(polled.Receipt) == 0 {
		t.Fatalf("agent did not receive receipt: %+v", polled)
	}

	// 3. Remote CLI Exec (/v1/cli/exec) allowed vs disallowed command!
	cliOK, cliOKBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/cli/exec", cliAgent.PlaintextKey, map[string]any{"command": "today"})
	if cliOK.StatusCode != http.StatusOK || !bytes.Contains(cliOKBytes, []byte(`"request_id"`)) {
		t.Fatalf("CLI today failed: %d %s", cliOK.StatusCode, string(cliOKBytes))
	}
	cliDeny, _ := doJSONReq(t, http.MethodPost, baseURL+"/v1/cli/exec", cliAgent.PlaintextKey, map[string]any{"command": "tags list"})
	if cliDeny.StatusCode != http.StatusForbidden {
		t.Fatalf("disallowed CLI command expected 403, got %d", cliDeny.StatusCode)
	}

	// 4. Scoped Guest Pass: issue -> read summary + entries with redaction & scoping -> write blocked (405) -> max_uses expiry (401 YUNSHU_GUEST_EXPIRED)!
	gpResp, gpBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/guest-passes", owner1.AccessToken, map[string]any{
		"label":                 "Auditor E2E",
		"ttl_hours":             24,
		"max_uses":              2,
		"account_ids":           []string{acctA.AccountID},
		"redact_merchants":      true,
		"redact_notes":          true,
		"redact_account_digits": true,
	})
	if gpResp.StatusCode != http.StatusCreated {
		t.Fatalf("create guest pass failed: %d %s", gpResp.StatusCode, string(gpBytes))
	}
	var gp synchub.CreateGuestPassResponse
	_ = json.Unmarshal(gpBytes, &gp)

	// Guest read 1: summary
	gsResp, gsBytes := doJSONReq(t, http.MethodGet, baseURL+"/v1/guest/summary", gp.Token, nil)
	if gsResp.StatusCode != http.StatusOK {
		t.Fatalf("guest summary failed: %d %s", gsResp.StatusCode, string(gsBytes))
	}
	var gs synchub.GuestSummaryResponse
	_ = json.Unmarshal(gsBytes, &gs)
	if gs.TotalExpenseMinor != 6800 || gs.TotalIncomeMinor != 0 || gs.EntryCount != 1 {
		t.Fatalf("guest summary not scoped to acctA: %+v", gs)
	}
	if strings.Contains(string(gsBytes), "9988") {
		t.Fatalf("guest summary leaked card digits: %s", string(gsBytes))
	}

	// Guest read 2: entries (redacted merchant & note, no Hidden Bonus)
	geResp, geBytes := doJSONReq(t, http.MethodGet, baseURL+"/v1/guest/entries", gp.Token, nil)
	if geResp.StatusCode != http.StatusOK {
		t.Fatalf("guest entries failed: %d %s", geResp.StatusCode, string(geBytes))
	}
	if strings.Contains(string(geBytes), "Secret Bistro") || strings.Contains(string(geBytes), "Confidential") || strings.Contains(string(geBytes), "Hidden Bonus") {
		t.Fatalf("guest entries leaked redacted/out-of-scope content: %s", string(geBytes))
	}
	if !strings.Contains(string(geBytes), synchub.RedactedPlaceholder) {
		t.Fatalf("expected [redacted] placeholder in guest entries: %s", string(geBytes))
	}

	// Guest write rejected (405)
	gwResp, _ := doJSONReq(t, http.MethodPost, baseURL+"/v1/guest/entries", gp.Token, map[string]any{})
	if gwResp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("guest POST expected 405, got %d", gwResp.StatusCode)
	}

	// Guest read 3: max_uses=2 exceeded -> 401 YUNSHU_GUEST_EXPIRED!
	gExpResp, gExpBytes := doJSONReq(t, http.MethodGet, baseURL+"/v1/guest/summary", gp.Token, nil)
	if gExpResp.StatusCode != http.StatusUnauthorized || !bytes.Contains(gExpBytes, []byte(synchub.CodeGuestExpired)) {
		t.Fatalf("guest 3rd use expected 401 YUNSHU_GUEST_EXPIRED, got %d %s", gExpResp.StatusCode, string(gExpBytes))
	}

	// 5. Security Sentinel: per-key daily quota (429 YUNSHU_QUOTA_EXCEEDED) & Emergency Freeze!
	polResp, polBytes := doJSONReq(t, http.MethodPut, baseURL+"/v1/security/policies/"+quotaAgent.Key.KeyID, owner1.AccessToken, map[string]any{
		"daily_quota": 1,
	})
	if polResp.StatusCode != http.StatusOK {
		t.Fatalf("set policy failed: %d %s", polResp.StatusCode, string(polBytes))
	}
	q1Resp, _ := doJSONReq(t, http.MethodPost, baseURL+"/v1/mcp", quotaAgent.PlaintextKey, map[string]any{
		"jsonrpc": "2.0", "id": 10, "method": "ping",
	})
	if q1Resp.StatusCode != http.StatusOK {
		t.Fatalf("quota call 1 expected 200, got %d", q1Resp.StatusCode)
	}
	q2Resp, q2Bytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/mcp", quotaAgent.PlaintextKey, map[string]any{
		"jsonrpc": "2.0", "id": 11, "method": "ping",
	})
	if q2Resp.StatusCode != http.StatusTooManyRequests || !bytes.Contains(q2Bytes, []byte(synchub.CodeQuotaExceeded)) {
		t.Fatalf("quota call 2 expected 429 YUNSHU_QUOTA_EXCEEDED, got %d %s", q2Resp.StatusCode, string(q2Bytes))
	}

	// Issue an active ingress token + active guest pass before triggering Emergency Freeze.
	itResp, _ := doJSONReq(t, http.MethodPost, baseURL+"/v1/ingress/tokens", owner1.AccessToken, map[string]any{
		"label": "Freeze Test Bot", "scopes": []string{"capture:pending"},
	})
	if itResp.StatusCode != http.StatusCreated {
		t.Fatalf("create ingress token: %d", itResp.StatusCode)
	}
	gp2Resp, _ := doJSONReq(t, http.MethodPost, baseURL+"/v1/guest-passes", owner1.AccessToken, map[string]any{
		"label": "Freeze Test Guest", "ttl_hours": 12,
	})
	if gp2Resp.StatusCode != http.StatusCreated {
		t.Fatalf("create guest pass 2: %d", gp2Resp.StatusCode)
	}

	// Trigger Emergency Freeze!
	frResp, frBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/security/emergency-freeze", owner1.AccessToken, map[string]any{
		"reason": "e2e security drill",
	})
	if frResp.StatusCode != http.StatusOK {
		t.Fatalf("emergency freeze failed: %d %s", frResp.StatusCode, string(frBytes))
	}
	var freeze synchub.EmergencyFreezeResponse
	_ = json.Unmarshal(frBytes, &freeze)
	if !freeze.OK || !freeze.KillSwitch || freeze.RevokedSessions != 1 || freeze.PausedGuestPasses != 1 || freeze.PausedIngressTokens != 1 {
		t.Fatalf("unexpected emergency freeze response: %+v", freeze)
	}

	// Immediately after freeze, MCP agent call MUST be blocked with 403!
	postFreezeMCP, postFreezeBytes := doJSONReq(t, http.MethodPost, baseURL+"/v1/mcp", mcpAgent.PlaintextKey, map[string]any{
		"jsonrpc": "2.0", "id": 99, "method": "ping",
	})
	if postFreezeMCP.StatusCode != http.StatusForbidden {
		t.Fatalf("MCP after emergency freeze expected 403, got %d %s", postFreezeMCP.StatusCode, string(postFreezeBytes))
	}

	// Owner2 session MUST be revoked (401 YUNSHU_DEVICE_REVOKED), while Owner1 remains active!
	o2Resp, o2Bytes := doJSONReq(t, http.MethodGet, baseURL+"/v1/security/status", owner2.AccessToken, nil)
	if o2Resp.StatusCode != http.StatusUnauthorized || !bytes.Contains(o2Bytes, []byte(synchub.CodeDeviceRevoked)) {
		t.Fatalf("owner2 expected 401 YUNSHU_DEVICE_REVOKED after freeze, got %d %s", o2Resp.StatusCode, string(o2Bytes))
	}
	o1Resp, o1Bytes := doJSONReq(t, http.MethodGet, baseURL+"/v1/security/events?severity=critical", owner1.AccessToken, nil)
	if o1Resp.StatusCode != http.StatusOK || !bytes.Contains(o1Bytes, []byte("emergency_freeze")) {
		t.Fatalf("owner1 security events failed: %d %s", o1Resp.StatusCode, string(o1Bytes))
	}

	// Graceful shutdown!
	cancelServe()
	select {
	case code := <-serveDone:
		if code != 0 {
			t.Fatalf("yunshud serve exited %d: %s", code, errBuf.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("yunshud serve did not shut down cleanly")
	}
}

func TestYunshudServeLegacyPlaintextAndAllowedOriginsFlags(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "hubdata")
	pwFile := filepath.Join(t.TempDir(), "vault.pass")
	const masterPass = "yunshud-flags-master-2026"
	if err := os.WriteFile(pwFile, []byte(masterPass+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	// 1. Default serve (--enable-web=true, without --allow-legacy-plaintext-login) MUST reject plaintext password pairing.
	ctx1, cancel1 := context.WithCancel(context.Background())
	defer cancel1()
	ready1 := make(chan string, 1)
	cfg1, _, errBuf1 := testRunCfg("")
	cfg1.onReady = func(addr string, _ *synchub.Manager) { ready1 <- addr }
	done1 := make(chan int, 1)
	go func() {
		done1 <- runWithConfig(ctx1, []string{
			"serve",
			"--data-dir", dataDir,
			"--password-file", pwFile,
			"--listen", "127.0.0.1:0",
			"--enable-web=true",
		}, cfg1)
	}()
	addr1 := <-ready1

	plainBody, _ := json.Marshal(synchub.PairRequest{
		Password:   masterPass,
		DeviceName: "Legacy Client",
		Platform:   "web",
	})
	resp1, err := http.Post("http://"+addr1+"/v1/vault/pair", "application/json", bytes.NewReader(plainBody))
	if err != nil {
		t.Fatal(err)
	}
	resp1.Body.Close()
	if resp1.StatusCode != http.StatusForbidden {
		t.Fatalf("default serve plaintext pair expected 403, got %d", resp1.StatusCode)
	}
	cancel1()
	if code := <-done1; code != 0 {
		t.Fatalf("serve 1 exited %d: %s", code, errBuf1.String())
	}

	// 2. Serve WITH --allow-legacy-plaintext-login=true and --allowed-origins enforces CORS allowlist & enables legacy pair.
	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	ready2 := make(chan string, 1)
	cfg2, _, errBuf2 := testRunCfg("")
	cfg2.onReady = func(addr string, _ *synchub.Manager) { ready2 <- addr }
	done2 := make(chan int, 1)
	go func() {
		done2 <- runWithConfig(ctx2, []string{
			"serve",
			"--data-dir", dataDir,
			"--listen", "127.0.0.1:0",
			"--enable-web=true",
			"--allow-legacy-plaintext-login=true",
			"--allowed-origins", "https://sync.example.com, https://app.example.com",
		}, cfg2)
	}()
	addr2 := <-ready2

	reqAllowed, _ := http.NewRequest(http.MethodPost, "http://"+addr2+"/v1/vault/pair", bytes.NewReader(plainBody))
	reqAllowed.Header.Set("Content-Type", "application/json")
	reqAllowed.Header.Set("Origin", "https://sync.example.com")
	resAllowed, err := http.DefaultClient.Do(reqAllowed)
	if err != nil {
		t.Fatal(err)
	}
	resAllowed.Body.Close()
	if resAllowed.StatusCode != http.StatusOK {
		t.Fatalf("legacy plaintext pair with flag expected 200, got %d", resAllowed.StatusCode)
	}
	if got := resAllowed.Header.Get("Access-Control-Allow-Origin"); got != "https://sync.example.com" {
		t.Fatalf("expected ACAO=https://sync.example.com, got %q", got)
	}

	reqDenied, _ := http.NewRequest(http.MethodOptions, "http://"+addr2+"/v1/healthz", nil)
	reqDenied.Header.Set("Origin", "https://evil.example.com")
	resDenied, err := http.DefaultClient.Do(reqDenied)
	if err != nil {
		t.Fatal(err)
	}
	resDenied.Body.Close()
	if resDenied.StatusCode != http.StatusForbidden {
		t.Fatalf("disallowed CORS preflight expected 403, got %d", resDenied.StatusCode)
	}

	cancel2()
	if code := <-done2; code != 0 {
		t.Fatalf("serve 2 exited %d: %s", code, errBuf2.String())
	}
}
