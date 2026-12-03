package synchub_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"yunshu/internal/synchub"
)

func TestPairingURIRoundTrip(t *testing.T) {
	want := synchub.PairingPayload{
		Version: 1, HubURL: "https://[::1]:8787/sync", HubName: "云枢 LAN Hub",
		Fingerprint: "sha256:test", IssuedAt: "2026-12-03T13:45:00+08:00",
	}
	uri, err := synchub.EncodePairingURI(want)
	if err != nil {
		t.Fatal(err)
	}
	data, ok := strings.CutPrefix(uri, "yunshu-sync://v1?data=")
	if !ok {
		t.Fatalf("unexpected URI %q", uri)
	}
	raw, err := base64.RawURLEncoding.DecodeString(data)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	publicFields := map[string]any{
		"v": float64(1), "hub_url": want.HubURL, "hub_name": want.HubName,
		"fingerprint": want.Fingerprint, "issued_at": want.IssuedAt,
	}
	if !reflect.DeepEqual(fields, publicFields) {
		t.Fatalf("unexpected public pairing fields: %#v", fields)
	}
	got, err := synchub.DecodePairingURI(" \t" + uri + "\n")
	if err != nil || got != want {
		t.Fatalf("decoded = %+v, %v; want %+v", got, err, want)
	}
}

func TestPairingURIDefaultVersion(t *testing.T) {
	p := synchub.PairingPayload{HubURL: "http://hub.local:8787"}
	uri, err := synchub.EncodePairingURI(p)
	if err != nil {
		t.Fatal(err)
	}
	p.Version = 1
	got, err := synchub.DecodePairingURI(uri)
	if err != nil || got != p {
		t.Fatalf("decoded = %+v, %v; want %+v", got, err, p)
	}
}

func TestPairingURIRejectsInvalidData(t *testing.T) {
	const prefix = "yunshu-sync://v1?data="
	data := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	valid := data(`{"v":1,"hub_url":"http://hub.local"}`)
	for name, uri := range map[string]string{
		"scheme":              "https://v1?data=" + valid,
		"host":                "yunshu-sync://v2?data=" + valid,
		"missing data":        "yunshu-sync://v1",
		"corrupt base64":      prefix + "!",
		"corrupt JSON":        prefix + data("{"),
		"missing version":     prefix + data(`{"hub_url":"http://hub.local"}`),
		"unsupported version": prefix + data(`{"v":2,"hub_url":"http://hub.local"}`),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := synchub.DecodePairingURI(uri); err == nil {
				t.Fatal("expected invalid pairing URI error")
			}
		})
	}
	for _, endpoint := range []string{"javascript:alert(1)", "https://", "http://:8787", "http://user:example@hub.local", "https://hub.local/?token=example", "http://hub.local/#key"} {
		t.Run(endpoint, func(t *testing.T) {
			if _, err := synchub.EncodePairingURI(synchub.PairingPayload{HubURL: endpoint}); err == nil {
				t.Fatal("encoded invalid pairing endpoint")
			}
			uri := prefix + data(fmt.Sprintf(`{"v":1,"hub_url":%q}`, endpoint))
			if _, err := synchub.DecodePairingURI(uri); err == nil {
				t.Fatal("decoded invalid pairing endpoint")
			}
		})
	}
}

func TestProbeHubHealth(t *testing.T) {
	for _, tc := range []struct{ name, body, version string }{
		{"version", `{"ok":true,"version":"1.0.0"}`, "1.0.0"},
		{"no version", `{"ok":true}`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/hub/healthz" {
					http.NotFound(w, r)
					return
				}
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			base := srv.URL + "/hub"
			p := synchub.ProbeHubHealth(t.Context(), base+"///")
			if !p.Reachable || p.HubURL != base || p.Version != tc.version || p.LatencyMS < 0 || p.Error != "" {
				t.Fatalf("unexpected probe: %+v", p)
			}
		})
	}
}

func TestProbeHubHealthFailures(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()
	p := synchub.ProbeHubHealth(t.Context(), srv.URL)
	if p.Reachable || !strings.Contains(p.Error, "503") {
		t.Fatalf("unexpected HTTP status probe: %+v", p)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	p = synchub.ProbeHubHealth(ctx, srv.URL)
	if p.Reachable || p.Error == "" {
		t.Fatalf("unexpected canceled probe: %+v", p)
	}
	srv.Close()
	for _, endpoint := range []string{srv.URL, "invalid", "ftp://hub.local"} {
		p := synchub.ProbeHubHealth(t.Context(), endpoint)
		if p.Reachable || p.HubURL != endpoint || p.Error == "" {
			t.Fatalf("unexpected failed probe: %+v", p)
		}
	}
}
