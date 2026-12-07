package desktop

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"testing"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/model"
)

func TestDesktopAgentAuthDemoMode(t *testing.T) {
	restore := agentauth.SetKDFParamsForTest(1024, 1, 1)
	t.Cleanup(restore)
	t.Setenv("YUNSHU_AGENT_VAULT_DIR", t.TempDir())

	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)
	rt.setDataset(DatasetDemo)

	status, err := svc.AgentAuthStatus()
	if err != nil {
		t.Fatalf("AgentAuthStatus demo: %v", err)
	}
	if !status.ReadOnly || status.VaultInitialized || !status.IndexValid {
		t.Fatalf("unexpected demo status: %+v", status)
	}

	if _, err := svc.InitializeAgentVault(InitializeAgentVaultRequest{Passphrase: "demo-passphrase-123"}); err == nil {
		t.Fatal("expected demo InitializeAgentVault error")
	} else {
		requireAppError(t, err, model.CodePermissionDenied, false, "")
	}
	if _, err := svc.UpdateAgentPolicy(UpdateAgentPolicyRequest{Passphrase: "demo-passphrase-123"}); err == nil {
		t.Fatal("expected demo UpdateAgentPolicy error")
	} else {
		requireAppError(t, err, model.CodePermissionDenied, false, "")
	}
	if _, err := svc.CreateAgentKey(CreateAgentKeyRequest{Passphrase: "demo-passphrase-123", Name: "x"}); err == nil {
		t.Fatal("expected demo CreateAgentKey error")
	} else {
		requireAppError(t, err, model.CodePermissionDenied, false, "")
	}
	if _, err := svc.SetAgentKeyEnabled(SetAgentKeyEnabledRequest{Passphrase: "demo-passphrase-123", KeyID: "agk_1"}); err == nil {
		t.Fatal("expected demo SetAgentKeyEnabled error")
	} else {
		requireAppError(t, err, model.CodePermissionDenied, false, "")
	}
	if _, err := svc.RotateAgentKey(RotateAgentKeyRequest{Passphrase: "demo-passphrase-123", KeyID: "agk_1"}); err == nil {
		t.Fatal("expected demo RotateAgentKey error")
	} else {
		requireAppError(t, err, model.CodePermissionDenied, false, "")
	}
	if _, err := svc.RevokeAgentKey(RevokeAgentKeyRequest{Passphrase: "demo-passphrase-123", KeyID: "agk_1"}); err == nil {
		t.Fatal("expected demo RevokeAgentKey error")
	} else {
		requireAppError(t, err, model.CodePermissionDenied, false, "")
	}
}

