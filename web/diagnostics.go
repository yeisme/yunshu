package main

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

// Audit exposes read-only persisted audit_events queries and hash-chain verification
// to the desktop frontend (Settings -> Advanced -> 审计轨迹).
type Audit struct{}

// ListEvents returns newest-first persisted audit_events filtered by entrypoint,
// action_prefix, and keyword.
func (Audit) ListEvents(q app.AuditListQuery) (app.AuditListPayload, error) {
	logCall("Audit.ListEvents")
	a, err := activeReadApp()
	if err != nil {
		return app.AuditListPayload{}, err
	}
	return a.ListAuditEventsFiltered(context.Background(), q)
}

// VerifyChain validates the full SHA-256 hash chain over persisted audit_events.
func (Audit) VerifyChain() (app.AuditChainReport, error) {
	logCall("Audit.VerifyChain")
	a, err := activeReadApp()
	if err != nil {
		return app.AuditChainReport{}, err
	}
	return a.VerifyAuditChain(context.Background())
}

// Diagnostics exposes redacted structured runtime logs, log-level control, and
// sanitized diagnostic bundle export to the desktop UI.
type Diagnostics struct{}

type DiagnosticsStatus struct {
	Level       string `json:"level"`
	LogFilePath string `json:"log_file_path"`
	LogFileSize int64  `json:"log_file_size"`
	RingCount   int    `json:"ring_count"`
	Platform    string `json:"platform"`
	GoVersion   string `json:"go_version"`
}

type DiagnosticsLogPayload struct {
	Items []obs.LogEntry `json:"items"`
	Total int            `json:"total"`
}

type ClientLogEvent struct {
	Level     string         `json:"level"`
	Component string         `json:"component"`
	Event     string         `json:"event"`
	Message   string         `json:"msg"`
	ErrorCode string         `json:"error_code,omitempty"`
	Attrs     map[string]any `json:"attrs,omitempty"`
}

type DiagnosticBundle struct {
	ExportedAt string               `json:"exported_at"`
	Dataset    string               `json:"dataset"`
	Status     DiagnosticsStatus    `json:"status"`
	AuditChain app.AuditChainReport `json:"audit_chain"`
	EntryCount int                  `json:"entry_count"`
	Logs       []obs.LogEntry       `json:"logs"`
}

var clientLogLimiter = struct {
	mu       sync.Mutex
	windowAt time.Time
	count    int
}{}

func allowClientLog(now time.Time) bool {
	clientLogLimiter.mu.Lock()
	defer clientLogLimiter.mu.Unlock()
	if clientLogLimiter.windowAt.IsZero() || now.Sub(clientLogLimiter.windowAt) >= time.Minute {
		clientLogLimiter.windowAt = now
		clientLogLimiter.count = 0
	}
	if clientLogLimiter.count >= 60 {
		return false
	}
	clientLogLimiter.count++
	return true
}

func initDesktopLogging() {
	if mgr, err := obs.NewManager(obs.Config{
		Level:    obs.LevelFromEnv(slog.LevelInfo),
		LogDir:   obs.DefaultLogDir(store.AppName),
		Filename: "yunshu.jsonl",
	}); err == nil {
		obs.SetDefault(mgr)
	}
}

func obsClose() {
	_ = obs.Default().Close()
}

func (Diagnostics) GetStatus() DiagnosticsStatus {
	mgr := obs.Default()
	return DiagnosticsStatus{
		Level:       mgr.Level(),
		LogFilePath: mgr.LogFilePath(),
		LogFileSize: mgr.LogFileSize(),
		RingCount:   mgr.RingCount(),
		Platform:    runtime.GOOS + "/" + runtime.GOARCH,
		GoVersion:   runtime.Version(),
	}
}

func (Diagnostics) SetLogLevel(level string) (DiagnosticsStatus, error) {
	mgr := obs.Default()
	if err := mgr.SetLevel(level); err != nil {
		return DiagnosticsStatus{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	mgr.Logger("runtime").Info("log_level_changed",
		slog.String("event", "log_level_changed"),
		slog.String("level", mgr.Level()),
	)
	return (Diagnostics{}).GetStatus(), nil
}

func (Diagnostics) ListLogs(q obs.LogFilter) DiagnosticsLogPayload {
	items, total := obs.Default().QueryLogs(q)
	return DiagnosticsLogPayload{Items: items, Total: total}
}

func (Diagnostics) LogClientEvent(evt ClientLogEvent) error {
	now := ledgerClock()
	if !allowClientLog(now) {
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
	obs.Default().RecordExternal(obs.LogEntry{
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

func (Diagnostics) ExportBundle() (DiagnosticBundle, error) {
	logCall("Diagnostics.ExportBundle")
	info, err := (Workspace{}).Info()
	if err != nil {
		return DiagnosticBundle{}, err
	}
	var chain app.AuditChainReport
	if a, aErr := activeReadApp(); aErr == nil {
		if rep, cErr := a.VerifyAuditChain(context.Background()); cErr == nil {
			chain = rep
		} else {
			chain = rep
		}
	}
	entryCount := 0
	for _, ds := range info.Datasets {
		if ds.Key == info.Dataset {
			entryCount = ds.EntryCount
			break
		}
	}
	logs, _ := obs.Default().QueryLogs(obs.LogFilter{Limit: 500})
	return DiagnosticBundle{
		ExportedAt: info.AsOf,
		Dataset:    info.Dataset,
		Status:     (Diagnostics{}).GetStatus(),
		AuditChain: chain,
		EntryCount: entryCount,
		Logs:       logs,
	}, nil
}
