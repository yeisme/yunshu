package synchub

import (
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/mail"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// HubServiceName is reported by GET /healthz.
	HubServiceName = "yunshu-hub"
	// HubVersion is reported by GET /healthz.
	HubVersion = "1.5.0"

	maxRequestBodyBytes = 4 << 20 // 4 MiB
	maxPushBodyBytes    = 1 << 20 // Match the standalone sync protocol.
	accessTokenTTL      = 15 * time.Minute
	refreshTokenTTL     = 30 * 24 * time.Hour

	maxPushBatchSize  = 500
	defaultPullLimit  = 500
	maxPullLimit      = 500
	minIdempotencyLen = 8
	maxIdempotencyLen = 200
)

type principal struct {
	UserID    string
	Email     string
	DeviceID  string
	SessionID string
}

type hubHandler struct {
	store        *hubStore
	mux          *http.ServeMux
	pushCount    atomic.Int64
	pullCount    atomic.Int64
	broker       EventBroker
	pairing      *PairingController
	heartbeat    time.Duration
	shutdownOnce sync.Once
	shutdown     chan struct{}
}

func newHubHandler(st *hubStore) *hubHandler {
	h := &hubHandler{
		store:     st,
		mux:       http.NewServeMux(),
		heartbeat: 25 * time.Second,
		shutdown:  make(chan struct{}),
	}
	h.registerRoutes()
	return h
}

func (h *hubHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet && r.URL.Path != "/v1/sync/events" {
		w.Header().Add("Vary", "Accept-Encoding")
		if acceptsGzip(r.Header.Values("Accept-Encoding")) {
			w = gzipJSONResponse{w}
		}
	}
	h.mux.ServeHTTP(w, r)
}

func acceptsGzip(values []string) bool {
	for _, value := range values {
		for coding := range strings.SplitSeq(value, ",") {
			name, params, err := mime.ParseMediaType(strings.TrimSpace(coding))
			if err != nil || name != "gzip" {
				continue
			}
			if raw, ok := params["q"]; ok {
				q, err := strconv.ParseFloat(raw, 64)
				return err == nil && q > 0 && q <= 1
			}
			return true
		}
	}
	return false
}

type gzipJSONResponse struct{ http.ResponseWriter }

func (h *hubHandler) PushCount() int64 { return h.pushCount.Load() }
func (h *hubHandler) PullCount() int64 { return h.pullCount.Load() }

func (h *hubHandler) registerRoutes() {
	h.mux.HandleFunc("/healthz", h.handleHealthz)
	h.mux.HandleFunc("/v1/pairing/submit", h.handlePairingSubmit)

	// Auth endpoints
	h.mux.HandleFunc("/v1/auth/register", h.handleRegister)
	h.mux.HandleFunc("/v1/auth/login", h.handleLogin)
	h.mux.HandleFunc("/v1/auth/refresh", h.handleRefresh)
	h.mux.HandleFunc("/v1/auth/logout", h.requireBearer(h.handleLogout))
	h.mux.HandleFunc("/v1/auth/me", h.requireBearer(h.handleMe))
	h.mux.HandleFunc("/v1/auth/sessions", h.requireBearer(h.handleListSessions))
	h.mux.HandleFunc("/v1/auth/sessions/revoke", h.requireBearer(h.handleRevokeSession))

	// Device endpoints
	h.mux.HandleFunc("/v1/devices", h.requireBearer(h.handleListDevices))
	h.mux.HandleFunc("/v1/devices/register", h.requireBearer(h.handleRegisterDevice))
	h.mux.HandleFunc("/v1/devices/{id}/revoke", h.requireBearer(h.handleRevokeDevice))

	// Sync endpoints (state + status alias for full client compatibility)
	h.mux.HandleFunc("/v1/sync/push", h.requireBearer(h.handlePush))
	h.mux.HandleFunc("/v1/sync/pull", h.requireBearer(h.handlePull))
	h.mux.HandleFunc("/v1/sync/events", h.requireBearer(h.handleEvents))
	h.mux.HandleFunc("/v1/sync/state", h.requireBearer(h.handleSyncState))
	h.mux.HandleFunc("/v1/sync/status", h.requireBearer(h.handleSyncState))
}

// ---- JSON & Error Helpers ----

type apiErrorBody struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := w.(gzipJSONResponse); ok && status == http.StatusOK && w.Header().Get("Content-Encoding") == "" {
		body, err := json.Marshal(payload)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		body = append(body, '\n') // Match the plain JSON encoder's trailing newline.
		var dst io.Writer = w
		if len(body) >= 1024 {
			w.Header().Del("Content-Length")
			w.Header().Set("Content-Encoding", "gzip")
			gz := gzip.NewWriter(w)
			defer gz.Close()
			dst = gz
		}
		w.WriteHeader(status)
		_, _ = dst.Write(body)
		return
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, code, message string, retryable bool) {
	writeJSON(w, status, map[string]any{
		"error": apiErrorBody{
			Code:      code,
			Message:   message,
			Retryable: retryable,
		},
	})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	return decodeLimitedJSON(w, r, dst, maxRequestBodyBytes)
}

func decodeLimitedJSON(w http.ResponseWriter, r *http.Request, dst any, limit int64) error {
	if r.ContentLength > limit {
		return errBodyTooLarge
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return errBodyTooLarge
		}
		return err
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return errBodyTooLarge
		}
		return errors.New("request body must contain a single JSON object")
	}
	return nil
}

var errBodyTooLarge = errors.New("request body exceeds limit")

func writeDecodeError(w http.ResponseWriter, err error) {
	if errors.Is(err, errBodyTooLarge) {
		writeError(w, http.StatusRequestEntityTooLarge, "YUNSHU_PAYLOAD_TOO_LARGE", "request body exceeds size limit", false)
		return
	}
	writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error(), false)
}

// ---- Bearer Authentication ----

