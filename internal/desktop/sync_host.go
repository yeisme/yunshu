package desktop

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/importsvc"
	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/synchub"
)

const defaultSyncHostListenAddr = ":8787"

// SyncHostStartRequest configures and starts the embedded LAN/Tailscale Sync Hub.
type SyncHostStartRequest struct {
	ListenAddr          string `json:"listen_addr,omitempty"`
	PublicURL           string `json:"public_url,omitempty"`
	HubName             string `json:"hub_name,omitempty"`
	Password            string `json:"password,omitempty"`
	SeparateE2EE        bool   `json:"separate_e2ee,omitempty"`
	WebEnabled          bool   `json:"web_enabled,omitempty"`
	TLSSelfSigned       bool   `json:"tls_self_signed,omitempty"`
	TLSCertPath         string `json:"tls_cert_path,omitempty"`
	TLSKeyPath          string `json:"tls_key_path,omitempty"`
	RequirePairApproval bool   `json:"require_pair_approval,omitempty"`
}

// SyncHostSetPasswordRequest initializes or rotates the Sync Hub vault password.
type SyncHostSetPasswordRequest struct {
	Password     string `json:"password"`
	SeparateE2EE bool   `json:"separate_e2ee,omitempty"`
	HubName      string `json:"hub_name,omitempty"`
	WebEnabled   *bool  `json:"web_enabled,omitempty"`
}

func (s *Service) resolveSyncHostDataDir() (string, error) {
	s.syncHostMu.Lock()
	resolver := s.syncHostDataDir
	s.syncHostMu.Unlock()
	if resolver != nil {
		dir, err := resolver()
		if err != nil {
			return "", err
		}
		if trimmed := strings.TrimSpace(dir); trimmed != "" {
			return trimmed, nil
		}
	}
	return filepath.Join(s.resolveSyncHubDir(), "synchub"), nil
}

func (s *Service) defaultHostConfig(dataDir string) synchub.HostConfig {
	cfg := s.syncHostCfg
	cfg.DataDir = dataDir
	if strings.TrimSpace(cfg.ListenAddr) == "" {
		cfg.ListenAddr = defaultSyncHostListenAddr
	}
	return cfg
}

func (s *Service) openSyncHostManagerLocked(cfg synchub.HostConfig) (*synchub.Manager, error) {
	opts := append([]synchub.ManagerOption(nil), s.syncHostOpts...)
	mgr, err := synchub.NewManager(cfg, s.rt.Clock(), opts...)
	if err != nil {
		return nil, err
	}
	mgr.HubHandler().Approval().SetRequired(cfg.RequirePairApproval)
	mgr.AttachShortcutsQuickCapture(s.shortcutsQuickCaptureHandler())
	mgr.HubHandler().SetWidgetSnapshotProvider(s.WidgetsHTTPSnapshot)
	if fn, err := s.structuredQuickCaptureHandler(); err == nil {
		mgr.HubHandler().SetQuickCaptureStructured(fn)
	}
	sub, unsub := mgr.Broker().Subscribe("")
	s.syncHostBrokerUnsub = unsub
	go func() {
		for ev := range sub {
			if ev.Type == synchub.EventWorkspaceChanged {
				s.WidgetsInvalidate("hub:" + fmt.Sprint(ev.Payload))
			}
		}
	}()
	if rerr := s.attachSyncHostRemoteRouter(mgr); rerr != nil {
		_ = mgr.Stop(context.Background())
		return nil, rerr
	}
	s.syncHostMgr = mgr
	s.syncHostCfg = cfg
	s.syncHostGWBound = false
	return mgr, nil
}

