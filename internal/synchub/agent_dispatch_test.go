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
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func TestCronParserAndNextInShanghai(t *testing.T) {
	// Every weekday at 09:30 Asia/Shanghai.
	cs, err := ParseCron("30 9 * * 1-5")
	if err != nil {
		t.Fatalf("ParseCron: %v", err)
	}
	// 2026-12-18 is Friday; 09:30 matches, 09:31 does not.
	fri0930 := time.Date(2026, 12, 18, 9, 30, 0, 0, model.Shanghai)
	if !cs.Matches(fri0930) {
		t.Fatalf("expected Fri 09:30 to match")
	}
	if cs.Matches(fri0930.Add(time.Minute)) {
		t.Fatalf("expected Fri 09:31 not to match")
	}
	// Next after Friday 09:30 should skip Sat/Sun and land on Monday 2026-12-21 09:30.
	next, ok := cs.Next(fri0930)
	if !ok {
		t.Fatalf("expected next match")
	}
	want := time.Date(2026, 12, 21, 9, 30, 0, 0, model.Shanghai)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next.Format(time.RFC3339), want.Format(time.RFC3339))
	}

	// Step expression */15.
	stepCS, err := ParseCron("*/15 * * * *")
	if err != nil {
		t.Fatalf("ParseCron step: %v", err)
	}
	n2, ok := stepCS.Next(time.Date(2026, 12, 17, 10, 14, 0, 0, model.Shanghai))
	if !ok || n2.Minute() != 15 {
		t.Fatalf("expected minute 15, got %v (%v)", n2, ok)
	}

	// Invalid cron rejected.
	if _, err := ParseCron("99 * * * *"); err == nil {
		t.Fatalf("expected error for minute 99")
	}
	if _, err := ParseCron("* * *"); err == nil {
		t.Fatalf("expected error for 3 fields")
	}
}

func TestAgentHeartbeatAndOnlineWindow(t *testing.T) {
	env := newTestLedgerAndVault(t)
	mgr := NewAgentDispatchManager(AgentDispatchConfig{
		Store:         env.hubStore,
		Broker:        env.broker,
		Clock:         env.clock,
		Sentinel:      env.sentinel,
		AgentVaultDir: env.vaultDir,
		LedgerProvider: func(context.Context) (*app.App, *store.Store, error) {
			return env.ledgerApp, env.ledgerDB, nil
		},
	})

	subCh, unsub := env.broker.Subscribe("")
	defer unsub()

	hbBody := `{"node_id":"nod_dev1","name":"DevBox Worker","hostname":"devbox","platform":"linux/amd64","version":"3.0.0","capabilities":["mcp","routine_worker"],"status":"online"}`
	req := httptest.NewRequest(http.MethodPost, "/v1/agents/heartbeat", bytes.NewReader([]byte(hbBody)))
	req.Header.Set("Authorization", "Bearer "+env.agent1Key)
	req.RemoteAddr = "100.64.2.5:54321"
	rec := httptest.NewRecorder()
	mgr.ServeAgentsHTTP(rec, req, env.handler)
	if rec.Code != http.StatusOK {
		t.Fatalf("heartbeat failed: %d %s", rec.Code, rec.Body.String())
	}

	// Verify SSE event published.
	select {
	case ev := <-subCh:
		if ev.Type != EventAgentHeartbeat {
			t.Fatalf("expected EventAgentHeartbeat, got %s", ev.Type)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for EventAgentHeartbeat")
	}

	// Owner lists nodes -> online immediately.
	listReq := httptest.NewRequest(http.MethodGet, "/v1/agents/nodes", nil)
	listReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	listRec := httptest.NewRecorder()
	mgr.ServeAgentsHTTP(listRec, listReq, env.handler)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list nodes failed: %d %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		Nodes []AgentNode `json:"nodes"`
	}
	_ = json.Unmarshal(listRec.Body.Bytes(), &listResp)
	if len(listResp.Nodes) != 1 || listResp.Nodes[0].Status != "online" || listResp.Nodes[0].NetworkZone != NetworkZoneTailscale {
		t.Fatalf("unexpected nodes: %+v", listResp.Nodes)
	}

	// Advance clock 91 seconds -> node automatically computed offline!
	*env.now = env.now.Add(91 * time.Second)
	listRec2 := httptest.NewRecorder()
	mgr.ServeAgentsHTTP(listRec2, listReq, env.handler)
	_ = json.Unmarshal(listRec2.Body.Bytes(), &listResp)
	if len(listResp.Nodes) != 1 || listResp.Nodes[0].Status != "offline" {
		t.Fatalf("expected node offline after 91s, got %+v", listResp.Nodes)
	}
}

