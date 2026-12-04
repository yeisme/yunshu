package synchub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"yunshu/internal/model"
)

const (
	hubDBFileName     = "sync-hub.db"
	hubConfigFileName = "sync_hub.json"
	shutdownTimeout   = 5 * time.Second
)

// HubStatus describes the live and persisted state of the embedded LAN E2E Sync Hub.
type HubStatus struct {
	Running       bool     `json:"running"`
	ListenAddr    string   `json:"listen_addr"`
	BoundAddr     string   `json:"bound_addr"`
	HubDBPath     string   `json:"hub_db_path"`
	AutoStart     bool     `json:"auto_start"`
	ReachableURLs []string `json:"reachable_urls"`
	DeviceCount   int      `json:"device_count"`
	UserCount     int      `json:"user_count"`
	PushCount     int64    `json:"push_count"`
	PullCount     int64    `json:"pull_count"`
	StartedAt     string   `json:"started_at"`
	LastError     string   `json:"last_error,omitempty"`
}

type hubConfig struct {
	AutoStart  bool   `json:"auto_start"`
	ListenAddr string `json:"listen_addr"`
}

// Manager controls the lifecycle, configuration persistence, and isolated SQLite storage
// of Yunshu's built-in pure-Go E2E Encrypted LAN Sync Hub.
type Manager struct {
	cfgDir    string
	hubDBPath string
	cfgPath   string
	clock     func() time.Time

	mu         sync.Mutex
	autoStart  bool
	listenAddr string
	running    bool
	boundAddr  string
	startedAt  string
	lastError  string

	store   *hubStore
	handler *hubHandler
	pairing *PairingController
	server  *http.Server
	doneCh  chan struct{}
}

// NewManager constructs a Sync Hub Manager storing sync-hub.db and sync_hub.json inside cfgDir.
// clock must be non-nil (typically returning time in model.Shanghai).
func NewManager(cfgDir string, clock func() time.Time) *Manager {
	if clock == nil {
		panic("synchub: NewManager requires a non-nil clock")
	}
	dir := strings.TrimSpace(cfgDir)
	if dir == "" {
		dir = "."
	}
	m := &Manager{
		cfgDir:     dir,
		hubDBPath:  filepath.Join(dir, hubDBFileName),
		cfgPath:    filepath.Join(dir, hubConfigFileName),
		clock:      clock,
		listenAddr: DefaultListenAddr,
		pairing:    NewPairingController(clock),
	}
	m.loadConfigLocked()
	return m
}

// PairingController returns this hub's in-memory 6-digit pairing code and host approval controller.
func (m *Manager) PairingController() *PairingController {
	return m.pairing
}

func (m *Manager) loadConfigLocked() {
	raw, err := os.ReadFile(m.cfgPath)
	if err != nil {
		return
	}
	var cfg hubConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return
	}
	m.autoStart = cfg.AutoStart
	if strings.TrimSpace(cfg.ListenAddr) != "" {
		m.listenAddr = strings.TrimSpace(cfg.ListenAddr)
	}
}

