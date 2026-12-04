package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"

	"yunshu/internal/cli"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
)

func TestSyncScanLoopbackAndRejectPublicCIDR(t *testing.T) {
	db := setupIsolatedSyncEnv(t)
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/healthz" {
			t.Errorf("unexpected scan request: %s %s", r.Method, r.URL.Path)
		}
		fmt.Fprintf(w, `{"status":"ok","service":%q,"host_name":"desk","version":"1.4.0","fingerprint":"fp1"}`, synchub.HubServiceName)
	}))
	defer hub.Close()
	port := hub.Listener.Addr().(*net.TCPAddr).Port
	portFlag := strconv.Itoa(port)
	scan := func(args ...string) synchub.ScanLANResult {
		t.Helper()
		code, out, stderr := runSyncCLI(t, db, append([]string{"sync", "scan", "--json"}, args...)...)
		if code != cli.ExitOK || stderr != "" {
			t.Fatalf("scan %v: exit=%d stdout=%s stderr=%s", args, code, out, stderr)
		}
		return decodeSyncEnvelope[synchub.ScanLANResult](t, out, "sync.scan")
	}
	local := scan("--subnet", "127.0.0.1/32", "--port", portFlag)
	if local.ScannedHosts != 1 || len(local.Hubs) != 1 || local.Hubs[0].HubURL != hub.URL || local.Hubs[0].NetworkKind != "loopback" || local.Hubs[0].Fingerprint != "fp1" {
		t.Fatalf("loopback scan: %+v", local)
	}
	public := scan("--subnet", "8.8.8.8/32")
	if public.ScannedHosts != 0 || len(public.Hubs) != 0 || !slices.Equal(public.RejectedCIDRs, []string{"8.8.8.8/32"}) || !slices.Equal(public.ScannedPorts, []int{8787}) {
		t.Fatalf("public-only scan: %+v", public)
	}
	mixed := scan("--subnet", "127.0.0.1/32,8.8.8.8/32", "--subnet", "127.0.0.1", "--port", portFlag+","+portFlag, "--port", portFlag)
	if mixed.ScannedHosts != 1 || len(mixed.Hubs) != 1 || !slices.Equal(mixed.ScannedPorts, []int{port}) || !slices.Equal(mixed.RejectedCIDRs, public.RejectedCIDRs) {
		t.Fatalf("mixed scan: %+v", mixed)
	}
	code, out, stderr := runSyncCLI(t, db, "sync", "scan", "--port", portFlag, "--subnet", "127.0.0.1/32,8.8.8.8/32")
	if code != cli.ExitOK || !strings.Contains(out, "host_name\thub_url\tlatency_ms\tfingerprint\tnetwork_kind") || !strings.Contains(out, hub.URL) || !strings.Contains(out, "rejected_cidrs: 8.8.8.8/32") {
		t.Fatalf("human scan: exit=%d stdout=%s stderr=%s", code, out, stderr)
	}
	for _, flags := range [][]string{{"--port", "0"}, {"--port", "-1"}, {"--port", "8787,65536"}, {"--port", "abc"}, {"--timeout-ms", "-1"}} {
		code, _, stderr := runSyncCLI(t, db, append([]string{"sync", "scan", "--subnet", "127.0.0.1/32"}, flags...)...)
		if code != cli.ExitInvalidInput {
			t.Errorf("scan %v: exit=%d stderr=%s", flags, code, stderr)
		}
	}
}

