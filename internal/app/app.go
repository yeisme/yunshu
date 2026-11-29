package app

import (
	"context"
	"database/sql"
	"log/slog"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// Store is the persistence boundary required by the application use-case layer.
// *store.Store satisfies this interface directly.
type Store interface {
	WithTx(ctx context.Context, fn func(tx *sql.Tx) error) error
	WithReadTx(ctx context.Context, fn func(tx *sql.Tx) error) error
	Dataset(asOf time.Time) (*ledger.Dataset, error)
	CountEntries() (int, error)
	Entries() ([]model.LedgerEntry, error)
}

// Config configures default actor/entrypoint/currency metadata for writes when
// callers omit optional envelope fields.
type Config struct {
	DefaultCurrency   string
	DefaultEntrypoint string
	DefaultActorType  string
	DefaultActorID    string
	DefaultAccountID  string
}

func (c Config) withDefaults() Config {
	if c.DefaultCurrency == "" {
		c.DefaultCurrency = "CNY"
	}
	if c.DefaultEntrypoint == "" {
		c.DefaultEntrypoint = "webview"
	}
	if c.DefaultActorType == "" {
		c.DefaultActorType = "user"
	}
	if c.DefaultActorID == "" {
		c.DefaultActorID = "local-user"
	}
	return c
}

// AuditWriter appends a hash-chained audit event inside the caller's SQLite
// transaction. Swapping it via WithAuditWriter enables deterministic failure
// injection in tests without bypassing transactional boundaries.
type AuditWriter interface {
	Append(ctx context.Context, tx *sql.Tx, rec AuditRecord) (AuditEntry, error)
}

// AuditWriterFunc adapts a function to AuditWriter.
type AuditWriterFunc func(ctx context.Context, tx *sql.Tx, rec AuditRecord) (AuditEntry, error)

func (f AuditWriterFunc) Append(ctx context.Context, tx *sql.Tx, rec AuditRecord) (AuditEntry, error) {
	return f(ctx, tx, rec)
}

// App is the shared application use-case layer consumed by webview, native,
// CLI, and MCP entrypoints. All mutating ledger operations pass through here
// so validation, idempotency, optimistic locking, audit hash chaining, and
// changelog recording execute atomically in one SQLite transaction.
type App struct {
	store       Store
	clock       func() time.Time
	config      Config
	auditWriter AuditWriter
	logger      *slog.Logger
}

// Option customizes an App instance.
type Option func(*App)

// WithClock overrides the clock used for occurred_at defaults, confirmed_at,
// voided_at, audit timestamps, and changelog timestamps.
func WithClock(clock func() time.Time) Option {
	return func(a *App) {
		if clock != nil {
			a.clock = clock
		}
	}
}

// WithConfig overrides default currency, actor, entrypoint, and account settings.
func WithConfig(cfg Config) Option {
	return func(a *App) {
		a.config = cfg.withDefaults()
	}
}

// WithAuditWriter overrides the transactional audit writer (primarily for
// testing atomic rollback when audit persistence fails).
func WithAuditWriter(w AuditWriter) Option {
	return func(a *App) {
		if w != nil {
			a.auditWriter = w
		}
	}
}

// WithLogger sets the structured logger used for domain operations and audit trails.
func WithLogger(logger *slog.Logger) Option {
	return func(a *App) {
		if logger != nil {
			a.logger = logger
		}
	}
}

// New constructs an App with dependency-injected store, clock, and config.
func New(s Store, opts ...Option) *App {
	a := &App{
		store: s,
		// The system clock is only the default for callers that inject none
		// (cmd/yunshu-mcp); the desktop shells and CLI pass WithClock.
		clock:       time.Now,
		config:      (Config{}).withDefaults(),
		auditWriter: &SQLAuditWriter{},
		logger:      slog.New(slog.DiscardHandler),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(a)
		}
	}
	a.auditWriter = loggingAuditWriter{inner: a.auditWriter, logger: a.log()}
	return a
}

func (a *App) log() *slog.Logger {
	if a != nil && a.logger != nil {
		return a.logger
	}
	return slog.New(slog.DiscardHandler)
}

func (a *App) now() time.Time {
	// New always installs a clock and WithClock ignores nil, so a.clock is
	// never nil here and this layer has no wall-clock fallback of its own.
	return a.clock()
}

func (a *App) requireStore() error {
	if a == nil || a.store == nil {
		return NewError(CodeStorageUnavailable, true, "本地账本存储尚未就绪")
	}
	return nil
}