func (h *hubHandler) requireBearer(next func(http.ResponseWriter, *http.Request, principal)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		authHdr := strings.TrimSpace(r.Header.Get("Authorization"))
		if !strings.HasPrefix(authHdr, "Bearer ") {
			writeError(w, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "missing bearer token", false)
			return
		}
		tok := strings.TrimSpace(strings.TrimPrefix(authHdr, "Bearer "))
		if tok == "" {
			writeError(w, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "empty bearer token", false)
			return
		}
		p, err := h.authenticateAccessToken(r.Context(), tok)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", err.Error(), false)
			return
		}
		next(w, r, p)
	}
}

func (h *hubHandler) authenticateAccessToken(ctx context.Context, rawToken string) (principal, error) {
	tokHash := sha256String(rawToken)
	now := h.store.Now()

	var p principal
	var sessStatus, devStatus, userStatus, accessExpRaw string
	err := h.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `
			SELECT s.session_id, s.user_id, u.email, s.device_id,
			       s.status, d.status, u.status, s.access_expires_at
			FROM hub_sessions s
			JOIN hub_users u ON u.user_id = s.user_id
			JOIN hub_devices d ON d.device_id = s.device_id
			WHERE s.access_token_hash = ?
		`, tokHash).Scan(
			&p.SessionID, &p.UserID, &p.Email, &p.DeviceID,
			&sessStatus, &devStatus, &userStatus, &accessExpRaw,
		)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return principal{}, errors.New("invalid access token")
	}
	if err != nil {
		return principal{}, errors.New("authentication lookup failed")
	}
	if sessStatus != "active" || devStatus != "active" || userStatus != "active" {
		return principal{}, errors.New("session or device revoked")
	}
	exp, err := parseTime(accessExpRaw)
	if err != nil || !exp.After(now) {
		return principal{}, errors.New("access token expired")
	}
	return p, nil
}

// ---- /healthz ----

func (h *hubHandler) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	if err := h.store.Ping(r.Context()); err != nil {
		writeError(w, http.StatusServiceUnavailable, "YUNSHU_STORAGE_UNAVAILABLE", "database ping failed", true)
		return
	}
	hostName, _ := os.Hostname()
	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "ok",
		"service":   HubServiceName,
		"version":   HubVersion,
		"host_name": strings.TrimSpace(hostName),
	})
}

func (h *hubHandler) handlePairingSubmit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	if h.pairing == nil {
		writeError(w, http.StatusNotFound, "YUNSHU_NOT_FOUND", "pairing controller unavailable", false)
		return
	}
	var req struct {
		Code       string `json:"code"`
		DeviceName string `json:"device_name"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	clientIP := strings.TrimSpace(r.RemoteAddr)
	if host, _, err := net.SplitHostPort(clientIP); err == nil && host != "" {
		clientIP = host
	}
	pending, err := h.pairing.SubmitCode(req.Code, req.DeviceName, clientIP)
	if err != nil {
		writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error(), false)
		return
	}
	writeJSON(w, http.StatusCreated, pending)
}

// ---- Auth Endpoints ----

type registerRequest struct {
	Email          string          `json:"email"`
	Password       string          `json:"password"`
	WrappedDataKey string          `json:"wrapped_data_key"`
	KDFParams      json.RawMessage `json:"kdf_params,omitempty"`
}

type registerResponse struct {
	UserID         string          `json:"user_id"`
	Email          string          `json:"email"`
	WrappedDataKey string          `json:"wrapped_data_key"`
	KDFParams      json.RawMessage `json:"kdf_params"`
	Status         string          `json:"status"`
	CreatedAt      string          `json:"created_at"`
}

func normalizeEmail(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" || len(trimmed) > 254 {
		return "", errors.New("valid email address is required")
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return "", errors.New("email must not contain whitespace")
	}
	addr, err := mail.ParseAddress(trimmed)
	if err != nil || strings.ToLower(addr.Address) != trimmed {
		return "", errors.New("invalid email address format")
	}
	at := strings.LastIndexByte(trimmed, '@')
	if at <= 0 || at >= len(trimmed)-1 {
		return "", errors.New("invalid email address format")
	}
	domain := trimmed[at+1:]
	if !strings.Contains(domain, ".") || strings.HasPrefix(domain, ".") || strings.HasSuffix(domain, ".") {
		return "", errors.New("invalid email domain")
	}
	return trimmed, nil
}

func normalizeKDFParams(raw json.RawMessage) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return "{}", nil
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil || obj == nil {
		return "", errors.New("kdf_params must be a JSON object")
	}
	canon, err := json.Marshal(obj)
	if err != nil {
		return "", errors.New("invalid kdf_params")
	}
	return string(canon), nil
}

func normalizePlatform(raw string) string {
	p := strings.ToLower(strings.TrimSpace(raw))
	switch p {
	case "macos", "ios", "android", "linux", "windows", "cli", "other":
		return p
	default:
		return "other"
	}
}

func (h *hubHandler) handleRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var req registerRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	email, err := normalizeEmail(req.Email)
	if err != nil {
		writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error(), false)
		return
	}
	if len(req.Password) < 8 {
		writeError(w, http.StatusBadRequest, "YUNSHU_WEAK_PASSWORD", "password must be at least 8 characters", false)
		return
	}
	if len(req.Password) > 128 {
		writeError(w, http.StatusBadRequest, "YUNSHU_PASSWORD_TOO_LONG", "password exceeds maximum length", false)
		return
	}
	wrappedKey := strings.TrimSpace(req.WrappedDataKey)
	if wrappedKey == "" {
		writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "wrapped_data_key is required for E2E key custody", false)
		return
	}
	if len(wrappedKey) > 16384 {
		writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "wrapped_data_key exceeds maximum length", false)
		return
	}
	kdfJSON, err := normalizeKDFParams(req.KDFParams)
	if err != nil {
		writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error(), false)
		return
	}

	pwHash, err := hashPassword(req.Password)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to hash password", true)
		return
	}
	userID, err := newID("usr_")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to allocate user id", true)
		return
	}
	nowStr := formatTime(h.store.Now())

	err = h.store.WithTx(r.Context(), func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO hub_users (
				user_id, email, password_hash, wrapped_data_key, kdf_params_json,
				status, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
		`, userID, email, pwHash, wrappedKey, kdfJSON, nowStr, nowStr); err != nil {
			if isUniqueConstraintError(err) {
				return errEmailExists
			}
			return err
		}
		_, err := tx.ExecContext(r.Context(), `
			INSERT INTO hub_user_sync_state (user_id, last_seq, updated_at) VALUES (?, 0, ?)
		`, userID, nowStr)
		return err
	})
	if errors.Is(err, errEmailExists) {
		writeError(w, http.StatusConflict, "YUNSHU_EMAIL_EXISTS", "an account with this email already exists", false)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "registration failed", true)
		return
	}

	writeJSON(w, http.StatusCreated, registerResponse{
		UserID:         userID,
		Email:          email,
		WrappedDataKey: wrappedKey,
		KDFParams:      json.RawMessage(kdfJSON),
		Status:         "active",
		CreatedAt:      nowStr,
	})
}