func (s *Service) attachSyncHostRemoteRouter(mgr *synchub.Manager) error {
	if mgr == nil {
		return nil
	}
	vaultDir := ""
	if s.agentVaultDir != nil {
		if d, err := s.agentVaultDir(); err == nil {
			vaultDir = d
		}
	}
	return mgr.AttachRemoteHost(synchub.RemoteHostConfig{
		LedgerProvider: func(ctx context.Context) (*app.App, *store.Store, error) {
			st, err := s.rt.Store()
			if err != nil || st == nil {
				return nil, nil, err
			}
			a := app.New(st,
				app.WithClock(s.rt.Clock()),
				app.WithLogger(s.logs().Logger("app")),
				app.WithConfig(appConfig),
			)
			return a, st, nil
		},
		AgentVaultDir: vaultDir,
		ProxyDir:      s.resolveSyncHubDir(),
	})
}

func (s *Service) ensureSyncHostManager(createIfMissing bool) (*synchub.Manager, error) {
	dataDir, err := s.resolveSyncHostDataDir()
	if err != nil {
		return nil, mapSyncHubErr(err)
	}

	s.syncHostMu.Lock()
	defer s.syncHostMu.Unlock()

	if s.syncHostMgr != nil {
		if s.syncHostCfg.DataDir == dataDir {
			return s.syncHostMgr, nil
		}
		// DataDir changed; close previous non-matching handle cleanly.
		old := s.syncHostMgr
		s.syncHostMgr = nil
		s.syncHostGWBound = false
		if s.syncHostBrokerUnsub != nil {
			s.syncHostBrokerUnsub()
			s.syncHostBrokerUnsub = nil
		}
		s.syncHostMu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = old.Stop(ctx)
		cancel()
		s.syncHostMu.Lock()
		if s.syncHostMgr != nil && s.syncHostCfg.DataDir == dataDir {
			return s.syncHostMgr, nil
		}
	}

	if !createIfMissing {
		if _, statErr := os.Stat(filepath.Join(dataDir, "hub.db")); statErr != nil {
			return nil, nil
		}
	}
	cfg := s.defaultHostConfig(dataDir)
	mgr, err := s.openSyncHostManagerLocked(cfg)
	if err != nil {
		return nil, mapSyncHubErr(err)
	}
	return mgr, nil
}

func (s *Service) attachSyncHostGatewayIfNeeded(mgr *synchub.Manager, webEnabled bool) error {
	if mgr == nil || !webEnabled {
		return nil
	}
	s.syncHostMu.Lock()
	alreadyBound := s.syncHostGWBound && s.syncHostMgr == mgr
	factory := s.syncHostGW
	s.syncHostMu.Unlock()
	if alreadyBound || factory == nil {
		return nil
	}
	gw, err := factory(mgr)
	if err != nil {
		return mapSyncHubErr(err)
	}
	if gw != nil {
		mgr.AttachGateway(gw)
		s.syncHostMu.Lock()
		if s.syncHostMgr == mgr {
			s.syncHostGWBound = true
		}
		s.syncHostMu.Unlock()
	}
	return nil
}

// SyncHostStatus returns the current live status of the embedded Sync Hub.
func (s *Service) SyncHostStatus(ctx context.Context) (synchub.HostStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	mgr, err := s.ensureSyncHostManager(false)
	if err != nil {
		return synchub.HostStatus{}, err
	}
	if mgr == nil {
		s.syncHostMu.Lock()
		listenAddr := s.syncHostCfg.ListenAddr
		webEnabled := s.syncHostCfg.WebEnabled
		reqApproval := s.syncHostCfg.RequirePairApproval
		s.syncHostMu.Unlock()
		if strings.TrimSpace(listenAddr) == "" {
			listenAddr = defaultSyncHostListenAddr
		}
		return synchub.HostStatus{
			Running:         false,
			Initialized:     false,
			WebEnabled:      webEnabled,
			ListenAddr:      listenAddr,
			URLs:            []string{},
			Capabilities:    []string{"sync.v2", "blobs.v1", "sse.v1", "shortcuts.v1"},
			PairingRequired: reqApproval,
		}, nil
	}
	st, err := mgr.Status(ctx)
	if err != nil {
		return synchub.HostStatus{}, mapSyncHubErr(err)
	}
	if st.URLs == nil {
		st.URLs = []string{}
	}
	return st, nil
}

