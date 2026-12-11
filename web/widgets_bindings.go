package main

import (
	"context"

	"yunshu/internal/widgets"
)

// Widgets exposes Home Screen Widget snapshots, privacy mask preferences,
// quick-entry presets, and mobile native QR scanning.
type Widgets struct{}

// GetSnapshot returns the current cached or materialized WidgetSnapshotV1.
func (Widgets) GetSnapshot() (widgets.WidgetSnapshotV1, error) {
	logCall("Widgets.GetSnapshot")
	return shared.WidgetsGetSnapshot(context.Background())
}

// RefreshSnapshot rebuilds widget_snapshot.json from SQLite and pushes it to the native OS widget bridge.
func (Widgets) RefreshSnapshot() (widgets.WidgetSnapshotV1, error) {
	logCall("Widgets.RefreshSnapshot")
	return shared.WidgetsRefreshSnapshot(context.Background())
}

// GetPrefs loads persisted widget preferences (privacy_masked, currency, quick_presets).
func (Widgets) GetPrefs() (widgets.WidgetPrefs, error) {
	logCall("Widgets.GetPrefs")
	return shared.WidgetsGetPrefs(context.Background())
}

// UpdatePrefs saves widget preferences and immediately refreshes the shared widget snapshot.
func (Widgets) UpdatePrefs(req widgets.WidgetPrefs) (widgets.WidgetPrefs, error) {
	logCall("Widgets.UpdatePrefs")
	return shared.WidgetsUpdatePrefs(context.Background(), req)
}

// ScanQRCode launches the native camera QR scanner on iOS/Android, or returns YUNSHU_UNSUPPORTED on desktop.
func (Widgets) ScanQRCode() (string, error) {
	logCall("Widgets.ScanQRCode")
	return shared.WidgetsScanQRCode(context.Background())
}
