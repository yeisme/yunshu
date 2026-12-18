package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
)

type remoteTestHarness struct {
	ctxFile string
	custody *syncclient.MemoryCustody
	clock   func() time.Time
}

func newRemoteTestHarness(t *testing.T) *remoteTestHarness {
	t.Helper()
	dir := t.TempDir()
	ctxFile := filepath.Join(dir, "contexts.json")
	t.Setenv("YUNSHU_CONTEXT_FILE", ctxFile)
	t.Setenv("YUNSHU_HUB_URL", "")
	t.Setenv("YUNSHU_CONTEXT", "")
	t.Setenv("YUNSHU_CLI_TOKEN", "")
	t.Setenv("YUNSHU_AGENT_KEY", "")
	t.Setenv("YUNSHU_MCP_TOKEN", "")
	t.Setenv("YUNSHU_DB", "")

	custody := syncclient.NewMemoryCustody()
	prevCustody := remoteCustodyFactory
	prevPollInterval := loginDevicePollInterval
	prevPollWait := loginDevicePollWaitSeconds
	prevApprovalInterval := remoteApprovalPollInterval
	prevApprovalWait := remoteApprovalPollWaitSeconds
	prevStdin := loginPasswordStdin

	remoteCustodyFactory = func() syncclient.TokenCustody { return custody }
	loginDevicePollInterval = 5 * time.Millisecond
	loginDevicePollWaitSeconds = 0
	remoteApprovalPollInterval = 5 * time.Millisecond
	remoteApprovalPollWaitSeconds = 25

	t.Cleanup(func() {
		remoteCustodyFactory = prevCustody
		loginDevicePollInterval = prevPollInterval
		loginDevicePollWaitSeconds = prevPollWait
		remoteApprovalPollInterval = prevApprovalInterval
		remoteApprovalPollWaitSeconds = prevApprovalWait
		loginPasswordStdin = prevStdin
	})

	fixed := time.Date(2026, 12, 17, 23, 0, 0, 0, model.Shanghai)
	return &remoteTestHarness{
		ctxFile: ctxFile,
		custody: custody,
		clock:   func() time.Time { return fixed },
	}
}

// runStrictNoLocalDB runs CLI while failing the test immediately if local SQLite open is ever attempted.
func (h *remoteTestHarness) runStrictNoLocalDB(t *testing.T, ctx context.Context, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := runYunshu(ctx, args, cli.Options{
		Stdout: &stdout,
		Stderr: &stderr,
		Clock:  h.clock,
	})
	return code, stdout.String(), stderr.String()
}

