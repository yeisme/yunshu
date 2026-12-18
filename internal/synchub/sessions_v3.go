package synchub

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// RegisterSessionOptions carries device and session metadata for v3 session issuance.
type RegisterSessionOptions struct {
	DeviceName      string
	Platform        string
	ClientDeviceID  string
	ClientIP        string
	UserAgent       string
	AuthMethod      string // "proof" | "device_approve" | "passkey" | "legacy"
	WrappedDataKey  string
	WrappedKeyNonce string
}

// SessionRecord describes an active device session returned by GET /v1/sessions.
type SessionRecord struct {
	SessionID        string `json:"session_id"`
	DeviceID         string `json:"device_id"`
	DeviceName       string `json:"device_name"`
	Platform         string `json:"platform"`
	AuthMethod       string `json:"auth_method"`
	NetworkZone      string `json:"network_zone"`
	ClientIP         string `json:"client_ip"`
	UserAgent        string `json:"user_agent,omitempty"`
	PasskeyUsed      bool   `json:"passkey_used"`
	CreatedAt        string `json:"created_at"`
	LastUsedAt       string `json:"last_used_at"`
	LastSeenAt       string `json:"last_seen_at"`
	AccessExpiresAt  string `json:"access_expires_at"`
	RefreshExpiresAt string `json:"refresh_expires_at"`
	ExpiresAt        string `json:"expires_at"`
	Status           string `json:"status"`
	Current          bool   `json:"current"`
}

// ListSessionsResponse is returned by GET /v1/sessions.
type ListSessionsResponse struct {
	Sessions []SessionRecord `json:"sessions"`
}

// RevokeSessionResponse is returned by POST /v1/sessions/{session_id}/revoke.
type RevokeSessionResponse struct {
	OK        bool   `json:"ok"`
	SessionID string `json:"session_id"`
	Status    string `json:"status"`
}

// RevokeOtherSessionsResponse is returned by POST /v1/sessions/revoke-others.
type RevokeOtherSessionsResponse struct {
	OK           bool `json:"ok"`
	RevokedCount int  `json:"revoked_count"`
}

// RevokedSessionRef identifies a revoked session and its owning device for SSE notification.
type RevokedSessionRef struct {
	SessionID string
	DeviceID  string
}

func sanitizeUserAgent(ua string) string {
	trimmed := strings.TrimSpace(ua)
	if len(trimmed) > 512 {
		trimmed = trimmed[:512]
	}
	return trimmed
}

func normalizeAuthMethod(method string) string {
	switch strings.TrimSpace(method) {
	case "proof", "device_approve", "passkey", "legacy":
		return strings.TrimSpace(method)
	default:
		return "proof"
	}
}

