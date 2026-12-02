package desktop

import (
	"os"
	"path/filepath"
	"strings"
	"sync"

	"yunshu/internal/synchub"
)

var (
	syncHubRegistryMu sync.Mutex
	syncHubRegistry   = map[*Service]*synchub.Manager{}
)

// SetSyncHubManager installs mgr as the Sync Hub manager for s. Passing nil
// clears any cached manager so the next call creates one for s's config dir.
func (s *Service) SetSyncHubManager(mgr *synchub.Manager) {
	syncHubRegistryMu.Lock()
	defer syncHubRegistryMu.Unlock()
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
	if mgr, ok := syncHubRegistry[s]; ok && mgr != nil {
		return mgr
	}
	mgr := synchub.NewManager(s.resolveSyncHubDir(), s.rt.Clock())
	syncHubRegistry[s] = mgr
	return mgr
}

// SyncHubStatus returns the live runtime state, reachable LAN URLs, and usage
// counters of the embedded pure-Go E2E Encrypted LAN Sync Hub.
func (s *Service) SyncHubStatus() (synchub.HubStatus, error) {
	return s.syncHubManager().Status(), nil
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
