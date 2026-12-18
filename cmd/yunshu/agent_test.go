package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/cli"
)

func TestAgentManagementCommands(t *testing.T) {
	h := newRemoteTestHarness(t)

	var mu sync.Mutex
	var lastApproveBody map[string]any
	var lastGuestPassBody map[string]any
	var lastFreezeBody map[string]any

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") != "Bearer ys_acc_owner_mgmt" {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_AUTH_INVALID", "error": "unauthorized"})
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/agents/nodes":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"nodes": []map[string]any{
					{
						"node_id":           "nod_devbox",
						"agent_key_id":      "key_1",
						"agent_name":        "devbox-worker",
						"hostname":          "devbox",
						"status":            "online",
						"network_zone":      "tailscale",
						"capabilities":      []string{"cli", "mcp", "routine_worker"},
						"last_heartbeat_at": "2026-12-17T23:00:00+08:00",
					},
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/approvals":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"approvals": []map[string]any{
					{
						"approval_id":  "apr_100",
						"agent_key_id": "key_1",
						"agent_name":   "claude-remote",
						"action":       "ledger.confirm",
						"target_id":    "led_55",
						"summary_hash": "sha256_abc",
						"state":        "pending",
						"expires_at":   "2026-12-17T23:15:00+08:00",
					},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/approvals/apr_100/decide":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			lastApproveBody = body
			mu.Unlock()
			state := "executed"
			if body["decision"] == "reject" {
				state = "rejected"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":          true,
				"approval_id": "apr_100",
				"state":       state,
				"audit_id":    "aud_ap_100",
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/routines":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"routines": []map[string]any{
					{"routine_id": "rtn_1", "name": "每日消费简报", "template": "daily_brief", "trigger": "cron", "executor": "builtin", "enabled": true},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/routines":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"routine_id": "rtn_2", "name": "异常巡检", "template": "anomaly_patrol", "trigger": "manual", "executor": "remote_agent", "enabled": true,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/routines/rtn_2/run":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"run_id": "run_201", "routine_id": "rtn_2", "executor": "remote_agent", "status": "queued", "started_at": "2026-12-17T23:00:00+08:00",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/routines/rtn_2/pause":
			_ = json.NewEncoder(w).Encode(map[string]any{"routine_id": "rtn_2", "name": "异常巡检", "enabled": false})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/routines/rtn_2/resume":
			_ = json.NewEncoder(w).Encode(map[string]any{"routine_id": "rtn_2", "name": "异常巡检", "enabled": true})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/routines/runs":
			if r.URL.Query().Get("routine_id") != "rtn_2" {
				t.Errorf("expected routine_id=rtn_2, got %q", r.URL.RawQuery)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"runs": []map[string]any{
					{"run_id": "run_201", "routine_id": "rtn_2", "executor": "remote_agent", "status": "succeeded", "summary": "零异常"},
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/guest-passes":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"passes": []map[string]any{
					{"pass_id": "gsp_1", "label": "CPA Audit", "profile_id": "default", "status": "active", "max_uses": 10, "use_count": 2, "expires_at": "2026-12-18T23:00:00Z"},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/guest-passes":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			lastGuestPassBody = body
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"pass_id":          "gsp_2",
				"label":            body["label"],
				"status":           "active",
				"max_uses":         10,
				"redact_merchants": true,
				"expires_at":       "2026-12-18T23:00:00Z",
				"token":            "ysg_one_time_guest_pass_secret",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/guest-passes/gsp_2/revoke":
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "pass_id": "gsp_2", "status": "revoked"})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/security/status":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"kill_switch":                 false,
				"require_passkey_for_c_level": true,
				"active_sessions":             3,
				"online_agents":               1,
				"pending_approvals":           1,
				"active_guest_passes":         1,
				"tripped_keys":                0,
				"recent_alerts_24h":           0,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/security/emergency-freeze":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			lastFreezeBody = body
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":                    true,
				"kill_switch":           true,
				"revoked_sessions":      2,
				"paused_guest_passes":   1,
				"paused_ingress_tokens": 1,
				"frozen_at":             "2026-12-17T23:05:00+08:00",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	rc := RemoteContext{Name: "owner-hub", HubURL: srv.URL, HubID: "hub_m3", DeviceID: "dev_owner", UpdatedAt: "2026-12-17T15:00:00Z"}
	if err := saveContextStore(h.ctxFile, ContextStore{Version: 1, Active: "owner-hub", Contexts: map[string]RemoteContext{"owner-hub": rc}}); err != nil {
		t.Fatal(err)
	}
	if err := saveRemoteSessionTokens(h.custody, rc, remoteSessionTokens{AccessToken: "ys_acc_owner_mgmt", RefreshToken: "ys_ref_owner_mgmt"}); err != nil {
		t.Fatal(err)
	}

	// 1. agent nodes
	if code, out, errOut := h.runStrictNoLocalDB(t, context.Background(), "agent", "nodes", "--json"); code != cli.ExitOK || !strings.Contains(out, "nod_devbox") {
		t.Fatalf("agent nodes failed: code=%d out=%s err=%s", code, out, errOut)
	}

	// 2. agent approvals list / approve / reject
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "approvals", "list", "--json"); code != cli.ExitOK || !strings.Contains(out, "apr_100") {
		t.Fatalf("approvals list failed: code=%d out=%s", code, out)
	}
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "approvals", "approve", "apr_100", "--json"); code != cli.ExitOK || !strings.Contains(out, `"state":"executed"`) {
		t.Fatalf("approvals approve failed: code=%d out=%s", code, out)
	}
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "approvals", "reject", "apr_100", "--reason", "金额不符", "--json"); code != cli.ExitOK || !strings.Contains(out, `"state":"rejected"`) {
		t.Fatalf("approvals reject failed: code=%d out=%s", code, out)
	}
	mu.Lock()
	if lastApproveBody["decision"] != "reject" || lastApproveBody["reason"] != "金额不符" {
		t.Fatalf("unexpected reject body: %+v", lastApproveBody)
	}
	mu.Unlock()

	// 3. agent routines list / create / run / pause / resume / runs
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "routines", "list", "--json"); code != cli.ExitOK || !strings.Contains(out, "rtn_1") {
		t.Fatalf("routines list failed: code=%d out=%s", code, out)
	}
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "routines", "create", "--name", "异常巡检", "--template", "anomaly_patrol", "--executor", "remote_agent", "--json"); code != cli.ExitOK || !strings.Contains(out, "rtn_2") {
		t.Fatalf("routines create failed: code=%d out=%s", code, out)
	}
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "routines", "run", "rtn_2", "--json"); code != cli.ExitOK || !strings.Contains(out, "run_201") {
		t.Fatalf("routines run failed: code=%d out=%s", code, out)
	}
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "routines", "pause", "rtn_2", "--json"); code != cli.ExitOK || !strings.Contains(out, `"enabled":false`) {
		t.Fatalf("routines pause failed: code=%d out=%s", code, out)
	}
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "routines", "resume", "rtn_2", "--json"); code != cli.ExitOK || !strings.Contains(out, `"enabled":true`) {
		t.Fatalf("routines resume failed: code=%d out=%s", code, out)
	}
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "routines", "runs", "rtn_2", "--json"); code != cli.ExitOK || !strings.Contains(out, "run_201") {
		t.Fatalf("routines runs failed: code=%d out=%s", code, out)
	}

	// 4. agent guest-pass list / create / revoke
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "guest-pass", "list", "--json"); code != cli.ExitOK || !strings.Contains(out, "gsp_1") {
		t.Fatalf("guest-pass list failed: code=%d out=%s", code, out)
	}
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "guest-pass", "create", "--label", "审计分享", "--ttl", "24h", "--max-uses", "10", "--redact-merchants", "--json"); code != cli.ExitOK || !strings.Contains(out, "ysg_one_time_guest_pass_secret") {
		t.Fatalf("guest-pass create failed: code=%d out=%s", code, out)
	}
	mu.Lock()
	if lastGuestPassBody["label"] != "审计分享" || lastGuestPassBody["redact_merchants"] != true || lastGuestPassBody["max_uses"] != float64(10) {
		t.Fatalf("unexpected guest-pass create body: %+v", lastGuestPassBody)
	}
	mu.Unlock()
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "guest-pass", "revoke", "gsp_2", "--json"); code != cli.ExitOK || !strings.Contains(out, `"status":"revoked"`) {
		t.Fatalf("guest-pass revoke failed: code=%d out=%s", code, out)
	}

	// 5. agent security status / freeze
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "security", "status", "--json"); code != cli.ExitOK || !strings.Contains(out, `"online_agents":1`) {
		t.Fatalf("security status failed: code=%d out=%s", code, out)
	}
	if code, out, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "security", "freeze", "--reason", "发现异常访问", "--json"); code != cli.ExitOK || !strings.Contains(out, `"kill_switch":true`) {
		t.Fatalf("security freeze failed: code=%d out=%s", code, out)
	}
	mu.Lock()
	if lastFreezeBody["reason"] != "发现异常访问" {
		t.Fatalf("unexpected freeze body: %+v", lastFreezeBody)
	}
	mu.Unlock()
}

