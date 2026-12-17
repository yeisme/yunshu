package updater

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
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func mustTestKeypair(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey, string) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ed25519 key: %v", err)
	}
	return pub, priv, base64.StdEncoding.EncodeToString(pub)
}

type tarEntry struct {
	name     string
	body     string
	typeflag byte
	linkname string
}

func buildTarGz(t *testing.T, entries []tarEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		tf := e.typeflag
		if tf == 0 {
			tf = tar.TypeReg
		}
		hdr := &tar.Header{
			Name:     e.name,
			Mode:     0o644,
			Size:     int64(len(e.body)),
			Typeflag: tf,
			Linkname: e.linkname,
		}
		if tf == tar.TypeDir {
			hdr.Mode = 0o755
			hdr.Size = 0
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatalf("write tar header %s: %v", e.name, err)
		}
		if tf == tar.TypeReg && len(e.body) > 0 {
			if _, err := tw.Write([]byte(e.body)); err != nil {
				t.Fatalf("write tar body %s: %v", e.name, err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatalf("close tar: %v", err)
	}
	if err := gz.Close(); err != nil {
		t.Fatalf("close gzip: %v", err)
	}
	return buf.Bytes()
}

func signWebBundleManifest(priv ed25519.PrivateKey, archive []byte, webVer, minEngine string, hashes []string, url string) WebManifest {
	sum := sha256.Sum256(archive)
	m := WebManifest{
		Schema:                  1,
		Channel:                 string(ChannelStable),
		WebVersion:              webVer,
		EngineVersion:           minEngine,
		MinEngineVersion:        minEngine,
		SupportedContractHashes: hashes,
		PublishedAt:             time.Now().UTC().Format(time.RFC3339),
		Notes:                   "UI hotfix",
		Bundle: WebBundleArtifact{
			URL:       url,
			Size:      int64(len(archive)),
			SHA256:    hex.EncodeToString(sum[:]),
			Signature: SignDigest(priv, sum[:]),
		},
	}
	m.ManifestSignature = SignDigest(priv, m.CanonicalPayloadDigest())
	return m
}

func TestDefaultPublicKeyValid(t *testing.T) {
	pub, err := ParsePublicKey(DefaultPublicKey)
	if err != nil {
		t.Fatalf("DefaultPublicKey invalid: %v", err)
	}
	if len(pub) != ed25519.PublicKeySize {
		t.Fatalf("unexpected pubkey length %d", len(pub))
	}
}

func TestCompareVersions(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"1.0.0", "1.0.0", 0},
		{"v1.0.0", "1.0.0", 0},
		{"1.0.0", "1.0.0+web.1", -1},
		{"1.0.0+web.1", "1.0.0+web.2", -1},
		{"1.0.0+web.10", "1.0.0+web.2", 1},
		{"1.0.1-beta.1", "1.0.1-beta.2", -1},
		{"1.0.1-beta.2", "1.0.1", -1},
		{"1.0.1", "1.0.0+web.99", 1},
		{"1.2.0", "1.10.0", -1},
	}
	for _, tc := range cases {
		if got := CompareVersions(tc.a, tc.b); got != tc.want {
			t.Errorf("CompareVersions(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}
}

func TestCopyAndVerifyAndTamperRejection(t *testing.T) {
	pub, priv, _ := mustTestKeypair(t)
	payload := []byte("signed release payload bytes")
	sum := sha256.Sum256(payload)
	sig := SignDigest(priv, sum[:])

	var out bytes.Buffer
	n, gotHex, err := CopyAndVerify(&out, bytes.NewReader(payload), 1024, hex.EncodeToString(sum[:]), sig, pub)
	if err != nil {
		t.Fatalf("CopyAndVerify valid failed: %v", err)
	}
	if n != int64(len(payload)) || gotHex != hex.EncodeToString(sum[:]) {
		t.Fatalf("unexpected copy metadata: n=%d hex=%s", n, gotHex)
	}

	// Tampered 1 byte must fail digest check
	tampered := append([]byte(nil), payload...)
	tampered[0] ^= 0xff
	out.Reset()
	if _, _, err := CopyAndVerify(&out, bytes.NewReader(tampered), 1024, hex.EncodeToString(sum[:]), sig, pub); !errors.Is(err, ErrDigestMismatch) {
		t.Fatalf("expected ErrDigestMismatch, got %v", err)
	}

	// Tampered payload with updated hex digest but original signature must fail Ed25519 verification
	tamperedSum := sha256.Sum256(tampered)
	out.Reset()
	if _, _, err := CopyAndVerify(&out, bytes.NewReader(tampered), 1024, hex.EncodeToString(tamperedSum[:]), sig, pub); !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature, got %v", err)
	}

	// Wrong public key must fail
	otherPub, _, _ := mustTestKeypair(t)
	out.Reset()
	if _, _, err := CopyAndVerify(&out, bytes.NewReader(payload), 1024, hex.EncodeToString(sum[:]), sig, otherPub); !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature for wrong pubkey, got %v", err)
	}

	// Oversized payload must fail
	out.Reset()
	if _, _, err := CopyAndVerify(&out, bytes.NewReader(payload), 4, hex.EncodeToString(sum[:]), sig, pub); !errors.Is(err, ErrPayloadTooLarge) {
		t.Fatalf("expected ErrPayloadTooLarge, got %v", err)
	}
}

func TestWebManifestSignatureAndCompatibility(t *testing.T) {
	pub, priv, _ := mustTestKeypair(t)
	archive := buildTarGz(t, []tarEntry{{name: "index.html", body: "<html>v2</html>"}})
	m := signWebBundleManifest(priv, archive, "1.0.0+web.2", "1.0.0", []string{"aaaa1111bbbb2222"}, "https://example.invalid/bundle.tar.gz")

	if err := m.VerifyManifestSignature(pub); err != nil {
		t.Fatalf("valid manifest signature failed: %v", err)
	}

	// Tampering min_engine_version must break manifest signature
	tampered := m
	tampered.MinEngineVersion = "0.9.0"
	if err := tampered.VerifyManifestSignature(pub); !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature after tampering min_engine_version, got %v", err)
	}

	// Compatible update -> apply_web_ota
	d := EvaluateWebCompatibility(m, "1.0.0", "aaaa1111bbbb2222", "1.0.0", nil)
	if d.Kind != DecisionApplyWebOTA {
		t.Fatalf("expected DecisionApplyWebOTA, got %+v", d)
	}

	// Same or older version -> up_to_date
	d = EvaluateWebCompatibility(m, "1.0.0", "aaaa1111bbbb2222", "1.0.0+web.2", nil)
	if d.Kind != DecisionUpToDate {
		t.Fatalf("expected DecisionUpToDate, got %+v", d)
	}

	// Contract hash mismatch -> escalate to engine upgrade
	d = EvaluateWebCompatibility(m, "1.0.0", "deadbeef00001111", "1.0.0", nil)
	if d.Kind != DecisionRequireEngineUpgrade {
		t.Fatalf("expected DecisionRequireEngineUpgrade on contract mismatch, got %+v", d)
	}

	// Engine version too old -> escalate to engine upgrade
	mNewerEngine := m
	mNewerEngine.MinEngineVersion = "1.1.0"
	d = EvaluateWebCompatibility(mNewerEngine, "1.0.0", "aaaa1111bbbb2222", "1.0.0", nil)
	if d.Kind != DecisionRequireEngineUpgrade {
		t.Fatalf("expected DecisionRequireEngineUpgrade on min engine mismatch, got %+v", d)
	}

	// Quarantined bundle -> DecisionQuarantined
	d = EvaluateWebCompatibility(m, "1.0.0", "aaaa1111bbbb2222", "1.0.0", []string{"1.0.0+web.2"})
	if d.Kind != DecisionQuarantined {
		t.Fatalf("expected DecisionQuarantined, got %+v", d)
	}
}

