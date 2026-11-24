package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
	"yunshu/server/internal/httpmw"
	"yunshu/server/internal/store"
)

const (
	testStrongPassword  = "maple-harbor-quartz-791!"
	testStrongPassword2 = "cobalt-lantern-spruce-482!"
	testWrappedDataKey  = "v1:aes256gcm:Y3J5cHRvLWRhdGEta2V5LWNpcGhlcnRleHQ="
	testWrappedDataKey2 = "v1:aes256gcm:cmV3cmFwcGVkLWRhdGEta2V5LWNpcGhlcnRleHQ="
)

func newTestAuthEnv(t *testing.T) (*store.Store, *Service, *Handler, *time.Time) {
	t.Helper()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	now := time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)
	st.SetClock(func() time.Time { return now })

	svc := NewService(st)
	h := NewHandler(svc)
	return st, svc, h, &now
}

func doJSONRequest(t *testing.T, handler http.Handler, method, target string, body any, bearer, remoteAddr string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, target, &buf)
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	if remoteAddr != "" {
		req.RemoteAddr = remoteAddr
	} else {
		req.RemoteAddr = "127.0.0.1:54321"
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

// Required Test #1: 注册 → 登录 → 拿 token
func TestRegisterLoginAndTokenIssuance(t *testing.T) {
	st, svc, h, _ := newTestAuthEnv(t)

	// Register with mixed-case email and E2E wrapped_data_key.
	regRec := doJSONRequest(t, http.HandlerFunc(h.HandleRegister), http.MethodPost, "/v1/auth/register", map[string]any{
		"email":            "  Owner@YunShu.APP ",
		"password":         testStrongPassword,
		"wrapped_data_key": testWrappedDataKey,
		"kdf_params":       map[string]any{"alg": "argon2id", "m": 65536, "t": 3, "p": 1, "salt": "c2FsdA=="},
	}, "", "")
	if regRec.Code != http.StatusCreated {
		t.Fatalf("register expected 201, got %d: %s", regRec.Code, regRec.Body.String())
	}

	var regResp RegisterResult
	if err := json.Unmarshal(regRec.Body.Bytes(), &regResp); err != nil {
		t.Fatalf("decode register response: %v", err)
	}
	if regResp.Email != "owner@yunshu.app" {
		t.Fatalf("expected lowercase normalized email, got %q", regResp.Email)
	}
	if regResp.WrappedDataKey != testWrappedDataKey {
		t.Fatalf("wrapped_data_key mismatch: got %q", regResp.WrappedDataKey)
	}

	// Verify bcrypt cost=12 in SQLite.
	var storedHash string
	if err := st.DB().QueryRow(`SELECT password_hash FROM app_user WHERE user_id = ?`, regResp.UserID).Scan(&storedHash); err != nil {
		t.Fatalf("query password_hash: %v", err)
	}
	cost, err := bcrypt.Cost([]byte(storedHash))
	if err != nil || cost != 12 {
		t.Fatalf("expected bcrypt cost=12, got cost=%d err=%v", cost, err)
	}

	// Login with uppercase email variant.
	loginRec := doJSONRequest(t, http.HandlerFunc(h.HandleLogin), http.MethodPost, "/v1/auth/login", map[string]any{
		"email":           "OWNER@YUNSHU.APP",
		"password":        testStrongPassword,
		"device_name":     "MacBook Air",
		"device_platform": "macos",
	}, "", "127.0.0.1:50001")
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login expected 200, got %d: %s", loginRec.Code, loginRec.Body.String())
	}

	var loginResp LoginResult
	if err := json.Unmarshal(loginRec.Body.Bytes(), &loginResp); err != nil {
		t.Fatalf("decode login response: %v", err)
	}
	if loginResp.AccessToken == "" || loginResp.RefreshToken == "" {
		t.Fatalf("expected non-empty access and refresh tokens")
	}
	if loginResp.ExpiresIn != 900 {
		t.Fatalf("expected expires_in=900 (15m), got %d", loginResp.ExpiresIn)
	}
	if loginResp.WrappedDataKey != testWrappedDataKey {
		t.Fatalf("login must return wrapped_data_key for E2E bootstrap, got %q", loginResp.WrappedDataKey)
	}

	// Verify DB stores ONLY sha256 hashes (never plaintext tokens).
	var dbAccessHash, dbRefreshHash string
	if err := st.DB().QueryRow(`SELECT access_token_hash, refresh_token_hash FROM session WHERE session_id = ?`, loginResp.SessionID).Scan(&dbAccessHash, &dbRefreshHash); err != nil {
		t.Fatalf("query session hashes: %v", err)
	}
	if dbAccessHash != store.SHA256String(loginResp.AccessToken) || dbAccessHash == loginResp.AccessToken {
		t.Fatalf("access_token must be stored strictly as sha256")
	}
	if dbRefreshHash != store.SHA256String(loginResp.RefreshToken) || dbRefreshHash == loginResp.RefreshToken {
		t.Fatalf("refresh_token must be stored strictly as sha256")
	}

	// Verify Bearer token authenticates successfully.
	principal, err := svc.AuthenticateAccessToken(context.Background(), loginResp.AccessToken)
	if err != nil {
		t.Fatalf("AuthenticateAccessToken failed: %v", err)
	}
	if principal.UserID != regResp.UserID || principal.SessionID != loginResp.SessionID {
		t.Fatalf("unexpected principal: %+v", principal)
	}
}

