package desktop

import (
	"errors"
	"runtime"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/obs"
)

func obsFilter(component string) obs.LogFilter {
	return obs.LogFilter{Component: component, Limit: 1000}
}

func hasEvent(entries []obs.LogEntry, event string) bool {
	for _, e := range entries {
		if e.Event == event {
			return true
		}
	}
	return false
}

func TestLogClientEventDefaultsRedactionAndBudget(t *testing.T) {
	svc, rt, mgr := newTestService(t, nil)

	if err := svc.LogClientEvent(ClientLogEvent{Event: " render_failed ", Message: "boom", ErrorCode: "YUNSHU_X", Attrs: map[string]any{"token": "secret", "route": "/today"}}); err != nil {
		t.Fatal(err)
	}
	got, total := mgr.QueryLogs(obsFilter("ui"))
	if total != 1 {
		t.Fatalf("ui events = %d, want 1: %+v", total, got)
	}
	e := got[0]
	if e.Level != "ERROR" || e.Component != "ui" || e.Event != "render_failed" || e.Message != "boom" || e.ErrorCode != "YUNSHU_X" {
		t.Fatalf("recorded entry = %+v", e)
	}
	// e.Timestamp is not asserted: obs.Manager.RecordExternal re-stamps entries
	// through slog, so only the budget below follows the injected clock.
	if e.Attrs["token"] != obs.RedactedValue || e.Attrs["route"] != "/today" {
		t.Fatalf("attrs = %+v, want token redacted", e.Attrs)
	}

	// The remaining budget of the first window is accepted, then events drop silently.
	for range clientLogBurst - 1 {
		if err := svc.LogClientEvent(ClientLogEvent{Component: "budget"}); err != nil {
			t.Fatal(err)
		}
	}
	rt.setClock(testAsOf.Add(clientLogWindow - time.Second))
	if err := svc.LogClientEvent(ClientLogEvent{Component: "budget"}); err != nil {
		t.Fatal(err)
	}
	if _, n := mgr.QueryLogs(obsFilter("budget")); n != clientLogBurst-1 {
		t.Fatalf("budget events = %d, want %d", n, clientLogBurst-1)
	}
	// A new window opens a minute after the first event.
	rt.setClock(testAsOf.Add(clientLogWindow))
	if err := svc.LogClientEvent(ClientLogEvent{Component: "budget", Level: "warn"}); err != nil {
		t.Fatal(err)
	}
	got, n := mgr.QueryLogs(obsFilter("budget"))
	if n != clientLogBurst || got[0].Level != "WARN" {
		t.Fatalf("after window reset: %d events, newest %+v", n, got[0])
	}
}

func TestSetLogLevelValidatesAndReportsStatus(t *testing.T) {
	svc, _, mgr := newTestService(t, nil)

	_, err := svc.SetLogLevel("verbose")
	requireAppError(t, err, app.CodeInvalidArgument, false, "")

	status, err := svc.SetLogLevel("warn")
	if err != nil {
		t.Fatal(err)
	}
	if status.Level != "WARN" || mgr.Level() != "WARN" {
		t.Fatalf("status level = %s, manager level = %s", status.Level, mgr.Level())
	}
	if status.Platform != runtime.GOOS+"/"+runtime.GOARCH || status.GoVersion != runtime.Version() {
		t.Fatalf("status platform = %+v", status)
	}
	if svc.ListLogs(obs.LogFilter{}).Items == nil {
		t.Fatal("ListLogs must return a non-nil page")
	}
}

func TestExportDiagnosticsBundle(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))
	recordEntry(t, svc, "bundle-1", 100)
	recordEntry(t, svc, "bundle-2", 200)
	rt.workspace = WorkspaceStatus{
		Dataset: DatasetReal,
		AsOf:    testAsOf.Format(time.RFC3339),
		Datasets: []model.DatasetInfo{
			{Key: DatasetReal, EntryCount: 2},
			{Key: DatasetDemo, EntryCount: 477},
		},
	}

	bundle, err := svc.ExportDiagnostics()
	if err != nil {
		t.Fatal(err)
	}
	if bundle.ExportedAt != testAsOf.Format(time.RFC3339) || bundle.Dataset != DatasetReal || bundle.EntryCount != 2 {
		t.Fatalf("bundle facts = %+v", bundle)
	}
	if !bundle.AuditChain.Valid || bundle.AuditChain.Count != 2 || bundle.AuditChain.HeadHash == "" {
		t.Fatalf("bundle audit chain = %+v", bundle.AuditChain)
	}
	if bundle.Status.Platform != runtime.GOOS+"/"+runtime.GOARCH || bundle.Logs == nil {
		t.Fatalf("bundle status/logs = %+v / %v", bundle.Status, bundle.Logs)
	}

	// The demo entry count follows the active dataset, and a missing store
	// leaves the chain empty instead of failing the export.
	rt.workspace.Dataset = DatasetDemo
	rt.setStore(nil, nil)
	bundle, err = svc.ExportDiagnostics()
	if err != nil || bundle.EntryCount != 477 || bundle.AuditChain != (app.AuditChainReport{}) {
		t.Fatalf("demo bundle = %+v, %v", bundle, err)
	}

	rt.wsErr = errors.New("workspace unavailable")
	if _, err := svc.ExportDiagnostics(); err == nil || err.Error() != "workspace unavailable" {
		t.Fatalf("workspace error = %v", err)
	}
}

func TestVerifyAuditChain(t *testing.T) {
	svc, rt, _ := newTestService(t, nil)
	_, err := svc.VerifyAuditChain()
	requireAppError(t, err, app.CodeStorageUnavailable, true, storeNotReadyMessage)

	rt.setStore(openTestStore(t), nil)
	recordEntry(t, svc, "chain-1", 100)
	report, err := svc.VerifyAuditChain()
	if err != nil || !report.Valid || report.Count != 1 {
		t.Fatalf("VerifyAuditChain = %+v, %v", report, err)
	}
	events, err := Query(svc, (*app.App).ListAuditEventsFiltered, app.AuditListQuery{Entrypoint: "webview"})
	if err != nil || events.Total != 1 {
		t.Fatalf("ListAuditEventsFiltered = %+v, %v", events, err)
	}
}
