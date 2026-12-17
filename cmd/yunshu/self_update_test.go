package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"yunshu/internal/cli"
	"yunshu/internal/store"
	"yunshu/internal/updater"
)

func TestCLISelfUpdateCheckAndAtomicSwapWithMCPAndBackup(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	pubB64 := base64.StdEncoding.EncodeToString(pub)

	newCLI := []byte("#!/bin/sh\necho yunshu-1.2.0\n")
	newMCP := []byte("#!/bin/sh\necho yunshu-mcp-1.2.0\n")
	cliSum := sha256.Sum256(newCLI)
	mcpSum := sha256.Sum256(newMCP)

	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/stable/cli-manifest.json":
			m := updater.CLIManifest{
				Schema:      1,
				Channel:     "stable",
				Version:     "1.2.0",
				PublishedAt: time.Now().UTC().Format(time.RFC3339),
				Notes:       "CLI 自更新测试",
				Targets: map[string]updater.SignedBinaryAsset{
					updater.BinaryTargetKey("yunshu"): {
						URL:       srvURL + "/bin/yunshu",
						Size:      int64(len(newCLI)),
						SHA256:    hex.EncodeToString(cliSum[:]),
						Signature: updater.SignDigest(priv, cliSum[:]),
					},
					updater.BinaryTargetKey("yunshu-mcp"): {
						URL:       srvURL + "/bin/yunshu-mcp",
						Size:      int64(len(newMCP)),
						SHA256:    hex.EncodeToString(mcpSum[:]),
						Signature: updater.SignDigest(priv, mcpSum[:]),
					},
				},
			}
			m.ManifestSignature = updater.SignDigest(priv, m.CanonicalPayloadDigest())
			_ = json.NewEncoder(w).Encode(m)
		case "/bin/yunshu":
			_, _ = w.Write(newCLI)
		case "/bin/yunshu-mcp":
			_, _ = w.Write(newMCP)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "ledger.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatalf("open test store: %v", err)
	}
	_ = st.Close()

	cliBin := filepath.Join(tmp, "yunshu")
	mcpBin := filepath.Join(tmp, "yunshu-mcp")
	_ = os.WriteFile(cliBin, []byte("old-cli"), 0o755)
	_ = os.WriteFile(mcpBin, []byte("old-mcp"), 0o755)

	opts := selfUpdateOptions{
		pubKeyB64:      pubB64,
		currentVersion: "1.0.0",
		targetExecPath: cliBin,
		mcpExecPath:    mcpBin,
	}

	// 1) --check must report update available without touching binaries
	var out, errBuf bytes.Buffer
	code := runSelfUpdateWithOptions(context.Background(), []string{"--check", "--mirror", srvURL, "--json"}, dbPath, true, &out, &errBuf, opts)
	if code != cli.ExitOK {
		t.Fatalf("--check exit=%d stderr=%s stdout=%s", code, errBuf.String(), out.String())
	}
	var checkRep selfUpdateReport
	if err := json.Unmarshal(out.Bytes(), &checkRep); err != nil {
		t.Fatalf("decode check json: %v", err)
	}
	if !checkRep.UpdateNeeded || checkRep.Applied || checkRep.LatestVersion != "1.2.0" {
		t.Fatalf("unexpected check report: %+v", checkRep)
	}
	rawOld, _ := os.ReadFile(cliBin)
	if string(rawOld) != "old-cli" {
		t.Fatalf("--check mutated binary: %q", string(rawOld))
	}

	// 2) --yes --with-mcp must back up DB and atomically swap both binaries
	out.Reset()
	errBuf.Reset()
	code = runSelfUpdateWithOptions(context.Background(), []string{"--yes", "--with-mcp", "--mirror", srvURL, "--json"}, dbPath, true, &out, &errBuf, opts)
	if code != cli.ExitOK {
		t.Fatalf("--yes exit=%d stderr=%s stdout=%s", code, errBuf.String(), out.String())
	}
	var applyRep selfUpdateReport
	if err := json.Unmarshal(out.Bytes(), &applyRep); err != nil {
		t.Fatalf("decode apply json: %v", err)
	}
	if !applyRep.Applied || applyRep.BackupPath == "" || len(applyRep.UpdatedPaths) != 2 {
		t.Fatalf("unexpected apply report: %+v", applyRep)
	}
	if _, err := os.Stat(applyRep.BackupPath); err != nil {
		t.Fatalf("expected pre-update DB snapshot at %s: %v", applyRep.BackupPath, err)
	}
	gotCLI, _ := os.ReadFile(cliBin)
	gotMCP, _ := os.ReadFile(mcpBin)
	if string(gotCLI) != string(newCLI) || string(gotMCP) != string(newMCP) {
		t.Fatalf("swapped binaries mismatch: cli=%q mcp=%q", gotCLI, gotMCP)
	}
}
