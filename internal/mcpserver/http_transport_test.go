package mcpserver

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

type httpTestFixture struct {
	vaultDir string
	pass     string
	nowMu    sync.Mutex
	now      time.Time
	store    *store.Store
	app      *app.App
	handler  *HTTPHandler
	server   *httptest.Server
}

func (f *httpTestFixture) clock() time.Time {
	f.nowMu.Lock()
	defer f.nowMu.Unlock()
	return f.now
}

func (f *httpTestFixture) advance(d time.Duration) {
	f.nowMu.Lock()
	f.now = f.now.Add(d)
	f.nowMu.Unlock()
}

func newHTTPTestFixture(t *testing.T, mutCfg func(*HTTPHandlerConfig)) *httpTestFixture {
	t.Helper()
	t.Cleanup(agentauth.SetKDFParamsForTest(1024, 1, 1))

	dir := t.TempDir()
	vaultDir := filepath.Join(dir, "vault")
	dbPath := filepath.Join(dir, "ledger.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	fix := &httpTestFixture{
		vaultDir: vaultDir,
		pass:     "owner-vault-passphrase-2026!",
		now:      time.Date(2026, 12, 17, 10, 0, 0, 0, model.Shanghai),
		store:    st,
	}
	fix.app = app.New(st,
		app.WithClock(fix.clock),
		app.WithConfig(app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "mcp",
			DefaultActorType:  "agent",
			DefaultActorID:    "mcp-remote",
		}),
	)

	if _, err := agentauth.InitializeVault(vaultDir, fix.pass, agentauth.AgentAccessPolicy{RequireMCPKey: true}, fix.clock().UTC()); err != nil {
		t.Fatalf("InitializeVault: %v", err)
	}

	cfg := HTTPHandlerConfig{
		App:       fix.app,
		Store:     st,
		DBPath:    dbPath,
		VaultDir:  vaultDir,
		Clock:     fix.clock,
		KeepAlive: 40 * time.Millisecond,
	}
	if mutCfg != nil {
		mutCfg(&cfg)
	}
	h, err := NewHTTPHandler(cfg)
	if err != nil {
		t.Fatalf("NewHTTPHandler: %v", err)
	}
	fix.handler = h
	fix.server = httptest.NewServer(h)
	t.Cleanup(fix.server.Close)
	return fix
}

func (f *httpTestFixture) createKey(t *testing.T, req agentauth.CreateKeyRequest) agentauth.IssuedKeyResult {
	t.Helper()
	issued, err := agentauth.CreateKey(f.vaultDir, f.pass, req, f.clock().UTC())
	if err != nil {
		t.Fatalf("CreateKey(%s): %v", req.Name, err)
	}
	return issued
}

func postMCP(t *testing.T, url, token, sessionID string, body any) (*http.Response, []byte) {
	t.Helper()
	var reader io.Reader
	switch v := body.(type) {
	case []byte:
		reader = bytes.NewReader(v)
	case string:
		reader = strings.NewReader(v)
	default:
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(http.MethodPost, url, reader)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if sessionID != "" {
		req.Header.Set(HeaderMCPSessionID, sessionID)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", url, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read resp: %v", err)
	}
	return resp, data
}

func decodeHTTPJSONRPC(t *testing.T, data []byte) RPCResponse {
	t.Helper()
	var r RPCResponse
	if err := json.Unmarshal(data, &r); err != nil {
		t.Fatalf("unmarshal RPCResponse: %v (%s)", err, string(data))
	}
	return r
}

func decodeHTTPCallToolEnvelope(t *testing.T, resp RPCResponse) (CallToolResult, MCPErrorEnvelope) {
	t.Helper()
	if resp.Error != nil {
		t.Fatalf("unexpected RPC error: %+v", resp.Error)
	}
	raw, err := json.Marshal(resp.Result)
	if err != nil {
		t.Fatalf("marshal result: %v", err)
	}
	var ctr CallToolResult
	if err := json.Unmarshal(raw, &ctr); err != nil {
		t.Fatalf("unmarshal CallToolResult: %v", err)
	}
	if len(ctr.Content) == 0 {
		t.Fatalf("empty CallToolResult content: %+v", ctr)
	}
	var env MCPErrorEnvelope
	if err := json.Unmarshal([]byte(ctr.Content[0].Text), &env); err != nil {
		t.Fatalf("unmarshal envelope: %v (%s)", err, ctr.Content[0].Text)
	}
	return ctr, env
}

