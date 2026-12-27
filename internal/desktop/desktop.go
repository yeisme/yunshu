// Package desktop is the binding layer shared by Yunshu's two desktop shells:
// the standalone webview executable in web/ and the native shell in app/.
//
// Each shell keeps its mygo-bound service types in package main, because
// `mygo generate` reads doc comments and parameter names from the package
// that declares a bound method. Every exported method there is a thin wrapper
// around one Service method or one of the Query, Command and CommandOn
// helpers here. A shell describes its state through Runtime: the active
// dataset, its injected clock, its SQLite store and a workspace summary.
// Service handles store-availability errors,
// app.App construction, backup orchestration, the sync client cache, audit
// queries and diagnostics.
//
// The package reads time only through Runtime.Clock and has no
// platform-specific code, so it builds and tests unchanged on darwin, linux
// and windows.
package desktop

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/agentrt"
	"yunshu/internal/app"
	"yunshu/internal/mobilebridge"
	"yunshu/internal/model"
	"yunshu/internal/obs"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
	"yunshu/internal/widgets"
)

// DatasetReal identifies the local SQLite workspace.
const DatasetReal = "real"

// Runtime is the state a desktop shell provides to Service. Implementations
// must be safe for concurrent use: mygo runs every bound call on its own
// goroutine.
type Runtime interface {
	// Clock returns the shell's injected clock, which must not be nil.
	// Service never reads the wall clock itself (spec/time-and-timezone.md).
	Clock() func() time.Time
	// Store returns the shell's SQLite store. A shell may open it on first
	// use, as the native shell does. (nil, nil) means no store is bound.
	Store() (*store.Store, error)
	// Workspace summarizes the active workspace for the diagnostics bundle.
	Workspace() (WorkspaceStatus, error)
}

// WorkspaceStatus is the part of a shell's Workspace.Info that shared
// bindings read.
type WorkspaceStatus struct {
	// Dataset is the active dataset key, DatasetReal.
	Dataset string
	// AsOf is the RFC 3339 as-of instant of the active dataset.
	AsOf string
	// Datasets lists every selectable dataset with its entry count.
	Datasets []model.DatasetInfo
}

// Service implements the bindings both shells expose. It is safe for
// concurrent use. Create one with New; the zero value is not usable.
type Service struct {
	rt            Runtime
	agentVaultDir func() (string, error)
	logs          func() *obs.Manager
	clientLog     clientLogLimiter

	syncHostMu          sync.Mutex
	syncHostMgr         *synchub.Manager
	syncHostCfg         synchub.HostConfig
	syncHostDataDir     func() (string, error)
	syncHostOpts        []synchub.ManagerOption
	syncHostGW          SyncHostGatewayFactory
	syncHostGWBound     bool
	syncHostBrokerUnsub func()
	syncHostExternal    bool

	syncClientMu      sync.Mutex
	syncClientStore   *store.Store
	syncClientDBPath  string
	syncClientProfile string
	syncClient        *syncclient.Client
	syncClientCustody syncclient.TokenCustody

	widgetsMu          sync.Mutex
	widgetsNotifyWg    sync.WaitGroup
	widgetsClosedStore *store.Store
	widgetsStore       *store.Store
	widgetsDBPath      string
	widgetsProfile     string
	widgetsMgr         *widgets.Manager
	widgetsBridge      *mobilebridge.Bridge

	agentRtMu   sync.Mutex
	agentRtMgr  *agentrt.Manager
	agentRtSink agentrt.EventSink
}

// SyncHostGatewayFactory builds the authenticated Web/PWA HTTP handler attached
// to a running synchub.Manager whenever web_enabled=true.
type SyncHostGatewayFactory func(mgr *synchub.Manager) (http.Handler, error)

// Option configures a Service.
type Option func(*Service)

// WithLogs replaces the logging manager provider, which defaults to
// obs.Default. The provider is called on every use, so a manager installed
// later with obs.SetDefault takes effect immediately. Tests use this option
// to observe an isolated manager instead of the process-wide one.
func WithLogs(logs func() *obs.Manager) Option {
	return func(s *Service) {
		if logs != nil {
			s.logs = logs
		}
	}
}

