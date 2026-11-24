package main

import (
	"context"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// activeApp builds an app.App backed by the bound SQLite store and clock.
// Writes are explicitly forbidden in demo dataset mode to keep demo/real isolated.
func activeApp() (*app.App, error) {
	mu.RLock()
	key, s, clock := current, appStore, realClock
	mu.RUnlock()
	if key == "demo" {
		return nil, app.NewError(model.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行记账写操作")
	}
	if s == nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	return app.New(s, app.WithClock(clock), app.WithConfig(app.Config{
		DefaultCurrency:   "CNY",
		DefaultEntrypoint: "webview",
		DefaultActorType:  "user",
		DefaultActorID:    "local-user",
	})), nil
}

// CreateEntry creates a new pending ledger entry with idempotency, audit chain,
// and changelog written atomically in a single SQLite transaction.
func (Ledger) CreateEntry(req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.CreateEntry")
	a, err := activeApp()
	if err != nil {
		return app.WriteResult{}, err
	}
	return a.RecordEntry(context.Background(), req)
}

// UpdateEntry edits an existing non-voided entry using optimistic revision locking
// and records before/after snapshot hashes in the audit chain.
func (Ledger) UpdateEntry(entryID string, req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.UpdateEntry")
	a, err := activeApp()
	if err != nil {
		return app.WriteResult{}, err
	}
	return a.EditEntry(context.Background(), entryID, req)
}

// VoidEntry marks an entry as status="voided" with voided_at (never physical delete)
// and appends an immutable audit event and changelog entry in the same transaction.
func (Ledger) VoidEntry(entryID string, req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.VoidEntry")
	a, err := activeApp()
	if err != nil {
		return app.WriteResult{}, err
	}
	return a.VoidEntry(context.Background(), entryID, req)
}

// ConfirmEntries atomically confirms one or more pending entries in a single
// SQLite transaction (all-or-nothing), chaining one audit event per entry.
func (Ledger) ConfirmEntries(entryIDs []string, req app.WriteRequest) ([]app.WriteResult, error) {
	logCall("Ledger.ConfirmEntries")
	a, err := activeApp()
	if err != nil {
		return nil, err
	}
	return a.ConfirmEntries(context.Background(), entryIDs, req)
}
