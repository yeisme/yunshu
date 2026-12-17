package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/syncclient"
)

func TestRemoteCLIExecZeroSQLiteAnd401AutoRefresh(t *testing.T) {
	h := newRemoteTestHarness(t)

	var execCalls atomic.Int32
	var refreshCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/cli/exec":
			execCalls.Add(1)
			authz := r.Header.Get("Authorization")
			if authz == "Bearer ys_acc_expired" {
				w.WriteHeader(http.StatusUnauthorized)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_AUTH_INVALID", "error": "access token expired"})
				return
			}
			if authz != "Bearer ys_acc_refreshed" {
				w.WriteHeader(http.StatusUnauthorized)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_AUTH_INVALID", "error": "unexpected token " + authz})
				return
			}
			var req cliExecRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if req.Command != "today" || req.Tool != "yunshu.reports.generate" {
				t.Errorf("unexpected exec request: %+v", req)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"request_id": "req_remote_today",
				"state":      "complete",
				"data": map[string]any{
					"report":                  "daily_check",
					"confirmed_expense_minor": 12800,
					"currency":                "CNY",
				},
				"as_of":      "2026-12-17T23:00:00+08:00",
				"timezone":   "Asia/Shanghai",
				"data_scope": "remote.today",
				"formula":    "cli-v1",
				"refs":       []string{},
				"warnings":   []string{},
			})
		case "/v1/vault/refresh":
			refreshCalls.Add(1)
			var req map[string]any
			_ = json.NewDecoder(r.Body).Decode(&req)
			if req["refresh_token"] != "ys_ref_initial" {
				w.WriteHeader(http.StatusUnauthorized)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_AUTH_INVALID", "error": "bad refresh"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"hub_id":             "hub_r1",
				"device_id":          "dev_r1",
				"session_id":         "ses_r2",
				"access_token":       "ys_acc_refreshed",
				"access_expires_at":  "2026-12-18T00:00:00Z",
				"refresh_token":      "ys_ref_rotated",
				"refresh_expires_at": "2027-01-17T00:00:00Z",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	rc := RemoteContext{Name: "prod", HubURL: srv.URL, HubID: "hub_r1", DeviceID: "dev_r1", AuthMethod: "device_approve", UpdatedAt: "2026-12-17T15:00:00Z"}
	if err := saveContextStore(h.ctxFile, ContextStore{Version: 1, Active: "prod", Contexts: map[string]RemoteContext{"prod": rc}}); err != nil {
		t.Fatal(err)
	}
	if err := saveRemoteSessionTokens(h.custody, rc, remoteSessionTokens{
		AccessToken:  "ys_acc_expired",
		RefreshToken: "ys_ref_initial",
	}); err != nil {
		t.Fatal(err)
	}

	// Poison AppFactory to guarantee ZERO local SQLite file is opened in remote mode!
	var stdout, stderr bytes.Buffer
	code := runYunshu(context.Background(), []string{"today", "--json"}, cli.Options{
		Stdout: &stdout,
		Stderr: &stderr,
		Clock:  h.clock,
		AppFactory: func(dbPath string, clock func() time.Time) (*app.App, func() error, error) {
			t.Fatalf("local SQLite MUST NOT be opened in remote mode (dbPath=%s)", dbPath)
			return nil, nil, nil
		},
	})
	if code != cli.ExitOK {
		t.Fatalf("remote today failed: code=%d out=%s err=%s", code, stdout.String(), stderr.String())
	}
	if refreshCalls.Load() != 1 || execCalls.Load() != 2 {
		t.Fatalf("expected 1 refresh + 2 exec calls (401 then retry), got refresh=%d exec=%d", refreshCalls.Load(), execCalls.Load())
	}
	if !strings.Contains(stdout.String(), `"confirmed_expense_minor":12800`) {
		t.Fatalf("unexpected remote output: %s", stdout.String())
	}

	// Verify rotated tokens were persisted back to TokenCustody!
	updatedToks, err := loadRemoteSessionTokens(h.custody, rc)
	if err != nil || updatedToks.AccessToken != "ys_acc_refreshed" || updatedToks.RefreshToken != "ys_ref_rotated" {
		t.Fatalf("expected rotated tokens saved to custody, got err=%v toks=%+v", err, updatedToks)
	}

	// Verify explicit --db overrides active remote context and stays local!
	localDB := filepath.Join(t.TempDir(), "force_local.db")
	code, localOut, localErr := h.runStrictNoLocalDB(t, context.Background(), "--db", localDB, "today", "--json")
	if code != cli.ExitOK || strings.Contains(localOut, `"remote.today"`) {
		t.Fatalf("explicit --db must run locally: code=%d out=%s err=%s", code, localOut, localErr)
	}
}

