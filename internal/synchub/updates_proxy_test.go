package synchub

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestHandlerUpdatesProxyAuthWhitelistAndDiskLRU(t *testing.T) {
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }

	var upstreamManifestHits atomic.Int32
	var upstreamAssetHits atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/yeisme/yunshu/releases/latest/download/update-darwin-arm64.json":
			upstreamManifestHits.Add(1)
			_, _ = w.Write([]byte(`{"version":"1.2.0"}`))
		case "/yeisme/yunshu/releases/download/v1.2.0/a.bin":
			upstreamAssetHits.Add(1)
			_, _ = w.Write(bytes.Repeat([]byte("A"), 600))
		case "/yeisme/yunshu/releases/download/v1.2.0/b.bin":
			upstreamAssetHits.Add(1)
			_, _ = w.Write(bytes.Repeat([]byte("B"), 600))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	st, err := OpenHubStore(t.TempDir(), clock, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	defer st.Close()
	if _, err := st.InitVault(context.Background(), "Test Hub", "vault-pass-123", false, true, false); err != nil {
		t.Fatalf("InitVault: %v", err)
	}

	cacheDir := filepath.Join(t.TempDir(), "update-cache")
	h, err := NewHandler(st, NewEventBroker(), clock, HandlerOptions{
		AllowLegacyPlaintextLogin: true,
		UpdateProxy: NewUpdateProxy(UpdateProxyConfig{
			CacheDir:      cacheDir,
			MaxCacheBytes: 1000, // Tight LRU cap to force eviction when 2x600B assets are cached
			ManifestTTL:   5 * time.Minute,
			GitHubRepo:    "yeisme/yunshu",
			GitHubBaseURL: upstream.URL,
			GitHubAPIBase: upstream.URL,
			Clock:         clock,
		}),
	})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	// 1) Anonymous request MUST be rejected with 401
	resp, err := http.Get(srv.URL + "/v1/updates/manifest/stable/update-darwin-arm64.json")
	if err != nil {
		t.Fatalf("anonymous GET: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous status = %d, want 401", resp.StatusCode)
	}

	// Pair a device to obtain a valid Bearer access token
	pairBody, _ := json.Marshal(map[string]any{
		"password":    "vault-pass-123",
		"device_name": "MacBook",
		"platform":    "darwin",
	})
	pairResp, err := http.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(pairBody))
	if err != nil {
		t.Fatalf("pair: %v", err)
	}
	var paired struct {
		AccessToken string `json:"access_token"`
	}
	_ = json.NewDecoder(pairResp.Body).Decode(&paired)
	pairResp.Body.Close()
	if paired.AccessToken == "" {
		t.Fatalf("expected access_token from pair, status=%d", pairResp.StatusCode)
	}

	authGet := func(path string) *http.Response {
		req, _ := http.NewRequest(http.MethodGet, srv.URL+path, nil)
		req.Header.Set("Authorization", "Bearer "+paired.AccessToken)
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		return r
	}

	// 2) Whitelist rejects arbitrary filenames / SSRF attempts
	bad := authGet("/v1/updates/manifest/stable/../../etc/passwd")
	bad.Body.Close()
	if bad.StatusCode != http.StatusNotFound && bad.StatusCode != http.StatusBadRequest {
		t.Fatalf("path traversal status = %d, want 400/404", bad.StatusCode)
	}
	bad2 := authGet("/v1/updates/manifest/stable/evil.json")
	bad2.Body.Close()
	if bad2.StatusCode != http.StatusBadRequest {
		t.Fatalf("disallowed manifest status = %d, want 400", bad2.StatusCode)
	}

	// 3) Manifest cache MISS -> HIT
	r1 := authGet("/v1/updates/manifest/stable/update-darwin-arm64.json")
	r1.Body.Close()
	if r1.StatusCode != http.StatusOK || r1.Header.Get("X-Yunshu-Cache") != "MISS" {
		t.Fatalf("first manifest: status=%d cache=%q", r1.StatusCode, r1.Header.Get("X-Yunshu-Cache"))
	}
	r2 := authGet("/v1/updates/manifest/stable/update-darwin-arm64.json")
	r2.Body.Close()
	if r2.StatusCode != http.StatusOK || r2.Header.Get("X-Yunshu-Cache") != "HIT" {
		t.Fatalf("second manifest: status=%d cache=%q", r2.StatusCode, r2.Header.Get("X-Yunshu-Cache"))
	}
	if upstreamManifestHits.Load() != 1 {
		t.Fatalf("expected 1 upstream manifest hit, got %d", upstreamManifestHits.Load())
	}

	// 4) Asset disk LRU cache (600B + 600B > 1000B -> evicts a.bin when b.bin arrives)
	a1 := authGet("/v1/updates/asset/v1.2.0/a.bin")
	a1.Body.Close()
	if a1.StatusCode != http.StatusOK || a1.Header.Get("X-Yunshu-Cache") != "MISS" {
		t.Fatalf("a.bin first: status=%d cache=%q", a1.StatusCode, a1.Header.Get("X-Yunshu-Cache"))
	}
	a2 := authGet("/v1/updates/asset/v1.2.0/a.bin")
	a2.Body.Close()
	if a2.StatusCode != http.StatusOK || a2.Header.Get("X-Yunshu-Cache") != "HIT" {
		t.Fatalf("a.bin second: status=%d cache=%q", a2.StatusCode, a2.Header.Get("X-Yunshu-Cache"))
	}

	now = now.Add(5 * time.Second)
	b1 := authGet("/v1/updates/asset/v1.2.0/b.bin")
	b1.Body.Close()
	if b1.StatusCode != http.StatusOK || b1.Header.Get("X-Yunshu-Cache") != "MISS" {
		t.Fatalf("b.bin first: status=%d cache=%q", b1.StatusCode, b1.Header.Get("X-Yunshu-Cache"))
	}
	if _, err := os.Stat(filepath.Join(cacheDir, "v1.2.0__a.bin")); !os.IsNotExist(err) {
		t.Fatal("expected LRU eviction of v1.2.0__a.bin after caching v1.2.0__b.bin")
	}
	if _, err := os.Stat(filepath.Join(cacheDir, "v1.2.0__b.bin")); err != nil {
		t.Fatalf("expected v1.2.0__b.bin to remain cached: %v", err)
	}
	if upstreamAssetHits.Load() != 2 {
		t.Fatalf("expected 2 upstream asset fetches total, got %d", upstreamAssetHits.Load())
	}
}
