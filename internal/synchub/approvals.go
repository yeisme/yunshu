package synchub

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/mcpserver"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	DefaultApprovalTTL     = 15 * time.Minute
	MaxApprovalLongPoll    = 25 * time.Second
	DefaultApprovalListCap = 50
)

// LedgerProviderFunc dynamically resolves the attached host ledger App & Store.
// Returning (nil, nil, nil) indicates Blind Relay mode (no host ledger attached).
type LedgerProviderFunc func(ctx context.Context) (*app.App, *store.Store, error)

type approvalChannelCtxKey struct{}

// WithApprovalChannel tags ctx with the originating channel ("mcp" or "cli")
// for remote_approval_requests persistence.
func WithApprovalChannel(ctx context.Context, channel string) context.Context {
	return context.WithValue(ctx, approvalChannelCtxKey{}, strings.TrimSpace(channel))
}

func approvalChannelFromContext(ctx context.Context) string {
	if ctx != nil {
		if ch, ok := ctx.Value(approvalChannelCtxKey{}).(string); ok && ch != "" {
			return ch
		}
	}
	return "mcp"
}

// ApprovalDiffField describes a human-readable before/after change for the UI voucher.
type ApprovalDiffField struct {
	Field  string `json:"field"`
	Label  string `json:"label,omitempty"`
	Before any    `json:"before,omitempty"`
	After  any    `json:"after,omitempty"`
}

// RemoteApprovalRecord is the JSON representation of a remote C-level approval voucher.
type RemoteApprovalRecord struct {
	ApprovalID        string         `json:"approval_id"`
	AgentKeyID        string         `json:"agent_key_id"`
	AgentName         string         `json:"agent_name"`
	Channel           string         `json:"channel,omitempty"`
	Action            string         `json:"action"`
	TargetID          string         `json:"target_id,omitempty"`
	ExpectedRevision  int            `json:"expected_revision,omitempty"`
	Summary           map[string]any `json:"summary"`
	SummaryHash       string         `json:"summary_hash"`
	State             string         `json:"state"`
	ClientIP          string         `json:"client_ip,omitempty"`
	NetworkZone       string         `json:"network_zone,omitempty"`
	CreatedAt         string         `json:"created_at"`
	ExpiresAt         string         `json:"expires_at"`
	DecidedAt         string         `json:"decided_at,omitempty"`
	DecidedByDeviceID string         `json:"decided_by_device_id,omitempty"`
	DecisionReason    string         `json:"decision_reason,omitempty"`
	PasskeyVerified   bool           `json:"passkey_verified,omitempty"`
	AuditID           string         `json:"audit_id,omitempty"`
	Receipt           map[string]any `json:"receipt,omitempty"`
	Error             string         `json:"error,omitempty"`

	// Internal fields retained for execution, never serialized to clients.
	argumentsJSON string
}

// DecideApprovalRequest is accepted by POST /v1/approvals/{id}/decide.
type DecideApprovalRequest struct {
	Decision         string          `json:"decision"`
	Reason           string          `json:"reason,omitempty"`
	SummaryHash      string          `json:"summary_hash,omitempty"`
	StepUpToken      string          `json:"step_up_token,omitempty"`
	PasskeyAssertion json.RawMessage `json:"passkey_assertion,omitempty"`
}

// DecideApprovalResponse is returned by POST /v1/approvals/{id}/decide.
type DecideApprovalResponse struct {
	OK         bool           `json:"ok"`
	ApprovalID string         `json:"approval_id"`
	State      string         `json:"state"`
	AuditID    string         `json:"audit_id,omitempty"`
	Receipt    map[string]any `json:"receipt,omitempty"`
	Error      string         `json:"error,omitempty"`
	DecidedAt  string         `json:"decided_at,omitempty"`
}

// ApprovalManagerConfig wires ApprovalManager dependencies.
type ApprovalManagerConfig struct {
	Store          *HubStore
	Broker         *EventBroker
	Clock          func() time.Time
	Sentinel       *Sentinel
	LedgerProvider LedgerProviderFunc
	MCPServerFunc  func(ctx context.Context) (*mcpserver.Server, error)
	AgentVaultDir  string
	ExpectedPubB64 string
	StepUpVerifier StepUpVerifier
	ApprovalTTL    time.Duration
}

