package desktop

import (
	"context"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"

	"yunshu/internal/netproxy"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
)

// syncCache holds the sync client for the bound store. A client installed
// with SetSyncClient has a nil store and serves every store until replaced.
type syncCache struct {
	mu           sync.Mutex
	client       *syncclient.Client
	store        *store.Store
	profileID    string
	proxyManaged bool
}

// SetSyncClient installs c as the sync client for every store until it is
// replaced. A nil c drops the cached client so the next call builds one for
// the bound store. Integration tests use it to inject a client backed by an
// in-memory keychain.
func (s *Service) SetSyncClient(c *syncclient.Client) {
	s.sync.mu.Lock()
	if old := s.sync.client; old != nil && old != c {
		old.StopRealtime()
	}
	s.sync.client = c
	s.sync.store = nil
	s.sync.profileID = ""
	s.sync.proxyManaged = false
	s.sync.mu.Unlock()
}

// applyProxyConfigToSyncClient hot-updates the cached *syncclient.Client's
// HTTP transport in-place while preserving pointer identity.
func (s *Service) applyProxyConfigToSyncClient(cfg netproxy.ProxyConfig) {
	s.sync.mu.Lock()
	cli := s.sync.client
	managed := s.sync.proxyManaged
	s.sync.mu.Unlock()
	if cli == nil {
		return
	}
	if managed || cfg.Enabled {
		if err := cli.ApplyProxyConfig(cfg); err != nil {
			s.logs().Logger("sync").Warn("sync_proxy_hot_update_failed",
				slog.String("error", netproxy.SanitizeError(err, cfg.Profiles...)),
			)
			return
		}
		s.sync.mu.Lock()
		if s.sync.client == cli {
			s.sync.proxyManaged = true
		}
		s.sync.mu.Unlock()
	}
}

// resolveActiveProfileID determines the active profile ID for st via
// profiles.Manager / normalized DB path without opening any external database.
func (s *Service) resolveActiveProfileID(st *store.Store) string {
	if st == nil {
		return profiles.DefaultID
	}
	dbPath := strings.TrimSpace(st.Path())
	if dbPath == "" || dbPath == ":memory:" {
		return profiles.DefaultID
	}
	if mgr, err := s.profileManager(); err == nil && mgr != nil {
		if id, pErr := mgr.ProfileIDForDBPath(dbPath); pErr == nil && strings.TrimSpace(id) != "" {
			if id != profiles.DefaultID {
				return id
			}
		}
	}
	// Fallback: recognize <dir>/profiles/prf_<hex>/yunshu.db layout even when
	// tests or custom roots live outside os.UserConfigDir().
	clean := filepath.Clean(dbPath)
	if filepath.Base(clean) == "yunshu.db" {
		profDir := filepath.Dir(clean)
		profID := filepath.Base(profDir)
		parent := filepath.Base(filepath.Dir(profDir))
		if parent == "profiles" {
			if suffix, ok := strings.CutPrefix(profID, "prf_"); ok && suffix != "" && strings.Trim(suffix, "0123456789abcdefABCDEF") == "" {
				return profID
			}
		}
	}
	return profiles.DefaultID
}

// syncClient returns the cached client for the bound store, building one on
// first use. requireWritable rejects the read-only demo dataset.
func (s *Service) syncClient(requireWritable bool) (*syncclient.Client, error) {
	s.sync.mu.Lock()
	defer s.sync.mu.Unlock()
	return s.syncClientLocked(requireWritable)
}

func (s *Service) syncClientLocked(requireWritable bool) (*syncclient.Client, error) {
	if requireWritable && s.rt.Dataset() == DatasetDemo {
		return nil, errDemoReadOnly("同步")
	}
	st, storeErr := s.rt.Store()
	profileID := s.resolveActiveProfileID(st)

	if s.sync.client != nil && (s.sync.store == nil || (s.sync.store == st && s.sync.profileID == profileID)) {
		return s.sync.client, nil
	}
	if s.sync.client != nil {
		s.sync.client.StopRealtime()
	}
	if storeErr != nil || st == nil {
		return nil, errStoreNotReady()
	}
	cli, err := syncclient.New(st, syncclient.Config{
		ProfileID: profileID,
		Clock:     s.rt.Clock(),
	})
	if err != nil {
		return nil, err
	}
	if cfg, cfgErr := s.loadSyncProxyConfig(); cfgErr == nil {
		if applyErr := cli.ApplyProxyConfig(cfg); applyErr != nil {
			s.logs().Logger("sync").Warn("sync_proxy_apply_failed",
				slog.String("error", netproxy.SanitizeError(applyErr, cfg.Profiles...)),
			)
		}
	}
	s.sync.client = cli
	s.sync.store = st
	s.sync.profileID = profileID
	s.sync.proxyManaged = true
	return cli, nil
}

// StartRealtimeSync starts watching the active store until stopped or replaced.
func (s *Service) StartRealtimeSync() (syncclient.RealtimeStatus, error) {
	s.sync.mu.Lock()
	defer s.sync.mu.Unlock()
	if s.rt.Dataset() == DatasetDemo {
		return s.stopRealtimeLocked(), nil
	}
	cli, err := s.syncClientLocked(true)
	if err != nil {
		return syncclient.RealtimeStatus{}, err
	}
	err = cli.StartRealtime(context.Background())
	return cli.RealtimeStatus(), err
}