var errEmailExists = errors.New("email already exists")

type loginRequest struct {
	Email          string `json:"email"`
	Password       string `json:"password"`
	DeviceID       string `json:"device_id,omitempty"`
	DeviceName     string `json:"device_name,omitempty"`
	DevicePlatform string `json:"device_platform,omitempty"`
}

type authTokenResponse struct {
	UserID           string          `json:"user_id"`
	DeviceID         string          `json:"device_id"`
	SessionID        string          `json:"session_id"`
	AccessToken      string          `json:"access_token"`
	RefreshToken     string          `json:"refresh_token"`
	TokenType        string          `json:"token_type"`
	ExpiresIn        int64           `json:"expires_in"`
	AccessExpiresAt  string          `json:"access_expires_at"`
	RefreshExpiresAt string          `json:"refresh_expires_at"`
	WrappedDataKey   string          `json:"wrapped_data_key"`
	KDFParams        json.RawMessage `json:"kdf_params"`
}

func (h *hubHandler) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var req loginRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	email, err := normalizeEmail(req.Email)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_CREDENTIALS", "invalid email or password", false)
		return
	}

	var userID, pwHash, wrappedKey, kdfJSON, userStatus string
	err = h.store.WithReadTx(r.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(r.Context(), `
			SELECT user_id, password_hash, wrapped_data_key, kdf_params_json, status
			FROM hub_users WHERE email = ?
		`, email).Scan(&userID, &pwHash, &wrappedKey, &kdfJSON, &userStatus)
	})
	if err != nil || userStatus != "active" || !verifyPassword(req.Password, pwHash) {
		writeError(w, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_CREDENTIALS", "invalid email or password", false)
		return
	}

	now := h.store.Now()
	nowStr := formatTime(now)
	accessExp := formatTime(now.Add(accessTokenTTL))
	refreshExp := formatTime(now.Add(refreshTokenTTL))

	accessPlain, accessHash, err := newOpaqueToken("yat_")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "token generation failed", true)
		return
	}
	refreshPlain, refreshHash, err := newOpaqueToken("yrt_")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "token generation failed", true)
		return
	}
	sessionID, err := newID("ses_")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "session id generation failed", true)
		return
	}

	deviceName := strings.TrimSpace(req.DeviceName)
	if deviceName == "" {
		deviceName = "Yunshu Device"
	}
	devicePlatform := normalizePlatform(req.DevicePlatform)
	deviceID := strings.TrimSpace(req.DeviceID)

	err = h.store.WithTx(r.Context(), func(tx *sql.Tx) error {
		reuseDevice := false
		if deviceID != "" {
			var existingStatus string
			dErr := tx.QueryRowContext(r.Context(), `
				SELECT status FROM hub_devices WHERE device_id = ? AND user_id = ?
			`, deviceID, userID).Scan(&existingStatus)
			if dErr == nil && existingStatus == "active" {
				reuseDevice = true
			}
		}
		if reuseDevice {
			if _, err := tx.ExecContext(r.Context(), `
				UPDATE hub_devices SET device_name = ?, device_platform = ?, last_seen_at = ?
				WHERE device_id = ? AND user_id = ?
			`, deviceName, devicePlatform, nowStr, deviceID, userID); err != nil {
				return err
			}
		} else {
			newDevID, err := newID("dev_")
			if err != nil {
				return err
			}
			deviceID = newDevID
			if _, err := tx.ExecContext(r.Context(), `
				INSERT INTO hub_devices (
					device_id, user_id, device_name, device_platform, status, last_seen_at, created_at
				) VALUES (?, ?, ?, ?, 'active', ?, ?)
			`, deviceID, userID, deviceName, devicePlatform, nowStr, nowStr); err != nil {
				return err
			}
		}

		_, err := tx.ExecContext(r.Context(), `
			INSERT INTO hub_sessions (
				session_id, user_id, device_id, access_token_hash, refresh_token_hash,
				access_expires_at, refresh_expires_at, status, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)
		`, sessionID, userID, deviceID, accessHash, refreshHash, accessExp, refreshExp, nowStr)
		return err
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to create session", true)
		return
	}

	writeJSON(w, http.StatusOK, authTokenResponse{
		UserID:           userID,
		DeviceID:         deviceID,
		SessionID:        sessionID,
		AccessToken:      accessPlain,
		RefreshToken:     refreshPlain,
		TokenType:        "Bearer",
		ExpiresIn:        int64(accessTokenTTL.Seconds()),
		AccessExpiresAt:  accessExp,
		RefreshExpiresAt: refreshExp,
		WrappedDataKey:   wrappedKey,
		KDFParams:        json.RawMessage(kdfJSON),
	})
}

type refreshRequest struct {
	RefreshToken string `json:"refresh_token"`
}

