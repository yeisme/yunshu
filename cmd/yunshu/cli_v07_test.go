package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
)

func runCLIForV07Test(t *testing.T, dbPath string, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	fixedNow := time.Date(2026, 11, 25, 10, 0, 0, 0, model.Shanghai)
	fullArgs := append([]string{"--db", dbPath}, args...)
	code := runYunshu(context.Background(), fullArgs, cli.Options{
		Stdout: &stdout,
		Stderr: &stderr,
		Clock:  func() time.Time { return fixedNow },
		AppConfig: app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "cli",
			DefaultActorType:  "user",
			DefaultActorID:    "cli-user",
		},
	})
	return code, stdout.String(), stderr.String()
}

func TestV07AuthLifecycleAndCLIGates(t *testing.T) {
	defer agentauth.SetKDFParamsForTest(1024, 1, 1)()

	vaultDir := t.TempDir()
	dbPath := filepath.Join(t.TempDir(), "v07_auth.db")
	t.Setenv("YUNSHU_AGENT_VAULT_DIR", vaultDir)
	t.Setenv("YUNSHU_CLI_TOKEN", "")
	t.Setenv("YUNSHU_AGENT_KEY", "")
	t.Setenv("TEST_OWNER_PASS", "owner-master-passphrase-2026!")

	// 1. auth status before init
	code, out, errOut := runCLIForV07Test(t, dbPath, "auth", "status")
	if code != 0 {
		t.Fatalf("auth status before init failed: code=%d stderr=%s", code, errOut)
	}
	var stBefore agentauth.VaultStatus
	if err := json.Unmarshal([]byte(out), &stBefore); err != nil || stBefore.VaultInitialized {
		t.Fatalf("expected uninitialized vault, got err=%v out=%s", err, out)
	}

	// 2. auth init using --passphrase-env
	code, out, errOut = runCLIForV07Test(t, dbPath, "auth", "init", "--passphrase-env", "TEST_OWNER_PASS", "--require-mcp-key=true", "--require-cli-key=false")
	if code != 0 {
		t.Fatalf("auth init failed: code=%d stderr=%s", code, errOut)
	}
	var stInit agentauth.VaultStatus
	if err := json.Unmarshal([]byte(out), &stInit); err != nil || !stInit.VaultInitialized || !stInit.IndexValid {
		t.Fatalf("unexpected auth init status: err=%v out=%s", err, out)
	}

	// 3. auth pair CLI key & MCP key
	code, out, errOut = runCLIForV07Test(t, dbPath, "auth", "pair",
		"--name", "cli-automation",
		"--channel", "cli",
		"--scopes", "R,D",
		"--passphrase-env", "TEST_OWNER_PASS",
	)
	if code != 0 {
		t.Fatalf("auth pair cli failed: code=%d stderr=%s", code, errOut)
	}
	var cliPair struct {
		KeyID        string `json:"key_id"`
		PlaintextKey string `json:"plaintext_key"`
		Channel      string `json:"channel"`
	}
	if err := json.Unmarshal([]byte(out), &cliPair); err != nil || !strings.HasPrefix(cliPair.PlaintextKey, agentauth.PrefixCLI) {
		t.Fatalf("unexpected cli pair output: err=%v out=%s", err, out)
	}

	code, out, errOut = runCLIForV07Test(t, dbPath, "auth", "pair",
		"--name", "mcp-only-agent",
		"--channel", "mcp",
		"--scopes", "R",
		"--no-render",
		"--passphrase-env", "TEST_OWNER_PASS",
	)
	if code != 0 {
		t.Fatalf("auth pair mcp failed: code=%d stderr=%s", code, errOut)
	}
	var mcpPair struct {
		KeyID        string `json:"key_id"`
		PlaintextKey string `json:"plaintext_key"`
		AllowRender  bool   `json:"allow_render"`
	}
	if err := json.Unmarshal([]byte(out), &mcpPair); err != nil || !strings.HasPrefix(mcpPair.PlaintextKey, agentauth.PrefixMCP) || mcpPair.AllowRender {
		t.Fatalf("unexpected mcp pair output: err=%v out=%s", err, out)
	}

	// 4. Enable require-cli-key via auth policy
	code, out, errOut = runCLIForV07Test(t, dbPath, "auth", "policy",
		"--require-cli-key=true",
		"--passphrase-env", "TEST_OWNER_PASS",
	)
	if code != 0 {
		t.Fatalf("auth policy failed: code=%d stderr=%s", code, errOut)
	}
	var pol agentauth.AgentAccessPolicy
	if err := json.Unmarshal([]byte(out), &pol); err != nil || !pol.RequireCLIKey || !pol.RequireMCPKey {
		t.Fatalf("unexpected policy after update: err=%v out=%s", err, out)
	}

	// 5. Missing CLI key must fail with exit code 3 and YUNSHU_AUTH_INVALID_TOKEN
	code, out, _ = runCLIForV07Test(t, dbPath, "--json", "today")
	if code != cli.ExitPermissionDenied {
		t.Fatalf("expected exit 3 when require_cli_key=true without token, got %d out=%s", code, out)
	}
	if !strings.Contains(out, app.CodeAuthInvalidToken) {
		t.Fatalf("expected %s in error envelope, got %s", app.CodeAuthInvalidToken, out)
	}

	// version and auth status MUST remain accessible even when require_cli_key=true
	if code, _, errOut := runCLIForV07Test(t, dbPath, "version"); code != 0 {
		t.Fatalf("version must remain accessible without CLI key, got code=%d stderr=%s", code, errOut)
	}
	if code, _, errOut := runCLIForV07Test(t, dbPath, "auth", "status"); code != 0 {
		t.Fatalf("auth status must remain accessible without CLI key, got code=%d stderr=%s", code, errOut)
	}

	// 6. ys_mcp_ key rejected on CLI channel (exit 3 + YUNSHU_PERMISSION_DENIED)
	t.Setenv("YUNSHU_CLI_TOKEN", mcpPair.PlaintextKey)
	code, out, _ = runCLIForV07Test(t, dbPath, "--json", "today")
	if code != cli.ExitPermissionDenied || !strings.Contains(out, app.CodePermissionDenied) {
		t.Fatalf("ys_mcp_ key must be rejected on CLI channel with exit 3 & %s, got code=%d out=%s", app.CodePermissionDenied, code, out)
	}

	// 7. Valid ys_cli_ key succeeds
	t.Setenv("YUNSHU_CLI_TOKEN", cliPair.PlaintextKey)
	code, out, errOut = runCLIForV07Test(t, dbPath, "--json", "today")
	if code != 0 {
		t.Fatalf("valid YUNSHU_CLI_TOKEN should succeed, got code=%d out=%s stderr=%s", code, out, errOut)
	}

	// 8. Pause -> rejected; Resume -> succeeds
	if code, _, errOut := runCLIForV07Test(t, dbPath, "auth", "pause", "--id", cliPair.KeyID, "--passphrase-env", "TEST_OWNER_PASS"); code != 0 {
		t.Fatalf("auth pause failed: code=%d stderr=%s", code, errOut)
	}
	if code, out, _ := runCLIForV07Test(t, dbPath, "--json", "today"); code != cli.ExitPermissionDenied {
		t.Fatalf("paused CLI key must fail with exit 3, got code=%d out=%s", code, out)
	}
	if code, _, errOut := runCLIForV07Test(t, dbPath, "auth", "resume", "--id", cliPair.KeyID, "--passphrase-env", "TEST_OWNER_PASS"); code != 0 {
		t.Fatalf("auth resume failed: code=%d stderr=%s", code, errOut)
	}
	if code, _, errOut := runCLIForV07Test(t, dbPath, "--json", "today"); code != 0 {
		t.Fatalf("resumed CLI key should succeed, got code=%d stderr=%s", code, errOut)
	}

	// 9. Rotate -> old key fails, new key succeeds
	code, out, errOut = runCLIForV07Test(t, dbPath, "auth", "rotate", "--id", cliPair.KeyID, "--passphrase-env", "TEST_OWNER_PASS")
	if code != 0 {
		t.Fatalf("auth rotate failed: code=%d stderr=%s", code, errOut)
	}
	var rotated struct {
		PlaintextKey string `json:"plaintext_key"`
	}
	if err := json.Unmarshal([]byte(out), &rotated); err != nil || rotated.PlaintextKey == "" || rotated.PlaintextKey == cliPair.PlaintextKey {
		t.Fatalf("unexpected rotate output: err=%v out=%s", err, out)
	}
	if code, _, _ := runCLIForV07Test(t, dbPath, "--json", "today"); code != cli.ExitPermissionDenied {
		t.Fatalf("old key after rotate must fail with exit 3, got %d", code)
	}
	t.Setenv("YUNSHU_CLI_TOKEN", rotated.PlaintextKey)
	if code, _, errOut := runCLIForV07Test(t, dbPath, "--json", "today"); code != 0 {
		t.Fatalf("new rotated key should succeed, got code=%d stderr=%s", code, errOut)
	}

	// 10. KillSwitch rejects even valid CLI key
	if code, _, errOut := runCLIForV07Test(t, dbPath, "auth", "policy", "--kill-switch=true", "--passphrase-env", "TEST_OWNER_PASS"); code != 0 {
		t.Fatalf("enable kill-switch failed: code=%d stderr=%s", code, errOut)
	}
	code, out, _ = runCLIForV07Test(t, dbPath, "--json", "today")
	if code != cli.ExitPermissionDenied || !strings.Contains(out, app.CodePermissionDenied) {
		t.Fatalf("kill switch must reject CLI with exit 3 & %s, got code=%d out=%s", app.CodePermissionDenied, code, out)
	}
	if code, _, errOut := runCLIForV07Test(t, dbPath, "auth", "policy", "--kill-switch=false", "--passphrase-env", "TEST_OWNER_PASS"); code != 0 {
		t.Fatalf("disable kill-switch failed: code=%d stderr=%s", code, errOut)
	}

	// 11. Revoke -> permanently rejected
	if code, _, errOut := runCLIForV07Test(t, dbPath, "auth", "revoke", "--id", cliPair.KeyID, "--passphrase-env", "TEST_OWNER_PASS"); code != 0 {
		t.Fatalf("auth revoke failed: code=%d stderr=%s", code, errOut)
	}
	if code, _, _ := runCLIForV07Test(t, dbPath, "--json", "today"); code != cli.ExitPermissionDenied {
		t.Fatalf("revoked key must fail with exit 3, got %d", code)
	}

	// 12. auth scopes list returns masked v2 keys
	code, out, errOut = runCLIForV07Test(t, dbPath, "auth", "scopes", "list")
	if code != 0 || !strings.Contains(out, cliPair.KeyID) || strings.Contains(out, rotated.PlaintextKey) {
		t.Fatalf("auth scopes list failed or leaked secret: code=%d out=%s stderr=%s", code, out, errOut)
	}
}

