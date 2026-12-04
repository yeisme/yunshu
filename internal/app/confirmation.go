package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	// Canonical C-level confirmation actions matching spec/agent-api.md §3.
	ActionConfirmLedger                  = "yunshu.ledger.confirm"
	ActionReverseLedger                  = "yunshu.ledger.reverse"
	ActionConfirmSubscriptionChange      = "yunshu.subscriptions.confirm_change"
	ActionConfirmAnomalyTriage           = "yunshu.anomalies.confirm_triage"
	ActionConfirmReimbursementSettlement = "yunshu.reimbursement.confirm_settlement"
	ActionConfirmFXSnapshot              = "yunshu.fx.confirm_snapshot"
	ActionConfirmAmortizationApply       = "yunshu.amortization.confirm_apply"
	ActionConfirmInvestmentReconcile     = "yunshu.investments.confirm_reconcile"
	ActionConfirmationTokenIssued        = "confirmation.token_issued"
	ActionConfirmationRejected           = "confirmation.rejected"
	CodeConflict                         = "YUNSHU_CONFLICT"

	// Default TTL for one-time human confirmation tokens.
	DefaultConfirmationTokenTTL = 10 * time.Minute
)

// ConfirmationTokenRequest requests a one-time human confirmation token from a
// trusted local UI or CLI boundary. Agents and MCP callers are strictly forbidden
// from self-issuing confirmation tokens.
type ConfirmationTokenRequest struct {
	Action           string        `json:"action"`
	TargetID         string        `json:"target_id"`
	ExpectedRevision int           `json:"expected_revision"`
	ActorType        string        `json:"actor_type,omitempty"` // must be "user"
	ActorID          string        `json:"actor_id,omitempty"`
	Entrypoint       string        `json:"entrypoint,omitempty"` // must be local human entrypoint: ui|cli|native|webview
	TTL              time.Duration `json:"ttl,omitempty"`
}

// ConfirmationToken is a one-time confirmation capability issued locally by the
// human owner and burned atomically upon first successful C-level execution.
type ConfirmationToken struct {
	TokenID          string `json:"token_id"`
	Token            string `json:"confirmation_token"`
	Action           string `json:"action"`
	TargetID         string `json:"target_id"`
	ExpectedRevision int    `json:"expected_revision"`
	SummaryHash      string `json:"summary_hash"`
	IssuedBy         string `json:"issued_by"`
	Entrypoint       string `json:"entrypoint"`
	IssuedAt         string `json:"issued_at"`
	ExpiresAt        string `json:"expires_at"`
	ConfirmEntryURI  string `json:"confirm_entry_uri"`
}

// PendingConfirmationItem contains a public review handle. Drafts awaiting token
// issuance have a digest-bound handle and no expiry.
type PendingConfirmationItem struct {
	TokenID      string `json:"token_id"`
	Action       string `json:"action"`
	TargetID     string `json:"target_id"`
	Summary      string `json:"summary"`
	DigestSHA256 string `json:"digest_sha256"`
	State        string `json:"state"`
	CreatedAt    string `json:"created_at"`
	ExpiresAt    string `json:"expires_at"`
}

// ConfirmationEntryInfo describes where the human owner must go to review and
// issue a one-time confirmation token for a C-level action.
type ConfirmationEntryInfo struct {
	Action           string `json:"action"`
	TargetID         string `json:"target_id,omitempty"`
	ExpectedRevision int    `json:"expected_revision,omitempty"`
	UIURI            string `json:"ui_uri"`
	CLICommand       string `json:"cli_command"`
	Instructions     string `json:"instructions"`
}

