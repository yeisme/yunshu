package obs

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"

	"yunshu/internal/model"
)

// Config configures the unified structured logging manager.
type Config struct {
	Level      slog.Level
	LogDir     string
	Filename   string
	MaxBytes   int64
	MaxBackups int
	RingSize   int
	Stderr     io.Writer
	Format     string // "json" (default) | "text"
}

// Manager owns the slog.LevelVar, optional rotating JSONL file writer, and RingBuffer.
type Manager struct {
	mu      sync.RWMutex
	level   *slog.LevelVar
	ring    *RingBuffer
	rotator *RotatingFileWriter
	root    *slog.Logger
	logDir  string
}

var (
	defaultMu  sync.RWMutex
	defaultMgr *Manager
)

func init() {
	m, _ := NewManager(Config{Level: slog.LevelInfo})
	defaultMgr = m
}

// Default returns the process-wide logging manager.
func Default() *Manager {
	defaultMu.RLock()
	m := defaultMgr
	defaultMu.RUnlock()
	if m != nil {
		return m
	}
	m, _ = NewManager(Config{Level: slog.LevelInfo})
	return m
}

// SetDefault replaces the process-wide logging manager.
func SetDefault(m *Manager) {
	if m == nil {
		return
	}
	defaultMu.Lock()
	defaultMgr = m
	defaultMu.Unlock()
}

// ParseLevel converts user/env string levels to slog.Level.
func ParseLevel(raw string) (slog.Level, error) {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "", "INFO":
		return slog.LevelInfo, nil
	case "DEBUG":
		return slog.LevelDebug, nil
	case "WARN", "WARNING":
		return slog.LevelWarn, nil
	case "ERROR":
		return slog.LevelError, nil
	default:
		return slog.LevelInfo, fmt.Errorf("invalid log level %q (allowed: DEBUG, INFO, WARN, ERROR)", raw)
	}
}

// LevelFromEnv reads YUNSHU_LOG_LEVEL, falling back to fallback if unset or invalid.
func LevelFromEnv(fallback slog.Level) slog.Level {
	raw := strings.TrimSpace(os.Getenv("YUNSHU_LOG_LEVEL"))
	if raw == "" {
		return fallback
	}
	if lvl, err := ParseLevel(raw); err == nil {
		return lvl
	}
	return fallback
}

// NewManager constructs a structured logging manager. When LogDir is empty, disk
// persistence is disabled (safe default for unit tests).
func NewManager(cfg Config) (*Manager, error) {
	lvlVar := &slog.LevelVar{}
	lvlVar.Set(cfg.Level)

	ring := NewRingBuffer(cfg.RingSize)
	var rotator *RotatingFileWriter
	if strings.TrimSpace(cfg.LogDir) != "" {
		var err error
		rotator, err = NewRotatingFileWriter(cfg.LogDir, cfg.Filename, cfg.MaxBytes, cfg.MaxBackups)
		if err != nil {
			return nil, err
		}
	}

	handlers := make([]slog.Handler, 0, 3)
	handlers = append(handlers, &ringHandler{
		level: lvlVar,
		ring:  ring,
	})

	if cfg.Stderr != nil {
		opts := &slog.HandlerOptions{
			Level:       lvlVar,
			ReplaceAttr: RedactAttr,
		}
		if strings.EqualFold(strings.TrimSpace(cfg.Format), "text") {
			handlers = append(handlers, slog.NewTextHandler(cfg.Stderr, opts))
		} else {
			handlers = append(handlers, slog.NewJSONHandler(cfg.Stderr, opts))
		}
	}

	if rotator != nil {
		opts := &slog.HandlerOptions{
			Level:       lvlVar,
			ReplaceAttr: RedactAttr,
		}
		handlers = append(handlers, slog.NewJSONHandler(rotator, opts))
	}

	return &Manager{
		level:   lvlVar,
		ring:    ring,
		rotator: rotator,
		root:    slog.New(&multiHandler{handlers: handlers}),
		logDir:  cfg.LogDir,
	}, nil
}

