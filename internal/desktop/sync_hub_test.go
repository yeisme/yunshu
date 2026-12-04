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

func assertFinderPatternAt(t *testing.T, modules [][]bool, topRow, leftCol int) {
	t.Helper()
	for dr := range 7 {
		for dc := range 7 {
			wantDark := dr == 0 || dr == 6 || dc == 0 || dc == 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
			if got := modules[topRow+dr][leftCol+dc]; got != wantDark {
				t.Fatalf("finder(%d,%d)+(%d,%d) = %v, want %v", topRow, leftCol, dr, dc, got, wantDark)
			}
		}
	}
}

func TestSyncHubPairingQR(t *testing.T) {
	svc, _, _ := newTestService(t, nil)

	validURI, err := synchub.EncodePairingURI(synchub.PairingPayload{
		Version:  1,
		HubURL:   "http://192.168.1.42:8787",
		HubName:  "Yunshu LAN Hub",
		IssuedAt: testAsOf.Format(time.RFC3339),
	})
	if err != nil {
		t.Fatal(err)
	}

	qr, err := svc.SyncHubPairingQR("  " + validURI + "\n")
	if err != nil {
		t.Fatalf("SyncHubPairingQR(valid): %v", err)
	}
	if qr.URI != validURI {
		t.Fatalf("qr.URI = %q, want %q", qr.URI, validURI)
	}
	if qr.Size < 21 || (qr.Size-17)%4 != 0 || len(qr.Modules) != qr.Size {
		t.Fatalf("invalid QR square size=%d len=%d", qr.Size, len(qr.Modules))
	}
	for r, row := range qr.Modules {
		if len(row) != qr.Size {
			t.Fatalf("row %d width = %d, want %d", r, len(row), qr.Size)
		}
	}

	// Standard 7x7 finder patterns in 3 corners + dark module.
	assertFinderPatternAt(t, qr.Modules, 0, 0)
	assertFinderPatternAt(t, qr.Modules, 0, qr.Size-7)
	assertFinderPatternAt(t, qr.Modules, qr.Size-7, 0)
	if !qr.Modules[qr.Size-8][8] {
		t.Fatalf("expected mandatory dark module at (%d, 8)", qr.Size-8)
	}
	// Timing pattern alternating along row 6 and col 6.
	for i := 8; i <= qr.Size-9; i++ {
		want := i%2 == 0
		if qr.Modules[6][i] != want || qr.Modules[i][6] != want {
			t.Fatalf("timing mismatch at index %d", i)
		}
	}

	// Verify deterministic output.
	qr2, err := svc.SyncHubPairingQR(validURI)
	if err != nil || qr2.Size != qr.Size {
		t.Fatalf("second QR generation mismatch: %v", err)
	}
	for r := range qr.Size {
		for c := range qr.Size {
			if qr2.Modules[r][c] != qr.Modules[r][c] {
				t.Fatalf("QR output not deterministic at (%d,%d)", r, c)
			}
		}
	}

	// Reject empty, proxy URI schemes, and malformed URIs.
	for _, badURI := range []string{
		"",
		"   \t\n",
		"tg://socks?server=1.2.3.4&port=1080",
		"tg://socks://1.2.3.4:1080",
		"yunshu-proxy://socks5://1.2.3.4:1080",
		"https://example.com/pair",
		"yunshu-sync://v1",
		"yunshu-sync://v1?data=not-base64!",
	} {
		_, err := svc.SyncHubPairingQR(badURI)
		requireAppError(t, err, app.CodeInvalidArgument, false, "")
	}
}

func TestQRVersionTableCapacityInvariants(t *testing.T) {
	for _, spec := range qrVersionsM {
		if spec.g1Blocks*spec.g1DataBytes+spec.g2Blocks*spec.g2DataBytes != spec.dataBytes {
			t.Fatalf("v%d data block sum mismatch", spec.version)
		}
		if spec.dataBytes+(spec.g1Blocks+spec.g2Blocks)*spec.ecPerBlock != spec.totalBytes {
			t.Fatalf("v%d total codeword sum mismatch", spec.version)
		}
		size := 4*spec.version + 17
		_, isFunc := initQRFunctionMatrix(spec, size)
		free := 0
		for r := range size {
			for c := range size {
				if !isFunc[r][c] {
					free++
				}
			}
		}
		wantFree := spec.totalBytes*8 + spec.remainderBits
		if free != wantFree {
			t.Fatalf("v%d free modules = %d, want %d", spec.version, free, wantFree)
		}
	}
}

func TestDesktopLANRadarAndPairingApproval(t *testing.T) {
	t.Setenv("YUNSHU_SYNC_HUB_DIR", t.TempDir())
	svc, rt, _ := newTestService(t, nil)
	other, _, _ := newTestService(t, nil)
	t.Cleanup(func() {
		_, _ = svc.StopSyncHub()
		svc.SetSyncHubManager(nil)
		other.SetSyncHubManager(nil)
	})
	st, err := svc.StartSyncHub("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	hubURL := "http://" + st.BoundAddr
	u, err := url.Parse(hubURL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	scan, err := svc.ScanLANHubs(synchub.ScanLANRequest{Subnets: []string{u.Hostname()}, Ports: []int{port}})
	if err != nil || len(scan.Hubs) != 1 || scan.Hubs[0].HubURL != hubURL || scan.Hubs[0].Version != synchub.HubVersion || scan.Hubs[0].Fingerprint != "" {
		t.Fatalf("embedded hub scan = %+v, %v", scan, err)
	}
	for _, state := range []string{"rejected", "approved"} {
		code, err := svc.CreatePairingCode()
		if err != nil || code.HubURL != hubURL || code.CreatedAt != testAsOf.UTC().Format(time.RFC3339Nano) || code.Fingerprint != scan.Hubs[0].Fingerprint {
			t.Fatalf("code = %+v, %v", code, err)
		}
		if _, err := other.SubmitPairingCode(code.Code, "phone", "127.0.0.1"); err == nil {
			t.Fatal("another service accepted the code")
		}
		req, err := svc.SubmitPairingCode(code.Code, "phone", "127.0.0.1")
		if err != nil {
			t.Fatal(err)
		}
		queue, err := svc.ListPendingPairings()
		if err != nil || len(queue) != 1 || queue[0] != req {
			t.Fatalf("queue = %+v, %v", queue, err)
		}
		decide := svc.RejectPairing
		if state == "approved" {
			decide = svc.ApprovePairing
		}
		got, err := decide(req.RequestID)
		if err != nil || got.State != state {
			t.Fatalf("decision = %+v, %v", got, err)
		}
	}
	code, err := svc.CreatePairingCode()
	if err != nil {
		t.Fatal(err)
	}
	rt.setClock(testAsOf.Add(5 * time.Minute))
	if _, err := svc.SubmitPairingCode(code.Code, "phone", "127.0.0.1"); err == nil {
		t.Fatal("desktop accepted an expired code")
	}
}
