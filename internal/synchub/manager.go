package synchub

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"yunshu/internal/model"
)

// ManagerOption configures a Manager instance.
type ManagerOption func(*Manager)

// WithManagerStoreOptions forwards StoreOption values to the underlying HubStore.
func WithManagerStoreOptions(opts ...StoreOption) ManagerOption {
	return func(m *Manager) {
		m.storeOpts = append(m.storeOpts, opts...)
	}
}

// WithManagerHandlerOptions configures HandlerOptions for the underlying HTTP handler.
func WithManagerHandlerOptions(opts HandlerOptions) ManagerOption {
	return func(m *Manager) {
		m.handlerOpts = opts
	}
}

// WithManagerIfaceEnumerator injects the interface enumerator used for hub URL
// candidate discovery. Tests use it to model Tailscale/LAN/virtual hosts;
// production leaves it nil so DiscoverInterfaceAddrs is used.
func WithManagerIfaceEnumerator(fn IfaceEnumerator) ManagerOption {
	return func(m *Manager) {
		m.ifaces = fn
	}
}

// Manager owns the in-process lifecycle of the Sync Hub + optional RPC Gateway host.
type Manager struct {
	mu          sync.RWMutex
	cfg         HostConfig
	clock       func() time.Time
	storeOpts   []StoreOption
	handlerOpts HandlerOptions

	store        *HubStore
	broker       *EventBroker
	handler      *Handler
	remoteRouter *RemoteRouter
	gateway      http.Handler
	ifaces       IfaceEnumerator

	server    *http.Server
	listener  net.Listener
	boundAddr string
	running   bool
	certPath  string
	keyPath   string
	certFP    string
}

// NewManager opens the HubStore at cfg.DataDir and initializes the Sync Hub Manager.
func NewManager(cfg HostConfig, clock func() time.Time, opts ...ManagerOption) (*Manager, error) {
	if clock == nil {
		return nil, ErrClockRequired
	}
	if strings.TrimSpace(cfg.ListenAddr) == "" {
		cfg.ListenAddr = ":8787"
	}
	m := &Manager{
		cfg:    cfg,
		clock:  clock,
		broker: NewEventBroker(),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(m)
		}
	}

	st, err := OpenHubStore(cfg.DataDir, clock, m.storeOpts...)
	if err != nil {
		return nil, err
	}
	m.store = st

	if m.handlerOpts.UpdateProxy == nil && strings.TrimSpace(cfg.DataDir) != "" {
		m.handlerOpts.UpdateProxy = NewUpdateProxy(UpdateProxyConfig{
			CacheDir: filepath.Join(cfg.DataDir, "update-cache"),
			Clock:    clock,
		})
	}
	h, err := NewHandler(st, m.broker, clock, m.handlerOpts)
	if err != nil {
		_ = st.Close()
		return nil, err
	}
	m.handler = h
	rr, err := NewRemoteRouter(st, m.broker, h, clock, RemoteHostConfig{
		AgentVaultDir: filepath.Join(st.DataDir(), "agent-vault"),
	})
	if err != nil {
		_ = st.Close()
		return nil, err
	}
	m.remoteRouter = rr
	return m, nil
}

// Store returns the underlying HubStore.
func (m *Manager) Store() *HubStore {
	return m.store
}

// Broker returns the shared EventBroker.
func (m *Manager) Broker() *EventBroker {
	return m.broker
}

// HubHandler returns the Sync Hub /v1/* HTTP handler (including AuthenticateRequest).
func (m *Manager) HubHandler() *Handler {
	return m.handler
}

// AttachGateway registers the authenticated Web/PWA RPC gateway handler (served when web_enabled=true).
func (m *Manager) AttachGateway(gw http.Handler) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.gateway = gw
}

// AttachShortcutsQuickCapture attaches a quick-capture handler for POST /v1/shortcuts/quick-capture.
func (m *Manager) AttachShortcutsQuickCapture(fn ShortcutsQuickCaptureFunc) {
	m.handler.SetShortcutsQuickCapture(fn)
}

// AttachQuickCaptureStructured attaches the structured quick-capture v2 handler.
func (m *Manager) AttachQuickCaptureStructured(fn QuickCaptureStructuredFunc) {
	m.handler.SetQuickCaptureStructured(fn)
}

