package main

import (
	"context"

	"yunshu/internal/netproxy"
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

// SyncProxy exposes native proxy profile management, LAN bypass rules, connectivity probing,
// and allowlisted auth/sync-state relay requests over the configured proxy transport.
type SyncProxy struct{}

// Config returns the sanitized native proxy configuration without plaintext passwords.
func (SyncProxy) Config() (netproxy.ProxyConfigView, error) {
	logCall("SyncProxy.Config")
	return shared.GetSyncProxyConfig()
}

// UpdateSettings validates and persists global proxy routing settings and active profile selection.
func (SyncProxy) UpdateSettings(req netproxy.UpdateProxySettingsRequest) (netproxy.ProxyConfigView, error) {
	logCall("SyncProxy.UpdateSettings")
	return shared.UpdateSyncProxySettings(req)
}

// SaveProfile creates or updates a proxy profile, persisting it atomically without leaking credentials.
func (SyncProxy) SaveProfile(req netproxy.SaveProxyProfileRequest) (netproxy.ProxyConfigView, error) {
	logCall("SyncProxy.SaveProfile")
	return shared.SaveSyncProxyProfile(req)
}

// DeleteProfile removes a saved proxy profile by ID and updates any active transport.
func (SyncProxy) DeleteProfile(id string) (netproxy.ProxyConfigView, error) {
	logCall("SyncProxy.DeleteProfile")
	return shared.DeleteSyncProxyProfile(id)
}

// TestConnection probes target reachability and reports route decision ("direct_bypass" | "proxy" | "direct") and latency.
func (SyncProxy) TestConnection(req netproxy.TestProxyRequest) (netproxy.ProxyTestResult, error) {
	logCall("SyncProxy.TestConnection")
	return shared.TestSyncProxy(context.Background(), req)
}

// RelayAuthRequest executes an allowlisted GET/POST auth or sync-state HTTP request over the configured proxy transport.
func (SyncProxy) RelayAuthRequest(req netproxy.RelayRequest) (netproxy.RelayResponse, error) {
	logCall("SyncProxy.RelayAuthRequest")
	return shared.RelayAuthRequest(req)
}
