package synchub

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	// DeviceLoginTTL is the validity window for a Trusted Device Approval request.
	DeviceLoginTTL = 120 * time.Second

	// DeviceLoginPollSecretHeader is the canonical header carrying the one-time poll_secret.
	DeviceLoginPollSecretHeader = "X-Yunshu-Poll-Secret"

	// DeviceLoginMaxWait bounds server-side long-poll duration on GET /v1/auth/device-login/{id}/poll.
	DeviceLoginMaxWait = 25 * time.Second
)

// DeviceLoginStartRequest is accepted by POST /v1/auth/device-login/start.
type DeviceLoginStartRequest struct {
	DeviceName     string `json:"device_name"`
	Platform       string `json:"platform"`
	ClientDeviceID string `json:"client_device_id,omitempty"`
	RequestedScope string `json:"requested_scope,omitempty"`
	SetCookie      bool   `json:"set_cookie,omitempty"`
}

// DeviceLoginStartResponse is returned by POST /v1/auth/device-login/start.
type DeviceLoginStartResponse struct {
	RequestID       string `json:"request_id"`
	UserCode        string `json:"user_code"`
	PollSecret      string `json:"poll_secret"`
	QRURI           string `json:"qr_uri"`
	ExpiresIn       int    `json:"expires_in"`
	ExpiresAt       string `json:"expires_at"`
	PollIntervalSec int    `json:"poll_interval_sec"`
}

// PendingDeviceLoginRequest represents an active pending device login request shown to the Owner.
type PendingDeviceLoginRequest struct {
	RequestID      string `json:"request_id"`
	UserCode       string `json:"user_code,omitempty"`
	DeviceName     string `json:"device_name"`
	Platform       string `json:"platform"`
	RequestedScope string `json:"requested_scope"`
	NetworkZone    string `json:"network_zone"`
	ClientIP       string `json:"client_ip"`
	UserAgent      string `json:"user_agent,omitempty"`
	CreatedAt      string `json:"created_at"`
	ExpiresAt      string `json:"expires_at"`
	Status         string `json:"status"`
	State          string `json:"state"`
}

// PendingDeviceLoginsResponse is returned by GET /v1/auth/device-login/pending.
type PendingDeviceLoginsResponse struct {
	Requests []PendingDeviceLoginRequest `json:"requests"`
}

// DecideDeviceLoginRequest is accepted by POST /v1/auth/device-login/{id}/decide.
type DecideDeviceLoginRequest struct {
	Decision         string                   `json:"decision"`
	UserCode         string                   `json:"user_code,omitempty"`
	PasskeyAssertion *PasskeyAssertionPayload `json:"passkey_assertion,omitempty"`
	ChallengeID      string                   `json:"challenge_id,omitempty"`
	StepUpToken      string                   `json:"step_up_token,omitempty"`
}

// DecideDeviceLoginResponse is returned by POST /v1/auth/device-login/{id}/decide.
type DecideDeviceLoginResponse struct {
	OK        bool   `json:"ok"`
	RequestID string `json:"request_id"`
	Status    string `json:"status"`
	State     string `json:"state"`
	DeviceID  string `json:"device_id,omitempty"`
	SessionID string `json:"session_id,omitempty"`
}

// DeviceLoginPollResponse is returned by GET /v1/auth/device-login/{id}/poll.
// On approval, both nested `session` and flattened `PairResponse` fields are populated
// for full compatibility with web/src/lib/remote-auth.ts and native CLI clients.
type DeviceLoginPollResponse struct {
	RequestID        string          `json:"request_id"`
	Status           string          `json:"status"`
	State            string          `json:"state"`
	ExpiresAt        string          `json:"expires_at,omitempty"`
	PollIntervalSec  int             `json:"poll_interval_sec,omitempty"`
	Session          *PairResponseV3 `json:"session,omitempty"`
	HubID            string          `json:"hub_id,omitempty"`
	DeviceID         string          `json:"device_id,omitempty"`
	SessionID        string          `json:"session_id,omitempty"`
	AccessToken      string          `json:"access_token,omitempty"`
	AccessExpiresAt  string          `json:"access_expires_at,omitempty"`
	RefreshToken     string          `json:"refresh_token,omitempty"`
	RefreshExpiresAt string          `json:"refresh_expires_at,omitempty"`
	WrappedDataKey   string          `json:"wrapped_data_key,omitempty"`
	WrappedKeyNonce  string          `json:"wrapped_key_nonce,omitempty"`
	HeadSeq          int64           `json:"head_seq,omitempty"`
	AuthMethod       string          `json:"auth_method,omitempty"`
	NetworkZone      string          `json:"network_zone,omitempty"`
}