// StopRealtimeSync also works after the bound store has been closed.
func (s *Service) StopRealtimeSync() (syncclient.RealtimeStatus, error) {
	s.sync.mu.Lock()
	defer s.sync.mu.Unlock()
	return s.stopRealtimeLocked(), nil
}

func (s *Service) stopRealtimeLocked() syncclient.RealtimeStatus {
	if cli := s.sync.client; cli != nil {
		cli.StopRealtime()
		if s.rt.Dataset() != DatasetDemo {
			return cli.RealtimeStatus()
		}
	}
	return syncclient.RealtimeStatus{}
}

// RealtimeSyncStatus reads the local watcher state without contacting the Hub.
func (s *Service) RealtimeSyncStatus() (syncclient.RealtimeStatus, error) {
	s.sync.mu.Lock()
	defer s.sync.mu.Unlock()
	if s.rt.Dataset() == DatasetDemo {
		return s.stopRealtimeLocked(), nil
	}
	if s.sync.client == nil {
		return syncclient.RealtimeStatus{}, nil
	}
	cli, err := s.syncClientLocked(false)
	if err != nil {
		return syncclient.RealtimeStatus{}, err
	}
	return cli.RealtimeStatus(), nil
}

// SyncStatus returns the local and, when authenticated, remote
// synchronization status: cursor sequence, pending changelog count and
// conflict count. The demo dataset reports an unconfigured client.
func (s *Service) SyncStatus() (syncclient.Status, error) {
	if s.rt.Dataset() == DatasetDemo {
		return syncclient.Status{
			Configured:    false,
			Authenticated: false,
			E2EUnlocked:   false,
			LastSyncedAt:  nil,
			TokenCustody:  "keychain",
		}, nil
	}
	cli, err := s.syncClient(false)
	if err != nil {
		return syncclient.Status{}, err
	}
	return cli.Status(context.Background())
}

// SyncPushPull runs one bidirectional E2E-encrypted sync round trip. It fails
// with YUNSHU_PERMISSION_DENIED in the demo dataset.
func (s *Service) SyncPushPull() (syncclient.PushPullResult, error) {
	cli, err := s.syncClient(true)
	if err != nil {
		return syncclient.PushPullResult{}, err
	}
	return cli.PushPull(context.Background())
}

// SyncConflicts returns every recorded field-level LWW sync conflict, newest
// first. The demo dataset has none.
func (s *Service) SyncConflicts() ([]syncclient.ConflictRecord, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []syncclient.ConflictRecord{}, nil
	}
	cli, err := s.syncClient(false)
	if err != nil {
		return nil, err
	}
	return cli.Conflicts(context.Background(), 0)
}

// SyncAcceptConflicts marks recorded sync conflicts as "accepted" in SQLite and
// appends an audit event. It fails with YUNSHU_PERMISSION_DENIED in the demo dataset.
func (s *Service) SyncAcceptConflicts(ids []string) (int, error) {
	cli, err := s.syncClient(true)
	if err != nil {
		return 0, err
	}
	return cli.AcceptConflicts(context.Background(), ids)
}

// SyncReopenConflicts marks accepted sync conflicts back to "recorded" in SQLite
// and appends an audit event. It fails with YUNSHU_PERMISSION_DENIED in the demo dataset.
func (s *Service) SyncReopenConflicts(ids []string) (int, error) {
	cli, err := s.syncClient(true)
	if err != nil {
		return 0, err
	}
	return cli.ReopenConflicts(context.Background(), ids)
}

// SyncOverrideConflictFields applies explicit field choices ("local" | "remote")
// on a recorded or accepted sync conflict. Fails with YUNSHU_PERMISSION_DENIED in demo mode.
func (s *Service) SyncOverrideConflictFields(conflictID string, choices []syncclient.ConflictFieldChoice) (syncclient.OverrideConflictResult, error) {
	cli, err := s.syncClient(true)
	if err != nil {
		return syncclient.OverrideConflictResult{}, err
	}
	return cli.OverrideConflictFields(context.Background(), conflictID, choices)
}

// SyncListDevices returns the user's registered devices from the configured Sync Hub.
func (s *Service) SyncListDevices() ([]syncclient.HubDevice, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []syncclient.HubDevice{}, nil
	}
	cli, err := s.syncClient(false)
	if err != nil {
		return nil, err
	}
	return cli.ListDevices(context.Background())
}

// SyncRevokeDevice revokes a registered device on the configured Sync Hub.
func (s *Service) SyncRevokeDevice(deviceID string) error {
	cli, err := s.syncClient(true)
	if err != nil {
		return err
	}
	return cli.RevokeDevice(context.Background(), deviceID)
}

// SyncListSessions returns the user's active/revoked sessions from the configured Sync Hub.
func (s *Service) SyncListSessions() ([]syncclient.HubSession, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []syncclient.HubSession{}, nil
	}
	cli, err := s.syncClient(false)
	if err != nil {
		return nil, err
	}
	return cli.ListSessions(context.Background())
}

// SyncRevokeSession revokes a session on the configured Sync Hub.
func (s *Service) SyncRevokeSession(sessionID string) error {
	cli, err := s.syncClient(true)
	if err != nil {
		return err
	}
	return cli.RevokeSession(context.Background(), sessionID)
}
