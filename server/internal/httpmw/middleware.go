package httpmw

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// MaxRequestBodyBytes enforces the 1 MiB request body ceiling.
const MaxRequestBodyBytes int64 = 1 << 20 // 1,048,576 bytes

// DefaultRateLimitPerMinute caps each user (or IP for unauthenticated calls) to 60 req/min.
const DefaultRateLimitPerMinute = 60

// Principal identifies the authenticated user, device, and session for a request.
type Principal struct {
	UserID    string
	DeviceID  string
	SessionID string
	Email     string
}

type ctxKey int

const (
	principalKey ctxKey = iota + 1
	requestIDKey
	requestMetaKey
)

type requestMeta struct {
	userID   string
	deviceID string
}

// WithPrincipal attaches an authenticated Principal to ctx.
func WithPrincipal(ctx context.Context, p Principal) context.Context {
	if meta, ok := ctx.Value(requestMetaKey).(*requestMeta); ok && meta != nil {
		meta.userID = p.UserID
		meta.deviceID = p.DeviceID
	}
	return context.WithValue(ctx, principalKey, p)
}

// PrincipalFrom retrieves the authenticated Principal from ctx.
func PrincipalFrom(ctx context.Context) (Principal, bool) {
	p, ok := ctx.Value(principalKey).(Principal)
	return p, ok
}

// RequestIDFrom retrieves the request ID from ctx.
func RequestIDFrom(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey).(string)
	return id
}

// TokenAuthenticator validates an opaque Bearer access token and returns its Principal.
type TokenAuthenticator interface {
	AuthenticateAccessToken(ctx context.Context, rawToken string) (Principal, error)
}

// ErrorBody is the canonical JSON error payload shared across auth and sync endpoints.
type ErrorBody struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

// ErrorEnvelope wraps ErrorBody (and optional extra fields like request_id).
type ErrorEnvelope struct {
	RequestID string    `json:"request_id,omitempty"`
	Error     ErrorBody `json:"error"`
}

// WriteJSON serializes payload as UTF-8 JSON with no-store cache headers.
func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// WriteError writes a structured JSON error response.
func WriteError(w http.ResponseWriter, r *http.Request, status int, code, message string, retryable bool) {
	WriteJSON(w, status, ErrorEnvelope{
		RequestID: RequestIDFrom(r.Context()),
		Error: ErrorBody{
			Code:      code,
			Message:   message,
			Retryable: retryable,
		},
	})
}

// ErrBodyTooLarge signals that the request body exceeded MaxRequestBodyBytes.
var ErrBodyTooLarge = errors.New("request body too large")

// DecodeJSON decodes a single JSON object from r.Body, mapping oversized bodies to ErrBodyTooLarge.
func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	if r.ContentLength > MaxRequestBodyBytes {
		return ErrBodyTooLarge
	}
	r.Body = http.MaxBytesReader(w, r.Body, MaxRequestBodyBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return ErrBodyTooLarge
		}
		if errors.Is(err, io.EOF) {
			return errors.New("request body is empty")
		}
		return err
	}
	// Ensure no trailing JSON tokens exist.
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return ErrBodyTooLarge
		}
		return errors.New("request body must contain a single JSON object")
	}
	return nil
}

// BodyLimit enforces a hard maximum request body size (HTTP 413 on violation).
func BodyLimit(maxBytes int64) func(http.Handler) http.Handler {
	if maxBytes <= 0 {
		maxBytes = MaxRequestBodyBytes
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.ContentLength > maxBytes {
				WriteError(w, r, http.StatusRequestEntityTooLarge,
					"YUNSHU_PAYLOAD_TOO_LARGE",
					fmt.Sprintf("request body exceeds %d byte limit", maxBytes),
					false,
				)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
			next.ServeHTTP(w, r)
		})
	}
}

// RequireBearer authenticates Authorization: Bearer <token> and injects Principal into ctx.
func RequireBearer(authenticator TokenAuthenticator) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw, ok := extractBearerToken(r.Header.Get("Authorization"))
			if !ok {
				w.Header().Set("WWW-Authenticate", `Bearer realm="yunshud"`)
				WriteError(w, r, http.StatusUnauthorized,
					"YUNSHU_AUTH_INVALID_TOKEN",
					"missing or malformed bearer token",
					false,
				)
				return
			}
			principal, err := authenticator.AuthenticateAccessToken(r.Context(), raw)
			if err != nil {
				w.Header().Set("WWW-Authenticate", `Bearer realm="yunshud"`)
				WriteError(w, r, http.StatusUnauthorized,
					"YUNSHU_AUTH_INVALID_TOKEN",
					"access token is invalid, expired, or revoked",
					false,
				)
				return
			}
			next.ServeHTTP(w, r.WithContext(WithPrincipal(r.Context(), principal)))
		})
	}
}

func extractBearerToken(header string) (string, bool) {
	parts := strings.SplitN(strings.TrimSpace(header), " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return "", false
	}
	token := strings.TrimSpace(parts[1])
	if token == "" || strings.ContainsAny(token, " \t\r\n") {
		return "", false
	}
	return token, true
}

