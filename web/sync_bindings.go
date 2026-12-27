package main

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/desktop"
	"yunshu/internal/importsvc"
	"yunshu/internal/rpcgateway"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
)

// SyncHost exposes the embedded LAN/Tailscale Sync Hub lifecycle, vault password management,
// public pairing QR metadata, paired device management, and Web/PWA gateway controls.
type SyncHost struct{}

// Status returns the current running/initialization status of the embedded Sync Hub.
func (SyncHost) Status() (synchub.HostStatus, error) {
	logCall("SyncHost.Status")
	return shared.SyncHostStatus(context.Background())
}

// Start configures and starts the embedded Sync Hub (and authenticated Web/PWA gateway when enabled).
func (SyncHost) Start(req desktop.SyncHostStartRequest) (synchub.HostStatus, error) {
	logCall("SyncHost.Start")
	return shared.SyncHostStart(context.Background(), req)
}

// Stop gracefully stops the running embedded Sync Hub.
func (SyncHost) Stop() (synchub.HostStatus, error) {
	logCall("SyncHost.Stop")
	return shared.SyncHostStop(context.Background())
}

// SetPassword initializes the Sync Hub vault or rotates its master password.
func (SyncHost) SetPassword(req desktop.SyncHostSetPasswordRequest) (synchub.HostStatus, error) {
	logCall("SyncHost.SetPassword")
	return shared.SyncHostSetPassword(context.Background(), req)
}

// PairingInfo returns the public yunshu-sync://v2 URI, SVG QR, and metadata (zero secrets).
func (SyncHost) PairingInfo() (synchub.PairingInfo, error) {
	logCall("SyncHost.PairingInfo")
	return shared.SyncHostPairingInfo(context.Background())
}

// ListDevices lists all devices registered with the embedded Sync Hub.
func (SyncHost) ListDevices() ([]synchub.DeviceRecord, error) {
	logCall("SyncHost.ListDevices")
	return shared.SyncHostListDevices(context.Background())
}

// RevokeDevice immediately revokes a paired device and all of its active sessions.
func (SyncHost) RevokeDevice(deviceID string) error {
	logCall("SyncHost.RevokeDevice")
	return shared.SyncHostRevokeDevice(context.Background(), deviceID)
}

// CreateAutomationToken creates a host automation token and returns its plaintext once.
func (SyncHost) CreateAutomationToken(req synchub.CreateAutomationTokenRequest) (synchub.CreateAutomationTokenResponse, error) {
	logCall("SyncHost.CreateAutomationToken")
	return shared.SyncHostCreateAutomationToken(context.Background(), req)
}

// ListAutomationTokens lists host automation token metadata without secrets.
func (SyncHost) ListAutomationTokens() ([]synchub.AutomationToken, error) {
	logCall("SyncHost.ListAutomationTokens")
	return shared.SyncHostListAutomationTokens(context.Background())
}

// RevokeAutomationToken revokes a host automation token by id.
func (SyncHost) RevokeAutomationToken(tokenID string) error {
	logCall("SyncHost.RevokeAutomationToken")
	return shared.SyncHostRevokeAutomationToken(context.Background(), tokenID)
}

// SetWebEnabled toggles the authenticated Web/PWA RPC gateway on the embedded Sync Hub.
func (SyncHost) SetWebEnabled(enabled bool) (synchub.HostStatus, error) {
	logCall("SyncHost.SetWebEnabled")
	return shared.SyncHostSetWebEnabled(context.Background(), enabled)
}

// Sync exposes zero-registration E2EE vault pairing, bidirectional sync, device management,
// and 3-way merge conflict resolution for the active profile.
type Sync struct{}

// Status returns local sync pairing state, pending outbox count, and open conflict count.
func (Sync) Status() (syncclient.SyncStatus, error) {
	logCall("Sync.Status")
	return shared.SyncStatus(context.Background())
}

// ProbeHub probes GET /v1/healthz on a candidate hub URL with optional SHA-256 cert pinning.
func (Sync) ProbeHub(rawURL, certFP string) (syncclient.HubHealth, error) {
	logCall("Sync.ProbeHub")
	return shared.SyncProbeHub(context.Background(), rawURL, certFP)
}

// ParsePairingURI validates and decodes a yunshu-sync://v2 pairing URI.
func (Sync) ParsePairingURI(uri string) (syncclient.PairingPayload, error) {
	logCall("Sync.ParsePairingURI")
	return shared.SyncParsePairingURI(uri)
}