func (h *hubHandler) handleRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var req refreshRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	rawRefresh := strings.TrimSpace(req.RefreshToken)
	if rawRefresh == "" {
		writeError(w, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "refresh_token is required", false)
		return
	}

	refreshHash := sha256String(rawRefresh)
	now := h.store.Now()
	nowStr := formatTime(now)
	accessExp := formatTime(now.Add(accessTokenTTL))
	refreshExp := formatTime(now.Add(refreshTokenTTL))

	newAccess, newAccessHash, err := newOpaqueToken("yat_")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "token generation failed", true)
		return
	}
	newRefresh, newRefreshHash, err := newOpaqueToken("yrt_")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "token generation failed", true)
		return
	}

	var resp authTokenResponse
	err = h.store.WithTx(r.Context(), func(tx *sql.Tx) error {
		var sessionID, userID, deviceID, sessStatus, devStatus, userStatus, refExpRaw, wrappedKey, kdfJSON string
		err := tx.QueryRowContext(r.Context(), `
			SELECT s.session_id, s.user_id, s.device_id,
			       s.status, d.status, u.status, s.refresh_expires_at,
			       u.wrapped_data_key, u.kdf_params_json
			FROM hub_sessions s
			JOIN hub_users u ON u.user_id = s.user_id
			JOIN hub_devices d ON d.device_id = s.device_id
			WHERE s.refresh_token_hash = ?
		`, refreshHash).Scan(
			&sessionID, &userID, &deviceID,
			&sessStatus, &devStatus, &userStatus, &refExpRaw,
			&wrappedKey, &kdfJSON,
		)
		if errors.Is(err, sql.ErrNoRows) {
			return errInvalidToken
		}
		if err != nil {
			return err
		}
		if sessStatus != "active" || devStatus != "active" || userStatus != "active" {
			return errInvalidToken
		}
		exp, perr := parseTime(refExpRaw)
		if perr != nil || !exp.After(now) {
			return errInvalidToken
		}

		if _, err := tx.ExecContext(r.Context(), `
			UPDATE hub_sessions
			SET access_token_hash = ?, refresh_token_hash = ?,
			    access_expires_at = ?, refresh_expires_at = ?
			WHERE session_id = ?
		`, newAccessHash, newRefreshHash, accessExp, refreshExp, sessionID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `
			UPDATE hub_devices SET last_seen_at = ? WHERE device_id = ?
		`, nowStr, deviceID); err != nil {
			return err
		}

		resp = authTokenResponse{
			UserID:           userID,
			DeviceID:         deviceID,
			SessionID:        sessionID,
			AccessToken:      newAccess,
			RefreshToken:     newRefresh,
			TokenType:        "Bearer",
			ExpiresIn:        int64(accessTokenTTL.Seconds()),
			AccessExpiresAt:  accessExp,
			RefreshExpiresAt: refreshExp,
			WrappedDataKey:   wrappedKey,
			KDFParams:        json.RawMessage(kdfJSON),
		}
		return nil
	})
	if errors.Is(err, errInvalidToken) {
		writeError(w, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "invalid or expired refresh token", false)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "session refresh failed", true)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

var errInvalidToken = errors.New("invalid token")

func (h *hubHandler) handleLogout(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	nowStr := formatTime(h.store.Now())
	if err := h.store.WithTx(r.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(r.Context(), `
			UPDATE hub_sessions SET status = 'revoked', revoked_at = ?
			WHERE session_id = ? AND user_id = ?
		`, nowStr, p.SessionID, p.UserID)
		return err
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "logout failed", true)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"session_id": p.SessionID,
		"status":     "revoked",
	})
}

func (h *hubHandler) handleMe(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user_id":    p.UserID,
		"email":      p.Email,
		"device_id":  p.DeviceID,
		"session_id": p.SessionID,
		"status":     "active",
	})
}

type sessionInfo struct {
	SessionID        string  `json:"session_id"`
	DeviceID         string  `json:"device_id"`
	Status           string  `json:"status"`
	AccessExpiresAt  string  `json:"access_expires_at"`
	RefreshExpiresAt string  `json:"refresh_expires_at"`
	CreatedAt        string  `json:"created_at"`
	RevokedAt        *string `json:"revoked_at,omitempty"`
}

