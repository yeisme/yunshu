package desktop

import (
	"context"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/synchub"
)

var (
	syncHubRegistryMu  sync.Mutex
	syncHubRegistry    = map[*Service]*synchub.Manager{}
	pairingControllers = map[*Service]*synchub.PairingController{}
)

// SetSyncHubManager installs mgr as the Sync Hub manager for s. Passing nil
// clears any cached manager so the next call creates one for s's config dir.
func (s *Service) SetSyncHubManager(mgr *synchub.Manager) {
	syncHubRegistryMu.Lock()
	defer syncHubRegistryMu.Unlock()
	if mgr == nil || mgr != syncHubRegistry[s] {
		delete(pairingControllers, s)
	}
	if mgr == nil {
		delete(syncHubRegistry, s)
		return
	}
	syncHubRegistry[s] = mgr
}

func (s *Service) resolveSyncHubDir() string {
	if envDir := strings.TrimSpace(os.Getenv("YUNSHU_SYNC_HUB_DIR")); envDir != "" {
		return envDir
	}
	if st, err := s.rt.Store(); err == nil && st != nil {
		p := strings.TrimSpace(st.Path())
		if p != "" && p != memoryStorePath {
			return filepath.Dir(p)
		}
	}
	if cfgDir, err := os.UserConfigDir(); err == nil && strings.TrimSpace(cfgDir) != "" {
		return filepath.Join(cfgDir, "Yunshu")
	}
	return "."
}

func (s *Service) syncHubManager() *synchub.Manager {
	syncHubRegistryMu.Lock()
	defer syncHubRegistryMu.Unlock()
	return s.syncHubManagerLocked()
}

func (s *Service) syncHubManagerLocked() *synchub.Manager {
	if mgr, ok := syncHubRegistry[s]; ok && mgr != nil {
		return mgr
	}
	mgr := synchub.NewManager(s.resolveSyncHubDir(), s.rt.Clock())
	syncHubRegistry[s] = mgr
	return mgr
}

func (s *Service) pairingControllerLocked() *synchub.PairingController {
	controller := pairingControllers[s]
	if controller == nil {
		controller = synchub.NewPairingController(s.now)
		pairingControllers[s] = controller
	}
	return controller
}

func (s *Service) pairingController() *synchub.PairingController {
	syncHubRegistryMu.Lock()
	defer syncHubRegistryMu.Unlock()
	return s.pairingControllerLocked()
}

// SyncHubStatus returns the live runtime state, reachable LAN URLs, and usage
// counters of the embedded pure-Go E2E Encrypted LAN Sync Hub.
func (s *Service) SyncHubStatus() (synchub.HubStatus, error) {
	return s.syncHubManager().Status(), nil
}

func pairingHubURL(st synchub.HubStatus) (string, error) {
	// For wildcard listeners EnumerateReachableURLs lists loopback first,
	// followed by LAN addresses in preference order. A specific bind has one URL.
	if len(st.ReachableURLs) > 1 {
		return st.ReachableURLs[1], nil
	}
	if len(st.ReachableURLs) == 1 {
		return st.ReachableURLs[0], nil
	}
	_, port, err := net.SplitHostPort(st.ListenAddr)
	if err != nil || port == "" {
		return "", fmt.Errorf("sync hub listen address %q must include a port", st.ListenAddr)
	}
	return "http://" + net.JoinHostPort("127.0.0.1", port), nil
}

// SyncHubPairingURI returns public pairing metadata for the embedded hub.
func (s *Service) SyncHubPairingURI() (synchub.PairingInfo, error) {
	st, err := s.SyncHubStatus()
	if err != nil {
		return synchub.PairingInfo{}, err
	}
	primaryURL, err := pairingHubURL(st)
	if err != nil {
		return synchub.PairingInfo{}, err
	}
	payload := synchub.PairingPayload{
		Version:  1,
		HubURL:   primaryURL,
		HubName:  "Yunshu LAN Hub",
		IssuedAt: s.now().Format(time.RFC3339),
	}
	uri, err := synchub.EncodePairingURI(payload)
	if err != nil {
		return synchub.PairingInfo{}, err
	}
	return synchub.PairingInfo{Running: st.Running, URI: uri, Payload: payload}, nil
}

func (s *Service) ScanLANHubs(req synchub.ScanLANRequest) (synchub.ScanLANResult, error) {
	return synchub.ScanLANHubs(context.Background(), req, s.now)
}

