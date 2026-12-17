package rpcgateway

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/desktop"
	"yunshu/internal/importsvc"
	"yunshu/internal/store"
	"yunshu/internal/synchub"
	"yunshu/internal/testfixture"
)

type testProvider struct {
	st       *store.Store
	importer *importsvc.Importer
	desktop  *desktop.Service
	clock    func() time.Time
	dir      string
	dbPath   string
}

func newTestProvider(t *testing.T) *testProvider {
	t.Helper()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "yunshu.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Seed(testfixture.Ledger().SeedData()); err != nil {
		t.Fatal(err)
	}
	at := testfixture.LedgerAsOf()
	p := &testProvider{
		st:       st,
		importer: importsvc.NewImporter(st),
		clock:    func() time.Time { return at },
		dir:      dir,
		dbPath:   dbPath,
	}
	p.desktop = desktop.New(p, desktop.WithAgentVaultDir(func() (string, error) {
		return filepath.Join(dir, "vault"), nil
	}))
	return p
}

func (p *testProvider) Clock() func() time.Time         { return p.clock }
func (p *testProvider) Store() (*store.Store, error)    { return p.st, nil }
func (p *testProvider) Importer() *importsvc.Importer   { return p.importer }
func (p *testProvider) Desktop() *desktop.Service       { return p.desktop }
func (p *testProvider) Dataset() string                 { return desktop.DatasetReal }
func (p *testProvider) ProfilesDir() string             { return filepath.Join(p.dir, "profiles") }
func (p *testProvider) DefaultDBPath() string           { return p.dbPath }
func (p *testProvider) AgentVaultDir() string           { return filepath.Join(p.dir, "vault") }
func (p *testProvider) WorkspaceDescription() string    { return "test-ledger" }
func (p *testProvider) IsolatedDB() bool                { return false }
func (p *testProvider) ValidateDBPath(string) error     { return nil }
func (p *testProvider) SwitchStore(dbPath string) error { return nil }
func (p *testProvider) Workspace() (desktop.WorkspaceStatus, error) {
	return desktop.WorkspaceStatus{Dataset: desktop.DatasetReal}, nil
}