// SyncHostStart initializes (if password supplied), wires Shortcuts + optional authenticated
// Web/PWA RPC gateway, and starts listening on the configured LAN/Tailscale address.
func (s *Service) SyncHostStart(ctx context.Context, req SyncHostStartRequest) (synchub.HostStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	dataDir, err := s.resolveSyncHostDataDir()
	if err != nil {
		return synchub.HostStatus{}, mapSyncHubErr(err)
	}

	s.syncHostMu.Lock()
	cfg := s.defaultHostConfig(dataDir)
	if trimmed := strings.TrimSpace(req.ListenAddr); trimmed != "" {
		cfg.ListenAddr = trimmed
	}
	if trimmed := strings.TrimSpace(req.PublicURL); trimmed != "" {
		cfg.PublicURL = trimmed
	}
	if trimmed := strings.TrimSpace(req.HubName); trimmed != "" {
		cfg.HubName = trimmed
	}
	if req.WebEnabled {
		cfg.WebEnabled = true
	}
	if req.TLSSelfSigned {
		cfg.TLSSelfSigned = true
	}
	if trimmed := strings.TrimSpace(req.TLSCertPath); trimmed != "" {
		cfg.TLSCertPath = trimmed
	}
	if trimmed := strings.TrimSpace(req.TLSKeyPath); trimmed != "" {
		cfg.TLSKeyPath = trimmed
	}
	cfg.RequirePairApproval = req.RequirePairApproval

	oldMgr := s.syncHostMgr
	oldCfg := s.syncHostCfg
	needRecreate := oldMgr == nil ||
		oldCfg.DataDir != cfg.DataDir ||
		oldCfg.ListenAddr != cfg.ListenAddr ||
		oldCfg.PublicURL != cfg.PublicURL ||
		oldCfg.TLSSelfSigned != cfg.TLSSelfSigned ||
		oldCfg.TLSCertPath != cfg.TLSCertPath ||
		oldCfg.TLSKeyPath != cfg.TLSKeyPath
	if needRecreate {
		s.syncHostMgr = nil
		s.syncHostGWBound = false
	}
	s.syncHostMu.Unlock()

	if needRecreate && oldMgr != nil {
		stopCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		_ = oldMgr.Stop(stopCtx)
		cancel()
	}

	var mgr *synchub.Manager
	s.syncHostMu.Lock()
	if s.syncHostMgr != nil {
		mgr = s.syncHostMgr
		s.syncHostCfg = cfg
		mgr.HubHandler().Approval().SetRequired(cfg.RequirePairApproval)
		mgr.AttachShortcutsQuickCapture(s.shortcutsQuickCaptureHandler())
		if mgr.RemoteRouter() == nil || !mgr.RemoteRouter().HasLedger() {
			err = s.attachSyncHostRemoteRouter(mgr)
		}
	} else {
		mgr, err = s.openSyncHostManagerLocked(cfg)
	}
	s.syncHostMu.Unlock()
	if err != nil {
		return synchub.HostStatus{}, mapSyncHubErr(err)
	}

	if strings.TrimSpace(req.Password) != "" {
		if _, err := mgr.SetPassword(ctx, req.Password, req.SeparateE2EE); err != nil {
			return synchub.HostStatus{}, mapSyncHubErr(err)
		}
	}

	effectiveWebEnabled := cfg.WebEnabled
	if meta, merr := mgr.Store().GetMeta(ctx); merr == nil {
		if meta.WebEnabled != req.WebEnabled {
			if err := mgr.SetWebEnabled(ctx, req.WebEnabled); err != nil {
				return synchub.HostStatus{}, mapSyncHubErr(err)
			}
		}
		effectiveWebEnabled = req.WebEnabled
	}

	if err := s.attachSyncHostGatewayIfNeeded(mgr, effectiveWebEnabled); err != nil {
		return synchub.HostStatus{}, err
	}
	if err := mgr.Start(ctx); err != nil {
		return synchub.HostStatus{}, mapSyncHubErr(err)
	}

	status, err := mgr.Status(ctx)
	if err != nil {
		return synchub.HostStatus{}, mapSyncHubErr(err)
	}
	s.logs().Logger("sync").Info("sync_host_started",
		slog.String("event", "sync_host_started"),
		slog.String("bound_addr", status.BoundAddr),
		slog.Bool("web_enabled", status.WebEnabled),
		slog.Bool("initialized", status.Initialized),
	)
	return status, nil
}

