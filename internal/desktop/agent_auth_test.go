package desktop

import (
	"context"
	"strings"
	"testing"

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
