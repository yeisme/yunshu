package desktop

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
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

// AgentDailyUsage aggregates agent/CLI/MCP audit activity for one Asia/Shanghai calendar date.
type AgentDailyUsage struct {
	Date           string `json:"date"`
	Calls          int64  `json:"calls"`
	EntriesWritten int64  `json:"entries_written"`
}

// AgentKeyUsage summarizes status and observed usage counters for one issued agent key.
type AgentKeyUsage struct {
	KeyID          string `json:"key_id"`
	Name           string `json:"name"`
	Channel        string `json:"channel"`
	Status         string `json:"status"`
	Calls          int64  `json:"calls"`
	EntriesWritten int64  `json:"entries_written"`
	LastUsedAt     string `json:"last_used_at,omitempty"`
}

// AgentActivityItem projects one recent audit_events row attributed to an agent, CLI, or MCP actor.
type AgentActivityItem struct {
	Action     string `json:"action"`
	EntityType string `json:"entity_type"`
	EntityID   string `json:"entity_id"`
	CreatedAt  string `json:"created_at"`
	Summary    string `json:"summary"`
}

// AgentUsageStats aggregates key vault posture, 7-day throughput, pending review queue,
// daily time-series, per-key breakdown, and recent agent/CLI/MCP activity.
type AgentUsageStats struct {
	ActiveKeys         int                 `json:"active_keys"`
	PausedKeys         int                 `json:"paused_keys"`
	RevokedKeys        int                 `json:"revoked_keys"`
	KillSwitch         bool                `json:"kill_switch"`
	RequireMCPKey      bool                `json:"require_mcp_key"`
	RequireCLIKey      bool                `json:"require_cli_key"`
	TotalCalls7d       int64               `json:"total_calls_7d"`
	EntriesWritten7d   int64               `json:"entries_written_7d"`
	PendingReviewCount int64               `json:"pending_review_count"`
	DailySeries        []AgentDailyUsage   `json:"daily_series"`
	ByKey              []AgentKeyUsage     `json:"by_key"`
	RecentActivity     []AgentActivityItem `json:"recent_activity"`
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

func clampUsageStatsDays(days int) int {
	if days == 0 {
		return 14
	}
	if days < 1 {
		return 1
	}
	if days > 90 {
		return 90
	}
	return days
}

func parseAuditTimestamp(raw string) (time.Time, string) {
	s := strings.TrimSpace(raw)
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		sh := t.In(model.Shanghai)
		return sh, sh.Format(time.DateOnly)
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		sh := t.In(model.Shanghai)
		return sh, sh.Format(time.DateOnly)
	}
	if len(s) >= 10 {
		if t, err := time.ParseInLocation(time.DateOnly, s[:10], model.Shanghai); err == nil {
			return t, s[:10]
		}
	}
	return time.Time{}, ""
}

func isAgentEntryWriteAction(action string) bool {
	switch strings.ToLower(strings.TrimSpace(action)) {
	case app.ActionEntryRecord, "entry.create", app.ActionEntryReverse:
		return true
	default:
		return false
	}
}

