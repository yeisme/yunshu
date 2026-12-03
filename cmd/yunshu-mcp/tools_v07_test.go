package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/render"
)

func TestMCPV07RenderViewsAndChartNativeImage(t *testing.T) {
	srv, a, _ := openTestServer(t, DefaultLocalPolicy())
	ctx := context.Background()

	// Seed a confirmed expense entry so charts contain live data.
	merch := "秘密餐厅VIP"
	res, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "v07-render-seed-1",
		ActorType:      "user",
		ActorID:        "owner",
		Entrypoint:     "ui",
		OccurredAt:     "2026-11-24T12:00:00+08:00",
		AmountMinor:    9800,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   &merch,
		Status:         "pending",
	})
	if err != nil {
		t.Fatalf("seed entry: %v", err)
	}
	tok, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
		Action:           app.ActionConfirmLedger,
		TargetID:         res.EntryID,
		ExpectedRevision: res.Revision,
		ActorType:        "user",
		ActorID:          "owner",
		Entrypoint:       "ui",
	})
	if err != nil {
		t.Fatalf("issue confirm token: %v", err)
	}
	if _, err := a.ConfirmLedgerDraft(ctx, app.ConfirmLedgerDraftRequest{
		DraftID:           res.EntryID,
		ConfirmationToken: tok.Token,
		ExpectedRevision:  res.Revision,
		ActorType:         "user",
		ActorID:           "owner",
		Entrypoint:        "ui",
	}); err != nil {
		t.Fatalf("confirm seed entry: %v", err)
	}
	if res.EntryID == "" {
		t.Fatal("expected entry id")
	}

	// 1. yunshu.render.views returns all 10 views.
	viewsResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0",
		"id":      "v07-views",
		"method":  "tools/call",
		"params":  map[string]any{"name": toolRenderViews, "arguments": map[string]any{}},
	})
	_, viewsEnv := decodeToolCallEnvelope[renderViewsData](t, viewsResp)
	if viewsEnv.Error != nil || viewsEnv.Data == nil || viewsEnv.Data.Total != 10 || len(viewsEnv.Data.Views) != 10 {
		t.Fatalf("expected 10 render views, got env=%+v", viewsEnv)
	}

	// 2. yunshu.render.chart SVG with AllowSensitive=false auto-redacts merchant name & writes safe out_path.
	svgPath := filepath.Join(t.TempDir(), "cat.svg")
	svgResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0",
		"id":      "v07-chart-svg",
		"method":  "tools/call",
		"params": map[string]any{
			"name": toolRenderChart,
			"arguments": map[string]any{
				"view":     string(render.ViewCategoryBreakdown),
				"period":   "2026-11",
				"format":   "svg",
				"theme":    "dark",
				"width":    1080,
				"out_path": svgPath,
			},
		},
	})
	_, svgEnv := decodeToolCallEnvelope[renderChartData](t, svgResp)
	if svgEnv.Error != nil || svgEnv.Data == nil {
		t.Fatalf("svg chart failed: %+v", svgEnv.Error)
	}
	if svgEnv.Data.Format != "svg" || svgEnv.Data.OutPath != svgPath || !strings.Contains(svgEnv.Data.SVG, "<svg") {
		t.Fatalf("unexpected svg chart payload: %+v", svgEnv.Data)
	}
	if strings.Contains(svgEnv.Data.SVG, "秘密餐厅VIP") {
		t.Fatal("merchant name leaked in SVG when AllowSensitive=false")
	}
	if !strings.Contains(svgEnv.DataScope, "redacted=true") {
		t.Fatalf("expected redacted=true in data_scope, got %q", svgEnv.DataScope)
	}
	if rawFile, err := os.ReadFile(svgPath); err != nil || !strings.Contains(string(rawFile), "<svg") {
		t.Fatalf("expected SVG written to out_path %s, err=%v", svgPath, err)
	}

	// 3. yunshu.render.chart PNG attaches native MCP image content block (darwin).
	if runtime.GOOS == "darwin" {
		pngResp := sendRPC(t, srv, map[string]any{
			"jsonrpc": "2.0",
			"id":      "v07-chart-png",
			"method":  "tools/call",
			"params": map[string]any{
				"name": toolRenderChart,
				"arguments": map[string]any{
					"view":   string(render.ViewMonthlyOverview),
					"period": "2026-11",
					"format": "png",
				},
			},
		})
		rawRes, _ := json.Marshal(pngResp.Result)
		var callRes callToolResult
		if err := json.Unmarshal(rawRes, &callRes); err != nil {
			t.Fatalf("decode callToolResult: %v", err)
		}
		if callRes.IsError || len(callRes.Content) != 2 {
			t.Fatalf("expected 2 content blocks (text + image), got isError=%v len=%d", callRes.IsError, len(callRes.Content))
		}
		if callRes.Content[0].Type != "text" {
			t.Fatalf("content[0] must be text, got %+v", callRes.Content[0])
		}
		imgBlock := callRes.Content[1]
		if imgBlock.Type != "image" || imgBlock.MimeType != "image/png" || imgBlock.Data == "" {
			t.Fatalf("content[1] must be native MCP image/png block, got %+v", imgBlock)
		}
		decodedPNG, err := base64.StdEncoding.DecodeString(imgBlock.Data)
		if err != nil || len(decodedPNG) < 8 || string(decodedPNG[:8]) != "\x89PNG\r\n\x1a\n" {
			t.Fatalf("content[1].data is not a valid base64 PNG: err=%v len=%d", err, len(decodedPNG))
		}
	}
}