func (h *hubHandler) handleListSessions(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	sessions := []sessionInfo{}
	if err := h.store.WithReadTx(r.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(r.Context(), `
			SELECT session_id, device_id, status, access_expires_at, refresh_expires_at, created_at, revoked_at
			FROM hub_sessions
			WHERE user_id = ?
			ORDER BY created_at DESC
		`, p.UserID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var s sessionInfo
			var rev sql.NullString
			if err := rows.Scan(&s.SessionID, &s.DeviceID, &s.Status, &s.AccessExpiresAt, &s.RefreshExpiresAt, &s.CreatedAt, &rev); err != nil {
				return err
			}
			if rev.Valid {
				v := rev.String
				s.RevokedAt = &v
			}
			sessions = append(sessions, s)
		}
		return rows.Err()
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to list sessions", true)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

type revokeSessionRequest struct {
	SessionID string `json:"session_id"`
	Reason    string `json:"reason,omitempty"`
}

func (h *hubHandler) handleRevokeSession(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var req revokeSessionRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	targetID := strings.TrimSpace(req.SessionID)
	if targetID == "" {
		targetID = p.SessionID
	}
	nowStr := formatTime(h.store.Now())
	var affected int64
	if err := h.store.WithTx(r.Context(), func(tx *sql.Tx) error {
		res, err := tx.ExecContext(r.Context(), `
			UPDATE hub_sessions SET status = 'revoked', revoked_at = ?
			WHERE session_id = ? AND user_id = ?
		`, nowStr, targetID, p.UserID)
		if err != nil {
			return err
		}
		affected, _ = res.RowsAffected()
		return nil
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to revoke session", true)
		return
	}
	if affected == 0 {
		writeError(w, http.StatusNotFound, "YUNSHU_NOT_FOUND", "session not found", false)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"session_id": targetID,
		"status":     "revoked",
	})
}

// ---- Device Endpoints ----

type deviceInfo struct {
	DeviceID       string  `json:"device_id"`
	UserID         string  `json:"user_id"`
	DeviceName     string  `json:"device_name"`
	DevicePlatform string  `json:"device_platform"`
	Status         string  `json:"status"`
	LastSeenAt     string  `json:"last_seen_at"`
	CreatedAt      string  `json:"created_at"`
	RevokedAt      *string `json:"revoked_at,omitempty"`
}

func (h *hubHandler) handleListDevices(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	devices := []deviceInfo{}
	if err := h.store.WithReadTx(r.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(r.Context(), `
			SELECT device_id, user_id, device_name, device_platform, status, last_seen_at, created_at, revoked_at
			FROM hub_devices
			WHERE user_id = ?
			ORDER BY created_at DESC
		`, p.UserID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var d deviceInfo
			var rev sql.NullString
			if err := rows.Scan(&d.DeviceID, &d.UserID, &d.DeviceName, &d.DevicePlatform, &d.Status, &d.LastSeenAt, &d.CreatedAt, &rev); err != nil {
				return err
			}
			if rev.Valid {
				v := rev.String
				d.RevokedAt = &v
			}
			devices = append(devices, d)
		}
		return rows.Err()
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to list devices", true)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": devices})
}

type registerDeviceRequest struct {
	DeviceID       string `json:"device_id,omitempty"`
	DeviceName     string `json:"device_name"`
	DevicePlatform string `json:"device_platform,omitempty"`
}

func (h *hubHandler) handleRegisterDevice(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var req registerDeviceRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	name := strings.TrimSpace(req.DeviceName)
	if name == "" {
		writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "device_name is required", false)
		return
	}
	plat := normalizePlatform(req.DevicePlatform)
	nowStr := formatTime(h.store.Now())

	devID := strings.TrimSpace(req.DeviceID)
	var out deviceInfo
	if err := h.store.WithTx(r.Context(), func(tx *sql.Tx) error {
		if devID != "" {
			var created string
			err := tx.QueryRowContext(r.Context(), `
				SELECT created_at FROM hub_devices WHERE device_id = ? AND user_id = ?
			`, devID, p.UserID).Scan(&created)
			if err == nil {
				if _, err := tx.ExecContext(r.Context(), `
					UPDATE hub_devices SET device_name = ?, device_platform = ?, last_seen_at = ?
					WHERE device_id = ? AND user_id = ?
				`, name, plat, nowStr, devID, p.UserID); err != nil {
					return err
				}
				out = deviceInfo{
					DeviceID:       devID,
					UserID:         p.UserID,
					DeviceName:     name,
					DevicePlatform: plat,
					Status:         "active",
					LastSeenAt:     nowStr,
					CreatedAt:      created,
				}
				return nil
			}
		}
		var err error
		devID, err = newID("dev_")
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO hub_devices (device_id, user_id, device_name, device_platform, status, last_seen_at, created_at)
			VALUES (?, ?, ?, ?, 'active', ?, ?)
		`, devID, p.UserID, name, plat, nowStr, nowStr); err != nil {
			return err
		}
		out = deviceInfo{
			DeviceID:       devID,
			UserID:         p.UserID,
			DeviceName:     name,
			DevicePlatform: plat,
			Status:         "active",
			LastSeenAt:     nowStr,
			CreatedAt:      nowStr,
		}
		return nil
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to register device", true)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *hubHandler) handleRevokeDevice(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	devID := strings.TrimSpace(r.PathValue("id"))
	if devID == "" {
		writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "device id is required", false)
		return
	}
	nowStr := formatTime(h.store.Now())
	var affected int64
	if err := h.store.WithTx(r.Context(), func(tx *sql.Tx) error {
		res, err := tx.ExecContext(r.Context(), `
			UPDATE hub_devices SET status = 'revoked', revoked_at = ?
			WHERE device_id = ? AND user_id = ?
		`, nowStr, devID, p.UserID)
		if err != nil {
			return err
		}
		affected, _ = res.RowsAffected()
		if affected == 0 {
			return nil
		}
		_, err = tx.ExecContext(r.Context(), `
			UPDATE hub_sessions SET status = 'revoked', revoked_at = ?
			WHERE device_id = ? AND user_id = ? AND status = 'active'
		`, nowStr, devID, p.UserID)
		return err
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to revoke device", true)
		return
	}
	if affected == 0 {
		writeError(w, http.StatusNotFound, "YUNSHU_NOT_FOUND", "device not found", false)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"device_id": devID,
		"status":    "revoked",
	})
}

// ---- Sync Endpoints ----

type pushChange struct {
	EntityType      string `json:"entity_type"`
	EntityID        string `json:"entity_id"`
	Op              string `json:"op"`
	BaseRevision    int64  `json:"base_revision"`
	Ciphertext      string `json:"ciphertext"`
	Nonce           string `json:"nonce,omitempty"`
	KeyVersion      int    `json:"key_version,omitempty"`
	ClientUpdatedAt string `json:"client_updated_at,omitempty"`
}

type pushRequest struct {
	IdempotencyKey string       `json:"idempotency_key"`
	Changes        []pushChange `json:"changes"`
}

type appliedChange struct {
	ChangeID   string `json:"change_id"`
	EntityType string `json:"entity_type"`
	EntityID   string `json:"entity_id"`
	Op         string `json:"op"`
	Revision   int64  `json:"revision"`
	Seq        int64  `json:"seq"`
	Status     string `json:"status"`
}

type pushResponse struct {
	IdempotencyKey string          `json:"idempotency_key"`
	Replayed       bool            `json:"replayed"`
	ServerSeq      int64           `json:"server_seq"`
	AuditID        string          `json:"audit_id"`
	Applied        []appliedChange `json:"applied"`
}

type conflictDetail struct {
	EntityType     string `json:"entity_type"`
	EntityID       string `json:"entity_id"`
	BaseRevision   int64  `json:"base_revision"`
	ServerRevision int64  `json:"server_revision"`
	ServerSeq      int64  `json:"server_seq"`
	Status         string `json:"status"`
}

type syncError struct {
	HTTPStatus     int
	Code           string
	Message        string
	Retryable      bool
	ServerSeq      int64
	ServerRevision *int64
	Conflicts      []conflictDetail
}

func (e *syncError) Error() string { return e.Code + ": " + e.Message }

func validateIdempotencyKey(key string) *syncError {
	if len(key) < minIdempotencyLen || len(key) > maxIdempotencyLen {
		return &syncError{
			HTTPStatus: http.StatusBadRequest,
			Code:       "YUNSHU_INVALID_ARGUMENT",
			Message:    fmt.Sprintf("idempotency_key is required (%d-%d printable ASCII characters)", minIdempotencyLen, maxIdempotencyLen),
		}
	}
	for i := 0; i < len(key); i++ {
		if key[i] < 0x21 || key[i] > 0x7e {
			return &syncError{
				HTTPStatus: http.StatusBadRequest,
				Code:       "YUNSHU_INVALID_ARGUMENT",
				Message:    "idempotency_key must contain only printable non-whitespace ASCII characters",
			}
		}
	}
	return nil
}

func normalizePushChanges(changes []pushChange) ([]pushChange, *syncError) {
	if len(changes) == 0 {
		return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: "changes must contain at least one item"}
	}
	if len(changes) > maxPushBatchSize {
		return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes exceeds maximum batch size of %d", maxPushBatchSize)}
	}
	seen := make(map[string]struct{}, len(changes))
	out := make([]pushChange, len(changes))
	for i, c := range changes {
		c.EntityType = strings.TrimSpace(c.EntityType)
		c.EntityID = strings.TrimSpace(c.EntityID)
		c.Op = strings.ToLower(strings.TrimSpace(c.Op))
		if c.EntityType == "" || len(c.EntityType) > 64 {
			return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes[%d].entity_type is required", i)}
		}
		if c.EntityID == "" || len(c.EntityID) > 128 {
			return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes[%d].entity_id is required", i)}
		}
		if c.BaseRevision < 0 {
			return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes[%d].base_revision must be >= 0", i)}
		}
		switch c.Op {
		case "delete", "hard_delete", "remove", "purge":
			return nil, &syncError{
				HTTPStatus: http.StatusBadRequest,
				Code:       "YUNSHU_PHYSICAL_DELETE_FORBIDDEN",
				Message:    `physical delete is forbidden; use op="void" to record a status change`,
			}
		case "create":
			if c.BaseRevision != 0 {
				return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes[%d]: op=create requires base_revision=0", i)}
			}
		case "update", "void":
			if c.BaseRevision < 1 {
				return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes[%d]: op=%s requires base_revision >= 1", i, c.Op)}
			}
		case "upsert":
		default:
			return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes[%d].op must be one of create, update, upsert, void", i)}
		}
		if strings.TrimSpace(c.Ciphertext) == "" {
			return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes[%d].ciphertext is required", i)}
		}
		if c.KeyVersion == 0 {
			c.KeyVersion = 1
		}
		if c.KeyVersion < 1 {
			return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes[%d].key_version must be >= 1", i)}
		}
		if c.ClientUpdatedAt != "" {
			if _, err := parseTime(c.ClientUpdatedAt); err != nil {
				return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("changes[%d].client_updated_at must be RFC3339", i)}
			}
		}
		dupKey := c.EntityType + "\x00" + c.EntityID
		if _, dup := seen[dupKey]; dup {
			return nil, &syncError{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: fmt.Sprintf("duplicate entity (%s, %s) within a single push batch", c.EntityType, c.EntityID)}
		}
		seen[dupKey] = struct{}{}
		out[i] = c
	}
	return out, nil
}

func (h *hubHandler) handlePush(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var req pushRequest
	if err := decodeLimitedJSON(w, r, &req, maxPushBodyBytes); err != nil {
		writeDecodeError(w, err)
		return
	}
	hdrKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if req.IdempotencyKey == "" && hdrKey != "" {
		req.IdempotencyKey = hdrKey
	} else if req.IdempotencyKey != "" && hdrKey != "" && req.IdempotencyKey != hdrKey {
		writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "Idempotency-Key header disagrees with body idempotency_key", false)
		return
	}
	if se := validateIdempotencyKey(req.IdempotencyKey); se != nil {
		writeSyncError(w, se)
		return
	}
	changes, se := normalizePushChanges(req.Changes)
	if se != nil {
		writeSyncError(w, se)
		return
	}
	reqHash, err := sha256JSON(changes)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to hash push payload", true)
		return
	}

	nowStr := formatTime(h.store.Now())
	var resp pushResponse
	err = h.store.WithTx(r.Context(), func(tx *sql.Tx) error {
		// 1. Idempotency check
		var existingHash, existingResp string
		qErr := tx.QueryRowContext(r.Context(), `
			SELECT request_hash, response_json
			FROM hub_sync_idempotency
			WHERE user_id = ? AND idempotency_key = ?
		`, p.UserID, req.IdempotencyKey).Scan(&existingHash, &existingResp)
		if qErr == nil {
			if existingHash != reqHash {
				return &syncError{
					HTTPStatus: http.StatusConflict,
					Code:       "YUNSHU_IDEMPOTENCY_CONFLICT",
					Message:    "idempotency_key was already used with a different payload",
				}
			}
			var cached pushResponse
			if uErr := json.Unmarshal([]byte(existingResp), &cached); uErr != nil {
				return uErr
			}
			cached.Replayed = true
			resp = cached
			return nil
		}
		if !errors.Is(qErr, sql.ErrNoRows) {
			return qErr
		}

		// 2. Ensure user sync state
		if _, err := tx.ExecContext(r.Context(), `
			INSERT OR IGNORE INTO hub_user_sync_state (user_id, last_seq, updated_at) VALUES (?, 0, ?)
		`, p.UserID, nowStr); err != nil {
			return err
		}
		var currentSeq int64
		if err := tx.QueryRowContext(r.Context(), `
			SELECT last_seq FROM hub_user_sync_state WHERE user_id = ?
		`, p.UserID).Scan(&currentSeq); err != nil {
			return err
		}

		// 3. Optimistic concurrency check across all changes in batch
		var conflicts []conflictDetail
		for _, c := range changes {
			var srvRev, srvSeq int64
			var srvStatus string
			eErr := tx.QueryRowContext(r.Context(), `
				SELECT revision, last_seq, status
				FROM hub_sync_entities
				WHERE user_id = ? AND entity_type = ? AND entity_id = ?
			`, p.UserID, c.EntityType, c.EntityID).Scan(&srvRev, &srvSeq, &srvStatus)
			if errors.Is(eErr, sql.ErrNoRows) {
				srvRev, srvSeq, srvStatus = 0, 0, "absent"
			} else if eErr != nil {
				return eErr
			}
			if c.BaseRevision != srvRev {
				conflicts = append(conflicts, conflictDetail{
					EntityType:     c.EntityType,
					EntityID:       c.EntityID,
					BaseRevision:   c.BaseRevision,
					ServerRevision: srvRev,
					ServerSeq:      srvSeq,
					Status:         srvStatus,
				})
			}
		}
		if len(conflicts) > 0 {
			firstRev := conflicts[0].ServerRevision
			return &syncError{
				HTTPStatus:     http.StatusConflict,
				Code:           "YUNSHU_REVISION_CONFLICT",
				Message:        fmt.Sprintf("base_revision mismatch for %d entity(ies); pull latest changes before retrying", len(conflicts)),
				ServerSeq:      currentSeq,
				ServerRevision: &firstRev,
				Conflicts:      conflicts,
			}
		}

		// 4. Commit all opaque ciphertext blobs & ordered change_log rows
		applied := make([]appliedChange, 0, len(changes))
		firstSeq := currentSeq + 1
		seq := currentSeq

		for _, c := range changes {
			seq++
			newRev := c.BaseRevision + 1
			status := "active"
			if c.Op == "void" {
				status = "voided"
			}
			changeID, err := newID("chg_")
			if err != nil {
				return err
			}
			var clientUpdated sql.NullString
			if c.ClientUpdatedAt != "" {
				clientUpdated = sql.NullString{String: c.ClientUpdatedAt, Valid: true}
			}
			if c.BaseRevision == 0 {
				if _, err := tx.ExecContext(r.Context(), `
					INSERT INTO hub_sync_entities (
						user_id, entity_type, entity_id, revision, status,
						ciphertext, nonce, key_version, last_seq, last_device_id,
						client_updated_at, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				`, p.UserID, c.EntityType, c.EntityID, newRev, status,
					c.Ciphertext, c.Nonce, c.KeyVersion, seq, p.DeviceID, clientUpdated, nowStr,
				); err != nil {
					return err
				}
			} else {
				res, err := tx.ExecContext(r.Context(), `
					UPDATE hub_sync_entities
					SET revision = ?, status = ?, ciphertext = ?, nonce = ?, key_version = ?,
					    last_seq = ?, last_device_id = ?, client_updated_at = ?, updated_at = ?
					WHERE user_id = ? AND entity_type = ? AND entity_id = ? AND revision = ?
				`, newRev, status, c.Ciphertext, c.Nonce, c.KeyVersion,
					seq, p.DeviceID, clientUpdated, nowStr,
					p.UserID, c.EntityType, c.EntityID, c.BaseRevision,
				)
				if err != nil {
					return err
				}
				if n, _ := res.RowsAffected(); n != 1 {
					return fmt.Errorf("concurrent update race on %s/%s", c.EntityType, c.EntityID)
				}
			}

			if _, err := tx.ExecContext(r.Context(), `
				INSERT INTO hub_change_log (
					change_id, user_id, seq, device_id, entity_type, entity_id,
					op, revision, status, ciphertext, nonce, key_version,
					idempotency_key, client_updated_at, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`, changeID, p.UserID, seq, p.DeviceID, c.EntityType, c.EntityID,
				c.Op, newRev, status, c.Ciphertext, c.Nonce, c.KeyVersion,
				req.IdempotencyKey, clientUpdated, nowStr,
			); err != nil {
				return err
			}

			applied = append(applied, appliedChange{
				ChangeID:   changeID,
				EntityType: c.EntityType,
				EntityID:   c.EntityID,
				Op:         c.Op,
				Revision:   newRev,
				Seq:        seq,
				Status:     status,
			})
		}

		if _, err := tx.ExecContext(r.Context(), `
			UPDATE hub_user_sync_state SET last_seq = ?, last_pushed_at = ?, updated_at = ? WHERE user_id = ?
		`, seq, nowStr, nowStr, p.UserID); err != nil {
			return err
		}

		auditID, err := newID("aud_")
		if err != nil {
			return err
		}
		resObj := pushResponse{
			IdempotencyKey: req.IdempotencyKey,
			Replayed:       false,
			ServerSeq:      seq,
			AuditID:        auditID,
			Applied:        applied,
		}
		respBytes, err := json.Marshal(resObj)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO hub_sync_idempotency (user_id, idempotency_key, request_hash, response_json, first_seq, last_seq, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
		`, p.UserID, req.IdempotencyKey, reqHash, string(respBytes), firstSeq, seq, nowStr); err != nil {
			return err
		}
		resp = resObj
		return nil
	})
	if err != nil {
		var se *syncError
		if errors.As(err, &se) {
			writeSyncError(w, se)
			return
		}
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "sync push failed", true)
		return
	}
	h.pushCount.Add(1)
	if !resp.Replayed {
		h.broker.Publish(SyncCursorEvent{AccountID: p.UserID, Cursor: resp.ServerSeq, ByDevice: p.DeviceID, SentAt: nowStr})
	}
	writeJSON(w, http.StatusOK, resp)
}

