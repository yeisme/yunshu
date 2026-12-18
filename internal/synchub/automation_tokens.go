package synchub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// Automation / ingress token scopes. A token issued for "capture:confirm" also
// carries the "capture:pending" capability.
const (
	ScopeWidgetsRead    = "widgets:read"
	ScopeCapturePending = "capture:pending"
	ScopeCaptureConfirm = "capture:confirm"
)

// AutomationTokenPrefix is the mandatory plaintext prefix for user-issued
// automation / ingress tokens (`ingress_token` principal kind). Generic
// device-session authentication must never accept it.
const AutomationTokenPrefix = "yst_"

const (
	// automationTokenMaxActive caps active tokens per hub.
	automationTokenMaxActive = 20
	// automationTokenDefaultTTLDays is applied when ttl_days is omitted.
	automationTokenDefaultTTLDays = 180
	// automationTokenMaxTTLDays is the hard ceiling for ttl_days.
	automationTokenMaxTTLDays = 365
)

// AutomationToken is the redacted, client-visible view of an automation /
// ingress token. It never carries the plaintext secret or its hash.
type AutomationToken struct {
	TokenID           string   `json:"token_id"`
	Label             string   `json:"label"`
	Scopes            []string `json:"scopes"`
	ForceMasked       bool     `json:"force_masked"`
	CreatedByDeviceID string   `json:"created_by_device_id,omitempty"`
	Status            string   `json:"status"`
	CreatedAt         string   `json:"created_at"`
	ExpiresAt         string   `json:"expires_at,omitempty"`
	LastUsedAt        string   `json:"last_used_at,omitempty"`
	LastIP            string   `json:"last_ip,omitempty"`
	RevokedAt         string   `json:"revoked_at,omitempty"`
}

// CreateAutomationTokenRequest is the body of POST /v1/automation/tokens.
// TTLDays is a pointer so that an omitted value uses the default (180 days)
// while an explicit 0 means "never expires".
type CreateAutomationTokenRequest struct {
	Label       string   `json:"label"`
	Scopes      []string `json:"scopes"`
	ForceMasked bool     `json:"force_masked"`
	TTLDays     *int     `json:"ttl_days"`
}

// CreateAutomationTokenResponse carries the one and only plaintext token.
type CreateAutomationTokenResponse struct {
	AutomationToken
	Token string `json:"token"`
}

// CallerIdentity describes the authenticated caller of an ingress, quick-capture,
// or snapshot request. Device sessions implicitly hold all automation scopes;
// `yst_` tokens resolve to the unified PrincipalIngressToken identity.
type CallerIdentity struct {
	Kind          string        // "session" | "automation" (backward-compat label)
	PrincipalKind PrincipalKind // PrincipalDeviceSession | PrincipalIngressToken
	HubID         string
	DeviceID      string
	SessionID     string
	TokenID       string
	ActorLabel    string
	Scopes        []string
	ForceMasked   bool
	NetworkZone   string
	ClientIP      string
}

// ToPrincipal projects CallerIdentity into the canonical Unified Principal.
func (c CallerIdentity) ToPrincipal() *Principal {
	kind := c.PrincipalKind
	subjectID := c.DeviceID
	if kind == "" {
		if c.Kind == "automation" {
			kind = PrincipalIngressToken
		} else {
			kind = PrincipalDeviceSession
		}
	}
	if kind == PrincipalIngressToken {
		subjectID = c.TokenID
	}
	scopes := make([]string, len(c.Scopes))
	copy(scopes, c.Scopes)
	return &Principal{
		Kind:        kind,
		HubID:       c.HubID,
		SubjectID:   subjectID,
		DeviceID:    c.DeviceID,
		SessionID:   c.SessionID,
		ActorLabel:  c.ActorLabel,
		Scopes:      scopes,
		NetworkZone: c.NetworkZone,
		ClientIP:    c.ClientIP,
	}
}

// sessionScopes returns the implicit scope grant for a paired device session.
func sessionScopes() []string {
	return []string{ScopeWidgetsRead, ScopeCapturePending, ScopeCaptureConfirm}
}

// authLockedError reports a per-IP authentication lockout with its remaining
// duration so the HTTP layer can emit Retry-After.
type authLockedError struct{ retryAfter time.Duration }

func (e *authLockedError) Error() string { return CodeAuthLocked }
func (e *authLockedError) Unwrap() error { return ErrAuthLocked }