func TestAgentWorkerOnceHeartbeatClaimExecuteComplete(t *testing.T) {
	h := newRemoteTestHarness(t)

	var heartbeats atomic.Int32
	var polls atomic.Int32
	var execs atomic.Int32
	var completes atomic.Int32
	var completePayload map[string]any
	var mu sync.Mutex

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") != "Bearer ys_agt_worker_key_123" {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_AUTH_INVALID", "error": "bad worker key"})
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/agents/heartbeat":
			heartbeats.Add(1)
			var req remoteAgentHeartbeatRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			_ = json.NewEncoder(w).Encode(remoteAgentNode{
				NodeID:          req.NodeID,
				AgentName:       req.Name,
				Status:          req.Status,
				LastHeartbeatAt: "2026-12-17T23:00:00+08:00",
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/routines/poll":
			polls.Add(1)
			if r.URL.Query().Get("node_id") != "nod_box_1" {
				t.Errorf("expected node_id=nod_box_1, got %q", r.URL.RawQuery)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"run": map[string]any{
					"run_id":       "run_worker_01",
					"routine_id":   "rtn_daily",
					"routine_name": "每日消费简报",
					"template":     "daily_brief",
					"executor":     "remote_agent",
					"status":       "running",
					"started_at":   "2026-12-17T23:00:00+08:00",
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/cli/exec":
			execs.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"request_id": "req_worker_exec",
				"state":      "complete",
				"data":       map[string]any{"audit_id": "aud_worker_88", "total_expense_minor": 4500},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/routines/runs/run_worker_01/complete":
			completes.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			completePayload = body
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"run_id":     "run_worker_01",
				"routine_id": "rtn_daily",
				"executor":   "remote_agent",
				"status":     body["status"],
				"summary":    body["summary_text"],
				"audit_id":   body["audit_id"],
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	t.Setenv("YUNSHU_AGENT_KEY", "ys_agt_worker_key_123")
	code, out, errOut := h.runStrictNoLocalDB(t, context.Background(),
		"agent", "worker", "--hub", srv.URL, "--node-id", "nod_box_1", "--name", "LinuxWorker", "--once", "--json",
	)
	if code != cli.ExitOK {
		t.Fatalf("agent worker --once failed: code=%d out=%s err=%s", code, out, errOut)
	}
	if heartbeats.Load() < 1 || polls.Load() != 1 || execs.Load() != 1 || completes.Load() != 1 {
		t.Fatalf("unexpected worker calls: hb=%d poll=%d exec=%d complete=%d", heartbeats.Load(), polls.Load(), execs.Load(), completes.Load())
	}
	mu.Lock()
	if completePayload["status"] != "succeeded" || completePayload["audit_id"] != "aud_worker_88" {
		t.Fatalf("unexpected complete payload: %+v", completePayload)
	}
	mu.Unlock()
	if !strings.Contains(out, `"completed_runs":1`) {
		t.Fatalf("unexpected worker output: %s", out)
	}
}

func TestAgentWorkerIdleAndContextCancelAndMissingToken(t *testing.T) {
	h := newRemoteTestHarness(t)

	var heartbeats atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/agents/heartbeat":
			heartbeats.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"node_id": "nod_idle", "status": "online"})
		case "/v1/routines/poll":
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// 1. Missing agent key returns ExitPermissionDenied.
	if code, _, _ := h.runStrictNoLocalDB(t, context.Background(), "agent", "worker", "--hub", srv.URL, "--once"); code != cli.ExitPermissionDenied {
		t.Fatalf("expected exit %d without agent token, got %d", cli.ExitPermissionDenied, code)
	}

	// 2. Continuous loop shuts down cleanly on ctx cancellation!
	t.Setenv("YUNSHU_AGENT_KEY", "ys_agt_idle_key")
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()
	code, out, errOut := h.runStrictNoLocalDB(t, ctx,
		"agent", "worker", "--hub", srv.URL, "--node-id", "nod_idle", "--interval", "15ms", "--json",
	)
	if code != cli.ExitOK {
		t.Fatalf("worker clean shutdown failed: code=%d out=%s err=%s", code, out, errOut)
	}
	if heartbeats.Load() < 1 {
		t.Fatalf("expected at least 1 heartbeat before cancellation, got %d", heartbeats.Load())
	}
}

func TestAgentWorkerReportsFailureWhenRoutineExecFails(t *testing.T) {
	h := newRemoteTestHarness(t)

	var completeStatus, completeErr string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/agents/heartbeat":
			_ = json.NewEncoder(w).Encode(map[string]any{"node_id": "nod_err", "status": "online"})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/routines/poll":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"run": map[string]any{
					"run_id":       "run_fail_1",
					"routine_id":   "rtn_err",
					"routine_name": "异常巡检",
					"template":     "anomaly_patrol",
					"executor":     "remote_agent",
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/cli/exec":
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_HOST_LEDGER_REQUIRED", "error": "host ledger unavailable"})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/routines/runs/run_fail_1/complete":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			completeStatus, _ = body["status"].(string)
			completeErr, _ = body["error_message"].(string)
			_ = json.NewEncoder(w).Encode(map[string]any{"run_id": "run_fail_1", "status": completeStatus, "error": completeErr})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	t.Setenv("YUNSHU_AGENT_KEY", "ys_agt_err_key")
	code, out, errOut := h.runStrictNoLocalDB(t, context.Background(),
		"agent", "worker", "--hub", srv.URL, "--node-id", "nod_err", "--once", "--json",
	)
	if code != cli.ExitOK {
		t.Fatalf("worker --once should report failure cleanly: code=%d out=%s err=%s", code, out, errOut)
	}
	if completeStatus != "failed" || !strings.Contains(completeErr, "host ledger unavailable") {
		t.Fatalf("expected failed completion report, got status=%q err=%q", completeStatus, completeErr)
	}
	if !strings.Contains(out, `"failed_runs":1`) {
		t.Fatalf("expected failed_runs=1 in worker summary: %s", out)
	}
}