func TestHTTPTransportInitializeListAndCallRD(t *testing.T) {
	fix := newHTTPTestFixture(t, nil)
	mcpKey := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "remote-codex",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R", "D"},
	})
	bothKey := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "remote-both",
		Channel: agentauth.ChannelBoth,
		Scopes:  []string{"R"},
	})

	// 1. initialize -> returns Mcp-Session-Id
	resp, body := postMCP(t, fix.server.URL, mcpKey.PlaintextKey, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": LatestProtocolVersion,
			"clientInfo":      map[string]any{"name": "codex-remote", "version": "1.0"},
		},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("initialize status=%d body=%s", resp.StatusCode, string(body))
	}
	sessionID := resp.Header.Get(HeaderMCPSessionID)
	if !strings.HasPrefix(sessionID, "ymcp_") {
		t.Fatalf("expected ymcp_* Mcp-Session-Id header, got %q", sessionID)
	}
	if gotVer := resp.Header.Get(HeaderMCPProtocolVersion); gotVer != LatestProtocolVersion {
		t.Fatalf("MCP-Protocol-Version = %q, want %q", gotVer, LatestProtocolVersion)
	}

	// 2. notifications/initialized -> 202 Accepted with empty body
	notifResp, notifBody := postMCP(t, fix.server.URL, mcpKey.PlaintextKey, sessionID, map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})
	if notifResp.StatusCode != http.StatusAccepted || len(notifBody) != 0 {
		t.Fatalf("notification status=%d body=%q, want 202 empty", notifResp.StatusCode, string(notifBody))
	}

	// 3. tools/list -> contains R & D tools, excludes C tools because key scope is [R, D]
	listResp, listBody := postMCP(t, fix.server.URL, mcpKey.PlaintextKey, sessionID, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
	})
	if listResp.StatusCode != http.StatusOK {
		t.Fatalf("tools/list status=%d body=%s", listResp.StatusCode, string(listBody))
	}
	rpcList := decodeHTTPJSONRPC(t, listBody)
	rawRes, _ := json.Marshal(rpcList.Result)
	var tlr ToolsListResult
	if err := json.Unmarshal(rawRes, &tlr); err != nil {
		t.Fatalf("decode tools/list: %v", err)
	}
	names := map[string]string{}
	for _, tool := range tlr.Tools {
		names[tool.Name] = tool.Annotations.PermissionLevel
		if tool.Annotations.PermissionLevel == "C" {
			t.Fatalf("R/D key must not see C-level tool %s", tool.Name)
		}
	}
	if names[ToolLedgerQuery] != "R" || names[ToolLedgerDraft] != "D" {
		t.Fatalf("expected ledger.query(R) and ledger.draft(D) in catalog, got %v", names)
	}

	// 4. tools/call (D-level draft) -> succeeds and writes pending entry with ActorID = key name
	draftResp, draftBody := postMCP(t, fix.server.URL, mcpKey.PlaintextKey, sessionID, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params": map[string]any{
			"name": ToolLedgerDraft,
			"arguments": map[string]any{
				"idempotency_key": "http-draft-1",
				"occurred_at":     "2026-12-17T09:30:00+08:00",
				"currency":        "CNY",
				"amount_minor":    4500,
				"direction":       "expense",
				"merchant":        "远程咖啡馆",
				"note":            "机密备注",
			},
		},
	})
	if draftResp.StatusCode != http.StatusOK {
		t.Fatalf("draft status=%d body=%s", draftResp.StatusCode, string(draftBody))
	}
	ctr, env := decodeHTTPCallToolEnvelope(t, decodeHTTPJSONRPC(t, draftBody))
	if ctr.IsError || env.State != model.StateComplete {
		t.Fatalf("draft call failed: isError=%v env=%+v", ctr.IsError, env)
	}

	// 5. tools/call (R-level query) -> reads entry with untrusted merchant and redacted note
	queryResp, queryBody := postMCP(t, fix.server.URL, mcpKey.PlaintextKey, sessionID, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      ToolLedgerQuery,
			"arguments": map[string]any{"status": "pending"},
		},
	})
	if queryResp.StatusCode != http.StatusOK {
		t.Fatalf("query status=%d body=%s", queryResp.StatusCode, string(queryBody))
	}
	if strings.Contains(string(queryBody), "机密备注") {
		t.Fatalf("sensitive note leaked under AllowSensitive=false: %s", string(queryBody))
	}
	if !strings.Contains(string(queryBody), `"untrusted":true`) || !strings.Contains(string(queryBody), "远程咖啡馆") {
		t.Fatalf("expected untrusted merchant in query result: %s", string(queryBody))
	}

	// 6. C-level call with R/D-only key -> YUNSHU_PERMISSION_DENIED
	cResp, cBody := postMCP(t, fix.server.URL, mcpKey.PlaintextKey, sessionID, map[string]any{
		"jsonrpc": "2.0",
		"id":      5,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      ToolLedgerConfirm,
			"arguments": map[string]any{"draft_id": "led_any", "expected_revision": 1},
		},
	})
	if cResp.StatusCode != http.StatusOK {
		t.Fatalf("C-level call status=%d body=%s", cResp.StatusCode, string(cBody))
	}
	cCTR, cEnv := decodeHTTPCallToolEnvelope(t, decodeHTTPJSONRPC(t, cBody))
	if !cCTR.IsError || cEnv.Error == nil || cEnv.Error.Code != app.CodePermissionDenied {
		t.Fatalf("expected YUNSHU_PERMISSION_DENIED for R/D key calling C tool, got ctr=%+v env=%+v", cCTR, cEnv)
	}

	// 7. ys_agt_* (channel=both) key also works on stateless POST /v1/mcp
	bothResp, bothBody := postMCP(t, fix.server.URL, bothKey.PlaintextKey, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      6,
		"method":  "ping",
	})
	if bothResp.StatusCode != http.StatusOK {
		t.Fatalf("ys_agt_* key ping failed: status=%d body=%s", bothResp.StatusCode, string(bothBody))
	}
}

func TestHTTPTransportAuthRejections(t *testing.T) {
	fix := newHTTPTestFixture(t, func(cfg *HTTPHandlerConfig) {
		cfg.AllowedOrigins = []string{"https://yunshu.example.com"}
	})
	pingBody := map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"}

	cliKey := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "cli-only-key",
		Channel: agentauth.ChannelCLI,
		Scopes:  []string{"R"},
	})
	pausedKey := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "paused-mcp",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})
	revokedKey := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "revoked-mcp",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})
	expiringKey := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:      "expiring-mcp",
		Channel:   agentauth.ChannelMCP,
		Scopes:    []string{"R"},
		ExpiresAt: fix.clock().UTC().Add(5 * time.Minute).Format(time.RFC3339),
	})

	if _, err := agentauth.SetKeyEnabled(fix.vaultDir, fix.pass, pausedKey.Key.KeyID, false, fix.clock().UTC()); err != nil {
		t.Fatalf("SetKeyEnabled(false): %v", err)
	}
	if _, err := agentauth.RevokeKey(fix.vaultDir, fix.pass, revokedKey.Key.KeyID, fix.clock().UTC()); err != nil {
		t.Fatalf("RevokeKey: %v", err)
	}

	cases := []struct {
		name       string
		authHeader string
		wantStatus int
	}{
		{name: "missing_auth", authHeader: "", wantStatus: http.StatusUnauthorized},
		{name: "basic_scheme", authHeader: "Basic dXNlcjpwYXNz", wantStatus: http.StatusUnauthorized},
		{name: "empty_bearer", authHeader: "Bearer ", wantStatus: http.StatusUnauthorized},
		{name: "forged_token", authHeader: "Bearer ys_mcp_forged_invalid_token", wantStatus: http.StatusUnauthorized},
		{name: "paused_key", authHeader: "Bearer " + pausedKey.PlaintextKey, wantStatus: http.StatusUnauthorized},
		{name: "revoked_key", authHeader: "Bearer " + revokedKey.PlaintextKey, wantStatus: http.StatusUnauthorized},
		{name: "wrong_channel_cli", authHeader: "Bearer " + cliKey.PlaintextKey, wantStatus: http.StatusForbidden},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw, _ := json.Marshal(pingBody)
			req, _ := http.NewRequest(http.MethodPost, fix.server.URL, bytes.NewReader(raw))
			req.Header.Set("Content-Type", "application/json")
			if tc.authHeader != "" {
				req.Header.Set("Authorization", tc.authHeader)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("Do: %v", err)
			}
			body, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			if resp.StatusCode != tc.wantStatus {
				t.Fatalf("%s: status=%d want=%d body=%s", tc.name, resp.StatusCode, tc.wantStatus, string(body))
			}
		})
	}

	// Expiring key works before expiry, then immediately rejected after clock advances.
	okResp, _ := postMCP(t, fix.server.URL, expiringKey.PlaintextKey, "", pingBody)
	if okResp.StatusCode != http.StatusOK {
		t.Fatalf("expiring key before expiry: status=%d, want 200", okResp.StatusCode)
	}
	fix.advance(6 * time.Minute)
	expResp, expBody := postMCP(t, fix.server.URL, expiringKey.PlaintextKey, "", pingBody)
	if expResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expired key: status=%d want 401 body=%s", expResp.StatusCode, string(expBody))
	}

	// Disallowed Origin rejected with 403 even with valid key.
	validKey := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "origin-test",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})
	raw, _ := json.Marshal(pingBody)
	badOrigReq, _ := http.NewRequest(http.MethodPost, fix.server.URL, bytes.NewReader(raw))
	badOrigReq.Header.Set("Authorization", "Bearer "+validKey.PlaintextKey)
	badOrigReq.Header.Set("Origin", "https://evil.example.net")
	badOrigResp, err := http.DefaultClient.Do(badOrigReq)
	if err != nil {
		t.Fatalf("bad origin Do: %v", err)
	}
	badOrigResp.Body.Close()
	if badOrigResp.StatusCode != http.StatusForbidden {
		t.Fatalf("disallowed Origin: status=%d, want 403", badOrigResp.StatusCode)
	}

	// Unsupported HTTP method -> 405 Method Not Allowed.
	putReq, _ := http.NewRequest(http.MethodPut, fix.server.URL, nil)
	putResp, err := http.DefaultClient.Do(putReq)
	if err != nil {
		t.Fatalf("PUT Do: %v", err)
	}
	putResp.Body.Close()
	if putResp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("PUT status=%d, want 405", putResp.StatusCode)
	}

	// Even if RequireMCPKey is toggled to false in vault, remote HTTP MUST NEVER allow anonymous requests.
	if _, err := agentauth.UpdatePolicy(fix.vaultDir, fix.pass, agentauth.AgentAccessPolicy{RequireMCPKey: false}, fix.clock().UTC()); err != nil {
		t.Fatalf("UpdatePolicy: %v", err)
	}
	anonResp, _ := postMCP(t, fix.server.URL, "", "", pingBody)
	if anonResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous HTTP request must always be 401, got %d", anonResp.StatusCode)
	}

	// Tampered verification index -> 403 Forbidden.
	idxPath := filepath.Join(fix.vaultDir, agentauth.IndexFileName)
	rawIdx, err := os.ReadFile(idxPath)
	if err != nil {
		t.Fatal(err)
	}
	tampered := strings.Replace(string(rawIdx), `"kill_switch": false`, `"kill_switch": true`, 1)
	if err := os.WriteFile(idxPath, []byte(tampered), 0o600); err != nil {
		t.Fatal(err)
	}
	tamperResp, tamperBody := postMCP(t, fix.server.URL, validKey.PlaintextKey, "", pingBody)
	if tamperResp.StatusCode != http.StatusForbidden {
		t.Fatalf("tampered index: status=%d want 403 body=%s", tamperResp.StatusCode, string(tamperBody))
	}
}

