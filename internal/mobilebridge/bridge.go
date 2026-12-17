package mobilebridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	// PluginID matches mobile.id in mygo-plugin.json.
	PluginID = "yunshu_mobile"
	// DefaultIOSAppGroupID is the shared App Group identifier used by the iOS app & WidgetKit extension.
	DefaultIOSAppGroupID = "group.app.yunshu.mobile"
)

// ErrUnsupported indicates a mobile-only bridge capability was called on a desktop host.
var ErrUnsupported = errors.ErrUnsupported

// ScanQRCodeResult is returned by native camera QR scanning on iOS/Android.
type ScanQRCodeResult struct {
	RawText   string `json:"raw_text"`
	Format    string `json:"format"`
	Cancelled bool   `json:"cancelled"`
}

// WriteWidgetSnapshotResult summarizes where widget_snapshot.json was published and whether OS timelines reloaded.
type WriteWidgetSnapshotResult struct {
	WrittenPath     string `json:"written_path"`
	ReloadedWidgets bool   `json:"reloaded_widgets"`
	Mode            string `json:"mode"` // ios_app_group | android_files_dir | desktop_file | noop_desktop
}

// InstallAPKRequest describes a verified local APK ready for Android PackageInstaller handoff.
type InstallAPKRequest struct {
	APKPath            string `json:"apk_path"`
	ExpectedSHA256     string `json:"expected_sha256,omitempty"`
	ExpectedCertSHA256 string `json:"expected_cert_sha256,omitempty"`
}

// InstallAPKResult reports whether Android PackageInstaller was launched or requires unknown-sources permission.
type InstallAPKResult struct {
	Launched        bool   `json:"launched"`
	NeedsPermission bool   `json:"needs_permission"`
	Message         string `json:"message,omitempty"`
}

// BridgeCapabilities reports which mobile plugin features are active on the current runtime.
type BridgeCapabilities struct {
	Platform               string `json:"platform"`
	QRScanSupported        bool   `json:"qr_scan_supported"`
	NativeWidgetsSupported bool   `json:"native_widgets_supported"`
	AppGroupID             string `json:"app_group_id,omitempty"`
}

// Options configures a Bridge instance.
type Options struct {
	AppGroupID           string
	FallbackSnapshotPath string
}

// Bridge exposes native QR code scanning and OS widget snapshot publishing across iOS, Android, and desktop.
type Bridge struct {
	appGroupID           string
	fallbackSnapshotPath string
}

// New constructs a Bridge with optional App Group ID and desktop fallback file path.
func New(opts Options) *Bridge {
	groupID := strings.TrimSpace(opts.AppGroupID)
	if groupID == "" {
		groupID = DefaultIOSAppGroupID
	}
	return &Bridge{
		appGroupID:           groupID,
		fallbackSnapshotPath: strings.TrimSpace(opts.FallbackSnapshotPath),
	}
}

// Capabilities reports what native capabilities are supported on the current platform.
func (b *Bridge) Capabilities() BridgeCapabilities {
	return b.platformCapabilities()
}

// ScanQRCode opens the native camera QR scanner sheet on iOS/Android.
// On desktop builds it returns ErrUnsupported.
func (b *Bridge) ScanQRCode(ctx context.Context) (ScanQRCodeResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	return b.scanQRCodePlatform(ctx)
}

// WriteWidgetSnapshot validates rawJSON as a JSON object and publishes it to the native OS
// widget container (iOS App Group + WidgetKit reload, Android filesDir + Glance reload,
// or atomic desktop file fallback).
func (b *Bridge) WriteWidgetSnapshot(ctx context.Context, rawJSON []byte) (WriteWidgetSnapshotResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if len(rawJSON) == 0 || !json.Valid(rawJSON) {
		return WriteWidgetSnapshotResult{}, errors.New("mobilebridge: widget snapshot payload must be valid JSON")
	}
	return b.writeWidgetSnapshotPlatform(ctx, rawJSON)
}

// InstallAPK verifies and hands off a downloaded APK to Android PackageInstaller via FileProvider.
// On non-Android hosts it returns ErrUnsupported.
func (b *Bridge) InstallAPK(ctx context.Context, req InstallAPKRequest) (InstallAPKResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.TrimSpace(req.APKPath) == "" {
		return InstallAPKResult{}, errors.New("mobilebridge: apk_path is required")
	}
	return b.installAPKPlatform(ctx, req)
}

// NotifyHook returns a widgets.ManagerOptions.NotifyBridge callback bound to this Bridge.
func (b *Bridge) NotifyHook() func(ctx context.Context, rawJSON []byte) error {
	return func(ctx context.Context, rawJSON []byte) error {
		_, err := b.WriteWidgetSnapshot(ctx, rawJSON)
		return err
	}
}

func writeFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("mobilebridge: mkdir %s: %w", dir, err)
	}
	tmp, err := os.CreateTemp(dir, ".widget_snapshot-*.tmp")
	if err != nil {
		return fmt.Errorf("mobilebridge: create temp: %w", err)
	}
	tmpPath := tmp.Name()
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	ok = true
	return nil
}