func inferAuditEntity(action, resourceRefsJSON string) (entityType, entityID string) {
	var refs []string
	if strings.TrimSpace(resourceRefsJSON) != "" {
		_ = json.Unmarshal([]byte(resourceRefsJSON), &refs)
	}
	if len(refs) > 0 {
		entityID = strings.TrimSpace(refs[0])
	}
	switch {
	case strings.HasPrefix(entityID, "led_"):
		entityType = "entry"
	case strings.HasPrefix(entityID, "sub_"):
		entityType = "subscription"
	case strings.HasPrefix(entityID, "goal_"):
		entityType = "goal"
	case strings.HasPrefix(entityID, "acc_"):
		entityType = "account"
	case strings.HasPrefix(entityID, "att_"), strings.HasPrefix(entityID, "blb_"):
		entityType = "attachment"
	case strings.HasPrefix(entityID, "mem_"):
		entityType = "memo"
	case strings.HasPrefix(entityID, "bud_"):
		entityType = "budget"
	case strings.HasPrefix(entityID, "tsk_"):
		entityType = "task"
	case strings.HasPrefix(entityID, "ins_"), strings.HasPrefix(entityID, "trd_"):
		entityType = "investment"
	case strings.HasPrefix(entityID, "cat_"):
		entityType = "category"
	case strings.HasPrefix(entityID, "tag_"):
		entityType = "tag"
	case strings.HasPrefix(entityID, "rule_"):
		entityType = "rule"
	case strings.HasPrefix(entityID, "agent_key:"):
		entityType = "agent_key"
		entityID = strings.TrimPrefix(entityID, "agent_key:")
	case entityID == "agent_vault":
		entityType = "agent_vault"
	default:
		if prefix, _, ok := strings.Cut(strings.TrimSpace(action), "."); ok && prefix != "" {
			entityType = prefix
		} else {
			entityType = "audit"
		}
	}
	return entityType, entityID
}

