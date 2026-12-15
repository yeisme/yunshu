package synchub

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestAutomationTokenCreateReturnsSecretExactlyOnce(t *testing.T) {
	hub := newTestHub(t)

	body, _ := json.Marshal(map[string]any{
		"label":  "KWGT 桌面",
		"scopes": []string{ScopeWidgetsRead},
	})
	res := hub.do(t, http.MethodPost, "/v1/automation/tokens", hub.accessToken, body, nil)
	if res.status != http.StatusCreated {
		t.Fatalf("create status = %d body=%s", res.status, res.body)
	}
	var created CreateAutomationTokenResponse
	if err := json.Unmarshal(res.body, &created); err != nil {
		t.Fatalf("decode create: %v (%s)", err, res.body)
	}
	if !strings.HasPrefix(created.Token, AutomationTokenPrefix) {
		t.Fatalf("token prefix = %q", created.Token)
	}
	if len(created.Token) != len(AutomationTokenPrefix)+43 {
		t.Fatalf("token length = %d (%q)", len(created.Token), created.Token)
	}
	if !strings.HasPrefix(created.TokenID, "atk_") {
		t.Fatalf("token_id = %q", created.TokenID)
	}
	if created.Status != "active" || created.Label != "KWGT 桌面" || created.ForceMasked {
		t.Fatalf("unexpected metadata: %+v", created)
	}
	if len(created.Scopes) != 1 || created.Scopes[0] != ScopeWidgetsRead {
		t.Fatalf("scopes = %v", created.Scopes)
	}
	if created.ExpiresAt == "" {
		t.Fatal("default ttl must set expires_at")
	}

	// The store keeps only the SHA-256 hash of the 43-char secret.
	raw := strings.TrimPrefix(created.Token, AutomationTokenPrefix)
	var byPlaintext, byHash int
	if err := hub.store.db.QueryRow(`SELECT COUNT(*) FROM automation_tokens WHERE token_hash = ?`, created.Token).Scan(&byPlaintext); err != nil {
		t.Fatal(err)
	}
	if byPlaintext != 0 {
		t.Fatal("plaintext token must not be stored")
	}
	if err := hub.store.db.QueryRow(`SELECT COUNT(*) FROM automation_tokens WHERE token_hash = ?`, HashToken(raw)).Scan(&byHash); err != nil {
		t.Fatal(err)
	}
	if byHash != 1 {
		t.Fatalf("hash rows = %d", byHash)
	}

	// The list endpoint never exposes plaintext or hashes.
	list := hub.do(t, http.MethodGet, "/v1/automation/tokens", hub.accessToken, nil, nil)
	if list.status != http.StatusOK {
		t.Fatalf("list status = %d", list.status)
	}
	var listing struct {
		Tokens []map[string]any `json:"tokens"`
	}
	if err := json.Unmarshal(list.body, &listing); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(listing.Tokens) != 1 {
		t.Fatalf("tokens = %d", len(listing.Tokens))
	}
	for _, key := range []string{"token", "token_hash", "hash"} {
		if _, ok := listing.Tokens[0][key]; ok {
			t.Fatalf("list leaked %q: %s", key, list.body)
		}
	}
	if strings.Contains(string(list.body), raw) || strings.Contains(string(list.body), HashToken(raw)) {
		t.Fatalf("list leaked secret material: %s", list.body)
	}
}

func TestAutomationTokenRevokeEndpoint(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "Revocable", Scopes: []string{ScopeWidgetsRead}})

	res := hub.do(t, http.MethodPost, "/v1/automation/tokens/"+token.TokenID+"/revoke", hub.accessToken, nil, nil)
	if res.status != http.StatusOK {
		t.Fatalf("revoke status = %d body=%s", res.status, res.body)
	}

	// The revoked token no longer authenticates.
	res = hub.do(t, http.MethodGet, "/v1/widgets/snapshot", token.Token, nil, nil)
	if res.status != http.StatusUnauthorized {
		t.Fatalf("revoked token status = %d", res.status)
	}

	// Re-revoking an already revoked token is a 404.
	res = hub.do(t, http.MethodPost, "/v1/automation/tokens/"+token.TokenID+"/revoke", hub.accessToken, nil, nil)
	if res.status != http.StatusNotFound || res.errCode(t) != CodeNotFound {
		t.Fatalf("double revoke = %d %s", res.status, res.body)
	}
}

