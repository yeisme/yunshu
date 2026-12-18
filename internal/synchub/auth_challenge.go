package synchub

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

const (
	// PairV3HMACPrefix is the domain separator for zero-plaintext challenge-response proofs.
	// Must match web/src/lib/remote-auth.ts:PAIR_V3_HMAC_PREFIX byte-for-byte.
	PairV3HMACPrefix = "yunshu-pair-v3|"

	// LoginChallengeTTL is the lifetime of a single-use login challenge nonce.
	LoginChallengeTTL = 90 * time.Second
)

// AuthChallengeRequest is the optional request body accepted by POST /v1/auth/challenge.
type AuthChallengeRequest struct {
	ClientDeviceID string `json:"client_device_id,omitempty"`
}

// AuthChallengeResponse is returned by POST /v1/auth/challenge.
type AuthChallengeResponse struct {
	ChallengeID      string    `json:"challenge_id"`
	Nonce            string    `json:"nonce"`
	HubID            string    `json:"hub_id"`
	KDFSalt          string    `json:"kdf_salt"`
	E2EEKDFSalt      string    `json:"e2ee_kdf_salt,omitempty"`
	KDFParams        KDFParams `json:"kdf_params"`
	SeparateE2EE     bool      `json:"separate_e2ee"`
	AllowPasskey     bool      `json:"allow_passkey"`
	AllowDeviceLogin bool      `json:"allow_device_login"`
	ExpiresIn        int       `json:"expires_in"`
	ExpiresAt        string    `json:"expires_at"`
	CertFP           string    `json:"cert_fp,omitempty"`
}

// LoginChallengeRecord represents a persisted single-use challenge row in login_challenges.
type LoginChallengeRecord struct {
	ChallengeID string
	Nonce       string
	ClientIP    string
	NetworkZone string
	ExpiresAt   string
	ConsumedAt  string
	CreatedAt   string
}

// PairRequestV3 extends PairRequest with v3 challenge-response fields while staying
// strict-JSON compatible with v2 native clients and web/src/lib/remote-auth.ts.
type PairRequestV3 struct {
	AuthProof       string `json:"auth_proof,omitempty"`
	AuthProofHMAC   string `json:"auth_proof_hmac,omitempty"`
	ChallengeID     string `json:"challenge_id,omitempty"`
	Nonce           string `json:"nonce,omitempty"`
	Password        string `json:"password,omitempty"`
	DeviceName      string `json:"device_name"`
	Platform        string `json:"platform"`
	ClientDeviceID  string `json:"client_device_id,omitempty"`
	PairCode        string `json:"pair_code,omitempty"`
	WrappedDataKey  string `json:"wrapped_data_key,omitempty"`
	WrappedKeyNonce string `json:"wrapped_key_nonce,omitempty"`
	SetCookie       bool   `json:"set_cookie,omitempty"`
}

// PairResponseV3 augments PairResponse with v3 session metadata for v3-only endpoints
// (Passkey login and Trusted Device Approval).
type PairResponseV3 struct {
	PairResponse
	AuthMethod  string `json:"auth_method,omitempty"`
	NetworkZone string `json:"network_zone,omitempty"`
	PasskeyUsed bool   `json:"passkey_used,omitempty"`
}

// ComputePairV3HMAC computes HMAC-SHA256(authKey, "yunshu-pair-v3|" + hubID + "|" + nonce).
// Matches web/src/lib/remote-auth.ts:computePairV3Hmac byte-for-byte.
func ComputePairV3HMAC(authKey []byte, hubID, nonce string) ([]byte, error) {
	if len(authKey) != 32 {
		return nil, fmt.Errorf("%w: authKey must be 32 bytes", ErrInvalidArgument)
	}
	hid := strings.TrimSpace(hubID)
	n := strings.TrimSpace(nonce)
	if hid == "" || n == "" {
		return nil, fmt.Errorf("%w: hub_id and nonce are required", ErrInvalidArgument)
	}
	mac := hmac.New(sha256.New, authKey)
	_, _ = mac.Write([]byte(PairV3HMACPrefix + hid + "|" + n))
	return mac.Sum(nil), nil
}

// VerifyPairV3HMAC validates a base64url-encoded 32-byte HMAC proof in constant time.
func VerifyPairV3HMAC(authKey []byte, hubID, nonce, proofHMACB64 string) bool {
	trimmed := strings.TrimSpace(proofHMACB64)
	if trimmed == "" {
		return false
	}
	got, err := base64.RawURLEncoding.DecodeString(trimmed)
	if err != nil || len(got) != sha256.Size {
		return false
	}
	expected, err := ComputePairV3HMAC(authKey, hubID, nonce)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(got, expected) == 1
}