// Required Test #2: 错误密码 5 次 → 锁定
func TestLoginFiveFailuresLockoutEmailIP(t *testing.T) {
	_, svc, h, now := newTestAuthEnv(t)

	if _, err := svc.Register(context.Background(), RegisterInput{
		Email:          "locktest@yunshu.app",
		Password:       testStrongPassword,
		WrappedDataKey: testWrappedDataKey,
	}); err != nil {
		t.Fatalf("register: %v", err)
	}

	// Attempts 1..4 fail with 401.
	for i := 1; i <= 4; i++ {
		rec := doJSONRequest(t, http.HandlerFunc(h.HandleLogin), http.MethodPost, "/v1/auth/login", map[string]any{
			"email":    "locktest@yunshu.app",
			"password": "wrong-password-attempt-000",
		}, "", "127.0.0.1:41000")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d expected 401, got %d: %s", i, rec.Code, rec.Body.String())
		}
	}

	// Attempt 5 triggers 15-minute lockout (429 YUNSHU_AUTH_LOCKED).
	rec5 := doJSONRequest(t, http.HandlerFunc(h.HandleLogin), http.MethodPost, "/v1/auth/login", map[string]any{
		"email":    "locktest@yunshu.app",
		"password": "wrong-password-attempt-000",
	}, "", "127.0.0.1:41000")
	if rec5.Code != http.StatusTooManyRequests {
		t.Fatalf("attempt 5 expected 429 locked, got %d: %s", rec5.Code, rec5.Body.String())
	}
	if !strings.Contains(rec5.Body.String(), "YUNSHU_AUTH_LOCKED") {
		t.Fatalf("expected YUNSHU_AUTH_LOCKED code, got: %s", rec5.Body.String())
	}

	// Even the CORRECT password from the same IP is blocked while locked.
	rec6 := doJSONRequest(t, http.HandlerFunc(h.HandleLogin), http.MethodPost, "/v1/auth/login", map[string]any{
		"email":    "locktest@yunshu.app",
		"password": testStrongPassword,
	}, "", "127.0.0.1:41001") // same IP, different ephemeral port
	if rec6.Code != http.StatusTooManyRequests {
		t.Fatalf("correct password while locked expected 429, got %d: %s", rec6.Code, rec6.Body.String())
	}

	// A different client IP is NOT locked (lockout is scoped to email+IP).
	recOtherIP := doJSONRequest(t, http.HandlerFunc(h.HandleLogin), http.MethodPost, "/v1/auth/login", map[string]any{
		"email":    "locktest@yunshu.app",
		"password": testStrongPassword,
	}, "", "127.0.0.2:41002")
	if recOtherIP.Code != http.StatusOK {
		t.Fatalf("login from different IP expected 200, got %d: %s", recOtherIP.Code, recOtherIP.Body.String())
	}

	// Advance clock by 15 minutes + 1 second -> lockout expires and login succeeds.
	*now = now.Add(15*time.Minute + time.Second)
	recAfter := doJSONRequest(t, http.HandlerFunc(h.HandleLogin), http.MethodPost, "/v1/auth/login", map[string]any{
		"email":    "locktest@yunshu.app",
		"password": testStrongPassword,
	}, "", "127.0.0.1:41003")
	if recAfter.Code != http.StatusOK {
		t.Fatalf("login after 15m lockout expiry expected 200, got %d: %s", recAfter.Code, recAfter.Body.String())
	}
}

