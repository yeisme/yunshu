package synchub_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/synchub"
)

func TestProbeHubHealthWithClient(t *testing.T) {
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/healthz" {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, `{"ok":true,"version":"2.0.0"}`)
	}))
	defer hub.Close()

	// Default nil client probes directly.
	directProbe := synchub.ProbeHubHealthWithClient(context.Background(), hub.URL, nil)
	if !directProbe.Reachable || directProbe.Version != "2.0.0" {
		t.Fatalf("nil client probe = %+v", directProbe)
	}

	// Custom client uses the provided transport (e.g. proxy-routed vs direct).
	var rtHits atomic.Int32
	customClient := &http.Client{
		Timeout: 2 * time.Second,
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			rtHits.Add(1)
			return http.DefaultTransport.RoundTrip(req)
		}),
	}
	customProbe := synchub.ProbeHubHealthWithClient(context.Background(), hub.URL, customClient)
	if !customProbe.Reachable || customProbe.Version != "2.0.0" || rtHits.Load() != 1 {
		t.Fatalf("custom client probe = %+v, hits=%d", customProbe, rtHits.Load())
	}

	// Original ProbeHubHealth signature remains single-return and works unchanged.
	legacyProbe := synchub.ProbeHubHealth(context.Background(), hub.URL)
	if !legacyProbe.Reachable || legacyProbe.Version != "2.0.0" {
		t.Fatalf("legacy ProbeHubHealth = %+v", legacyProbe)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}