// DeviceLoginRecord holds persisted metadata for a device login request.
type DeviceLoginRecord struct {
	RequestID      string
	UserCode       string
	DeviceName     string
	Platform       string
	ClientDeviceID string
	RequestedScope string
	ClientIP       string
	NetworkZone    string
	UserAgent      string
	Status         string
	ExpiresAt      string
	CreatedAt      string
}

func generateDeviceUserCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return "", err
	}
	v := n.Int64()
	return fmt.Sprintf("%03d-%03d", v/1000, v%1000), nil
}

func normalizeUserCodeDigits(raw string) string {
	var b strings.Builder
	b.Grow(6)
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c >= '0' && c <= '9' {
			b.WriteByte(c)
		}
	}
	return b.String()
}

// CreateDeviceLoginRequest creates a new pending Trusted Device Approval request (TTL 120s).
// Only SHA-256(poll_secret) is persisted; plaintext poll_secret is returned once to the caller.
func (s *HubStore) CreateDeviceLoginRequest(ctx context.Context, req DeviceLoginStartRequest, clientIP, userAgent string) (DeviceLoginStartResponse, DeviceLoginRecord, error) {
	if _, err := s.GetMeta(ctx); err != nil {
		return DeviceLoginStartResponse{}, DeviceLoginRecord{}, err
	}

	name := strings.TrimSpace(req.DeviceName)
	if name == "" {
		name = "Yunshu Client"
	}
	if len(name) > 128 {
		name = name[:128]
	}
	plat := strings.TrimSpace(req.Platform)
	if plat == "" {
		plat = "unknown"
	}
	if len(plat) > 64 {
		plat = plat[:64]
	}
	scope := strings.TrimSpace(req.RequestedScope)
	if scope == "" {
		scope = "full"
	}
	if len(scope) > 64 {
		scope = scope[:64]
	}
	cid := strings.TrimSpace(req.ClientDeviceID)
	ip := strings.TrimSpace(clientIP)
	zone := ClassifyNetworkZone(ip)
	ua := sanitizeUserAgent(userAgent)

	requestID, err := RandomPrefixedID("dlr_")
	if err != nil {
		return DeviceLoginStartResponse{}, DeviceLoginRecord{}, err
	}
	userCode, err := generateDeviceUserCode()
	if err != nil {
		return DeviceLoginStartResponse{}, DeviceLoginRecord{}, err
	}
	pollSecret, err := RandomToken(32)
	if err != nil {
		return DeviceLoginStartResponse{}, DeviceLoginRecord{}, err
	}

	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	expStr := now.Add(DeviceLoginTTL).Format(time.RFC3339)

	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO device_login_requests (
			request_id, user_code, poll_secret_hash, device_name, platform, client_device_id,
			requested_scope, client_ip, network_zone, user_agent, status,
			decided_by_device_id, decided_by_session_id, decided_at,
			issued_session_id, issued_payload_json, expires_at, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', '', '', '', '', ?, ?)`,
		requestID, userCode, HashToken(pollSecret), name, plat, cid,
		scope, ip, zone, ua, expStr, nowStr,
	); err != nil {
		return DeviceLoginStartResponse{}, DeviceLoginRecord{}, err
	}

	qrURI := fmt.Sprintf("yunshu-approve://v3?request_id=%s&code=%s", url.QueryEscape(requestID), url.QueryEscape(userCode))

	resp := DeviceLoginStartResponse{
		RequestID:       requestID,
		UserCode:        userCode,
		PollSecret:      pollSecret,
		QRURI:           qrURI,
		ExpiresIn:       int(DeviceLoginTTL.Seconds()),
		ExpiresAt:       expStr,
		PollIntervalSec: 2,
	}
	rec := DeviceLoginRecord{
		RequestID:      requestID,
		UserCode:       userCode,
		DeviceName:     name,
		Platform:       plat,
		ClientDeviceID: cid,
		RequestedScope: scope,
		ClientIP:       ip,
		NetworkZone:    zone,
		UserAgent:      ua,
		Status:         "pending",
		ExpiresAt:      expStr,
		CreatedAt:      nowStr,
	}
	return resp, rec, nil
}