func TestWebOTALifecycleWatchdogAndEngineUpgradeGC(t *testing.T) {
	_, priv, pubB64 := mustTestKeypair(t)
	root := t.TempDir()
	archive := buildTarGz(t, []tarEntry{
		{name: "index.html", body: "<html>hello ota</html>"},
		{name: "assets/app.js", body: "console.log('ok')"},
	})
	manifest := signWebBundleManifest(priv, archive, "1.0.0+web.1", "1.0.0", []string{"abcd1234abcd1234"}, "https://example.invalid/web.tar.gz")
	opener := func(_ context.Context, _ string) (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(archive)), nil
	}

	mgr, err := NewWebOTAManager(root, pubB64, "1.0.0", "abcd1234abcd1234", "1.0.0")
	if err != nil {
		t.Fatalf("NewWebOTAManager: %v", err)
	}

	// 1) StageAndActivate creates trial bundle
	dir, bundleID, err := mgr.StageAndActivate(context.Background(), opener, manifest)
	if err != nil {
		t.Fatalf("StageAndActivate: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "index.html")); err != nil {
		t.Fatalf("expected extracted index.html: %v", err)
	}

	// 2) AckWebBoot promotes trial -> active and survives reload
	st, err := mgr.AckWebBoot(bundleID)
	if err != nil {
		t.Fatalf("AckWebBoot: %v", err)
	}
	if st.ActiveBundleID != bundleID || st.TrialBundleID != "" {
		t.Fatalf("expected active=%s trial='', got %+v", bundleID, st)
	}

	// Reload from disk -> ResolveStartupFrontend returns active bundle
	mgr2, err := NewWebOTAManager(root, pubB64, "1.0.0", "abcd1234abcd1234", "1.0.0")
	if err != nil {
		t.Fatalf("reload NewWebOTAManager: %v", err)
	}
	gotDir, gotID, _, ok := mgr2.ResolveStartupFrontend()
	if !ok || gotID != bundleID || gotDir != dir {
		t.Fatalf("ResolveStartupFrontend = (%q, %q, %v), want (%q, %q, true)", gotDir, gotID, ok, dir, bundleID)
	}

	// 3) Watchdog failure quarantines an unacknowledged v1.0.0+web.2
	badManifest := signWebBundleManifest(priv, archive, "1.0.0+web.2", "1.0.0", []string{"abcd1234abcd1234"}, "https://example.invalid/web2.tar.gz")
	_, badID, err := mgr2.StageAndActivate(context.Background(), opener, badManifest)
	if err != nil {
		t.Fatalf("StageAndActivate web.2: %v", err)
	}
	failedCh := make(chan string, 1)
	mgr2.StartBootWatchdog(badID, 40*time.Millisecond, func(id string) {
		failedCh <- id
	})
	select {
	case failed := <-failedCh:
		if failed != badID {
			t.Fatalf("watchdog failed id = %s, want %s", failed, badID)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("watchdog did not fire in time")
	}
	if _, _, _, ok := mgr2.ResolveStartupFrontend(); ok {
		t.Fatal("expected fallback to embedded after watchdog quarantine")
	}
	// Attempting to re-stage quarantined version must fail
	if _, _, err := mgr2.StageAndActivate(context.Background(), opener, badManifest); !errors.Is(err, ErrQuarantinedBundle) {
		t.Fatalf("expected ErrQuarantinedBundle, got %v", err)
	}

	// 4) Engine upgrade automatically invalidates & GCs old OTA bundles
	v3Manifest := signWebBundleManifest(priv, archive, "1.0.0+web.3", "1.0.0", []string{"abcd1234abcd1234"}, "https://example.invalid/web3.tar.gz")
	v3Dir, v3ID, err := mgr2.StageAndActivate(context.Background(), opener, v3Manifest)
	if err != nil {
		t.Fatalf("StageAndActivate web.3: %v", err)
	}
	if _, err := mgr2.AckWebBoot(v3ID); err != nil {
		t.Fatalf("AckWebBoot web.3: %v", err)
	}
	mgrUpgraded, err := NewWebOTAManager(root, pubB64, "1.1.0", "abcd1234abcd1234", "1.1.0")
	if err != nil {
		t.Fatalf("NewWebOTAManager upgraded: %v", err)
	}
	if _, _, _, ok := mgrUpgraded.ResolveStartupFrontend(); ok {
		t.Fatal("expected old OTA to be invalidated after engine upgrade")
	}
	if _, err := os.Stat(v3Dir); !os.IsNotExist(err) {
		t.Fatalf("expected old OTA dir %s to be garbage-collected", v3Dir)
	}
}

func TestExtractTarGzRejectsZipSlipAndSymlinks(t *testing.T) {
	_, priv, pubB64 := mustTestKeypair(t)

	cases := []struct {
		name    string
		entries []tarEntry
	}{
		{
			name: "zip-slip traversal",
			entries: []tarEntry{
				{name: "index.html", body: "<html>ok</html>"},
				{name: "../../evil.txt", body: "pwned"},
			},
		},
		{
			name: "symlink entry",
			entries: []tarEntry{
				{name: "index.html", body: "<html>ok</html>"},
				{name: "link", typeflag: tar.TypeSymlink, linkname: "/etc/passwd"},
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			archive := buildTarGz(t, tc.entries)
			manifest := signWebBundleManifest(priv, archive, "1.0.0+web.9", "1.0.0", []string{"abcd1234abcd1234"}, "https://example.invalid/bad.tar.gz")
			mgr, err := NewWebOTAManager(root, pubB64, "1.0.0", "abcd1234abcd1234", "1.0.0")
			if err != nil {
				t.Fatalf("NewWebOTAManager: %v", err)
			}
			opener := func(_ context.Context, _ string) (io.ReadCloser, error) {
				return io.NopCloser(bytes.NewReader(archive)), nil
			}
			_, _, err = mgr.StageAndActivate(context.Background(), opener, manifest)
			if !errors.Is(err, ErrUnsafeArchiveEntry) {
				t.Fatalf("expected ErrUnsafeArchiveEntry, got %v", err)
			}
		})
	}
}

func TestDualUpdateSourceHubFirstAndSecureFallback(t *testing.T) {
	var hubAuthSeen atomic.Value
	var mirrorAuthSeen atomic.Value
	var hubFail atomic.Bool

	hubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hubAuthSeen.Store(r.Header.Get("Authorization"))
		if hubFail.Load() {
			http.Error(w, "hub offline", http.StatusBadGateway)
			return
		}
		_, _ = w.Write([]byte(`{"version":"1.1.0"}`))
	}))
	defer hubSrv.Close()

	mirrorSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mirrorAuthSeen.Store(r.Header.Get("Authorization"))
		_, _ = w.Write([]byte(`{"version":"1.1.0-mirror"}`))
	}))
	defer mirrorSrv.Close()

	src := NewDualUpdateSource(SourceConfig{
		GitHubRepo:     "yeisme/yunshu",
		PlatformTarget: "darwin-arm64",
		HubBaseURL:     hubSrv.URL,
		HubAuthToken:   "secret-device-token",
		MirrorBaseURL:  mirrorSrv.URL,
		HubTimeout:     500 * time.Millisecond,
	})

	// 1) Hub healthy -> uses hub with Bearer auth
	rc, err := src.Manifest(context.Background(), false)
	if err != nil {
		t.Fatalf("Manifest via hub failed: %v", err)
	}
	body, _ := io.ReadAll(rc)
	_ = rc.Close()
	if !strings.Contains(string(body), `"1.1.0"`) {
		t.Fatalf("unexpected hub body: %s", body)
	}
	if got, _ := hubAuthSeen.Load().(string); got != "Bearer secret-device-token" {
		t.Fatalf("hub did not receive bearer auth, got %q", got)
	}
	if src.LastSourceUsed() != "云枢中枢加速" {
		t.Fatalf("expected 云枢中枢加速, got %q", src.LastSourceUsed())
	}

	// 2) Hub 502 -> transparent fallback to mirror WITHOUT leaking hub auth token
	hubFail.Store(true)
	rc, err = src.Manifest(context.Background(), false)
	if err != nil {
		t.Fatalf("Manifest fallback failed: %v", err)
	}
	body, _ = io.ReadAll(rc)
	_ = rc.Close()
	if !strings.Contains(string(body), `"1.1.0-mirror"`) {
		t.Fatalf("unexpected mirror body: %s", body)
	}
	if got, _ := mirrorAuthSeen.Load().(string); got != "" {
		t.Fatalf("SECURITY VIOLATION: hub bearer token leaked to mirror: %q", got)
	}
	if src.LastSourceUsed() != "自定义镜像" {
		t.Fatalf("expected 自定义镜像, got %q", src.LastSourceUsed())
	}
}