// SyncHostCreateAutomationToken creates a host automation token. The plaintext is returned once.
func (s *Service) SyncHostCreateAutomationToken(ctx context.Context, req synchub.CreateAutomationTokenRequest) (synchub.CreateAutomationTokenResponse, error) {
	mgr, err := s.ensureSyncHostManager(true)
	if err != nil {
		return synchub.CreateAutomationTokenResponse{}, err
	}
	return mgr.Store().CreateAutomationToken(ctx, req, "")
}

// SyncHostListAutomationTokens lists host automation token metadata without secrets.
func (s *Service) SyncHostListAutomationTokens(ctx context.Context) ([]synchub.AutomationToken, error) {
	mgr, err := s.ensureSyncHostManager(false)
	if err != nil || mgr == nil {
		return nil, err
	}
	return mgr.Store().ListAutomationTokens(ctx)
}

// SyncHostRevokeAutomationToken revokes a host automation token by id.
func (s *Service) SyncHostRevokeAutomationToken(ctx context.Context, id string) error {
	mgr, err := s.ensureSyncHostManager(false)
	if err != nil {
		return err
	}
	if mgr == nil {
		return synchub.ErrNotFound
	}
	return mgr.Store().RevokeAutomationToken(ctx, id)
}

// SyncHostStop gracefully stops the running embedded Sync Hub.
func (s *Service) SyncHostStop(ctx context.Context) (synchub.HostStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	s.syncHostMu.Lock()
	mgr := s.syncHostMgr
	s.syncHostMgr = nil
	s.syncHostGWBound = false
	if s.syncHostBrokerUnsub != nil {
		s.syncHostBrokerUnsub()
		s.syncHostBrokerUnsub = nil
	}
	s.syncHostMu.Unlock()

	if mgr != nil {
		stopCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		err := mgr.Stop(stopCtx)
		cancel()
		if err != nil {
			return synchub.HostStatus{}, mapSyncHubErr(err)
		}
		s.logs().Logger("sync").Info("sync_host_stopped", slog.String("event", "sync_host_stopped"))
	}
	return s.SyncHostStatus(ctx)
}

// SyncHostSetPassword initializes the Sync Hub vault (if uninitialized) or rotates its master password.
func (s *Service) SyncHostSetPassword(ctx context.Context, req SyncHostSetPasswordRequest) (synchub.HostStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.TrimSpace(req.Password) == "" {
		return synchub.HostStatus{}, app.NewError(app.CodeInvalidArgument, false, "同步主机密码不能为空")
	}

	s.syncHostMu.Lock()
	if trimmed := strings.TrimSpace(req.HubName); trimmed != "" {
		s.syncHostCfg.HubName = trimmed
	}
	if req.WebEnabled != nil {
		s.syncHostCfg.WebEnabled = *req.WebEnabled
	}
	s.syncHostMu.Unlock()

	mgr, err := s.ensureSyncHostManager(true)
	if err != nil {
		return synchub.HostStatus{}, err
	}
	meta, err := mgr.SetPassword(ctx, req.Password, req.SeparateE2EE)
	if err != nil {
		return synchub.HostStatus{}, mapSyncHubErr(err)
	}
	if req.WebEnabled != nil && meta.WebEnabled != *req.WebEnabled {
		if err := mgr.SetWebEnabled(ctx, *req.WebEnabled); err != nil {
			return synchub.HostStatus{}, mapSyncHubErr(err)
		}
		meta.WebEnabled = *req.WebEnabled
	}
	if err := s.attachSyncHostGatewayIfNeeded(mgr, meta.WebEnabled); err != nil {
		return synchub.HostStatus{}, err
	}
	status, err := mgr.Status(ctx)
	if err != nil {
		return synchub.HostStatus{}, mapSyncHubErr(err)
	}
	return status, nil
}