// BuildConfirmationEntryInfo returns deterministic human confirmation guidance
// attached to YUNSHU_CONFIRMATION_REQUIRED responses and draft outputs.
func BuildConfirmationEntryInfo(action, targetID string, expectedRevision int) ConfirmationEntryInfo {
	tid := strings.TrimSpace(targetID)
	placeholder := tid
	if placeholder == "" {
		placeholder = "<id>"
	}
	revFlag := ""
	if expectedRevision > 0 {
		revFlag = fmt.Sprintf(" --expected-revision %d", expectedRevision)
	}
	var uiURI, cliCmd string
	switch action {
	case ActionConfirmLedger:
		uiURI = "ui://ledger/pending/" + placeholder
		cliCmd = fmt.Sprintf("yunshu ledger confirm %s --confirm <token>", placeholder)
	case ActionReverseLedger:
		uiURI = "ui://ledger/entry/" + placeholder + "/reverse"
		cliCmd = fmt.Sprintf("yunshu ledger reverse %s --reason <reason> --confirm <token>", placeholder)
	case ActionConfirmSubscriptionChange:
		uiURI = "ui://subscriptions/changes/" + placeholder
		cliCmd = fmt.Sprintf("yunshu subscription confirm-change %s --confirm <token>", placeholder)
	case ActionConfirmAnomalyTriage:
		uiURI = "ui://anomalies/triage/" + placeholder
		cliCmd = fmt.Sprintf("yunshu anomaly confirm %s --confirm <token>", placeholder)
	case ActionConfirmReimbursementSettlement:
		uiURI = "ui://reimbursements/settlement-drafts/" + placeholder
		cliCmd = fmt.Sprintf("yunshu settlement confirm %s --confirm <token>", placeholder)
	case ActionConfirmFXSnapshot:
		uiURI = "ui://fx/drafts/" + placeholder
		cliCmd = fmt.Sprintf("yunshu fx confirm %s --confirm <token>", placeholder)
	case ActionConfirmAmortizationApply:
		uiURI = "ui://amortization/draft/" + placeholder
		cliCmd = fmt.Sprintf("yunshu amortization confirm %s --confirm <token>", placeholder)
	case ActionConfirmInvestmentReconcile:
		uiURI = "ui://investments/reconcile/" + placeholder
		cliCmd = fmt.Sprintf("yunshu investment confirm %s --confirm <token>", placeholder)
	default:
		uiURI = "ui://review/confirm/" + placeholder
		cliCmd = fmt.Sprintf("yunshu review confirm %s --confirm <token>", placeholder)
	}
	issueHint := fmt.Sprintf("yunshu-mcp --issue-confirm-token --action %s --target %s%s", action, placeholder, revFlag)
	return ConfirmationEntryInfo{
		Action:           action,
		TargetID:         tid,
		ExpectedRevision: expectedRevision,
		UIURI:            uiURI,
		CLICommand:       cliCmd,
		Instructions:     fmt.Sprintf("请前往云枢本地确认入口 %s 或在本地终端执行 `%s`（签发令牌：`%s`）完成人工确认", uiURI, cliCmd, issueHint),
	}
}

// ensureMCPWorkflowSchema keeps workflow writes working on databases that
// predate schema v7. A current database runs no DDL here: the v7 migration
// installs these tables (internal/store/schema_v7.sql).
func ensureMCPWorkflowSchema(ctx context.Context, tx *sql.Tx) error {
	return store.EnsureWorkflowSchema(ctx, tx)
}

func hashSecretToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return "sha256:" + hex.EncodeToString(sum[:])
}

func validConfirmAction(action string) bool {
	switch action {
	case ActionConfirmLedger,
		ActionReverseLedger,
		ActionConfirmSubscriptionChange,
		ActionConfirmAnomalyTriage,
		ActionConfirmReimbursementSettlement,
		ActionConfirmFXSnapshot,
		ActionConfirmAmortizationApply,
		ActionConfirmInvestmentReconcile:
		return true
	default:
		return false
	}
}

type workflowDraftRow struct {
	DraftID        string
	Kind           string
	TargetID       string
	BaseRevision   int
	State          string
	IdempotencyKey string
	ActorType      string
	ActorID        string
	Entrypoint     string
	PayloadJSON    string
	PreviewJSON    string
	AuditID        string
	AppliedAuditID string
	CreatedAt      string
	UpdatedAt      string
}

