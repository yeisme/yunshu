package httpmw

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Required Test #12: 请求体超限 → 413
func TestBodyLimitExceeding1MBReturns413(t *testing.T) {
	handler := BodyLimit(MaxRequestBodyBytes)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var dst map[string]any
		if err := DecodeJSON(w, r, &dst); err != nil {
			if err == ErrBodyTooLarge {
				WriteError(w, r, http.StatusRequestEntityTooLarge, "YUNSHU_PAYLOAD_TOO_LARGE", "too large", false)
				return
			}
			WriteError(w, r, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error(), false)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}))

	oversized := `{"payload":"` + strings.Repeat("A", int(MaxRequestBodyBytes)+64) + `"}`

	// Case 1: Known Content-Length > 1 MiB.
	req1 := httptest.NewRequest(http.MethodPost, "/v1/sync/push", strings.NewReader(oversized))
	rec1 := httptest.NewRecorder()
	handler.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("known Content-Length > 1MB expected 413, got %d: %s", rec1.Code, rec1.Body.String())
	}

	// Case 2: Chunked/streaming request with Content-Length = -1 > 1 MiB.
	req2 := httptest.NewRequest(http.MethodPost, "/v1/sync/push", io.NopCloser(strings.NewReader(oversized)))
	req2.ContentLength = -1
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("streaming body > 1MB expected 413, got %d: %s", rec2.Code, rec2.Body.String())
	}

	// Case 3: Valid body under 1 MiB succeeds.
	req3 := httptest.NewRequest(http.MethodPost, "/v1/sync/push", strings.NewReader(`{"ok":true}`))
	rec3 := httptest.NewRecorder()
	handler.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("body under 1MB expected 200, got %d", rec3.Code)
	}
}

func TestRateLimit60PerMinutePerUser(t *testing.T) {
	now := time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC)
	rl := NewRateLimiter(DefaultRateLimitPerMinute, time.Minute, func() time.Time { return now })

	handler := rl.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}))

	makeReq := func(userID string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/v1/sync/state", nil)
		req = req.WithContext(WithPrincipal(req.Context(), Principal{UserID: userID}))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	for i := 1; i <= 60; i++ {
		if rec := makeReq("usr_a"); rec.Code != http.StatusOK {
			t.Fatalf("request %d/60 expected 200, got %d", i, rec.Code)
		}
	}
	// 61st request for usr_a must be rate-limited with 429.
	if rec := makeReq("usr_a"); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("request 61/60 expected 429, got %d: %s", rec.Code, rec.Body.String())
	}
	// Different user usr_b has an independent quota.
	if rec := makeReq("usr_b"); rec.Code != http.StatusOK {
		t.Fatalf("usr_b expected 200, got %d", rec.Code)
	}
	// Advancing clock beyond 1 minute restores usr_a's quota.
	now = now.Add(61 * time.Second)
	if rec := makeReq("usr_a"); rec.Code != http.StatusOK {
		t.Fatalf("usr_a after window reset expected 200, got %d", rec.Code)
	}
}

func TestValidateLoopbackAddr(t *testing.T) {
	valid := []string{"127.0.0.1:8787", "127.0.0.1:0", "[::1]:8787", "localhost:8787"}
	for _, addr := range valid {
		if err := ValidateLoopbackAddr(addr); err != nil {
			t.Fatalf("expected loopback addr %q to be allowed, got: %v", addr, err)
		}
	}
	invalid := []string{"0.0.0.0:8787", ":8787", "192.168.1.5:8787", "10.0.0.1:8787", "[::]:8787", "example.com:8787"}
	for _, addr := range invalid {
		if err := ValidateLoopbackAddr(addr); err == nil {
			t.Fatalf("expected non-loopback addr %q to be rejected", addr)
		}
	}
}

type staticAuth struct{ p Principal }

func (s staticAuth) AuthenticateAccessToken(_ context.Context, raw string) (Principal, error) {
	if raw == "secret-bearer-token-999" {
		return s.p, nil
	}
	return Principal{}, io.EOF
}

func TestRequestLoggerRedactsSecrets(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))

	inner := RequireBearer(staticAuth{p: Principal{UserID: "usr_log1", DeviceID: "dev_log1"}})(
		http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			WriteJSON(w, http.StatusOK, map[string]any{"ciphertext": "super-secret-response-cipher"})
		}),
	)
	h := RequestLogger(logger)(inner)

	req := httptest.NewRequest(http.MethodPost, "/v1/sync/push?token=query-secret-123", strings.NewReader(`{"password":"my-super-password","ciphertext":"secret-req-cipher"}`))
	req.Header.Set("Authorization", "Bearer secret-bearer-token-999")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	logs := logBuf.String()
	for _, secret := range []string{"secret-bearer-token-999", "my-super-password", "secret-req-cipher", "super-secret-response-cipher", "query-secret-123"} {
		if strings.Contains(logs, secret) {
			t.Fatalf("secret %q leaked into logs: %s", secret, logs)
		}
	}
	if !strings.Contains(logs, `"user_id":"usr_log1"`) || !strings.Contains(logs, `"device_id":"dev_log1"`) {
		t.Fatalf("expected safe user_id/device_id metadata in logs, got: %s", logs)
	}
}
