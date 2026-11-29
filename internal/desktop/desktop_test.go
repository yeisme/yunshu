package desktop

import (
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/obs"
	"yunshu/internal/store"
)

var testAsOf = time.Date(2026, 11, 21, 15, 0, 0, 0, model.Shanghai)

// fakeRuntime is a concurrency-safe Runtime whose state tests can change
// while bindings run.
type fakeRuntime struct {
	mu        sync.Mutex
	dataset   string
	clock     func() time.Time
	store     *store.Store
	storeErr  error
	workspace WorkspaceStatus
	wsErr     error
}

func (f *fakeRuntime) Dataset() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.dataset
}

func (f *fakeRuntime) Clock() func() time.Time {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.clock
}

func (f *fakeRuntime) Store() (*store.Store, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.store, f.storeErr
}

func (f *fakeRuntime) Workspace() (WorkspaceStatus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.workspace, f.wsErr
}

func (f *fakeRuntime) setDataset(key string) {
	f.mu.Lock()
	f.dataset = key
	f.mu.Unlock()
}

func (f *fakeRuntime) setStore(st *store.Store, err error) {
	f.mu.Lock()
	f.store, f.storeErr = st, err
	f.mu.Unlock()
}

func (f *fakeRuntime) setClock(at time.Time) {
	f.mu.Lock()
	f.clock = func() time.Time { return at }
	f.mu.Unlock()
}

func openTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.OpenStore(filepath.Join(t.TempDir(), "yunshu.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := st.Close(); err != nil {
			t.Error(err)
		}
	})
	return st
}

// newTestService returns a Service over a real-dataset runtime with a fixed
// clock and an isolated in-memory log manager.
func newTestService(t *testing.T, st *store.Store) (*Service, *fakeRuntime, *obs.Manager) {
	t.Helper()
	mgr, err := obs.NewManager(obs.Config{Level: slog.LevelDebug})
	if err != nil {
		t.Fatal(err)
	}
	rt := &fakeRuntime{dataset: DatasetReal, store: st}
	rt.setClock(testAsOf)
	return New(rt, WithLogs(func() *obs.Manager { return mgr })), rt, mgr
}

func requireAppError(t *testing.T, err error, code string, retryable bool, message string) {
	t.Helper()
	var appErr *app.AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("error = %v (%T), want *app.AppError %s", err, err, code)
	}
	if appErr.Code != code || appErr.Retryable != retryable {
		t.Fatalf("error = %s retryable=%v (%q), want %s retryable=%v", appErr.Code, appErr.Retryable, appErr.Message, code, retryable)
	}
	if message != "" && appErr.Message != message {
		t.Fatalf("error message = %q, want %q", appErr.Message, message)
	}
}

func recordEntry(t *testing.T, svc *Service, key string, amountMinor int64) app.WriteResult {
	t.Helper()
	res, err := Command(svc, (*app.App).RecordEntry, app.WriteRequest{IdempotencyKey: key, AmountMinor: amountMinor, Currency: "CNY"})
	if err != nil {
		t.Fatalf("RecordEntry %s: %v", key, err)
	}
	return res
}

func TestNewRejectsNilRuntime(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Fatal("New(nil) must panic")
		}
	}()
	New(nil)
}