func (s *Service) CreatePairingCode() (synchub.PairingCodeSession, error) {
	// Take a matching manager and controller even if the service is reconfigured.
	syncHubRegistryMu.Lock()
	mgr, controller := s.syncHubManagerLocked(), s.pairingControllerLocked()
	syncHubRegistryMu.Unlock()
	hubURL, err := pairingHubURL(mgr.Status())
	if err != nil {
		return synchub.PairingCodeSession{}, err
	}
	return controller.CreateCode(hubURL, "")
}

func (s *Service) SubmitPairingCode(code, deviceName, clientIP string) (synchub.PendingPairingRequest, error) {
	return s.pairingController().SubmitCode(code, deviceName, clientIP)
}

func (s *Service) ListPendingPairings() ([]synchub.PendingPairingRequest, error) {
	return s.pairingController().ListPending(), nil
}

func (s *Service) ApprovePairing(requestID string) (synchub.PendingPairingRequest, error) {
	return s.pairingController().Approve(requestID)
}

func (s *Service) RejectPairing(requestID string) (synchub.PendingPairingRequest, error) {
	return s.pairingController().Reject(requestID)
}

// PairingQRCode represents a pure-Go offline QR matrix for a validated yunshu-sync://v1 pairing URI.
type PairingQRCode struct {
	URI     string   `json:"uri"`
	Size    int      `json:"size"`
	Modules [][]bool `json:"modules"`
}

// ParseSyncPairingURI validates a scanned or pasted hub pairing URI.
func (s *Service) ParseSyncPairingURI(raw string) (synchub.PairingPayload, error) {
	payload, err := synchub.DecodePairingURI(raw)
	if err != nil {
		return synchub.PairingPayload{}, app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	return payload, nil
}

// SyncHubPairingQR validates uri as a yunshu-sync://v1 pairing URI and encodes it
// offline as a standard QR module matrix without external dependencies or network calls.
func (s *Service) SyncHubPairingQR(uri string) (PairingQRCode, error) {
	trimmed := strings.TrimSpace(uri)
	if trimmed == "" {
		return PairingQRCode{}, app.NewError(app.CodeInvalidArgument, false, "pairing URI must not be empty")
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "tg://") || strings.HasPrefix(lower, "yunshu-proxy://") {
		return PairingQRCode{}, app.NewError(app.CodeInvalidArgument, false, "proxy URI schemes are not permitted for sync pairing QR")
	}
	if _, err := synchub.DecodePairingURI(trimmed); err != nil {
		return PairingQRCode{}, app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	modules, err := encodeQRByteMatrix([]byte(trimmed))
	if err != nil {
		return PairingQRCode{}, app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	return PairingQRCode{
		URI:     trimmed,
		Size:    len(modules),
		Modules: modules,
	}, nil
}

// TestSyncHubConnection reports the result of probing the hub's health endpoint.
func (s *Service) TestSyncHubConnection(hubURL string) (synchub.HubHealthProbe, error) {
	client, _, _, err := s.effectiveHTTPClient(3*time.Second, true)
	if err != nil {
		return synchub.HubHealthProbe{
			Reachable: false,
			HubURL:    strings.TrimRight(strings.TrimSpace(hubURL), "/"),
			Error:     err.Error(),
		}, nil
	}
	return synchub.ProbeHubHealthWithClient(context.Background(), hubURL, client), nil
}

// StartSyncHub starts the embedded E2E Encrypted LAN Sync Hub on addr
// (defaulting to 0.0.0.0:8787 when empty) and returns its live status.
func (s *Service) StartSyncHub(addr string) (synchub.HubStatus, error) {
	return s.syncHubManager().Start(addr)
}

// StopSyncHub gracefully shuts down the running Sync Hub and returns its
// updated stopped status.
func (s *Service) StopSyncHub() (synchub.HubStatus, error) {
	mgr := s.syncHubManager()
	if err := mgr.Stop(); err != nil {
		return mgr.Status(), err
	}
	return mgr.Status(), nil
}

// SetSyncHubAutoStart persists the auto-start preference and optional listen
// address to sync_hub.json (0600) and returns the updated hub status.
func (s *Service) SetSyncHubAutoStart(enabled bool, addr string) (synchub.HubStatus, error) {
	return s.syncHubManager().SetAutoStart(enabled, addr)
}

// MaybeAutoStartSyncHub starts the Sync Hub if auto-start is enabled in
// sync_hub.json. Safe to call during desktop app startup.
func (s *Service) MaybeAutoStartSyncHub() (synchub.HubStatus, error) {
	return s.syncHubManager().MaybeAutoStart()
}
