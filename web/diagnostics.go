package main

import (
	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/obs"
)

// Audit exposes read-only persisted audit_events queries and hash-chain verification
// to the desktop frontend (Settings -> Advanced -> 审计轨迹).
type Audit struct{}

// ListEvents returns newest-first persisted audit_events filtered by entrypoint,
// action_prefix, and keyword.
func (Audit) ListEvents(q app.AuditListQuery) (app.AuditListPayload, error) {
	logCall("Audit.ListEvents")
	return desktop.Query(shared, (*app.App).ListAuditEventsFiltered, q)
}

// VerifyChain validates the full SHA-256 hash chain over persisted audit_events.
func (Audit) VerifyChain() (app.AuditChainReport, error) {
	logCall("Audit.VerifyChain")
	return shared.VerifyAuditChain()
}

// Diagnostics exposes redacted structured runtime logs, log-level control, and
// sanitized diagnostic bundle export to the desktop UI.
type Diagnostics struct{}

// The Diagnostics methods below are deliberately undocumented: mygo generate
// copies method doc comments into web/src/mygo.ts, which has none for them.

func (Diagnostics) GetStatus() desktop.DiagnosticsStatus { return shared.DiagnosticsStatus() }

func (Diagnostics) SetLogLevel(level string) (desktop.DiagnosticsStatus, error) {
	return shared.SetLogLevel(level)
}

func (Diagnostics) ListLogs(q obs.LogFilter) desktop.DiagnosticsLogPayload {
	return shared.ListLogs(q)
}

func (Diagnostics) LogClientEvent(evt desktop.ClientLogEvent) error {
	return shared.LogClientEvent(evt)
}

func (Diagnostics) ExportBundle() (desktop.DiagnosticBundle, error) {
	logCall("Diagnostics.ExportBundle")
	return shared.ExportDiagnostics()
}