func TestRoutinesBuiltinTemplatesCronTickAndRemoteWorker(t *testing.T) {
	env := newTestLedgerAndVault(t)
	ctx := context.Background()

	// Seed one pending entry so daily_brief & auto_classify_draft see real ledger data.
	merchant := "Starbucks"
	if _, err := env.ledgerApp.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rtn-seed-1",
		ActorType:      "user",
		ActorID:        "owner",
		Entrypoint:     "ui",
		OccurredAt:     env.now.Format(time.RFC3339),
		AmountMinor:    3500,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   &merchant,
		Status:         "pending",
		PendingReason:  "missing_evidence",
	}); err != nil {
		t.Fatalf("seed entry: %v", err)
	}

	mgr := NewAgentDispatchManager(AgentDispatchConfig{
		Store:         env.hubStore,
		Broker:        env.broker,
		Clock:         env.clock,
		Sentinel:      env.sentinel,
		AgentVaultDir: env.vaultDir,
		LedgerProvider: func(context.Context) (*app.App, *store.Store, error) {
			return env.ledgerApp, env.ledgerDB, nil
		},
		TickInterval: 20 * time.Millisecond,
	})

	// Test all 4 builtin deterministic templates.
	templates := []string{"daily_brief", "weekly_subscriptions", "anomaly_patrol", "auto_classify_draft"}
	for _, tmpl := range templates {
		r, err := mgr.CreateRoutine(ctx, CreateRoutineRequest{
			Name:     "Test " + tmpl,
			Template: tmpl,
			Trigger:  "manual",
			Executor: "builtin",
		})
		if err != nil {
			t.Fatalf("CreateRoutine(%s): %v", tmpl, err)
		}
		run, err := mgr.TriggerRoutine(ctx, r.RoutineID, "manual")
		if err != nil {
			t.Fatalf("TriggerRoutine(%s): %v", tmpl, err)
		}
		if run.Status != "succeeded" || run.Summary == "" {
			t.Fatalf("builtin %s failed: %+v", tmpl, run)
		}
	}

	// Test cron routine + Tick + pause/resume.
	cronRoutine, err := mgr.CreateRoutine(ctx, CreateRoutineRequest{
		Name:     "Every Minute Brief",
		Template: "daily_brief",
		Trigger:  "cron",
		CronExpr: "* * * * *",
		Executor: "builtin",
	})
	if err != nil {
		t.Fatalf("CreateRoutine cron: %v", err)
	}
	if cronRoutine.NextRunAt == "" {
		t.Fatalf("expected NextRunAt populated for cron routine")
	}
	// Advance clock 2 minutes and run Tick.
	*env.now = env.now.Add(2 * time.Minute)
	triggered, err := mgr.Tick(ctx)
	if err != nil || triggered != 1 {
		t.Fatalf("Tick = (%d, %v), want (1, nil)", triggered, err)
	}

	// Pause via HTTP and confirm Tick triggers 0.
	pauseReq := httptest.NewRequest(http.MethodPost, "/v1/routines/"+cronRoutine.RoutineID+"/pause", nil)
	pauseReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	pauseRec := httptest.NewRecorder()
	mgr.ServeRoutinesHTTP(pauseRec, pauseReq, env.handler)
	if pauseRec.Code != http.StatusOK {
		t.Fatalf("pause failed: %d %s", pauseRec.Code, pauseRec.Body.String())
	}
	*env.now = env.now.Add(2 * time.Minute)
	triggered, _ = mgr.Tick(ctx)
	if triggered != 0 {
		t.Fatalf("paused routine should not trigger, got %d", triggered)
	}

	// Test remote_agent routine queue: create -> trigger -> poll -> complete!
	remoteRtn, err := mgr.CreateRoutine(ctx, CreateRoutineRequest{
		Name:       "Remote Patrol",
		Template:   "custom",
		Trigger:    "manual",
		Executor:   "remote_agent",
		AgentKeyID: env.agent1ID,
		Prompt:     "check monthly budget drift",
	})
	if err != nil {
		t.Fatalf("CreateRoutine remote: %v", err)
	}
	queuedRun, err := mgr.TriggerRoutine(ctx, remoteRtn.RoutineID, "manual")
	if err != nil || queuedRun.Status != "queued" {
		t.Fatalf("TriggerRoutine remote = (%+v, %v)", queuedRun, err)
	}

	// Agent 2 (not target) gets 204 No Content on poll!
	p2Req := httptest.NewRequest(http.MethodGet, "/v1/routines/poll?node_id=nod_2", nil)
	p2Req.Header.Set("Authorization", "Bearer "+env.agent2Key)
	p2Rec := httptest.NewRecorder()
	mgr.ServeRoutinesHTTP(p2Rec, p2Req, env.handler)
	if p2Rec.Code != http.StatusNoContent {
		t.Fatalf("non-target agent poll expected 204, got %d %s", p2Rec.Code, p2Rec.Body.String())
	}

	// Agent 1 claims the queued run!
	p1Req := httptest.NewRequest(http.MethodGet, "/v1/routines/poll?node_id=nod_1", nil)
	p1Req.Header.Set("Authorization", "Bearer "+env.agent1Key)
	p1Rec := httptest.NewRecorder()
	mgr.ServeRoutinesHTTP(p1Rec, p1Req, env.handler)
	if p1Rec.Code != http.StatusOK {
		t.Fatalf("target agent poll expected 200, got %d %s", p1Rec.Code, p1Rec.Body.String())
	}
	var pollResp struct {
		Run AgentRoutineRun `json:"run"`
	}
	if err := json.Unmarshal(p1Rec.Body.Bytes(), &pollResp); err != nil {
		t.Fatalf("decode poll resp: %v", err)
	}
	if pollResp.Run.RunID != queuedRun.RunID || pollResp.Run.Status != "running" || pollResp.Run.Prompt != "check monthly budget drift" {
		t.Fatalf("unexpected claimed run: %+v", pollResp.Run)
	}

	// Agent 2 attempting to complete Agent 1's run MUST get 403!
	badComp := httptest.NewRequest(http.MethodPost, "/v1/routines/runs/"+queuedRun.RunID+"/complete", bytes.NewReader([]byte(`{"status":"succeeded","summary_text":"spoof"}`)))
	badComp.Header.Set("Authorization", "Bearer "+env.agent2Key)
	badCompRec := httptest.NewRecorder()
	mgr.ServeRoutinesHTTP(badCompRec, badComp, env.handler)
	if badCompRec.Code != http.StatusForbidden {
		t.Fatalf("other agent complete expected 403, got %d", badCompRec.Code)
	}

	// Agent 1 completes the run!
	compReq := httptest.NewRequest(http.MethodPost, "/v1/routines/runs/"+queuedRun.RunID+"/complete", bytes.NewReader([]byte(`{"status":"succeeded","summary_text":"All clear","result_json":{"checked":5},"audit_id":"aud_123"}`)))
	compReq.Header.Set("Authorization", "Bearer "+env.agent1Key)
	compRec := httptest.NewRecorder()
	mgr.ServeRoutinesHTTP(compRec, compReq, env.handler)
	if compRec.Code != http.StatusOK {
		t.Fatalf("agent1 complete failed: %d %s", compRec.Code, compRec.Body.String())
	}

	// Both GET /v1/routines/runs?routine_id=... AND GET /v1/routines/{id}/runs return the completed run!
	for _, urlPath := range []string{
		"/v1/routines/runs?routine_id=" + remoteRtn.RoutineID,
		"/v1/routines/" + remoteRtn.RoutineID + "/runs",
	} {
		hReq := httptest.NewRequest(http.MethodGet, urlPath, nil)
		hReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
		hRec := httptest.NewRecorder()
		mgr.ServeRoutinesHTTP(hRec, hReq, env.handler)
		if hRec.Code != http.StatusOK {
			t.Fatalf("%s status=%d %s", urlPath, hRec.Code, hRec.Body.String())
		}
		var runsResp struct {
			Runs []AgentRoutineRun `json:"runs"`
		}
		_ = json.Unmarshal(hRec.Body.Bytes(), &runsResp)
		if len(runsResp.Runs) != 1 || runsResp.Runs[0].Status != "succeeded" || runsResp.Runs[0].AuditID != "aud_123" {
			t.Fatalf("%s unexpected runs: %+v", urlPath, runsResp.Runs)
		}
	}

	// Delete routine (soft-delete preserves audit trail, hides routine from list & get).
	delReq := httptest.NewRequest(http.MethodDelete, "/v1/routines/"+cronRoutine.RoutineID, nil)
	delReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	delRec := httptest.NewRecorder()
	mgr.ServeRoutinesHTTP(delRec, delReq, env.handler)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE routine failed: %d %s", delRec.Code, delRec.Body.String())
	}
	if _, err := mgr.GetRoutine(ctx, cronRoutine.RoutineID); err == nil {
		t.Fatalf("expected deleted routine to return ErrNotFound")
	}

	// Clean Start & Stop lifecycle (no goroutine leaks).
	mgr.Start(ctx)
	time.Sleep(35 * time.Millisecond)
	mgr.Stop()
}