// ListPendingDeviceLogins returns all active, unexpired pending device login requests
// (never exposing poll_secret or poll_secret_hash).
func (s *HubStore) ListPendingDeviceLogins(ctx context.Context) ([]PendingDeviceLoginRequest, error) {
	now := s.nowShanghai()
	rows, err := s.db.QueryContext(ctx, `
		SELECT request_id, user_code, device_name, platform, requested_scope,
		       network_zone, client_ip, user_agent, created_at, expires_at, status
		FROM device_login_requests
		WHERE status = 'pending'
		ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]PendingDeviceLoginRequest, 0, 4)
	var expiredIDs []string
	for rows.Next() {
		var item PendingDeviceLoginRequest
		if err := rows.Scan(
			&item.RequestID, &item.UserCode, &item.DeviceName, &item.Platform,
			&item.RequestedScope, &item.NetworkZone, &item.ClientIP, &item.UserAgent,
			&item.CreatedAt, &item.ExpiresAt, &item.Status,
		); err != nil {
			return nil, err
		}
		expTime, perr := time.Parse(time.RFC3339, item.ExpiresAt)
		if perr != nil || !now.Before(expTime) {
			expiredIDs = append(expiredIDs, item.RequestID)
			continue
		}
		item.State = item.Status
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, id := range expiredIDs {
		_, _ = s.db.ExecContext(ctx, `UPDATE device_login_requests SET status = 'expired' WHERE request_id = ? AND status = 'pending'`, id)
	}
	return out, nil
}

// DecideDeviceLogin approves or rejects a pending device login request.
// On approve, user_code digits are verified in constant time and a new device_session
// (auth_method="device_approve") is atomically minted inside the same transaction.
func (s *HubStore) DecideDeviceLogin(ctx context.Context, requestID, decision, userCode, approverDeviceID, approverSessionID string) (DecideDeviceLoginResponse, DeviceLoginRecord, error) {
	id := strings.TrimSpace(requestID)
	dec := strings.TrimSpace(decision)
	if id == "" || (dec != "approve" && dec != "reject") {
		return DecideDeviceLoginResponse{}, DeviceLoginRecord{}, fmt.Errorf("%w: decision must be approve or reject", ErrInvalidArgument)
	}

	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return DecideDeviceLoginResponse{}, DeviceLoginRecord{}, err
	}
	defer tx.Rollback()

	var rec DeviceLoginRecord
	err = tx.QueryRowContext(ctx, `
		SELECT request_id, user_code, device_name, platform, client_device_id,
		       requested_scope, client_ip, network_zone, user_agent, status, expires_at, created_at
		FROM device_login_requests
		WHERE request_id = ?`, id).Scan(
		&rec.RequestID, &rec.UserCode, &rec.DeviceName, &rec.Platform, &rec.ClientDeviceID,
		&rec.RequestedScope, &rec.ClientIP, &rec.NetworkZone, &rec.UserAgent, &rec.Status, &rec.ExpiresAt, &rec.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return DecideDeviceLoginResponse{}, DeviceLoginRecord{}, ErrNotFound
	}
	if err != nil {
		return DecideDeviceLoginResponse{}, DeviceLoginRecord{}, err
	}
	if rec.Status != "pending" {
		return DecideDeviceLoginResponse{}, rec, fmt.Errorf("%w: device login request is already %s", ErrConflict, rec.Status)
	}

	expTime, perr := time.Parse(time.RFC3339, rec.ExpiresAt)
	if perr != nil || !now.Before(expTime) {
		_, _ = tx.ExecContext(ctx, `UPDATE device_login_requests SET status = 'expired' WHERE request_id = ? AND status = 'pending'`, id)
		_ = tx.Commit()
		return DecideDeviceLoginResponse{}, rec, fmt.Errorf("%w: device login request has expired", ErrConflict)
	}

	if dec == "reject" {
		res, err := tx.ExecContext(ctx, `
			UPDATE device_login_requests
			SET status = 'rejected', decided_by_device_id = ?, decided_by_session_id = ?, decided_at = ?
			WHERE request_id = ? AND status = 'pending'`,
			approverDeviceID, approverSessionID, nowStr, id,
		)
		if err != nil {
			return DecideDeviceLoginResponse{}, rec, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return DecideDeviceLoginResponse{}, rec, fmt.Errorf("%w: device login request state changed", ErrConflict)
		}
		if err := tx.Commit(); err != nil {
			return DecideDeviceLoginResponse{}, rec, err
		}
		rec.Status = "rejected"
		return DecideDeviceLoginResponse{
			OK:        true,
			RequestID: id,
			Status:    "rejected",
			State:     "rejected",
		}, rec, nil
	}

	// Approve: MUST verify 6-digit user_code in constant time.
	gotDigits := normalizeUserCodeDigits(userCode)
	wantDigits := normalizeUserCodeDigits(rec.UserCode)
	if len(gotDigits) != 6 || len(wantDigits) != 6 || subtle.ConstantTimeCompare([]byte(gotDigits), []byte(wantDigits)) != 1 {
		return DecideDeviceLoginResponse{}, rec, ErrAuthInvalid
	}

	pairResp, _, err := registerDeviceAndSessionTx(ctx, tx, s, RegisterSessionOptions{
		DeviceName:     rec.DeviceName,
		Platform:       rec.Platform,
		ClientDeviceID: rec.ClientDeviceID,
		ClientIP:       rec.ClientIP,
		UserAgent:      rec.UserAgent,
		AuthMethod:     "device_approve",
	})
	if err != nil {
		return DecideDeviceLoginResponse{}, rec, err
	}

	payloadJSON, err := json.Marshal(pairResp)
	if err != nil {
		return DecideDeviceLoginResponse{}, rec, err
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE device_login_requests
		SET status = 'approved',
		    decided_by_device_id = ?,
		    decided_by_session_id = ?,
		    decided_at = ?,
		    issued_session_id = ?,
		    issued_payload_json = ?
		WHERE request_id = ? AND status = 'pending'`,
		approverDeviceID, approverSessionID, nowStr, pairResp.SessionID, string(payloadJSON), id,
	)
	if err != nil {
		return DecideDeviceLoginResponse{}, rec, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return DecideDeviceLoginResponse{}, rec, fmt.Errorf("%w: device login request state changed", ErrConflict)
	}
	if err := tx.Commit(); err != nil {
		return DecideDeviceLoginResponse{}, rec, err
	}
	rec.Status = "approved"
	return DecideDeviceLoginResponse{
		OK:        true,
		RequestID: id,
		Status:    "approved",
		State:     "approved",
		DeviceID:  pairResp.DeviceID,
		SessionID: pairResp.SessionID,
	}, rec, nil
}