func loadWorkflowDraftTx(ctx context.Context, tx *sql.Tx, draftID, expectedKind string) (workflowDraftRow, error) {
	var r workflowDraftRow
	var applied sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT draft_id, kind, target_id, base_revision, state, idempotency_key,
		       actor_type, actor_id, entrypoint, payload_json, preview_json,
		       audit_id, applied_audit_id, created_at, updated_at
		FROM app_workflow_drafts
		WHERE draft_id = ?`, draftID,
	).Scan(
		&r.DraftID, &r.Kind, &r.TargetID, &r.BaseRevision, &r.State, &r.IdempotencyKey,
		&r.ActorType, &r.ActorID, &r.Entrypoint, &r.PayloadJSON, &r.PreviewJSON,
		&r.AuditID, &applied, &r.CreatedAt, &r.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return workflowDraftRow{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到草稿 %s", draftID)).WithDetail("draft_id", draftID)
	}
	if err != nil {
		return workflowDraftRow{}, err
	}
	if applied.Valid {
		r.AppliedAuditID = applied.String
	}
	if expectedKind != "" && r.Kind != expectedKind {
		return workflowDraftRow{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("草稿 %s 类型为 %s，期望 %s", draftID, r.Kind, expectedKind)).WithDetail("draft_id", draftID)
	}
	return r, nil
}

func computeConfirmTargetSummaryTx(ctx context.Context, tx *sql.Tx, action, targetID string) (int, string, error) {
	switch action {
	case ActionConfirmLedger:
		snap, err := loadEntrySnapshot(ctx, tx, targetID)
		if err != nil {
			return 0, "", err
		}
		if snap.Status != "pending" {
			return snap.Revision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 当前状态为 %s，不可确认", targetID, snap.Status)).WithDetail("entry_id", targetID)
		}
		return snap.Revision, HashSnapshot(snap), nil

	case ActionReverseLedger:
		snap, err := loadEntrySnapshot(ctx, tx, targetID)
		if err != nil {
			return 0, "", err
		}
		if snap.Status != "confirmed" {
			return snap.Revision, "", NewError(CodeInvalidArgument, false, fmt.Sprintf("仅已确认账目允许冲销（当前状态: %s）", snap.Status)).WithDetail("entry_id", targetID)
		}
		return snap.Revision, HashSnapshot(snap), nil

	case ActionConfirmSubscriptionChange:
		draft, err := loadWorkflowDraftTx(ctx, tx, targetID, "subscription_change")
		if err != nil {
			return 0, "", err
		}
		if draft.State != "pending" {
			return draft.BaseRevision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("订阅变更草稿 %s 当前状态为 %s，无法确认", targetID, draft.State)).WithDetail("change_draft_id", targetID)
		}
		sub, err := loadSubscriptionSnapshot(ctx, tx, draft.TargetID)
		if err != nil {
			return 0, "", err
		}
		if sub.Revision != draft.BaseRevision {
			return sub.Revision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("订阅 %s 在预览后已变更（草稿基于 revision=%d，当前 revision=%d），请重新预览", draft.TargetID, draft.BaseRevision, sub.Revision)).WithDetail("subscription_id", draft.TargetID)
		}
		sum := HashSnapshot(struct {
			DraftID      string               `json:"draft_id"`
			TargetID     string               `json:"target_id"`
			PayloadJSON  string               `json:"payload_json"`
			Subscription SubscriptionSnapshot `json:"subscription"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, Subscription: sub})
		return sub.Revision, sum, nil

	case ActionConfirmAnomalyTriage:
		draft, err := loadWorkflowDraftTx(ctx, tx, targetID, "anomaly_triage")
		if err != nil {
			return 0, "", err
		}
		if draft.State != "pending" {
			return draft.BaseRevision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("异常分诊草稿 %s 当前状态为 %s，无法确认", targetID, draft.State)).WithDetail("triage_draft_id", targetID)
		}
		anom, err := loadAnomalyTx(ctx, tx, draft.TargetID)
		if err != nil {
			return 0, "", err
		}
		if anom.Revision != draft.BaseRevision {
			return anom.Revision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("异常 %s 在预览后已变更（草稿基于 revision=%d，当前 revision=%d），请重新预览", draft.TargetID, draft.BaseRevision, anom.Revision)).WithDetail("anomaly_id", draft.TargetID)
		}
		sum := HashSnapshot(struct {
			DraftID     string          `json:"draft_id"`
			TargetID    string          `json:"target_id"`
			PayloadJSON string          `json:"payload_json"`
			Anomaly     model.EventCase `json:"anomaly"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, Anomaly: anom})
		return anom.Revision, sum, nil

	case ActionConfirmReimbursementSettlement:
		if err := EnsureV06WorkflowDraftsTx(ctx, tx); err != nil {
			return 0, "", err
		}
		draft, err := loadV06WorkflowDraftTx(ctx, tx, targetID, v06DraftKindSettlement)
		if err != nil {
			return 0, "", err
		}
		if draft.State != "pending" {
			return draft.BaseRevision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("报销结清草稿 %s 当前状态为 %s，无法确认", targetID, draft.State)).WithDetail("settlement_draft_id", targetID)
		}
		var payload v06SettlementDraftPayload
		if err := json.Unmarshal([]byte(draft.PayloadJSON), &payload); err != nil {
			return 0, "", err
		}
		claimID := strings.TrimSpace(payload.ClaimID)
		if claimID == "" {
			claimID = draft.TargetID
		}
		claim, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return 0, "", err
		}
		if claim.Revision != draft.BaseRevision {
			return claim.Revision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("报销单 %s 在预览后已变更（草稿基于 revision=%d，当前 revision=%d），请重新预览", claimID, draft.BaseRevision, claim.Revision)).WithDetail("claim_id", claimID)
		}
		sum := HashSnapshot(struct {
			DraftID     string                     `json:"draft_id"`
			TargetID    string                     `json:"target_id"`
			PayloadJSON string                     `json:"payload_json"`
			Claim       ReimbursementClaimSnapshot `json:"claim"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, Claim: claim})
		return claim.Revision, sum, nil

	case ActionConfirmFXSnapshot:
		if err := EnsureV06WorkflowDraftsTx(ctx, tx); err != nil {
			return 0, "", err
		}
		draft, err := loadV06WorkflowDraftTx(ctx, tx, targetID, v06DraftKindFX)
		if err != nil {
			return 0, "", err
		}
		if draft.State != "pending" {
			return draft.BaseRevision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("汇率快照草稿 %s 当前状态为 %s，无法确认", targetID, draft.State)).WithDetail("fx_draft_id", targetID)
		}
		sum := HashSnapshot(struct {
			DraftID     string `json:"draft_id"`
			TargetID    string `json:"target_id"`
			PayloadJSON string `json:"payload_json"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON})
		return draft.BaseRevision, sum, nil

	case ActionConfirmAmortizationApply:
		draft, err := loadWorkflowDraftTx(ctx, tx, targetID, "amortization_apply")
		if err != nil {
			return 0, "", err
		}
		if draft.State != "pending" {
			return draft.BaseRevision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("摊销草稿 %s 当前状态为 %s，无法确认", targetID, draft.State)).WithDetail("draft_id", targetID)
		}
		src, err := loadEntrySnapshot(ctx, tx, draft.TargetID)
		if err != nil {
			return 0, "", err
		}
		if src.Revision != draft.BaseRevision {
			return src.Revision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("摊销源账 %s 在预览后已变更（草稿基于 revision=%d，当前 revision=%d），请重新预览", draft.TargetID, draft.BaseRevision, src.Revision)).WithDetail("source_entry_id", draft.TargetID)
		}
		if src.Status != "confirmed" {
			return src.Revision, "", NewError(CodeInvalidArgument, false, fmt.Sprintf("摊销源账必须为已确认状态（当前状态: %s）", src.Status)).WithDetail("source_entry_id", src.EntryID)
		}
		sum := HashSnapshot(struct {
			DraftID     string        `json:"draft_id"`
			TargetID    string        `json:"target_id"`
			PayloadJSON string        `json:"payload_json"`
			SourceEntry EntrySnapshot `json:"source_entry"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, SourceEntry: src})
		return src.Revision, sum, nil

	case ActionConfirmInvestmentReconcile:
		draft, err := loadWorkflowDraftTx(ctx, tx, targetID, "investment_reconcile")
		if err != nil {
			return 0, "", err
		}
		if draft.State != "pending" {
			return draft.BaseRevision, "", NewError(CodeRevisionConflict, false, fmt.Sprintf("投资对账草稿 %s 当前状态为 %s，无法确认", targetID, draft.State)).WithDetail("draft_id", targetID)
		}
		if _, _, err := verifyInvestmentHoldingsBaselineTx(ctx, tx, draft); err != nil {
			return 0, "", err
		}
		sum := HashSnapshot(struct {
			DraftID     string `json:"draft_id"`
			TargetID    string `json:"target_id"`
			PayloadJSON string `json:"payload_json"`
			PreviewJSON string `json:"preview_json"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, PreviewJSON: draft.PreviewJSON})
		return draft.BaseRevision, sum, nil

	default:
		return 0, "", NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的确认动作: %q", action)).WithDetail("field", "action")
	}
}

// IssueConfirmationToken mints a durable, single-use, revision-bound human
// confirmation token. It strictly rejects non-human actors and non-local entrypoints
// (including "mcp") so an Agent can never self-confirm.
func (a *App) IssueConfirmationToken(ctx context.Context, req ConfirmationTokenRequest) (ConfirmationToken, error) {
	if err := a.requireStore(); err != nil {
		return ConfirmationToken{}, err
	}
	action := strings.TrimSpace(req.Action)
	if !validConfirmAction(action) {
		return ConfirmationToken{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 C 级确认动作: %q", req.Action)).WithDetail("field", "action")
	}
	targetID := strings.TrimSpace(req.TargetID)
	if targetID == "" {
		return ConfirmationToken{}, NewError(CodeInvalidArgument, false, "target_id 必填").WithDetail("field", "target_id")
	}
	if req.ExpectedRevision <= 0 {
		return ConfirmationToken{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}

	actorType := strings.TrimSpace(req.ActorType)
	if actorType == "" {
		actorType = "user"
	}
	if actorType != "user" {
		return ConfirmationToken{}, NewError(CodePermissionDenied, false, "Agent 无权自签发人工确认令牌，必须由本机用户确认")
	}
	actorID := strings.TrimSpace(req.ActorID)
	if actorID == "" {
		actorID = "local-owner"
	}
	entrypoint := strings.TrimSpace(req.Entrypoint)
	if entrypoint == "" {
		entrypoint = "cli"
	}
	switch entrypoint {
	case "ui", "cli", "native", "webview":
	default:
		return ConfirmationToken{}, NewError(CodePermissionDenied, false, fmt.Sprintf("入口 %q 不允许签发人工确认令牌（仅限本机 ui/cli/native/webview）", entrypoint))
	}

	ttl := req.TTL
	if ttl <= 0 {
		ttl = DefaultConfirmationTokenTTL
	}
	if ttl > 24*time.Hour {
		return ConfirmationToken{}, NewError(CodeInvalidArgument, false, "确认令牌有效期不能超过 24 小时").WithDetail("field", "ttl")
	}

	now := a.now().In(model.Shanghai)
	expires := now.Add(ttl)
	issuedAtStr := now.Format(time.RFC3339Nano)
	expiresAtStr := expires.Format(time.RFC3339Nano)

	var rawBytes [24]byte
	if _, err := rand.Read(rawBytes[:]); err != nil {
		return ConfirmationToken{}, WrapError(CodeStorageUnavailable, true, "生成随机确认令牌失败", err)
	}
	plainToken := "yct_" + hex.EncodeToString(rawBytes[:])
	tokenHash := hashSecretToken(plainToken)
	tokenID := "ctok_" + model.NewRequestID()

	var out ConfirmationToken
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		currentRev, summaryHash, err := computeConfirmTargetSummaryTx(ctx, tx, action, targetID)
		if err != nil {
			return err
		}
		if currentRev != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d，请重新预览", req.ExpectedRevision, currentRev)).
				WithDetail("target_id", targetID)
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO app_confirmation_tokens(
				token_id, token_hash, action, target_id, expected_revision, summary_hash,
				issued_by, entrypoint, issued_at, expires_at, expires_at_ms, consumed_at, consumed_audit_id
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
			tokenID, tokenHash, action, targetID, req.ExpectedRevision, summaryHash,
			actorID, entrypoint, issuedAtStr, expiresAtStr, expires.UnixMilli(),
		); err != nil {
			return err
		}

		// Record token issuance in the same transaction without persisting the
		// bearer secret. The token hash remains in app_confirmation_tokens and
		// the audit event only links the durable token ID and target summary.
		afterHash := confirmationIssuanceHash(tokenID, action, targetID, req.ExpectedRevision, summaryHash)
		if _, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			ActorID:          actorID,
			ActorType:        actorType,
			Entrypoint:       entrypoint,
			Action:           ActionConfirmationTokenIssued,
			PermissionUsed:   "C",
			ResourceRefs:     []string{tokenID, targetID},
			IdempotencyKey:   tokenID,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       "",
			AfterHash:        afterHash,
			OccurredAt:       issuedAtStr,
		}); err != nil {
			return err
		}

		info := BuildConfirmationEntryInfo(action, targetID, req.ExpectedRevision)
		out = ConfirmationToken{
			TokenID:          tokenID,
			Token:            plainToken,
			Action:           action,
			TargetID:         targetID,
			ExpectedRevision: req.ExpectedRevision,
			SummaryHash:      summaryHash,
			IssuedBy:         actorID,
			Entrypoint:       entrypoint,
			IssuedAt:         issuedAtStr,
			ExpiresAt:        expiresAtStr,
			ConfirmEntryURI:  info.UIURI,
		}
		return nil
	})
	if err != nil {
		return ConfirmationToken{}, MapError(err)
	}
	return out, nil
}

type verifiedToken struct {
	TokenID          string
	Action           string
	TargetID         string
	ExpectedRevision int
	SummaryHash      string
	IssuedBy         string
	Entrypoint       string
}

func requireConfirmationError(action, targetID string, expectedRevision int) *AppError {
	info := BuildConfirmationEntryInfo(action, targetID, expectedRevision)
	return NewError(CodeConfirmationRequired, false, fmt.Sprintf("需要人工确认：%s", info.Instructions)).
		WithDetail("action", action).
		WithDetail("target_id", info.TargetID).
		WithDetail("confirm_ui_uri", info.UIURI).
		WithDetail("confirm_cli", info.CLICommand).
		WithDetail("instructions", info.Instructions)
}

// verifyConfirmationTokenTx validates that the one-time confirmation_token exists,
// has not been consumed, has not expired, matches action + targetID, and matches
// the caller's expectedRevision and current target summary hash.
func verifyConfirmationTokenTx(ctx context.Context, tx *sql.Tx, plainToken, action, targetID string, expectedRevision int, currentRev int, currentSummaryHash string, now time.Time) (verifiedToken, error) {
	tok := strings.TrimSpace(plainToken)
	if tok == "" {
		return verifiedToken{}, requireConfirmationError(action, targetID, expectedRevision)
	}
	computedHash := hashSecretToken(tok)

	var row verifiedToken
	var storedHash string
	var expiresAtMS int64
	var consumedAt sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT token_id, token_hash, action, target_id, expected_revision, summary_hash,
		       issued_by, entrypoint, expires_at_ms, consumed_at
		FROM app_confirmation_tokens
		WHERE token_hash = ?`, computedHash,
	).Scan(
		&row.TokenID, &storedHash, &row.Action, &row.TargetID, &row.ExpectedRevision, &row.SummaryHash,
		&row.IssuedBy, &row.Entrypoint, &expiresAtMS, &consumedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		info := BuildConfirmationEntryInfo(action, targetID, expectedRevision)
		return verifiedToken{}, NewError(CodeAuthInvalidToken, false, fmt.Sprintf("confirmation_token 无效，请重新前往 %s 获取一次性确认令牌", info.UIURI)).
			WithDetail("confirm_ui_uri", info.UIURI).
			WithDetail("confirm_cli", info.CLICommand)
	}
	if err != nil {
		return verifiedToken{}, err
	}
	if subtle.ConstantTimeCompare([]byte(storedHash), []byte(computedHash)) != 1 {
		return verifiedToken{}, NewError(CodeAuthInvalidToken, false, "confirmation_token 校验失败")
	}
	if consumedAt.Valid {
		info := BuildConfirmationEntryInfo(action, targetID, expectedRevision)
		return verifiedToken{}, NewError(CodeAuthInvalidToken, false, fmt.Sprintf("confirmation_token 已被使用（一次性令牌用后即废），如需再次操作请重新前往 %s 获取新令牌", info.UIURI)).
			WithDetail("token_id", row.TokenID).
			WithDetail("confirm_ui_uri", info.UIURI)
	}
	if now.UnixMilli() >= expiresAtMS {
		info := BuildConfirmationEntryInfo(action, targetID, expectedRevision)
		return verifiedToken{}, NewError(CodeAuthInvalidToken, false, fmt.Sprintf("confirmation_token 已过期，请重新前往 %s 获取新令牌", info.UIURI)).
			WithDetail("token_id", row.TokenID).
			WithDetail("confirm_ui_uri", info.UIURI)
	}
	if row.Action != action || row.TargetID != targetID {
		return verifiedToken{}, NewError(CodeAuthInvalidToken, false, fmt.Sprintf("confirmation_token 绑定对象不匹配（令牌绑定 %s/%s，请求 %s/%s）", row.Action, row.TargetID, action, targetID)).
			WithDetail("token_id", row.TokenID)
	}
	if expectedRevision <= 0 {
		return verifiedToken{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}
	if currentRev != expectedRevision || row.ExpectedRevision != expectedRevision {
		return verifiedToken{}, NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：请求 expected_revision=%d，令牌绑定 revision=%d，当前 revision=%d，请重新预览", expectedRevision, row.ExpectedRevision, currentRev)).
			WithDetail("target_id", targetID)
	}
	if currentSummaryHash != "" && row.SummaryHash != currentSummaryHash {
		return verifiedToken{}, NewError(CodeRevisionConflict, false, "预览后目标数据摘要已发生变化，请重新预览并签发新确认令牌").
			WithDetail("target_id", targetID)
	}
	return row, nil
}

func consumeConfirmationTokenTx(ctx context.Context, tx *sql.Tx, tokenID, auditID, nowStr string) error {
	res, err := tx.ExecContext(ctx, `
		UPDATE app_confirmation_tokens
		SET consumed_at = ?, consumed_audit_id = ?
		WHERE token_id = ? AND consumed_at IS NULL`,
		nowStr, auditID, tokenID,
	)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return NewError(CodeAuthInvalidToken, false, "confirmation_token 已被并发消耗（一次性令牌不可复用）").WithDetail("token_id", tokenID)
	}
	return nil
}