func TestAutomationTokenActiveLimit(t *testing.T) {
	hub := newTestHub(t)
	for i := 0; i < automationTokenMaxActive; i++ {
		hub.createToken(t, CreateAutomationTokenRequest{Label: "Token", Scopes: []string{ScopeWidgetsRead}})
	}

	body, _ := json.Marshal(map[string]any{"label": "One too many", "scopes": []string{ScopeWidgetsRead}})
	res := hub.do(t, http.MethodPost, "/v1/automation/tokens", hub.accessToken, body, nil)
	if res.status != http.StatusConflict || res.errCode(t) != CodeConflict {
		t.Fatalf("21st token = %d %s", res.status, res.body)
	}

	// Revoking one frees a slot again.
	list, err := hub.store.ListAutomationTokens(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := hub.store.RevokeAutomationToken(context.Background(), list[0].TokenID); err != nil {
		t.Fatal(err)
	}
	res = hub.do(t, http.MethodPost, "/v1/automation/tokens", hub.accessToken, body, nil)
	if res.status != http.StatusCreated {
		t.Fatalf("token after revoke = %d %s", res.status, res.body)
	}
}

func TestAutomationTokenDefaultsAndValidation(t *testing.T) {
	hub := newTestHub(t)

	// Omitted scopes default to widgets:read for full device sessions.
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "Default scopes"})
	if len(token.Scopes) != 1 || token.Scopes[0] != ScopeWidgetsRead {
		t.Fatalf("default scopes = %v", token.Scopes)
	}
	// ttl_days 0 means "never expires".
	never := hub.createToken(t, CreateAutomationTokenRequest{Label: "Never", Scopes: []string{ScopeWidgetsRead}, TTLDays: revPtr(0)})
	if never.ExpiresAt != "" {
		t.Fatalf("ttl_days=0 expires_at = %q", never.ExpiresAt)
	}

	bad := []struct {
		name string
		body map[string]any
	}{
		{"empty label", map[string]any{"label": "   ", "scopes": []string{ScopeWidgetsRead}}},
		{"label too long", map[string]any{"label": strings.Repeat("a", 65), "scopes": []string{ScopeWidgetsRead}}},
		{"unknown scope", map[string]any{"label": "x", "scopes": []string{"sync:write"}}},
		{"duplicate scope", map[string]any{"label": "x", "scopes": []string{ScopeWidgetsRead, ScopeWidgetsRead}}},
		{"ttl too large", map[string]any{"label": "x", "scopes": []string{ScopeWidgetsRead}, "ttl_days": 366}},
		{"negative ttl", map[string]any{"label": "x", "scopes": []string{ScopeWidgetsRead}, "ttl_days": -1}},
		{"unknown field", map[string]any{"label": "x", "scopes": []string{ScopeWidgetsRead}, "surprise": 1}},
	}
	for _, tc := range bad {
		body, _ := json.Marshal(tc.body)
		res := hub.do(t, http.MethodPost, "/v1/automation/tokens", hub.accessToken, body, nil)
		if res.status != http.StatusBadRequest || res.errCode(t) != CodeInvalidArgument {
			t.Fatalf("%s = %d %s", tc.name, res.status, res.body)
		}
	}

	// Advancing the clock past the session TTL must not invalidate a
	// ttl_days=0 token (run last so the session stays valid above).
	hub.clock.Advance(400 * 24 * time.Hour)
	if _, err := hub.store.AuthenticateAutomationToken(context.Background(), never.Token, "127.0.0.1"); err != nil {
		t.Fatalf("never-expiring token failed after 400 days: %v", err)
	}
}

