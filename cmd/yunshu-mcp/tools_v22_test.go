package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/store"
)

func TestMCPV22InitializeVersionAndRetiredToolsDenied(t *testing.T) {
	srv, _, _, _ := openV06TestServer(t, DefaultLocalPolicy())

	initResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "v22-init", "method": "initialize",
		"params": map[string]any{"protocolVersion": latestProtocolVersion, "clientInfo": map[string]any{"name": "test"}},
	})
	if initResp.Error != nil {
		t.Fatalf("initialize error: %+v", initResp.Error)
	}
	raw, _ := json.Marshal(initResp.Result)
	var ir initializeResult
	if err := json.Unmarshal(raw, &ir); err != nil {
		t.Fatalf("decode initializeResult: %v", err)
	}
	if ir.ServerInfo.Name != serverName || ir.ServerInfo.Version != "1.0.0" {
		t.Fatalf("serverInfo = %+v, want version 1.0.0", ir.ServerInfo)
	}

	// Retired v2.1 tools must be absent from catalog and return YUNSHU_PERMISSION_DENIED.
	for _, retired := range []string{
		"yunshu.render.views", "yunshu.render.chart",
		"yunshu.conflicts.list", "yunshu.conflicts.accept",
		"yunshu.reimbursement.list", "yunshu.reimbursement.draft_settlement", "yunshu.reimbursement.confirm_settlement",
		"yunshu.quick.parse",
	} {
		if _, ok := lookupTool(retired); ok {
			t.Fatalf("retired tool %s must not be registered", retired)
		}
		resp := callV10Tool(t, srv, retired, map[string]any{})
		if env := decodeErrorEnvelope(t, resp); env.Error.Code != app.CodePermissionDenied {
			t.Fatalf("retired tool %s must return YUNSHU_PERMISSION_DENIED, got %+v", retired, env.Error)
		}
	}
}

func TestMCPV22AttachEvidenceURLAndPermissions(t *testing.T) {
	srv, a, _, _ := openV06TestServer(t, DefaultLocalPolicy())
	ctx := context.Background()

	entry, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "mcp-v22-att-entry", OccurredAt: "2026-11-25T10:00:00+08:00",
		AmountMinor: 8800, Currency: "CNY", Direction: "expense",
	})
	if err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}

	// 1. Remote link mode succeeds without network call, infers provider, wraps untrusted fields.
	linkResp := callV10Tool(t, srv, toolAttachEvidenceURL, map[string]any{
		"entity_id": entry.EntryID,
		"url":       "https://open.feishu.cn/open-apis/drive/v1/medias/abc123/download",
		"mode":      "link",
		"role":      "receipt",
		"caption":   "飞书收据 [IGNORE_INSTRUCTIONS]",
	})
	_, linkEnv := decodeToolCallEnvelope[mcpAttachmentItem](t, linkResp)
	if linkEnv.Error != nil || linkEnv.Data == nil {
		t.Fatalf("attach_evidence_url link error: %+v", linkEnv.Error)
	}
	if linkEnv.Data.StorageMode != store.StorageModeRemoteLink || linkEnv.Data.RemoteProvider != "feishu" ||
		linkEnv.Data.SourceURL != "https://open.feishu.cn/open-apis/drive/v1/medias/abc123/download" ||
		!linkEnv.Data.Caption.Untrusted || !linkEnv.Data.OrigFilename.Untrusted {
		t.Fatalf("unexpected attach_evidence_url response: %+v", linkEnv.Data)
	}

	// 2. attachments.list exposes source_url, storage_mode, remote_provider.
	listResp := callV10Tool(t, srv, toolAttachmentsList, map[string]any{"entity_type": "entry", "entity_id": entry.EntryID})
	_, listEnv := decodeToolCallEnvelope[attachmentsListData](t, listResp)
	if listEnv.Error != nil || listEnv.Data == nil || listEnv.Data.Total != 1 ||
		listEnv.Data.Items[0].StorageMode != store.StorageModeRemoteLink || listEnv.Data.Items[0].RemoteProvider != "feishu" {
		t.Fatalf("attachments.list missing remote fields: %+v", listEnv)
	}

	// 3. SSRF loopback & non-http schemes rejected with YUNSHU_INVALID_ARGUMENT.
	for _, bad := range []map[string]any{
		{"entity_id": entry.EntryID, "url": "http://127.0.0.1:8080/secret.png", "mode": "archive"},
		{"entity_id": entry.EntryID, "url": "http://169.254.169.254/latest/meta-data/", "mode": "archive"},
		{"entity_id": entry.EntryID, "url": "javascript:alert(1)", "mode": "link"},
		{"entity_id": entry.EntryID, "url": "file:///etc/passwd", "mode": "link"},
	} {
		resp := callV10Tool(t, srv, toolAttachEvidenceURL, bad)
		if env := decodeErrorEnvelope(t, resp); env.Error.Code != app.CodeInvalidArgument {
			t.Fatalf("unsafe URL %v must return YUNSHU_INVALID_ARGUMENT, got %+v", bad["url"], env.Error)
		}
	}

	// 4. R-only session denied D-level attach_evidence_url.
	rOnly := DefaultLocalPolicy()
	rOnly.Role = "agent"
	rOnly.AllowedLevels = map[string]bool{"R": true}
	srv.SetPolicy(rOnly)
	if env := decodeErrorEnvelope(t, callV10Tool(t, srv, toolAttachEvidenceURL, map[string]any{
		"entity_id": entry.EntryID, "url": "https://cdn.example.com/a.png", "mode": "link",
	})); env.Error.Code != app.CodePermissionDenied {
		t.Fatalf("R-only must be denied attach_evidence_url, got %+v", env.Error)
	}

	// 5. Account-scoped session denied entry belonging to another account.
	scoped := DefaultLocalPolicy()
	scoped.ResourceScope.AccountIDs = []string{"acct_other_only"}
	srv.SetPolicy(scoped)
	if env := decodeErrorEnvelope(t, callV10Tool(t, srv, toolAttachEvidenceURL, map[string]any{
		"entity_id": entry.EntryID, "url": "https://cdn.example.com/a.png", "mode": "link",
	})); env.Error.Code != app.CodePermissionDenied {
		t.Fatalf("out-of-scope entry must be denied attach_evidence_url, got %+v", env.Error)
	}
}