// ApprovalManager implements mcpserver.ApprovalHandler and serves /v1/approvals/* endpoints.
type ApprovalManager struct {
	store          *HubStore
	broker         *EventBroker
	clock          func() time.Time
	sentinel       *Sentinel
	ledgerProvider LedgerProviderFunc
	mcpServerFunc  func(ctx context.Context) (*mcpserver.Server, error)
	agentVaultDir  string
	expectedPubB64 string
	stepUpVerifier StepUpVerifier
	ttl            time.Duration
}

// NewApprovalManager constructs an ApprovalManager.
func NewApprovalManager(cfg ApprovalManagerConfig) *ApprovalManager {
	ttl := cfg.ApprovalTTL
	if ttl <= 0 {
		ttl = DefaultApprovalTTL
	}
	return &ApprovalManager{
		store:          cfg.Store,
		broker:         cfg.Broker,
		clock:          cfg.Clock,
		sentinel:       cfg.Sentinel,
		ledgerProvider: cfg.LedgerProvider,
		mcpServerFunc:  cfg.MCPServerFunc,
		agentVaultDir:  strings.TrimSpace(cfg.AgentVaultDir),
		expectedPubB64: strings.TrimSpace(cfg.ExpectedPubB64),
		stepUpVerifier: cfg.StepUpVerifier,
		ttl:            ttl,
	}
}

func (m *ApprovalManager) nowShanghai() time.Time {
	return m.clock().In(model.Shanghai)
}