func registerDeviceAndSessionTx(ctx context.Context, tx *sql.Tx, s *HubStore, opts RegisterSessionOptions) (PairResponse, bool, error) {
	name := strings.TrimSpace(opts.DeviceName)
	if name == "" {
		name = "Yunshu Client"
	}
	if len(name) > 128 {
		name = name[:128]
	}
	plat := strings.TrimSpace(opts.Platform)
	if plat == "" {
		plat = "unknown"
	}
	if len(plat) > 64 {
		plat = plat[:64]
	}
	cid := strings.TrimSpace(opts.ClientDeviceID)
	ip := strings.TrimSpace(opts.ClientIP)
	ua := sanitizeUserAgent(opts.UserAgent)
	authMethod := normalizeAuthMethod(opts.AuthMethod)
	zone := ClassifyNetworkZone(ip)

	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	accessExp := now.Add(s.accessTTL).Format(time.RFC3339)
	refreshExp := now.Add(s.refreshTTL).Format(time.RFC3339)

	rawAccess, err := RandomToken(32)
	if err != nil {
		return PairResponse{}, false, err
	}
	rawRefresh, err := RandomToken(32)
	if err != nil {
		return PairResponse{}, false, err
	}
	accessToken := SessionAccessTokenPrefix + rawAccess
	refreshToken := SessionRefreshTokenPrefix + rawRefresh

	sessionID, err := RandomPrefixedID("ses_")
	if err != nil {
		return PairResponse{}, false, err
	}

	var hubID, curWrapped, curNonce string
	err = tx.QueryRowContext(ctx, `SELECT hub_id, wrapped_data_key, wrapped_key_nonce FROM vault_meta WHERE id = 1`).Scan(&hubID, &curWrapped, &curNonce)
	if errors.Is(err, sql.ErrNoRows) {
		return PairResponse{}, false, ErrVaultNotInit
	}
	if err != nil {
		return PairResponse{}, false, err
	}

	if curWrapped == "" && strings.TrimSpace(opts.WrappedDataKey) != "" && strings.TrimSpace(opts.WrappedKeyNonce) != "" {
		if _, err := base64.RawURLEncoding.DecodeString(opts.WrappedDataKey); err != nil {
			return PairResponse{}, false, fmt.Errorf("%w: invalid wrapped_data_key", ErrInvalidArgument)
		}
		if nb, err := base64.RawURLEncoding.DecodeString(opts.WrappedKeyNonce); err != nil || len(nb) != 12 {
			return PairResponse{}, false, fmt.Errorf("%w: invalid wrapped_key_nonce", ErrInvalidArgument)
		}
		newHash := SHA256Hex([]byte(opts.WrappedDataKey + "|" + opts.WrappedKeyNonce))
		if _, err := tx.ExecContext(ctx, `
			UPDATE vault_meta
			SET wrapped_data_key = ?, wrapped_key_nonce = ?, wrapped_key_hash = ?, updated_at = ?
			WHERE id = 1`,
			opts.WrappedDataKey, opts.WrappedKeyNonce, newHash, nowStr,
		); err != nil {
			return PairResponse{}, false, err
		}
		curWrapped = opts.WrappedDataKey
		curNonce = opts.WrappedKeyNonce
	}

	var deviceID string
	if cid != "" {
		err = tx.QueryRowContext(ctx, `
			SELECT device_id FROM devices
			WHERE client_device_id = ? AND status = 'active'
			LIMIT 1`, cid).Scan(&deviceID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return PairResponse{}, false, err
		}
	}
	isNewDevice := false
	if deviceID == "" {
		isNewDevice = true
		deviceID, err = RandomPrefixedID("dev_")
		if err != nil {
			return PairResponse{}, false, err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO devices (device_id, client_device_id, device_name, platform, status, created_at, last_seen_at, last_ip, revoked_at)
			VALUES (?, ?, ?, ?, 'active', ?, ?, ?, '')`,
			deviceID, cid, name, plat, nowStr, nowStr, ip,
		); err != nil {
			return PairResponse{}, false, err
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE devices
			SET device_name = ?, platform = ?, last_seen_at = ?, last_ip = ?
			WHERE device_id = ?`,
			name, plat, nowStr, ip, deviceID,
		); err != nil {
			return PairResponse{}, false, err
		}
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO sessions (session_id, device_id, access_token_hash, access_expires_at, refresh_token_hash, refresh_expires_at, status, auth_method, network_zone, client_ip, user_agent, created_at, last_used_at, revoked_at)
		VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, '')`,
		sessionID, deviceID, HashToken(accessToken), accessExp, HashToken(refreshToken), refreshExp,
		authMethod, zone, ip, ua, nowStr, nowStr,
	); err != nil {
		return PairResponse{}, false, err
	}

	var headSeq int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM sync_envelopes`).Scan(&headSeq); err != nil {
		return PairResponse{}, false, err
	}

	return PairResponse{
		HubID:            hubID,
		DeviceID:         deviceID,
		SessionID:        sessionID,
		AccessToken:      accessToken,
		AccessExpiresAt:  accessExp,
		RefreshToken:     refreshToken,
		RefreshExpiresAt: refreshExp,
		WrappedDataKey:   curWrapped,
		WrappedKeyNonce:  curNonce,
		HeadSeq:          headSeq,
	}, isNewDevice, nil
}

// RegisterDeviceAndSessionWithMeta registers (or updates) a device and creates a v3 session
// populated with auth_method, network_zone, client_ip, and user_agent metadata.
func (s *HubStore) RegisterDeviceAndSessionWithMeta(ctx context.Context, opts RegisterSessionOptions) (PairResponse, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PairResponse{}, false, err
	}
	defer tx.Rollback()

	resp, isNewDevice, err := registerDeviceAndSessionTx(ctx, tx, s, opts)
	if err != nil {
		return PairResponse{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return PairResponse{}, false, err
	}
	return resp, isNewDevice, nil
}

// ListSessions returns active unexpired sessions ordered by most recently used.
func (s *HubStore) ListSessions(ctx context.Context, currentSessionID string) ([]SessionRecord, error) {
	now := s.nowShanghai()
	rows, err := s.db.QueryContext(ctx, `
		SELECT s.session_id, s.device_id, d.device_name, d.platform, s.auth_method,
		       s.network_zone, s.client_ip, s.user_agent, s.created_at, s.last_used_at,
		       s.access_expires_at, s.refresh_expires_at, s.status
		FROM sessions s
		JOIN devices d ON d.device_id = s.device_id
		WHERE s.status = 'active' AND d.status = 'active'
		ORDER BY s.last_used_at DESC, s.created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SessionRecord, 0, 8)
	for rows.Next() {
		var rec SessionRecord
		if err := rows.Scan(
			&rec.SessionID, &rec.DeviceID, &rec.DeviceName, &rec.Platform, &rec.AuthMethod,
			&rec.NetworkZone, &rec.ClientIP, &rec.UserAgent, &rec.CreatedAt, &rec.LastUsedAt,
			&rec.AccessExpiresAt, &rec.RefreshExpiresAt, &rec.Status,
		); err != nil {
			return nil, err
		}
		if expTime, perr := time.Parse(time.RFC3339, rec.RefreshExpiresAt); perr == nil && !now.Before(expTime) {
			continue
		}
		rec.LastSeenAt = rec.LastUsedAt
		rec.ExpiresAt = rec.RefreshExpiresAt
		rec.PasskeyUsed = rec.AuthMethod == "passkey"
		rec.Current = currentSessionID != "" && rec.SessionID == currentSessionID
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// RevokeSessionWithDevice revokes a single session by ID and returns its owning device_id.
func (s *HubStore) RevokeSessionWithDevice(ctx context.Context, sessionID string) (string, error) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return "", fmt.Errorf("%w: session_id is required", ErrInvalidArgument)
	}
	nowStr := s.nowShanghai().Format(time.RFC3339)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()

	var deviceID string
	err = tx.QueryRowContext(ctx, `SELECT device_id FROM sessions WHERE session_id = ?`, sid).Scan(&deviceID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE sessions
		SET status = 'revoked', revoked_at = CASE WHEN revoked_at = '' THEN ? ELSE revoked_at END
		WHERE session_id = ? AND status = 'active'`,
		nowStr, sid,
	); err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return deviceID, nil
}