func TestRemoteCLIExecCLevelApprovalPendingAndWait(t *testing.T) {
	h := newRemoteTestHarness(t)

	var pollAttempts atomic.Int32
	var terminalState atomic.Value
	terminalState.Store("executed")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") != "Bearer ys_cli_test_agent_token" {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_AUTH_INVALID", "error": "unauthorized"})
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/cli/exec":
			var req cliExecRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			if req.Tool != "yunshu.ledger.confirm" {
				t.Errorf("expected yunshu.ledger.confirm, got %+v", req)
			}
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"request_id": "req_ap_1",
				"state":      "awaiting_approval",
				"data": map[string]any{
					"approval_id":       "apr_001",
					"state":             "awaiting_approval",
					"action":            "ledger.confirm",
					"tool_name":         "yunshu.ledger.confirm",
					"target_id":         "led_123",
					"expected_revision": 2,
					"expires_at":        time.Now().Add(10 * time.Minute).UTC().Format(time.RFC3339),
					"poll_url":          "/v1/approvals/apr_001",
					"instructions":      "请在云枢桌面端核对并落印批准",
				},
				"error": map[string]any{
					"code":      "YUNSHU_APPROVAL_PENDING",
					"message":   "等待主人落印审批",
					"retryable": true,
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/approvals/apr_001":
			if r.URL.Query().Get("wait") != "25s" {
				t.Errorf("expected ?wait=25s query param, got %q", r.URL.RawQuery)
			}
			n := pollAttempts.Add(1)
			if n == 1 {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"approval_id": "apr_001",
					"action":      "ledger.confirm",
					"state":       "pending",
					"expires_at":  time.Now().Add(10 * time.Minute).UTC().Format(time.RFC3339),
				})
				return
			}
			st := terminalState.Load().(string)
			resp := map[string]any{
				"approval_id": "apr_001",
				"action":      "ledger.confirm",
				"state":       st,
				"decided_at":  "2026-12-17T23:01:00+08:00",
			}
			if st == "executed" {
				resp["audit_id"] = "aud_confirm_999"
				resp["receipt"] = map[string]any{"entry_id": "led_123", "status": "confirmed"}
			}
			_ = json.NewEncoder(w).Encode(resp)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	t.Setenv("YUNSHU_CLI_TOKEN", "ys_cli_test_agent_token")

	// 1. Without --wait: prints clear human instructions and exits 0.
	code, out, errOut := h.runStrictNoLocalDB(t, context.Background(),
		"--hub", srv.URL, "ledger", "confirm", "led_123", "--revision", "2",
	)
	if code != cli.ExitOK || !strings.Contains(out, "apr_001") || !strings.Contains(out, "YUNSHU_APPROVAL_PENDING") {
		t.Fatalf("pending without --wait unexpected: code=%d out=%s err=%s", code, out, errOut)
	}

	// 2. With --wait -> executed: polls until executed and outputs final receipt + audit_id.
	pollAttempts.Store(0)
	terminalState.Store("executed")
	code, out, errOut = h.runStrictNoLocalDB(t, context.Background(),
		"--hub", srv.URL, "ledger", "confirm", "led_123", "--revision", "2", "--wait", "--json",
	)
	if code != cli.ExitOK {
		t.Fatalf("pending with --wait failed: code=%d out=%s err=%s", code, out, errOut)
	}
	if pollAttempts.Load() < 2 {
		t.Fatalf("expected >=2 poll attempts, got %d", pollAttempts.Load())
	}
	if !strings.Contains(out, `"state":"executed"`) || !strings.Contains(out, `"audit_id":"aud_confirm_999"`) {
		t.Fatalf("unexpected executed receipt: %s", out)
	}

	// 3. With --wait -> rejected: exits ExitPermissionDenied (3).
	pollAttempts.Store(0)
	terminalState.Store("rejected")
	code, out, _ = h.runStrictNoLocalDB(t, context.Background(),
		"--hub", srv.URL, "ledger", "confirm", "led_123", "--wait", "--json",
	)
	if code != cli.ExitPermissionDenied || !strings.Contains(out, "YUNSHU_APPROVAL_REJECTED") {
		t.Fatalf("rejected --wait expected exit 3 + YUNSHU_APPROVAL_REJECTED, got code=%d out=%s", code, out)
	}
}