// CreateLoginChallenge generates and persists a single-use 32-byte random challenge nonce (TTL 90s).
func (s *HubStore) CreateLoginChallenge(ctx context.Context, clientIP string) (LoginChallengeRecord, error) {
	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	expStr := now.Add(LoginChallengeTTL).Format(time.RFC3339)

	challengeID, err := RandomPrefixedID("chg_")
	if err != nil {
		return LoginChallengeRecord{}, err
	}
	nonce, err := RandomToken(32)
	if err != nil {
		return LoginChallengeRecord{}, err
	}
	ip := strings.TrimSpace(clientIP)
	zone := ClassifyNetworkZone(ip)

	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO login_challenges (challenge_id, nonce, client_ip, network_zone, expires_at, consumed_at, created_at)
		VALUES (?, ?, ?, ?, ?, '', ?)`,
		challengeID, nonce, ip, zone, expStr, nowStr,
	); err != nil {
		return LoginChallengeRecord{}, err
	}

	return LoginChallengeRecord{
		ChallengeID: challengeID,
		Nonce:       nonce,
		ClientIP:    ip,
		NetworkZone: zone,
		ExpiresAt:   expStr,
		CreatedAt:   nowStr,
	}, nil
}

// ConsumeLoginChallenge atomically validates and marks a login challenge as consumed.
// Replaying an already-consumed challenge or presenting an expired/unknown nonce returns ErrAuthInvalid.
func (s *HubStore) ConsumeLoginChallenge(ctx context.Context, challengeID, nonce string) (LoginChallengeRecord, error) {
	cid := strings.TrimSpace(challengeID)
	n := strings.TrimSpace(nonce)
	if n == "" {
		return LoginChallengeRecord{}, ErrAuthInvalid
	}

	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return LoginChallengeRecord{}, err
	}
	defer tx.Rollback()

	var rec LoginChallengeRecord
	var qErr error
	if cid != "" {
		qErr = tx.QueryRowContext(ctx, `
			SELECT challenge_id, nonce, client_ip, network_zone, expires_at, consumed_at, created_at
			FROM login_challenges
			WHERE challenge_id = ?`, cid).Scan(
			&rec.ChallengeID, &rec.Nonce, &rec.ClientIP, &rec.NetworkZone,
			&rec.ExpiresAt, &rec.ConsumedAt, &rec.CreatedAt,
		)
	} else {
		qErr = tx.QueryRowContext(ctx, `
			SELECT challenge_id, nonce, client_ip, network_zone, expires_at, consumed_at, created_at
			FROM login_challenges
			WHERE nonce = ?`, n).Scan(
			&rec.ChallengeID, &rec.Nonce, &rec.ClientIP, &rec.NetworkZone,
			&rec.ExpiresAt, &rec.ConsumedAt, &rec.CreatedAt,
		)
	}
	if errors.Is(qErr, sql.ErrNoRows) {
		return LoginChallengeRecord{}, ErrAuthInvalid
	}
	if qErr != nil {
		return LoginChallengeRecord{}, qErr
	}

	if subtle.ConstantTimeCompare([]byte(rec.Nonce), []byte(n)) != 1 {
		return LoginChallengeRecord{}, ErrAuthInvalid
	}
	if rec.ConsumedAt != "" {
		return LoginChallengeRecord{}, ErrAuthInvalid
	}
	expTime, err := time.Parse(time.RFC3339, rec.ExpiresAt)
	if err != nil || !now.Before(expTime) {
		return LoginChallengeRecord{}, ErrAuthInvalid
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE login_challenges
		SET consumed_at = ?
		WHERE challenge_id = ? AND nonce = ? AND consumed_at = ''`,
		nowStr, rec.ChallengeID, rec.Nonce,
	)
	if err != nil {
		return LoginChallengeRecord{}, err
	}
	rowsAffected, err := res.RowsAffected()
	if err != nil {
		return LoginChallengeRecord{}, err
	}
	if rowsAffected != 1 {
		return LoginChallengeRecord{}, ErrAuthInvalid
	}
	if err := tx.Commit(); err != nil {
		return LoginChallengeRecord{}, err
	}
	rec.ConsumedAt = nowStr
	return rec, nil
}