func TestHTTPTransportKillSwitchMidSessionImmediateBlock(t *testing.T) {
	fix := newHTTPTestFixture(t, nil)
	key := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "live-agent",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R", "D"},
	})

	initResp, _ := postMCP(t, fix.server.URL, key.PlaintextKey, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params":  map[string]any{"protocolVersion": LatestProtocolVersion},
	})
	if initResp.StatusCode != http.StatusOK {
		t.Fatalf("initialize failed: %d", initResp.StatusCode)
	}
	sessionID := initResp.Header.Get(HeaderMCPSessionID)

	ping := map[string]any{"jsonrpc": "2.0", "id": 2, "method": "ping"}
	r1, _ := postMCP(t, fix.server.URL, key.PlaintextKey, sessionID, ping)
	if r1.StatusCode != http.StatusOK {
		t.Fatalf("pre-killswitch ping status=%d, want 200", r1.StatusCode)
	}

	// Flip Kill Switch ON mid-session -> very next POST immediately blocked with 403!
	if _, err := agentauth.UpdatePolicy(fix.vaultDir, fix.pass, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		KillSwitch:    true,
	}, fix.clock().UTC()); err != nil {
		t.Fatalf("UpdatePolicy(KillSwitch=true): %v", err)
	}

	r2, b2 := postMCP(t, fix.server.URL, key.PlaintextKey, sessionID, ping)
	if r2.StatusCode != http.StatusForbidden {
		t.Fatalf("mid-session POST under KillSwitch: status=%d want 403 body=%s", r2.StatusCode, string(b2))
	}

	// GET and DELETE under KillSwitch are also blocked immediately with 403.
	for _, method := range []string{http.MethodGet, http.MethodDelete} {
		req, _ := http.NewRequest(method, fix.server.URL, nil)
		req.Header.Set("Authorization", "Bearer "+key.PlaintextKey)
		req.Header.Set(HeaderMCPSessionID, sessionID)
		req.Header.Set("Accept", "text/event-stream")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s Do: %v", method, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s under KillSwitch: status=%d want 403", method, resp.StatusCode)
		}
	}

	// Flip Kill Switch OFF -> session resumes cleanly.
	if _, err := agentauth.UpdatePolicy(fix.vaultDir, fix.pass, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		KillSwitch:    false,
	}, fix.clock().UTC()); err != nil {
		t.Fatalf("UpdatePolicy(KillSwitch=false): %v", err)
	}
	r3, _ := postMCP(t, fix.server.URL, key.PlaintextKey, sessionID, ping)
	if r3.StatusCode != http.StatusOK {
		t.Fatalf("post-recovery ping status=%d, want 200", r3.StatusCode)
	}
}

