// Package desktop is the binding layer shared by Yunshu's two desktop shells:
// the standalone webview executable in web/ and the native shell in app/.
//
// Each shell keeps its mygo-bound service types in package main, because
// `mygo generate` reads doc comments and parameter names from the package
// that declares a bound method. Every exported method there is a thin wrapper
// around one Service method or one of the Query, Command and CommandOn
// helpers here. A shell describes its state through Runtime: the active
// dataset, its injected clock, its SQLite store and a workspace summary.
// Service owns the rest: the demo read-only guard, store-availability errors,
// app.App construction, backup orchestration, the sync client cache, audit
// queries and diagnostics.
//
// The package reads time only through Runtime.Clock and has no
// platform-specific code, so it builds and tests unchanged on darwin, linux
// and windows.
package desktop

import (
	"context"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/obs"
	"yunshu/internal/store"
)

// Workspace dataset keys reported by Runtime.Dataset.
const (
	DatasetDemo = "demo"
	DatasetReal = "real"
)

// Runtime is the state a desktop shell provides to Service. Implementations
// must be safe for concurrent use: mygo runs every bound call on its own
// goroutine.
type Runtime interface {
	// Dataset reports the active workspace dataset, DatasetDemo or DatasetReal.
	Dataset() string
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
	// Dataset is the active dataset key, DatasetDemo or DatasetReal.
	Dataset string
	// AsOf is the RFC 3339 as-of instant of the active dataset.
	AsOf string
	// Datasets lists every selectable dataset with its entry count.
	Datasets []model.DatasetInfo
}

// Service implements the bindings both shells expose. It is safe for
// concurrent use. Create one with New; the zero value is not usable.
type Service struct {
	rt        Runtime
	logs      func() *obs.Manager
	sync      syncCache
	clientLog clientLogLimiter
}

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

// New returns a Service backed by rt.
func New(rt Runtime, opts ...Option) *Service {
	if rt == nil {
		panic("desktop: New requires a Runtime")
	}
	s := &Service{rt: rt, logs: obs.Default}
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

// errDemoReadOnly rejects an operation in the demo dataset. action completes
// the sentence, for example "写操作" or "同步".
func errDemoReadOnly(action string) error {
	return app.NewError(model.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行"+action)
}

func (s *Service) now() time.Time { return s.rt.Clock()() }

func (s *Service) newApp(st *store.Store) *app.App {
	return app.New(st, app.WithClock(s.rt.Clock()), app.WithLogger(s.logs().Logger("app")), app.WithConfig(appConfig))
}

// ReadApp returns an app.App for read-only queries of persisted entities.
// It works in either dataset: demo mode only isolates writes.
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

// WriteApp returns an app.App for audited writes. The demo dataset is
// read-only, so demo and real data stay isolated.
func (s *Service) WriteApp() (*app.App, error) {
	if s.rt.Dataset() == DatasetDemo {
		return nil, errDemoReadOnly("写操作")
	}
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
// arg. It fails with YUNSHU_PERMISSION_DENIED in the demo dataset.
func Command[A, R any](s *Service, method func(*app.App, context.Context, A) (R, error), arg A) (R, error) {
	a, err := s.WriteApp()
	if err != nil {
		var zero R
		return zero, err
	}
	return method(a, context.Background(), arg)
}

// CommandOn is Command for write methods addressed to existing records, such
// as (*app.App).EditEntry(ctx, entryID, req).
func CommandOn[K, A, R any](s *Service, method func(*app.App, context.Context, K, A) (R, error), key K, arg A) (R, error) {
	a, err := s.WriteApp()
	if err != nil {
		var zero R
		return zero, err
	}
	return method(a, context.Background(), key, arg)
}
