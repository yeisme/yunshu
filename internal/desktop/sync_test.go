package desktop

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
	"yunshu/internal/store"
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
	_, err = svc.SyncAcceptConflicts([]string{"conf_demo_1"})
	requireAppError(t, err, app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行同步")
	_, err = svc.SyncReopenConflicts([]string{"conf_demo_1"})
	requireAppError(t, err, app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行同步")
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

func TestSyncAcceptAndReopenConflicts(t *testing.T) {
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)
	svc.SetSyncClient(newMemorySyncClient(t, rt))

	if err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`
			INSERT INTO sync_conflicts(
				conflict_id, entity_type, entity_id, base_revision, server_revision, resolved_revision,
				local_device_id, remote_device_id, winner_device_id, conflicting_fields_json,
				local_snapshot_json, remote_snapshot_json, merged_snapshot_json,
				audit_id, resolution, status, created_at
			) VALUES ('conf_desktop_1', 'ledger_entry', 'led_1', 1, 2, 3, 'd1', 'd2', 'd2', '[]', '{}', '{}', '{}', 'aud_1', 'lww', 'recorded', '2026-12-04T02:00:00Z')`)
		return err
	}); err != nil {
		t.Fatalf("seed conflict: %v", err)
	}

	n, err := svc.SyncAcceptConflicts([]string{"conf_desktop_1"})
	if err != nil || n != 1 {
		t.Fatalf("SyncAcceptConflicts = (%d, %v), want (1, nil)", n, err)
	}
	confs, err := svc.SyncConflicts()
	if err != nil || len(confs) != 1 || confs[0].Status != "accepted" {
		t.Fatalf("SyncConflicts after accept = %+v, %v", confs, err)
	}

	n, err = svc.SyncReopenConflicts([]string{"conf_desktop_1"})
	if err != nil || n != 1 {
		t.Fatalf("SyncReopenConflicts = (%d, %v), want (1, nil)", n, err)
	}
	confs, err = svc.SyncConflicts()
	if err != nil || len(confs) != 1 || confs[0].Status != "recorded" {
		t.Fatalf("SyncConflicts after reopen = %+v, %v", confs, err)
	}

	if _, err := svc.SyncAcceptConflicts([]string{"conf_missing"}); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("SyncAcceptConflicts(missing) code = %q, want %q (err=%v)", app.ErrorCode(err), app.CodeNotFound, err)
	}
}