func (m *Manager) saveConfigLocked() error {
	if err := os.MkdirAll(m.cfgDir, 0o700); err != nil {
		return fmt.Errorf("synchub: create config dir: %w", err)
	}
	payload, err := json.MarshalIndent(hubConfig{
		AutoStart:  m.autoStart,
		ListenAddr: m.listenAddr,
	}, "", "  ")
	if err != nil {
		return fmt.Errorf("synchub: marshal config: %w", err)
	}
	payload = append(payload, '\n')

	tmp, err := os.CreateTemp(m.cfgDir, hubConfigFileName+".*.tmp")
	if err != nil {
		return fmt.Errorf("synchub: create temp config: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := func() { _ = os.Remove(tmpName) }

	if runtime.GOOS != "windows" {
		_ = tmp.Chmod(0o600)
	}
	if _, err := tmp.Write(payload); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("synchub: write temp config: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("synchub: sync temp config: %w", err)
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return fmt.Errorf("synchub: close temp config: %w", err)
	}
	if err := replaceFile(tmpName, m.cfgPath); err != nil {
		cleanup()
		return fmt.Errorf("synchub: rename config: %w", err)
	}
	if runtime.GOOS != "windows" {
		_ = os.Chmod(m.cfgPath, 0o600)
	}
	return nil
}

func replaceFile(src, dst string) error {
	err := os.Rename(src, dst)
	if err == nil || runtime.GOOS != "windows" {
		return err
	}
	if rmErr := os.Remove(dst); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
		return err
	}
	return os.Rename(src, dst)
}

// Start opens sync-hub.db, binds addr (defaulting to saved ListenAddr or 0.0.0.0:8787),
// and serves the E2E encrypted sync hub over HTTP.
func (m *Manager) Start(addr string) (HubStatus, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	targetAddr := strings.TrimSpace(addr)
	if targetAddr == "" {
		targetAddr = ResolveListenAddr(m.listenAddr)
	}

	if m.running {
		if targetAddr == m.listenAddr {
			return m.statusLocked(), nil
		}
		if err := m.stopLocked(); err != nil {
			return m.statusLocked(), err
		}
	}

	st, err := openHubStore(m.hubDBPath, m.clock)
	if err != nil {
		m.lastError = err.Error()
		return m.statusLocked(), err
	}

	ln, err := net.Listen("tcp", targetAddr)
	if err != nil {
		_ = st.Close()
		m.lastError = err.Error()
		return m.statusLocked(), fmt.Errorf("synchub: listen %s: %w", targetAddr, err)
	}

	handler := newHubHandler(st)
	handler.pairing = m.pairing
	srv := &http.Server{
		Addr:              targetAddr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	doneCh := make(chan struct{})
	m.store = st
	m.handler = handler
	m.server = srv
	m.doneCh = doneCh
	m.listenAddr = targetAddr
	m.boundAddr = ln.Addr().String()
	m.running = true
	m.startedAt = m.clock().In(model.Shanghai).Format(time.RFC3339)
	m.lastError = ""

	go func() {
		serveErr := srv.Serve(ln)
		close(doneCh) // Stop waits for Serve while holding m.mu.
		if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			m.mu.Lock()
			if m.server == srv {
				m.running = false
				m.lastError = serveErr.Error()
			}
			m.mu.Unlock()
		}
	}()

	return m.statusLocked(), nil
}

// Stop gracefully shuts down the running Sync Hub HTTP server (5s timeout) and closes sync-hub.db.
func (m *Manager) Stop() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.stopLocked()
}

func (m *Manager) stopLocked() error {
	if !m.running && m.server == nil && m.store == nil {
		return nil
	}

	srv := m.server
	st := m.store
	doneCh := m.doneCh

	m.running = false
	m.boundAddr = ""
	m.startedAt = ""
	m.server = nil
	m.handler = nil
	m.store = nil
	m.doneCh = nil

	var firstErr error
	if srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil && !errors.Is(err, http.ErrServerClosed) {
			firstErr = err
			_ = srv.Close()
		}
	}
	if doneCh != nil {
		<-doneCh
	}
	if st != nil {
		if err := st.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if firstErr != nil {
		m.lastError = firstErr.Error()
	}
	return firstErr
}

// Status returns a snapshot of the Sync Hub's runtime state, reachable URLs, and usage counters.
func (m *Manager) Status() HubStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.statusLocked()
}

func (m *Manager) statusLocked() HubStatus {
	st := HubStatus{
		Running:       m.running,
		ListenAddr:    ResolveListenAddr(m.listenAddr),
		BoundAddr:     m.boundAddr,
		HubDBPath:     m.hubDBPath,
		AutoStart:     m.autoStart,
		ReachableURLs: []string{},
		StartedAt:     m.startedAt,
		LastError:     m.lastError,
	}
	if m.running {
		st.ReachableURLs = EnumerateReachableURLs(m.boundAddr)
		if m.handler != nil {
			st.PushCount = m.handler.PushCount()
			st.PullCount = m.handler.PullCount()
		}
		if m.store != nil {
			users, devices, err := m.store.Counts(context.Background())
			if err == nil {
				st.UserCount = users
				st.DeviceCount = devices
			}
		}
	}
	return st
}

// SetAutoStart persists the auto-start preference and optional listen address to sync_hub.json (0600).
func (m *Manager) SetAutoStart(enabled bool, addr string) (HubStatus, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	m.autoStart = enabled
	if trimmed := strings.TrimSpace(addr); trimmed != "" {
		m.listenAddr = trimmed
	}
	if err := m.saveConfigLocked(); err != nil {
		m.lastError = err.Error()
		return m.statusLocked(), err
	}
	return m.statusLocked(), nil
}

// MaybeAutoStart starts the Sync Hub if auto-start is enabled in sync_hub.json.
func (m *Manager) MaybeAutoStart() (HubStatus, error) {
	m.mu.Lock()
	shouldStart := m.autoStart && !m.running
	addr := m.listenAddr
	m.mu.Unlock()

	if !shouldStart {
		return m.Status(), nil
	}
	return m.Start(addr)
}
