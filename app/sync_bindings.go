package main

import (
	"yunshu/internal/syncclient"
)

// setSyncClient installs an explicit sync client (primarily for integration tests).
func setSyncClient(c *syncclient.Client) { shared.SetSyncClient(c) }

// Sync exposes E2E-encrypted synchronization bindings to the webview frontend:
// Sync.Status, Sync.PushPull, and Sync.Conflicts.
type Sync struct{}

// Status returns the local and (when authenticated) remote synchronization status,
// cursor sequence, pending changelog count, and conflict count.
func (Sync) Status() (syncclient.Status, error) {
	logCall("Sync.Status")
	return shared.SyncStatus()
}

// PushPull runs a complete bidirectional E2E-encrypted sync round-trip and returns
// pushed count, pulled count, and conflict count.
func (Sync) PushPull() (syncclient.PushPullResult, error) {
	logCall("Sync.PushPull")
	return shared.SyncPushPull()
}

// Conflicts returns all recorded field-level LWW sync conflict records ordered newest-first.
func (Sync) Conflicts() ([]syncclient.ConflictRecord, error) {
	logCall("Sync.Conflicts")
	return shared.SyncConflicts()
}