func TestV07RenderCLIListSVGAndPNG(t *testing.T) {
	vaultDir := t.TempDir()
	dbPath := filepath.Join(t.TempDir(), "v07_render.db")
	t.Setenv("YUNSHU_AGENT_VAULT_DIR", vaultDir)
	t.Setenv("YUNSHU_CLI_TOKEN", "")
	t.Setenv("YUNSHU_AGENT_KEY", "")

	// Seed a confirmed ledger entry so charts have real data.
	code, out, errOut := runCLIForV07Test(t, dbPath, "ledger", "add", "--amount", "128.5", "--date", "2026-11-24", "--merchant", "星巴克", "--yes", "--json")
	if code != 0 {
		t.Fatalf("seed ledger add failed: code=%d out=%s stderr=%s", code, out, errOut)
	}
	var addEnv model.Envelope[app.WriteResult]
	if err := json.Unmarshal([]byte(out), &addEnv); err != nil || addEnv.Data == nil {
		t.Fatalf("decode add envelope: err=%v out=%s", err, out)
	}
	if code, _, errOut := runCLIForV07Test(t, dbPath, "ledger", "confirm", addEnv.Data.EntryID, "--yes"); code != 0 {
		t.Fatalf("seed confirm failed: code=%d stderr=%s", code, errOut)
	}

	// 1. render list --json
	code, out, errOut = runCLIForV07Test(t, dbPath, "render", "list", "--json")
	if code != 0 {
		t.Fatalf("render list failed: code=%d stderr=%s", code, errOut)
	}
	var listEnv model.Envelope[struct {
		Views []map[string]any `json:"views"`
		Total int              `json:"total"`
	}]
	if err := json.Unmarshal([]byte(out), &listEnv); err != nil || listEnv.Data == nil || listEnv.Data.Total != 10 {
		t.Fatalf("expected 10 views from render list, got err=%v out=%s", err, out)
	}

	// 2. render monthly_overview --format svg --out <path> --json
	svgOut := filepath.Join(t.TempDir(), "overview.svg")
	code, out, errOut = runCLIForV07Test(t, dbPath, "render", "monthly_overview", "--period", "2026-11", "--format", "svg", "--theme", "dark", "--width", "1080", "--out", svgOut, "--redact", "--json")
	if code != 0 {
		t.Fatalf("render svg failed: code=%d out=%s stderr=%s", code, out, errOut)
	}
	var svgEnv model.Envelope[cliRenderOutput]
	if err := json.Unmarshal([]byte(out), &svgEnv); err != nil || svgEnv.Data == nil {
		t.Fatalf("decode svg render envelope: err=%v out=%s", err, out)
	}
	if svgEnv.Data.Format != "svg" || svgEnv.Data.MimeType != "image/svg+xml" || svgEnv.Data.Path != svgOut || svgEnv.Data.Bytes <= 0 {
		t.Fatalf("unexpected svg render metadata: %+v", svgEnv.Data)
	}
	svgBytes, err := os.ReadFile(svgOut)
	if err != nil || !strings.Contains(string(svgBytes), "<svg") {
		t.Fatalf("expected valid SVG file at %s, err=%v", svgOut, err)
	}

	// 3. render monthly_overview --format png (default temp path) on darwin
	if runtime.GOOS == "darwin" {
		code, out, errOut = runCLIForV07Test(t, dbPath, "render", "monthly_overview", "--period", "2026-11", "--format", "png", "--json")
		if code != 0 {
			t.Fatalf("render png failed on darwin: code=%d out=%s stderr=%s", code, out, errOut)
		}
		var pngEnv model.Envelope[cliRenderOutput]
		if err := json.Unmarshal([]byte(out), &pngEnv); err != nil || pngEnv.Data == nil {
			t.Fatalf("decode png render envelope: err=%v out=%s", err, out)
		}
		defer os.Remove(pngEnv.Data.Path)
		if pngEnv.Data.Format != "png" || pngEnv.Data.MimeType != "image/png" || pngEnv.Data.Bytes <= 0 {
			t.Fatalf("unexpected png render metadata: %+v", pngEnv.Data)
		}
		pngBytes, err := os.ReadFile(pngEnv.Data.Path)
		if err != nil || len(pngBytes) < 8 || string(pngBytes[:8]) != "\x89PNG\r\n\x1a\n" {
			t.Fatalf("expected valid PNG magic header at %s, err=%v len=%d", pngEnv.Data.Path, err, len(pngBytes))
		}
	}
}
