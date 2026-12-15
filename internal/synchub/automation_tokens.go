package synchub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// Automation token scopes (§4.3.2). A token issued for "capture:confirm" also
// carries the "capture:pending" capability.
const (
	ScopeWidgetsRead    = "widgets:read"
	ScopeCapturePending = "capture:pending"
	ScopeCaptureConfirm = "capture:confirm"
)

// AutomationTokenPrefix is the mandatory plaintext prefix for user-issued
// automation tokens. Generic session authentication must never accept it.
const AutomationTokenPrefix = "yst_"

// Automation token protocol error codes (§4.3.2). These live here rather than in
// types.go because types.go is owned by Lane 5.
const (
	CodeScopeDenied        = "YUNSHU_SCOPE_DENIED"
	CodeRateLimited        = "YUNSHU_RATE_LIMITED"
	CodeStorageUnavailable = "YUNSHU_STORAGE_UNAVAILABLE"
)

// Automation token protocol sentinel errors.
var (
	ErrScopeDenied = errors.New(CodeScopeDenied)
	ErrRateLimited = errors.New(CodeRateLimited)
)

const (
	// automationTokenMaxActive caps active tokens per hub (§4.3.2).
	automationTokenMaxActive = 20
	// automationTokenDefaultTTLDays is applied when ttl_days is omitted.
	automationTokenDefaultTTLDays = 180
	// automationTokenMaxTTLDays is the hard ceiling for ttl_days.
	automationTokenMaxTTLDays = 365
)

// AutomationToken is the redacted, client-visible view of an automation token.
// It never carries the plaintext secret or its hash.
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

// CreateAutomationToken issues a new automation token. The plaintext token is
// returned exactly once; the store keeps only its SHA-256 hash.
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
		id, label, HashToken(raw), string(scopesJSON), boolInt(req.ForceMasked), deviceID, createdAt, expiresAt); err != nil {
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

// AuthenticateAutomationToken verifies a plaintext automation token, refreshes
// its last-used metadata and returns the redacted record. Any unknown, revoked,
// expired or malformed token yields ErrAuthInvalid.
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

// ListAutomationTokens returns every token, newest metadata included, without
// plaintext or hashes.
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

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