func TestAutomationTokenAuthenticateRejectsUnknownAndMalformed(t *testing.T) {
	hub := newTestHub(t)
	ctx := context.Background()

	for _, raw := range []string{"", "yst_", "not-a-token", "yst_short", "atk_0123456789abcdef"} {
		if _, err := hub.store.AuthenticateAutomationToken(ctx, raw, ""); !errors.Is(err, ErrAuthInvalid) {
			t.Fatalf("AuthenticateAutomationToken(%q) err = %v", raw, err)
		}
	}
	// A well-formed but unknown token is invalid too.
	bogus, err := RandomToken(32)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := hub.store.AuthenticateAutomationToken(ctx, AutomationTokenPrefix+bogus, ""); !errors.Is(err, ErrAuthInvalid) {
		t.Fatalf("unknown token err = %v", err)
	}
}

func TestAutomationTokenDeviceRevokeCascade(t *testing.T) {
	hub := newTestHub(t)
	ctx := context.Background()
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "Cascade", Scopes: []string{ScopeWidgetsRead}})

	if err := hub.store.RevokeDevice(ctx, hub.deviceID); err != nil {
		t.Fatalf("RevokeDevice: %v", err)
	}
	list, err := hub.store.ListAutomationTokens(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Status != "revoked" || list[0].RevokedAt == "" {
		t.Fatalf("cascade result = %+v", list)
	}
	if _, err := hub.store.AuthenticateAutomationToken(ctx, token.Token, ""); !errors.Is(err, ErrAuthInvalid) {
		t.Fatalf("cascade token err = %v", err)
	}
}

// TestAuthenticateRequestRejectsAutomation locks down the most critical
// isolation invariant: generic session authentication (and therefore
// rpcgateway and every /v1/sync/* endpoint) must never accept `yst_` tokens.
func TestAuthenticateRequestRejectsAutomation(t *testing.T) {
	hub := newTestHub(t)
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "Isolation", Scopes: []string{ScopeWidgetsRead, ScopeCaptureConfirm}})

	req, err := http.NewRequest(http.MethodGet, hub.server.URL+"/v1/sync/state", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token.Token)
	if _, err := hub.handler.AuthenticateRequest(req); !errors.Is(err, ErrAuthInvalid) {
		t.Fatalf("AuthenticateRequest(yst_) err = %v, want ErrAuthInvalid", err)
	}

	// Even if the token is smuggled through the session cookie path it must fail.
	req, _ = http.NewRequest(http.MethodGet, hub.server.URL+"/v1/sync/state", nil)
	req.AddCookie(&http.Cookie{Name: SessionCookieName, Value: token.Token})
	if _, err := hub.handler.AuthenticateRequest(req); !errors.Is(err, ErrAuthInvalid) {
		t.Fatalf("cookie AuthenticateRequest(yst_) err = %v", err)
	}
}

func TestAutomationTokenRejectedOnSessionEndpoints(t *testing.T) {
	hub := newTestHub(t)
	mountSnapshotProvider(hub, nil)
	token := hub.createToken(t, CreateAutomationTokenRequest{Label: "Scoped", Scopes: []string{ScopeWidgetsRead, ScopeCaptureConfirm}})

	cases := []struct {
		method string
		path   string
		body   []byte
	}{
		{http.MethodGet, "/v1/sync/state", nil},
		{http.MethodGet, "/v1/sync/pull?profile_id=default", nil},
		{http.MethodGet, "/v1/devices", nil},
		{http.MethodGet, "/v1/automation/tokens", nil},
		{http.MethodPost, "/v1/automation/tokens", []byte(`{"label":"x","scopes":["widgets:read"]}`)},
		{http.MethodPost, "/v1/sync/push", []byte(`{"profile_id":"default","envelopes":[]}`)},
	}
	for _, tc := range cases {
		res := hub.do(t, tc.method, tc.path, token.Token, tc.body, nil)
		if res.status != http.StatusUnauthorized || res.errCode(t) != CodeAuthInvalid {
			t.Fatalf("%s %s = %d %s", tc.method, tc.path, res.status, res.body)
		}
	}

	// The same token still works on its dedicated endpoint.
	res := hub.do(t, http.MethodGet, "/v1/widgets/snapshot", token.Token, nil, nil)
	if res.status != http.StatusOK {
		t.Fatalf("snapshot with token = %d %s", res.status, res.body)
	}
}
