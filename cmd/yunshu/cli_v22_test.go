package main

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func TestCLILedgerAttachRemoteEvidenceAndSSRF(t *testing.T) {
	run := v10CLI(t)
	db := filepath.Join(t.TempDir(), "remote_attach.db")
	t.Setenv("YUNSHU_DB", db)

	rec := cliV10Data[app.WriteResult](t, run(0, "ledger", "add", "--amount", "45.00", "--date", "2026-01-01", "--merchant", "星巴克", "--yes", "--json"))

	// 1. Dry-run preview does not persist.
	dryOut := run(0, "ledger", "attach", "--entry", rec.EntryID, "--url", "https://open.feishu.cn/media/receipt.png", "--mode", "link", "--role", "receipt", "--dry-run", "--json")
	if !strings.Contains(dryOut, `"dry_run":true`) {
		t.Fatalf("expected dry_run JSON, got %s", dryOut)
	}

	// 2. Link mode attaches remote URL cleanly without network fetch.
	linkOut := run(0, "ledger", "attach", "--entry", rec.EntryID, "--url", "https://open.feishu.cn/media/receipt.png", "--mode", "link", "--role", "receipt", "--caption", "飞书凭证", "--json")
	att := cliV10Data[store.AttachmentItem](t, linkOut)
	if att.LinkID == "" || att.StorageMode != store.StorageModeRemoteLink || att.RemoteProvider != "feishu" || att.SourceURL != "https://open.feishu.cn/media/receipt.png" || att.Role != "receipt" {
		t.Fatalf("unexpected remote link attachment: %+v", att)
	}

	// 3. Invalid schemes rejected in link mode.
	for _, bad := range []string{"javascript:alert(1)", "file:///etc/passwd", "data:image/png;base64,abc"} {
		run(cli.ExitInvalidInput, "ledger", "attach", "--entry", rec.EntryID, "--url", bad, "--mode", "link", "--role", "receipt")
	}

	// 4. SSRF targets rejected in archive mode (default).
	for _, ssrf := range []string{"http://127.0.0.1/a.png", "http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/receipt.png", "http://[::1]/a.png"} {
		run(cli.ExitInvalidInput, "ledger", "attach", "--entry", rec.EntryID, "--url", ssrf, "--mode", "archive", "--role", "receipt")
	}

	// 5. R-only CLI key cannot execute ledger attach (requires D scope).
	defer agentauth.SetKDFParamsForTest(1024, 1, 1)()
	t.Setenv("TEST_V22_PASS", "v22-passphrase-test!")
	run(0, "auth", "init", "--passphrase-env", "TEST_V22_PASS", "--require-cli-key=true")
	pairOut := run(0, "auth", "pair", "--name", "ro-cli", "--channel", "cli", "--scopes", "R", "--passphrase-env", "TEST_V22_PASS")
	var pair struct {
		PlaintextKey string `json:"plaintext_key"`
	}
	if err := json.Unmarshal([]byte(pairOut), &pair); err != nil || pair.PlaintextKey == "" {
		t.Fatalf("decode pair: %v (%s)", err, pairOut)
	}
	t.Setenv("YUNSHU_CLI_TOKEN", pair.PlaintextKey)
	run(cli.ExitPermissionDenied, "ledger", "attach", "--entry", rec.EntryID, "--url", "https://open.feishu.cn/media/x.png", "--mode", "link", "--role", "receipt")

	// 6. R-only CLI key CAN execute read-only audit verify and audit chain remains intact.
	verifyOut := run(0, "audit", "verify", "--json")
	t.Setenv("YUNSHU_CLI_TOKEN", "")
	rep := cliV10Data[app.AuditChainReport](t, verifyOut)
	if !rep.Valid {
		t.Fatalf("audit chain invalid: %+v", rep)
	}
	_ = model.StateComplete
}