// AttachRemoteHost mounts (or reconfigures) the unified M2.2 + M3.1 RemoteRouter
// for /v1/mcp, /v1/cli/exec, /v1/approvals/*, /v1/agents/*, /v1/routines*,
// /v1/ingress/*, /v1/security/*, /v1/guest-passes*, and /v1/guest/*.
func (m *Manager) AttachRemoteHost(cfg RemoteHostConfig) error {
	if strings.TrimSpace(cfg.AgentVaultDir) == "" && m.store != nil {
		cfg.AgentVaultDir = filepath.Join(m.store.DataDir(), "agent-vault")
	}
	rr, err := NewRemoteRouter(m.store, m.broker, m.handler, m.clock, cfg)
	if err != nil {
		return err
	}
	m.mu.Lock()
	old := m.remoteRouter
	m.remoteRouter = rr
	running := m.running
	m.mu.Unlock()
	if old != nil {
		old.Stop()
	}
	if running {
		rr.Start(context.Background())
	}
	return nil
}

// RemoteRouter returns the mounted M2.2 + M3.1 RemoteRouter.
func (m *Manager) RemoteRouter() *RemoteRouter {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.remoteRouter
}

// Handler returns the unified root HTTP handler routing /v1/* to RemoteRouter / synchub and /* to rpcgateway when web_enabled=true.
func (m *Manager) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/") {
			m.mu.RLock()
			rr := m.remoteRouter
			m.mu.RUnlock()
			if rr != nil && rr.HandlesPath(r.URL.Path) {
				rr.ServeHTTP(w, r)
				return
			}
			m.handler.ServeHTTP(w, r)
			return
		}
		meta, err := m.store.GetMeta(r.Context())
		if errors.Is(err, ErrVaultNotInit) {
			WriteError(w, http.StatusForbidden, CodeWebDisabled, "vault is not initialized")
			return
		}
		if err != nil {
			WriteError(w, http.StatusInternalServerError, CodeInternal, err.Error())
			return
		}
		if !meta.WebEnabled {
			WriteError(w, http.StatusForbidden, CodeWebDisabled, "web gateway is disabled on this hub")
			return
		}
		m.mu.RLock()
		gw := m.gateway
		m.mu.RUnlock()
		if gw == nil {
			WriteError(w, http.StatusNotFound, CodeNotFound, "web gateway is not attached")
			return
		}
		gw.ServeHTTP(w, r)
	})
}

// SetPassword initializes the vault if needed, or rotates the vault password when already initialized.
func (m *Manager) SetPassword(ctx context.Context, password string, separateE2EE bool) (VaultMeta, error) {
	meta, err := m.store.GetMeta(ctx)
	if errors.Is(err, ErrVaultNotInit) {
		hubName := m.cfg.HubName
		if strings.TrimSpace(hubName) == "" {
			if hn, herr := os.Hostname(); herr == nil && strings.TrimSpace(hn) != "" {
				hubName = hn + " · 云枢"
			} else {
				hubName = "Yunshu Personal Hub"
			}
		}
		return m.store.InitVault(ctx, hubName, password, separateE2EE, m.cfg.WebEnabled, false)
	}
	if err != nil {
		return VaultMeta{}, err
	}
	if err := m.store.RotatePassword(ctx, password); err != nil {
		return VaultMeta{}, err
	}
	_ = meta
	return m.store.GetMeta(ctx)
}

// SetWebEnabled updates web_enabled in vault_meta and host config.
func (m *Manager) SetWebEnabled(ctx context.Context, enabled bool) error {
	m.mu.Lock()
	m.cfg.WebEnabled = enabled
	m.mu.Unlock()
	return m.store.SetWebEnabled(ctx, enabled)
}

// Start begins listening on cfg.ListenAddr (with TLS if configured) and serving HTTP requests.
func (m *Manager) Start(ctx context.Context) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.running {
		return nil
	}

	var tlsCfg *tls.Config
	var certPath, keyPath, certFP string

	if m.cfg.TLSCertPath != "" && m.cfg.TLSKeyPath != "" {
		certPath = m.cfg.TLSCertPath
		keyPath = m.cfg.TLSKeyPath
		fp, err := CertFingerprintPEM(certPath)
		if err != nil {
			return err
		}
		certFP = fp
		cert, err := tls.LoadX509KeyPair(certPath, keyPath)
		if err != nil {
			return err
		}
		tlsCfg = &tls.Config{
			MinVersion:   tls.VersionTLS12,
			Certificates: []tls.Certificate{cert},
		}
	} else if m.cfg.TLSSelfSigned {
		var extraHosts []string
		var extraIPs []net.IP
		if m.cfg.PublicURL != "" {
			if u, err := url.Parse(m.cfg.PublicURL); err == nil {
				if ip := net.ParseIP(u.Hostname()); ip != nil {
					extraIPs = append(extraIPs, ip)
				} else if u.Hostname() != "" {
					extraHosts = append(extraHosts, u.Hostname())
				}
			}
		}
		var err error
		certPath, keyPath, certFP, err = EnsureSelfSignedTLS(filepath.Join(m.store.DataDir(), "tls"), extraIPs, extraHosts, m.clock)
		if err != nil {
			return err
		}
		cert, err := tls.LoadX509KeyPair(certPath, keyPath)
		if err != nil {
			return err
		}
		tlsCfg = &tls.Config{
			MinVersion:   tls.VersionTLS12,
			Certificates: []tls.Certificate{cert},
		}
	}

	ln, err := net.Listen("tcp", m.cfg.ListenAddr)
	if err != nil {
		return err
	}
	if tlsCfg != nil {
		ln = tls.NewListener(ln, tlsCfg)
	}

	m.certPath = certPath
	m.keyPath = keyPath
	m.certFP = certFP
	m.handler.SetCertFingerprint(certFP)
	m.listener = ln
	m.boundAddr = ln.Addr().String()
	m.running = true
	m.server = &http.Server{
		Handler:           m.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	if m.remoteRouter != nil {
		m.remoteRouter.Start(ctx)
	}

	srv := m.server
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			m.mu.Lock()
			m.running = false
			m.mu.Unlock()
		}
	}()
	return nil
}