func TestRemoteCLITLSFingerprintPinning(t *testing.T) {
	h := newRemoteTestHarness(t)

	tlsSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"request_id": "req_tls_1",
			"state":      "complete",
			"data":       map[string]any{"ok": true},
		})
	}))
	defer tlsSrv.Close()

	goodFP := syncclient.CertFingerprintFromDER(tlsSrv.Certificate().Raw)
	badFP := "sha256:" + strings.Repeat("0", 64)

	t.Setenv("YUNSHU_CLI_TOKEN", "ys_cli_tls_token")

	// Matching cert_fp succeeds over self-signed TLS server!
	rcGood := RemoteContext{Name: "tls-good", HubURL: tlsSrv.URL, HubID: "hub_tls", CertFP: goodFP, UpdatedAt: "2026-12-17T15:00:00Z"}
	rcBad := RemoteContext{Name: "tls-bad", HubURL: tlsSrv.URL, HubID: "hub_tls", CertFP: badFP, UpdatedAt: "2026-12-17T15:00:00Z"}
	if err := saveContextStore(h.ctxFile, ContextStore{Version: 1, Active: "tls-good", Contexts: map[string]RemoteContext{"tls-good": rcGood, "tls-bad": rcBad}}); err != nil {
		t.Fatal(err)
	}

	code, out, errOut := h.runStrictNoLocalDB(t, context.Background(), "--context", "tls-good", "today", "--json")
	if code != cli.ExitOK || !strings.Contains(out, `"ok":true`) {
		t.Fatalf("valid TLS cert_fp should succeed: code=%d out=%s err=%s", code, out, errOut)
	}

	// Mismatched cert_fp MUST be rejected!
	code, _, errOut = h.runStrictNoLocalDB(t, context.Background(), "--context", "tls-bad", "today")
	if code == cli.ExitOK {
		t.Fatalf("mismatched TLS cert_fp MUST fail, got exit 0")
	}
	_ = errOut
}