// Logger returns a component-scoped *slog.Logger.
func (m *Manager) Logger(component string) *slog.Logger {
	if m == nil {
		return slog.New(slog.DiscardHandler)
	}
	comp := strings.TrimSpace(component)
	if comp == "" {
		comp = "core"
	}
	return m.root.With(slog.String("component", comp))
}

// SetLevel updates the runtime log threshold dynamically.
func (m *Manager) SetLevel(raw string) error {
	if m == nil {
		return nil
	}
	lvl, err := ParseLevel(raw)
	if err != nil {
		return err
	}
	m.level.Set(lvl)
	return nil
}

// Level returns the current log level name ("DEBUG"|"INFO"|"WARN"|"ERROR").
func (m *Manager) Level() string {
	if m == nil {
		return "INFO"
	}
	return levelName(m.level.Level())
}

// QueryLogs returns matching structured log entries from the ring buffer.
func (m *Manager) QueryLogs(filter LogFilter) ([]LogEntry, int) {
	if m == nil {
		return []LogEntry{}, 0
	}
	return m.ring.Query(filter)
}

// RecordExternal injects an externally produced entry (e.g. from the webview
// ErrorBoundary or slow-RPC telemetry) into the redacted ring buffer and disk log.
// An RFC 3339 entry.Timestamp is kept as the record time in every sink; the
// ring renders it in Asia/Shanghai like its other entries. An empty, invalid or
// zero Timestamp falls back to the time the entry is recorded.
func (m *Manager) RecordExternal(entry LogEntry) {
	if m == nil {
		return
	}
	lvl, err := ParseLevel(entry.Level)
	if err != nil {
		lvl = slog.LevelInfo
	}
	attrs := make([]any, 0, 8)
	if entry.Event != "" {
		attrs = append(attrs, "event", entry.Event)
	}
	if entry.TraceID != "" {
		attrs = append(attrs, "trace_id", entry.TraceID)
	}
	if entry.AuditID != "" {
		attrs = append(attrs, "audit_id", entry.AuditID)
	}
	if entry.DurationMs > 0 {
		attrs = append(attrs, "duration_ms", entry.DurationMs)
	}
	if entry.ErrorCode != "" {
		attrs = append(attrs, "error_code", entry.ErrorCode)
	}
	for k, v := range RedactMap(entry.Attrs) {
		attrs = append(attrs, k, v)
	}
	ctx := context.Background()
	logger := m.Logger(entry.Component)
	msg := RedactString(entry.Message)
	at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(entry.Timestamp))
	if err != nil || at.IsZero() {
		logger.Log(ctx, lvl, msg, attrs...)
		return
	}
	// Logger.Log would stamp the wall clock, so build the record directly.
	if h := logger.Handler(); h.Enabled(ctx, lvl) {
		r := slog.NewRecord(at, lvl, msg, 0)
		r.Add(attrs...)
		_ = h.Handle(ctx, r)
	}
}

// LogFilePath returns the active JSONL file path (or empty if file logging is off).
func (m *Manager) LogFilePath() string {
	if m == nil || m.rotator == nil {
		return ""
	}
	return m.rotator.Path()
}

// LogFileSize returns the active JSONL file size in bytes.
func (m *Manager) LogFileSize() int64 {
	if m == nil || m.rotator == nil {
		return 0
	}
	return m.rotator.Size()
}

// RingCount returns the number of entries stored in the in-memory ring buffer.
func (m *Manager) RingCount() int {
	if m == nil || m.ring == nil {
		return 0
	}
	return m.ring.Len()
}

// Close closes the underlying rotating file writer if open.
func (m *Manager) Close() error {
	if m == nil || m.rotator == nil {
		return nil
	}
	return m.rotator.Close()
}

type multiHandler struct {
	handlers []slog.Handler
}

func (mh *multiHandler) Enabled(ctx context.Context, lvl slog.Level) bool {
	for _, h := range mh.handlers {
		if h.Enabled(ctx, lvl) {
			return true
		}
	}
	return false
}

func (mh *multiHandler) Handle(ctx context.Context, r slog.Record) error {
	var firstErr error
	for _, h := range mh.handlers {
		if h.Enabled(ctx, r.Level) {
			if err := h.Handle(ctx, r.Clone()); err != nil && firstErr == nil {
				firstErr = err
			}
		}
	}
	return firstErr
}

