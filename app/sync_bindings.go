package main

import (
	"context"

	"yunshu/internal/desktop"
	"yunshu/internal/netproxy"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
)

// setSyncClient installs an explicit sync client (primarily for integration tests).
func setSyncClient(c *syncclient.Client) { shared.SetSyncClient(c) }

// Sync exposes E2E-encrypted synchronization bindings to the webview frontend:
// Sync.Status, Sync.PushPull, Sync.Conflicts, Sync.AcceptConflicts, and Sync.ReopenConflicts.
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

// AcceptConflicts marks the specified recorded sync conflicts as "accepted" in SQLite
// and records an immutable audit event.
func (Sync) AcceptConflicts(ids []string) (int, error) {
	logCall("Sync.AcceptConflicts")
	return shared.SyncAcceptConflicts(ids)
}

// ReopenConflicts marks the specified accepted sync conflicts back to "recorded" in SQLite
// and records an immutable audit event.
func (Sync) ReopenConflicts(ids []string) (int, error) {
	logCall("Sync.ReopenConflicts")
	return shared.SyncReopenConflicts(ids)
}

// OverrideConflictFields applies explicit per-field user choices ("local" | "remote")
// on a recorded or accepted sync conflict and records an outgoing update + audit event.
func (Sync) OverrideConflictFields(conflictID string, choices []syncclient.ConflictFieldChoice) (syncclient.OverrideConflictResult, error) {
	logCall("Sync.OverrideConflictFields")
	return shared.SyncOverrideConflictFields(conflictID, choices)
}

// ListDevices returns all devices registered under the authenticated Sync Hub account.
func (Sync) ListDevices() ([]syncclient.HubDevice, error) {
	logCall("Sync.ListDevices")
	return shared.SyncListDevices()
}

// RevokeDevice revokes a registered device on the configured Sync Hub.
func (Sync) RevokeDevice(deviceID string) error {
	logCall("Sync.RevokeDevice")
	return shared.SyncRevokeDevice(deviceID)
}

// ListSessions returns active and revoked sessions registered under the authenticated Sync Hub account.
func (Sync) ListSessions() ([]syncclient.HubSession, error) {
	logCall("Sync.ListSessions")
	return shared.SyncListSessions()
}

// RevokeSession revokes an authenticated session on the configured Sync Hub.
func (Sync) RevokeSession(sessionID string) error {
	logCall("Sync.RevokeSession")
	return shared.SyncRevokeSession(sessionID)
}

// StartRealtime starts SSE realtime sync watching and write-triggered push.
func (Sync) StartRealtime() (syncclient.RealtimeStatus, error) {
	logCall("Sync.StartRealtime")
	return shared.StartRealtimeSync()
}

// StopRealtime stops the SSE realtime sync watcher.
func (Sync) StopRealtime() (syncclient.RealtimeStatus, error) {
	logCall("Sync.StopRealtime")
	return shared.StopRealtimeSync()
}

// RealtimeStatus returns current SSE realtime sync connection status.
func (Sync) RealtimeStatus() (syncclient.RealtimeStatus, error) {
	logCall("Sync.RealtimeStatus")
	return shared.RealtimeSyncStatus()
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

// PairingQR validates a yunshu-sync://v1 pairing URI and encodes it offline as a QR matrix.
func (SyncHub) PairingQR(uri string) (desktop.PairingQRCode, error) {
	logCall("SyncHub.PairingQR")
	return shared.SyncHubPairingQR(uri)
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

// ScanLAN scans allowlisted private/CGNAT /24 subnets and ports for online Yunshu Sync Hubs.
func (SyncHub) ScanLAN(req synchub.ScanLANRequest) (synchub.ScanLANResult, error) {
	logCall("SyncHub.ScanLAN")
	return shared.ScanLANHubs(req)
}

// CreatePairingCode generates a single-use 6-digit pairing code valid for 5 minutes.
func (SyncHub) CreatePairingCode() (synchub.PairingCodeSession, error) {
	logCall("SyncHub.CreatePairingCode")
	return shared.CreatePairingCode()
}

// SubmitPairingCode submits a 6-digit pairing code for host device approval.
func (SyncHub) SubmitPairingCode(code, deviceName, clientIP string) (synchub.PendingPairingRequest, error) {
	logCall("SyncHub.SubmitPairingCode")
	return shared.SubmitPairingCode(code, deviceName, clientIP)
}

// ListPendingPairings returns pending/processed device pairing requests awaiting host approval.
func (SyncHub) ListPendingPairings() ([]synchub.PendingPairingRequest, error) {
	logCall("SyncHub.ListPendingPairings")
	return shared.ListPendingPairings()
}

// ApprovePairing approves a pending peer device pairing request.
func (SyncHub) ApprovePairing(requestID string) (synchub.PendingPairingRequest, error) {
	logCall("SyncHub.ApprovePairing")
	return shared.ApprovePairing(requestID)
}

// RejectPairing rejects a pending peer device pairing request.
func (SyncHub) RejectPairing(requestID string) (synchub.PendingPairingRequest, error) {
	logCall("SyncHub.RejectPairing")
	return shared.RejectPairing(requestID)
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

// PingAllProfiles concurrently probes all configured proxy profiles and returns per-profile latency and status.
func (SyncProxy) PingAllProfiles(targetURL string) ([]netproxy.ProxyProfileProbeResult, error) {
	logCall("SyncProxy.PingAllProfiles")
	return shared.PingAllProxyProfiles(targetURL)
}
