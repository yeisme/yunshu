// Package agentauth implements Yunshu's Owner-controlled agent key vault,
// Ed25519-signed verification index, fine-grained MCP/CLI key lifecycle,
// Kill Switch enforcement, and legacy agent_tokens.json migration.
//
// Security model:
//   - Master passphrase -> Argon2id (pure Go) -> AES-256-GCM encrypts agent_vault.enc
//     with AAD "yunshu:agent-vault:v2". The Ed25519 private signing key lives ONLY
//     inside agent_vault.enc and is zeroed in memory after each write operation.
//   - agent_vault.idx.json stores non-secret key metadata, per-key salted SHA-256
//     hashes, and the access policy, signed by the Ed25519 private key.
//   - MCP and CLI runtimes verify agent_vault.idx.json using the Ed25519 public key
//     without ever needing the Owner's master passphrase, while any unauthorized edit
//     to agent_vault.idx.json fails signature verification with ErrVaultTampered.
//   - Plaintext API keys are returned ONCE on creation/rotation and are never persisted.
package agentauth

import (
	"errors"
	"strings"
	"time"
)

const (
	VaultFileName      = "agent_vault.enc"
	IndexFileName      = "agent_vault.idx.json"
	LegacyFileName     = "agent_tokens.json"
	VaultFormatVersion = 2
	VaultAAD           = "yunshu:agent-vault:v2"
	IndexSignDomain    = "yunshu:agent-vault-idx:v2\n"

	ChannelMCP  = "mcp"
	ChannelCLI  = "cli"
	ChannelBoth = "both"

	ScopeRead   = "R"
	ScopeDraft  = "D"
	ScopeCommit = "C"

	PrefixMCP  = "ys_mcp_"
	PrefixCLI  = "ys_cli_"
	PrefixBoth = "ys_agt_"

	HashSchemeSalted = "salted_sha256"
	HashSchemeLegacy = "legacy_sha256"

	KeyStatusActive  = "active"
	KeyStatusPaused  = "paused"
	KeyStatusExpired = "expired"
	KeyStatusRevoked = "revoked"
)

var (
	ErrVaultNotInitialized     = errors.New("agentauth: agent vault is not initialized")
	ErrVaultAlreadyInitialized = errors.New("agentauth: agent vault is already initialized")
	ErrInvalidPassphrase       = errors.New("agentauth: invalid owner passphrase")
	ErrVaultTampered           = errors.New("agentauth: verification index signature invalid or tampered")
	ErrKillSwitchActive        = errors.New("agentauth: global agent kill switch is active")
	ErrAuthRequired            = errors.New("agentauth: agent key is required by policy")
	ErrTokenInvalid            = errors.New("agentauth: agent key is invalid, paused, expired, or revoked")
	ErrChannelMismatch         = errors.New("agentauth: agent key is not authorized for this channel")
	ErrKeyNotFound             = errors.New("agentauth: agent key not found")
	ErrInvalidRequest          = errors.New("agentauth: invalid request")
)

// AgentAccessPolicy controls global agent authentication requirements and the
// emergency Kill Switch.
type AgentAccessPolicy struct {
	VaultInitialized bool   `json:"vault_initialized"`
	RequireMCPKey    bool   `json:"require_mcp_key"`
	RequireCLIKey    bool   `json:"require_cli_key"`
	KillSwitch       bool   `json:"kill_switch"`
	UpdatedAt        string `json:"updated_at,omitempty"`
}

// AgentKeyRecord is the internal vault/index record for one issued agent key.
// Plaintext keys are NEVER stored; only per-key salted SHA-256 (or legacy
// SHA-256 for migrated tokens) is persisted.
type AgentKeyRecord struct {
	KeyID           string   `json:"key_id"`
	Name            string   `json:"name"`
	KeyPrefix       string   `json:"key_prefix"`
	Channel         string   `json:"channel"`
	Scopes          []string `json:"scopes"`
	AllowedTools    []string `json:"allowed_tools,omitempty"`
	AllowedCommands []string `json:"allowed_commands,omitempty"`
	AccountIDs      []string `json:"account_ids,omitempty"`
	AllowSensitive  bool     `json:"allow_sensitive"`
	AllowRender     bool     `json:"allow_render"`
	Enabled         bool     `json:"enabled"`
	CreatedAt       string   `json:"created_at"`
	ExpiresAt       string   `json:"expires_at,omitempty"`
	LastUsedAt      string   `json:"last_used_at,omitempty"`
	UseCount        int64    `json:"use_count"`
	RevokedAt       string   `json:"revoked_at,omitempty"`
	Salt            string   `json:"salt,omitempty"`
	TokenHash       string   `json:"token_hash"`
	HashScheme      string   `json:"hash_scheme,omitempty"`
}

// AgentKeySummary is the safe, non-secret metadata projection returned to UI
// and runtime callers. It never includes Salt or TokenHash.
type AgentKeySummary struct {
	KeyID           string   `json:"key_id"`
	Name            string   `json:"name"`
	KeyPrefix       string   `json:"key_prefix"`
	Channel         string   `json:"channel"`
	Scopes          []string `json:"scopes"`
	AllowedTools    []string `json:"allowed_tools,omitempty"`
	AllowedCommands []string `json:"allowed_commands,omitempty"`
	AccountIDs      []string `json:"account_ids,omitempty"`
	AllowSensitive  bool     `json:"allow_sensitive"`
	AllowRender     bool     `json:"allow_render"`
	Enabled         bool     `json:"enabled"`
	Status          string   `json:"status"`
	CreatedAt       string   `json:"created_at"`
	ExpiresAt       string   `json:"expires_at,omitempty"`
	LastUsedAt      string   `json:"last_used_at,omitempty"`
	UseCount        int64    `json:"use_count"`
	RevokedAt       string   `json:"revoked_at,omitempty"`
}