// GetUsageStats aggregates agent key counts, policy flags, 7-day call & entry-write
// metrics, pending review count, daily time-series (default 14 days, clamped 1..90),
// per-key usage breakdown, and the latest 25 agent/CLI/MCP audit activity items.
func (s *Service) GetUsageStats(days int) (AgentUsageStats, error) {
	days = clampUsageStatsDays(days)
	now := s.now().In(model.Shanghai)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, model.Shanghai)

	series := make([]AgentDailyUsage, days)
	dateIndex := make(map[string]int, days)
	for i := 0; i < days; i++ {
		d := today.AddDate(0, 0, -(days - 1 - i)).Format(time.DateOnly)
		series[i] = AgentDailyUsage{Date: d}
		dateIndex[d] = i
	}

	out := AgentUsageStats{
		DailySeries:    series,
		ByKey:          []AgentKeyUsage{},
		RecentActivity: []AgentActivityItem{},
	}
	if s.rt.Dataset() == DatasetDemo {
		return out, nil
	}

	// 1. Load vault key posture & policy (uninitialized vault is valid and yields zeros).
	dir, err := agentauth.ResolveVaultDir("")
	if err != nil {
		return AgentUsageStats{}, mapAgentAuthError(err)
	}
	vaultStatus, err := agentauth.Status(dir, now)
	if err != nil {
		return AgentUsageStats{}, mapAgentAuthError(err)
	}
	out.KillSwitch = vaultStatus.Policy.KillSwitch
	out.RequireMCPKey = vaultStatus.Policy.RequireMCPKey
	out.RequireCLIKey = vaultStatus.Policy.RequireCLIKey

	keyIndexByID := make(map[string]int, len(vaultStatus.Keys))
	keyIndexByName := make(map[string]int, len(vaultStatus.Keys))
	keyLastTime := make([]time.Time, len(vaultStatus.Keys))
	out.ByKey = make([]AgentKeyUsage, 0, len(vaultStatus.Keys))
	for i, k := range vaultStatus.Keys {
		switch k.Status {
		case agentauth.KeyStatusActive:
			out.ActiveKeys++
		case agentauth.KeyStatusPaused:
			out.PausedKeys++
		case agentauth.KeyStatusRevoked:
			out.RevokedKeys++
		}
		out.ByKey = append(out.ByKey, AgentKeyUsage{
			KeyID:      k.KeyID,
			Name:       k.Name,
			Channel:    k.Channel,
			Status:     k.Status,
			Calls:      k.UseCount,
			LastUsedAt: k.LastUsedAt,
		})
		keyIndexByID[k.KeyID] = i
		if name := strings.TrimSpace(k.Name); name != "" {
			if _, dup := keyIndexByName[name]; !dup {
				keyIndexByName[name] = i
			}
		}
		if t, _ := parseAuditTimestamp(k.LastUsedAt); !t.IsZero() {
			keyLastTime[i] = t
		}
	}

	st, err := s.rt.Store()
	if err != nil {
		return AgentUsageStats{}, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return out, nil
	}

	type rawAuditRow struct {
		rowID        int64
		actorID      string
		actorType    string
		entrypoint   string
		action       string
		resourceRefs string
		occurredAt   string
		ts           time.Time
		day          string
	}
	var auditRows []rawAuditRow

	ctx := context.Background()
	if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM ledger_entries WHERE status = 'pending'`).Scan(&out.PendingReviewCount); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT rowid, actor_id, actor_type, entrypoint, action, resource_refs, occurred_at
			FROM audit_events
			WHERE actor_type = 'agent' OR entrypoint IN ('cli', 'mcp')
			ORDER BY rowid DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r rawAuditRow
			if err := rows.Scan(&r.rowID, &r.actorID, &r.actorType, &r.entrypoint, &r.action, &r.resourceRefs, &r.occurredAt); err != nil {
				return err
			}
			r.ts, r.day = parseAuditTimestamp(r.occurredAt)
			auditRows = append(auditRows, r)
		}
		return rows.Err()
	}); err != nil {
		return AgentUsageStats{}, app.MapError(err)
	}

	// Sort newest-first by parsed timestamp (falling back to rowid DESC) so mixed RFC3339 offsets order cleanly.
	sort.Slice(auditRows, func(i, j int) bool {
		if !auditRows[i].ts.Equal(auditRows[j].ts) {
			return auditRows[i].ts.After(auditRows[j].ts)
		}
		return auditRows[i].rowID > auditRows[j].rowID
	})

	window7dStart := today.AddDate(0, 0, -6).Format(time.DateOnly)
	todayStr := today.Format(time.DateOnly)
	keyAuditCalls := make([]int64, len(out.ByKey))

	for _, r := range auditRows {
		isWrite := isAgentEntryWriteAction(r.action)

		if r.day != "" {
			if idx, ok := dateIndex[r.day]; ok {
				out.DailySeries[idx].Calls++
				if isWrite {
					out.DailySeries[idx].EntriesWritten++
				}
			}
			if r.day >= window7dStart && r.day <= todayStr {
				out.TotalCalls7d++
				if isWrite {
					out.EntriesWritten7d++
				}
			}
		}

		// Attribute to matching key by key_id or key name.
		trimmedActor := strings.TrimSpace(r.actorID)
		keyIdx, matched := keyIndexByID[trimmedActor]
		if !matched {
			keyIdx, matched = keyIndexByID[strings.TrimPrefix(trimmedActor, "agent_key:")]
		}
		if !matched {
			keyIdx, matched = keyIndexByName[trimmedActor]
		}
		if matched {
			keyAuditCalls[keyIdx]++
			if isWrite {
				out.ByKey[keyIdx].EntriesWritten++
			}
			if !r.ts.IsZero() && (keyLastTime[keyIdx].IsZero() || r.ts.After(keyLastTime[keyIdx])) {
				keyLastTime[keyIdx] = r.ts
				out.ByKey[keyIdx].LastUsedAt = r.occurredAt
			}
		}

		if len(out.RecentActivity) < 25 {
			entityType, entityID := inferAuditEntity(r.action, r.resourceRefs)
			summary := fmt.Sprintf("%s (%s/%s)", r.action, r.entrypoint, trimmedActor)
			if entityID != "" {
				summary = fmt.Sprintf("%s · %s (%s/%s)", r.action, entityID, r.entrypoint, trimmedActor)
			}
			out.RecentActivity = append(out.RecentActivity, AgentActivityItem{
				Action:     r.action,
				EntityType: entityType,
				EntityID:   entityID,
				CreatedAt:  r.occurredAt,
				Summary:    summary,
			})
		}
	}

	for i := range out.ByKey {
		if keyAuditCalls[i] > out.ByKey[i].Calls {
			out.ByKey[i].Calls = keyAuditCalls[i]
		}
	}

	return out, nil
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
