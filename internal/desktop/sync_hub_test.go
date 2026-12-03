package desktop

import (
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

func TestSyncHubConnectionRespectsProxyForLANHub(t *testing.T) {
	t.Setenv("YUNSHU_SYNC_HUB_DIR", t.TempDir())
	svc, _, _ := newTestService(t, nil)
	t.Cleanup(func() {
		_, _ = svc.StopSyncHub()
		svc.SetSyncHubManager(nil)
	})

	st, err := svc.StartSyncHub("127.0.0.1:0")
	if err != nil {
		t.Fatalf("StartSyncHub: %v", err)
	}
	hubURL := "http://" + st.BoundAddr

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

	pu, _ := url.Parse(proxySrv.URL)
	pPort, _ := strconv.Atoi(pu.Port())
	view, err := svc.SaveSyncProxyProfile(netproxy.SaveProxyProfileRequest{
		Name:      "Hub Test Proxy",
		Type:      netproxy.ProxyTypeHTTP,
		Host:      pu.Hostname(),
		Port:      pPort,
		SetActive: true,
	})
	if err != nil {
		t.Fatal(err)
	}

	// ProxyForLANHub=false forces LAN hub probe direct even with BypassPrivateLAN=false.
	if _, err := svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  view.Profiles[0].ID,
		BypassPrivateLAN: false,
		ProxyForLANHub:   false,
	}); err != nil {
		t.Fatal(err)
	}
	probe, err := svc.TestSyncHubConnection(hubURL)
	if err != nil || !probe.Reachable || proxyHits.Load() != 0 {
		t.Fatalf("ProxyForLANHub=false probe = %+v, err=%v, hits=%d", probe, err, proxyHits.Load())
	}

	// ProxyForLANHub=true routes hub probe through proxy.
	if _, err := svc.UpdateSyncProxySettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  view.Profiles[0].ID,
		BypassPrivateLAN: false,
		ProxyForLANHub:   true,
	}); err != nil {
		t.Fatal(err)
	}
	probe2, err := svc.TestSyncHubConnection(hubURL)
	if err != nil || !probe2.Reachable || proxyHits.Load() != 1 {
		t.Fatalf("ProxyForLANHub=true probe = %+v, err=%v, hits=%d", probe2, err, proxyHits.Load())
	}
}