func TestMCPV07AgentAuthVaultGatesAndAllowRender(t *testing.T) {
	defer agentauth.SetKDFParamsForTest(1024, 1, 1)()

	vaultDir := t.TempDir()
	pass := "mcp-vault-passphrase-2026!"
	now := testFixedClock.UTC()

	// Initialize encrypted v2 vault with require_mcp_key=true.
	if _, err := agentauth.InitializeVault(vaultDir, pass, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		RequireCLIKey: false,
		KillSwitch:    false,
	}, now); err != nil {
		t.Fatalf("InitializeVault: %v", err)
	}

	// Issue an MCP key with AllowRender=false and scoped AccountIDs.
	mcpNoRender, err := agentauth.CreateKey(vaultDir, pass, agentauth.CreateKeyRequest{
		Name:           "mcp-norender",
		Channel:        agentauth.ChannelMCP,
		Scopes:         []string{"R"},
		AccountIDs:     []string{"acct_only_a"},
		AllowSensitive: false,
		AllowRender:    false,
	}, now)
	if err != nil {
		t.Fatalf("CreateKey mcp-norender: %v", err)
	}

	// Issue a CLI-only key.
	cliKey, err := agentauth.CreateKey(vaultDir, pass, agentauth.CreateKeyRequest{
		Name:        "cli-only",
		Channel:     agentauth.ChannelCLI,
		Scopes:      []string{"R"},
		AllowRender: true,
	}, now)
	if err != nil {
		t.Fatalf("CreateKey cli-only: %v", err)
	}

	base := DefaultLocalPolicy()

	// 1. Missing token rejected with ErrAuthRequired when require_mcp_key=true.
	if _, _, err := resolveMCPPolicy(vaultDir, base, "", false, now); !errors.Is(err, agentauth.ErrAuthRequired) {
		t.Fatalf("expected ErrAuthRequired without token, got %v", err)
	}

	// 2. CLI-only key rejected on MCP channel with ErrChannelMismatch.
	if _, _, err := resolveMCPPolicy(vaultDir, base, cliKey.PlaintextKey, false, now); !errors.Is(err, agentauth.ErrChannelMismatch) {
		t.Fatalf("expected ErrChannelMismatch for ys_cli_ on MCP, got %v", err)
	}

	// 3. Valid MCP key with AllowRender=false resolves Policy and denies yunshu.render.chart.
	pol, res, err := resolveMCPPolicy(vaultDir, base, mcpNoRender.PlaintextKey, false, now)
	if err != nil || res == nil || !res.Authenticated {
		t.Fatalf("expected authenticated policy, got err=%v res=%+v", err, res)
	}
	if pol.RenderAllowed() || pol.AllowSensitive || len(pol.ResourceScope.AccountIDs) != 1 || pol.ResourceScope.AccountIDs[0] != "acct_only_a" {
		t.Fatalf("unexpected resolved policy: %+v", pol)
	}
	srv, _, _ := openTestServer(t, pol)
	deniedResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0",
		"id":      "deny-render",
		"method":  "tools/call",
		"params": map[string]any{
			"name":      toolRenderChart,
			"arguments": map[string]any{"view": "monthly_overview", "format": "svg"},
		},
	})
	if env := decodeErrorEnvelope(t, deniedResp); env.Error.Code != app.CodePermissionDenied {
		t.Fatalf("AllowRender=false must deny yunshu.render.chart with YUNSHU_PERMISSION_DENIED, got %+v", env.Error)
	}

	// 4. KillSwitch rejects even valid MCP key.
	if _, err := agentauth.UpdatePolicy(vaultDir, pass, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		KillSwitch:    true,
	}, now.Add(time.Second)); err != nil {
		t.Fatalf("UpdatePolicy kill_switch=true: %v", err)
	}
	if _, _, err := resolveMCPPolicy(vaultDir, base, mcpNoRender.PlaintextKey, false, now.Add(2*time.Second)); !errors.Is(err, agentauth.ErrKillSwitchActive) {
		t.Fatalf("expected ErrKillSwitchActive, got %v", err)
	}
	if _, err := agentauth.UpdatePolicy(vaultDir, pass, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		KillSwitch:    false,
	}, now.Add(3*time.Second)); err != nil {
		t.Fatalf("UpdatePolicy kill_switch=false: %v", err)
	}

	// 5. Tampered agent_vault.idx.json rejected with ErrVaultTampered.
	idxPath := filepath.Join(vaultDir, agentauth.IndexFileName)
	rawIdx, err := os.ReadFile(idxPath)
	if err != nil {
		t.Fatalf("read idx: %v", err)
	}
	tampered := strings.Replace(string(rawIdx), `"require_mcp_key": true`, `"require_mcp_key": false`, 1)
	if err := os.WriteFile(idxPath, []byte(tampered), 0o600); err != nil {
		t.Fatalf("write tampered idx: %v", err)
	}
	if _, _, err := resolveMCPPolicy(vaultDir, base, mcpNoRender.PlaintextKey, false, now.Add(4*time.Second)); !errors.Is(err, agentauth.ErrVaultTampered) {
		t.Fatalf("expected ErrVaultTampered on tampered index, got %v", err)
	}
}