// Summary converts an AgentKeyRecord into a safe AgentKeySummary evaluated at now.
func (r AgentKeyRecord) Summary(now time.Time) AgentKeySummary {
	return AgentKeySummary{
		KeyID:           r.KeyID,
		Name:            r.Name,
		KeyPrefix:       r.KeyPrefix,
		Channel:         r.Channel,
		Scopes:          cloneStrings(r.Scopes),
		AllowedTools:    cloneStrings(r.AllowedTools),
		AllowedCommands: cloneStrings(r.AllowedCommands),
		AccountIDs:      cloneStrings(r.AccountIDs),
		AllowSensitive:  r.AllowSensitive,
		AllowRender:     r.AllowRender,
		Enabled:         r.Enabled,
		Status:          r.StatusAt(now),
		CreatedAt:       r.CreatedAt,
		ExpiresAt:       r.ExpiresAt,
		LastUsedAt:      r.LastUsedAt,
		UseCount:        r.UseCount,
		RevokedAt:       r.RevokedAt,
	}
}

// StatusAt returns active, paused, expired, or revoked at instant now.
func (r AgentKeyRecord) StatusAt(now time.Time) string {
	if strings.TrimSpace(r.RevokedAt) != "" {
		return KeyStatusRevoked
	}
	if !r.Enabled {
		return KeyStatusPaused
	}
	if r.IsExpiredAt(now) {
		return KeyStatusExpired
	}
	return KeyStatusActive
}

// IsExpiredAt reports whether the key has a valid ExpiresAt <= now.
// When now is zero, expiration is not evaluated against wall-clock time.
func (r AgentKeyRecord) IsExpiredAt(now time.Time) bool {
	if now.IsZero() {
		return false
	}
	exp := strings.TrimSpace(r.ExpiresAt)
	if exp == "" {
		return false
	}
	t, err := time.Parse(time.RFC3339, exp)
	if err != nil {
		return true
	}
	return !now.Before(t)
}

// VaultStatus is the safe read-only view of the agent auth vault.
type VaultStatus struct {
	VaultDir         string            `json:"vault_dir"`
	VaultInitialized bool              `json:"vault_initialized"`
	Policy           AgentAccessPolicy `json:"policy"`
	VerifyPubB64     string            `json:"verify_pub_b64,omitempty"`
	Keys             []AgentKeySummary `json:"keys"`
	ActiveKeyCount   int               `json:"active_key_count"`
	LegacyTokenCount int               `json:"legacy_token_count"`
	IndexValid       bool              `json:"index_valid"`
	TamperError      string            `json:"tamper_error,omitempty"`
	ReadOnly         bool              `json:"read_only"`
}

// CreateKeyRequest describes parameters for issuing a new fine-grained agent key.
type CreateKeyRequest struct {
	Name            string   `json:"name"`
	Channel         string   `json:"channel"`
	Scopes          []string `json:"scopes"`
	AllowedTools    []string `json:"allowed_tools,omitempty"`
	AllowedCommands []string `json:"allowed_commands,omitempty"`
	AccountIDs      []string `json:"account_ids,omitempty"`
	AllowSensitive  bool     `json:"allow_sensitive"`
	AllowRender     bool     `json:"allow_render"`
	ExpiresAt       string   `json:"expires_at,omitempty"`
}

// IssuedKeyResult is returned ONCE by CreateKey and RotateKey.
// Callers must present PlaintextKey to the Owner immediately and never log it.
type IssuedKeyResult struct {
	Key          AgentKeySummary `json:"key"`
	PlaintextKey string          `json:"plaintext_key"`
}

// AuthenticateRequest is the input to AuthenticateRequestWithOptions / Authenticate.
type AuthenticateRequest struct {
	RawToken       string    `json:"raw_token"`
	Channel        string    `json:"channel"`
	Now            time.Time `json:"now,omitempty"`
	ExpectedPubB64 string    `json:"expected_pub_b64,omitempty"`
}

// AuthenticateResult returns the matched key summary (never hash/salt) and
// effective permissions for an authenticated MCP or CLI request.
type AuthenticateResult struct {
	Authenticated   bool              `json:"authenticated"`
	AuthRequired    bool              `json:"auth_required"`
	Legacy          bool              `json:"legacy"`
	Key             *AgentKeySummary  `json:"key,omitempty"`
	Policy          AgentAccessPolicy `json:"policy"`
	EffectiveScopes []string          `json:"effective_scopes,omitempty"`
	AllowedTools    []string          `json:"allowed_tools,omitempty"`
	AllowedCommands []string          `json:"allowed_commands,omitempty"`
	AccountIDs      []string          `json:"account_ids,omitempty"`
	AllowSensitive  bool              `json:"allow_sensitive"`
	AllowRender     bool              `json:"allow_render"`
}

func cloneStrings(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	out := make([]string, len(in))
	copy(out, in)
	return out
}