// Pair pairs the active profile with a Sync Hub and persists keys strictly in OS custody.
func (Sync) Pair(req syncclient.PairConfig) (syncclient.SyncStatus, error) {
	logCall("Sync.Pair")
	return shared.SyncPair(context.Background(), req)
}

// PushPull runs one complete bidirectional E2EE sync cycle (push outbox + blobs, pull + merge).
func (Sync) PushPull() (syncclient.SyncResult, error) {
	logCall("Sync.PushPull")
	return shared.SyncPushPull(context.Background())
}

// Disconnect detaches the active profile from its Sync Hub and wipes local custody secrets.
func (Sync) Disconnect(clearRemote bool) (syncclient.SyncStatus, error) {
	logCall("Sync.Disconnect")
	return shared.SyncDisconnect(context.Background(), clearRemote)
}

// ListDevices queries GET /v1/devices on the paired Sync Hub.
func (Sync) ListDevices() ([]syncclient.RemoteDevice, error) {
	logCall("Sync.ListDevices")
	return shared.SyncListDevices(context.Background())
}

// RevokeDevice revokes deviceID on the paired Sync Hub.
func (Sync) RevokeDevice(deviceID string) error {
	logCall("Sync.RevokeDevice")
	return shared.SyncRevokeDevice(context.Background(), deviceID)
}

// ListConflicts lists all persisted 3-way merge conflicts for the active profile.
func (Sync) ListConflicts() ([]syncclient.SyncConflict, error) {
	logCall("Sync.ListConflicts")
	return shared.SyncListConflicts(context.Background())
}

// AcceptConflict marks an open conflict as accepted (confirming the LWW merged result).
func (Sync) AcceptConflict(conflictID string) error {
	logCall("Sync.AcceptConflict")
	return shared.SyncAcceptConflict(context.Background(), conflictID)
}

// OverrideConflict applies user-selected conflict fields back to SQLite and queues sync propagation.
func (Sync) OverrideConflict(req syncclient.OverrideConflictRequest) error {
	logCall("Sync.OverrideConflict")
	return shared.SyncOverrideConflict(context.Background(), req)
}

type webGatewayProvider struct{}

func (webGatewayProvider) Clock() func() time.Time { return (shellRuntime{}).Clock() }

func (webGatewayProvider) Store() (*store.Store, error) { return shellStore() }

func (webGatewayProvider) Importer() *importsvc.Importer {
	st, err := shellStore()
	if err != nil || st == nil {
		return nil
	}
	return importsvc.NewImporter(st)
}

func (webGatewayProvider) Desktop() *desktop.Service { return shared }

func (webGatewayProvider) Dataset() string { return desktop.DatasetReal }

func (webGatewayProvider) ProfilesDir() string {
	cfg, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(cfg, store.AppName)
}

func (webGatewayProvider) DefaultDBPath() string {
	p, err := store.UserDBPath()
	if err != nil {
		return ""
	}
	return p
}

func (webGatewayProvider) AgentVaultDir() string {
	dir, err := agentauth.ResolveVaultDir("")
	if err != nil {
		return ""
	}
	return dir
}

func (webGatewayProvider) WorkspaceDescription() string { return "SQLite 本地账本" }

func (webGatewayProvider) IsolatedDB() bool { return false }

func (webGatewayProvider) ValidateDBPath(string) error { return nil }

func (webGatewayProvider) SwitchStore(dbPath string) error {
	next, err := OpenStore(dbPath)
	if err != nil {
		return err
	}
	mu.RLock()
	old := appStore
	mu.RUnlock()
	setAppStore(next)
	if old != nil && old != next {
		_ = old.Close()
	}
	return nil
}

func resolveWebDistDir() string {
	if env := strings.TrimSpace(os.Getenv("YUNSHU_WEB_DIST")); env != "" {
		return env
	}
	candidates := []string{"dist"}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		candidates = append(candidates,
			filepath.Join(exeDir, "dist"),
			filepath.Join(exeDir, "..", "Resources", "dist"),
		)
	}
	for _, dir := range candidates {
		if info, err := os.Stat(filepath.Join(dir, "index.html")); err == nil && !info.IsDir() {
			return dir
		}
	}
	return ""
}

func installWebSyncHostGateway() {
	shared.SetSyncHostGatewayFactory(func(mgr *synchub.Manager) (http.Handler, error) {
		return rpcgateway.New(webGatewayProvider{}, rpcgateway.GatewayOptions{
			DistDir:     resolveWebDistDir(),
			RequireAuth: true,
			AuthFunc:    mgr.HubHandler().AuthenticateRequest,
			AllowReset:  false,
			Events:      mgr.Broker(),
		})
	})
}