// RateLimiter implements a fixed-size sliding-window per-key rate limiter.
type RateLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	now     func() time.Time
	buckets map[string][]time.Time
}

// NewRateLimiter creates a sliding-window limiter allowing limit requests per window per key.
func NewRateLimiter(limit int, window time.Duration, now func() time.Time) *RateLimiter {
	if limit <= 0 {
		limit = DefaultRateLimitPerMinute
	}
	if window <= 0 {
		window = time.Minute
	}
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	return &RateLimiter{
		limit:   limit,
		window:  window,
		now:     now,
		buckets: make(map[string][]time.Time),
	}
}

// Allow records one request for key and returns (allowed, remaining, retryAfter).
func (rl *RateLimiter) Allow(key string) (bool, int, time.Duration) {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := rl.now()
	cutoff := now.Add(-rl.window)

	// Opportunistic sweep when bucket map grows large.
	if len(rl.buckets) > 4096 {
		for k, ts := range rl.buckets {
			if len(ts) == 0 || !ts[len(ts)-1].After(cutoff) {
				delete(rl.buckets, k)
			}
		}
	}

	ts := rl.buckets[key]
	keep := 0
	for _, t := range ts {
		if t.After(cutoff) {
			ts[keep] = t
			keep++
		}
	}
	ts = ts[:keep]

	if len(ts) >= rl.limit {
		rl.buckets[key] = ts
		retryAfter := ts[0].Add(rl.window).Sub(now)
		if retryAfter < time.Second {
			retryAfter = time.Second
		}
		return false, 0, retryAfter
	}

	ts = append(ts, now)
	rl.buckets[key] = ts
	return true, rl.limit - len(ts), 0
}

// Middleware rate-limits by authenticated user_id when present, or client IP otherwise.
func (rl *RateLimiter) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := "ip:" + ClientIP(r)
		if p, ok := PrincipalFrom(r.Context()); ok && p.UserID != "" {
			key = "user:" + p.UserID
		}
		allowed, remaining, retryAfter := rl.Allow(key)
		w.Header().Set("X-RateLimit-Limit", strconv.Itoa(rl.limit))
		w.Header().Set("X-RateLimit-Remaining", strconv.Itoa(remaining))
		if !allowed {
			secs := int(retryAfter.Seconds())
			if secs < 1 {
				secs = 1
			}
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			WriteError(w, r, http.StatusTooManyRequests,
				"YUNSHU_RATE_LIMITED",
				"rate limit exceeded (60 requests/minute)",
				true,
			)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// ClientIP returns the peer IP from RemoteAddr (does not trust spoofable X-Forwarded-For in loopback v1).
func ClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		if ip := net.ParseIP(strings.TrimSpace(r.RemoteAddr)); ip != nil {
			return ip.String()
		}
		return "unknown"
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.String()
	}
	return host
}

// ValidateLoopbackAddr enforces that yunshud v1 only binds to a loopback interface.
func ValidateLoopbackAddr(addr string) error {
	host, port, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil {
		return fmt.Errorf("invalid listen address %q: %w", addr, err)
	}
	if port == "" {
		return fmt.Errorf("listen address %q must include a port", addr)
	}
	if host == "" {
		return fmt.Errorf("listen address %q rejected: wildcard bind is forbidden in v1 (use 127.0.0.1:<port>)", addr)
	}
	if strings.EqualFold(host, "localhost") {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("listen address %q rejected: non-loopback bind is forbidden in v1 (use 127.0.0.1:<port>)", addr)
	}
	return nil
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	bytes  int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

func (sr *statusRecorder) Write(b []byte) (int, error) {
	n, err := sr.ResponseWriter.Write(b)
	sr.bytes += n
	return n, err
}

// RequestLogger logs structured metadata ONLY: never headers, tokens, passwords, or payloads.
func RequestLogger(logger *slog.Logger) func(http.Handler) http.Handler {
	if logger == nil {
		logger = slog.Default()
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			reqID := newRequestID()
			w.Header().Set("X-Request-Id", reqID)
			meta := &requestMeta{}
			ctx := context.WithValue(r.Context(), requestIDKey, reqID)
			ctx = context.WithValue(ctx, requestMetaKey, meta)
			r = r.WithContext(ctx)

			start := time.Now()
			rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
			next.ServeHTTP(rec, r)

			attrs := []any{
				"trace_id", reqID,
				"request_id", reqID,
				"component", "server",
				"event", "http_request",
				"method", r.Method,
				"path", r.URL.Path,
				"status", rec.status,
				"bytes", rec.bytes,
				"duration_ms", time.Since(start).Milliseconds(),
				"remote_ip", ClientIP(r),
			}
			if rec.status >= http.StatusInternalServerError {
				attrs = append(attrs, "error_code", "HTTP_5XX")
			} else if rec.status >= http.StatusBadRequest {
				attrs = append(attrs, "error_code", fmt.Sprintf("HTTP_%d", rec.status))
			}
			if meta.userID != "" {
				attrs = append(attrs, "user_id", meta.userID, "device_id", meta.deviceID)
			}
			logger.Info("http_request", attrs...)
		})
	}
}

func newRequestID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "req_" + hex.EncodeToString(b[:])
}