func TestSyncOverrideConflictAndHubDeviceSessionBindings(t *testing.T) {
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)

	var revokedDev, revokedSess string
	hubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/devices":
			_, _ = w.Write([]byte(`{"devices":[{"device_id":"d1","device_name":"Mac mini","device_platform":"macos","status":"active","created_at":"2026-12-01T00:00:00Z","last_seen_at":"2026-12-04T00:00:00Z"},{"device_id":"d2","device_name":"Windows","device_platform":"windows","status":"active","created_at":"2026-12-02T00:00:00Z"}]}`))
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/v1/devices/") && strings.HasSuffix(r.URL.Path, "/revoke"):
			revokedDev = strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/devices/"), "/revoke")
			_, _ = w.Write([]byte(`{"ok":true}`))
		case r.Method == http.MethodGet && r.URL.Path == "/v1/auth/sessions":
			_, _ = w.Write([]byte(`{"sessions":[{"session_id":"s1","device_id":"d1","status":"active","created_at":"2026-12-01T00:00:00Z","refresh_expires_at":"2026-12-31T00:00:00Z"},{"session_id":"s2","device_id":"d2","status":"active","created_at":"2026-12-02T00:00:00Z","refresh_expires_at":"2026-12-31T00:00:00Z"}]}`))
		case r.Method == http.MethodPost && r.URL.Path == "/v1/auth/sessions/revoke":
			var body struct {
				SessionID string `json:"session_id"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			revokedSess = body.SessionID
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer hubSrv.Close()

	cli, err := syncclient.New(st, syncclient.Config{
		ServerURL: hubSrv.URL,
		Keychain:  syncclient.NewMemoryKeychain(),
		Clock:     rt.Clock(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cli.Custody().StoreSession("u1", "d1", "tok", rt.Clock()().Add(time.Hour), "rt"); err != nil {
		t.Fatal(err)
	}
	svc.SetSyncClient(cli)

	devs, err := svc.SyncListDevices()
	if err != nil || len(devs) != 2 || devs[0].Platform != "macos" {
		t.Fatalf("SyncListDevices = (%+v, %v)", devs, err)
	}
	if err := svc.SyncRevokeDevice("d2"); err != nil || revokedDev != "d2" {
		t.Fatalf("SyncRevokeDevice = %v (revokedDev=%q)", err, revokedDev)
	}
	sessions, err := svc.SyncListSessions()
	if err != nil || len(sessions) != 2 || sessions[0].ExpiresAt == "" {
		t.Fatalf("SyncListSessions = (%+v, %v)", sessions, err)
	}
	if err := svc.SyncRevokeSession("s2"); err != nil || revokedSess != "s2" {
		t.Fatalf("SyncRevokeSession = %v (revokedSess=%q)", err, revokedSess)
	}

	// Override conflict field on an existing ledger entry conflict.
	entryRes := recordEntry(t, svc, "desktop-override-1", 4500)
	if err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`
			INSERT INTO sync_conflicts(
				conflict_id, entity_type, entity_id, base_revision, server_revision, resolved_revision,
				local_device_id, remote_device_id, winner_device_id, conflicting_fields_json,
				local_snapshot_json, remote_snapshot_json, merged_snapshot_json,
				audit_id, resolution, status, created_at
			) VALUES ('conf_ovr_desktop', 'ledger_entry', ?, 1, 2, 3, 'd1', 'd2', 'd2',
				'[{"field":"note","base_value":"base","local_value":"local-note","remote_value":"remote-note","winner":"remote","winning_value":"remote-note","losing_value":"local-note"}]',
				'{"note":"local-note","amount_minor":4500,"currency":"CNY","direction":"expense","account_id":"acct_cash","status":"pending","pending_reason":"missing_evidence"}',
				'{"note":"remote-note","amount_minor":4500,"currency":"CNY","direction":"expense","account_id":"acct_cash","status":"pending","pending_reason":"missing_evidence"}',
				'{"note":"remote-note","amount_minor":4500,"currency":"CNY","direction":"expense","account_id":"acct_cash","status":"pending","pending_reason":"missing_evidence"}',
				'aud_1', 'lww', 'recorded', '2026-12-04T02:00:00Z')`, entryRes.EntryID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	ovr, err := svc.SyncOverrideConflictFields("conf_ovr_desktop", []syncclient.ConflictFieldChoice{{Field: "note", Side: "local"}})
	if err != nil || ovr.Status != "overridden" {
		t.Fatalf("SyncOverrideConflictFields = (%+v, %v)", ovr, err)
	}

	// Demo mode isolation for all P2-2 methods.
	rt.setDataset(DatasetDemo)
	if _, err := svc.SyncOverrideConflictFields("conf_ovr_desktop", []syncclient.ConflictFieldChoice{{Field: "note", Side: "local"}}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo SyncOverrideConflictFields code = %q", app.ErrorCode(err))
	}
	if err := svc.SyncRevokeDevice("d2"); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo SyncRevokeDevice code = %q", app.ErrorCode(err))
	}
	if err := svc.SyncRevokeSession("s2"); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo SyncRevokeSession code = %q", app.ErrorCode(err))
	}
	if d, err := svc.SyncListDevices(); err != nil || len(d) != 0 {
		t.Fatalf("demo SyncListDevices = (%+v, %v)", d, err)
	}
	if ss, err := svc.SyncListSessions(); err != nil || len(ss) != 0 {
		t.Fatalf("demo SyncListSessions = (%+v, %v)", ss, err)
	}
}

func TestSyncClientInvalidatesCacheAcrossProfileStores(t *testing.T) {
	root := t.TempDir()
	workPath := filepath.Join(root, "profiles", "prf_abcdef0123456789", "yunshu.db")
	stDefault, err := store.OpenStore(filepath.Join(root, "default.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer stDefault.Close()
	stWork, err := store.OpenStore(workPath)
	if err != nil {
		t.Fatal(err)
	}
	defer stWork.Close()

	svc, rt, _ := newTestService(t, stDefault)
	c1, err := svc.syncClient(false)
	if err != nil || c1.ProfileID() != "default" {
		t.Fatalf("c1 = (%v, %v)", c1, err)
	}

	rt.setStore(stWork, nil)
	c2, err := svc.syncClient(false)
	if err != nil || c2 == c1 || c2.ProfileID() != "prf_abcdef0123456789" {
		t.Fatalf("c2 = (%p, profile=%q, err=%v), want new client for work profile", c2, c2.ProfileID(), err)
	}
	_ = model.Shanghai
}

func TestSyncDesktopAgainstRealSyncHub(t *testing.T) {
	t.Setenv("YUNSHU_SYNC_HUB_DIR", t.TempDir())
	stA := openTestStore(t)
	stB := openTestStore(t)
	svc, rt, _ := newTestService(t, stA)
	t.Cleanup(func() {
		_, _ = svc.StopSyncHub()
		svc.SetSyncHubManager(nil)
	})

	hubSt, err := svc.StartSyncHub("127.0.0.1:0")
	if err != nil {
		t.Fatalf("StartSyncHub: %v", err)
	}
	hubURL := hubSt.ReachableURLs[0]

	cliA, err := syncclient.New(stA, syncclient.Config{
		ServerURL: hubURL, Keychain: syncclient.NewMemoryKeychain(), Clock: rt.Clock(),
		KDFMemoryKiB: 4096, KDFTime: 1, KDFParallelism: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	cliB, err := syncclient.New(stB, syncclient.Config{
		ServerURL: hubURL, Keychain: syncclient.NewMemoryKeychain(), Clock: rt.Clock(),
		KDFMemoryKiB: 4096, KDFTime: 1, KDFParallelism: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	authA, err := cliA.RegisterAndLogin(context.Background(), "hubdev@yunshu.app", "StrongPass#2026!", "Mac-A")
	if err != nil {
		t.Fatal(err)
	}
	authB, err := cliB.Login(context.Background(), "hubdev@yunshu.app", "StrongPass#2026!", "Mac-B")
	if err != nil {
		t.Fatal(err)
	}
	svc.SetSyncClient(cliA)

	devs, err := svc.SyncListDevices()
	if err != nil || len(devs) != 2 {
		t.Fatalf("SyncListDevices = (%+v, %v), want 2", devs, err)
	}
	sessions, err := svc.SyncListSessions()
	if err != nil || len(sessions) != 2 {
		t.Fatalf("SyncListSessions = (%+v, %v), want 2", sessions, err)
	}
	if err := svc.SyncRevokeSession(authB.SessionID); err != nil {
		t.Fatalf("SyncRevokeSession: %v", err)
	}
	if err := svc.SyncRevokeDevice(authB.DeviceID); err != nil {
		t.Fatalf("SyncRevokeDevice: %v", err)
	}
	devsAfter, err := svc.SyncListDevices()
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range devsAfter {
		if d.DeviceID == authA.DeviceID && (!d.Current || d.Status != "active") {
			t.Fatalf("expected authA current & active, got %+v", d)
		}
		if d.DeviceID == authB.DeviceID && d.Status != "revoked" {
			t.Fatalf("expected authB revoked, got %+v", d)
		}
	}
}