func writeSyncError(w http.ResponseWriter, se *syncError) {
	if len(se.Conflicts) > 0 {
		payload := map[string]any{
			"server_seq": se.ServerSeq,
			"conflicts":  se.Conflicts,
			"error": apiErrorBody{
				Code:      se.Code,
				Message:   se.Message,
				Retryable: se.Retryable,
			},
		}
		if se.ServerRevision != nil {
			payload["server_revision"] = *se.ServerRevision
		}
		writeJSON(w, se.HTTPStatus, payload)
		return
	}
	writeError(w, se.HTTPStatus, se.Code, se.Message, se.Retryable)
}

type changeRecord struct {
	ChangeID        string  `json:"change_id"`
	Seq             int64   `json:"seq"`
	DeviceID        string  `json:"device_id"`
	EntityType      string  `json:"entity_type"`
	EntityID        string  `json:"entity_id"`
	Op              string  `json:"op"`
	Revision        int64   `json:"revision"`
	Status          string  `json:"status"`
	Ciphertext      string  `json:"ciphertext"`
	Nonce           string  `json:"nonce,omitempty"`
	KeyVersion      int     `json:"key_version"`
	ClientUpdatedAt *string `json:"client_updated_at,omitempty"`
	CreatedAt       string  `json:"created_at"`
}