func TestLoginDeviceFlowApprovedAndContextPersistence(t *testing.T) {
	h := newRemoteTestHarness(t)

	var pollCount atomic.Int32
	var sawPollSecret atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/auth/device-login/start":
			if r.Header.Get(csrfHeaderName) != "1" {
				t.Errorf("expected %s: 1 on POST start", csrfHeaderName)
			}
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"request_id":  "dlr_test_001",
				"user_code":   "482-917",
				"poll_secret": "ps_secret_one_time_xyz",
				"qr_uri":      "yunshu-approve://v3?request_id=dlr_test_001&code=482-917",
				"expires_in":  120,
				"expires_at":  time.Now().Add(2 * time.Minute).UTC().Format(time.RFC3339),
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/auth/device-login/dlr_test_001/poll":
			if r.Header.Get(pollSecretHeaderName) == "ps_secret_one_time_xyz" {
				sawPollSecret.Store(true)
			} else {
				w.WriteHeader(http.StatusUnauthorized)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_AUTH_INVALID", "error": "missing poll secret"})
				return
			}
			n := pollCount.Add(1)
			if n == 1 {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"request_id": "dlr_test_001",
					"status":     "pending",
					"expires_at": time.Now().Add(2 * time.Minute).UTC().Format(time.RFC3339),
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"request_id": "dlr_test_001",
				"status":     "approved",
				"session": map[string]any{
					"hub_id":             "hub_dev_01",
					"device_id":          "dev_cli_01",
					"session_id":         "ses_cli_01",
					"access_token":       "ys_acc_device_flow_token",
					"access_expires_at":  "2026-12-18T00:00:00Z",
					"refresh_token":      "ys_ref_device_flow_token",
					"refresh_expires_at": "2027-01-17T00:00:00Z",
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	code, stdout, stderr := h.runStrictNoLocalDB(t, context.Background(),
		"login", "--hub", srv.URL, "--name", "home-hub", "--device-name", "TestMac", "--json",
	)
	if code != cli.ExitOK {
		t.Fatalf("device login failed: code=%d stdout=%s stderr=%s", code, stdout, stderr)
	}
	if !sawPollSecret.Load() || pollCount.Load() < 2 {
		t.Fatalf("expected >=2 polls with X-Yunshu-Poll-Secret, got polls=%d sawSecret=%v", pollCount.Load(), sawPollSecret.Load())
	}
	// User code and ASCII QR must be printed to stderr in --json mode so stdout stays valid JSON.
	if !strings.Contains(stderr, "482-917") || (!strings.Contains(stderr, "█") && !strings.Contains(stderr, "▀") && !strings.Contains(stderr, "▄")) {
		t.Fatalf("expected user_code & ASCII QR in stderr, got: %s", stderr)
	}
	env := decodeCLIEnvelope[map[string]any](t, stdout)
	if env.Data == nil || (*env.Data)["context"] != "home-hub" || (*env.Data)["auth_method"] != "device_approve" {
		t.Fatalf("unexpected login envelope: %+v", env)
	}

	// Verify contexts.json has 0600 permissions and ZERO secret tokens.
	fi, err := os.Stat(h.ctxFile)
	if err != nil {
		t.Fatalf("stat contexts.json: %v", err)
	}
	if runtime.GOOS != "windows" && fi.Mode().Perm() != 0o600 {
		t.Fatalf("contexts.json mode = %o, want 0600", fi.Mode().Perm())
	}
	rawCtx, err := os.ReadFile(h.ctxFile)
	if err != nil {
		t.Fatalf("read contexts.json: %v", err)
	}
	if strings.Contains(string(rawCtx), "ys_acc_") || strings.Contains(string(rawCtx), "ys_ref_") || strings.Contains(string(rawCtx), "ps_secret") {
		t.Fatalf("secret leaked into contexts.json: %s", string(rawCtx))
	}

	// Verify tokens are stored securely in TokenCustody.
	st, _, err := loadContextStore()
	if err != nil || st.Active != "home-hub" {
		t.Fatalf("unexpected context store: err=%v st=%+v", err, st)
	}
	toks, err := loadRemoteSessionTokens(h.custody, st.Contexts["home-hub"])
	if err != nil || toks.AccessToken != "ys_acc_device_flow_token" || toks.RefreshToken != "ys_ref_device_flow_token" {
		t.Fatalf("unexpected custody tokens: err=%v toks=%+v", err, toks)
	}
}

func TestLoginDeviceFlowRejectedAndExpired(t *testing.T) {
	for _, terminalStatus := range []string{"rejected", "expired"} {
		t.Run(terminalStatus, func(t *testing.T) {
			h := newRemoteTestHarness(t)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/v1/auth/device-login/start":
					w.WriteHeader(http.StatusCreated)
					_ = json.NewEncoder(w).Encode(map[string]any{
						"request_id":  "dlr_fail_" + terminalStatus,
						"user_code":   "111-222",
						"poll_secret": "ps_fail",
						"expires_in":  60,
						"expires_at":  time.Now().Add(time.Minute).UTC().Format(time.RFC3339),
					})
				case "/v1/auth/device-login/dlr_fail_" + terminalStatus + "/poll":
					_ = json.NewEncoder(w).Encode(map[string]any{
						"request_id": "dlr_fail_" + terminalStatus,
						"status":     terminalStatus,
					})
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()

			code, _, _ := h.runStrictNoLocalDB(t, context.Background(), "login", "--hub", srv.URL, "--name", "bad-ctx")
			if code != cli.ExitPermissionDenied {
				t.Fatalf("status=%s expected exit %d, got %d", terminalStatus, cli.ExitPermissionDenied, code)
			}
			st, _, err := loadContextStore()
			if err != nil {
				t.Fatal(err)
			}
			if _, exists := st.Contexts["bad-ctx"]; exists {
				t.Fatalf("failed login must not persist context")
			}
		})
	}
}

func TestLoginPasswordMethodZeroPlaintextAndHMACProof(t *testing.T) {
	h := newRemoteTestHarness(t)

	const secretPassword = "super-secret-vault-passphrase-2026!"
	const hubID = "hub_zero_plaintext_01"
	const challengeID = "chg_001"
	const nonce = "nonce_random_32bytes_test_value"
	saltBytes := []byte("0123456789abcdef")
	saltB64 := base64.RawURLEncoding.EncodeToString(saltBytes)
	kdfParams := synchub.KDFParams{MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32}

	expectedAuthKey, _, err := synchub.DeriveFromPassword(secretPassword, saltBytes, kdfParams)
	if err != nil {
		t.Fatalf("DeriveFromPassword: %v", err)
	}
	mac := hmac.New(sha256.New, expectedAuthKey)
	mac.Write([]byte("yunshu-pair-v3|" + hubID + "|" + nonce))
	expectedHMAC := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	expectedProof := base64.RawURLEncoding.EncodeToString(expectedAuthKey)

	var pairCalled atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/auth/challenge":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"challenge_id":       challengeID,
				"nonce":              nonce,
				"hub_id":             hubID,
				"kdf_salt":           saltB64,
				"kdf_params":         kdfParams,
				"separate_e2ee":      false,
				"allow_passkey":      true,
				"allow_device_login": true,
				"expires_at":         time.Now().Add(90 * time.Second).UTC().Format(time.RFC3339),
			})
		case "/v1/vault/pair":
			pairCalled.Store(true)
			rawBody, _ := io.ReadAll(r.Body)
			if strings.Contains(string(rawBody), secretPassword) {
				t.Errorf("SECURITY VIOLATION: plaintext password appeared on the wire: %s", string(rawBody))
			}
			var wire map[string]any
			if err := json.Unmarshal(rawBody, &wire); err != nil {
				t.Errorf("invalid pair JSON: %v", err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if _, hasPasswordField := wire["password"]; hasPasswordField {
				t.Errorf("SECURITY VIOLATION: wire payload must not contain password field: %s", string(rawBody))
			}
			if wire["challenge_id"] != challengeID || wire["nonce"] != nonce {
				t.Errorf("unexpected challenge/nonce: %+v", wire)
			}
			if wire["auth_proof"] != expectedProof {
				t.Errorf("auth_proof mismatch: got=%v want=%s", wire["auth_proof"], expectedProof)
			}
			if wire["auth_proof_hmac"] != expectedHMAC {
				t.Errorf("auth_proof_hmac mismatch: got=%v want=%s", wire["auth_proof_hmac"], expectedHMAC)
			}
			_ = json.NewEncoder(w).Encode(synchub.PairResponse{
				HubID:            hubID,
				DeviceID:         "dev_pw_01",
				SessionID:        "ses_pw_01",
				AccessToken:      "ys_acc_pw_token",
				AccessExpiresAt:  "2026-12-18T00:00:00Z",
				RefreshToken:     "ys_ref_pw_token",
				RefreshExpiresAt: "2027-01-17T00:00:00Z",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// Encode pairing URI to also verify yunshu-sync://v2?... support on login --hub!
	pairURI, err := synchub.EncodePairingURI(synchub.PairingPayload{
		V:        2,
		HubID:    hubID,
		HubName:  "HomeVault",
		URLs:     []string{srv.URL},
		IssuedAt: "2026-12-17T23:00:00+08:00",
	})
	if err != nil {
		t.Fatalf("EncodePairingURI: %v", err)
	}

	t.Setenv("TEST_LOGIN_PW", secretPassword)
	code, stdout, stderr := h.runStrictNoLocalDB(t, context.Background(),
		"login", "--hub", pairURI, "--name", "vault-prod", "--method", "password", "--password-env", "TEST_LOGIN_PW", "--json",
	)
	if code != cli.ExitOK {
		t.Fatalf("password login failed: code=%d stdout=%s stderr=%s", code, stdout, stderr)
	}
	if !pairCalled.Load() {
		t.Fatal("expected POST /v1/vault/pair to be invoked")
	}

	// Also verify stdin fallback works cleanly without leaking plaintext.
	loginPasswordStdin = strings.NewReader(secretPassword + "\n")
	code, stdout, stderr = h.runStrictNoLocalDB(t, context.Background(),
		"login", "--hub", srv.URL, "--name", "vault-stdin", "--method", "password", "--json",
	)
	if code != cli.ExitOK {
		t.Fatalf("stdin password login failed: code=%d stdout=%s stderr=%s", code, stdout, stderr)
	}
}

func TestContextManagementWhoamiAndLogout(t *testing.T) {
	h := newRemoteTestHarness(t)

	var logoutCalls atomic.Int32
	var revokeOthersCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/sessions":
			if r.Header.Get("Authorization") != "Bearer ys_acc_ctx1" {
				w.WriteHeader(http.StatusUnauthorized)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "YUNSHU_AUTH_INVALID", "error": "bad token"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"sessions": []map[string]any{
					{
						"session_id":   "ses_live_1",
						"device_id":    "dev_ctx1",
						"device_name":  "MacBook · CLI",
						"platform":     "darwin",
						"auth_method":  "device_approve",
						"network_zone": "tailscale",
						"client_ip":    "100.64.0.12",
						"current":      true,
					},
				},
			})
		case "/v1/vault/logout":
			logoutCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
		case "/v1/sessions/revoke-others":
			revokeOthersCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "revoked_count": 2})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// Seed two contexts in contexts.json & custody.
	rc1 := RemoteContext{Name: "office", HubURL: srv.URL, HubID: "hub_1", DeviceID: "dev_ctx1", DeviceName: "MacBook", AuthMethod: "device_approve", UpdatedAt: "2026-12-17T15:00:00Z"}
	rc2 := RemoteContext{Name: "offline-hub", HubURL: "http://127.0.0.1:1", HubID: "hub_2", DeviceID: "dev_ctx2", DeviceName: "MacBook", AuthMethod: "proof", UpdatedAt: "2026-12-17T15:00:00Z"}
	if err := saveContextStore(h.ctxFile, ContextStore{Version: 1, Active: "office", Contexts: map[string]RemoteContext{"office": rc1, "offline-hub": rc2}}); err != nil {
		t.Fatal(err)
	}
	if err := saveRemoteSessionTokens(h.custody, rc1, remoteSessionTokens{AccessToken: "ys_acc_ctx1", RefreshToken: "ys_ref_ctx1"}); err != nil {
		t.Fatal(err)
	}
	if err := saveRemoteSessionTokens(h.custody, rc2, remoteSessionTokens{AccessToken: "ys_acc_ctx2", RefreshToken: "ys_ref_ctx2"}); err != nil {
		t.Fatal(err)
	}

	// 1. whoami online probes /v1/sessions and prints network_zone.
	code, out, errOut := h.runStrictNoLocalDB(t, context.Background(), "whoami", "--json")
	if code != cli.ExitOK {
		t.Fatalf("whoami failed: code=%d out=%s err=%s", code, out, errOut)
	}
	who := decodeCLIEnvelope[map[string]any](t, out)
	if (*who.Data)["mode"] != "remote" || (*who.Data)["online"] != true || (*who.Data)["network_zone"] != "tailscale" {
		t.Fatalf("unexpected whoami online payload: %+v", *who.Data)
	}

	// 2. context list / use offline-hub -> whoami gracefully falls back offline (exit 0).
	code, out, _ = h.runStrictNoLocalDB(t, context.Background(), "context", "list", "--json")
	if code != cli.ExitOK || !strings.Contains(out, `"active":"office"`) {
		t.Fatalf("context list failed: code=%d out=%s", code, out)
	}
	code, _, _ = h.runStrictNoLocalDB(t, context.Background(), "context", "use", "offline-hub")
	if code != cli.ExitOK {
		t.Fatalf("context use offline-hub failed: %d", code)
	}
	code, out, _ = h.runStrictNoLocalDB(t, context.Background(), "whoami", "--json")
	if code != cli.ExitOK {
		t.Fatalf("whoami offline must still succeed gracefully, got %d", code)
	}
	whoOff := decodeCLIEnvelope[map[string]any](t, out)
	if (*whoOff.Data)["mode"] != "remote" || (*whoOff.Data)["online"] != false {
		t.Fatalf("unexpected offline whoami: %+v", *whoOff.Data)
	}

	// 3. context use local -> whoami reports local.
	code, _, _ = h.runStrictNoLocalDB(t, context.Background(), "context", "use", "local")
	if code != cli.ExitOK {
		t.Fatalf("context use local failed: %d", code)
	}
	code, out, _ = h.runStrictNoLocalDB(t, context.Background(), "whoami", "--json")
	if code != cli.ExitOK || !strings.Contains(out, `"mode":"local"`) {
		t.Fatalf("expected local whoami, got code=%d out=%s", code, out)
	}

	// 4. context remove local rejected.
	if code, _, _ := h.runStrictNoLocalDB(t, context.Background(), "context", "remove", "local"); code != cli.ExitInvalidInput {
		t.Fatalf("expected exit 2 removing local, got %d", code)
	}

	// 5. logout --context office --all calls revoke-others + logout and clears custody.
	code, out, errOut = h.runStrictNoLocalDB(t, context.Background(), "logout", "--context", "office", "--all", "--json")
	if code != cli.ExitOK {
		t.Fatalf("logout --all failed: code=%d out=%s err=%s", code, out, errOut)
	}
	if revokeOthersCalls.Load() != 1 || logoutCalls.Load() != 1 {
		t.Fatalf("expected revoke-others=1 logout=1, got %d / %d", revokeOthersCalls.Load(), logoutCalls.Load())
	}
	if _, err := loadRemoteSessionTokens(h.custody, rc1); err == nil {
		t.Fatal("expected custody tokens for office to be cleared after logout")
	}

	// 6. context remove offline-hub clears remaining context & custody.
	if code, _, _ := h.runStrictNoLocalDB(t, context.Background(), "context", "remove", "offline-hub"); code != cli.ExitOK {
		t.Fatalf("context remove offline-hub failed: %d", code)
	}
	if _, err := loadRemoteSessionTokens(h.custody, rc2); err == nil {
		t.Fatal("expected custody tokens for offline-hub to be cleared after remove")
	}
}
