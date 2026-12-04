package desktop

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/model"
)

const (
	AuditActionAgentAuthInit      = "agent_auth.init"
	AuditActionAgentAuthPolicy    = "agent_auth.policy"
	AuditActionAgentAuthKeyCreate = "agent_auth.key.create"
	AuditActionAgentAuthKeyToggle = "agent_auth.key.toggle"
	AuditActionAgentAuthKeyRotate = "agent_auth.key.rotate"
	AuditActionAgentAuthKeyRevoke = "agent_auth.key.revoke"
)

// InitializeAgentVaultRequest initializes the encrypted agent key vault with an
// Owner master passphrase and initial access policy.
type InitializeAgentVaultRequest struct {
	Passphrase    string `json:"passphrase"`
	RequireMCPKey bool   `json:"require_mcp_key"`
	RequireCLIKey bool   `json:"require_cli_key"`
	KillSwitch    bool   `json:"kill_switch"`
}

// UpdateAgentPolicyRequest updates global MCP/CLI key requirements and the Kill Switch.
type UpdateAgentPolicyRequest struct {
	Passphrase    string `json:"passphrase"`
	RequireMCPKey bool   `json:"require_mcp_key"`
	RequireCLIKey bool   `json:"require_cli_key"`
	KillSwitch    bool   `json:"kill_switch"`
}

// CreateAgentKeyRequest issues a new fine-grained agent key.
type CreateAgentKeyRequest struct {
	Passphrase      string   `json:"passphrase"`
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

// SetAgentKeyEnabledRequest pauses or resumes an existing agent key.
type SetAgentKeyEnabledRequest struct {
	Passphrase string `json:"passphrase"`
	KeyID      string `json:"key_id"`
	Enabled    bool   `json:"enabled"`
}

// RotateAgentKeyRequest rotates secret material for an existing agent key.
type RotateAgentKeyRequest struct {
	Passphrase string `json:"passphrase"`
	KeyID      string `json:"key_id"`
}

// RevokeAgentKeyRequest permanently revokes an agent key.
type RevokeAgentKeyRequest struct {
	Passphrase string `json:"passphrase"`
	KeyID      string `json:"key_id"`
}

// ListPendingAgentConfirmations returns the real workspace's review queue.
func (s *Service) ListPendingAgentConfirmations() ([]app.PendingConfirmationItem, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []app.PendingConfirmationItem{}, nil
	}
	a, err := s.ReadApp()
	if err != nil {
		return nil, err
	}
	return a.ListPendingConfirmations(context.Background())
}

// RejectPendingAgentConfirmation records a local owner's rejection in the ledger.
func (s *Service) RejectPendingAgentConfirmation(tokenID, reason string) error {
	a, err := s.WriteApp()
	if err != nil {
		return err
	}
	return a.RejectPendingConfirmation(context.Background(), tokenID, reason)
}

// AgentAuthStatus returns the safe read-only vault status and key metadata.
// In demo dataset mode, it returns a clean read-only preview status without
// touching the real vault directory.
func (s *Service) AgentAuthStatus() (agentauth.VaultStatus, error) {
	if s.rt.Dataset() == DatasetDemo {
		return agentauth.VaultStatus{
			VaultInitialized: false,
			Keys:             []agentauth.AgentKeySummary{},
			IndexValid:       true,
			ReadOnly:         true,
		}, nil
	}
	dir, err := agentauth.ResolveVaultDir("")
	if err != nil {
		return agentauth.VaultStatus{}, mapAgentAuthError(err)
	}
	st, err := agentauth.Status(dir, s.now())
	if err != nil {
		return agentauth.VaultStatus{}, mapAgentAuthError(err)
	}
	return st, nil
}

// InitializeAgentVault creates the encrypted agent vault, migrates any active
// legacy agent_tokens.json entries, and records an immutable audit event.
func (s *Service) InitializeAgentVault(req InitializeAgentVaultRequest) (agentauth.VaultStatus, error) {
	if s.rt.Dataset() == DatasetDemo {
		return agentauth.VaultStatus{}, errDemoReadOnly("智能体鉴权配置")
	}
	dir, err := agentauth.ResolveVaultDir("")
	if err != nil {
		return agentauth.VaultStatus{}, mapAgentAuthError(err)
	}
	st, err := agentauth.InitializeVault(dir, req.Passphrase, agentauth.AgentAccessPolicy{
		RequireMCPKey: req.RequireMCPKey,
		RequireCLIKey: req.RequireCLIKey,
		KillSwitch:    req.KillSwitch,
	}, s.now())
	if err != nil {
		return agentauth.VaultStatus{}, mapAgentAuthError(err)
	}
	if err := s.recordAgentAuthAudit(AuditActionAgentAuthInit, "agent_vault", map[string]any{
		"verify_pub_fp":   agentauth.PublicKeyFingerprint(st.VerifyPubB64),
		"require_mcp_key": st.Policy.RequireMCPKey,
		"require_cli_key": st.Policy.RequireCLIKey,
		"kill_switch":     st.Policy.KillSwitch,
		"migrated_keys":   len(st.Keys),
	}); err != nil {
		return agentauth.VaultStatus{}, err
	}
	return st, nil
}

