package desktop

import (
	"context"
	"log/slog"
	"runtime"
	"strings"
	"sync"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/obs"
	"yunshu/internal/store"
)

// DiagnosticsStatus describes the process logger and runtime platform.
type DiagnosticsStatus struct {
	Level       string `json:"level"`
	LogFilePath string `json:"log_file_path"`
	LogFileSize int64  `json:"log_file_size"`
	RingCount   int    `json:"ring_count"`
	Platform    string `json:"platform"`
	GoVersion   string `json:"go_version"`
}

// DiagnosticsLogPayload is one page of redacted in-memory log entries.
type DiagnosticsLogPayload struct {
	Items []obs.LogEntry `json:"items"`
	Total int            `json:"total"`
}

// ClientLogEvent is a structured log event reported by the frontend.
type ClientLogEvent struct {
	Level     string         `json:"level"`
	Component string         `json:"component"`
	Event     string         `json:"event"`
	Message   string         `json:"msg"`
	ErrorCode string         `json:"error_code,omitempty"`
	Attrs     map[string]any `json:"attrs,omitempty"`
}

// DiagnosticBundle is the sanitized support bundle: workspace facts, logger
// status, audit-chain verification and recent redacted logs.
type DiagnosticBundle struct {
	ExportedAt string               `json:"exported_at"`
	Dataset    string               `json:"dataset"`
	Status     DiagnosticsStatus    `json:"status"`
	AuditChain app.AuditChainReport `json:"audit_chain"`
	EntryCount int                  `json:"entry_count"`
	Logs       []obs.LogEntry       `json:"logs"`
}

const (
	// clientLogBurst caps frontend log events per clientLogWindow.
	clientLogBurst  = 60
	clientLogWindow = time.Minute
	// bundleLogLimit caps the log entries exported in a DiagnosticBundle.
	bundleLogLimit = 500
)

// clientLogLimiter admits at most clientLogBurst frontend events per fixed
// window, so a misbehaving page cannot flood the log.
type clientLogLimiter struct {
	mu       sync.Mutex
	windowAt time.Time
	count    int
}

func (l *clientLogLimiter) allow(now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.windowAt.IsZero() || now.Sub(l.windowAt) >= clientLogWindow {
		l.windowAt = now
		l.count = 0
	}
	if l.count >= clientLogBurst {
		return false
	}
	l.count++
	return true
}

// InitLogging installs the process-wide JSONL log manager in the per-user log
// directory, at the level from the environment (INFO by default). If the
// manager cannot be created, the in-memory default stays in place.
func InitLogging() {
	if mgr, err := obs.NewManager(obs.Config{
		Level:    obs.LevelFromEnv(slog.LevelInfo),
		LogDir:   obs.DefaultLogDir(store.AppName),
		Filename: "yunshu.jsonl",
	}); err == nil {
		obs.SetDefault(mgr)
	}
}

// CloseLogging flushes and closes the process-wide log manager.
func CloseLogging() {
	_ = obs.Default().Close()
}

// VerifyAuditChain validates the full SHA-256 hash chain over persisted
// audit_events.
func (s *Service) VerifyAuditChain() (app.AuditChainReport, error) {
	a, err := s.ReadApp()
	if err != nil {
		return app.AuditChainReport{}, err
	}
	return a.VerifyAuditChain(context.Background())
}

// DiagnosticsStatus reports the logger level, log file, ring buffer size and
// runtime platform.
func (s *Service) DiagnosticsStatus() DiagnosticsStatus {
	mgr := s.logs()
	return DiagnosticsStatus{
		Level:       mgr.Level(),
		LogFilePath: mgr.LogFilePath(),
		LogFileSize: mgr.LogFileSize(),
		RingCount:   mgr.RingCount(),
		Platform:    runtime.GOOS + "/" + runtime.GOARCH,
		GoVersion:   runtime.Version(),
	}
}

// SetLogLevel changes the process log level and returns the new status.
func (s *Service) SetLogLevel(level string) (DiagnosticsStatus, error) {
	mgr := s.logs()
	if err := mgr.SetLevel(level); err != nil {
		return DiagnosticsStatus{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	mgr.Logger("runtime").Info("log_level_changed",
		slog.String("event", "log_level_changed"),
		slog.String("level", mgr.Level()),
	)
	return s.DiagnosticsStatus(), nil
}

// ListLogs returns redacted in-memory log entries matching q.
func (s *Service) ListLogs(q obs.LogFilter) DiagnosticsLogPayload {
	items, total := s.logs().QueryLogs(q)
	return DiagnosticsLogPayload{Items: items, Total: total}
}

// LogClientEvent records a frontend event with redacted attributes. Events
// beyond the per-minute budget are dropped without an error.
func (s *Service) LogClientEvent(evt ClientLogEvent) error {
	now := s.now()
	if !s.clientLog.allow(now) {
		return nil
	}
	comp := strings.TrimSpace(evt.Component)
	if comp == "" {
		comp = "ui"
	}
	lvl := strings.ToUpper(strings.TrimSpace(evt.Level))
	if lvl == "" {
		lvl = "ERROR"
	}
	s.logs().RecordExternal(obs.LogEntry{
		Timestamp: now.In(model.Shanghai).Format(time.RFC3339Nano),
		Level:     lvl,
		Component: comp,
		Event:     strings.TrimSpace(evt.Event),
		Message:   evt.Message,
		ErrorCode: evt.ErrorCode,
		Attrs:     obs.RedactMap(evt.Attrs),
	})
	return nil
}

// ExportDiagnostics assembles a DiagnosticBundle for the active workspace.
// A missing store leaves AuditChain empty instead of failing the export.
func (s *Service) ExportDiagnostics() (DiagnosticBundle, error) {
	ws, err := s.rt.Workspace()
	if err != nil {
		return DiagnosticBundle{}, err
	}
	var chain app.AuditChainReport
	if a, err := s.ReadApp(); err == nil {
		// A broken chain is still exported: VerifyAuditChain returns the
		// report that locates the break together with its error.
		chain, _ = a.VerifyAuditChain(context.Background())
	}
	entryCount := 0
	for _, ds := range ws.Datasets {
		if ds.Key == ws.Dataset {
			entryCount = ds.EntryCount
			break
		}
	}
	logs, _ := s.logs().QueryLogs(obs.LogFilter{Limit: bundleLogLimit})
	return DiagnosticBundle{
		ExportedAt: ws.AsOf,
		Dataset:    ws.Dataset,
		Status:     s.DiagnosticsStatus(),
		AuditChain: chain,
		EntryCount: entryCount,
		Logs:       logs,
	}, nil
}