// RecordSecurityEvent persists a security event row in security_events and returns its SSE payload.
func (s *HubStore) RecordSecurityEvent(ctx context.Context, eventType, severity string, principalKind PrincipalKind, subjectID, actorLabel, clientIP string, detail map[string]any) (map[string]any, error) {
	if severity != "info" && severity != "warning" && severity != "critical" {
		severity = "info"
	}
	eventID, err := RandomPrefixedID("sec_")
	if err != nil {
		return nil, err
	}
	nowStr := s.nowShanghai().Format(time.RFC3339)
	ip := strings.TrimSpace(clientIP)
	zone := ClassifyNetworkZone(ip)
	if detail == nil {
		detail = map[string]any{}
	}
	detailBytes, err := json.Marshal(detail)
	if err != nil {
		detailBytes = []byte("{}")
	}

	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO security_events (event_id, event_type, severity, principal_kind, subject_id, actor_label, client_ip, network_zone, detail_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		eventID, eventType, severity, string(principalKind), subjectID, actorLabel, ip, zone, string(detailBytes), nowStr,
	); err != nil {
		return nil, err
	}

	return map[string]any{
		"event_id":       eventID,
		"event_type":     eventType,
		"severity":       severity,
		"principal_kind": string(principalKind),
		"subject_id":     subjectID,
		"actor_label":    actorLabel,
		"client_ip":      ip,
		"network_zone":   zone,
		"detail":         detail,
		"created_at":     nowStr,
	}, nil
}

func (h *Handler) recordAndEmitSecurityEvent(ctx context.Context, eventType, severity string, principalKind PrincipalKind, subjectID, actorLabel, clientIP string, detail map[string]any) {
	payload, err := h.store.RecordSecurityEvent(ctx, eventType, severity, principalKind, subjectID, actorLabel, clientIP, detail)
	if err != nil || h.broker == nil {
		return
	}
	h.broker.Publish(Event{
		Type:    EventSecurityAlert,
		Payload: payload,
	})
}

func decodeOptionalStrictJSON(w http.ResponseWriter, r *http.Request, dst any, limit int64) bool {
	bodyBytes, err := readLimitedBody(r.Body, limit)
	if err != nil {
		if errors.Is(err, ErrPayloadTooLarge) {
			WriteError(w, http.StatusRequestEntityTooLarge, CodePayloadTooLarge, "request body exceeds limit")
			return false
		}
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, err.Error())
		return false
	}
	if len(bytes.TrimSpace(bodyBytes)) == 0 {
		return true
	}
	dec := json.NewDecoder(bytes.NewReader(bodyBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid JSON payload: "+err.Error())
		return false
	}
	if dec.More() {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "trailing data in JSON body")
		return false
	}
	return true
}

func (h *Handler) handleAuthChallenge(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	ip := ClientIP(r)
	if ok, retryAfter := h.requestLimiter.Allow("auth_challenge:" + ip); !ok {
		w.Header().Set("Retry-After", RetryAfterSeconds(retryAfter))
		WriteError(w, http.StatusTooManyRequests, CodeRateLimited, "too many challenge requests; please retry later")
		return
	}

	var req AuthChallengeRequest
	if !decodeOptionalStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}

	meta, err := h.store.GetMeta(r.Context())
	if errors.Is(err, ErrVaultNotInit) {
		WriteError(w, http.StatusServiceUnavailable, CodeInternal, "vault is not initialized")
		return
	}
	if err != nil {
		WriteError(w, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}

	ch, err := h.store.CreateLoginChallenge(r.Context(), ip)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}

	resp := AuthChallengeResponse{
		ChallengeID:      ch.ChallengeID,
		Nonce:            ch.Nonce,
		HubID:            meta.HubID,
		KDFSalt:          base64.RawURLEncoding.EncodeToString(meta.KDFSalt),
		KDFParams:        meta.KDFParams,
		SeparateE2EE:     meta.SeparateE2EE,
		AllowPasskey:     true,
		AllowDeviceLogin: true,
		ExpiresIn:        int(LoginChallengeTTL.Seconds()),
		ExpiresAt:        ch.ExpiresAt,
		CertFP:           h.certFP,
	}
	if len(meta.E2EEKDFSalt) > 0 {
		resp.E2EEKDFSalt = base64.RawURLEncoding.EncodeToString(meta.E2EEKDFSalt)
	}
	WriteJSON(w, http.StatusOK, resp)
}