func TestAuthExportConfigLocalAndRemoteNoSecretLeak(t *testing.T) {
	h := newRemoteTestHarness(t)

	// Set a real secret in YUNSHU_MCP_TOKEN to verify export-config NEVER leaks its value!
	const liveSecret = "ys_mcp_LIVE_SECRET_MUST_NEVER_APPEAR_IN_OUTPUT"
	t.Setenv("YUNSHU_MCP_TOKEN", liveSecret)

	// 1. Local stdio export remains 100% intact.
	for _, client := range []string{"codex", "claude", "dsh"} {
		code, out, errOut := h.runStrictNoLocalDB(t, context.Background(), "auth", "export-config", "--client", client)
		if code != cli.ExitOK {
			t.Fatalf("local export-config %s failed: code=%d err=%s", client, code, errOut)
		}
		if !strings.Contains(out, "stdio://yunshu") || !strings.Contains(out, "YUNSHU_MCP_TOKEN") {
			t.Fatalf("local export-config %s broken: %s", client, out)
		}
		if strings.Contains(out, liveSecret) {
			t.Fatalf("SECURITY VIOLATION: local export-config leaked secret token!")
		}
	}

	// 2. Remote Streamable HTTP export with explicit --hub.
	for _, client := range []string{"codex", "claude", "dsh"} {
		code, out, errOut := h.runStrictNoLocalDB(t, context.Background(),
			"auth", "export-config", "--remote", "--hub", "https://hub.example.com/", "--client", client,
		)
		if code != cli.ExitOK {
			t.Fatalf("remote export-config %s failed: code=%d err=%s", client, code, errOut)
		}
		if !strings.Contains(out, "https://hub.example.com/v1/mcp") || !strings.Contains(out, "streamable_http") || !strings.Contains(out, "YUNSHU_MCP_TOKEN") {
			t.Fatalf("remote export-config %s missing expected Streamable HTTP config: %s", client, out)
		}
		if strings.Contains(out, liveSecret) {
			t.Fatalf("SECURITY VIOLATION: remote export-config leaked secret token!")
		}
	}

	// 3. Remote export without --hub defaults to active remote context URL.
	rc := RemoteContext{Name: "myhub", HubURL: "https://ctx.example.com", HubID: "hub_ctx", UpdatedAt: "2026-12-17T15:00:00Z"}
	if err := saveContextStore(h.ctxFile, ContextStore{Version: 1, Active: "myhub", Contexts: map[string]RemoteContext{"myhub": rc}}); err != nil {
		t.Fatal(err)
	}
	code, out, errOut := h.runStrictNoLocalDB(t, context.Background(), "auth", "export-config", "--remote", "--client", "codex")
	if code != cli.ExitOK || !strings.Contains(out, "https://ctx.example.com/v1/mcp") {
		t.Fatalf("remote export-config default context failed: code=%d out=%s err=%s", code, out, errOut)
	}
}

