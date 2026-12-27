package main

import (
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/synchub"
)

func TestCreateEntryConfirmedBinding(t *testing.T) {
	st := testStore(t)
	installTestStore(t, st)
	res, err := (Ledger{}).CreateEntryConfirmed(app.WriteRequest{
		IdempotencyKey: "binding-confirm-1",
		ActorType:      "user",
		ActorID:        "binding-test",
		Entrypoint:     "native",
		OccurredAt:     "2026-12-16T10:00:00+08:00",
		AmountMinor:    1850,
		Currency:       "CNY",
		Direction:      "expense",
		Reason:         "binding test",
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "confirmed" || res.Entry.Status != "confirmed" || res.Record.AuditID == "" || res.Confirm.AuditID == "" {
		t.Fatalf("unexpected confirmation result: %+v", res)
	}
	events, err := app.New(st).ListAuditEvents(t.Context(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].Action != app.ActionEntryRecord || events[1].Action != app.ActionEntryConfirm {
		t.Fatalf("audit events = %+v", events)
	}
}

func TestSyncHostAutomationTokenBindings(t *testing.T) {
	dir := t.TempDir()
	shared.SetSyncHostDataDir(func() (string, error) { return dir, nil })
	t.Cleanup(func() { _ = shared.Close() })
	created, err := (SyncHost{}).CreateAutomationToken(synchub.CreateAutomationTokenRequest{Label: "binding", Scopes: []string{synchub.ScopeWidgetsRead}})
	if err != nil {
		t.Fatal(err)
	}
	if created.Token == "" || created.TokenID == "" {
		t.Fatalf("token response = %+v", created)
	}
	list, err := (SyncHost{}).ListAutomationTokens()
	if err != nil || len(list) != 1 || list[0].TokenID != created.TokenID {
		t.Fatalf("token list = %+v, err=%v", list, err)
	}
	if err := (SyncHost{}).RevokeAutomationToken(created.TokenID); err != nil {
		t.Fatal(err)
	}
	list, err = (SyncHost{}).ListAutomationTokens()
	if err != nil || len(list) != 1 || list[0].Status != "revoked" {
		t.Fatalf("revoked token list = %+v, err=%v", list, err)
	}
}