// Required Test #3: 弱密码 → 拒绝
func TestWeakPasswordRejected(t *testing.T) {
	_, _, h, _ := newTestAuthEnv(t)

	if n := WeakPasswordDictSize(); n < 10000 {
		t.Fatalf("expected weak password dictionary >= 10000 entries, got %d", n)
	}

	weakCases := []struct {
		name string
		pw   string
	}{
		{"too_short_9_chars", "Ab1!xYz9k"},
		{"top10k_1234567890", "1234567890"},
		{"top10k_password123", "password123"},
		{"top10k_qwertyuiop", "qwertyuiop"},
		{"top10k_chinese_pinyin", "woaini1314"},
		{"top10k_case_insensitive", "Password1234"},
		{"repeated_chars", "zzzzzzzzzzzz"},
		{"sequential_ascii", "abcdefghijkl"},
		{"contains_email_local", "my-alice2026-secret"},
		{"exceeds_bcrypt_72_bytes", strings.Repeat("aB3!", 20)},
	}

	for _, tc := range weakCases {
		t.Run(tc.name, func(t *testing.T) {
			rec := doJSONRequest(t, http.HandlerFunc(h.HandleRegister), http.MethodPost, "/v1/auth/register", map[string]any{
				"email":            "alice2026@yunshu.app",
				"password":         tc.pw,
				"wrapped_data_key": testWrappedDataKey,
			}, "", "")
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("weak password %q expected 400, got %d: %s", tc.pw, rec.Code, rec.Body.String())
			}
		})
	}
}

// Required Test #4: 邮箱重复 → 409
func TestDuplicateEmailReturns409(t *testing.T) {
	_, _, h, _ := newTestAuthEnv(t)

	rec1 := doJSONRequest(t, http.HandlerFunc(h.HandleRegister), http.MethodPost, "/v1/auth/register", map[string]any{
		"email":            "Alice@Example.com",
		"password":         testStrongPassword,
		"wrapped_data_key": testWrappedDataKey,
	}, "", "")
	if rec1.Code != http.StatusCreated {
		t.Fatalf("first register expected 201, got %d: %s", rec1.Code, rec1.Body.String())
	}

	rec2 := doJSONRequest(t, http.HandlerFunc(h.HandleRegister), http.MethodPost, "/v1/auth/register", map[string]any{
		"email":            "  alice@example.com  ",
		"password":         testStrongPassword2,
		"wrapped_data_key": testWrappedDataKey,
	}, "", "")
	if rec2.Code != http.StatusConflict {
		t.Fatalf("duplicate email expected 409, got %d: %s", rec2.Code, rec2.Body.String())
	}
	if !strings.Contains(rec2.Body.String(), "YUNSHU_EMAIL_EXISTS") {
		t.Fatalf("expected YUNSHU_EMAIL_EXISTS, got %s", rec2.Body.String())
	}
}

