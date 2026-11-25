package main

import (
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/syncclient"
)

func TestSyncBindingsDemoIsolationAndReadQueries(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)
	t.Cleanup(func() { setSyncClient(nil) })

	// 1. Demo dataset mode rejects Sync.PushPull with YUNSHU_PERMISSION_DENIED,
	//    and returns safe empty Status/Conflicts with nil LastSyncedAt (unknown -> "—").
	useDataset(t, "demo")
	if _, err := (Sync{}).PushPull(); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo Sync.PushPull: expected YUNSHU_PERMISSION_DENIED, got %v", err)
	}
	demoSt, err := (Sync{}).Status()
	if err != nil {
		t.Fatalf("demo Sync.Status: %v", err)
	}
	if demoSt.LastSyncedAt != nil || demoSt.Authenticated || demoSt.Configured {
		t.Fatalf("unexpected demo Sync.Status: %+v", demoSt)
	}
	demoConfs, err := (Sync{}).Conflicts()
	if err != nil || len(demoConfs) != 0 {
		t.Fatalf("unexpected demo Sync.Conflicts: %+v err=%v", demoConfs, err)
	}

	// 2. Real mode exposes Sync.Status & Sync.Conflicts cleanly using memory keychain in test.
	useDataset(t, "real")
	cli, err := syncclient.New(s, syncclient.Config{
		Keychain: syncclient.NewMemoryKeychain(),
	})
	if err != nil {
		t.Fatalf("syncclient.New: %v", err)
	}
	setSyncClient(cli)

	if _, err := (Ledger{}).CreateEntry(app.WriteRequest{
		IdempotencyKey: "sync-bind-entry-1",
		AmountMinor:    3900,
		Currency:       "CNY",
	}); err != nil {
		t.Fatalf("Ledger.CreateEntry: %v", err)
	}

	realSt, err := (Sync{}).Status()
	if err != nil {
		t.Fatalf("real Sync.Status: %v", err)
	}
	if realSt.PendingChanges != 1 || realSt.LastSyncedAt != nil || realSt.ConflictCount != 0 {
		t.Fatalf("unexpected real Sync.Status: %+v", realSt)
	}
	realConfs, err := (Sync{}).Conflicts()
	if err != nil || len(realConfs) != 0 {
		t.Fatalf("unexpected real Sync.Conflicts: %+v err=%v", realConfs, err)
	}
}