func TestWriteAppGuardsDemoAndStoreAvailability(t *testing.T) {
	svc, rt, _ := newTestService(t, nil)

	rt.setDataset(DatasetDemo)
	_, err := svc.WriteApp()
	requireAppError(t, err, app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行写操作")

	rt.setDataset(DatasetReal)
	_, err = svc.WriteApp()
	requireAppError(t, err, app.CodeStorageUnavailable, true, storeNotReadyMessage)

	rt.setStore(nil, errors.New("open failed"))
	_, err = svc.WriteApp()
	requireAppError(t, err, app.CodeStorageUnavailable, true, storeNotReadyMessage)

	if _, err := Command(svc, (*app.App).RecordEntry, app.WriteRequest{IdempotencyKey: "k"}); app.ErrorCode(err) != app.CodeStorageUnavailable {
		t.Fatalf("Command without store = %v", err)
	}
	if res, err := CommandOn(svc, (*app.App).ConfirmEntries, []string{"e1"}, app.WriteRequest{IdempotencyKey: "k"}); res != nil || app.ErrorCode(err) != app.CodeStorageUnavailable {
		t.Fatalf("CommandOn without store = %v, %v", res, err)
	}
}

func TestReadAppReportsStoreErrorsAndWorksInDemo(t *testing.T) {
	svc, rt, _ := newTestService(t, nil)

	_, err := svc.ReadApp()
	requireAppError(t, err, app.CodeStorageUnavailable, true, storeNotReadyMessage)

	// A shell that fails to open its store reports why, as the native shell did.
	rt.setStore(nil, errors.New("SQLite store is not ready"))
	_, err = svc.ReadApp()
	requireAppError(t, err, app.CodeStorageUnavailable, true, "SQLite store is not ready")

	// Reads stay available in the demo dataset; only writes are isolated.
	rt.setStore(openTestStore(t), nil)
	rt.setDataset(DatasetDemo)
	if _, err := Query(svc, (*app.App).ListAccounts, app.ListAccountsQuery{}); err != nil {
		t.Fatalf("demo Query: %v", err)
	}
}

func TestCommandsAndQueriesUseInjectedClock(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))

	created := recordEntry(t, svc, "entry-1", 1850)
	if created.Revision != 1 || created.Entry.Status != "pending" {
		t.Fatalf("RecordEntry = %+v", created)
	}
	if got, err := time.Parse(time.RFC3339Nano, created.OccurredAt); err != nil || !got.Equal(testAsOf) {
		t.Fatalf("OccurredAt = %q (%v), want the injected clock %s", created.OccurredAt, err, testAsOf.Format(time.RFC3339))
	}

	later := testAsOf.Add(90 * time.Minute)
	rt.setClock(later)
	confirmed, err := CommandOn(svc, (*app.App).ConfirmEntries, []string{created.EntryID}, app.WriteRequest{IdempotencyKey: "confirm-1", ExpectedRevision: 1})
	if err != nil || len(confirmed) != 1 || confirmed[0].Entry.Status != "confirmed" {
		t.Fatalf("ConfirmEntries = %+v, %v", confirmed, err)
	}
	if got, err := time.Parse(time.RFC3339Nano, confirmed[0].OccurredAt); err != nil || !got.Equal(later) {
		t.Fatalf("confirm OccurredAt = %q (%v), want %s", confirmed[0].OccurredAt, err, later.Format(time.RFC3339))
	}

	acct, err := Command(svc, (*app.App).CreateAccount, app.AccountWriteRequest{IdempotencyKey: "acct-1", Name: "招商银行储蓄卡", AccountType: "bank"})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	snap, err := Query(svc, (*app.App).GetAccount, acct.AccountID)
	if err != nil || snap.Name != "招商银行储蓄卡" || snap.Revision != 1 {
		t.Fatalf("GetAccount = %+v, %v", snap, err)
	}

	// The demo dataset rejects writes after reads succeeded, without touching the store.
	before, err := Query(svc, (*app.App).ListAccounts, app.ListAccountsQuery{})
	if err != nil {
		t.Fatal(err)
	}
	rt.setDataset(DatasetDemo)
	if res, err := Command(svc, (*app.App).CreateAccount, app.AccountWriteRequest{IdempotencyKey: "acct-demo", Name: "Demo", AccountType: "bank"}); res.AccountID != "" || app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo CreateAccount = %+v, %v", res, err)
	}
	after, err := Query(svc, (*app.App).ListAccounts, app.ListAccountsQuery{})
	if err != nil || after.Total != before.Total {
		t.Fatalf("accounts after rejected demo write = %d, want %d (%v)", after.Total, before.Total, err)
	}
}

// TestServiceConcurrentBindings runs the shared bindings from many goroutines
// while the dataset flips, as mygo does with concurrent page calls. Run with
// -race to check the sync cache, client-log limiter and runtime access.
func TestServiceConcurrentBindings(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))
	svc.SetSyncClient(newMemorySyncClient(t, rt))

	const workers = 8
	var wg sync.WaitGroup
	errs := make(chan error, workers*4)
	for w := range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 5 {
				_, err := Command(svc, (*app.App).RecordEntry, app.WriteRequest{IdempotencyKey: fmt.Sprintf("race-%d-%d", w, i), AmountMinor: 100, Currency: "CNY"})
				if err != nil && app.ErrorCode(err) != app.CodePermissionDenied {
					errs <- fmt.Errorf("RecordEntry: %w", err)
				}
				if _, err := Query(svc, (*app.App).ListAccounts, app.ListAccountsQuery{}); err != nil {
					errs <- fmt.Errorf("ListAccounts: %w", err)
				}
				if _, err := svc.SyncStatus(); err != nil {
					errs <- fmt.Errorf("SyncStatus: %w", err)
				}
				_ = svc.LogClientEvent(ClientLogEvent{Event: "race"})
				_ = svc.DiagnosticsStatus()
			}
		}()
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := range 20 {
			if i%2 == 0 {
				rt.setDataset(DatasetDemo)
			} else {
				rt.setDataset(DatasetReal)
			}
		}
		rt.setDataset(DatasetReal)
	}()
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
}