func TestRemoteAuthManagementRPCEndpoints(t *testing.T) {
	h := newRemoteTestHarness(t)

	var methodsCalled []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") != "Bearer ys_acc_owner_rpc" || r.Header.Get(csrfHeaderName) != "1" {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_AUTH_INVALID", "error": "owner session required"})
			return
		}
		methodsCalled = append(methodsCalled, r.URL.Path)
		switch r.URL.Path {
		case "/api/rpc/AgentAuth/Status":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"result": agentauth.VaultStatus{
					VaultInitialized: true,
					IndexValid:       true,
					Policy:           agentauth.AgentAccessPolicy{RequireMCPKey: true, RequireCLIKey: false, KillSwitch: false},
					Keys: []agentauth.AgentKeySummary{
						{KeyID: "key_1", Name: "remote-mcp", Channel: "mcp", Scopes: []string{"R", "D"}, Status: "active", Enabled: true},
					},
				},
			})
		case "/api/rpc/AgentAuth/CreateKey":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"result": agentauth.IssuedKeyResult{
					PlaintextKey: "ys_mcp_remote_created_once",
					Key:          agentauth.AgentKeySummary{KeyID: "key_2", Name: "bot", KeyPrefix: "ys_mcp_remo", Channel: "mcp", Scopes: []string{"R"}, AllowRender: true},
				},
			})
		case "/api/rpc/AgentAuth/SetKeyEnabled":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"result": agentauth.AgentKeySummary{KeyID: "key_2", Status: "paused", Enabled: false},
			})
		case "/api/rpc/AgentAuth/RotateKey":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"result": agentauth.IssuedKeyResult{
					PlaintextKey: "ys_mcp_rotated_once",
					Key:          agentauth.AgentKeySummary{KeyID: "key_2", KeyPrefix: "ys_mcp_rota"},
				},
			})
		case "/api/rpc/AgentAuth/RevokeKey":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"result": agentauth.AgentKeySummary{KeyID: "key_2", Status: "revoked"},
			})
		case "/api/rpc/AgentAuth/UpdatePolicy":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"result": agentauth.AgentAccessPolicy{RequireMCPKey: true, RequireCLIKey: true, KillSwitch: true},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	rc := RemoteContext{Name: "rpc-hub", HubURL: srv.URL, HubID: "hub_rpc", DeviceID: "dev_owner", UpdatedAt: "2026-12-17T15:00:00Z"}
	if err := saveContextStore(h.ctxFile, ContextStore{Version: 1, Active: "rpc-hub", Contexts: map[string]RemoteContext{"rpc-hub": rc}}); err != nil {
		t.Fatal(err)
	}
	if err := saveRemoteSessionTokens(h.custody, rc, remoteSessionTokens{AccessToken: "ys_acc_owner_rpc", RefreshToken: "ys_ref_owner_rpc"}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TEST_REMOTE_VAULT_PW", "owner-passphrase")

	// Exercise all remote auth commands via runAuthCommand (matching main.go entrypoint!).
	runAuth := func(args ...string) (int, string, string) {
		t.Helper()
		var out, errOut bytes.Buffer
		c := runAuthCommand(context.Background(), args, &out, &errOut)
		return c, out.String(), errOut.String()
	}

	if code, out, errOut := runAuth("status", "--hub", srv.URL); code != cli.ExitOK || !strings.Contains(out, `"vault_initialized": true`) {
		t.Fatalf("remote auth status failed: code=%d out=%s err=%s", code, out, errOut)
	}
	if code, out, errOut := runAuth("pair", "--hub", srv.URL, "--name", "bot", "--channel", "mcp", "--scopes", "R", "--passphrase-env", "TEST_REMOTE_VAULT_PW"); code != cli.ExitOK || !strings.Contains(out, "ys_mcp_remote_created_once") {
		t.Fatalf("remote auth pair failed: code=%d out=%s err=%s", code, out, errOut)
	}
	if code, _, errOut := runAuth("pause", "--hub", srv.URL, "--id", "key_2", "--passphrase-env", "TEST_REMOTE_VAULT_PW"); code != cli.ExitOK {
		t.Fatalf("remote auth pause failed: code=%d err=%s", code, errOut)
	}
	if code, _, errOut := runAuth("resume", "--hub", srv.URL, "--id", "key_2", "--passphrase-env", "TEST_REMOTE_VAULT_PW"); code != cli.ExitOK {
		t.Fatalf("remote auth resume failed: code=%d err=%s", code, errOut)
	}
	if code, out, errOut := runAuth("rotate", "--hub", srv.URL, "--id", "key_2", "--passphrase-env", "TEST_REMOTE_VAULT_PW"); code != cli.ExitOK || !strings.Contains(out, "ys_mcp_rotated_once") {
		t.Fatalf("remote auth rotate failed: code=%d out=%s err=%s", code, out, errOut)
	}
	if code, _, errOut := runAuth("revoke", "--hub", srv.URL, "--id", "key_2", "--passphrase-env", "TEST_REMOTE_VAULT_PW"); code != cli.ExitOK {
		t.Fatalf("remote auth revoke failed: code=%d err=%s", code, errOut)
	}
	if code, out, errOut := runAuth("policy", "--hub", srv.URL, "--kill-switch=true", "--require-cli-key=true", "--passphrase-env", "TEST_REMOTE_VAULT_PW"); code != cli.ExitOK || !strings.Contains(out, `"kill_switch": true`) {
		t.Fatalf("remote auth policy failed: code=%d out=%s err=%s", code, out, errOut)
	}
	if len(methodsCalled) < 7 {
		t.Fatalf("expected all remote AgentAuth RPC calls, got %v", methodsCalled)
	}
	_ = model.Shanghai
}