// SyncHostPairingInfo returns the public yunshu-sync://v2 URI, SVG QR, and payload (zero secrets).
func (s *Service) SyncHostPairingInfo(ctx context.Context) (synchub.PairingInfo, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	mgr, err := s.ensureSyncHostManager(false)
	if err != nil {
		return synchub.PairingInfo{}, err
	}
	if mgr == nil {
		return synchub.PairingInfo{}, app.WrapError(app.CodeNotFound, false, "同步主机尚未初始化密码", synchub.ErrVaultNotInit)
	}
	info, err := mgr.PairingInfo(ctx)
	if err != nil {
		return synchub.PairingInfo{}, mapSyncHubErr(err)
	}
	return info, nil
}

// SyncHostListDevices lists all client devices paired against the embedded Sync Hub.
func (s *Service) SyncHostListDevices(ctx context.Context) ([]synchub.DeviceRecord, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	mgr, err := s.ensureSyncHostManager(false)
	if err != nil {
		return nil, err
	}
	if mgr == nil {
		return []synchub.DeviceRecord{}, nil
	}
	devices, err := mgr.ListDevices(ctx)
	if err != nil {
		return nil, mapSyncHubErr(err)
	}
	if devices == nil {
		return []synchub.DeviceRecord{}, nil
	}
	return devices, nil
}

// SyncHostRevokeDevice immediately revokes a paired device and all its sessions on the embedded Sync Hub.
func (s *Service) SyncHostRevokeDevice(ctx context.Context, deviceID string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	id := strings.TrimSpace(deviceID)
	if id == "" {
		return app.NewError(app.CodeInvalidArgument, false, "device_id is required")
	}
	mgr, err := s.ensureSyncHostManager(false)
	if err != nil {
		return err
	}
	if mgr == nil {
		return app.WrapError(app.CodeNotFound, false, "同步主机尚未初始化", synchub.ErrNotFound)
	}
	if err := mgr.RevokeDevice(ctx, id); err != nil {
		return mapSyncHubErr(err)
	}
	return nil
}

// SyncHostSetWebEnabled toggles the authenticated Web/PWA RPC gateway on the embedded Sync Hub.
func (s *Service) SyncHostSetWebEnabled(ctx context.Context, enabled bool) (synchub.HostStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	s.syncHostMu.Lock()
	s.syncHostCfg.WebEnabled = enabled
	s.syncHostMu.Unlock()

	mgr, err := s.ensureSyncHostManager(false)
	if err != nil {
		return synchub.HostStatus{}, err
	}
	if mgr == nil {
		return s.SyncHostStatus(ctx)
	}
	if err := mgr.SetWebEnabled(ctx, enabled); err != nil {
		if errors.Is(err, synchub.ErrVaultNotInit) {
			return s.SyncHostStatus(ctx)
		}
		return synchub.HostStatus{}, mapSyncHubErr(err)
	}
	if enabled {
		if err := s.attachSyncHostGatewayIfNeeded(mgr, true); err != nil {
			return synchub.HostStatus{}, err
		}
	}
	status, err := mgr.Status(ctx)
	if err != nil {
		return synchub.HostStatus{}, mapSyncHubErr(err)
	}
	return status, nil
}