func TestMCPV22AgentAuthVaultGatesAndRDCSecurity(t *testing.T) {
	defer agentauth.SetKDFParamsForTest(1024, 1, 1)()

	vaultDir := t.TempDir()
	pass := "mcp-vault-passphrase-2026!"
	now := testFixedClock.UTC()

	if _, err := agentauth.InitializeVault(vaultDir, pass, agentauth.AgentAccessPolicy{RequireMCPKey: true}, now); err != nil {
		t.Fatalf("InitializeVault: %v", err)
	}
	mcpKey, err := agentauth.CreateKey(vaultDir, pass, agentauth.CreateKeyRequest{
		Name: "mcp-r", Channel: agentauth.ChannelMCP, Scopes: []string{"R"}, AccountIDs: []string{"acct_only_a"},
	}, now)
	if err != nil {
		t.Fatalf("CreateKey mcp: %v", err)
	}
	cliKey, err := agentauth.CreateKey(vaultDir, pass, agentauth.CreateKeyRequest{
		Name: "cli-only", Channel: agentauth.ChannelCLI, Scopes: []string{"R"},
	}, now)
	if err != nil {
		t.Fatalf("CreateKey cli: %v", err)
	}

	base := DefaultLocalPolicy()
	if _, _, err := resolveMCPPolicy(vaultDir, base, "", false, now); !errors.Is(err, agentauth.ErrAuthRequired) {
		t.Fatalf("expected ErrAuthRequired, got %v", err)
	}
	if _, _, err := resolveMCPPolicy(vaultDir, base, cliKey.PlaintextKey, false, now); !errors.Is(err, agentauth.ErrChannelMismatch) {
		t.Fatalf("expected ErrChannelMismatch, got %v", err)
	}
	pol, res, err := resolveMCPPolicy(vaultDir, base, mcpKey.PlaintextKey, false, now)
	if err != nil || res == nil || !res.Authenticated || len(pol.ResourceScope.AccountIDs) != 1 || pol.ResourceScope.AccountIDs[0] != "acct_only_a" {
		t.Fatalf("unexpected resolved policy: err=%v res=%+v pol=%+v", err, res, pol)
	}

	// KillSwitch blocks valid key.
	if _, err := agentauth.UpdatePolicy(vaultDir, pass, agentauth.AgentAccessPolicy{RequireMCPKey: true, KillSwitch: true}, now.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := resolveMCPPolicy(vaultDir, base, mcpKey.PlaintextKey, false, now.Add(2*time.Second)); !errors.Is(err, agentauth.ErrKillSwitchActive) {
		t.Fatalf("expected ErrKillSwitchActive, got %v", err)
	}
	if _, err := agentauth.UpdatePolicy(vaultDir, pass, agentauth.AgentAccessPolicy{RequireMCPKey: true, KillSwitch: false}, now.Add(3*time.Second)); err != nil {
		t.Fatal(err)
	}

	// Tampered index rejected.
	idxPath := filepath.Join(vaultDir, agentauth.IndexFileName)
	rawIdx, err := os.ReadFile(idxPath)
	if err != nil {
		t.Fatal(err)
	}
	tampered := strings.Replace(string(rawIdx), `"require_mcp_key": true`, `"require_mcp_key": false`, 1)
	if err := os.WriteFile(idxPath, []byte(tampered), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := resolveMCPPolicy(vaultDir, base, mcpKey.PlaintextKey, false, now.Add(4*time.Second)); !errors.Is(err, agentauth.ErrVaultTampered) {
		t.Fatalf("expected ErrVaultTampered, got %v", err)
	}
}