// Stop gracefully shuts down the HTTP server, routine scheduler, EventBroker, and SQLite store.
func (m *Manager) Stop(ctx context.Context) error {
	m.mu.Lock()
	srv := m.server
	rr := m.remoteRouter
	wasRunning := m.running
	m.running = false
	m.server = nil
	m.listener = nil
	m.mu.Unlock()

	var errs []error
	if rr != nil {
		rr.Stop()
	}
	// Close the EventBroker before srv.Shutdown so active SSE streams unblock immediately.
	m.broker.Close()
	if wasRunning && srv != nil {
		shutCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
		err := srv.Shutdown(shutCtx)
		cancel()
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			if closeErr := srv.Close(); closeErr != nil && !errors.Is(closeErr, http.ErrServerClosed) {
				errs = append(errs, closeErr)
			} else if !errors.Is(err, context.DeadlineExceeded) {
				errs = append(errs, err)
			}
		}
	}
	if m.store != nil {
		if err := m.store.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// BoundAddr returns the active TCP listener address (e.g. "127.0.0.1:54321"), or empty if stopped.
func (m *Manager) BoundAddr() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.boundAddr
}

// URLCandidates returns every discovered hub connection URL with its
// classification, rank, and pairing-URI eligibility, best first. Virtual
// interface addresses stay visible with InPairingURI=false.
func (m *Manager) URLCandidates() []HubURLCandidate {
	m.mu.RLock()
	cfg := m.cfg
	bound := m.boundAddr
	hasTLS := m.certFP != ""
	ifaces := m.ifaces
	m.mu.RUnlock()

	scheme := "http"
	if hasTLS || cfg.TLSSelfSigned || cfg.TLSCertPath != "" {
		scheme = "https"
	}

	port := 8787
	if bound != "" {
		if _, pStr, err := net.SplitHostPort(bound); err == nil {
			if p, perr := strconv.Atoi(pStr); perr == nil && p > 0 {
				port = p
			}
		}
	} else if _, pStr, err := net.SplitHostPort(cfg.ListenAddr); err == nil {
		if p, perr := strconv.Atoi(pStr); perr == nil && p > 0 {
			port = p
		}
	}

	return BuildHubURLCandidates(CandidateOptions{
		Scheme:     scheme,
		Port:       port,
		PublicURL:  cfg.PublicURL,
		BoundAddr:  bound,
		ListenAddr: cfg.ListenAddr,
		Ifaces:     ifaces,
	})
}

// URLs returns the ordered public/LAN connection URLs for the hub. It mirrors
// the `urls` array of the pairing payload: candidates with InPairingURI=true,
// best rank first, capped at MaxPairingURLCandidates.
func (m *Manager) URLs() []string {
	return PairingURLs(m.URLCandidates())
}