// UpdateAgentPolicy updates the global agent access policy and Kill Switch.
func (s *Service) UpdateAgentPolicy(req UpdateAgentPolicyRequest) (agentauth.AgentAccessPolicy, error) {
	if s.rt.Dataset() == DatasetDemo {
		return agentauth.AgentAccessPolicy{}, errDemoReadOnly("智能体鉴权配置")
	}
	dir, err := agentauth.ResolveVaultDir("")
	if err != nil {
		return agentauth.AgentAccessPolicy{}, mapAgentAuthError(err)
	}
	pol, err := agentauth.UpdatePolicy(dir, req.Passphrase, agentauth.AgentAccessPolicy{
		RequireMCPKey: req.RequireMCPKey,
		RequireCLIKey: req.RequireCLIKey,
		KillSwitch:    req.KillSwitch,
	}, s.now())
	if err != nil {
		return agentauth.AgentAccessPolicy{}, mapAgentAuthError(err)
	}
	if err := s.recordAgentAuthAudit(AuditActionAgentAuthPolicy, "agent_vault", map[string]any{
		"require_mcp_key": pol.RequireMCPKey,
		"require_cli_key": pol.RequireCLIKey,
		"kill_switch":     pol.KillSwitch,
	}); err != nil {
		return agentauth.AgentAccessPolicy{}, err
	}
	return pol, nil
}

// CreateAgentKey issues a new fine-grained agent key and returns its plaintext
// secret ONCE. Plaintext is never persisted or written to audit logs.
func (s *Service) CreateAgentKey(req CreateAgentKeyRequest) (agentauth.IssuedKeyResult, error) {
	if s.rt.Dataset() == DatasetDemo {
		return agentauth.IssuedKeyResult{}, errDemoReadOnly("智能体密钥签发")
	}
	dir, err := agentauth.ResolveVaultDir("")
	if err != nil {
		return agentauth.IssuedKeyResult{}, mapAgentAuthError(err)
	}
	issued, err := agentauth.CreateKey(dir, req.Passphrase, agentauth.CreateKeyRequest{
		Name:            req.Name,
		Channel:         req.Channel,
		Scopes:          req.Scopes,
		AllowedTools:    req.AllowedTools,
		AllowedCommands: req.AllowedCommands,
		AccountIDs:      req.AccountIDs,
		AllowSensitive:  req.AllowSensitive,
		AllowRender:     req.AllowRender,
		ExpiresAt:       req.ExpiresAt,
	}, s.now())
	if err != nil {
		return agentauth.IssuedKeyResult{}, mapAgentAuthError(err)
	}
	if err := s.recordAgentAuthAudit(AuditActionAgentAuthKeyCreate, "agent_key:"+issued.Key.KeyID, map[string]any{
		"key_id":          issued.Key.KeyID,
		"key_prefix":      issued.Key.KeyPrefix,
		"name":            issued.Key.Name,
		"channel":         issued.Key.Channel,
		"scopes":          issued.Key.Scopes,
		"allow_sensitive": issued.Key.AllowSensitive,
		"allow_render":    issued.Key.AllowRender,
		"expires_at":      issued.Key.ExpiresAt,
	}); err != nil {
		return agentauth.IssuedKeyResult{}, err
	}
	return issued, nil
}

// SetAgentKeyEnabled pauses or resumes an existing agent key.
func (s *Service) SetAgentKeyEnabled(req SetAgentKeyEnabledRequest) (agentauth.AgentKeySummary, error) {
	if s.rt.Dataset() == DatasetDemo {
		return agentauth.AgentKeySummary{}, errDemoReadOnly("智能体密钥状态变更")
	}
	dir, err := agentauth.ResolveVaultDir("")
	if err != nil {
		return agentauth.AgentKeySummary{}, mapAgentAuthError(err)
	}
	sum, err := agentauth.SetKeyEnabled(dir, req.Passphrase, req.KeyID, req.Enabled, s.now())
	if err != nil {
		return agentauth.AgentKeySummary{}, mapAgentAuthError(err)
	}
	if err := s.recordAgentAuthAudit(AuditActionAgentAuthKeyToggle, "agent_key:"+sum.KeyID, map[string]any{
		"key_id":  sum.KeyID,
		"enabled": sum.Enabled,
		"status":  sum.Status,
	}); err != nil {
		return agentauth.AgentKeySummary{}, err
	}
	return sum, nil
}

