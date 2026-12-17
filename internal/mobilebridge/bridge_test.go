package mobilebridge

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/widgets"
)

func TestDesktopBridgeCapabilitiesAndFallbacks(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	fallbackPath := filepath.Join(tmpDir, "widget_snapshot.json")

	bridge := New(Options{FallbackSnapshotPath: fallbackPath})
	caps := bridge.Capabilities()
	if caps.QRScanSupported || caps.NativeWidgetsSupported {
		t.Fatalf("desktop bridge should report mobile features unsupported: %+v", caps)
	}
	if caps.AppGroupID != DefaultIOSAppGroupID {
		t.Fatalf("expected default AppGroupID %q, got %q", DefaultIOSAppGroupID, caps.AppGroupID)
	}

	// Desktop ScanQRCode cleanly returns ErrUnsupported.
	if _, err := bridge.ScanQRCode(ctx); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("desktop ScanQRCode: want ErrUnsupported, got %v", err)
	}

	// Invalid JSON payload is rejected before touching disk.
	if _, err := bridge.WriteWidgetSnapshot(ctx, []byte("{not-json")); err == nil {
		t.Fatalf("expected invalid JSON error")
	}

	// Valid snapshot JSON writes atomically to fallback file with zero leftover .tmp files.
	payload := []byte(`{"schema_version":1,"privacy_masked":true}`)
	res, err := bridge.WriteWidgetSnapshot(ctx, payload)
	if err != nil {
		t.Fatalf("WriteWidgetSnapshot fallback: %v", err)
	}
	if res.Mode != "desktop_file" || res.WrittenPath != fallbackPath {
		t.Fatalf("unexpected desktop write result: %+v", res)
	}
	disk, err := os.ReadFile(fallbackPath)
	if err != nil || string(disk) != string(payload) {
		t.Fatalf("disk content mismatch: %q err=%v", string(disk), err)
	}
	entries, _ := os.ReadDir(tmpDir)
	for _, ent := range entries {
		if strings.HasSuffix(ent.Name(), ".tmp") {
			t.Fatalf("stray temp file left behind: %s", ent.Name())
		}
	}

	// Noop desktop bridge (no fallback path configured) succeeds cleanly.
	noopBridge := New(Options{})
	noopRes, err := noopBridge.WriteWidgetSnapshot(ctx, payload)
	if err != nil || noopRes.Mode != "noop_desktop" {
		t.Fatalf("expected noop_desktop mode, got %+v err=%v", noopRes, err)
	}
}

func TestBridgeNotifyHookWithWidgetsManager(t *testing.T) {
	ctx := context.Background()
	asOf := time.Date(2026, 12, 10, 17, 0, 0, 0, model.Shanghai)
	st, err := store.OpenStore(filepath.Join(t.TempDir(), "yunshu.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	bridgeOut := filepath.Join(t.TempDir(), "bridge_snapshot.json")
	bridge := New(Options{FallbackSnapshotPath: bridgeOut})
	mgr, err := widgets.NewManager(st, widgets.ManagerOptions{
		SnapshotPath: filepath.Join(t.TempDir(), "mgr_snapshot.json"),
		PrefsPath:    filepath.Join(t.TempDir(), "mgr_prefs.json"),
		Clock:        func() time.Time { return asOf },
		NotifyBridge: bridge.NotifyHook(),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Stop()

	if _, err := mgr.Refresh(ctx); err != nil {
		t.Fatalf("Manager.Refresh via bridge NotifyHook: %v", err)
	}
	raw, err := os.ReadFile(bridgeOut)
	if err != nil || !json.Valid(raw) {
		t.Fatalf("expected valid snapshot at bridgeOut, err=%v", err)
	}
}

func TestMyGoPluginManifestValid(t *testing.T) {
	raw, err := os.ReadFile("mygo-plugin.json")
	if err != nil {
		t.Fatalf("read mygo-plugin.json: %v", err)
	}
	var manifest struct {
		Mobile struct {
			ID  string `json:"id"`
			IOS struct {
				Sources      []string       `json:"sources"`
				Class        string         `json:"class"`
				Frameworks   []string       `json:"frameworks"`
				InfoPlist    map[string]any `json:"infoPlist"`
				Entitlements map[string]any `json:"entitlements"`
			} `json:"ios"`
			Android struct {
				Sources      []string `json:"sources"`
				Class        string   `json:"class"`
				Permissions  []string `json:"permissions"`
				Dependencies []string `json:"dependencies"`
				Application  []string `json:"application"`
			} `json:"android"`
		} `json:"mobile"`
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("parse mygo-plugin.json: %v", err)
	}
	if manifest.Mobile.ID != PluginID {
		t.Fatalf("expected mobile.id=%q, got %q", PluginID, manifest.Mobile.ID)
	}
	if manifest.Mobile.IOS.Class != "YunshuMobilePlugin" || manifest.Mobile.Android.Class != "YunshuMobilePlugin" {
		t.Fatalf("unexpected plugin class names: ios=%q android=%q", manifest.Mobile.IOS.Class, manifest.Mobile.Android.Class)
	}
	if _, ok := manifest.Mobile.IOS.InfoPlist["NSCameraUsageDescription"]; !ok {
		t.Fatalf("missing NSCameraUsageDescription in iOS infoPlist")
	}
	if len(manifest.Mobile.Android.Application) < 5 {
		t.Fatalf("expected FileProvider + 3 widget receivers + 1 TileService in Android application manifest, got %d", len(manifest.Mobile.Android.Application))
	}
	hasInstallPerm := false
	for _, p := range manifest.Mobile.Android.Permissions {
		if p == "REQUEST_INSTALL_PACKAGES" {
			hasInstallPerm = true
			break
		}
	}
	if !hasInstallPerm {
		t.Fatal("missing REQUEST_INSTALL_PACKAGES permission in mygo-plugin.json")
	}
	b := New(Options{})
	if _, err := b.InstallAPK(context.Background(), InstallAPKRequest{APKPath: "/tmp/test.apk"}); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("expected ErrUnsupported on desktop InstallAPK, got %v", err)
	}
}
