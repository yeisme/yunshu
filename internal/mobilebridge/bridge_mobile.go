//go:build ios || android

package mobilebridge

import (
	"context"
	"fmt"
	"runtime"

	"github.com/egoist/mygo"
)

func (b *Bridge) platformCapabilities() BridgeCapabilities {
	avail := mygo.Native(PluginID).Available()
	return BridgeCapabilities{
		Platform:               runtime.GOOS,
		QRScanSupported:        avail,
		NativeWidgetsSupported: avail,
		AppGroupID:             b.appGroupID,
	}
}

func (b *Bridge) scanQRCodePlatform(ctx context.Context) (ScanQRCodeResult, error) {
	plugin := mygo.Native(PluginID)
	if !plugin.Available() {
		return ScanQRCodeResult{}, ErrUnsupported
	}
	var out ScanQRCodeResult
	if err := plugin.Call(ctx, "scanQRCode", map[string]any{}, &out); err != nil {
		return ScanQRCodeResult{}, fmt.Errorf("mobilebridge: scanQRCode: %w", err)
	}
	return out, nil
}

func (b *Bridge) writeWidgetSnapshotPlatform(ctx context.Context, rawJSON []byte) (WriteWidgetSnapshotResult, error) {
	plugin := mygo.Native(PluginID)
	if !plugin.Available() {
		if b.fallbackSnapshotPath != "" {
			if err := writeFileAtomic(b.fallbackSnapshotPath, rawJSON); err != nil {
				return WriteWidgetSnapshotResult{}, err
			}
			return WriteWidgetSnapshotResult{
				WrittenPath:     b.fallbackSnapshotPath,
				ReloadedWidgets: false,
				Mode:            "fallback_file",
			}, nil
		}
		return WriteWidgetSnapshotResult{}, ErrUnsupported
	}
	args := map[string]any{
		"json":         string(rawJSON),
		"app_group_id": b.appGroupID,
	}
	var out WriteWidgetSnapshotResult
	if err := plugin.Call(ctx, "writeWidgetSnapshot", args, &out); err != nil {
		return WriteWidgetSnapshotResult{}, fmt.Errorf("mobilebridge: writeWidgetSnapshot: %w", err)
	}
	return out, nil
}

func (b *Bridge) installAPKPlatform(ctx context.Context, req InstallAPKRequest) (InstallAPKResult, error) {
	if runtime.GOOS != "android" {
		return InstallAPKResult{}, ErrUnsupported
	}
	plugin := mygo.Native(PluginID)
	if !plugin.Available() {
		return InstallAPKResult{}, ErrUnsupported
	}
	args := map[string]any{
		"apk_path":             req.APKPath,
		"expected_sha256":      req.ExpectedSHA256,
		"expected_cert_sha256": req.ExpectedCertSHA256,
	}
	var out InstallAPKResult
	if err := plugin.Call(ctx, "installApk", args, &out); err != nil {
		return InstallAPKResult{}, fmt.Errorf("mobilebridge: installApk: %w", err)
	}
	return out, nil
}