func TestSyncPairCodeValidation(t *testing.T) {
	db := setupIsolatedSyncEnv(t)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `{"service":"yunshu-synchub","version":"1.4.0","fingerprint":"fp2"}`)
	})
	mux.HandleFunc("POST /v1/pairing/submit", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if r.Header.Get("Content-Type") != "application/json" || json.NewDecoder(r.Body).Decode(&body) != nil || body["code"] != "012345" || body["device_name"] != "旅行电脑" {
			t.Errorf("unexpected submit content type=%s body=%v", r.Header.Get("Content-Type"), body)
		}
		w.WriteHeader(http.StatusCreated)
		io.WriteString(w, `{"request_id":"p1","state":"pending","device_name":"旅行电脑","code":"012345"}`)
	})
	hub := httptest.NewServer(mux)
	defer hub.Close()
	for _, args := range [][]string{
		{"--hub", hub.URL, "--code", "123"}, {"--hub", hub.URL, "--code", "abcdef"}, {"--hub", hub.URL, "--code", "１２３４５６"},
		{"--code", "123456"}, {"--hub", "http://", "--code", "123456"}, {"--hub", "ftp://localhost", "--code", "123456"},
	} {
		code, _, stderr := runSyncCLI(t, db, append([]string{"sync", "pair-code"}, args...)...)
		if code != cli.ExitInvalidInput {
			t.Errorf("pair-code %v: exit=%d stderr=%s", args, code, stderr)
		}
	}
	pair := func(target string, flags ...string) syncPairCodeResult {
		t.Helper()
		args := append([]string{"sync", "pair-code", "--hub", target, "--code", "01 2-345", "--device", "旅行电脑", "--json"}, flags...)
		code, out, stderr := runSyncCLI(t, db, args...)
		if code != cli.ExitOK || stderr != "" {
			t.Fatalf("pair-code: exit=%d stdout=%s stderr=%s", code, out, stderr)
		}
		return decodeSyncEnvelope[syncPairCodeResult](t, out, "sync.pair-code")
	}
	res := pair(hub.URL)
	if !res.Submitted || res.Configured || res.Code != "012-345" || !res.Probe.Reachable || res.Probe.Version != "1.4.0" || res.Probe.Fingerprint != "fp2" || res.Pending == nil || res.Pending.RequestID != "p1" || res.Pending.State != "pending" {
		t.Fatalf("submitted result: %+v", res)
	}
	serverURL := func() string {
		t.Helper()
		code, out, stderr := runSyncCLI(t, db, "sync", "status", "--json")
		if code != cli.ExitOK {
			t.Fatalf("status: exit=%d stdout=%s stderr=%s", code, out, stderr)
		}
		return decodeSyncEnvelope[syncclient.Status](t, out, "sync.status").ServerURL
	}
	if url := serverURL(); url != "" {
		t.Fatalf("pair without --configure saved %q", url)
	}
	legacy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			mux.ServeHTTP(w, r)
			return
		}
		http.NotFound(w, r)
	}))
	defer legacy.Close()
	res = pair(legacy.URL+"/", "--configure")
	if res.Submitted || res.Pending != nil || !res.Configured || res.Code != "012-345" || res.Probe.Fingerprint != "fp2" || serverURL() != legacy.URL {
		t.Fatalf("legacy result: %+v", res)
	}
}

func TestSyncPairCodeRejectsUnverifiedServiceAndFailedSubmission(t *testing.T) {
	db := setupIsolatedSyncEnv(t)
	for _, tc := range []struct {
		name, health string
		status       int
		body         string
	}{
		{"other service", `{"service":"other"}`, 0, ""},
		{"invalid response", `{"service":"yunshu-synchub"}`, 200, `{}`},
		{"rejected code", `{"service":"yunshu-synchub"}`, 403, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/healthz" {
					io.WriteString(w, tc.health)
					return
				}
				if tc.status == 0 {
					t.Error("code was sent to an unverified service")
					return
				}
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			}))
			defer hub.Close()
			code, _, stderr := runSyncCLI(t, db, "sync", "pair-code", "--hub", hub.URL, "--code", "123456", "--configure")
			if code == cli.ExitOK {
				t.Fatalf("expected failure, stderr=%s", stderr)
			}
			code, out, _ := runSyncCLI(t, db, "sync", "status", "--json")
			if code != cli.ExitOK || decodeSyncEnvelope[syncclient.Status](t, out, "sync.status").Configured {
				t.Fatalf("configured after failed pairing: %s", out)
			}
		})
	}
}
