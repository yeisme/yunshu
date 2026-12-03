package desktop

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/netproxy"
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

func TestSyncClientPreservesPointerOnHotProxyUpdate(t *testing.T) {
	t.Setenv("YUNSHU_SYNC_HUB_DIR", t.TempDir())
	svc, rt, _ := newTestService(t, openTestStore(t))

	syncSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/sync/state" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"user_id":"u1","server_seq":19,"total_entities":0,"active_entities":0,"voided_entities":0,"entity_counts":{},"device_count":1}`))
	}))
	defer syncSrv.Close()

	var proxyHits atomic.Int32
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxyHits.Add(1)
		req, err := http.NewRequestWithContext(r.Context(), r.Method, r.URL.String(), r.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		resp, err := http.DefaultTransport.RoundTrip(req)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
	}))
	defer proxySrv.Close()

	// Build a cached client via syncClient (no OS keychain touch: use memory keychain via SetSyncClient only after verifying store-built pointer, OR test both).
	cached, err := svc.syncClient(false)
	if err != nil {
		t.Fatal(err)
	}
	view, err := svc.SaveSyncProxyProfile(netproxy.SaveProxyProfileRequest{
		Name:      "HTTP Proxy",
		Type:      netproxy.ProxyTypeHTTP,
		Host:      "127.0.0.1",
		Port:      8899,
		SetActive: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  view.Profiles[0].ID,
		BypassPrivateLAN: true,
	}); err != nil {
		t.Fatal(err)
	}
	afterHotUpdate, err := svc.syncClient(false)
	if err != nil || afterHotUpdate != cached {
		t.Fatalf("syncClient pointer changed after proxy update: %p vs %p (%v)", afterHotUpdate, cached, err)
	}

	// Verify an injected memory-keychain client also preserves pointer identity and routes via hot-updated proxy.
	st, _ := rt.Store()
	kc := syncclient.NewMemoryKeychain()
	memCli, err := syncclient.New(st, syncclient.Config{ServerURL: syncSrv.URL, Keychain: kc, Clock: rt.Clock()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := memCli.Custody().StoreSession("u1", "d1", "tok", rt.Clock()().Add(time.Hour), "rt"); err != nil {
		t.Fatal(err)
	}
	svc.SetSyncClient(memCli)

	pu, _ := url.Parse(proxySrv.URL)
	pPort, _ := strconv.Atoi(pu.Port())
	view, err = svc.SaveSyncProxyProfile(netproxy.SaveProxyProfileRequest{
		ID:        view.Profiles[0].ID,
		Name:      "Live Proxy",
		Type:      netproxy.ProxyTypeHTTP,
		Host:      pu.Hostname(),
		Port:      pPort,
		SetActive: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  view.Profiles[0].ID,
		BypassPrivateLAN: false,
	}); err != nil {
		t.Fatal(err)
	}

	gotCli, err := svc.syncClient(false)
	if err != nil || gotCli != memCli {
		t.Fatalf("injected client pointer changed: %p vs %p (%v)", gotCli, memCli, err)
	}
	status, err := svc.SyncStatus()
	if err != nil || status.ServerSeq != 19 || proxyHits.Load() != 1 {
		t.Fatalf("SyncStatus = %+v, err=%v, proxyHits=%d", status, err, proxyHits.Load())
	}

	// Disable proxy -> hot-updates in-place back to direct without changing pointer.
	if _, err := svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          false,
		ActiveProfileID:  view.Profiles[0].ID,
		BypassPrivateLAN: false,
	}); err != nil {
		t.Fatal(err)
	}
	if gotCli2, _ := svc.syncClient(false); gotCli2 != memCli {
		t.Fatalf("client pointer changed on disable: %p vs %p", gotCli2, memCli)
	}
	if _, err := svc.SyncStatus(); err != nil || proxyHits.Load() != 1 {
		t.Fatalf("expected direct request after proxy disabled, err=%v, proxyHits=%d", err, proxyHits.Load())
	}
	_ = context.Background()
}