// authenticateCaller resolves a caller for ingress and quick-capture endpoints.
// It accepts either a paired device_session or a scoped `yst_` ingress_token;
// generic AuthenticateRequest deliberately rejects `yst_` tokens.
func (h *Handler) authenticateCaller(r *http.Request, scope string) (CallerIdentity, error) {
	ip := ClientIP(r)
	zone := ClassifyNetworkZone(ip)
	if locked, retryAfter := h.limiter.checkLocked(ip); locked {
		return CallerIdentity{}, &authLockedError{retryAfter: retryAfter}
	}

	if auth := strings.TrimSpace(r.Header.Get("Authorization")); strings.HasPrefix(strings.ToLower(auth), "bearer ") {
		raw := strings.TrimSpace(auth[7:])
		if strings.HasPrefix(raw, AutomationTokenPrefix) {
			token, err := h.store.AuthenticateAutomationToken(r.Context(), raw, ip)
			if err != nil {
				if errors.Is(err, ErrAuthInvalid) || errors.Is(err, ErrDeviceRevoked) {
					h.limiter.recordFailure(ip)
					return CallerIdentity{}, ErrAuthInvalid
				}
				return CallerIdentity{}, err
			}
			h.limiter.recordSuccess(ip)
			if !ScopeSatisfied(token.Scopes, scope) {
				return CallerIdentity{}, ErrScopeDenied
			}
			var hubID string
			if meta, merr := h.store.GetMeta(r.Context()); merr == nil {
				hubID = meta.HubID
			}
			return CallerIdentity{
				Kind:          "automation",
				PrincipalKind: PrincipalIngressToken,
				HubID:         hubID,
				TokenID:       token.TokenID,
				ActorLabel:    token.Label,
				Scopes:        token.Scopes,
				ForceMasked:   token.ForceMasked,
				NetworkZone:   zone,
				ClientIP:      ip,
			}, nil
		}
	}

	p, err := h.AuthenticateRequest(r)
	if err != nil {
		switch {
		case errors.Is(err, ErrAuthInvalid), errors.Is(err, ErrDeviceRevoked):
			h.limiter.recordFailure(ip)
		}
		return CallerIdentity{}, err
	}
	h.limiter.recordSuccess(ip)
	return CallerIdentity{
		Kind:          "session",
		PrincipalKind: PrincipalDeviceSession,
		HubID:         p.HubID,
		DeviceID:      p.DeviceID,
		SessionID:     p.SessionID,
		ActorLabel:    p.ActorLabel,
		Scopes:        sessionScopes(),
		NetworkZone:   p.NetworkZone,
		ClientIP:      p.ClientIP,
	}, nil
}

// writeCallerError maps caller-authentication failures to the contract status.
func writeCallerError(w http.ResponseWriter, err error) {
	var locked *authLockedError
	switch {
	case errors.As(err, &locked):
		w.Header().Set("Retry-After", retryAfterSeconds(locked.retryAfter))
		WriteError(w, http.StatusTooManyRequests, CodeAuthLocked, "too many authentication failures; please retry later")
	case errors.Is(err, ErrAuthLocked):
		WriteError(w, http.StatusTooManyRequests, CodeAuthLocked, "too many authentication failures; please retry later")
	case errors.Is(err, ErrScopeDenied):
		WriteError(w, http.StatusForbidden, CodeScopeDenied, "scope denied")
	default:
		writeAuthError(w, err)
	}
}

// normalizeAutomationScopes validates the requested scopes and applies the
// documented default of ["widgets:read"] when none were supplied.
func normalizeAutomationScopes(scopes []string) ([]string, error) {
	if len(scopes) == 0 {
		return []string{ScopeWidgetsRead}, nil
	}
	seen := make(map[string]bool, len(scopes))
	out := make([]string, 0, len(scopes))
	for _, scope := range scopes {
		scope = strings.TrimSpace(scope)
		switch scope {
		case ScopeWidgetsRead, ScopeCapturePending, ScopeCaptureConfirm:
		default:
			return nil, fmt.Errorf("%w: invalid scope", ErrInvalidArgument)
		}
		if seen[scope] {
			return nil, fmt.Errorf("%w: duplicate scope", ErrInvalidArgument)
		}
		seen[scope] = true
		out = append(out, scope)
	}
	return out, nil
}

// ScopeSatisfied reports whether scopes grant want. A "capture:confirm" grant
// implies "capture:pending".
func ScopeSatisfied(scopes []string, want string) bool {
	for _, scope := range scopes {
		if scope == want {
			return true
		}
		if want == ScopeCapturePending && scope == ScopeCaptureConfirm {
			return true
		}
	}
	return false
}