func TestRemoteScopedCLevelApprovalFlowAndExecuteApprovedTool(t *testing.T) {
	t.Run("without_approval_handler_returns_confirmation_required", func(t *testing.T) {
		fix := newHTTPTestFixture(t, nil)
		key := fix.createKey(t, agentauth.CreateKeyRequest{
			Name:    "c-capable-no-handler",
			Channel: agentauth.ChannelMCP,
			Scopes:  []string{"R", "D", "C"},
		})

		entry, err := fix.app.RecordEntry(context.Background(), app.WriteRequest{
			IdempotencyKey: "c-no-handler-entry",
			OccurredAt:     "2026-12-17T09:00:00+08:00",
			AmountMinor:    9900,
			Currency:       "CNY",
			Direction:      "expense",
		})
		if err != nil {
			t.Fatalf("RecordEntry: %v", err)
		}

		resp, body := postMCP(t, fix.server.URL, key.PlaintextKey, "", map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"method":  "tools/call",
			"params": map[string]any{
				"name": ToolLedgerConfirm,
				"arguments": map[string]any{
					"draft_id":          entry.EntryID,
					"expected_revision": entry.Revision,
				},
			},
		})
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status=%d body=%s", resp.StatusCode, string(body))
		}
		ctr, env := decodeHTTPCallToolEnvelope(t, decodeHTTPJSONRPC(t, body))
		if !ctr.IsError || env.Error == nil || env.Error.Code != app.CodeConfirmationRequired {
			t.Fatalf("want YUNSHU_CONFIRMATION_REQUIRED without ApprovalHandler, got ctr=%+v env=%+v", ctr, env)
		}

		// Verify DB entry remained pending.
		snap, err := fix.app.GetEntry(context.Background(), entry.EntryID)
		if err != nil || snap.Status != "pending" {
			t.Fatalf("entry must stay pending, got snap=%+v err=%v", snap, err)
		}
	})

	t.Run("with_approval_handler_queues_pending_and_host_executes_approved", func(t *testing.T) {
		var captured []PendingApprovalInput
		handler := ApprovalHandlerFunc(func(_ context.Context, input PendingApprovalInput) (PendingApprovalResult, error) {
			captured = append(captured, input)
			return PendingApprovalResult{
				ApprovalID: "apr_001",
				ExpiresAt:  "2026-12-17T10:15:00+08:00",
				PollURL:    "/v1/approvals/apr_001",
			}, nil
		})
		fix := newHTTPTestFixture(t, func(cfg *HTTPHandlerConfig) {
			cfg.ApprovalHandler = handler
		})
		key := fix.createKey(t, agentauth.CreateKeyRequest{
			Name:    "c-capable-remote",
			Channel: agentauth.ChannelMCP,
			Scopes:  []string{"R", "D", "C"},
		})

		entry, err := fix.app.RecordEntry(context.Background(), app.WriteRequest{
			IdempotencyKey: "c-with-handler-entry",
			OccurredAt:     "2026-12-17T09:10:00+08:00",
			AmountMinor:    12800,
			Currency:       "CNY",
			Direction:      "expense",
		})
		if err != nil {
			t.Fatalf("RecordEntry: %v", err)
		}

		// 1. Agent calls yunshu.ledger.confirm without confirmation_token -> YUNSHU_APPROVAL_PENDING
		resp, body := postMCP(t, fix.server.URL, key.PlaintextKey, "", map[string]any{
			"jsonrpc": "2.0",
			"id":      10,
			"method":  "tools/call",
			"params": map[string]any{
				"name": ToolLedgerConfirm,
				"arguments": map[string]any{
					"draft_id":          entry.EntryID,
					"expected_revision": entry.Revision,
					"reason":            "请主人确认午餐报销",
				},
			},
		})
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status=%d body=%s", resp.StatusCode, string(body))
		}
		ctr, env := decodeHTTPCallToolEnvelope(t, decodeHTTPJSONRPC(t, body))
		if ctr.IsError {
			t.Fatalf("awaiting_approval should not set isError=true: %+v", ctr)
		}
		if env.State != StateAwaitingApproval || env.Error == nil || env.Error.Code != CodeApprovalPending {
			t.Fatalf("expected state=awaiting_approval & code=YUNSHU_APPROVAL_PENDING, got %+v", env)
		}
		if env.Error.Details["approval_id"] != "apr_001" || env.Error.Details["poll_url"] != "/v1/approvals/apr_001" || env.Error.Details["expires_at"] == "" {
			t.Fatalf("missing approval details: %+v", env.Error.Details)
		}
		rawData, _ := json.Marshal(env.Data)
		var pendingData ApprovalPendingData
		if err := json.Unmarshal(rawData, &pendingData); err != nil {
			t.Fatalf("unmarshal ApprovalPendingData: %v", err)
		}
		if pendingData.ApprovalID != "apr_001" || pendingData.State != StateAwaitingApproval || pendingData.PollURL != "/v1/approvals/apr_001" {
			t.Fatalf("unexpected ApprovalPendingData: %+v", pendingData)
		}

		// Verify captured PendingApprovalInput metadata & security invariants.
		if len(captured) != 1 {
			t.Fatalf("expected 1 CreatePendingApproval call, got %d", len(captured))
		}
		in := captured[0]
		if in.ToolName != ToolLedgerConfirm || in.Action != app.ActionConfirmLedger || in.TargetID != entry.EntryID || in.ExpectedRevision != 1 {
			t.Fatalf("unexpected PendingApprovalInput: %+v", in)
		}
		if in.AgentKeyID != key.Key.KeyID || in.AgentName != "c-capable-remote" || in.NetworkZone != "loopback" || !strings.HasPrefix(in.SummaryHash, "sha256:") {
			t.Fatalf("unexpected attribution/hash in PendingApprovalInput: %+v", in)
		}
		if strings.Contains(string(in.ArgumentsJSON), "confirmation_token") {
			t.Fatalf("stored approval arguments must not contain confirmation_token: %s", string(in.ArgumentsJSON))
		}

		// Verify ZERO DB mutation and ZERO self-issued confirmation tokens!
		snap, err := fix.app.GetEntry(context.Background(), entry.EntryID)
		if err != nil || snap.Status != "pending" || snap.Revision != 1 {
			t.Fatalf("entry must remain pending after queuing approval, got %+v (err=%v)", snap, err)
		}
		var tokCount int
		_ = fix.store.WithReadTx(context.Background(), func(tx *sql.Tx) error {
			var exists bool
			if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='app_confirmation_tokens')`).Scan(&exists); err != nil || !exists {
				return err
			}
			return tx.QueryRow(`SELECT count(*) FROM app_confirmation_tokens`).Scan(&tokCount)
		})
		if tokCount != 0 {
			t.Fatalf("remote MCP must NEVER self-issue confirmation tokens, found %d", tokCount)
		}

		// 2. Host Owner stamps approval -> mints single-use token (Entrypoint="ui", ActorType="user")
		// and executes via ExecuteApprovedTool.
		tok, err := fix.app.IssueConfirmationToken(context.Background(), app.ConfirmationTokenRequest{
			Action:           in.Action,
			TargetID:         in.TargetID,
			ExpectedRevision: in.ExpectedRevision,
			ActorType:        "user",
			ActorID:          "owner-desktop",
			Entrypoint:       "ui",
		})
		if err != nil {
			t.Fatalf("IssueConfirmationToken(ui): %v", err)
		}

		approvalSrv, err := fix.handler.ServerForApproval(context.Background())
		if err != nil {
			t.Fatalf("ServerForApproval: %v", err)
		}
		execPolicy := Policy{
			Role:          "agent",
			AllowedLevels: map[string]bool{"R": true, "D": true, "C": true},
			TransportMode: TransportModeRemoteScoped,
			ActorID:       key.Key.Name,
			KeyID:         key.Key.KeyID,
		}

		// Guard checks on ExecuteApprovedTool: empty token, non-C tool, downgraded R-only policy.
		if _, err := approvalSrv.ExecuteApprovedTool(context.Background(), in.ToolName, in.ArgumentsJSON, "", execPolicy); app.ErrorCode(err) != app.CodeConfirmationRequired {
			t.Fatalf("empty token must fail with YUNSHU_CONFIRMATION_REQUIRED, got %v", err)
		}
		if _, err := approvalSrv.ExecuteApprovedTool(context.Background(), ToolLedgerDraft, in.ArgumentsJSON, tok.Token, execPolicy); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("non-C tool must fail with YUNSHU_INVALID_ARGUMENT, got %v", err)
		}
		rOnlyPolicy := execPolicy
		rOnlyPolicy.AllowedLevels = map[string]bool{"R": true}
		if _, err := approvalSrv.ExecuteApprovedTool(context.Background(), in.ToolName, in.ArgumentsJSON, tok.Token, rOnlyPolicy); app.ErrorCode(err) != app.CodePermissionDenied {
			t.Fatalf("R-only policy must fail ExecuteApprovedTool with YUNSHU_PERMISSION_DENIED, got %v", err)
		}

		// Legitimate execution succeeds atomically and confirms the entry.
		execRes, err := approvalSrv.ExecuteApprovedTool(context.Background(), in.ToolName, in.ArgumentsJSON, tok.Token, execPolicy)
		if err != nil || execRes.IsError {
			t.Fatalf("ExecuteApprovedTool failed: err=%v res=%+v", err, execRes)
		}
		confirmedSnap, err := fix.app.GetEntry(context.Background(), entry.EntryID)
		if err != nil || confirmedSnap.Status != "confirmed" || confirmedSnap.Revision != 2 {
			t.Fatalf("entry must be confirmed rev=2 after ExecuteApprovedTool, got %+v (err=%v)", confirmedSnap, err)
		}

		// Replay of the same confirmation_token fails with YUNSHU_AUTH_INVALID_TOKEN.
		if _, err := approvalSrv.ExecuteApprovedTool(context.Background(), in.ToolName, in.ArgumentsJSON, tok.Token, execPolicy); app.ErrorCode(err) != app.CodeAuthInvalidToken {
			t.Fatalf("replayed token must fail with YUNSHU_AUTH_INVALID_TOKEN, got %v", err)
		}
	})

	t.Run("v20_finance_tool_async_approval_and_execute", func(t *testing.T) {
		var lastInput PendingApprovalInput
		fix := newHTTPTestFixture(t, func(cfg *HTTPHandlerConfig) {
			cfg.ApprovalHandler = ApprovalHandlerFunc(func(_ context.Context, input PendingApprovalInput) (PendingApprovalResult, error) {
				lastInput = input
				return PendingApprovalResult{
					ApprovalID: "apr_fin_1",
					ExpiresAt:  "2026-12-17T10:15:00+08:00",
					PollURL:    "/v1/approvals/apr_fin_1",
				}, nil
			})
		})
		key := fix.createKey(t, agentauth.CreateKeyRequest{
			Name:    "c-finance",
			Channel: agentauth.ChannelMCP,
			Scopes:  []string{"R", "D", "C"},
		})

		ctx := context.Background()
		fromAcct, err := fix.app.CreateUnifiedAccount(ctx, app.UnifiedAccountCreateRequest{
			Kind:                "cash_account",
			AccountWriteRequest: app.AccountWriteRequest{Name: "现金A", IdempotencyKey: "fin-acct-a"},
		})
		if err != nil {
			t.Fatal(err)
		}
		toAcct, err := fix.app.CreateUnifiedAccount(ctx, app.UnifiedAccountCreateRequest{
			Kind:                "cash_account",
			AccountWriteRequest: app.AccountWriteRequest{Name: "现金B", IdempotencyKey: "fin-acct-b"},
		})
		if err != nil {
			t.Fatal(err)
		}

		transferReq := app.TransferCreateRequest{
			FromAccountID:  fromAcct.AccountID,
			ToAccountID:    toAcct.AccountID,
			IdempotencyKey: "fin-xfer-1",
			AmountMinor:    5000,
			Currency:       "CNY",
			BusinessDate:   "2026-12-17",
		}
		resp, body := postMCP(t, fix.server.URL, key.PlaintextKey, "", map[string]any{
			"jsonrpc": "2.0",
			"id":      20,
			"method":  "tools/call",
			"params": map[string]any{
				"name":      ToolAccountsTransfer,
				"arguments": map[string]any{"request": transferReq},
			},
		})
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status=%d body=%s", resp.StatusCode, string(body))
		}
		_, env := decodeHTTPCallToolEnvelope(t, decodeHTTPJSONRPC(t, body))
		if env.State != StateAwaitingApproval || env.Error == nil || env.Error.Code != CodeApprovalPending {
			t.Fatalf("expected awaiting_approval for v20 transfer, got %+v", env)
		}
		if lastInput.Action != ToolAccountsTransfer || lastInput.ExpectedRevision != 1 {
			t.Fatalf("unexpected v20 PendingApprovalInput: %+v", lastInput)
		}

		// Host Owner issues finance approval via local CLI actor and executes atomically.
		localApp := app.New(fix.store, app.WithClock(fix.clock), app.WithConfig(app.Config{
			DefaultEntrypoint: "cli", DefaultActorType: "user", DefaultActorID: "owner",
		}))
		reqObj, err := FinanceRequest(lastInput.Action, json.RawMessage(lastInput.TargetID))
		if err != nil {
			t.Fatalf("FinanceRequest: %v", err)
		}
		finTok, err := localApp.IssueFinanceApproval(ctx, reqObj)
		if err != nil {
			t.Fatalf("IssueFinanceApproval: %v", err)
		}
		approvalSrv, err := fix.handler.ServerForApproval(ctx)
		if err != nil {
			t.Fatal(err)
		}
		execRes, err := approvalSrv.ExecuteApprovedTool(ctx, lastInput.ToolName, lastInput.ArgumentsJSON, finTok.Token, Policy{
			Role: "agent", AllowedLevels: map[string]bool{"R": true, "D": true, "C": true},
			TransportMode: TransportModeRemoteScoped, ActorID: key.Key.Name, KeyID: key.Key.KeyID,
		})
		if err != nil || execRes.IsError {
			t.Fatalf("ExecuteApprovedTool(transfer) failed: err=%v res=%+v", err, execRes)
		}
	})

	t.Run("out_of_scope_account_cannot_queue_approval", func(t *testing.T) {
		var called atomic.Int32
		fix := newHTTPTestFixture(t, func(cfg *HTTPHandlerConfig) {
			cfg.ApprovalHandler = ApprovalHandlerFunc(func(_ context.Context, _ PendingApprovalInput) (PendingApprovalResult, error) {
				called.Add(1)
				return PendingApprovalResult{ApprovalID: "apr_should_not_exist"}, nil
			})
		})
		ctx := context.Background()
		acctA, err := fix.app.CreateUnifiedAccount(ctx, app.UnifiedAccountCreateRequest{
			Kind:                "cash_account",
			AccountWriteRequest: app.AccountWriteRequest{Name: "允许账户A", IdempotencyKey: "scope-acct-a"},
		})
		if err != nil {
			t.Fatal(err)
		}
		acctB, err := fix.app.CreateUnifiedAccount(ctx, app.UnifiedAccountCreateRequest{
			Kind:                "cash_account",
			AccountWriteRequest: app.AccountWriteRequest{Name: "越权账户B", IdempotencyKey: "scope-acct-b"},
		})
		if err != nil {
			t.Fatal(err)
		}
		scopedKey := fix.createKey(t, agentauth.CreateKeyRequest{
			Name:       "acct-a-only",
			Channel:    agentauth.ChannelMCP,
			Scopes:     []string{"R", "D", "C"},
			AccountIDs: []string{acctA.AccountID},
		})

		entry, err := fix.app.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "other-acct-entry",
			OccurredAt:     "2026-12-17T09:15:00+08:00",
			AmountMinor:    3000,
			Currency:       "CNY",
			Direction:      "expense",
			AccountID:      acctB.AccountID,
		})
		if err != nil {
			t.Fatal(err)
		}

		_, body := postMCP(t, fix.server.URL, scopedKey.PlaintextKey, "", map[string]any{
			"jsonrpc": "2.0",
			"id":      30,
			"method":  "tools/call",
			"params": map[string]any{
				"name":      ToolLedgerConfirm,
				"arguments": map[string]any{"draft_id": entry.EntryID, "expected_revision": 1},
			},
		})
		ctr, env := decodeHTTPCallToolEnvelope(t, decodeHTTPJSONRPC(t, body))
		if !ctr.IsError || env.Error == nil || env.Error.Code != app.CodePermissionDenied {
			t.Fatalf("out-of-scope account must return YUNSHU_PERMISSION_DENIED, got ctr=%+v env=%+v", ctr, env)
		}
		if called.Load() != 0 {
			t.Fatalf("ApprovalHandler must not be invoked for out-of-scope account (called=%d)", called.Load())
		}
	})

	t.Run("async_approval_flag_routes_to_handler_and_never_executes_directly", func(t *testing.T) {
		var called atomic.Int32
		fix := newHTTPTestFixture(t, func(cfg *HTTPHandlerConfig) {
			cfg.ApprovalHandler = ApprovalHandlerFunc(func(_ context.Context, input PendingApprovalInput) (PendingApprovalResult, error) {
				called.Add(1)
				if strings.Contains(string(input.ArgumentsJSON), "async_approval") || strings.Contains(string(input.ArgumentsJSON), "confirmation_token") {
					t.Errorf("sanitized approval args leaked control fields: %s", string(input.ArgumentsJSON))
				}
				return PendingApprovalResult{
					ApprovalID: "apr_async_flag",
					ExpiresAt:  "2026-12-17T10:15:00+08:00",
					PollURL:    "/v1/approvals/apr_async_flag",
				}, nil
			})
		})
		key := fix.createKey(t, agentauth.CreateKeyRequest{
			Name:    "c-async-flag",
			Channel: agentauth.ChannelMCP,
			Scopes:  []string{"R", "D", "C"},
		})
		entry, err := fix.app.RecordEntry(context.Background(), app.WriteRequest{
			IdempotencyKey: "async-flag-entry",
			OccurredAt:     "2026-12-17T09:20:00+08:00",
			AmountMinor:    2200,
			Currency:       "CNY",
			Direction:      "expense",
		})
		if err != nil {
			t.Fatal(err)
		}

		_, body := postMCP(t, fix.server.URL, key.PlaintextKey, "", map[string]any{
			"jsonrpc": "2.0",
			"id":      31,
			"method":  "tools/call",
			"params": map[string]any{
				"name": ToolLedgerConfirm,
				"arguments": map[string]any{
					"draft_id":          entry.EntryID,
					"expected_revision": 1,
					"async_approval":    true,
				},
			},
		})
		ctr, env := decodeHTTPCallToolEnvelope(t, decodeHTTPJSONRPC(t, body))
		if ctr.IsError || env.State != StateAwaitingApproval || env.Error == nil || env.Error.Code != CodeApprovalPending {
			t.Fatalf("async_approval=true expected awaiting_approval, got ctr=%+v env=%+v", ctr, env)
		}
		if called.Load() != 1 {
			t.Fatalf("expected ApprovalHandler called once, got %d", called.Load())
		}
	})

	t.Run("legacy_remote_mode_remains_strictly_r_only", func(t *testing.T) {
		var called atomic.Int32
		fix := newHTTPTestFixture(t, func(cfg *HTTPHandlerConfig) {
			cfg.BasePolicy.TransportMode = TransportModeRemote
			cfg.ApprovalHandler = ApprovalHandlerFunc(func(_ context.Context, _ PendingApprovalInput) (PendingApprovalResult, error) {
				called.Add(1)
				return PendingApprovalResult{ApprovalID: "apr_never"}, nil
			})
		})
		key := fix.createKey(t, agentauth.CreateKeyRequest{
			Name:    "legacy-remote-key",
			Channel: agentauth.ChannelMCP,
			Scopes:  []string{"R", "D", "C"},
		})

		for _, tc := range []struct {
			tool string
			args map[string]any
		}{
			{ToolLedgerDraft, map[string]any{"idempotency_key": "r-only", "occurred_at": "2026-12-17T09:00:00+08:00", "currency": "CNY", "amount_minor": 100, "direction": "expense"}},
			{ToolLedgerConfirm, map[string]any{"draft_id": "led_1", "expected_revision": 1}},
		} {
			_, body := postMCP(t, fix.server.URL, key.PlaintextKey, "", map[string]any{
				"jsonrpc": "2.0",
				"id":      tc.tool,
				"method":  "tools/call",
				"params":  map[string]any{"name": tc.tool, "arguments": tc.args},
			})
			ctr, env := decodeHTTPCallToolEnvelope(t, decodeHTTPJSONRPC(t, body))
			if !ctr.IsError || env.Error == nil || env.Error.Code != app.CodePermissionDenied {
				t.Fatalf("legacy remote mode must deny %s with YUNSHU_PERMISSION_DENIED, got %+v", tc.tool, env)
			}
		}
		if called.Load() != 0 {
			t.Fatalf("legacy remote mode must never invoke ApprovalHandler, called=%d", called.Load())
		}
	})
}

func TestHTTPTransportBodySizeLimit413(t *testing.T) {
	fix := newHTTPTestFixture(t, nil)
	key := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "size-limit-agent",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})

	oversized := bytes.Repeat([]byte("a"), MaxMessageBytes+128)

	// 1. Known Content-Length > 4 MiB -> 413
	resp, body := postMCP(t, fix.server.URL, key.PlaintextKey, "", oversized)
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body with Content-Length: status=%d want 413 body=%s", resp.StatusCode, string(body))
	}

	// 2. Chunked transfer encoding (ContentLength == -1) > 4 MiB -> 413
	pr, pw := io.Pipe()
	go func() {
		_, _ = pw.Write(oversized)
		_ = pw.Close()
	}()
	req, err := http.NewRequest(http.MethodPost, fix.server.URL, pr)
	if err != nil {
		t.Fatal(err)
	}
	req.ContentLength = -1
	req.Header.Set("Authorization", "Bearer "+key.PlaintextKey)
	req.Header.Set("Content-Type", "application/json")
	chunkResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("chunked oversized POST: %v", err)
	}
	chunkResp.Body.Close()
	if chunkResp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("chunked oversized body: status=%d want 413", chunkResp.StatusCode)
	}
}

func TestHTTPTransportPolicyEvaluatorHookAndNetworkZones(t *testing.T) {
	var mode atomic.Int32 // 0=allow, 1=quota(429), 2=network(403)
	var seenZone atomic.Value
	fix := newHTTPTestFixture(t, func(cfg *HTTPHandlerConfig) {
		cfg.PolicyEvaluator = PolicyEvaluatorFunc(func(_ context.Context, input AuthEvaluationInput) error {
			seenZone.Store(input.NetworkZone)
			switch mode.Load() {
			case 1:
				return &PolicyDecisionError{
					StatusCode: http.StatusTooManyRequests,
					Code:       CodeQuotaExceeded,
					Message:    "daily quota exceeded",
					Retryable:  true,
				}
			case 2:
				return &PolicyDecisionError{
					StatusCode: http.StatusForbidden,
					Code:       CodeNetworkPolicyDenied,
					Message:    "network zone denied",
				}
			default:
				return nil
			}
		})
	})
	key := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "sentinel-agent",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})
	ping := map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"}

	// Allow
	r0, _ := postMCP(t, fix.server.URL, key.PlaintextKey, "", ping)
	if r0.StatusCode != http.StatusOK || seenZone.Load() != "loopback" {
		t.Fatalf("allow mode: status=%d zone=%v", r0.StatusCode, seenZone.Load())
	}

	// Quota exceeded -> 429 YUNSHU_QUOTA_EXCEEDED
	mode.Store(1)
	r1, b1 := postMCP(t, fix.server.URL, key.PlaintextKey, "", ping)
	if r1.StatusCode != http.StatusTooManyRequests || !strings.Contains(string(b1), CodeQuotaExceeded) {
		t.Fatalf("quota mode: status=%d body=%s", r1.StatusCode, string(b1))
	}

	// Network policy denied -> 403 YUNSHU_NETWORK_POLICY_DENIED
	mode.Store(2)
	r2, b2 := postMCP(t, fix.server.URL, key.PlaintextKey, "", ping)
	if r2.StatusCode != http.StatusForbidden || !strings.Contains(string(b2), CodeNetworkPolicyDenied) {
		t.Fatalf("network mode: status=%d body=%s", r2.StatusCode, string(b2))
	}

	// Verify ClassifyNetworkZone across all network classes.
	zoneCases := map[string]string{
		"127.0.0.1":          "loopback",
		"::1":                "loopback",
		"192.168.1.42":       "lan",
		"10.0.0.9":           "lan",
		"100.64.12.34":       "tailscale",
		"fd7a:115c:a1e0::42": "tailscale",
		"8.8.8.8":            "public",
		"invalid-ip":         "public",
	}
	for ip, want := range zoneCases {
		if got := ClassifyNetworkZone(ip); got != want {
			t.Fatalf("ClassifyNetworkZone(%q) = %q, want %q", ip, got, want)
		}
	}
}

func TestHTTPTransportSSEAndDeleteSessionLifecycle(t *testing.T) {
	fix := newHTTPTestFixture(t, nil)
	keyA := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "agent-a",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})
	keyB := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "agent-b",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})

	// Missing Mcp-Session-Id on GET / DELETE -> 400.
	for _, method := range []string{http.MethodGet, http.MethodDelete} {
		req, _ := http.NewRequest(method, fix.server.URL, nil)
		req.Header.Set("Authorization", "Bearer "+keyA.PlaintextKey)
		req.Header.Set("Accept", "text/event-stream")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("%s without session header: status=%d want 400", method, resp.StatusCode)
		}
	}

	// Initialize session for keyA.
	initResp, _ := postMCP(t, fix.server.URL, keyA.PlaintextKey, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params":  map[string]any{"protocolVersion": LatestProtocolVersion},
	})
	sessionID := initResp.Header.Get(HeaderMCPSessionID)
	if sessionID == "" {
		t.Fatal("missing session id")
	}

	// Cross-key session hijack attempt (keyB using keyA's Mcp-Session-Id) -> 403 on POST, GET, DELETE.
	hijackPost, _ := postMCP(t, fix.server.URL, keyB.PlaintextKey, sessionID, map[string]any{
		"jsonrpc": "2.0", "id": 2, "method": "ping",
	})
	if hijackPost.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-key POST hijack: status=%d want 403", hijackPost.StatusCode)
	}
	for _, method := range []string{http.MethodGet, http.MethodDelete} {
		req, _ := http.NewRequest(method, fix.server.URL, nil)
		req.Header.Set("Authorization", "Bearer "+keyB.PlaintextKey)
		req.Header.Set(HeaderMCPSessionID, sessionID)
		req.Header.Set("Accept", "text/event-stream")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("cross-key %s hijack: status=%d want 403", method, resp.StatusCode)
		}
	}

	// Open authenticated SSE stream on GET /v1/mcp.
	sseCtx, sseCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer sseCancel()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, fix.server.URL, nil)
	sseReq.Header.Set("Authorization", "Bearer "+keyA.PlaintextKey)
	sseReq.Header.Set(HeaderMCPSessionID, sessionID)
	sseReq.Header.Set("Accept", "text/event-stream")
	sseResp, err := http.DefaultClient.Do(sseReq)
	if err != nil {
		t.Fatalf("GET SSE: %v", err)
	}
	defer sseResp.Body.Close()
	if sseResp.StatusCode != http.StatusOK || !strings.HasPrefix(sseResp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("SSE status=%d content-type=%q", sseResp.StatusCode, sseResp.Header.Get("Content-Type"))
	}

	linesCh := make(chan string, 32)
	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		sc := bufio.NewScanner(sseResp.Body)
		for sc.Scan() {
			linesCh <- sc.Text()
		}
	}()

	waitLine := func(substr string) {
		t.Helper()
		deadline := time.After(2 * time.Second)
		for {
			select {
			case line := <-linesCh:
				if strings.Contains(line, substr) {
					return
				}
			case <-deadline:
				t.Fatalf("timed out waiting for SSE line containing %q", substr)
			}
		}
	}

	waitLine(": connected")

	// Publish notification to session -> received on SSE stream.
	if ok := fix.handler.PublishSessionNotification(sessionID, map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/approval_decided",
		"params":  map[string]any{"approval_id": "apr_999", "state": "executed"},
	}); !ok {
		t.Fatal("PublishSessionNotification returned false")
	}
	waitLine(`"approval_id":"apr_999"`)
	waitLine(": keepalive")

	// DELETE /v1/mcp terminates the session cleanly (204) and closes the open SSE stream!
	delReq, _ := http.NewRequest(http.MethodDelete, fix.server.URL, nil)
	delReq.Header.Set("Authorization", "Bearer "+keyA.PlaintextKey)
	delReq.Header.Set(HeaderMCPSessionID, sessionID)
	delResp, err := http.DefaultClient.Do(delReq)
	if err != nil {
		t.Fatal(err)
	}
	delResp.Body.Close()
	if delResp.StatusCode != http.StatusNoContent {
		t.Fatalf("DELETE session status=%d, want 204", delResp.StatusCode)
	}

	select {
	case <-doneCh:
	case <-time.After(2 * time.Second):
		t.Fatal("SSE stream did not close cleanly after DELETE session")
	}

	// Using deleted session returns 404 Not Found.
	postAfterDel, _ := postMCP(t, fix.server.URL, keyA.PlaintextKey, sessionID, map[string]any{
		"jsonrpc": "2.0", "id": 3, "method": "ping",
	})
	if postAfterDel.StatusCode != http.StatusNotFound {
		t.Fatalf("POST after DELETE session: status=%d want 404", postAfterDel.StatusCode)
	}
	if fix.handler.ActiveSessionCount() != 0 {
		t.Fatalf("expected 0 active sessions, got %d", fix.handler.ActiveSessionCount())
	}
}

func TestHTTPTransportSSEClosesOnKillSwitchAndClientCancel(t *testing.T) {
	fix := newHTTPTestFixture(t, nil)
	key := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "sse-kill-agent",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})

	initResp, _ := postMCP(t, fix.server.URL, key.PlaintextKey, "", map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "initialize",
		"params": map[string]any{"protocolVersion": LatestProtocolVersion},
	})
	sessionID := initResp.Header.Get(HeaderMCPSessionID)

	// 1. Client context cancel closes SSE cleanly.
	ctx1, cancel1 := context.WithCancel(context.Background())
	req1, _ := http.NewRequestWithContext(ctx1, http.MethodGet, fix.server.URL, nil)
	req1.Header.Set("Authorization", "Bearer "+key.PlaintextKey)
	req1.Header.Set(HeaderMCPSessionID, sessionID)
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatal(err)
	}
	cancel1()
	_, _ = io.Copy(io.Discard, resp1.Body)
	resp1.Body.Close()

	// 2. Kill Switch toggled ON closes an already-open SSE stream on keepalive tick.
	ctx2, cancel2 := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel2()
	req2, _ := http.NewRequestWithContext(ctx2, http.MethodGet, fix.server.URL, nil)
	req2.Header.Set("Authorization", "Bearer "+key.PlaintextKey)
	req2.Header.Set(HeaderMCPSessionID, sessionID)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()

	if _, err := agentauth.UpdatePolicy(fix.vaultDir, fix.pass, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		KillSwitch:    true,
	}, fix.clock().UTC()); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, resp2.Body)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("open SSE stream did not terminate after KillSwitch enabled")
	}
}

func TestHTTPTransportLedgerProviderUnavailable(t *testing.T) {
	fix := newHTTPTestFixture(t, func(cfg *HTTPHandlerConfig) {
		cfg.App = nil
		cfg.Store = nil
		cfg.LedgerProvider = func(context.Context) (*app.App, *store.Store, error) {
			return nil, nil, nil
		}
	})
	key := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "blind-relay-agent",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})
	resp, body := postMCP(t, fix.server.URL, key.PlaintextKey, "", map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "ping",
	})
	if resp.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(body), CodeHostLedgerRequired) {
		t.Fatalf("blind relay mode: status=%d want 503 %s body=%s", resp.StatusCode, CodeHostLedgerRequired, string(body))
	}
}

func TestServerExportsAndNilClockGuard(t *testing.T) {
	if _, err := NewServerWithOptions(nil, DefaultLocalPolicy(), nil, ServerOptions{}); !errors.Is(err, ErrClockRequired) {
		t.Fatalf("NewServerWithOptions(nil clock) = %v, want ErrClockRequired", err)
	}
	if _, err := NewHTTPHandler(HTTPHandlerConfig{}); !errors.Is(err, ErrClockRequired) {
		t.Fatalf("NewHTTPHandler(nil clock) = %v, want ErrClockRequired", err)
	}
	names := AllRegisteredToolNames()
	if len(names) != 68 {
		t.Fatalf("AllRegisteredToolNames() len = %d, want 68", len(names))
	}
	for _, forbidden := range []string{"yunshu.backup.restore", "yunshu.archive.restore"} {
		if slices.Contains(names, forbidden) {
			t.Fatalf("forbidden restore tool %s must never be registered", forbidden)
		}
	}
}

func TestHTTPTransportConcurrentMultiKeyIsolation(t *testing.T) {
	fix := newHTTPTestFixture(t, nil)
	rOnlyKey := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "concurrent-r-only",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R"},
	})
	rdKey := fix.createKey(t, agentauth.CreateKeyRequest{
		Name:    "concurrent-rd",
		Channel: agentauth.ChannelMCP,
		Scopes:  []string{"R", "D"},
	})

	var wg sync.WaitGroup
	errCh := make(chan string, 32)
	for i := 0; i < 8; i++ {
		wg.Add(2)
		go func(idx int) {
			defer wg.Done()
			resp, body := postMCP(t, fix.server.URL, rOnlyKey.PlaintextKey, "", map[string]any{
				"jsonrpc": "2.0",
				"id":      idx,
				"method":  "tools/call",
				"params": map[string]any{
					"name": ToolLedgerDraft,
					"arguments": map[string]any{
						"idempotency_key": "r-only-conc-" + string(rune('a'+idx)),
						"occurred_at":     "2026-12-17T09:00:00+08:00",
						"currency":        "CNY",
						"amount_minor":    100,
						"direction":       "expense",
					},
				},
			})
			if resp.StatusCode != http.StatusOK {
				errCh <- "r-only unexpected HTTP status"
				return
			}
			ctr, env := decodeHTTPCallToolEnvelope(t, decodeHTTPJSONRPC(t, body))
			if !ctr.IsError || env.Error == nil || env.Error.Code != app.CodePermissionDenied {
				errCh <- "r-only draft call was not denied with YUNSHU_PERMISSION_DENIED"
			}
		}(i)

		go func(idx int) {
			defer wg.Done()
			resp, body := postMCP(t, fix.server.URL, rdKey.PlaintextKey, "", map[string]any{
				"jsonrpc": "2.0",
				"id":      100 + idx,
				"method":  "tools/list",
			})
			if resp.StatusCode != http.StatusOK {
				errCh <- "rd tools/list unexpected HTTP status"
				return
			}
			if !strings.Contains(string(body), ToolLedgerDraft) {
				errCh <- "rd key missing ledger.draft in tools/list"
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for msg := range errCh {
		t.Fatal(msg)
	}
}