func TestDesktopAgentAuthLifecycleAndAuditEvents(t *testing.T) {
	restore := agentauth.SetKDFParamsForTest(1024, 1, 1)
	t.Cleanup(restore)
	vaultDir := t.TempDir()
	t.Setenv("YUNSHU_AGENT_VAULT_DIR", vaultDir)

	st := openTestStore(t)
	svc, _, _ := newTestService(t, st)
	pass := "desktop-owner-passphrase-2026!"

	// Pre-init status.
	pre, err := svc.AgentAuthStatus()
	if err != nil {
		t.Fatalf("AgentAuthStatus pre-init: %v", err)
	}
	if pre.VaultInitialized || pre.ReadOnly {
		t.Fatalf("unexpected pre-init status: %+v", pre)
	}

	// 1. Initialize vault -> agent_auth.init
	initSt, err := svc.InitializeAgentVault(InitializeAgentVaultRequest{
		Passphrase:    pass,
		RequireMCPKey: true,
		RequireCLIKey: false,
	})
	if err != nil {
		t.Fatalf("InitializeAgentVault: %v", err)
	}
	if !initSt.VaultInitialized || !initSt.IndexValid || !initSt.Policy.RequireMCPKey {
		t.Fatalf("unexpected initialized status: %+v", initSt)
	}

	// Wrong passphrase rejected with CodePermissionDenied.
	if _, err := svc.UpdateAgentPolicy(UpdateAgentPolicyRequest{
		Passphrase:    "wrong-passphrase",
		RequireMCPKey: true,
		RequireCLIKey: true,
	}); err == nil {
		t.Fatal("expected wrong passphrase error")
	} else {
		requireAppError(t, err, model.CodePermissionDenied, false, "")
	}

	// 2. Update policy -> agent_auth.policy
	pol, err := svc.UpdateAgentPolicy(UpdateAgentPolicyRequest{
		Passphrase:    pass,
		RequireMCPKey: true,
		RequireCLIKey: true,
		KillSwitch:    false,
	})
	if err != nil || !pol.RequireCLIKey {
		t.Fatalf("UpdateAgentPolicy = (%+v, %v)", pol, err)
	}

	// 3. Create key -> agent_auth.key.create
	created, err := svc.CreateAgentKey(CreateAgentKeyRequest{
		Passphrase: pass,
		Name:       "Desktop MCP Key",
		Channel:    agentauth.ChannelMCP,
		Scopes:     []string{"R", "D"},
	})
	if err != nil {
		t.Fatalf("CreateAgentKey: %v", err)
	}
	if !strings.HasPrefix(created.PlaintextKey, agentauth.PrefixMCP) || created.Key.KeyID == "" {
		t.Fatalf("unexpected created key: %+v", created)
	}

	// 4. Pause key -> agent_auth.key.toggle
	paused, err := svc.SetAgentKeyEnabled(SetAgentKeyEnabledRequest{
		Passphrase: pass,
		KeyID:      created.Key.KeyID,
		Enabled:    false,
	})
	if err != nil || paused.Enabled || paused.Status != agentauth.KeyStatusPaused {
		t.Fatalf("SetAgentKeyEnabled = (%+v, %v)", paused, err)
	}

	// 5. Rotate key -> agent_auth.key.rotate
	rotated, err := svc.RotateAgentKey(RotateAgentKeyRequest{
		Passphrase: pass,
		KeyID:      created.Key.KeyID,
	})
	if err != nil || rotated.PlaintextKey == created.PlaintextKey {
		t.Fatalf("RotateAgentKey = (%+v, %v)", rotated, err)
	}

	// 6. Revoke key -> agent_auth.key.revoke
	revoked, err := svc.RevokeAgentKey(RevokeAgentKeyRequest{
		Passphrase: pass,
		KeyID:      created.Key.KeyID,
	})
	if err != nil || revoked.Status != agentauth.KeyStatusRevoked {
		t.Fatalf("RevokeAgentKey = (%+v, %v)", revoked, err)
	}

	// Verify all 6 immutable audit events exist in SQLite.
	expectedActions := []string{
		AuditActionAgentAuthInit,
		AuditActionAgentAuthPolicy,
		AuditActionAgentAuthKeyCreate,
		AuditActionAgentAuthKeyToggle,
		AuditActionAgentAuthKeyRotate,
		AuditActionAgentAuthKeyRevoke,
	}
	for _, action := range expectedActions {
		n, err := st.AuditEventCount(action)
		if err != nil {
			t.Fatalf("AuditEventCount(%s): %v", action, err)
		}
		if n != 1 {
			t.Fatalf("AuditEventCount(%s) = %d, want 1", action, n)
		}
	}

	// Verify the SQLite audit hash chain is completely intact.
	a, err := svc.ReadApp()
	if err != nil {
		t.Fatalf("ReadApp: %v", err)
	}
	report, err := a.VerifyAuditChain(context.Background())
	if err != nil {
		t.Fatalf("VerifyAuditChain: %v", err)
	}
	if !report.Valid || report.Count < len(expectedActions) {
		t.Fatalf("VerifyAuditChain = %+v, want Valid=true Count>=%d", report, len(expectedActions))
	}
}

func TestDesktopPendingAgentConfirmations(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))
	a, err := svc.WriteApp()
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	entry, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "desktop-inbox", AmountMinor: 1200})
	if err != nil {
		t.Fatal(err)
	}
	token, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{Action: app.ActionConfirmLedger, TargetID: entry.EntryID, ExpectedRevision: entry.Revision})
	if err != nil {
		t.Fatal(err)
	}
	rt.setDataset(DatasetDemo)
	items, err := svc.ListPendingAgentConfirmations()
	if err != nil || items == nil || len(items) != 0 {
		t.Fatalf("demo items=%v err=%v", items, err)
	}
	requireAppError(t, svc.RejectPendingAgentConfirmation(token.TokenID, "demo"), model.CodePermissionDenied, false, "")
	rt.setDataset(DatasetReal)
	items, err = svc.ListPendingAgentConfirmations()
	if err != nil || len(items) != 1 || items[0].TokenID != token.TokenID {
		t.Fatalf("real items=%v err=%v", items, err)
	}
	if err := svc.RejectPendingAgentConfirmation(items[0].TokenID, "已核对"); err != nil {
		t.Fatal(err)
	}
	items, err = svc.ListPendingAgentConfirmations()
	if err != nil || items == nil || len(items) != 0 {
		t.Fatalf("after rejection items=%v err=%v", items, err)
	}
}

