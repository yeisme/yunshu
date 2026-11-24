package main

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"yunshu/server/internal/store"
)

func TestServerHealthzAndBearerEnforcement(t *testing.T) {
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	srv := NewServer(st, logger)
	ts := httptest.NewServer(srv.Handler)
	defer ts.Close()

	// /healthz responds 200 without auth.
	resp, err := http.Get(ts.URL + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected /healthz 200, got %d", resp.StatusCode)
	}

	// All protected endpoints reject missing Bearer token with 401.
	protected := []struct{ method, path string }{
		{http.MethodPost, "/v1/sync/push"},
		{http.MethodGet, "/v1/sync/pull"},
		{http.MethodGet, "/v1/sync/state"},
		{http.MethodPost, "/v1/auth/logout"},
		{http.MethodPost, "/v1/auth/password"},
		{http.MethodGet, "/v1/auth/sessions"},
		{http.MethodPost, "/v1/auth/sessions/revoke"},
	}
	for _, ep := range protected {
		req, _ := http.NewRequest(ep.method, ts.URL+ep.path, strings.NewReader(`{}`))
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", ep.method, ep.path, err)
		}
		_ = r.Body.Close()
		if r.StatusCode != http.StatusUnauthorized {
			t.Fatalf("%s %s without Bearer expected 401, got %d", ep.method, ep.path, r.StatusCode)
		}
	}
}

func TestServerFullFlowAndSecretFreeLogs(t *testing.T) {
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	srv := NewServer(st, logger)
	ts := httptest.NewServer(srv.Handler)
	defer ts.Close()

	secretPW := "orchard-granite-velvet-517!"
	secretPW2 := "horizon-amber-thistle-829!"
	secretWDK := "v1:aes256gcm:SECRET_WRAPPED_DATA_KEY_BLOB"
	secretCipher := "SECRET_ENCRYPTED_LEDGER_PAYLOAD_XYZ"

	post := func(path, bearer string, body any) *http.Response {
		t.Helper()
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest(http.MethodPost, ts.URL+path, bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("POST %s: %v", path, err)
		}
		return r
	}

	// 1. Register
	r1 := post("/v1/auth/register", "", map[string]any{
		"email":            "e2e@yunshu.app",
		"password":         secretPW,
		"wrapped_data_key": secretWDK,
	})
	if r1.StatusCode != http.StatusCreated {
		t.Fatalf("register expected 201, got %d", r1.StatusCode)
	}
	_ = r1.Body.Close()

	// 2. Login
	r2 := post("/v1/auth/login", "", map[string]any{
		"email":       "e2e@yunshu.app",
		"password":    secretPW,
		"device_name": "Mac mini",
	})
	if r2.StatusCode != http.StatusOK {
		t.Fatalf("login expected 200, got %d", r2.StatusCode)
	}
	var login struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
	}
	_ = json.NewDecoder(r2.Body).Decode(&login)
	_ = r2.Body.Close()

	// 3. Push
	r3 := post("/v1/sync/push", login.AccessToken, map[string]any{
		"idempotency_key": "e2e-push-20261124-0001",
		"changes": []map[string]any{{
			"entity_type":   "ledger_entry",
			"entity_id":     "led_e2e_1",
			"op":            "create",
			"base_revision": 0,
			"ciphertext":    secretCipher,
		}},
	})
	if r3.StatusCode != http.StatusOK {
		t.Fatalf("push expected 200, got %d", r3.StatusCode)
	}
	_ = r3.Body.Close()

	// 4. Oversized >1MB push -> 413
	hugeReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/sync/push", strings.NewReader(`{"idempotency_key":"huge-req-00001","changes":[{"ciphertext":"`+strings.Repeat("X", 1<<20+32)+`"}]}`))
	hugeReq.Header.Set("Authorization", "Bearer "+login.AccessToken)
	rHuge, err := http.DefaultClient.Do(hugeReq)
	if err != nil {
		t.Fatalf("huge push: %v", err)
	}
	_ = rHuge.Body.Close()
	if rHuge.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized push expected 413, got %d", rHuge.StatusCode)
	}

	// 5. Change password -> old token returns 401
	r4 := post("/v1/auth/password", login.AccessToken, map[string]any{
		"current_password": secretPW,
		"new_password":     secretPW2,
	})
	if r4.StatusCode != http.StatusOK {
		t.Fatalf("change password expected 200, got %d", r4.StatusCode)
	}
	_ = r4.Body.Close()

	reqState, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/sync/state", nil)
	reqState.Header.Set("Authorization", "Bearer "+login.AccessToken)
	r5, err := http.DefaultClient.Do(reqState)
	if err != nil {
		t.Fatalf("state after pw change: %v", err)
	}
	_ = r5.Body.Close()
	if r5.StatusCode != http.StatusUnauthorized {
		t.Fatalf("old token after pw change expected 401, got %d", r5.StatusCode)
	}

	// 6. Verify ZERO secrets leaked into logs.
	logs := logBuf.String()
	for _, s := range []string{secretPW, secretPW2, secretWDK, secretCipher, login.AccessToken, login.RefreshToken} {
		if strings.Contains(logs, s) {
			t.Fatalf("secret %q leaked into server logs!", s)
		}
	}
}