func (s *Service) shortcutsQuickCaptureHandler() synchub.ShortcutsQuickCaptureFunc {
	return func(ctx context.Context, text, idempotencyKey string) (synchub.ShortcutsQuickCaptureResponse, error) {
		st, err := s.rt.Store()
		if err != nil || st == nil {
			return synchub.ShortcutsQuickCaptureResponse{}, fmt.Errorf("%w: active ledger store is not ready", synchub.ErrNotFound)
		}
		imp := importsvc.NewImporter(st)
		now := s.rt.Clock()().In(model.Shanghai)
		draft, err := imp.ParseQuickCapture(text, now.Format(time.RFC3339))
		if err != nil {
			return synchub.ShortcutsQuickCaptureResponse{}, mapAppErrToSyncHub(err)
		}

		a := app.New(st,
			app.WithClock(s.rt.Clock()),
			app.WithLogger(s.logs().Logger("app")),
			app.WithConfig(app.Config{
				DefaultCurrency:   "CNY",
				DefaultEntrypoint: "import",
				DefaultActorType:  "user",
				DefaultActorID:    "ios-shortcuts",
			}),
		)

		var merchantPtr *string
		if draft.MerchantName != nil && strings.TrimSpace(*draft.MerchantName) != "" {
			m := strings.TrimSpace(*draft.MerchantName)
			merchantPtr = &m
		}
		var catPtr *string
		if draft.CategoryID != nil && strings.TrimSpace(*draft.CategoryID) != "" {
			c := strings.TrimSpace(*draft.CategoryID)
			catPtr = &c
		}
		var notePtr *string
		if strings.TrimSpace(draft.Note) != "" {
			n := strings.TrimSpace(draft.Note)
			notePtr = &n
		}

		res, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: idempotencyKey,
			ActorType:      "user",
			ActorID:        "ios-shortcuts",
			Entrypoint:     "import",
			OccurredAt:     draft.OccurredAt,
			AmountMinor:    draft.AmountMinor,
			Currency:       draft.Currency,
			Direction:      draft.Direction,
			CategoryID:     catPtr,
			MerchantName:   merchantPtr,
			Note:           notePtr,
			Status:         "pending",
			PendingReason:  "missing_evidence",
			Reason:         "ios_shortcuts_quick_capture",
		})
		if err != nil {
			return synchub.ShortcutsQuickCaptureResponse{}, mapAppErrToSyncHub(err)
		}

		_, _ = s.WidgetsRefreshSnapshot(ctx)

		merchantOut := ""
		if res.Entry.MerchantName != nil {
			merchantOut = *res.Entry.MerchantName
		} else if merchantPtr != nil {
			merchantOut = *merchantPtr
		}
		return synchub.ShortcutsQuickCaptureResponse{
			EntryID:      res.EntryID,
			BusinessDate: res.Entry.BusinessDate,
			AmountMinor:  res.Entry.AmountMinor,
			Currency:     res.Entry.Currency,
			Direction:    res.Entry.Direction,
			MerchantName: merchantOut,
			Status:       res.Status,
		}, nil
	}
}