func TestApplyAndRollbackBinaryUpdate(t *testing.T) {
	pub, priv, _ := mustTestKeypair(t)
	dir := t.TempDir()
	binPath := filepath.Join(dir, "yunshu")
	if err := os.WriteFile(binPath, []byte("old-binary-v1"), 0o755); err != nil {
		t.Fatalf("write old binary: %v", err)
	}

	newBin := []byte("new-binary-v2-signed")
	sum := sha256.Sum256(newBin)
	asset := SignedBinaryAsset{
		URL:       "https://example.invalid/yunshu-v2",
		Size:      int64(len(newBin)),
		SHA256:    hex.EncodeToString(sum[:]),
		Signature: SignDigest(priv, sum[:]),
	}
	opener := func(_ context.Context, _ string) (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(newBin)), nil
	}

	backup, err := ApplyBinaryUpdate(context.Background(), opener, binPath, asset, pub)
	if err != nil {
		t.Fatalf("ApplyBinaryUpdate failed: %v", err)
	}
	got, _ := os.ReadFile(binPath)
	if string(got) != string(newBin) {
		t.Fatalf("binary content = %q, want %q", got, newBin)
	}
	if backup == "" {
		t.Fatal("expected .old backup path")
	}

	// Rollback restores original binary
	if err := RollbackBinaryUpdate(binPath, backup); err != nil {
		t.Fatalf("RollbackBinaryUpdate failed: %v", err)
	}
	restored, _ := os.ReadFile(binPath)
	if string(restored) != "old-binary-v1" {
		t.Fatalf("restored binary = %q, want old-binary-v1", restored)
	}

	// Tampered binary must NOT overwrite existing binary
	badOpener := func(_ context.Context, _ string) (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader([]byte("tampered-v2"))), nil
	}
	if _, err := ApplyBinaryUpdate(context.Background(), badOpener, binPath, asset, pub); err == nil {
		t.Fatal("expected error for tampered binary")
	}
	stillOld, _ := os.ReadFile(binPath)
	if string(stillOld) != "old-binary-v1" {
		t.Fatalf("tampered update corrupted target binary: %q", stillOld)
	}
}

