package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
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

func buildTestWebTarGz(t *testing.T, html string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	hdr := &tar.Header{
		Name:     "index.html",
		Mode:     0o644,
		Size:     int64(len(html)),
		Typeflag: tar.TypeReg,
	}
	if err := tw.WriteHeader(hdr); err != nil {
		t.Fatalf("write tar header: %v", err)
	}
	if _, err := tw.Write([]byte(html)); err != nil {
		t.Fatalf("write tar body: %v", err)
	}
	_ = tw.Close()
	_ = gz.Close()
	return buf.Bytes()
}

func TestUpdatesServiceEndToEndWebOTAHotSwapAndRollback(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	pubB64 := base64.StdEncoding.EncodeToString(pub)

	archive := buildTestWebTarGz(t, "<!doctype html><html><body>OTA-v2</body></html>")
	sum := sha256.Sum256(archive)

	nextWebVer := updater.EngineVersion + "+web.2"
	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/stable/web-manifest.json":
			m := updater.WebManifest{
				Schema:                  1,
				Channel:                 "stable",
				WebVersion:              nextWebVer,
				EngineVersion:           updater.EngineVersion,
				MinEngineVersion:        updater.EngineVersion,
				SupportedContractHashes: []string{updater.RPCContractHash},
				PublishedAt:             time.Now().UTC().Format(time.RFC3339),
				Notes:                   "热更新界面优化",
				Bundle: updater.WebBundleArtifact{
					URL:       srvURL + "/bundles/yunshu-web.tar.gz",
					Size:      int64(len(archive)),
					SHA256:    hex.EncodeToString(sum[:]),
					Signature: updater.SignDigest(priv, sum[:]),
				},
			}
			m.ManifestSignature = updater.SignDigest(priv, m.CanonicalPayloadDigest())
			_ = json.NewEncoder(w).Encode(m)
		case "/bundles/yunshu-web.tar.gz":
			_, _ = w.Write(archive)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	svc := newUpdatesServiceWithKey(t.TempDir(), pubB64, false)
	svc.sourceFactory = func(_ context.Context, st updater.WebOTAState) (*updater.DualUpdateSource, bool) {
		return updater.NewDualUpdateSource(updater.SourceConfig{
			GitHubRepo:    "yeisme/yunshu",
			MirrorBaseURL: st.MirrorURL,
		}), false
	}

	var mountedDir atomic.Value
	var reloaded atomic.Bool
	var relaunched atomic.Bool
	svc.setFrontendFn = func(dir string) { mountedDir.Store(dir) }
	svc.reloadPageFn = func() { reloaded.Store(true) }
	svc.relaunchFn = func() { relaunched.Store(true) }

	// 1) Set mirror preference
	snap, err := svc.SetPreferences(UpdatePrefsRequest{
		Channel:      "stable",
		AutoApplyWeb: true,
		MirrorURL:    srvURL,
	})
	if err != nil {
		t.Fatalf("SetPreferences: %v", err)
	}
	if snap.MirrorURL != srvURL || snap.Channel != "stable" {
		t.Fatalf("unexpected prefs snap: %+v", snap)
	}

	// 2) Check finds compatible Web OTA
	res, err := svc.Check()
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if !res.HasUpdate || res.Status.AvailableWeb == nil || !res.Status.AvailableWeb.Compatible {
		t.Fatalf("expected compatible web update, got %+v", res)
	}

	// 3) ApplyWebUpdate downloads, verifies, mounts DirFS, and reloads
	afterApply, err := svc.ApplyWebUpdate()
	if err != nil {
		t.Fatalf("ApplyWebUpdate: %v", err)
	}
	if !afterApply.WebOTATrial || afterApply.WebVersion != nextWebVer {
		t.Fatalf("expected trial %s, got %+v", nextWebVer, afterApply)
	}
	dir, _ := mountedDir.Load().(string)
	rawHTML, err := os.ReadFile(filepath.Join(dir, "index.html"))
	if err != nil || string(rawHTML) != "<!doctype html><html><body>OTA-v2</body></html>" {
		t.Fatalf("mounted OTA html mismatch: %q err=%v", string(rawHTML), err)
	}

	// 4) AckWebBoot promotes trial -> active
	acked, err := svc.AckWebBoot("")
	if err != nil {
		t.Fatalf("AckWebBoot: %v", err)
	}
	if !acked.WebOTAActive || acked.WebOTATrial || acked.WebVersion != nextWebVer {
		t.Fatalf("expected active OTA after AckWebBoot, got %+v", acked)
	}

	// 5) RollbackWeb clears OTA and schedules relaunch
	rolled, err := svc.RollbackWeb()
	if err != nil {
		t.Fatalf("RollbackWeb: %v", err)
	}
	if rolled.WebOTAActive || rolled.WebVersion != updater.BuiltInWebVersion {
		t.Fatalf("expected built-in version after rollback, got %+v", rolled)
	}
	time.Sleep(250 * time.Millisecond)
	if !reloaded.Load() || !relaunched.Load() {
		t.Fatalf("expected reload=%v relaunch=%v", reloaded.Load(), relaunched.Load())
	}
}
