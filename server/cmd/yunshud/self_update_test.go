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
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/updater"
)

func TestYunshudSelfUpdateAndHealthzAutoRollback(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	pubB64 := base64.StdEncoding.EncodeToString(pub)

	newBin := []byte("yunshud-binary-v1.3.0")
	sum := sha256.Sum256(newBin)

	var healthOK atomic.Bool
	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/stable/cli-manifest.json":
			m := updater.CLIManifest{
				Schema:      1,
				Channel:     "stable",
				Version:     "1.3.0",
				PublishedAt: time.Now().UTC().Format(time.RFC3339),
				Targets: map[string]updater.SignedBinaryAsset{
					updater.BinaryTargetKey("yunshud"): {
						URL:       srvURL + "/bin/yunshud",
						Size:      int64(len(newBin)),
						SHA256:    hex.EncodeToString(sum[:]),
						Signature: updater.SignDigest(priv, sum[:]),
					},
				},
			}
			m.ManifestSignature = updater.SignDigest(priv, m.CanonicalPayloadDigest())
			_ = json.NewEncoder(w).Encode(m)
		case "/bin/yunshud":
			_, _ = w.Write(newBin)
		case "/v1/healthz":
			if healthOK.Load() {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"ok":true}`))
				return
			}
			http.Error(w, "unhealthy", http.StatusServiceUnavailable)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	tmp := t.TempDir()
	binPath := filepath.Join(tmp, "yunshud")
	_ = os.WriteFile(binPath, []byte("yunshud-binary-v1.0.0"), 0o755)
	_ = os.WriteFile(filepath.Join(tmp, "hub.db"), []byte("sqlite-hub-placeholder"), 0o600)

	// 1) Healthz failure MUST automatically roll back binary to v1.0.0
	healthOK.Store(false)
	var restarts atomic.Int32
	var out, errBuf bytes.Buffer
	cfg := runConfig{stdout: &out, stderr: &errBuf}
	opts := hubSelfUpdateOptions{
		pubKeyB64:      pubB64,
		currentVersion: "1.0.0",
		targetExecPath: binPath,
		restartFn: func(context.Context, string) error {
			restarts.Add(1)
			return nil
		},
		healthTimeout:  120 * time.Millisecond,
		healthInterval: 20 * time.Millisecond,
	}

	code := runHubSelfUpdate(context.Background(), []string{
		"--yes", "--restart", "--mirror", srvURL, "--data-dir", tmp, "--health-url", srvURL + "/v1/healthz", "--json",
	}, cfg, opts)
	if code == 0 {
		t.Fatalf("expected non-zero exit on failed healthz rollback, stdout=%s", out.String())
	}
	got, _ := os.ReadFile(binPath)
	if string(got) != "yunshud-binary-v1.0.0" {
		t.Fatalf("binary was NOT rolled back! content=%q", string(got))
	}
	if restarts.Load() != 2 {
		t.Fatalf("expected 2 restarts (apply + rollback), got %d", restarts.Load())
	}

	// 2) Healthy restart commits the upgraded binary cleanly
	healthOK.Store(true)
	out.Reset()
	errBuf.Reset()
	code = runHubSelfUpdate(context.Background(), []string{
		"--yes", "--restart", "--mirror", srvURL, "--data-dir", tmp, "--health-url", srvURL + "/v1/healthz", "--json",
	}, cfg, opts)
	if code != 0 {
		t.Fatalf("expected exit 0 when healthz healthy, got %d stderr=%s stdout=%s", code, errBuf.String(), out.String())
	}
	got, _ = os.ReadFile(binPath)
	if string(got) != string(newBin) {
		t.Fatalf("expected upgraded binary, got %q", string(got))
	}
}