func (s *Service) structuredQuickCaptureHandler() (synchub.QuickCaptureStructuredFunc, error) {
	return func(ctx context.Context, req synchub.QuickCaptureV2Request, caller synchub.CallerIdentity) (synchub.QuickCaptureV2Response, error) {
		st, err := s.rt.Store()
		if err != nil || st == nil {
			return synchub.QuickCaptureV2Response{}, fmt.Errorf("%w: ledger is not attached", synchub.ErrNotFound)
		}
		a := app.New(st, app.WithClock(s.rt.Clock()), app.WithConfig(app.Config{DefaultCurrency: "CNY", DefaultEntrypoint: "native", DefaultActorType: "user", DefaultActorID: "shortcuts"}))
		ptr := func(v string) *string {
			v = strings.TrimSpace(v)
			if v == "" {
				return nil
			}
			return &v
		}
		wr := app.WriteRequest{IdempotencyKey: req.IdempotencyKey, ActorType: "user", ActorID: "shortcuts", Entrypoint: "native", OccurredAt: req.OccurredAt, AmountMinor: valueInt64(req.AmountMinor), Currency: req.Currency, Direction: req.Direction, CategoryID: ptr(req.CategoryID), AccountID: req.AccountID, MerchantName: ptr(req.MerchantName), Note: ptr(req.Note), Reason: "shortcuts_quick_capture_v2"}
		if caller.Kind == "automation" {
			wr.ActorID = "automation:" + caller.TokenID
		}
		if req.Confirm {
			r, e := a.RecordAndConfirmEntry(ctx, wr)
			if e != nil {
				return synchub.QuickCaptureV2Response{}, mapAppErrToSyncHub(e)
			}
			s.WidgetsInvalidate("shortcuts")
			return synchub.QuickCaptureV2Response{ShortcutsQuickCaptureResponse: synchub.ShortcutsQuickCaptureResponse{EntryID: r.EntryID, BusinessDate: r.Entry.BusinessDate, AmountMinor: r.Entry.AmountMinor, Currency: r.Entry.Currency, Direction: r.Entry.Direction, MerchantName: req.MerchantName, Status: r.Status}, Confirmed: true, Revision: r.Revision, AuditIDs: []string{r.Record.AuditID, r.Confirm.AuditID}, IdempotentReplay: r.IdempotentReplay}, nil
		}
		wr.Status = "pending"
		wr.PendingReason = "missing_evidence"
		r, e := a.RecordEntry(ctx, wr)
		if e != nil {
			return synchub.QuickCaptureV2Response{}, mapAppErrToSyncHub(e)
		}
		s.WidgetsInvalidate("shortcuts")
		auditIDs := []string{}
		if r.AuditID != "" {
			auditIDs = append(auditIDs, r.AuditID)
		}
		return synchub.QuickCaptureV2Response{ShortcutsQuickCaptureResponse: synchub.ShortcutsQuickCaptureResponse{EntryID: r.EntryID, BusinessDate: r.Entry.BusinessDate, AmountMinor: r.Entry.AmountMinor, Currency: r.Entry.Currency, Direction: r.Entry.Direction, MerchantName: req.MerchantName, Status: r.Status}, Confirmed: false, Revision: r.Revision, AuditIDs: auditIDs, IdempotentReplay: r.IdempotentReplay}, nil
	}, nil
}

func valueInt64(v *int64) int64 {
	if v == nil {
		return 0
	}
	return *v
}

func mapAppErrToSyncHub(err error) error {
	switch app.ErrorCode(err) {
	case app.CodeInvalidArgument, app.CodeInvalidRange:
		return fmt.Errorf("%w: %s", synchub.ErrInvalidArgument, err.Error())
	case app.CodeDuplicate, app.CodeIdempotencyConflict, app.CodeIdempotencyInProgress, app.CodeRevisionConflict:
		return fmt.Errorf("%w: %s", synchub.ErrConflict, err.Error())
	case app.CodeNotFound:
		return fmt.Errorf("%w: %s", synchub.ErrNotFound, err.Error())
	default:
		return err
	}
}

func mapSyncHubErr(err error) error {
	if err == nil {
		return nil
	}
	var ae *app.AppError
	if errors.As(err, &ae) {
		return err
	}
	switch {
	case errors.Is(err, synchub.ErrInvalidArgument), errors.Is(err, synchub.ErrUnsupportedVersion):
		return app.WrapError(app.CodeInvalidArgument, false, err.Error(), err)
	case errors.Is(err, synchub.ErrVaultNotInit), errors.Is(err, synchub.ErrNotFound):
		return app.WrapError(app.CodeNotFound, false, err.Error(), err)
	case errors.Is(err, synchub.ErrConflict):
		return app.WrapError(app.CodeRevisionConflict, false, err.Error(), err)
	case errors.Is(err, synchub.ErrDeviceRevoked):
		return app.WrapError(synchub.CodeDeviceRevoked, false, err.Error(), err)
	case errors.Is(err, synchub.ErrAuthInvalid):
		return app.WrapError(synchub.CodeAuthInvalid, false, err.Error(), err)
	case errors.Is(err, synchub.ErrAuthLocked):
		return app.WrapError(synchub.CodeAuthLocked, true, err.Error(), err)
	case errors.Is(err, synchub.ErrWebDisabled):
		return app.WrapError(synchub.CodeWebDisabled, false, err.Error(), err)
	default:
		return app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}
}