// CreateAutomationToken issues a new automation / ingress token. The plaintext
// token is returned exactly once; the store keeps only its SHA-256 hash.
func (s *HubStore) CreateAutomationToken(ctx context.Context, req CreateAutomationTokenRequest, deviceID string) (CreateAutomationTokenResponse, error) {
	label := strings.TrimSpace(req.Label)
	if n := utf8.RuneCountInString(label); n < 1 || n > 64 {
		return CreateAutomationTokenResponse{}, fmt.Errorf("%w: label must be 1-64 characters", ErrInvalidArgument)
	}
	scopes, err := normalizeAutomationScopes(req.Scopes)
	if err != nil {
		return CreateAutomationTokenResponse{}, err
	}

	ttl := automationTokenDefaultTTLDays
	if req.TTLDays != nil {
		ttl = *req.TTLDays
	}
	if ttl < 0 || ttl > automationTokenMaxTTLDays {
		return CreateAutomationTokenResponse{}, fmt.Errorf("%w: ttl_days must be 0-365", ErrInvalidArgument)
	}

	var active int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM automation_tokens WHERE status='active'`).Scan(&active); err != nil {
		return CreateAutomationTokenResponse{}, err
	}
	if active >= automationTokenMaxActive {
		return CreateAutomationTokenResponse{}, fmt.Errorf("%w: active automation token limit reached", ErrConflict)
	}

	raw, err := RandomToken(32)
	if err != nil {
		return CreateAutomationTokenResponse{}, err
	}
	id, err := RandomPrefixedID("atk_")
	if err != nil {
		return CreateAutomationTokenResponse{}, err
	}

	now := s.nowShanghai()
	createdAt := now.Format(time.RFC3339)
	expiresAt := ""
	if ttl > 0 {
		expiresAt = now.Add(time.Duration(ttl) * 24 * time.Hour).Format(time.RFC3339)
	}
	scopesJSON, err := json.Marshal(scopes)
	if err != nil {
		return CreateAutomationTokenResponse{}, err
	}

	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO automation_tokens(token_id,label,token_hash,scopes_json,force_masked,created_by_device_id,status,created_at,expires_at)
		VALUES(?,?,?,?,?,?,'active',?,?)`,
		id, label, HashToken(raw), string(scopesJSON), boolToInt(req.ForceMasked), deviceID, createdAt, expiresAt); err != nil {
		return CreateAutomationTokenResponse{}, err
	}

	return CreateAutomationTokenResponse{
		AutomationToken: AutomationToken{
			TokenID:           id,
			Label:             label,
			Scopes:            scopes,
			ForceMasked:       req.ForceMasked,
			CreatedByDeviceID: deviceID,
			Status:            "active",
			CreatedAt:         createdAt,
			ExpiresAt:         expiresAt,
		},
		Token: AutomationTokenPrefix + raw,
	}, nil
}

// AuthenticateAutomationToken verifies a plaintext `yst_` automation token,
// refreshes its last-used metadata, and returns the redacted record. Any
// unknown, revoked, expired, or malformed token yields ErrAuthInvalid.
func (s *HubStore) AuthenticateAutomationToken(ctx context.Context, raw, ip string) (*AutomationToken, error) {
	tok := strings.TrimSpace(raw)
	if !strings.HasPrefix(tok, AutomationTokenPrefix) {
		return nil, ErrAuthInvalid
	}
	tok = strings.TrimPrefix(tok, AutomationTokenPrefix)
	if len(tok) != 43 {
		return nil, ErrAuthInvalid
	}

	now := s.nowShanghai()
	var out AutomationToken
	var scopesJSON string
	var force int
	err := s.db.QueryRowContext(ctx, `
		SELECT token_id,label,scopes_json,force_masked,created_by_device_id,status,created_at,expires_at,last_used_at,last_ip,revoked_at
		FROM automation_tokens WHERE token_hash=?`, HashToken(tok)).Scan(
		&out.TokenID, &out.Label, &scopesJSON, &force, &out.CreatedByDeviceID, &out.Status,
		&out.CreatedAt, &out.ExpiresAt, &out.LastUsedAt, &out.LastIP, &out.RevokedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrAuthInvalid
	}
	if err != nil {
		return nil, err
	}
	if out.Status != "active" {
		return nil, ErrAuthInvalid
	}
	if out.ExpiresAt != "" {
		exp, parseErr := time.Parse(time.RFC3339, out.ExpiresAt)
		if parseErr != nil || !now.Before(exp) {
			return nil, ErrAuthInvalid
		}
	}
	if err := json.Unmarshal([]byte(scopesJSON), &out.Scopes); err != nil {
		return nil, ErrAuthInvalid
	}
	out.ForceMasked = force != 0

	out.LastUsedAt = now.Format(time.RFC3339)
	out.LastIP = ip
	if _, err := s.db.ExecContext(ctx, `UPDATE automation_tokens SET last_used_at=?,last_ip=? WHERE token_id=?`, out.LastUsedAt, ip, out.TokenID); err != nil {
		return nil, err
	}
	return &out, nil
}

// ListAutomationTokens returns every token without plaintext or hashes.
func (s *HubStore) ListAutomationTokens(ctx context.Context) ([]AutomationToken, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT token_id,label,scopes_json,force_masked,created_by_device_id,status,created_at,expires_at,last_used_at,last_ip,revoked_at
		FROM automation_tokens ORDER BY created_at, token_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AutomationToken, 0, 8)
	for rows.Next() {
		var t AutomationToken
		var scopesJSON string
		var force int
		if err := rows.Scan(&t.TokenID, &t.Label, &scopesJSON, &force, &t.CreatedByDeviceID, &t.Status,
			&t.CreatedAt, &t.ExpiresAt, &t.LastUsedAt, &t.LastIP, &t.RevokedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(scopesJSON), &t.Scopes); err != nil {
			return nil, err
		}
		t.ForceMasked = force != 0
		out = append(out, t)
	}
	return out, rows.Err()
}

// RevokeAutomationToken marks a token revoked. Already-revoked or unknown token
// IDs yield ErrNotFound.
func (s *HubStore) RevokeAutomationToken(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `
		UPDATE automation_tokens SET status='revoked',revoked_at=?
		WHERE token_id=? AND status='active'`, s.nowShanghai().Format(time.RFC3339), strings.TrimSpace(id))
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}