func (mh *multiHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	next := make([]slog.Handler, len(mh.handlers))
	for i, h := range mh.handlers {
		next[i] = h.WithAttrs(attrs)
	}
	return &multiHandler{handlers: next}
}

func (mh *multiHandler) WithGroup(name string) slog.Handler {
	next := make([]slog.Handler, len(mh.handlers))
	for i, h := range mh.handlers {
		next[i] = h.WithGroup(name)
	}
	return &multiHandler{handlers: next}
}

type ringHandler struct {
	level slog.Leveler
	ring  *RingBuffer
	attrs []slog.Attr
}

func (rh *ringHandler) Enabled(_ context.Context, lvl slog.Level) bool {
	return lvl >= rh.level.Level()
}

func (rh *ringHandler) Handle(_ context.Context, r slog.Record) error {
	entry := LogEntry{
		Timestamp: r.Time.In(model.Shanghai).Format(time.RFC3339Nano),
		Level:     levelName(r.Level),
		Component: "core",
		Event:     RedactString(r.Message),
		Message:   RedactString(r.Message),
	}
	extra := map[string]any{}

	consume := func(a slog.Attr) {
		a = RedactAttr(nil, a)
		val := attrAny(a.Value)
		switch a.Key {
		case "component":
			if s, ok := val.(string); ok && s != "" {
				entry.Component = s
			}
		case "event":
			if s, ok := val.(string); ok && s != "" {
				entry.Event = s
			}
		case "msg":
			if s, ok := val.(string); ok && s != "" {
				entry.Message = s
			}
		case "trace_id":
			if s, ok := val.(string); ok {
				entry.TraceID = s
			}
		case "audit_id":
			if s, ok := val.(string); ok {
				entry.AuditID = s
			}
		case "duration_ms":
			if n, ok := toInt64(val); ok {
				entry.DurationMs = n
			}
		case "error_code":
			if s, ok := val.(string); ok {
				entry.ErrorCode = s
			}
		default:
			if a.Key != "" {
				extra[a.Key] = val
			}
		}
	}

	for _, a := range rh.attrs {
		consume(a)
	}
	r.Attrs(func(a slog.Attr) bool {
		consume(a)
		return true
	})
	if len(extra) > 0 {
		entry.Attrs = extra
	}
	rh.ring.Append(entry)
	return nil
}

func (rh *ringHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	merged := make([]slog.Attr, 0, len(rh.attrs)+len(attrs))
	merged = append(merged, rh.attrs...)
	merged = append(merged, attrs...)
	return &ringHandler{
		level: rh.level,
		ring:  rh.ring,
		attrs: merged,
	}
}

func (rh *ringHandler) WithGroup(_ string) slog.Handler {
	return rh
}

func attrAny(v slog.Value) any {
	v = v.Resolve()
	switch v.Kind() {
	case slog.KindString:
		return RedactString(v.String())
	case slog.KindInt64:
		return v.Int64()
	case slog.KindUint64:
		return v.Uint64()
	case slog.KindFloat64:
		return v.Float64()
	case slog.KindBool:
		return v.Bool()
	case slog.KindDuration:
		return v.Duration().String()
	case slog.KindTime:
		return v.Time().In(model.Shanghai).Format(time.RFC3339Nano)
	case slog.KindGroup:
		m := map[string]any{}
		for _, a := range v.Group() {
			ra := RedactAttr(nil, a)
			m[ra.Key] = attrAny(ra.Value)
		}
		return m
	default:
		return RedactString(fmt.Sprint(v.Any()))
	}
}

func toInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case int64:
		return n, true
	case int:
		return int64(n), true
	case uint64:
		return int64(n), true
	default:
		return 0, false
	}
}

func levelName(l slog.Level) string {
	switch {
	case l < slog.LevelInfo:
		return "DEBUG"
	case l < slog.LevelWarn:
		return "INFO"
	case l < slog.LevelError:
		return "WARN"
	default:
		return "ERROR"
	}
}