// Required Test #9: token 过期 → 401
func TestExpiredAccessTokenReturns401(t *testing.T) {
	_, svc, h, now := newTestAuthEnv(t)
	ctx := context.Background()

	if _, err := svc.Register(ctx, RegisterInput{
		Email:          "expire@yunshu.app",
		Password:       testStrongPassword,
		WrappedDataKey: testWrappedDataKey,
	}); err != nil {
		t.Fatalf("register: %v", err)
	}
	login, err := svc.Login(ctx, LoginInput{
		Email:      "expire@yunshu.app",
		Password:   testStrongPassword,
		DeviceName: "Mac mini",
		IPAddr:     "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("login: %v", err)
	}

	protected := httpmw.RequireBearer(svc)(http.HandlerFunc(h.HandleListSessions))

	// Valid at t + 14m59s.
	*now = now.Add(14*time.Minute + 59*time.Second)
	recOK := doJSONRequest(t, protected, http.MethodGet, "/v1/auth/sessions", nil, login.AccessToken, "")
	if recOK.Code != http.StatusOK {
		t.Fatalf("token before expiry expected 200, got %d: %s", recOK.Code, recOK.Body.String())
	}

	// Expired at t + 15m01s -> 401.
	*now = now.Add(2 * time.Second)
	recExp := doJSONRequest(t, protected, http.MethodGet, "/v1/auth/sessions", nil, login.AccessToken, "")
	if recExp.Code != http.StatusUnauthorized {
		t.Fatalf("expired token expected 401, got %d: %s", recExp.Code, recExp.Body.String())
	}
}

// Required Test #10: 撤销 session → 401
func TestRevokedSessionReturns401(t *testing.T) {
	_, svc, h, _ := newTestAuthEnv(t)
	ctx := context.Background()

	if _, err := svc.Register(ctx, RegisterInput{
		Email:          "revoke@yunshu.app",
		Password:       testStrongPassword,
		WrappedDataKey: testWrappedDataKey,
	}); err != nil {
		t.Fatalf("register: %v", err)
	}
	login, err := svc.Login(ctx, LoginInput{
		Email:      "revoke@yunshu.app",
		Password:   testStrongPassword,
		DeviceName: "MacBook Air",
		IPAddr:     "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("login: %v", err)
	}

	revokeHandler := httpmw.RequireBearer(svc)(http.HandlerFunc(h.HandleRevokeSession))
	recRev := doJSONRequest(t, revokeHandler, http.MethodPost, "/v1/auth/sessions/revoke", map[string]any{
		"session_id": login.SessionID,
		"reason":     "lost_device",
	}, login.AccessToken, "")
	if recRev.Code != http.StatusOK {
		t.Fatalf("revoke session expected 200, got %d: %s", recRev.Code, recRev.Body.String())
	}

	// Revoked access token -> 401.
	protected := httpmw.RequireBearer(svc)(http.HandlerFunc(h.HandleListSessions))
	rec401 := doJSONRequest(t, protected, http.MethodGet, "/v1/auth/sessions", nil, login.AccessToken, "")
	if rec401.Code != http.StatusUnauthorized {
		t.Fatalf("revoked session access token expected 401, got %d: %s", rec401.Code, rec401.Body.String())
	}

	// Revoked refresh token -> 401.
	recRef := doJSONRequest(t, http.HandlerFunc(h.HandleRefresh), http.MethodPost, "/v1/auth/refresh", map[string]any{
		"refresh_token": login.RefreshToken,
	}, "", "")
	if recRef.Code != http.StatusUnauthorized {
		t.Fatalf("revoked session refresh token expected 401, got %d: %s", recRef.Code, recRef.Body.String())
	}
}

// Required Test #11: 改密码 → 旧 session 全失效
func TestChangePasswordRevokesAllSessions(t *testing.T) {
	_, svc, h, _ := newTestAuthEnv(t)
	ctx := context.Background()

	if _, err := svc.Register(ctx, RegisterInput{
		Email:          "rotate@yunshu.app",
		Password:       testStrongPassword,
		WrappedDataKey: testWrappedDataKey,
	}); err != nil {
		t.Fatalf("register: %v", err)
	}

	// Two active devices: Mac mini and MacBook Air.
	miniLogin, err := svc.Login(ctx, LoginInput{
		Email: "rotate@yunshu.app", Password: testStrongPassword, DeviceName: "Mac mini", IPAddr: "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("mini login: %v", err)
	}
	airLogin, err := svc.Login(ctx, LoginInput{
		Email: "rotate@yunshu.app", Password: testStrongPassword, DeviceName: "MacBook Air", IPAddr: "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("air login: %v", err)
	}

	// Change password via Mac mini session with newly re-wrapped E2E data key.
	pwHandler := httpmw.RequireBearer(svc)(http.HandlerFunc(h.HandleChangePassword))
	recPW := doJSONRequest(t, pwHandler, http.MethodPost, "/v1/auth/password", map[string]any{
		"current_password": testStrongPassword,
		"new_password":     testStrongPassword2,
		"wrapped_data_key": testWrappedDataKey2,
	}, miniLogin.AccessToken, "")
	if recPW.Code != http.StatusOK {
		t.Fatalf("change password expected 200, got %d: %s", recPW.Code, recPW.Body.String())
	}
	var pwResp struct {
		OK              bool  `json:"ok"`
		RevokedSessions int64 `json:"revoked_sessions"`
	}
	if err := json.Unmarshal(recPW.Body.Bytes(), &pwResp); err != nil {
		t.Fatalf("decode password response: %v", err)
	}
	if !pwResp.OK || pwResp.RevokedSessions != 2 {
		t.Fatalf("expected 2 revoked sessions, got %+v", pwResp)
	}

	// Both Mac mini and MacBook Air old access tokens must return 401.
	protected := httpmw.RequireBearer(svc)(http.HandlerFunc(h.HandleListSessions))
	for _, tok := range []string{miniLogin.AccessToken, airLogin.AccessToken} {
		rec := doJSONRequest(t, protected, http.MethodGet, "/v1/auth/sessions", nil, tok, "")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("old access token after password change expected 401, got %d", rec.Code)
		}
	}
	// Both old refresh tokens must also fail with 401.
	for _, rtok := range []string{miniLogin.RefreshToken, airLogin.RefreshToken} {
		rec := doJSONRequest(t, http.HandlerFunc(h.HandleRefresh), http.MethodPost, "/v1/auth/refresh", map[string]any{
			"refresh_token": rtok,
		}, "", "")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("old refresh token after password change expected 401, got %d", rec.Code)
		}
	}

	// Old password can no longer log in; new password logs in and returns updated wrapped_data_key.
	if _, err := svc.Login(ctx, LoginInput{Email: "rotate@yunshu.app", Password: testStrongPassword, IPAddr: "127.0.0.1"}); err == nil {
		t.Fatalf("old password must fail after password change")
	}
	newLogin, err := svc.Login(ctx, LoginInput{Email: "rotate@yunshu.app", Password: testStrongPassword2, DeviceName: "Mac mini", IPAddr: "127.0.0.1"})
	if err != nil {
		t.Fatalf("login with new password failed: %v", err)
	}
	if newLogin.WrappedDataKey != testWrappedDataKey2 {
		t.Fatalf("expected updated wrapped_data_key, got %q", newLogin.WrappedDataKey)
	}
}

func TestRefreshTokenRotation(t *testing.T) {
	_, svc, _, now := newTestAuthEnv(t)
	ctx := context.Background()

	if _, err := svc.Register(ctx, RegisterInput{
		Email: "refresh@yunshu.app", Password: testStrongPassword, WrappedDataKey: testWrappedDataKey,
	}); err != nil {
		t.Fatalf("register: %v", err)
	}
	login, err := svc.Login(ctx, LoginInput{
		Email: "refresh@yunshu.app", Password: testStrongPassword, DeviceName: "Mac mini", IPAddr: "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("login: %v", err)
	}

	// Advance 20 minutes: access token expired, refresh token still valid (30d).
	*now = now.Add(20 * time.Minute)
	if _, err := svc.AuthenticateAccessToken(ctx, login.AccessToken); err == nil {
		t.Fatalf("expected expired access token")
	}

	rotated, err := svc.Refresh(ctx, login.RefreshToken, "127.0.0.1", "yunshu-test")
	if err != nil {
		t.Fatalf("refresh failed: %v", err)
	}
	if rotated.AccessToken == login.AccessToken || rotated.RefreshToken == login.RefreshToken {
		t.Fatalf("refresh must rotate both access and refresh tokens")
	}
	// Replaying old refresh token must fail.
	if _, err := svc.Refresh(ctx, login.RefreshToken, "127.0.0.1", "yunshu-test"); err == nil {
		t.Fatalf("replaying rotated refresh token must fail")
	}
	// New access token works immediately.
	if _, err := svc.AuthenticateAccessToken(ctx, rotated.AccessToken); err != nil {
		t.Fatalf("rotated access token should authenticate: %v", err)
	}
}

func TestEmailTokenLifecycle(t *testing.T) {
	st, svc, _, now := newTestAuthEnv(t)
	ctx := context.Background()

	reg, err := svc.Register(ctx, RegisterInput{
		Email: "verify@yunshu.app", Password: testStrongPassword, WrappedDataKey: testWrappedDataKey,
	})
	if err != nil {
		t.Fatalf("register: %v", err)
	}

	tokenID, plain, _, err := svc.IssueEmailToken(ctx, reg.UserID, "verify_email")
	if err != nil {
		t.Fatalf("IssueEmailToken: %v", err)
	}

	// Verify only sha256 hash is stored.
	var storedHash string
	if err := st.DB().QueryRow(`SELECT token_hash FROM email_token WHERE token_id = ?`, tokenID).Scan(&storedHash); err != nil {
		t.Fatalf("query email_token: %v", err)
	}
	if storedHash != store.SHA256String(plain) || storedHash == plain {
		t.Fatalf("email_token must store sha256 hash only")
	}

	uid, err := svc.ConsumeEmailToken(ctx, plain, "verify_email")
	if err != nil || uid != reg.UserID {
		t.Fatalf("ConsumeEmailToken failed: uid=%q err=%v", uid, err)
	}
	// Second consumption must fail.
	if _, err := svc.ConsumeEmailToken(ctx, plain, "verify_email"); err == nil {
		t.Fatalf("replaying consumed email token must fail")
	}

	// Expired token must fail.
	_, plain2, _, err := svc.IssueEmailToken(ctx, reg.UserID, "reset_password")
	if err != nil {
		t.Fatalf("IssueEmailToken 2: %v", err)
	}
	*now = now.Add(25 * time.Hour)
	if _, err := svc.ConsumeEmailToken(ctx, plain2, "reset_password"); err == nil {
		t.Fatalf("expired email token must fail")
	}

	if _, err := st.VerifyAuditChain(ctx); err != nil {
		t.Fatalf("VerifyAuditChain failed: %v", err)
	}
}