// TestVerifyCrossLanguageManifestFixtures validates manifests produced by tools/update/*.mjs
// when YUNSHU_TEST_FIXTURE_DIR and YUNSHU_TEST_PUBKEY are set by update-tools.test.mjs.
func TestVerifyCrossLanguageManifestFixtures(t *testing.T) {
	dir := os.Getenv("YUNSHU_TEST_FIXTURE_DIR")
	pubB64 := os.Getenv("YUNSHU_TEST_PUBKEY")
	if dir == "" || pubB64 == "" {
		t.Skip("set YUNSHU_TEST_FIXTURE_DIR and YUNSHU_TEST_PUBKEY to run cross-language verification")
	}
	pub, err := ParsePublicKey(pubB64)
	if err != nil {
		t.Fatalf("ParsePublicKey: %v", err)
	}

	// 1) WebManifest + StageAndActivate
	webRaw, err := os.ReadFile(filepath.Join(dir, "web-manifest.json"))
	if err != nil {
		t.Fatalf("read web-manifest.json: %v", err)
	}
	var wm WebManifest
	if err := json.Unmarshal(webRaw, &wm); err != nil {
		t.Fatalf("unmarshal web manifest: %v", err)
	}
	if err := wm.VerifyManifestSignature(pub); err != nil {
		t.Fatalf("Go failed to verify Node WebManifest signature: %v", err)
	}
	archivePath := filepath.Join(dir, filepath.Base(wm.Bundle.URL))
	mgr, err := NewWebOTAManager(t.TempDir(), pubB64, "1.0.0", wm.SupportedContractHashes[0], "1.0.0")
	if err != nil {
		t.Fatalf("NewWebOTAManager: %v", err)
	}
	opener := func(_ context.Context, _ string) (io.ReadCloser, error) {
		return os.Open(archivePath)
	}
	if _, _, err := mgr.StageAndActivate(context.Background(), opener, wm); err != nil {
		t.Fatalf("Go StageAndActivate failed on Node-packed web bundle: %v", err)
	}

	// 2) CLIManifest
	cliRaw, err := os.ReadFile(filepath.Join(dir, "cli-manifest.json"))
	if err != nil {
		t.Fatalf("read cli-manifest.json: %v", err)
	}
	var cm CLIManifest
	if err := json.Unmarshal(cliRaw, &cm); err != nil {
		t.Fatalf("unmarshal cli manifest: %v", err)
	}
	if err := cm.VerifyManifestSignature(pub); err != nil {
		t.Fatalf("Go failed to verify Node CLIManifest signature: %v", err)
	}

	// 3) AndroidManifest
	andRaw, err := os.ReadFile(filepath.Join(dir, "update-android.json"))
	if err != nil {
		t.Fatalf("read update-android.json: %v", err)
	}
	var am AndroidManifest
	if err := json.Unmarshal(andRaw, &am); err != nil {
		t.Fatalf("unmarshal android manifest: %v", err)
	}
	if err := am.VerifyManifestSignature(pub); err != nil {
		t.Fatalf("Go failed to verify Node AndroidManifest signature: %v", err)
	}
}