// RotateAgentKey replaces the secret material of an existing agent key and
// returns the new plaintext key ONCE.
func (s *Service) RotateAgentKey(req RotateAgentKeyRequest) (agentauth.IssuedKeyResult, error) {
	if s.rt.Dataset() == DatasetDemo {
		return agentauth.IssuedKeyResult{}, errDemoReadOnly("智能体密钥轮换")
	}
	dir, err := agentauth.ResolveVaultDir("")
	if err != nil {
		return agentauth.IssuedKeyResult{}, mapAgentAuthError(err)
	}
	issued, err := agentauth.RotateKey(dir, req.Passphrase, req.KeyID, s.now())
	if err != nil {
		return agentauth.IssuedKeyResult{}, mapAgentAuthError(err)
	}
	if err := s.recordAgentAuthAudit(AuditActionAgentAuthKeyRotate, "agent_key:"+issued.Key.KeyID, map[string]any{
		"key_id":     issued.Key.KeyID,
		"key_prefix": issued.Key.KeyPrefix,
		"channel":    issued.Key.Channel,
	}); err != nil {
		return agentauth.IssuedKeyResult{}, err
	}
	return issued, nil
}

// RevokeAgentKey permanently revokes an agent key.
func (s *Service) RevokeAgentKey(req RevokeAgentKeyRequest) (agentauth.AgentKeySummary, error) {
	if s.rt.Dataset() == DatasetDemo {
		return agentauth.AgentKeySummary{}, errDemoReadOnly("智能体密钥吊销")
	}
	dir, err := agentauth.ResolveVaultDir("")
	if err != nil {
		return agentauth.AgentKeySummary{}, mapAgentAuthError(err)
	}
	sum, err := agentauth.RevokeKey(dir, req.Passphrase, req.KeyID, s.now())
	if err != nil {
		return agentauth.AgentKeySummary{}, mapAgentAuthError(err)
	}
	if err := s.recordAgentAuthAudit(AuditActionAgentAuthKeyRevoke, "agent_key:"+sum.KeyID, map[string]any{
		"key_id":     sum.KeyID,
		"revoked_at": sum.RevokedAt,
	}); err != nil {
		return agentauth.AgentKeySummary{}, err
	}
	return sum, nil
}

func (s *Service) recordAgentAuthAudit(action, resourceRef string, meta map[string]any) error {
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return nil
	}
	rawMeta, err := json.Marshal(meta)
	if err != nil {
		return app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	sum := sha256.Sum256(rawMeta)
	afterHash := "sha256:" + hex.EncodeToString(sum[:])

	ctx := context.Background()
	return st.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := (app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
			ActorID:        appConfig.DefaultActorID,
			ActorType:      appConfig.DefaultActorType,
			Entrypoint:     appConfig.DefaultEntrypoint,
			Action:         action,
			PermissionUsed: "C",
			ResourceRefs:   []string{resourceRef},
			EvidenceRefs:   []string{action},
			AfterHash:      afterHash,
			OccurredAt:     s.now().In(model.Shanghai).Format(time.RFC3339),
		})
		return err
	})
}

func mapAgentAuthError(err error) error {
	if err == nil {
		return nil
	}
	var appErr *app.AppError
	if errors.As(err, &appErr) {
		return err
	}
	switch {
	case errors.Is(err, agentauth.ErrInvalidPassphrase):
		return app.NewError(model.CodePermissionDenied, false, "主口令错误，无法解锁智能体密钥库")
	case errors.Is(err, agentauth.ErrVaultTampered):
		return app.NewError(model.CodePermissionDenied, false, "智能体鉴权索引签名校验失败，疑似已被篡改")
	case errors.Is(err, agentauth.ErrKillSwitchActive):
		return app.NewError(model.CodePermissionDenied, false, "全局智能体紧急熔断开关已开启")
	case errors.Is(err, agentauth.ErrVaultNotInitialized):
		return app.NewError(model.CodeInvalidArgument, false, "智能体密钥库尚未初始化")
	case errors.Is(err, agentauth.ErrVaultAlreadyInitialized):
		return app.NewError(model.CodeInvalidArgument, false, "智能体密钥库已初始化")
	case errors.Is(err, agentauth.ErrKeyNotFound):
		return app.NewError(model.CodeNotFound, false, "未找到指定的智能体密钥")
	case errors.Is(err, agentauth.ErrInvalidRequest):
		return app.NewError(model.CodeInvalidArgument, false, strings.TrimPrefix(err.Error(), "agentauth: "))
	case errors.Is(err, agentauth.ErrTokenInvalid), errors.Is(err, agentauth.ErrChannelMismatch), errors.Is(err, agentauth.ErrAuthRequired):
		return app.NewError(model.CodeAuthInvalidToken, false, err.Error())
	default:
		return app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
}
