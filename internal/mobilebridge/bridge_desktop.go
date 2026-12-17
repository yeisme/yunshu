//go:build !ios && !android

package mobilebridge

import (
	"context"
	"runtime"
)

func (b *Bridge) platformCapabilities() BridgeCapabilities {
	return BridgeCapabilities{
		Platform:               runtime.GOOS,
		QRScanSupported:        false,
		NativeWidgetsSupported: false,
		AppGroupID:             b.appGroupID,
	}
}

func (b *Bridge) scanQRCodePlatform(_ context.Context) (ScanQRCodeResult, error) {
	return ScanQRCodeResult{}, ErrUnsupported
}

func (b *Bridge) writeWidgetSnapshotPlatform(_ context.Context, rawJSON []byte) (WriteWidgetSnapshotResult, error) {
	if b.fallbackSnapshotPath == "" {
		return WriteWidgetSnapshotResult{
			ReloadedWidgets: false,
			Mode:            "noop_desktop",
		}, nil
	}
	if err := writeFileAtomic(b.fallbackSnapshotPath, rawJSON); err != nil {
		return WriteWidgetSnapshotResult{}, err
	}
	return WriteWidgetSnapshotResult{
		WrittenPath:     b.fallbackSnapshotPath,
		ReloadedWidgets: false,
		Mode:            "desktop_file",
	}, nil
}

func (b *Bridge) installAPKPlatform(_ context.Context, _ InstallAPKRequest) (InstallAPKResult, error) {
	return InstallAPKResult{}, ErrUnsupported
}