type pullResponse struct {
	Changes   []changeRecord `json:"changes"`
	NextSeq   int64          `json:"next_seq"`
	ServerSeq int64          `json:"server_seq"`
	HasMore   bool           `json:"has_more"`
}

func (h *hubHandler) handlePull(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	q := r.URL.Query()
	var after int64
	if rawAfter := strings.TrimSpace(q.Get("after")); rawAfter != "" {
		v, err := strconv.ParseInt(rawAfter, 10, 64)
		if err != nil || v < 0 {
			writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "after must be a non-negative integer", false)
			return
		}
		after = v
	}
	limit := defaultPullLimit
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v <= 0 {
			writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "limit must be a positive integer", false)
			return
		}
		if v > maxPullLimit {
			v = maxPullLimit
		}
		limit = v
	}

	var serverSeq int64
	changes := []changeRecord{}
	err := h.store.WithReadTx(r.Context(), func(tx *sql.Tx) error {
		err := tx.QueryRowContext(r.Context(), `
			SELECT COALESCE(last_seq, 0) FROM hub_user_sync_state WHERE user_id = ?
		`, p.UserID).Scan(&serverSeq)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		rows, err := tx.QueryContext(r.Context(), `
			SELECT change_id, seq, device_id, entity_type, entity_id,
			       op, revision, status, ciphertext, nonce, key_version,
			       client_updated_at, created_at
			FROM hub_change_log
			WHERE user_id = ? AND seq > ?
			ORDER BY seq ASC
			LIMIT ?
		`, p.UserID, after, limit+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var rec changeRecord
			var clientUpdated sql.NullString
			if err := rows.Scan(
				&rec.ChangeID, &rec.Seq, &rec.DeviceID, &rec.EntityType, &rec.EntityID,
				&rec.Op, &rec.Revision, &rec.Status, &rec.Ciphertext, &rec.Nonce, &rec.KeyVersion,
				&clientUpdated, &rec.CreatedAt,
			); err != nil {
				return err
			}
			if clientUpdated.Valid {
				v := clientUpdated.String
				rec.ClientUpdatedAt = &v
			}
			changes = append(changes, rec)
		}
		return rows.Err()
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "sync pull failed", true)
		return
	}

	hasMore := false
	if len(changes) > limit {
		hasMore = true
		changes = changes[:limit]
	}
	nextSeq := after
	if len(changes) > 0 {
		nextSeq = changes[len(changes)-1].Seq
	}
	h.pullCount.Add(1)
	writeJSON(w, http.StatusOK, pullResponse{
		Changes:   changes,
		NextSeq:   nextSeq,
		ServerSeq: serverSeq,
		HasMore:   hasMore,
	})
}