// PollDeviceLogin checks the status of a device login request using the one-time poll_secret.
// On `approved`, it atomically marks the request `consumed`, wipes issued_payload_json,
// and returns the minted PairResponse exactly once; any subsequent poll returns ErrAuthInvalid.
func (s *HubStore) PollDeviceLogin(ctx context.Context, requestID, pollSecret string) (DeviceLoginPollResponse, error) {
	id := strings.TrimSpace(requestID)
	secret := strings.TrimSpace(pollSecret)
	if id == "" || secret == "" {
		return DeviceLoginPollResponse{}, ErrAuthInvalid
	}
	secretHash := HashToken(secret)
	now := s.nowShanghai()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return DeviceLoginPollResponse{}, err
	}
	defer tx.Rollback()

	var storedHash, status, expiresAt, decidedAt, payloadJSON, networkZone string
	err = tx.QueryRowContext(ctx, `
		SELECT poll_secret_hash, status, expires_at, decided_at, issued_payload_json, network_zone
		FROM device_login_requests
		WHERE request_id = ?`, id).Scan(
		&storedHash, &status, &expiresAt, &decidedAt, &payloadJSON, &networkZone,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return DeviceLoginPollResponse{}, ErrAuthInvalid
	}
	if err != nil {
		return DeviceLoginPollResponse{}, err
	}
	if subtle.ConstantTimeCompare([]byte(storedHash), []byte(secretHash)) != 1 {
		return DeviceLoginPollResponse{}, ErrAuthInvalid
	}

	switch status {
	case "consumed":
		// Poll secret already burned: reject replay strictly.
		return DeviceLoginPollResponse{}, ErrAuthInvalid
	case "rejected":
		return DeviceLoginPollResponse{
			RequestID: id,
			Status:    "rejected",
			State:     "rejected",
			ExpiresAt: expiresAt,
		}, nil
	case "expired":
		return DeviceLoginPollResponse{
			RequestID: id,
			Status:    "expired",
			State:     "expired",
			ExpiresAt: expiresAt,
		}, nil
	case "pending":
		expTime, perr := time.Parse(time.RFC3339, expiresAt)
		if perr != nil || !now.Before(expTime) {
			_, _ = tx.ExecContext(ctx, `UPDATE device_login_requests SET status = 'expired' WHERE request_id = ? AND status = 'pending'`, id)
			if err := tx.Commit(); err != nil {
				return DeviceLoginPollResponse{}, err
			}
			return DeviceLoginPollResponse{
				RequestID: id,
				Status:    "expired",
				State:     "expired",
				ExpiresAt: expiresAt,
			}, nil
		}
		return DeviceLoginPollResponse{
			RequestID:       id,
			Status:          "pending",
			State:           "pending",
			ExpiresAt:       expiresAt,
			PollIntervalSec: 2,
		}, nil
	case "approved":
		// Allow claiming an approved request until max(expires_at, decided_at+60s).
		expTime, _ := time.Parse(time.RFC3339, expiresAt)
		claimDeadline := expTime
		if dt, derr := time.Parse(time.RFC3339, decidedAt); derr == nil {
			if grace := dt.Add(60 * time.Second); grace.After(claimDeadline) {
				claimDeadline = grace
			}
		}
		if !claimDeadline.IsZero() && !now.Before(claimDeadline) {
			_, _ = tx.ExecContext(ctx, `UPDATE device_login_requests SET status = 'expired', issued_payload_json = '' WHERE request_id = ? AND status = 'approved'`, id)
			_ = tx.Commit()
			return DeviceLoginPollResponse{
				RequestID: id,
				Status:    "expired",
				State:     "expired",
				ExpiresAt: expiresAt,
			}, nil
		}
		var pairResp PairResponse
		if err := json.Unmarshal([]byte(payloadJSON), &pairResp); err != nil || pairResp.AccessToken == "" {
			return DeviceLoginPollResponse{}, ErrAuthInvalid
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE device_login_requests
			SET status = 'consumed', issued_payload_json = ''
			WHERE request_id = ? AND status = 'approved' AND poll_secret_hash = ?`,
			id, storedHash,
		)
		if err != nil {
			return DeviceLoginPollResponse{}, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return DeviceLoginPollResponse{}, ErrAuthInvalid
		}
		if err := tx.Commit(); err != nil {
			return DeviceLoginPollResponse{}, err
		}
		v3 := PairResponseV3{
			PairResponse: pairResp,
			AuthMethod:   "device_approve",
			NetworkZone:  networkZone,
			PasskeyUsed:  false,
		}
		return DeviceLoginPollResponse{
			RequestID:        id,
			Status:           "approved",
			State:            "approved",
			ExpiresAt:        expiresAt,
			Session:          &v3,
			HubID:            pairResp.HubID,
			DeviceID:         pairResp.DeviceID,
			SessionID:        pairResp.SessionID,
			AccessToken:      pairResp.AccessToken,
			AccessExpiresAt:  pairResp.AccessExpiresAt,
			RefreshToken:     pairResp.RefreshToken,
			RefreshExpiresAt: pairResp.RefreshExpiresAt,
			WrappedDataKey:   pairResp.WrappedDataKey,
			WrappedKeyNonce:  pairResp.WrappedKeyNonce,
			HeadSeq:          pairResp.HeadSeq,
			AuthMethod:       "device_approve",
			NetworkZone:      networkZone,
		}, nil
	default:
		return DeviceLoginPollResponse{}, ErrAuthInvalid
	}
}

func (h *Handler) subscribeDeviceLogin(requestID string) (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	h.deviceLoginMu.Lock()
	if h.deviceLoginWaiters == nil {
		h.deviceLoginWaiters = make(map[string]map[chan struct{}]struct{})
	}
	if h.deviceLoginWaiters[requestID] == nil {
		h.deviceLoginWaiters[requestID] = make(map[chan struct{}]struct{})
	}
	h.deviceLoginWaiters[requestID][ch] = struct{}{}
	h.deviceLoginMu.Unlock()

	unsub := func() {
		h.deviceLoginMu.Lock()
		if set, ok := h.deviceLoginWaiters[requestID]; ok {
			delete(set, ch)
			if len(set) == 0 {
				delete(h.deviceLoginWaiters, requestID)
			}
		}
		h.deviceLoginMu.Unlock()
	}
	return ch, unsub
}

func (h *Handler) notifyDeviceLogin(requestID string) {
	h.deviceLoginMu.Lock()
	set := h.deviceLoginWaiters[requestID]
	delete(h.deviceLoginWaiters, requestID)
	h.deviceLoginMu.Unlock()
	for ch := range set {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

func parseWaitDuration(raw string, maxDur time.Duration) time.Duration {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0
	}
	var d time.Duration
	if parsed, err := time.ParseDuration(s); err == nil {
		d = parsed
	} else if secs, err := strconv.Atoi(s); err == nil && secs > 0 {
		d = time.Duration(secs) * time.Second
	}
	if d <= 0 {
		return 0
	}
	if d > maxDur {
		return maxDur
	}
	return d
}

func parseTruthyQueryParam(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes":
		return true
	default:
		return false
	}
}

func (h *Handler) handleDeviceLoginStart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	ip := ClientIP(r)
	if ok, retryAfter := h.requestLimiter.Allow("device_login_start:" + ip); !ok {
		w.Header().Set("Retry-After", RetryAfterSeconds(retryAfter))
		WriteError(w, http.StatusTooManyRequests, CodeRateLimited, "too many device login requests; please retry later")
		return
	}

	var req DeviceLoginStartRequest
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}

	resp, rec, err := h.store.CreateDeviceLoginRequest(r.Context(), req, ip, r.UserAgent())
	if errors.Is(err, ErrVaultNotInit) {
		WriteError(w, http.StatusServiceUnavailable, CodeInternal, "vault is not initialized")
		return
	}
	if err != nil {
		writeMappedError(w, err)
		return
	}

	if h.broker != nil {
		h.broker.Publish(Event{
			Type: EventDeviceLoginRequested,
			Payload: map[string]any{
				"request_id":      rec.RequestID,
				"user_code":       rec.UserCode,
				"device_name":     rec.DeviceName,
				"platform":        rec.Platform,
				"client_ip":       rec.ClientIP,
				"network_zone":    rec.NetworkZone,
				"user_agent":      rec.UserAgent,
				"requested_scope": rec.RequestedScope,
				"created_at":      rec.CreatedAt,
				"expires_at":      rec.ExpiresAt,
			},
		})
	}
	WriteJSON(w, http.StatusCreated, resp)
}

func (h *Handler) handleDeviceLoginPoll(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if strings.Contains(r.URL.EscapedPath(), "..") || strings.Contains(strings.ToLower(r.URL.EscapedPath()), "%2f") {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid request_id")
		return
	}
	trimmed := strings.TrimPrefix(r.URL.Path, "/v1/auth/device-login/")
	requestID := strings.TrimSuffix(trimmed, "/poll")
	if !isSafePathSegment(requestID) {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid request_id")
		return
	}

	pollSecret := strings.TrimSpace(r.Header.Get(DeviceLoginPollSecretHeader))
	if pollSecret == "" {
		pollSecret = strings.TrimSpace(r.URL.Query().Get("poll_secret"))
	}
	if pollSecret == "" {
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "poll_secret is required")
		return
	}

	waitDur := parseWaitDuration(r.URL.Query().Get("wait"), DeviceLoginMaxWait)

	// Subscribe before first poll so we never miss a concurrent /decide transition.
	var waitCh <-chan struct{}
	var unsub func()
	if waitDur > 0 {
		waitCh, unsub = h.subscribeDeviceLogin(requestID)
		defer unsub()
	}

	res, err := h.store.PollDeviceLogin(r.Context(), requestID, pollSecret)
	if err != nil {
		writeMappedError(w, err)
		return
	}

	if res.Status == "pending" && waitDur > 0 {
		timer := time.NewTimer(waitDur)
		defer timer.Stop()
		select {
		case <-waitCh:
			res, err = h.store.PollDeviceLogin(r.Context(), requestID, pollSecret)
			if err != nil {
				writeMappedError(w, err)
				return
			}
		case <-timer.C:
			res, err = h.store.PollDeviceLogin(r.Context(), requestID, pollSecret)
			if err != nil {
				writeMappedError(w, err)
				return
			}
		case <-r.Context().Done():
			return
		}
	}

	if res.Status == "approved" && res.Session != nil && parseTruthyQueryParam(r.URL.Query().Get("set_cookie")) {
		if meta, merr := h.store.GetMeta(r.Context()); merr == nil && meta.WebEnabled {
			setSessionCookies(w, r, res.Session.AccessToken, res.Session.RefreshToken, h.store.accessTTL, h.store.refreshTTL)
		}
	}

	WriteJSON(w, http.StatusOK, res)
}

func (h *Handler) handleDeviceLoginPending(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if _, err := h.AuthenticateRequest(r); err != nil {
		writeAuthError(w, err)
		return
	}
	list, err := h.store.ListPendingDeviceLogins(r.Context())
	if err != nil {
		writeMappedError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, PendingDeviceLoginsResponse{Requests: list})
}

func (h *Handler) handleDeviceLoginDecide(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	if strings.Contains(r.URL.EscapedPath(), "..") || strings.Contains(strings.ToLower(r.URL.EscapedPath()), "%2f") {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid request_id")
		return
	}
	trimmed := strings.TrimPrefix(r.URL.Path, "/v1/auth/device-login/")
	requestID := strings.TrimSuffix(trimmed, "/decide")
	if !isSafePathSegment(requestID) {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid request_id")
		return
	}

	var req DecideDeviceLoginRequest
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}

	if req.Decision == "approve" {
		if strings.TrimSpace(req.StepUpToken) != "" {
			if err := h.store.VerifyStepUpToken(r.Context(), p.SessionID, req.StepUpToken); err != nil {
				writeMappedError(w, err)
				return
			}
		} else if req.PasskeyAssertion != nil {
			if err := h.store.VerifyPasskeyStepUpAssertion(r.Context(), p.SessionID, req.ChallengeID, *req.PasskeyAssertion, h.effectiveWebAuthnOrigins()); err != nil {
				writeMappedError(w, err)
				return
			}
		}
	}

	resp, rec, err := h.store.DecideDeviceLogin(r.Context(), requestID, req.Decision, req.UserCode, p.DeviceID, p.SessionID)
	if err != nil {
		writeMappedError(w, err)
		return
	}

	h.notifyDeviceLogin(requestID)

	eventType := "device_login_rejected"
	if resp.Status == "approved" {
		eventType = "device_login_approved"
	}
	h.recordAndEmitSecurityEvent(r.Context(), eventType, "info", PrincipalDeviceSession, p.DeviceID, p.ActorLabel, ClientIP(r), map[string]any{
		"request_id":         requestID,
		"target_device_name": rec.DeviceName,
		"target_platform":    rec.Platform,
		"target_ip":          rec.ClientIP,
		"target_zone":        rec.NetworkZone,
		"issued_device_id":   resp.DeviceID,
		"issued_session_id":  resp.SessionID,
	})

	WriteJSON(w, http.StatusOK, resp)
}