// CreatePendingApproval implements mcpserver.ApprovalHandler.
// It persists a remote_approval_requests voucher (15m TTL) and broadcasts EventApprovalRequested.
func (m *ApprovalManager) CreatePendingApproval(ctx context.Context, input mcpserver.PendingApprovalInput) (mcpserver.PendingApprovalResult, error) {
	approvalID, err := RandomPrefixedID("apr_")
	if err != nil {
		return mcpserver.PendingApprovalResult{}, err
	}
	now := m.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	expiresAt := now.Add(m.ttl).Format(time.RFC3339)

	agentKeyID := strings.TrimSpace(input.AgentKeyID)
	if agentKeyID == "" {
		agentKeyID = strings.TrimSpace(input.ActorID)
	}
	agentName := strings.TrimSpace(input.AgentName)
	if agentName == "" {
		agentName = strings.TrimSpace(input.ActorID)
	}
	action := strings.TrimSpace(input.Action)
	if action == "" {
		action = strings.TrimSpace(input.ToolName)
	}
	argsJSON := strings.TrimSpace(string(input.ArgumentsJSON))
	if argsJSON == "" || !json.Valid([]byte(argsJSON)) {
		argsJSON = "{}"
	}
	summaryObj := buildApprovalSummaryObject(input)
	summaryBytes, err := json.Marshal(summaryObj)
	if err != nil {
		return mcpserver.PendingApprovalResult{}, err
	}
	clientIP := strings.TrimSpace(input.ClientIP)
	networkZone := strings.TrimSpace(input.NetworkZone)
	if networkZone == "" {
		networkZone = ClassifyNetworkZone(clientIP)
	}
	channel := approvalChannelFromContext(ctx)

	if _, err := m.store.db.ExecContext(ctx, `
		INSERT INTO remote_approval_requests (
			approval_id, agent_key_id, agent_name, channel, action, target_id,
			expected_revision, arguments_json, summary_json, summary_hash, state,
			client_ip, network_zone, expires_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
		approvalID, agentKeyID, agentName, channel, action, strings.TrimSpace(input.TargetID),
		input.ExpectedRevision, argsJSON, string(summaryBytes), strings.TrimSpace(input.SummaryHash),
		clientIP, networkZone, expiresAt, nowStr, nowStr,
	); err != nil {
		return mcpserver.PendingApprovalResult{}, err
	}

	if m.broker != nil {
		m.broker.Publish(Event{
			Type: EventApprovalRequested,
			Payload: map[string]any{
				"approval_id":  approvalID,
				"agent_key_id": agentKeyID,
				"agent_name":   agentName,
				"action":       action,
				"target_id":    strings.TrimSpace(input.TargetID),
				"summary":      summaryObj,
				"summary_hash": strings.TrimSpace(input.SummaryHash),
				"client_ip":    clientIP,
				"network_zone": networkZone,
				"expires_at":   expiresAt,
			},
		})
	}

	instructions := fmt.Sprintf("操作 %s（目标 %s）已提交远程异步审批单 %s，请由主人在已信任设备核对差异并落印批准", action, strings.TrimSpace(input.TargetID), approvalID)
	return mcpserver.PendingApprovalResult{
		ApprovalID:   approvalID,
		State:        mcpserver.StateAwaitingApproval,
		ExpiresAt:    expiresAt,
		PollURL:      "/v1/approvals/" + approvalID,
		SummaryHash:  strings.TrimSpace(input.SummaryHash),
		Instructions: instructions,
	}, nil
}

func buildApprovalSummaryObject(input mcpserver.PendingApprovalInput) map[string]any {
	out := map[string]any{
		"tool_name":         input.ToolName,
		"action":            input.Action,
		"target_id":         input.TargetID,
		"expected_revision": input.ExpectedRevision,
	}
	if len(bytes.TrimSpace(input.SummaryJSON)) > 0 {
		var raw map[string]any
		if err := json.Unmarshal(input.SummaryJSON, &raw); err == nil {
			for k, v := range raw {
				out[k] = v
			}
		}
	}

	title := approvalActionTitle(input.Action)
	out["title"] = title

	var diffs []ApprovalDiffField
	if ep, ok := out["entry_preview"].(map[string]any); ok {
		if v, ok := ep["amount_minor"]; ok {
			out["amount_minor"] = v
		}
		if v, ok := ep["currency"].(string); ok && v != "" {
			out["currency"] = v
		}
		if v, ok := ep["direction"].(string); ok && v != "" {
			out["direction"] = v
		}
		if mVal := extractUntrustedString(ep["merchant"]); mVal != "" {
			out["merchant"] = mVal
		}
		beforeStatus, _ := ep["status"].(string)
		afterStatus := "confirmed"
		if input.Action == app.ActionReverseLedger {
			afterStatus = "reversed"
		}
		diffs = append(diffs, ApprovalDiffField{
			Field:  "status",
			Label:  "状态",
			Before: beforeStatus,
			After:  afterStatus,
		})
		if rev, ok := ep["revision"]; ok {
			diffs = append(diffs, ApprovalDiffField{
				Field:  "revision",
				Label:  "版本",
				Before: rev,
				After:  input.ExpectedRevision + 1,
			})
		}
	}
	if reason, ok := out["reason"].(string); ok && strings.TrimSpace(reason) != "" {
		out["note"] = strings.TrimSpace(reason)
		diffs = append(diffs, ApprovalDiffField{
			Field: "reason",
			Label: "说明",
			After: strings.TrimSpace(reason),
		})
	}
	if fr, ok := out["finance_request"].(map[string]any); ok {
		if v, ok := fr["amount_minor"]; ok {
			out["amount_minor"] = v
		}
		if v, ok := fr["actual_balance_minor"]; ok {
			out["amount_minor"] = v
		}
		if v, ok := fr["currency"].(string); ok && v != "" {
			out["currency"] = v
		}
		if v, ok := fr["note"].(string); ok && v != "" {
			out["note"] = v
		}
		diffs = append(diffs, ApprovalDiffField{
			Field: "finance_action",
			Label: "财务动作",
			After: input.Action,
		})
	}
	if len(diffs) == 0 {
		diffs = append(diffs, ApprovalDiffField{
			Field:  "target_id",
			Label:  "目标对象",
			Before: fmt.Sprintf("v%d", input.ExpectedRevision),
			After:  input.Action,
		})
	}
	out["diffs"] = diffs
	return out
}

func extractUntrustedString(v any) string {
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x)
	case map[string]any:
		if val, ok := x["value"].(string); ok {
			return strings.TrimSpace(val)
		}
	}
	return ""
}

func approvalActionTitle(action string) string {
	switch action {
	case app.ActionConfirmLedger:
		return "确认入账草稿"
	case app.ActionReverseLedger:
		return "冲销已确认账目"
	case app.ActionConfirmSubscriptionChange:
		return "确认订阅变更"
	case app.ActionConfirmAnomalyTriage:
		return "确认异常分诊"
	case app.ActionConfirmAmortizationApply:
		return "确认摊销分期"
	case app.ActionConfirmInvestmentReconcile:
		return "确认投资对账"
	case app.ActionConfirmFXSnapshot:
		return "确认汇率快照"
	case mcpserver.ToolAccountsReconcile:
		return "账户余额对账"
	case mcpserver.ToolAccountsTransfer:
		return "账户间转账"
	case mcpserver.ToolInvestmentsTrade:
		return "记录投资交易"
	default:
		return action
	}
}

func (m *ApprovalManager) expirePending(ctx context.Context) {
	nowStr := m.nowShanghai().Format(time.RFC3339)
	_, _ = m.store.db.ExecContext(ctx, `
		UPDATE remote_approval_requests
		SET state = 'expired', updated_at = ?
		WHERE state = 'pending' AND expires_at <= ?`, nowStr, nowStr)
}

func (m *ApprovalManager) getApprovalRecord(ctx context.Context, approvalID string) (RemoteApprovalRecord, error) {
	m.expirePending(ctx)
	var rec RemoteApprovalRecord
	var summaryJSON, receiptJSON string
	var passkeyInt int
	err := m.store.db.QueryRowContext(ctx, `
		SELECT approval_id, agent_key_id, agent_name, channel, action, target_id,
		       expected_revision, arguments_json, summary_json, summary_hash, state,
		       decided_by_device_id, decision_reason, passkey_verified, decided_at,
		       audit_id, receipt_json, error_message, client_ip, network_zone,
		       expires_at, created_at
		FROM remote_approval_requests
		WHERE approval_id = ?`, strings.TrimSpace(approvalID)).Scan(
		&rec.ApprovalID, &rec.AgentKeyID, &rec.AgentName, &rec.Channel, &rec.Action, &rec.TargetID,
		&rec.ExpectedRevision, &rec.argumentsJSON, &summaryJSON, &rec.SummaryHash, &rec.State,
		&rec.DecidedByDeviceID, &rec.DecisionReason, &passkeyInt, &rec.DecidedAt,
		&rec.AuditID, &receiptJSON, &rec.Error, &rec.ClientIP, &rec.NetworkZone,
		&rec.ExpiresAt, &rec.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return RemoteApprovalRecord{}, ErrNotFound
	}
	if err != nil {
		return RemoteApprovalRecord{}, err
	}
	rec.PasskeyVerified = passkeyInt != 0
	rec.Summary = map[string]any{}
	if strings.TrimSpace(summaryJSON) != "" {
		_ = json.Unmarshal([]byte(summaryJSON), &rec.Summary)
	}
	if strings.TrimSpace(receiptJSON) != "" {
		var receipt map[string]any
		if json.Unmarshal([]byte(receiptJSON), &receipt) == nil {
			rec.Receipt = receipt
		}
	}
	return rec, nil
}

// ListApprovals lists pending and historical approval vouchers ordered newest-first.
func (m *ApprovalManager) ListApprovals(ctx context.Context, state string, limit int) ([]RemoteApprovalRecord, error) {
	m.expirePending(ctx)
	if limit <= 0 || limit > 200 {
		limit = DefaultApprovalListCap
	}
	st := strings.ToLower(strings.TrimSpace(state))
	switch st {
	case "", "all", "pending", "approved", "rejected", "expired", "executed", "failed":
	default:
		return nil, fmt.Errorf("%w: invalid approval state %q", ErrInvalidArgument, state)
	}

	query := `
		SELECT approval_id, agent_key_id, agent_name, channel, action, target_id,
		       expected_revision, summary_json, summary_hash, state,
		       decided_by_device_id, decision_reason, passkey_verified, decided_at,
		       audit_id, receipt_json, error_message, client_ip, network_zone,
		       expires_at, created_at
		FROM remote_approval_requests`
	var args []any
	if st != "" && st != "all" {
		query += ` WHERE state = ?`
		args = append(args, st)
	}
	query += ` ORDER BY CASE WHEN state = 'pending' THEN 0 ELSE 1 END, created_at DESC, rowid DESC LIMIT ?`
	args = append(args, limit)

	rows, err := m.store.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]RemoteApprovalRecord, 0, 16)
	for rows.Next() {
		var rec RemoteApprovalRecord
		var summaryJSON, receiptJSON string
		var passkeyInt int
		if err := rows.Scan(
			&rec.ApprovalID, &rec.AgentKeyID, &rec.AgentName, &rec.Channel, &rec.Action, &rec.TargetID,
			&rec.ExpectedRevision, &summaryJSON, &rec.SummaryHash, &rec.State,
			&rec.DecidedByDeviceID, &rec.DecisionReason, &passkeyInt, &rec.DecidedAt,
			&rec.AuditID, &receiptJSON, &rec.Error, &rec.ClientIP, &rec.NetworkZone,
			&rec.ExpiresAt, &rec.CreatedAt,
		); err != nil {
			return nil, err
		}
		rec.PasskeyVerified = passkeyInt != 0
		rec.Summary = map[string]any{}
		if strings.TrimSpace(summaryJSON) != "" {
			_ = json.Unmarshal([]byte(summaryJSON), &rec.Summary)
		}
		if strings.TrimSpace(receiptJSON) != "" {
			var receipt map[string]any
			if json.Unmarshal([]byte(receiptJSON), &receipt) == nil {
				rec.Receipt = receipt
			}
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// Decide approves or rejects a pending approval voucher on behalf of an Owner device_session.
func (m *ApprovalManager) Decide(ctx context.Context, approvalID string, owner *Principal, req DecideApprovalRequest) (DecideApprovalResponse, error) {
	if owner == nil || owner.Kind != PrincipalDeviceSession {
		return DecideApprovalResponse{}, ErrScopeDenied
	}
	decision := strings.ToLower(strings.TrimSpace(req.Decision))
	if decision != "approve" && decision != "reject" {
		return DecideApprovalResponse{}, fmt.Errorf("%w: decision must be approve or reject", ErrInvalidArgument)
	}

	// Host ledger is required for approving and executing C-level actions.
	if decision == "approve" {
		if m.ledgerProvider == nil {
			return DecideApprovalResponse{}, ErrHostLedgerRequired
		}
		a, st, lerr := m.ledgerProvider(ctx)
		if lerr != nil {
			return DecideApprovalResponse{}, lerr
		}
		if a == nil || st == nil {
			return DecideApprovalResponse{}, ErrHostLedgerRequired
		}
	}

	passkeyVerified := false
	if decision == "approve" && m.sentinel != nil && m.sentinel.RequirePasskeyForCLevel(ctx) {
		if err := verifyStepUpAuth(ctx, m.store, m.stepUpVerifier, owner.SessionID, req.StepUpToken, req.PasskeyAssertion); err != nil {
			return DecideApprovalResponse{}, err
		}
		passkeyVerified = true
	}

	rec, err := m.getApprovalRecord(ctx, approvalID)
	if err != nil {
		return DecideApprovalResponse{}, err
	}
	if rec.State != "pending" {
		return DecideApprovalResponse{}, fmt.Errorf("%w: approval %s is already %s", ErrConflict, approvalID, rec.State)
	}
	if wantHash := strings.TrimSpace(req.SummaryHash); wantHash != "" && wantHash != rec.SummaryHash {
		return DecideApprovalResponse{}, fmt.Errorf("%w: summary_hash mismatch", ErrConflict)
	}

	nowStr := m.nowShanghai().Format(time.RFC3339)
	reason := strings.TrimSpace(req.Reason)

	if decision == "reject" {
		res, err := m.store.db.ExecContext(ctx, `
			UPDATE remote_approval_requests
			SET state = 'rejected', decided_by_device_id = ?, decided_by_session_id = ?,
			    decision_reason = ?, decided_at = ?, updated_at = ?
			WHERE approval_id = ? AND state = 'pending'`,
			owner.DeviceID, owner.SessionID, reason, nowStr, nowStr, rec.ApprovalID,
		)
		if err != nil {
			return DecideApprovalResponse{}, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return DecideApprovalResponse{}, fmt.Errorf("%w: approval %s already decided", ErrConflict, rec.ApprovalID)
		}
		m.publishApprovalDecided(rec.ApprovalID, "rejected", "", nowStr, reason)
		return DecideApprovalResponse{
			OK:         true,
			ApprovalID: rec.ApprovalID,
			State:      "rejected",
			DecidedAt:  nowStr,
		}, nil
	}

	// Atomically claim the pending voucher: pending -> approved.
	claimRes, err := m.store.db.ExecContext(ctx, `
		UPDATE remote_approval_requests
		SET state = 'approved', decided_by_device_id = ?, decided_by_session_id = ?,
		    decision_reason = ?, passkey_verified = ?, decided_at = ?, updated_at = ?
		WHERE approval_id = ? AND state = 'pending'`,
		owner.DeviceID, owner.SessionID, reason, boolToInt(passkeyVerified), nowStr, nowStr, rec.ApprovalID,
	)
	if err != nil {
		return DecideApprovalResponse{}, err
	}
	if n, _ := claimRes.RowsAffected(); n == 0 {
		return DecideApprovalResponse{}, fmt.Errorf("%w: approval %s already decided", ErrConflict, rec.ApprovalID)
	}

	auditID, receiptMap, execErr := m.executeApprovedVoucher(ctx, rec, owner)
	doneStr := m.nowShanghai().Format(time.RFC3339)
	if execErr != nil {
		errMsg := execErr.Error()
		_, _ = m.store.db.ExecContext(ctx, `
			UPDATE remote_approval_requests
			SET state = 'failed', error_message = ?, updated_at = ?
			WHERE approval_id = ?`, errMsg, doneStr, rec.ApprovalID)
		m.publishApprovalDecided(rec.ApprovalID, "failed", "", nowStr, errMsg)
		return DecideApprovalResponse{
			OK:         false,
			ApprovalID: rec.ApprovalID,
			State:      "failed",
			Error:      errMsg,
			DecidedAt:  nowStr,
		}, nil
	}

	receiptBytes, _ := json.Marshal(receiptMap)
	_, _ = m.store.db.ExecContext(ctx, `
		UPDATE remote_approval_requests
		SET state = 'executed', audit_id = ?, receipt_json = ?, updated_at = ?
		WHERE approval_id = ?`, auditID, string(receiptBytes), doneStr, rec.ApprovalID)

	m.publishApprovalDecided(rec.ApprovalID, "executed", auditID, nowStr, reason)
	if m.broker != nil {
		m.broker.Publish(Event{
			Type:      EventWorkspaceChanged,
			ProfileID: DefaultProfileID,
			DeviceID:  owner.DeviceID,
			Payload: map[string]any{
				"source":      "remote_approval",
				"approval_id": rec.ApprovalID,
				"action":      rec.Action,
				"target_id":   rec.TargetID,
				"audit_id":    auditID,
				"device_id":   owner.DeviceID,
			},
		})
	}
	return DecideApprovalResponse{
		OK:         true,
		ApprovalID: rec.ApprovalID,
		State:      "executed",
		AuditID:    auditID,
		Receipt:    receiptMap,
		DecidedAt:  nowStr,
	}, nil
}

func (m *ApprovalManager) executeApprovedVoucher(ctx context.Context, rec RemoteApprovalRecord, owner *Principal) (string, map[string]any, error) {
	if m.ledgerProvider == nil {
		return "", nil, ErrHostLedgerRequired
	}
	ledgerApp, ledgerStore, err := m.ledgerProvider(ctx)
	if err != nil {
		return "", nil, err
	}
	if ledgerApp == nil || ledgerStore == nil {
		return "", nil, ErrHostLedgerRequired
	}

	toolName := rec.Action
	if tn, ok := rec.Summary["tool_name"].(string); ok && strings.TrimSpace(tn) != "" {
		toolName = strings.TrimSpace(tn)
	}

	var confirmToken string
	if mcpserver.FinanceTool(toolName) {
		var q struct {
			Request json.RawMessage `json:"request"`
		}
		if err := json.Unmarshal([]byte(rec.argumentsJSON), &q); err != nil || len(bytes.TrimSpace(q.Request)) == 0 {
			return "", nil, fmt.Errorf("invalid finance approval arguments")
		}
		reqObj, err := mcpserver.FinanceRequest(toolName, q.Request)
		if err != nil {
			return "", nil, err
		}
		// IssueFinanceApproval enforces local user/cli actor identity.
		ownerApp := app.New(ledgerStore, app.WithClock(m.clock), app.WithConfig(app.Config{
			DefaultCurrency:   "CNY",
			DefaultActorType:  "user",
			DefaultActorID:    "owner:" + owner.DeviceID,
			DefaultEntrypoint: "cli",
		}))
		tok, err := ownerApp.IssueFinanceApproval(ctx, reqObj)
		if err != nil {
			return "", nil, err
		}
		confirmToken = tok.Token
	} else {
		tok, err := ledgerApp.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
			Action:           rec.Action,
			TargetID:         rec.TargetID,
			ExpectedRevision: rec.ExpectedRevision,
			ActorType:        "user",
			ActorID:          "owner:" + owner.DeviceID,
			Entrypoint:       "ui",
		})
		if err != nil {
			return "", nil, err
		}
		confirmToken = tok.Token
	}

	var srv *mcpserver.Server
	if m.mcpServerFunc != nil {
		srv, err = m.mcpServerFunc(ctx)
		if err != nil {
			return "", nil, err
		}
	} else {
		srv, err = mcpserver.NewServerWithOptions(ledgerApp, mcpserver.Policy{
			Role:          "owner",
			AllowedLevels: map[string]bool{"R": true, "D": true, "C": true},
			TransportMode: mcpserver.TransportModeRemoteScoped,
			ActorID:       "owner:" + owner.DeviceID,
		}, m.clock, mcpserver.ServerOptions{Store: ledgerStore})
		if err != nil {
			return "", nil, err
		}
	}

	actorID := rec.AgentName
	if strings.TrimSpace(actorID) == "" {
		actorID = "owner:" + owner.DeviceID
	}
	execPolicy := mcpserver.Policy{
		Role:           "owner",
		AllowedLevels:  map[string]bool{"R": true, "D": true, "C": true},
		TransportMode:  mcpserver.TransportModeRemoteScoped,
		AllowSensitive: true,
		ActorID:        actorID,
		KeyID:          rec.AgentKeyID,
	}

	toolRes, err := srv.ExecuteApprovedTool(ctx, toolName, json.RawMessage(rec.argumentsJSON), confirmToken, execPolicy)
	if err != nil {
		return "", nil, err
	}

	receiptMap := map[string]any{}
	if len(toolRes.Content) > 0 {
		_ = json.Unmarshal([]byte(toolRes.Content[0].Text), &receiptMap)
	}
	auditID := extractAuditIDFromEnvelope(receiptMap)
	return auditID, receiptMap, nil
}

func extractAuditIDFromEnvelope(env map[string]any) string {
	if env == nil {
		return ""
	}
	if s, ok := env["audit_id"].(string); ok && s != "" {
		return s
	}
	if data, ok := env["data"].(map[string]any); ok {
		if s, ok := data["audit_id"].(string); ok && s != "" {
			return s
		}
		if r, ok := data["receipt"].(map[string]any); ok {
			if s, ok := r["audit_id"].(string); ok && s != "" {
				return s
			}
		}
	}
	return ""
}

func (m *ApprovalManager) publishApprovalDecided(approvalID, state, auditID, decidedAt, reason string) {
	if m.broker == nil {
		return
	}
	payload := map[string]any{
		"approval_id": approvalID,
		"state":       state,
		"decided_at":  decidedAt,
	}
	if auditID != "" {
		payload["audit_id"] = auditID
	}
	if reason != "" {
		payload["decision_reason"] = reason
	}
	m.broker.Publish(Event{
		Type:    EventApprovalDecided,
		Payload: payload,
	})
}

func parseRemoteWaitDuration(raw string, maxDur time.Duration) time.Duration {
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
	if d < 0 {
		return 0
	}
	if d > maxDur {
		return maxDur
	}
	return d
}

// ServeHTTP handles /v1/approvals, /v1/approvals/{id}, and /v1/approvals/{id}/decide.
func (m *ApprovalManager) ServeHTTP(w http.ResponseWriter, r *http.Request, h *Handler) {
	path := r.URL.Path

	if path == "/v1/approvals" {
		if r.Method != http.MethodGet {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		if _, ok := authenticateOwnerSession(h, w, r); !ok {
			return
		}
		limit := DefaultApprovalListCap
		if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
			v, err := strconv.Atoi(raw)
			if err != nil || v <= 0 {
				WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid limit")
				return
			}
			limit = v
		}
		items, err := m.ListApprovals(r.Context(), r.URL.Query().Get("state"), limit)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"approvals": items})
		return
	}

	if !strings.HasPrefix(path, "/v1/approvals/") {
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown approvals endpoint")
		return
	}
	rest := strings.TrimPrefix(path, "/v1/approvals/")
	if strings.HasSuffix(rest, "/decide") {
		if r.Method != http.MethodPost {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		owner, ok := authenticateOwnerSession(h, w, r)
		if !ok {
			return
		}
		approvalID := strings.TrimSuffix(rest, "/decide")
		if approvalID == "" || strings.Contains(approvalID, "/") {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid approval_id")
			return
		}
		var req DecideApprovalRequest
		if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
			return
		}
		resp, err := m.Decide(r.Context(), approvalID, owner, req)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, resp)
		return
	}

	// GET /v1/approvals/{id}?wait=25s (Owner device_session OR originating agent_key only)
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	approvalID := rest
	if approvalID == "" || strings.Contains(approvalID, "/") {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid approval_id")
		return
	}

	callerAgentKeyID := ""
	isOwner := false
	if rawTok, hasBearer := extractBearerRaw(r); hasBearer && isNonSessionCredentialPrefix(rawTok) {
		if !isAgentKeyPrefix(rawTok) {
			WriteError(w, http.StatusForbidden, CodeScopeDenied, "credential cannot poll remote approvals")
			return
		}
		authRes, status, code, msg := authenticateAgentKey(m.agentVaultDir, m.expectedPubB64, m.clock().UTC(), rawTok, "")
		if status != 0 {
			WriteError(w, status, code, msg)
			return
		}
		callerAgentKeyID = strings.TrimSpace(authRes.Key.KeyID)
	} else {
		if _, err := h.AuthenticateRequest(r); err != nil {
			writeAuthError(w, err)
			return
		}
		isOwner = true
	}

	// Subscribe before reading to guarantee zero missed transitions during long-poll.
	waitDur := parseRemoteWaitDuration(r.URL.Query().Get("wait"), MaxApprovalLongPoll)
	var subCh <-chan Event
	var unsub func()
	if waitDur > 0 && m.broker != nil {
		subCh, unsub = m.broker.Subscribe("")
		defer unsub()
	}

	rec, err := m.getApprovalRecord(r.Context(), approvalID)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	if !isOwner && rec.AgentKeyID != callerAgentKeyID {
		WriteError(w, http.StatusForbidden, CodeScopeDenied, "agent key may only poll its own approval requests")
		return
	}

	if rec.State == "pending" && waitDur > 0 && subCh != nil {
		timer := time.NewTimer(waitDur)
		defer timer.Stop()
	waitLoop:
		for {
			select {
			case <-r.Context().Done():
				break waitLoop
			case <-m.broker.Done():
				break waitLoop
			case <-timer.C:
				break waitLoop
			case ev, open := <-subCh:
				if !open {
					break waitLoop
				}
				if ev.Type != EventApprovalDecided {
					continue
				}
				if payload, ok := ev.Payload.(map[string]any); ok {
					if id, _ := payload["approval_id"].(string); id == approvalID {
						break waitLoop
					}
				}
			}
		}
		if latest, lerr := m.getApprovalRecord(r.Context(), approvalID); lerr == nil {
			rec = latest
		}
	}

	WriteJSON(w, http.StatusOK, rec)
}