// WithAgentVaultDir binds vault operations to a shell-owned directory.
func WithAgentVaultDir(resolve func() (string, error)) Option {
	return func(s *Service) { s.agentVaultDir = resolve }
}

// WithSyncHostGatewayFactory installs the authenticated Web/PWA RPC gateway factory
// used when the embedded Sync Hub enables web access.
func WithSyncHostGatewayFactory(fn SyncHostGatewayFactory) Option {
	return func(s *Service) { s.syncHostGW = fn }
}

// WithSyncHostDataDir overrides the directory where the embedded Sync Hub stores hub.db and TLS material.
func WithSyncHostDataDir(resolve func() (string, error)) Option {
	return func(s *Service) { s.syncHostDataDir = resolve }
}

// WithSyncHostManagerOptions forwards extra synchub.ManagerOption values (such as test KDF params).
func WithSyncHostManagerOptions(opts ...synchub.ManagerOption) Option {
	return func(s *Service) {
		s.syncHostOpts = append(s.syncHostOpts, opts...)
	}
}

// WithSyncClientCustody overrides the TokenCustody backend used by syncclient.Client.
func WithSyncClientCustody(c syncclient.TokenCustody) Option {
	return func(s *Service) { s.syncClientCustody = c }
}

// WithWidgetsBridge overrides the mobilebridge.Bridge used for widget snapshot publishing and QR scanning.
func WithWidgetsBridge(b *mobilebridge.Bridge) Option {
	return func(s *Service) { s.widgetsBridge = b }
}

// SetSyncHostGatewayFactory installs or replaces the Web/PWA gateway factory on an existing Service.
func (s *Service) SetSyncHostGatewayFactory(fn SyncHostGatewayFactory) {
	s.syncHostMu.Lock()
	s.syncHostGW = fn
	s.syncHostGWBound = false
	s.syncHostMu.Unlock()
}

// SetSyncHostDataDir installs or replaces the Sync Hub data directory resolver on an existing Service.
func (s *Service) SetSyncHostDataDir(resolve func() (string, error)) {
	s.syncHostMu.Lock()
	s.syncHostDataDir = resolve
	s.syncHostMu.Unlock()
}

// AttachSyncHostManager binds an externally managed synchub.Manager (e.g. from yunshud)
// so SyncHost.* RPC calls inspect and manage the live running hub without stopping it on Close().
func (s *Service) AttachSyncHostManager(mgr *synchub.Manager, dataDir string) {
	s.syncHostMu.Lock()
	defer s.syncHostMu.Unlock()
	if s.syncHostBrokerUnsub != nil {
		s.syncHostBrokerUnsub()
		s.syncHostBrokerUnsub = nil
	}
	s.syncHostMgr = mgr
	s.syncHostCfg.DataDir = strings.TrimSpace(dataDir)
	s.syncHostGWBound = true
	s.syncHostExternal = mgr != nil
	if mgr != nil {
		sub, unsub := mgr.Broker().Subscribe("")
		s.syncHostBrokerUnsub = unsub
		go func() {
			for ev := range sub {
				if ev.Type == synchub.EventWorkspaceChanged {
					s.WidgetsInvalidate("hub:" + fmt.Sprint(ev.Payload))
				}
			}
		}()
	}
}