func TestAuthenticatedGatewayAndShortcuts(t *testing.T) {
	prov := newTestProvider(t)
	distDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(distDir, "index.html"), []byte("<!doctype html><html>yunshu-pwa</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(distDir, "manifest.webmanifest"), []byte(`{"name":"Yunshu"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(distDir, "sw.js"), []byte("self.addEventListener('fetch',()=>{});"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(distDir, "fonts"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(distDir, "fonts", "inter.woff2"), []byte("woff2-bytes"), 0o644); err != nil {
		t.Fatal(err)
	}

	hubDir := t.TempDir()
	mgr, err := synchub.NewManager(synchub.HostConfig{
		DataDir:    hubDir,
		ListenAddr: "127.0.0.1:0",
		WebEnabled: true,
	}, prov.clock, synchub.WithManagerStoreOptions(synchub.WithKDFParams(synchub.KDFParams{
		MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32,
	})))
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Stop(context.Background())

	password := "pwa-vault-pass"
	if _, err := mgr.SetPassword(context.Background(), password, false); err != nil {
		t.Fatal(err)
	}

	st, _ := prov.Store()
	qcFn, err := NewShortcutsQuickCaptureHandler(st, prov.clock)
	if err != nil {
		t.Fatal(err)
	}
	mgr.AttachShortcutsQuickCapture(qcFn)

	gw, err := New(prov, GatewayOptions{
		DistDir:           distDir,
		RequireAuth:       true,
		AuthFunc:          mgr.HubHandler().AuthenticateRequest,
		AllowReset:        false,
		AllowedOrigins:    []string{"https://app.example.com"},
		Events:            mgr.Broker(),
		KeepAliveInterval: 50 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	mgr.AttachGateway(gw)

	srv := httptest.NewServer(mgr.Handler())
	defer srv.Close()
	client := srv.Client()

	// 1. Negative: unauthenticated /api/rpc/* -> 401
	unauthResp, err := client.Post(srv.URL+"/api/rpc/Ledger/Today", "application/json", strings.NewReader(`[]`))
	if err != nil {
		t.Fatal(err)
	}
	unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated /api/rpc/Ledger/Today = %d, want 401", unauthResp.StatusCode)
	}

	// 2. Negative: /api/reset -> 404
	resetResp, err := client.Post(srv.URL+"/api/reset", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	resetResp.Body.Close()
	if resetResp.StatusCode != http.StatusNotFound {
		t.Fatalf("/api/reset in prod mode = %d, want 404", resetResp.StatusCode)
	}

	// 3a. Negative: default-deny legacy plaintext password pairing returns 403.
	legacyBody, _ := json.Marshal(synchub.PairRequest{
		Password:   password,
		DeviceName: "Legacy Safari PWA",
		Platform:   "web",
		SetCookie:  true,
	})
	legacyResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(legacyBody))
	if err != nil {
		t.Fatal(err)
	}
	legacyResp.Body.Close()
	if legacyResp.StatusCode != http.StatusForbidden {
		t.Fatalf("legacy plaintext pair = %d, want 403", legacyResp.StatusCode)
	}

	// 3b. Pair via zero-plaintext challenge-response with set_cookie=true (web_enabled=true)
	chgResp, err := client.Post(srv.URL+"/v1/auth/challenge", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	var chg synchub.AuthChallengeResponse
	if err := json.NewDecoder(chgResp.Body).Decode(&chg); err != nil {
		chgResp.Body.Close()
		t.Fatal(err)
	}
	chgResp.Body.Close()
	if chgResp.StatusCode != http.StatusOK || chg.ChallengeID == "" || chg.Nonce == "" {
		t.Fatalf("challenge failed: %d %+v", chgResp.StatusCode, chg)
	}
	saltBytes, err := base64.RawURLEncoding.DecodeString(chg.KDFSalt)
	if err != nil {
		t.Fatal(err)
	}
	authKey, _, err := synchub.DeriveFromPassword(password, saltBytes, chg.KDFParams)
	if err != nil {
		t.Fatal(err)
	}
	proofHMAC, err := synchub.ComputePairV3HMAC(authKey, chg.HubID, chg.Nonce)
	if err != nil {
		t.Fatal(err)
	}
	pairBody, _ := json.Marshal(synchub.PairRequestV3{
		AuthProof:     base64.RawURLEncoding.EncodeToString(authKey),
		AuthProofHMAC: base64.RawURLEncoding.EncodeToString(proofHMAC),
		ChallengeID:   chg.ChallengeID,
		Nonce:         chg.Nonce,
		DeviceName:    "Safari PWA",
		Platform:      "web",
		SetCookie:     true,
	})
	pairResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(pairBody))
	if err != nil {
		t.Fatal(err)
	}
	var paired synchub.PairResponse
	_ = json.NewDecoder(pairResp.Body).Decode(&paired)
	cookies := pairResp.Cookies()
	pairResp.Body.Close()
	if pairResp.StatusCode != http.StatusOK || len(cookies) == 0 {
		t.Fatalf("pair failed: %d cookies=%d", pairResp.StatusCode, len(cookies))
	}
	var sessionCookie *http.Cookie
	for _, c := range cookies {
		if c.Name == synchub.SessionCookieName {
			sessionCookie = c
		}
	}
	if sessionCookie == nil || !sessionCookie.HttpOnly || sessionCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("expected HttpOnly SameSite=Lax session cookie, got %+v", sessionCookie)
	}

	// 4. Positive: Bearer auth -> /api/rpc/Ledger/Today
	reqBearer, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/rpc/Ledger/Today", strings.NewReader(`[]`))
	reqBearer.Header.Set("Authorization", "Bearer "+paired.AccessToken)
	reqBearer.Header.Set("Origin", "https://app.example.com")
	resBearer, err := client.Do(reqBearer)
	if err != nil {
		t.Fatal(err)
	}
	resBearer.Body.Close()
	if resBearer.StatusCode != http.StatusOK || resBearer.Header.Get("Access-Control-Allow-Origin") != "https://app.example.com" {
		t.Fatalf("bearer RPC = %d CORS=%q", resBearer.StatusCode, resBearer.Header.Get("Access-Control-Allow-Origin"))
	}

	// 5. Negative: Cookie auth WITHOUT X-Yunshu-CSRF: 1 -> 403
	reqNoCSRF, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/rpc/Ledger/Today", strings.NewReader(`[]`))
	reqNoCSRF.AddCookie(sessionCookie)
	resNoCSRF, err := client.Do(reqNoCSRF)
	if err != nil {
		t.Fatal(err)
	}
	resNoCSRF.Body.Close()
	if resNoCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("cookie without CSRF = %d, want 403", resNoCSRF.StatusCode)
	}

	// 6. Positive: Cookie auth WITH X-Yunshu-CSRF: 1 -> 200
	reqCSRF, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/rpc/Ledger/Today", strings.NewReader(`[]`))
	reqCSRF.AddCookie(sessionCookie)
	reqCSRF.Header.Set(synchub.CSRFHeaderName, "1")
	resCSRF, err := client.Do(reqCSRF)
	if err != nil {
		t.Fatal(err)
	}
	resCSRF.Body.Close()
	if resCSRF.StatusCode != http.StatusOK {
		t.Fatalf("cookie with CSRF = %d, want 200", resCSRF.StatusCode)
	}

	// 7. Authenticated /api/events SSE + Shortcuts quick capture broadcast
	sseCtx, cancelSSE := context.WithCancel(context.Background())
	defer cancelSSE()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+"/api/events", nil)
	sseReq.AddCookie(sessionCookie)
	sseResp, err := client.Do(sseReq)
	if err != nil {
		t.Fatal(err)
	}
	defer sseResp.Body.Close()
	if sseResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/events = %d", sseResp.StatusCode)
	}
	evLines := make(chan string, 8)
	go func() {
		sc := bufio.NewScanner(sseResp.Body)
		for sc.Scan() {
			l := sc.Text()
			if strings.HasPrefix(l, "event:") {
				evLines <- l
			}
		}
	}()

	qcReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/shortcuts/quick-capture", strings.NewReader(`{"text":"瑞幸 18.5 咖啡","idempotency_key":"sc_gw_1"}`))
	qcReq.Header.Set("Authorization", "Bearer "+paired.AccessToken)
	qcReq.Header.Set("Content-Type", "application/json")
	qcResp, err := client.Do(qcReq)
	if err != nil {
		t.Fatal(err)
	}
	var qcOut synchub.ShortcutsQuickCaptureResponse
	_ = json.NewDecoder(qcResp.Body).Decode(&qcOut)
	qcResp.Body.Close()
	if qcResp.StatusCode != http.StatusOK || qcOut.Status != "pending" || qcOut.AmountMinor != 1850 || qcOut.EntryID == "" {
		t.Fatalf("Shortcuts quick capture = %d %+v", qcResp.StatusCode, qcOut)
	}

	gotWSChanged := false
	timeout := time.After(2 * time.Second)
	for !gotWSChanged {
		select {
		case l := <-evLines:
			if strings.Contains(l, "event: workspace_changed") {
				gotWSChanged = true
			}
		case <-timeout:
			t.Fatal("timed out waiting for /api/events workspace_changed")
		}
	}

	// 8. Static SPA serving headers
	for _, tc := range []struct {
		path   string
		wantCT string
	}{
		{"/manifest.webmanifest", "application/manifest+json"},
		{"/sw.js", "application/javascript"},
		{"/fonts/inter.woff2", "font/woff2"},
		{"/some/spa/route", "text/html"},
	} {
		r, err := client.Get(srv.URL + tc.path)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.ReadAll(r.Body)
		r.Body.Close()
		if r.StatusCode != http.StatusOK || !strings.Contains(r.Header.Get("Content-Type"), tc.wantCT) {
			t.Fatalf("GET %s = %d CT=%q, want CT containing %q", tc.path, r.StatusCode, r.Header.Get("Content-Type"), tc.wantCT)
		}
	}

	// 9. Negative: Revoke device -> gateway returns 401 YUNSHU_DEVICE_REVOKED
	if err := mgr.RevokeDevice(context.Background(), paired.DeviceID); err != nil {
		t.Fatal(err)
	}
	revReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/rpc/Ledger/Today", strings.NewReader(`[]`))
	revReq.Header.Set("Authorization", "Bearer "+paired.AccessToken)
	revRes, err := client.Do(revReq)
	if err != nil {
		t.Fatal(err)
	}
	revBody, _ := io.ReadAll(revRes.Body)
	revRes.Body.Close()
	if revRes.StatusCode != http.StatusUnauthorized || !strings.Contains(string(revBody), synchub.CodeDeviceRevoked) {
		t.Fatalf("revoked gateway RPC = %d %s", revRes.StatusCode, string(revBody))
	}
}