type syncStateResponse struct {
	UserID         string           `json:"user_id"`
	ServerSeq      int64            `json:"server_seq"`
	TotalEntities  int64            `json:"total_entities"`
	ActiveEntities int64            `json:"active_entities"`
	VoidedEntities int64            `json:"voided_entities"`
	EntityCounts   map[string]int64 `json:"entity_counts"`
	LastPushedAt   *string          `json:"last_pushed_at"`
	DeviceCount    int64            `json:"device_count"`
}

func (h *hubHandler) handleSyncState(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	out := syncStateResponse{
		UserID:       p.UserID,
		EntityCounts: map[string]int64{},
	}
	err := h.store.WithReadTx(r.Context(), func(tx *sql.Tx) error {
		var lastPushed sql.NullString
		err := tx.QueryRowContext(r.Context(), `
			SELECT last_seq, last_pushed_at FROM hub_user_sync_state WHERE user_id = ?
		`, p.UserID).Scan(&out.ServerSeq, &lastPushed)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if lastPushed.Valid && lastPushed.String != "" {
			v := lastPushed.String
			out.LastPushedAt = &v
		}
		rows, err := tx.QueryContext(r.Context(), `
			SELECT entity_type, status, COUNT(*)
			FROM hub_sync_entities
			WHERE user_id = ?
			GROUP BY entity_type, status
		`, p.UserID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var entityType, status string
			var cnt int64
			if err := rows.Scan(&entityType, &status, &cnt); err != nil {
				return err
			}
			out.TotalEntities += cnt
			out.EntityCounts[entityType] += cnt
			if status == "voided" {
				out.VoidedEntities += cnt
			} else {
				out.ActiveEntities += cnt
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		return tx.QueryRowContext(r.Context(), `
			SELECT COUNT(*) FROM hub_devices WHERE user_id = ? AND status = 'active'
		`, p.UserID).Scan(&out.DeviceCount)
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "failed to query sync state", true)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