// PairingInfo constructs public PairingPayload, yunshu-sync://v2 URI, SVG QR, and terminal ASCII QR.
func (m *Manager) PairingInfo(ctx context.Context) (PairingInfo, error) {
	meta, err := m.store.GetMeta(ctx)
	if err != nil {
		return PairingInfo{}, err
	}
	m.mu.RLock()
	certFP := m.certFP
	m.mu.RUnlock()
	if certFP == "" && m.cfg.TLSCertPath != "" {
		if fp, ferr := CertFingerprintPEM(m.cfg.TLSCertPath); ferr == nil {
			certFP = fp
		}
	} else if certFP == "" && m.cfg.TLSSelfSigned {
		cand := filepath.Join(m.store.DataDir(), "tls", "hub-cert.pem")
		if fp, ferr := CertFingerprintPEM(cand); ferr == nil {
			certFP = fp
		}
	}

	candidates := m.URLCandidates()
	urls := PairingURLs(candidates)

	payload := PairingPayload{
		V:          2,
		HubID:      meta.HubID,
		HubName:    meta.HubName,
		URLs:       urls,
		CertFP:     certFP,
		WebEnabled: meta.WebEnabled,
		IssuedAt:   m.clock().In(model.Shanghai).Format(time.RFC3339),
	}
	uri, err := EncodePairingURI(payload)
	if err != nil {
		return PairingInfo{}, err
	}
	svg, err := RenderQRSVG(uri)
	if err != nil {
		return PairingInfo{}, err
	}
	ascii, err := RenderQRASCII(uri)
	if err != nil {
		return PairingInfo{}, err
	}
	info := PairingInfo{
		Payload:       payload,
		URI:           uri,
		QRSVG:         svg,
		QRASCII:       ascii,
		URLCandidates: candidates,
	}
	if m.handler.Approval().Required() {
		code, exp, cerr := m.handler.Approval().CurrentCode()
		if cerr != nil {
			return PairingInfo{}, cerr
		}
		info.PairCode = code
		info.PairCodeExpiresAt = exp
	}
	return info, nil
}

// ListDevices returns all registered client devices.
func (m *Manager) ListDevices(ctx context.Context) ([]DeviceRecord, error) {
	return m.store.ListDevices(ctx, "")
}

// RevokeDevice immediately revokes deviceID and publishes an SSE device_revoked event.
func (m *Manager) RevokeDevice(ctx context.Context, deviceID string) error {
	if err := m.store.RevokeDevice(ctx, deviceID); err != nil {
		return err
	}
	m.broker.Publish(Event{
		Type:     EventDeviceRevoked,
		DeviceID: deviceID,
		Payload:  map[string]any{"device_id": deviceID},
	})
	return nil
}

// Status returns the current host status summary.
func (m *Manager) Status(ctx context.Context) (HostStatus, error) {
	m.mu.RLock()
	running := m.running
	listenAddr := m.cfg.ListenAddr
	boundAddr := m.boundAddr
	certFP := m.certFP
	rr := m.remoteRouter
	m.mu.RUnlock()

	caps := []string{"sync.v2", "blobs.v1", "sse.v1"}
	if m.handler.onShortcutsQuickCapture != nil {
		caps = append(caps, "shortcuts.v1")
	}
	if m.handler.quickCaptureStructured != nil {
		caps = append(caps, "shortcuts.v2")
	}
	caps = append(caps, "automation_tokens.v1")
	if rr != nil {
		caps = append(caps, "security.v1", "agents.v1", "routines.v1", "guest_pass.v1")
		if rr.HasLedger() {
			caps = append(caps, "mcp.v1", "cli_exec.v1", "approvals.v1", "ingress.v1")
		}
	}

	candidates := m.URLCandidates()
	urls := PairingURLs(candidates)

	meta, err := m.store.GetMeta(ctx)
	if errors.Is(err, ErrVaultNotInit) {
		return HostStatus{
			Running:         running,
			Initialized:     false,
			ListenAddr:      listenAddr,
			BoundAddr:       boundAddr,
			URLs:            urls,
			URLCandidates:   candidates,
			CertFP:          certFP,
			Capabilities:    caps,
			PairingRequired: m.handler.Approval().Required(),
		}, nil
	}
	if err != nil {
		return HostStatus{}, err
	}
	state, err := m.store.SyncState(ctx, "")
	if err != nil {
		return HostStatus{}, err
	}
	_, activeCount, err := m.store.CountDevices(ctx)
	if err != nil {
		return HostStatus{}, err
	}
	return HostStatus{
		Running:         running,
		HubID:           meta.HubID,
		HubName:         meta.HubName,
		Initialized:     true,
		WebEnabled:      meta.WebEnabled,
		SeparateE2EE:    meta.SeparateE2EE,
		ListenAddr:      listenAddr,
		BoundAddr:       boundAddr,
		URLs:            urls,
		URLCandidates:   candidates,
		CertFP:          certFP,
		DeviceCount:     activeCount,
		HeadSeq:         state.HeadSeq,
		EnvelopeCount:   state.EnvelopeCount,
		BlobCount:       state.BlobCount,
		HasWrappedKey:   meta.WrappedDataKey != "",
		Capabilities:    caps,
		PairingRequired: m.handler.Approval().Required(),
	}, nil
}
