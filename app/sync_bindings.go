package main

import (
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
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

// SyncHub exposes the built-in E2E-encrypted LAN Sync Hub host lifecycle controls.
type SyncHub struct{}

// Status returns the current running state, reachable LAN/Tailscale URLs, and counters of the embedded Sync Hub.
func (SyncHub) Status() (synchub.HubStatus, error) {
	logCall("SyncHub.Status")
	return shared.SyncHubStatus()
}

// Start starts the embedded E2E-encrypted LAN Sync Hub on addr (default 0.0.0.0:8787).
func (SyncHub) Start(addr string) (synchub.HubStatus, error) {
	logCall("SyncHub.Start")
	return shared.StartSyncHub(addr)
}

// Stop gracefully stops the embedded LAN Sync Hub.
func (SyncHub) Stop() (synchub.HubStatus, error) {
	logCall("SyncHub.Stop")
	return shared.StopSyncHub()
}

// SetAutoStart persists whether the embedded LAN Sync Hub should automatically start on app launch.
func (SyncHub) SetAutoStart(enabled bool, addr string) (synchub.HubStatus, error) {
	logCall("SyncHub.SetAutoStart")
	return shared.SetSyncHubAutoStart(enabled, addr)
}

// PairingURI returns the shareable LAN pairing URI for connecting peer devices to this Sync Hub.
func (SyncHub) PairingURI() (synchub.PairingInfo, error) {
	logCall("SyncHub.PairingURI")
	return shared.SyncHubPairingURI()
}

// ParsePairingURI validates and decodes a yunshu-sync://v1 pairing URI pasted on a client device.
func (SyncHub) ParsePairingURI(raw string) (synchub.PairingPayload, error) {
	logCall("SyncHub.ParsePairingURI")
	return shared.ParseSyncPairingURI(raw)
}

// TestConnection probes a target Sync Hub URL's /healthz endpoint and reports reachability and latency.
func (SyncHub) TestConnection(hubURL string) (synchub.HubHealthProbe, error) {
	logCall("SyncHub.TestConnection")
	return shared.TestSyncHubConnection(hubURL)
}
