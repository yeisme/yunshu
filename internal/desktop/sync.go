package desktop

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/netproxy"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
)

func (s *Service) activeProfileIDForStore(st *store.Store) string {
	if st == nil {
		return syncclient.DefaultProfileID
	}
	dbPath := strings.TrimSpace(st.Path())
	if dbPath == "" || dbPath == memoryStorePath {
		return syncclient.DefaultProfileID
	}
	cleanDB := filepath.Clean(dbPath)
	if abs, err := filepath.Abs(cleanDB); err == nil {
		cleanDB = abs
	}
	if mgr, err := s.profileManager(); err == nil && mgr != nil {
		if state, lerr := mgr.List(); lerr == nil {
			for _, rec := range state.Profiles {
				cand := filepath.Clean(strings.TrimSpace(rec.DBPath))
				if abs, err := filepath.Abs(cand); err == nil {
					cand = abs
				}
				if cand == cleanDB && strings.TrimSpace(rec.ProfileID) != "" {
					if rec.IsDefault {
						return profiles.DefaultID
					}
					return rec.ProfileID
				}
			}
		}
	}
	return syncclient.DefaultProfileID
}

func (s *Service) getSyncClient() (*syncclient.Client, error) {
	st, err := s.rt.Store()
	if err != nil {
		return nil, app.NewError(app.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return nil, errStoreNotReady()
	}
	dbPath := strings.TrimSpace(st.Path())
	profileID := s.activeProfileIDForStore(st)

	s.syncClientMu.Lock()
	defer s.syncClientMu.Unlock()

	if s.syncClient != nil &&
		s.syncClientStore == st &&
		s.syncClientDBPath == dbPath &&
		s.syncClientProfile == profileID {
		return s.syncClient, nil
	}

	custody := s.syncClientCustody
	if custody == nil {
		custody = syncclient.NewFallbackCustody(syncclient.DefaultCustody())
		s.syncClientCustody = custody
	}

	client, err := syncclient.New(st, syncclient.Options{
		ProfileID: profileID,
		Custody:   custody,
		Clock:     s.rt.Clock(),
		ProxyProvider: func() netproxy.ProxyConfig {
			if cfg, lerr := s.loadSyncProxyConfig(); lerr == nil {
				return cfg
			}
			return netproxy.DefaultConfig()
		},
	})
	if err != nil {
		return nil, mapSyncClientErr(err)
	}
	s.syncClientStore = st
	s.syncClientDBPath = dbPath
	s.syncClientProfile = profileID
	s.syncClient = client
	return client, nil
}

// SyncStatus returns the current local E2EE sync client status for the active profile.
func (s *Service) SyncStatus(ctx context.Context) (syncclient.SyncStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil {
		return syncclient.SyncStatus{}, err
	}
	st, err := client.Status(ctx)
	if err != nil {
		return syncclient.SyncStatus{}, mapSyncClientErr(err)
	}
	return st, nil
}

// SyncProbeHub probes GET /v1/healthz on a candidate hub URL with optional TLS fingerprint pinning.
func (s *Service) SyncProbeHub(ctx context.Context, rawURL, certFP string) (syncclient.HubHealth, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	proxyCfg, err := s.loadSyncProxyConfig()
	if err != nil {
		proxyCfg = netproxy.DefaultConfig()
	}
	res, err := syncclient.ProbeHub(ctx, rawURL, certFP, proxyCfg, s.rt.Clock())
	if err != nil {
		return syncclient.HubHealth{}, mapSyncClientErr(err)
	}
	if !res.Reachable || res.Health == nil {
		msg := strings.TrimSpace(res.Error)
		if msg == "" {
			msg = "sync hub is unreachable"
		}
		return syncclient.HubHealth{}, app.NewError(app.CodeStorageUnavailable, true, msg)
	}
	return *res.Health, nil
}

// SyncParsePairingURI validates and decodes a public yunshu-sync://v2 pairing URI.
func (s *Service) SyncParsePairingURI(uri string) (syncclient.PairingPayload, error) {
	payload, err := syncclient.ParsePairingURI(uri)
	if err != nil {
		return syncclient.PairingPayload{}, mapSyncClientErr(err)
	}
	return payload, nil
}

// SyncPair authenticates this profile against a Sync Hub, stores E2EE keys in OS custody,
// persists local sync_state, and refreshes the shared Home Screen Widget snapshot.
func (s *Service) SyncPair(ctx context.Context, req syncclient.PairConfig) (syncclient.SyncStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil {
		return syncclient.SyncStatus{}, err
	}
	status, err := client.Pair(ctx, req)
	if err != nil {
		return syncclient.SyncStatus{}, mapSyncClientErr(err)
	}
	_, _ = s.WidgetsRefreshSnapshot(ctx)
	return status, nil
}

// SyncPushPull executes one full bidirectional E2EE sync cycle (push outbox + blobs,
// pull + decrypt + 3-way-merge + deferred replay) and refreshes the widget snapshot.
func (s *Service) SyncPushPull(ctx context.Context) (syncclient.SyncResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil {
		return syncclient.SyncResult{}, err
	}
	res, err := client.PushPull(ctx)
	if err != nil {
		return res, mapSyncClientErr(err)
	}
	_, _ = s.WidgetsRefreshSnapshot(ctx)
	return res, nil
}

// SyncDisconnect detaches the active profile from its Sync Hub, clears custody secrets,
// and refreshes the widget snapshot.
func (s *Service) SyncDisconnect(ctx context.Context, clearRemote bool) (syncclient.SyncStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil {
		return syncclient.SyncStatus{}, err
	}
	if err := client.Disconnect(ctx, clearRemote); err != nil {
		return syncclient.SyncStatus{}, mapSyncClientErr(err)
	}
	status, err := client.Status(ctx)
	if err != nil {
		return syncclient.SyncStatus{}, mapSyncClientErr(err)
	}
	_, _ = s.WidgetsRefreshSnapshot(ctx)
	return status, nil
}

// SyncListDevices returns all client devices registered on the paired Sync Hub.
func (s *Service) SyncListDevices(ctx context.Context) ([]syncclient.RemoteDevice, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil {
		return nil, err
	}
	devices, err := client.ListDevices(ctx)
	if err != nil {
		return nil, mapSyncClientErr(err)
	}
	if devices == nil {
		return []syncclient.RemoteDevice{}, nil
	}
	return devices, nil
}

// SyncRevokeDevice revokes deviceID on the paired Sync Hub.
func (s *Service) SyncRevokeDevice(ctx context.Context, deviceID string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil {
		return err
	}
	if err := client.RevokeDevice(ctx, deviceID); err != nil {
		return mapSyncClientErr(err)
	}
	return nil
}

// SyncListConflicts lists all persisted 3-way merge conflicts for the active profile.
func (s *Service) SyncListConflicts(ctx context.Context) ([]syncclient.SyncConflict, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil {
		return nil, err
	}
	conflicts, err := client.ListConflicts(ctx)
	if err != nil {
		return nil, mapSyncClientErr(err)
	}
	if conflicts == nil {
		return []syncclient.SyncConflict{}, nil
	}
	return conflicts, nil
}

// SyncAcceptConflict accepts the LWW merged result of an open conflict and audits the resolution.
func (s *Service) SyncAcceptConflict(ctx context.Context, conflictID string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil {
		return err
	}
	if _, err := client.AcceptConflict(ctx, conflictID); err != nil {
		return mapSyncClientErr(err)
	}
	_, _ = s.WidgetsRefreshSnapshot(ctx)
	return nil
}

// SyncOverrideConflict applies user-selected conflict fields back to SQLite and queues propagation.
func (s *Service) SyncOverrideConflict(ctx context.Context, req syncclient.OverrideConflictRequest) error {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil {
		return err
	}
	if _, err := client.OverrideConflict(ctx, req); err != nil {
		return mapSyncClientErr(err)
	}
	_, _ = s.WidgetsRefreshSnapshot(ctx)
	return nil
}

// SyncUpdateProxyCredentials returns paired Sync Hub base URL, a fresh bearer token,
// and pinned/proxied HTTP client when the active profile is paired with a hub.
func (s *Service) SyncUpdateProxyCredentials(ctx context.Context) (string, string, *http.Client, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := s.getSyncClient()
	if err != nil || client == nil {
		return "", "", nil, false
	}
	return client.UpdateProxyCredentials(ctx)
}

func mapSyncClientErr(err error) error {
	if err == nil {
		return nil
	}
	var ae *app.AppError
	if errors.As(err, &ae) {
		return err
	}
	switch {
	case errors.Is(err, syncclient.ErrDeviceRevoked):
		return app.WrapError("YUNSHU_DEVICE_REVOKED", false, err.Error(), err)
	case errors.Is(err, syncclient.ErrAuthInvalid):
		return app.WrapError("YUNSHU_AUTH_INVALID", false, err.Error(), err)
	case errors.Is(err, syncclient.ErrAuthLocked):
		return app.WrapError("YUNSHU_AUTH_LOCKED", true, err.Error(), err)
	case errors.Is(err, syncclient.ErrInvalidPairingURI),
		errors.Is(err, syncclient.ErrNotPaired),
		errors.Is(err, syncclient.ErrCertFingerprintMismatch):
		return app.WrapError(app.CodeInvalidArgument, false, err.Error(), err)
	case errors.Is(err, syncclient.ErrConflictNotFound):
		return app.WrapError(app.CodeNotFound, false, err.Error(), err)
	case errors.Is(err, syncclient.ErrDecryptFailed):
		return app.WrapError(app.CodePermissionDenied, false, err.Error(), err)
	default:
		var apiErr *syncclient.APIError
		if errors.As(err, &apiErr) && apiErr.Code != "" {
			retryable := apiErr.StatusCode >= 500 || apiErr.StatusCode == 429
			return app.WrapError(apiErr.Code, retryable, apiErr.Error(), err)
		}
		return app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}
}