// loadAnomalyTx reads a single event_cases row by case_id.
func loadAnomalyTx(ctx context.Context, tx *sql.Tx, caseID string) (model.EventCase, error) {
	var c model.EventCase
	var refsRaw string
	err := tx.QueryRowContext(ctx, `
		SELECT case_id, kind, severity, status, resource_refs, dedupe_key, detected_at, revision
		FROM event_cases
		WHERE case_id = ?`, caseID,
	).Scan(&c.CaseID, &c.Kind, &c.Severity, &c.Status, &refsRaw, &c.DedupeKey, &c.DetectedAt, &c.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		return model.EventCase{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到异常事件单 %s", caseID)).WithDetail("anomaly_id", caseID)
	}
	if err != nil {
		return model.EventCase{}, err
	}
	if err := json.Unmarshal([]byte(refsRaw), &c.ResourceRefs); err != nil {
		return model.EventCase{}, err
	}
	if c.ResourceRefs == nil {
		c.ResourceRefs = []string{}
	}
	return c, nil
}

func confirmationIssuanceHash(tokenID, action, targetID string, revision int, summaryHash string) string {
	return HashSnapshot(struct {
		TokenID          string `json:"token_id"`
		Action           string `json:"action"`
		TargetID         string `json:"target_id"`
		ExpectedRevision int    `json:"expected_revision"`
		SummaryHash      string `json:"summary_hash"`
	}{
		TokenID:          tokenID,
		Action:           action,
		TargetID:         targetID,
		ExpectedRevision: revision,
		SummaryHash:      summaryHash,
	})
}

func inboxDigest(action, targetID, payload string) string {
	return strings.TrimPrefix(HashSnapshot([3]string{action, targetID, payload}), "sha256:")
}

func confirmationConflict(message string) *AppError {
	err := NewError(CodeConflict, false, message)
	err.Category = "conflict"
	return err
}

// ListPendingConfirmations reads issued capabilities and workflow drafts in one snapshot.
func (a *App) ListPendingConfirmations(ctx context.Context) ([]PendingConfirmationItem, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	items := []PendingConfirmationItem{}
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		nowMS := a.now().UnixMilli()
		rows, err := tx.QueryContext(ctx, `SELECT t.token_id, t.action, t.target_id, t.expected_revision, t.summary_hash,
			t.issued_at, t.expires_at, t.expires_at_ms, e.after_hash
			FROM app_confirmation_tokens t LEFT JOIN audit_events e ON e.action=? AND e.idempotency_key=t.token_id
			WHERE t.consumed_at IS NULL`, ActionConfirmationTokenIssued)
		if err != nil {
			return err
		}
		defer rows.Close()
		issued := make(map[[2]string]bool)
		for rows.Next() {
			var item PendingConfirmationItem
			var revision int
			var summaryHash string
			var expiresMS int64
			var issuance sql.NullString
			if err := rows.Scan(&item.TokenID, &item.Action, &item.TargetID, &revision, &summaryHash, &item.CreatedAt, &item.ExpiresAt, &expiresMS, &issuance); err != nil {
				return err
			}
			item.State = "pending"
			if nowMS >= expiresMS {
				item.State = "expired"
			}
			item.DigestSHA256 = inboxDigest(item.Action, item.TargetID, summaryHash)
			// Some legacy CLI issuers have no immutable issuance audit to verify on rejection.
			if !issuance.Valid {
				item.TokenID = "token:" + item.DigestSHA256 + ":" + item.TokenID
			} else if issuance.String != confirmationIssuanceHash(item.TokenID, item.Action, item.TargetID, revision, summaryHash) {
				return confirmationConflict("确认令牌摘要不匹配")
			}
			item.Summary = fmt.Sprintf("%s · %s · v%d", item.Action, item.TargetID, revision)
			// Only display live merchant/amount data if it is still the exact issued snapshot.
			if item.Action == ActionConfirmLedger || item.Action == ActionReverseLedger {
				snap, err := loadEntrySnapshot(ctx, tx, item.TargetID)
				if err != nil && ErrorCode(err) != CodeNotFound {
					return err
				}
				if err == nil && HashSnapshot(snap) == summaryHash {
					item.Summary = fmt.Sprintf("%s · %s · %d %s（最小货币单位）", snap.BusinessDate, derefStr(snap.MerchantName), snap.AmountMinor, snap.Currency)
				}
			}
			items = append(items, item)
			action := item.Action
			if action == "yunshu.settlement.confirm" {
				action = ActionConfirmReimbursementSettlement
			}
			issued[[2]string{action, item.TargetID}] = true
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for _, table := range []string{"app_workflow_drafts", "v06_workflow_drafts"} {
			drafts, err := readInboxDrafts(ctx, tx, table, "")
			if err != nil {
				return err
			}
			for _, draft := range drafts {
				if !issued[[2]string{draft.Action, draft.TargetID}] {
					items = append(items, draft)
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, MapError(err)
	}
	// Writers use RFC3339Nano and may store different offsets and fractional precision.
	slices.SortFunc(items, func(i, j PendingConfirmationItem) int {
		ti, _ := time.Parse(time.RFC3339Nano, i.CreatedAt)
		tj, _ := time.Parse(time.RFC3339Nano, j.CreatedAt)
		if n := tj.Compare(ti); n != 0 {
			return n
		}
		return strings.Compare(j.TokenID, i.TokenID)
	})
	return items, nil
}

var inboxDraftActions = map[string]string{
	"subscription_change":  ActionConfirmSubscriptionChange,
	"anomaly_triage":       ActionConfirmAnomalyTriage,
	"amortization_apply":   ActionConfirmAmortizationApply,
	"investment_reconcile": ActionConfirmInvestmentReconcile,
	v06DraftKindSettlement: ActionConfirmReimbursementSettlement,
	v06DraftKindFX:         ActionConfirmFXSnapshot,
}

// readInboxDrafts accepts only the two known schemas. The v0.6 table is created on first use.
func readInboxDrafts(ctx context.Context, tx *sql.Tx, table, id string) ([]PendingConfirmationItem, error) {
	var preview string
	switch table {
	case "app_workflow_drafts":
		preview = "preview_json"
	case "v06_workflow_drafts":
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name=? AND type='table')`, table).Scan(&exists); err != nil || !exists {
			return nil, err
		}
		preview = "result_json"
	default:
		return nil, NewError(CodeNotFound, false, "未找到确认草稿")
	}
	query := `SELECT draft_id,kind,target_id,base_revision,payload_json,` + preview + `,state,created_at FROM ` + table
	var args []any
	if id == "" {
		query += ` WHERE state='pending'`
	} else {
		query += ` WHERE draft_id=?`
		args = append(args, id)
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []PendingConfirmationItem
	for rows.Next() {
		var item PendingConfirmationItem
		var kind, target, payload, previewJSON string
		var revision int
		if err := rows.Scan(&item.TargetID, &kind, &target, &revision, &payload, &previewJSON, &item.State, &item.CreatedAt); err != nil {
			return nil, err
		}
		item.Action = inboxDraftActions[kind]
		if item.Action == "" {
			continue
		}
		item.Summary = target + " · " + payload
		snapshot := HashSnapshot([]any{target, revision, payload, previewJSON})
		item.DigestSHA256 = inboxDigest(item.Action, item.TargetID, snapshot)
		item.TokenID = "draft:" + table + ":" + item.DigestSHA256 + ":" + item.TargetID
		items = append(items, item)
	}
	return items, rows.Err()
}

// RejectPendingConfirmation burns an issued token or rejects a reviewed draft. Both
// the state change and its hash-chained audit event commit in the same transaction.
func (a *App) RejectPendingConfirmation(ctx context.Context, tokenID string, reason string) error {
	tokenID = strings.TrimSpace(tokenID)
	if tokenID == "" {
		return NewError(CodeInvalidArgument, false, "token_id 必填").WithDetail("field", "token_id")
	}
	if err := a.requireStore(); err != nil {
		return err
	}
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		rec := AuditRecord{
			ActorID:        a.config.DefaultActorID,
			ActorType:      a.config.DefaultActorType,
			Entrypoint:     a.config.DefaultEntrypoint,
			Action:         ActionConfirmationRejected,
			PermissionUsed: "C",
			EvidenceRefs:   []string{"reason:" + reason},
			IdempotencyKey: tokenID,
			OccurredAt:     a.now().In(model.Shanghai).Format(time.RFC3339Nano),
		}
		if strings.HasPrefix(tokenID, "draft:") {
			return a.rejectInboxDraftTx(ctx, tx, tokenID, rec)
		}
		var reviewedDigest string
		if handle, ok := strings.CutPrefix(tokenID, "token:"); ok {
			var valid bool
			reviewedDigest, tokenID, valid = strings.Cut(handle, ":")
			if !valid || len(reviewedDigest) != 2*sha256.Size {
				return NewError(CodeNotFound, false, "未找到确认令牌")
			}
		}
		var action, target, summary string
		var consumed, issuance sql.NullString
		err := tx.QueryRowContext(ctx, `SELECT t.action,t.target_id,t.expected_revision,t.summary_hash,t.consumed_at,e.after_hash
			FROM app_confirmation_tokens t LEFT JOIN audit_events e ON e.action=? AND e.idempotency_key=t.token_id
			WHERE t.token_id=?`, ActionConfirmationTokenIssued, tokenID).Scan(&action, &target, &rec.ExpectedRevision, &summary, &consumed, &issuance)
		if err != nil {
			return err
		}
		if consumed.Valid {
			return confirmationConflict("确认令牌已处理")
		}
		digest := inboxDigest(action, target, summary)
		if issuance.Valid {
			if reviewedDigest != "" || issuance.String != confirmationIssuanceHash(tokenID, action, target, rec.ExpectedRevision, summary) {
				return confirmationConflict("确认令牌摘要不匹配")
			}
		} else if reviewedDigest != digest {
			return confirmationConflict("确认令牌摘要不匹配")
		}
		rec.ResourceRefs = []string{tokenID, target}
		rec.BeforeHash = "sha256:" + digest
		audit, err := a.auditWriter.Append(ctx, tx, rec)
		if err != nil {
			return err
		}
		return consumeConfirmationTokenTx(ctx, tx, tokenID, audit.AuditID, rec.OccurredAt)
	})
	if err != nil {
		return MapError(err)
	}
	return nil
}

func (a *App) rejectInboxDraftTx(ctx context.Context, tx *sql.Tx, tokenID string, rec AuditRecord) error {
	parts := strings.SplitN(tokenID, ":", 4)
	if len(parts) != 4 || parts[3] == "" {
		return NewError(CodeNotFound, false, "未找到确认草稿")
	}
	table, id := parts[1], parts[3]
	drafts, err := readInboxDrafts(ctx, tx, table, id)
	if err != nil {
		return err
	}
	if len(drafts) == 0 {
		return NewError(CodeNotFound, false, "未找到确认草稿")
	}
	d := drafts[0]
	if d.State != "pending" || d.TokenID != tokenID {
		return confirmationConflict("草稿已变更或已处理，请刷新收件箱")
	}
	rec.ResourceRefs = []string{id}
	rec.BeforeHash = "sha256:" + d.DigestSHA256
	audit, err := a.auditWriter.Append(ctx, tx, rec)
	if err != nil {
		return err
	}
	// The allowlist in readInboxDrafts validated the table name before this update.
	if _, err := tx.ExecContext(ctx, `UPDATE `+table+` SET state='rejected',updated_at=? WHERE draft_id=? AND state='pending'`, rec.OccurredAt, id); err != nil {
		return err
	}
	alternateAction := d.Action
	// The legacy CLI used a different action for settlement drafts.
	if d.Action == ActionConfirmReimbursementSettlement {
		alternateAction = "yunshu.settlement.confirm"
	}
	_, err = tx.ExecContext(ctx, `UPDATE app_confirmation_tokens SET consumed_at=?, consumed_audit_id=?
   WHERE target_id=? AND action IN (?, ?) AND consumed_at IS NULL`, rec.OccurredAt, audit.AuditID, id, d.Action, alternateAction)
	return err
}
