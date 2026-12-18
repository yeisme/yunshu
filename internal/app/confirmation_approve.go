package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

// ApproveConfirmationResult is the audited receipt returned when a local human
// owner approves a pending confirmation item from the desktop/web UI.
type ApproveConfirmationResult struct {
	TokenID    string `json:"token_id"`
	Action     string `json:"action"`
	TargetID   string `json:"target_id"`
	ResultID   string `json:"result_id"`
	Status     string `json:"status"`
	Revision   int    `json:"revision"`
	AuditID    string `json:"audit_id"`
	EventHash  string `json:"event_hash"`
	Summary    string `json:"summary"`
	OccurredAt string `json:"occurred_at"`
}

// ApprovePendingConfirmation executes a local human owner's approval for an
// item listed by ListPendingConfirmations (workflow draft, pending ledger entry,
// or issued confirmation token). It strictly enforces local human identity and
// binds execution to the exact reviewed digest and current revision.
func (a *App) ApprovePendingConfirmation(ctx context.Context, tokenID string, reason string) (ApproveConfirmationResult, error) {
	tokenID = strings.TrimSpace(tokenID)
	if tokenID == "" {
		return ApproveConfirmationResult{}, NewError(CodeInvalidArgument, false, "token_id 必填").WithDetail("field", "token_id")
	}
	if err := a.requireStore(); err != nil {
		return ApproveConfirmationResult{}, err
	}
	if a.config.DefaultActorType != "" && a.config.DefaultActorType != "user" {
		return ApproveConfirmationResult{}, NewError(CodePermissionDenied, false, "仅本机人类所有者可执行人工确认批准")
	}
	reason = strings.TrimSpace(reason)

	var (
		action          string
		targetID        string
		expectedRev     int
		supersededTokID string
	)

	if strings.HasPrefix(tokenID, "draft:") {
		parts := strings.SplitN(tokenID, ":", 4)
		if len(parts) != 4 || parts[3] == "" {
			return ApproveConfirmationResult{}, NewError(CodeNotFound, false, "未找到确认草稿")
		}
		table, draftID := parts[1], parts[3]
		err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
			drafts, err := readInboxDrafts(ctx, tx, table, draftID)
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
			rev, _, err := computeConfirmTargetSummaryTx(ctx, tx, d.Action, d.TargetID)
			if err != nil {
				return err
			}
			action = d.Action
			targetID = d.TargetID
			expectedRev = rev
			return nil
		})
		if err != nil {
			return ApproveConfirmationResult{}, MapError(err)
		}
	} else if strings.HasPrefix(tokenID, "entry:") {
		parts := strings.SplitN(tokenID, ":", 3)
		if len(parts) != 3 || parts[2] == "" {
			return ApproveConfirmationResult{}, NewError(CodeNotFound, false, "未找到待确认账目")
		}
		reviewedDigest, entryID := parts[1], parts[2]
		err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
			snap, err := loadEntrySnapshot(ctx, tx, entryID)
			if err != nil {
				return err
			}
			if snap.Status != "pending" {
				return confirmationConflict("账目状态已变更，请刷新列表")
			}
			digest := inboxDigest(ActionConfirmLedger, entryID, HashSnapshot(snap))
			if reviewedDigest != "" && reviewedDigest != digest {
				return confirmationConflict("账目内容在审阅后已变更，请刷新后重新核对")
			}
			action = ActionConfirmLedger
			targetID = entryID
			expectedRev = snap.Revision
			return nil
		})
		if err != nil {
			return ApproveConfirmationResult{}, MapError(err)
		}
	} else {
		rawID := tokenID
		var reviewedDigest string
		if handle, ok := strings.CutPrefix(tokenID, "token:"); ok {
			var valid bool
			reviewedDigest, rawID, valid = strings.Cut(handle, ":")
			if !valid || len(reviewedDigest) != 2*sha256.Size {
				return ApproveConfirmationResult{}, NewError(CodeNotFound, false, "未找到确认令牌")
			}
		}
		nowMS := a.now().UnixMilli()
		err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
			var tokAction, tokTarget, summaryHash string
			var tokRev int
			var expiresMS int64
			var consumed, issuance sql.NullString
			err := tx.QueryRowContext(ctx, `SELECT t.action, t.target_id, t.expected_revision, t.summary_hash,
				t.expires_at_ms, t.consumed_at, e.after_hash
				FROM app_confirmation_tokens t
				LEFT JOIN audit_events e ON e.action=? AND e.idempotency_key=t.token_id
				WHERE t.token_id=?`, ActionConfirmationTokenIssued, rawID).Scan(
				&tokAction, &tokTarget, &tokRev, &summaryHash, &expiresMS, &consumed, &issuance,
			)
			if err != nil {
				return err
			}
			if consumed.Valid {
				return confirmationConflict("确认令牌已处理")
			}
			if nowMS >= expiresMS {
				return NewError(CodeAuthInvalidToken, false, "确认令牌已过期，请重新发起确认")
			}
			digest := inboxDigest(tokAction, tokTarget, summaryHash)
			if issuance.Valid {
				if reviewedDigest != "" || issuance.String != confirmationIssuanceHash(rawID, tokAction, tokTarget, tokRev, summaryHash) {
					return confirmationConflict("确认令牌摘要不匹配")
				}
			} else if reviewedDigest != digest {
				return confirmationConflict("确认令牌摘要不匹配")
			}
			curRev, curSummaryHash, err := computeConfirmTargetSummaryTx(ctx, tx, tokAction, tokTarget)
			if err != nil {
				return err
			}
			if curRev != tokRev || (curSummaryHash != "" && curSummaryHash != summaryHash) {
				return confirmationConflict("目标数据在审阅后已发生变化，请刷新后重新核对")
			}
			action = tokAction
			targetID = tokTarget
			expectedRev = curRev
			supersededTokID = rawID
			return nil
		})
		if err != nil {
			return ApproveConfirmationResult{}, MapError(err)
		}
	}

	res, err := a.executeLocalOwnerConfirmation(ctx, action, targetID, expectedRev, reason)
	if err != nil {
		return ApproveConfirmationResult{}, err
	}
	res.TokenID = tokenID

	// If approval resolved an earlier unconsumed UI/CLI token row, mark it consumed cleanly.
	if supersededTokID != "" {
		nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
		_ = a.store.WithTx(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `UPDATE app_confirmation_tokens SET consumed_at=?, consumed_audit_id=?
				WHERE token_id=? AND consumed_at IS NULL`, nowStr, res.AuditID, supersededTokID)
			return err
		})
	}
	return res, nil
}