// RevokeOtherSessions revokes all active sessions except keepSessionID and returns the revoked refs.
func (s *HubStore) RevokeOtherSessions(ctx context.Context, keepSessionID string) ([]RevokedSessionRef, error) {
	keep := strings.TrimSpace(keepSessionID)
	if keep == "" {
		return nil, fmt.Errorf("%w: current session_id is required", ErrInvalidArgument)
	}
	nowStr := s.nowShanghai().Format(time.RFC3339)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	rows, err := tx.QueryContext(ctx, `
		SELECT session_id, device_id
		FROM sessions
		WHERE status = 'active' AND session_id != ?`, keep)
	if err != nil {
		return nil, err
	}
	revoked := make([]RevokedSessionRef, 0)
	for rows.Next() {
		var ref RevokedSessionRef
		if err := rows.Scan(&ref.SessionID, &ref.DeviceID); err != nil {
			_ = rows.Close()
			return nil, err
		}
		revoked = append(revoked, ref)
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if len(revoked) > 0 {
		if _, err := tx.ExecContext(ctx, `
			UPDATE sessions
			SET status = 'revoked', revoked_at = ?
			WHERE status = 'active' AND session_id != ?`,
			nowStr, keep,
		); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return revoked, nil
}

func isSafePathSegment(id string) bool {
	s := strings.TrimSpace(id)
	if s == "" || s == "." || s == ".." || len(s) > 256 {
		return false
	}
	if strings.ContainsAny(s, "/\\") || strings.Contains(s, "..") {
		return false
	}
	return true
}

func (h *Handler) handleListSessions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	sessions, err := h.store.ListSessions(r.Context(), p.SessionID)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, ListSessionsResponse{Sessions: sessions})
}

func (h *Handler) handleRevokeSession(w http.ResponseWriter, r *http.Request) {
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
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid session_id")
		return
	}
	trimmed := strings.TrimPrefix(r.URL.Path, "/v1/sessions/")
	sessionID := strings.TrimSuffix(trimmed, "/revoke")
	if !isSafePathSegment(sessionID) {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid session_id")
		return
	}

	targetDeviceID, err := h.store.RevokeSessionWithDevice(r.Context(), sessionID)
	if err != nil {
		writeMappedError(w, err)
		return
	}

	h.broker.Publish(Event{
		Type:     EventDeviceRevoked,
		DeviceID: targetDeviceID,
		Payload: map[string]any{
			"device_id":  targetDeviceID,
			"session_id": sessionID,
		},
	})
	h.recordAndEmitSecurityEvent(r.Context(), "session_revoked", "info", PrincipalDeviceSession, p.DeviceID, p.ActorLabel, ClientIP(r), map[string]any{
		"revoked_session_id": sessionID,
		"revoked_device_id":  targetDeviceID,
	})
	if sessionID == p.SessionID {
		clearSessionCookies(w, r)
	}
	WriteJSON(w, http.StatusOK, RevokeSessionResponse{
		OK:        true,
		SessionID: sessionID,
		Status:    "revoked",
	})
}

func (h *Handler) handleRevokeOtherSessions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	revoked, err := h.store.RevokeOtherSessions(r.Context(), p.SessionID)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	for _, ref := range revoked {
		h.broker.Publish(Event{
			Type:     EventDeviceRevoked,
			DeviceID: ref.DeviceID,
			Payload: map[string]any{
				"device_id":  ref.DeviceID,
				"session_id": ref.SessionID,
			},
		})
	}
	if len(revoked) > 0 {
		h.recordAndEmitSecurityEvent(r.Context(), "other_sessions_revoked", "info", PrincipalDeviceSession, p.DeviceID, p.ActorLabel, ClientIP(r), map[string]any{
			"revoked_count":   len(revoked),
			"kept_session_id": p.SessionID,
		})
	}
	WriteJSON(w, http.StatusOK, RevokeOtherSessionsResponse{
		OK:           true,
		RevokedCount: len(revoked),
	})
}
