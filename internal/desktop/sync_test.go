package desktop

import (
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/syncclient"
)

// newMemorySyncClient builds a sync client for rt's store whose token custody
// is an in-memory keychain, so tests never touch the OS keychain.
func newMemorySyncClient(t *testing.T, rt *fakeRuntime) *syncclient.Client {
	t.Helper()
	st, err := rt.Store()
	if err != nil || st == nil {
		t.Fatalf("store = %v, %v", st, err)
	}
	cli, err := syncclient.New(st, syncclient.Config{Keychain: syncclient.NewMemoryKeychain(), Clock: rt.Clock()})
	if err != nil {
		t.Fatal(err)
	}
	return cli
}

func TestSyncDemoIsolation(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))
	rt.setDataset(DatasetDemo)

	_, err := svc.SyncPushPull()
	requireAppError(t, err, app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行同步")
	status, err := svc.SyncStatus()
	if err != nil || status.Configured || status.Authenticated || status.E2EUnlocked || status.LastSyncedAt != nil || status.TokenCustody != "keychain" {
		t.Fatalf("demo SyncStatus = %+v, %v", status, err)
	}
	conflicts, err := svc.SyncConflicts()
	if err != nil || conflicts == nil || len(conflicts) != 0 {
		t.Fatalf("demo SyncConflicts = %#v, %v", conflicts, err)
	}
}

func TestSyncClientIsCachedPerStore(t *testing.T) {
	first := openTestStore(t)
	svc, rt, _ := newTestService(t, first)

	a, err := svc.syncClient(false)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := svc.syncClient(true); err != nil || again != a {
		t.Fatalf("same store must reuse its client: %p vs %p (%v)", again, a, err)
	}

	rt.setStore(openTestStore(t), nil)
	b, err := svc.syncClient(false)
	if err != nil || b == a {
		t.Fatalf("a new store must get a new client: %p vs %p (%v)", b, a, err)
	}

	// An explicit client serves every store until it is cleared.
	explicit := newMemorySyncClient(t, rt)
	svc.SetSyncClient(explicit)
	rt.setStore(first, nil)
	if got, err := svc.syncClient(false); err != nil || got != explicit {
		t.Fatalf("explicit client = %p, want %p (%v)", got, explicit, err)
	}
	svc.SetSyncClient(nil)
	if got, err := svc.syncClient(false); err != nil || got == explicit || got == nil {
		t.Fatalf("cleared cache must build a client for the bound store: %p (%v)", got, err)
	}

	svc.SetSyncClient(nil)
	rt.setStore(nil, nil)
	_, err = svc.syncClient(false)
	requireAppError(t, err, app.CodeStorageUnavailable, true, storeNotReadyMessage)
}

func TestSyncStatusAndConflictsUseInjectedClient(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))
	svc.SetSyncClient(newMemorySyncClient(t, rt))

	recordEntry(t, svc, "sync-entry-1", 3900)
	status, err := svc.SyncStatus()
	if err != nil {
		t.Fatalf("SyncStatus: %v", err)
	}
	if status.PendingChanges != 1 || status.LastSyncedAt != nil || status.ConflictCount != 0 {
		t.Fatalf("unexpected SyncStatus: %+v", status)
	}
	conflicts, err := svc.SyncConflicts()
	if err != nil || len(conflicts) != 0 {
		t.Fatalf("SyncConflicts = %+v, %v", conflicts, err)
	}
}
