package desktop

import (
	"net/http"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/synchub"
)

func TestDesktopSyncHubLifecycle(t *testing.T) {
	svc, _, _ := newTestService(t, openTestStore(t))
	t.Cleanup(func() {
		_, _ = svc.StopSyncHub()
		svc.SetSyncHubManager(nil)
	})

	st, err := svc.SyncHubStatus()
	if err != nil {
		t.Fatalf("SyncHubStatus: %v", err)
	}
	if st.Running {
		t.Fatalf("expected stopped initially")
	}

	st, err = svc.StartSyncHub("127.0.0.1:0")
	if err != nil {
		t.Fatalf("StartSyncHub: %v", err)
	}
	if !st.Running || len(st.ReachableURLs) == 0 {
		t.Fatalf("expected running hub with reachable URLs, got %+v", st)
	}

	resp, err := http.Get(st.ReachableURLs[0] + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/healthz status = %d, want 200", resp.StatusCode)
	}

	st, err = svc.SetSyncHubAutoStart(true, "127.0.0.1:0")
	if err != nil {
		t.Fatalf("SetSyncHubAutoStart: %v", err)
	}
	if !st.AutoStart {
		t.Fatalf("expected AutoStart=true")
	}

	st, err = svc.StopSyncHub()
	if err != nil {
		t.Fatalf("StopSyncHub: %v", err)
	}
	if st.Running {
		t.Fatalf("expected Running=false after StopSyncHub")
	}

	// MaybeAutoStartSyncHub should start it again since AutoStart=true
	st, err = svc.MaybeAutoStartSyncHub()
	if err != nil {
		t.Fatalf("MaybeAutoStartSyncHub: %v", err)
	}
	if !st.Running {
		t.Fatalf("expected Running=true after MaybeAutoStartSyncHub")
	}
}

func TestDesktopSyncHubPairing(t *testing.T) {
	t.Setenv("YUNSHU_SYNC_HUB_DIR", t.TempDir())
	svc, _, _ := newTestService(t, nil)
	t.Cleanup(func() {
		if _, err := svc.StopSyncHub(); err != nil {
			t.Error(err)
		}
		svc.SetSyncHubManager(nil)
	})
	if _, err := svc.SetSyncHubAutoStart(false, "[::]:4321"); err != nil {
		t.Fatal(err)
	}
	info, err := svc.SyncHubPairingURI()
	if err != nil || info.Running || info.Payload.HubURL != "http://127.0.0.1:4321" {
		t.Fatalf("stopped pairing = %+v, %v", info, err)
	}
	st, err := svc.StartSyncHub("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	info, err = svc.SyncHubPairingURI()
	if err != nil || !info.Running {
		t.Fatalf("running pairing = %+v, %v", info, err)
	}
	want := synchub.PairingPayload{
		Version: 1, HubURL: "http://" + st.BoundAddr,
		HubName: "Yunshu LAN Hub", IssuedAt: testAsOf.Format(time.RFC3339),
	}
	payload, err := svc.ParseSyncPairingURI(info.URI)
	if err != nil || payload != want || info.Payload != want {
		t.Fatalf("pairing info = %+v, decoded = %+v, %v; want %+v", info, payload, err, want)
	}
	probe, err := svc.TestSyncHubConnection(payload.HubURL)
	if err != nil || !probe.Reachable || probe.Version != synchub.HubVersion || probe.Error != "" {
		t.Fatalf("hub probe = %+v, %v", probe, err)
	}
	_, err = svc.ParseSyncPairingURI("invalid")
	requireAppError(t, err, app.CodeInvalidArgument, false, "")
	if _, err := svc.StopSyncHub(); err != nil {
		t.Fatal(err)
	}
	probe, err = svc.TestSyncHubConnection(payload.HubURL)
	if err != nil || probe.Reachable || probe.Error == "" {
		t.Fatalf("stopped probe = %+v, %v", probe, err)
	}
}

func TestPairingHubURLPrefersPrimaryLANAddress(t *testing.T) {
	urls := []string{"http://127.0.0.1:8787", "http://192.168.1.2:8787", "http://10.0.0.2:8787"}
	got, err := pairingHubURL(synchub.HubStatus{ReachableURLs: urls})
	if err != nil || got != urls[1] {
		t.Fatalf("pairing URL = %q, %v; want %q", got, err, urls[1])
	}
}