func TestDesktopGetUsageStatsAggregationAndClamping(t *testing.T) {
	restore := agentauth.SetKDFParamsForTest(1024, 1, 1)
	t.Cleanup(restore)
	t.Setenv("YUNSHU_AGENT_VAULT_DIR", t.TempDir())

	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)
	now := testAsOf // 2026-11-21T15:00:00+08:00
	rt.setClock(now)

	// 1. Demo mode returns zeroed series with requested clamped length without touching real vault.
	rt.setDataset(DatasetDemo)
	demoDefault, err := svc.GetUsageStats(0)
	if err != nil {
		t.Fatalf("demo GetUsageStats(0): %v", err)
	}
	if len(demoDefault.DailySeries) != 14 || len(demoDefault.ByKey) != 0 || len(demoDefault.RecentActivity) != 0 {
		t.Fatalf("unexpected demo default stats: %+v", demoDefault)
	}
	if demoHigh, err := svc.GetUsageStats(999); err != nil || len(demoHigh.DailySeries) != 90 {
		t.Fatalf("demo GetUsageStats(999) len=%d err=%v", len(demoHigh.DailySeries), err)
	}
	if demoLow, err := svc.GetUsageStats(-5); err != nil || len(demoLow.DailySeries) != 1 {
		t.Fatalf("demo GetUsageStats(-5) len=%d err=%v", len(demoLow.DailySeries), err)
	}

	// 2. Real mode: initialize vault and create 3 keys (1 active, 1 paused, 1 revoked).
	rt.setDataset(DatasetReal)
	pass := "usage-stats-passphrase-2026!"
	if _, err := svc.InitializeAgentVault(InitializeAgentVaultRequest{
		Passphrase:    pass,
		RequireMCPKey: true,
		RequireCLIKey: true,
		KillSwitch:    false,
	}); err != nil {
		t.Fatal(err)
	}
	kActive, err := svc.CreateAgentKey(CreateAgentKeyRequest{
		Passphrase: pass, Name: "Claude MCP", Channel: agentauth.ChannelMCP, Scopes: []string{"R", "D"},
	})
	if err != nil {
		t.Fatal(err)
	}
	kPaused, err := svc.CreateAgentKey(CreateAgentKeyRequest{
		Passphrase: pass, Name: "CLI Bot", Channel: agentauth.ChannelCLI, Scopes: []string{"R"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SetAgentKeyEnabled(SetAgentKeyEnabledRequest{Passphrase: pass, KeyID: kPaused.Key.KeyID, Enabled: false}); err != nil {
		t.Fatal(err)
	}
	kRevoked, err := svc.CreateAgentKey(CreateAgentKeyRequest{
		Passphrase: pass, Name: "Old Key", Channel: agentauth.ChannelBoth, Scopes: []string{"R"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RevokeAgentKey(RevokeAgentKeyRequest{Passphrase: pass, KeyID: kRevoked.Key.KeyID}); err != nil {
		t.Fatal(err)
	}

	// 3. Seed 2 pending ledger entries (via MCP agent) and 1 confirmed entry (via webview user) + 26 CLI/MCP audit rows across dates.
	ctx := context.Background()
	a, err := svc.WriteApp()
	if err != nil {
		t.Fatal(err)
	}
	e1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "stats-e1", AmountMinor: 1500, ActorType: "agent", ActorID: "Claude MCP", Entrypoint: "mcp",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "stats-e2", AmountMinor: 2500, ActorType: "agent", ActorID: kActive.Key.KeyID, Entrypoint: "mcp",
	}); err != nil {
		t.Fatal(err)
	}
	// Confirm e1 via webview user -> should NOT be counted in agent/cli/mcp calls, leaves pending_review_count=1.
	if _, err := a.ConfirmEntries(ctx, []string{e1.EntryID}, app.WriteRequest{
		IdempotencyKey: "stats-confirm-1", ExpectedRevision: e1.Revision, ActorType: "user", ActorID: "local-user", Entrypoint: "webview",
	}); err != nil {
		t.Fatal(err)
	}

	// Append 25 additional agent/cli audit events:
	// - 1 entry.record 10 days ago (inside 14d series, OUTSIDE 7d totals!)
	// - 24 CLI/MCP read/check calls 2 days ago (inside 7d totals, pushes total agent/cli/mcp rows to 27 so recent_activity caps at 25!)
	err = st.WithTx(ctx, func(tx *sql.Tx) error {
		w := app.SQLAuditWriter{}
		oldTime := now.AddDate(0, 0, -10).Format(time.RFC3339)
		if _, err := w.Append(ctx, tx, app.AuditRecord{
			ActorID:        "CLI Bot",
			ActorType:      "user",
			Entrypoint:     "cli",
			Action:         app.ActionEntryRecord,
			PermissionUsed: "D",
			ResourceRefs:   []string{"led_old_10d"},
			EvidenceRefs:   []string{"cli-old"},
			OccurredAt:     oldTime,
		}); err != nil {
			return err
		}
		twoDaysAgo := now.AddDate(0, 0, -2)
		for i := range 24 {
			if _, err := w.Append(ctx, tx, app.AuditRecord{
				ActorID:        "Claude MCP",
				ActorType:      "agent",
				Entrypoint:     "mcp",
				Action:         "subscription.inspect",
				PermissionUsed: "R",
				ResourceRefs:   []string{fmt.Sprintf("sub_%02d", i)},
				EvidenceRefs:   []string{"mcp-call"},
				OccurredAt:     twoDaysAgo.Add(time.Duration(i) * time.Minute).Format(time.RFC3339),
			}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	stats, err := svc.GetUsageStats(14)
	if err != nil {
		t.Fatalf("GetUsageStats(14): %v", err)
	}
	if stats.ActiveKeys != 1 || stats.PausedKeys != 1 || stats.RevokedKeys != 1 {
		t.Fatalf("key counts = (%d,%d,%d), want (1,1,1)", stats.ActiveKeys, stats.PausedKeys, stats.RevokedKeys)
	}
	if stats.KillSwitch || !stats.RequireMCPKey || !stats.RequireCLIKey {
		t.Fatalf("unexpected policy flags: %+v", stats)
	}
	if stats.PendingReviewCount != 1 {
		t.Fatalf("PendingReviewCount = %d, want 1", stats.PendingReviewCount)
	}
	// 7d totals: 2 MCP RecordEntry calls today + 24 MCP inspect calls 2 days ago = 26 calls, 2 entries written.
	// The 10-day-old CLI call and webview vault/confirm events MUST be excluded from 7d totals!
	if stats.TotalCalls7d != 26 || stats.EntriesWritten7d != 2 {
		t.Fatalf("7d totals = (calls=%d, entries=%d), want (26, 2)", stats.TotalCalls7d, stats.EntriesWritten7d)
	}
	if len(stats.DailySeries) != 14 {
		t.Fatalf("DailySeries len = %d, want 14", len(stats.DailySeries))
	}
	// Index 13 = today (2 calls, 2 writes), index 11 = 2 days ago (24 calls, 0 writes), index 3 = 10 days ago (1 call, 1 write).
	if got := stats.DailySeries[13]; got.Date != "2026-11-21" || got.Calls != 2 || got.EntriesWritten != 2 {
		t.Fatalf("today bucket = %+v, want 2026-11-21 calls=2 writes=2", got)
	}
	if got := stats.DailySeries[11]; got.Date != "2026-11-19" || got.Calls != 24 || got.EntriesWritten != 0 {
		t.Fatalf("2-days-ago bucket = %+v, want 2026-11-19 calls=24 writes=0", got)
	}
	if got := stats.DailySeries[3]; got.Date != "2026-11-11" || got.Calls != 1 || got.EntriesWritten != 1 {
		t.Fatalf("10-days-ago bucket = %+v, want 2026-11-11 calls=1 writes=1", got)
	}

	// Verify per-key breakdown matches both key Name and key ID.
	byID := map[string]AgentKeyUsage{}
	for _, ku := range stats.ByKey {
		byID[ku.KeyID] = ku
	}
	if ku := byID[kActive.Key.KeyID]; ku.Calls != 26 || ku.EntriesWritten != 2 || ku.Status != agentauth.KeyStatusActive || ku.LastUsedAt == "" {
		t.Fatalf("active key usage = %+v, want calls=26 writes=2", ku)
	}
	if ku := byID[kPaused.Key.KeyID]; ku.Calls != 1 || ku.EntriesWritten != 1 || ku.Status != agentauth.KeyStatusPaused || ku.LastUsedAt == "" {
		t.Fatalf("paused key usage = %+v, want calls=1 writes=1", ku)
	}
	if ku := byID[kRevoked.Key.KeyID]; ku.Calls != 0 || ku.EntriesWritten != 0 || ku.Status != agentauth.KeyStatusRevoked {
		t.Fatalf("revoked key usage = %+v, want calls=0 writes=0", ku)
	}

	// RecentActivity capped at 25, newest first, excludes webview user rows.
	if len(stats.RecentActivity) != 25 {
		t.Fatalf("RecentActivity len = %d, want 25", len(stats.RecentActivity))
	}
	if stats.RecentActivity[0].Action != app.ActionEntryRecord || stats.RecentActivity[0].EntityType != "entry" || !strings.HasPrefix(stats.RecentActivity[0].EntityID, "led_") {
		t.Fatalf("newest recent_activity = %+v", stats.RecentActivity[0])
	}
	for _, item := range stats.RecentActivity {
		if strings.Contains(item.Action, "agent_auth.") || item.Action == app.ActionEntryConfirm {
			t.Fatalf("webview user event leaked into RecentActivity: %+v", item)
		}
	}
}