// ApproveLedgerEntryDirect lets the local human owner confirm a specific pending
// ledger entry (for example directly from an Agent proposal card) through the
// full D→C single-use confirmation token pipeline.
func (a *App) ApproveLedgerEntryDirect(ctx context.Context, entryID string, reason string) (ApproveConfirmationResult, error) {
	entryID = strings.TrimSpace(entryID)
	if entryID == "" {
		return ApproveConfirmationResult{}, NewError(CodeInvalidArgument, false, "entry_id 必填").WithDetail("field", "entry_id")
	}
	if err := a.requireStore(); err != nil {
		return ApproveConfirmationResult{}, err
	}
	var rev int
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		snap, err := loadEntrySnapshot(ctx, tx, entryID)
		if err != nil {
			return err
		}
		if snap.Status != "pending" {
			return confirmationConflict(fmt.Sprintf("账目 %s 当前状态为 %s，无法确认", entryID, snap.Status))
		}
		rev = snap.Revision
		return nil
	})
	if err != nil {
		return ApproveConfirmationResult{}, MapError(err)
	}
	return a.executeLocalOwnerConfirmation(ctx, ActionConfirmLedger, entryID, rev, strings.TrimSpace(reason))
}

func (a *App) executeLocalOwnerConfirmation(ctx context.Context, action, targetID string, expectedRev int, reason string) (ApproveConfirmationResult, error) {
	actorID := a.config.DefaultActorID
	if strings.TrimSpace(actorID) == "" {
		actorID = "local-owner"
	}
	tok, err := a.IssueConfirmationToken(ctx, ConfirmationTokenRequest{
		Action:           action,
		TargetID:         targetID,
		ExpectedRevision: expectedRev,
		ActorType:        "user",
		ActorID:          actorID,
		Entrypoint:       "ui",
	})
	if err != nil {
		return ApproveConfirmationResult{}, err
	}
	if reason == "" {
		reason = "本机人工核对确认"
	}

	switch action {
	case ActionConfirmLedger:
		r, err := a.ConfirmLedgerDraft(ctx, ConfirmLedgerDraftRequest{
			DraftID:           targetID,
			ConfirmationToken: tok.Token,
			ExpectedRevision:  expectedRev,
			Reason:            reason,
			ActorType:         "user",
			ActorID:           actorID,
			Entrypoint:        "ui",
		})
		if err != nil {
			return ApproveConfirmationResult{}, err
		}
		return ApproveConfirmationResult{
			TokenID:    tok.TokenID,
			Action:     action,
			TargetID:   targetID,
			ResultID:   r.EntryID,
			Status:     r.Status,
			Revision:   r.Revision,
			AuditID:    r.AuditID,
			EventHash:  r.EventHash,
			Summary:    fmt.Sprintf("已确认入账 · %s（%s）", derefStr(r.Entry.MerchantName), r.Entry.BusinessDate),
			OccurredAt: r.OccurredAt,
		}, nil

	case ActionReverseLedger:
		r, err := a.ReverseLedgerEntry(ctx, ReverseLedgerEntryRequest{
			EntryID:           targetID,
			IdempotencyKey:    "approve-reverse-" + tok.TokenID,
			Reason:            reason,
			ExpectedRevision:  expectedRev,
			ConfirmationToken: tok.Token,
			ActorType:         "user",
			ActorID:           actorID,
			Entrypoint:        "ui",
		})
		if err != nil {
			return ApproveConfirmationResult{}, err
		}
		return ApproveConfirmationResult{
			TokenID:    tok.TokenID,
			Action:     action,
			TargetID:   targetID,
			ResultID:   r.ReversalEntryID,
			Status:     "reversed",
			Revision:   r.ReversalEntry.Revision,
			AuditID:    r.AuditID,
			EventHash:  r.EventHash,
			Summary:    fmt.Sprintf("已生成反向冲正凭证 %s", r.ReversalEntryID),
			OccurredAt: r.OccurredAt,
		}, nil

	case ActionConfirmSubscriptionChange:
		r, err := a.ConfirmSubscriptionChange(ctx, ConfirmSubscriptionChangeRequest{
			ChangeDraftID:     targetID,
			ConfirmationToken: tok.Token,
			ExpectedRevision:  expectedRev,
			ActorType:         "user",
			ActorID:           actorID,
			Entrypoint:        "ui",
		})
		if err != nil {
			return ApproveConfirmationResult{}, err
		}
		return ApproveConfirmationResult{
			TokenID:    tok.TokenID,
			Action:     action,
			TargetID:   targetID,
			ResultID:   r.SubscriptionID,
			Status:     r.LifecycleEvent.After.LifecycleStatus,
			Revision:   r.Revision,
			AuditID:    r.AuditID,
			EventHash:  r.EventHash,
			Summary:    fmt.Sprintf("订阅变更已生效（%s -> %s）", r.LifecycleEvent.Before.LifecycleStatus, r.LifecycleEvent.After.LifecycleStatus),
			OccurredAt: r.OccurredAt,
		}, nil

	case ActionConfirmAnomalyTriage:
		r, err := a.ConfirmAnomalyTriage(ctx, ConfirmAnomalyTriageRequest{
			TriageDraftID:     targetID,
			ConfirmationToken: tok.Token,
			ExpectedRevision:  expectedRev,
			ActorType:         "user",
			ActorID:           actorID,
			Entrypoint:        "ui",
		})
		if err != nil {
			return ApproveConfirmationResult{}, err
		}
		return ApproveConfirmationResult{
			TokenID:    tok.TokenID,
			Action:     action,
			TargetID:   targetID,
			ResultID:   r.AnomalyID,
			Status:     r.Status,
			Revision:   r.Revision,
			AuditID:    r.AuditID,
			EventHash:  r.EventHash,
			Summary:    fmt.Sprintf("异常分诊已确认（%s）", r.Disposition),
			OccurredAt: r.OccurredAt,
		}, nil

	case ActionConfirmFXSnapshot:
		r, err := a.ConfirmFXSnapshot(ctx, ConfirmFXSnapshotRequest{
			FXDraftID:         targetID,
			ConfirmationToken: tok.Token,
			ExpectedRevision:  expectedRev,
			Reason:            reason,
			ActorType:         "user",
			ActorID:           actorID,
			Entrypoint:        "ui",
		})
		if err != nil {
			return ApproveConfirmationResult{}, err
		}
		return ApproveConfirmationResult{
			TokenID:    tok.TokenID,
			Action:     action,
			TargetID:   targetID,
			ResultID:   r.SnapshotID,
			Status:     "applied",
			Revision:   1,
			AuditID:    r.AuditID,
			EventHash:  r.EventHash,
			Summary:    fmt.Sprintf("汇率快照 %s/%s 已入库", r.Snapshot.BaseCurrency, r.Snapshot.QuoteCurrency),
			OccurredAt: r.OccurredAt,
		}, nil

	case ActionConfirmAmortizationApply:
		r, err := a.ConfirmAmortizationApply(ctx, ConfirmAmortizationApplyRequest{
			DraftID:           targetID,
			ConfirmationToken: tok.Token,
			ExpectedRevision:  expectedRev,
			Reason:            reason,
			ActorType:         "user",
			ActorID:           actorID,
			Entrypoint:        "ui",
		})
		if err != nil {
			return ApproveConfirmationResult{}, err
		}
		return ApproveConfirmationResult{
			TokenID:    tok.TokenID,
			Action:     action,
			TargetID:   targetID,
			ResultID:   r.SourceEntryID,
			Status:     "applied",
			Revision:   r.SourceRevision,
			AuditID:    r.AuditID,
			EventHash:  r.EventHash,
			Summary:    fmt.Sprintf("摊销计划已生效（%d 期）", len(r.AppliedSlices)),
			OccurredAt: r.OccurredAt,
		}, nil

	case ActionConfirmInvestmentReconcile:
		r, err := a.ConfirmInvestmentReconcile(ctx, ConfirmInvestmentReconcileRequest{
			DraftID:           targetID,
			ConfirmationToken: tok.Token,
			ExpectedRevision:  expectedRev,
			Reason:            reason,
			ActorType:         "user",
			ActorID:           actorID,
			Entrypoint:        "ui",
		})
		if err != nil {
			return ApproveConfirmationResult{}, err
		}
		return ApproveConfirmationResult{
			TokenID:    tok.TokenID,
			Action:     action,
			TargetID:   targetID,
			ResultID:   r.AccountID,
			Status:     "applied",
			Revision:   1,
			AuditID:    r.AuditID,
			EventHash:  r.EventHash,
			Summary:    fmt.Sprintf("持仓对账已确认（更新 %d 项估值）", len(r.ValuationIDs)),
			OccurredAt: r.OccurredAt,
		}, nil

	default:
		return ApproveConfirmationResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的确认动作: %s", action))
	}
}