// Close gracefully stops any running embedded Sync Hub and pending widget refresh timers.
func (s *Service) Close() error {
	var errs []error
	curStore, _ := s.rt.Store()
	s.widgetsMu.Lock()
	if curStore != nil {
		s.widgetsClosedStore = curStore
	} else if s.widgetsStore != nil {
		s.widgetsClosedStore = s.widgetsStore
	}
	if s.widgetsMgr != nil {
		s.widgetsMgr.Stop()
		s.widgetsMgr = nil
	}
	s.widgetsMu.Unlock()

	// Drain any in-flight notifyWrite goroutines before stopping a newly created
	// widgets manager so Windows TempDir cleanup never races with widget files.
	s.widgetsNotifyWg.Wait()

	s.widgetsMu.Lock()
	if s.widgetsMgr != nil {
		s.widgetsMgr.Stop()
		s.widgetsMgr = nil
	}
	s.widgetsMu.Unlock()

	s.syncHostMu.Lock()
	mgr := s.syncHostMgr
	external := s.syncHostExternal
	s.syncHostMgr = nil
	s.syncHostGWBound = false
	s.syncHostExternal = false
	if s.syncHostBrokerUnsub != nil {
		s.syncHostBrokerUnsub()
		s.syncHostBrokerUnsub = nil
	}
	s.syncHostMu.Unlock()

	if mgr != nil && !external {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := mgr.Stop(ctx); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// New returns a Service backed by rt.
func New(rt Runtime, opts ...Option) *Service {
	if rt == nil {
		panic("desktop: New requires a Runtime")
	}
	s := &Service{
		rt:            rt,
		agentVaultDir: func() (string, error) { return agentauth.ResolveVaultDir("") },
		logs:          obs.Default,
		widgetsBridge: mobilebridge.New(mobilebridge.Options{}),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// appConfig is the write metadata both shells have always used: amounts
// default to CNY, and writes are attributed to the local user through the
// webview entrypoint.
var appConfig = app.Config{
	DefaultCurrency:   "CNY",
	DefaultEntrypoint: "webview",
	DefaultActorType:  "user",
	DefaultActorID:    "local-user",
}

const storeNotReadyMessage = "SQLite 账本尚未就绪"

func errStoreNotReady() error {
	return app.NewError(model.CodeStorageUnavailable, true, storeNotReadyMessage)
}

func (s *Service) now() time.Time { return s.rt.Clock()() }

func (s *Service) newApp(st *store.Store) *app.App {
	return app.New(st, app.WithClock(s.rt.Clock()), app.WithLogger(s.logs().Logger("app")), app.WithConfig(appConfig))
}

// ReadApp returns an app.App for read-only queries of persisted entities.
func (s *Service) ReadApp() (*app.App, error) {
	st, err := s.rt.Store()
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return nil, errStoreNotReady()
	}
	return s.newApp(st), nil
}

// WriteApp returns an app.App for audited writes.
func (s *Service) WriteApp() (*app.App, error) {
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return nil, errStoreNotReady()
	}
	return s.newApp(st), nil
}

// Query runs an app.App read method such as (*app.App).GetGoal with arg.
func Query[A, R any](s *Service, method func(*app.App, context.Context, A) (R, error), arg A) (R, error) {
	a, err := s.ReadApp()
	if err != nil {
		var zero R
		return zero, err
	}
	return method(a, context.Background(), arg)
}

// Command runs an app.App write method such as (*app.App).RecordEntry with
// arg.
func Command[A, R any](s *Service, method func(*app.App, context.Context, A) (R, error), arg A) (R, error) {
	a, err := s.WriteApp()
	if err != nil {
		var zero R
		return zero, err
	}
	r, err := method(a, context.Background(), arg)
	if err == nil {
		s.notifyWrite("command")
	}
	return r, err
}

// CommandOn is Command for write methods addressed to existing records, such
// as (*app.App).EditEntry(ctx, entryID, req).
func CommandOn[K, A, R any](s *Service, method func(*app.App, context.Context, K, A) (R, error), key K, arg A) (R, error) {
	a, err := s.WriteApp()
	if err != nil {
		var zero R
		return zero, err
	}
	r, err := method(a, context.Background(), key, arg)
	if err == nil {
		s.notifyWrite("command")
	}
	return r, err
}

func (s *Service) notifyWrite(reason string) {
	curStore, err := s.rt.Store()
	if err != nil || curStore == nil {
		return
	}
	s.widgetsMu.Lock()
	closed := s.widgetsClosedStore != nil && s.widgetsClosedStore == curStore
	if !closed {
		s.widgetsNotifyWg.Add(1)
	}
	s.widgetsMu.Unlock()
	if closed {
		return
	}
	go func() {
		defer s.widgetsNotifyWg.Done()
		if mgr, err := s.getWidgetsManager(); err == nil {
			s.widgetsMu.Lock()
			stillOpen := s.widgetsClosedStore == nil || s.widgetsClosedStore != curStore
			s.widgetsMu.Unlock()
			if stillOpen {
				mgr.Invalidate(reason)
			}
		}
	}()
}
