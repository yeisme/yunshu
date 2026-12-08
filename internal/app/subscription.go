package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"yunshu/internal/model"
)

const (
	ActionSubscriptionCreate = "subscription.create"
	ActionSubscriptionEdit   = "subscription.edit"
	ActionSubscriptionPause  = "subscription.pause"
	ActionSubscriptionCancel = "subscription.cancel"

	manualSubscriptionSourceID = "src_manual_subscriptions"
)

// SubscriptionWriteRequest carries idempotency, optimistic lock, actor metadata,
// and subscription payload fields for CreateSubscription, EditSubscription,
// PauseSubscription, and CancelSubscription.
type SubscriptionWriteRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision,omitempty"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	AccountID       *string `json:"account_id,omitempty"`
	SourceID        string  `json:"source_id,omitempty"`
	MerchantName    string  `json:"merchant_name,omitempty"`
	PlanName        *string `json:"plan_name,omitempty"`
	PriceMinor      *int64  `json:"price_minor,omitempty"`
	Currency        string  `json:"currency,omitempty"`
	BillingPeriod   string  `json:"billing_period,omitempty"`
	NextRenewalAt   *string `json:"next_renewal_at,omitempty"`
	LifecycleStatus string  `json:"lifecycle_status,omitempty"`
	PendingEnd      bool    `json:"pending_end,omitempty"`

	ClearAccountID     bool `json:"clear_account_id,omitempty"`
	ClearPlanName      bool `json:"clear_plan_name,omitempty"`
	ClearPriceMinor    bool `json:"clear_price_minor,omitempty"`
	ClearNextRenewalAt bool `json:"clear_next_renewal_at,omitempty"`
}

func (r SubscriptionWriteRequest) writeMeta() writeActorFields {
	return writeActorFields{r.IdempotencyKey, r.ExpectedRevision, r.ActorType, r.ActorID, r.Entrypoint, r.TraceID}
}

// SubscriptionSnapshot is the authoritative persisted state of a subscription row.
type SubscriptionSnapshot struct {
	SubscriptionID  string  `json:"subscription_id"`
	AccountID       *string `json:"account_id"`
	SourceID        string  `json:"source_id"`
	MerchantName    string  `json:"merchant_name"`
	PlanName        *string `json:"plan_name"`
	PriceMinor      *int64  `json:"price_minor"`
	Currency        string  `json:"currency"`
	BillingPeriod   string  `json:"billing_period"`
	NextRenewalAt   *string `json:"next_renewal_at"`
	LifecycleStatus string  `json:"lifecycle_status"`
	Revision        int     `json:"revision"`
	UpdatedAt       *string `json:"updated_at"`
}

// SubscriptionWriteResult is the durable receipt returned by subscription write use cases.
type SubscriptionWriteResult struct {
	SubscriptionID   string               `json:"subscription_id"`
	LifecycleStatus  string               `json:"lifecycle_status"`
	Revision         int                  `json:"revision"`
	AuditID          string               `json:"audit_id"`
	BeforeHash       string               `json:"before_hash,omitempty"`
	AfterHash        string               `json:"after_hash"`
	PrevEventHash    string               `json:"prev_event_hash,omitempty"`
	EventHash        string               `json:"event_hash"`
	ChangeID         string               `json:"change_id"`
	ChangeSeq        int64                `json:"change_seq"`
	OccurredAt       string               `json:"occurred_at"`
	IdempotentReplay bool                 `json:"idempotent_replay"`
	Subscription     SubscriptionSnapshot `json:"subscription"`
}

func buildSubWriteResult(snap SubscriptionSnapshot, ca committedAudit, nowStr string) SubscriptionWriteResult {
	return SubscriptionWriteResult{
		SubscriptionID: snap.SubscriptionID, LifecycleStatus: snap.LifecycleStatus, Revision: snap.Revision,
		AuditID: ca.Audit.AuditID, BeforeHash: ca.Audit.BeforeHash, AfterHash: ca.Audit.AfterHash,
		PrevEventHash: ca.Audit.PrevEventHash, EventHash: ca.Audit.EventHash,
		ChangeID: ca.ChangeID, ChangeSeq: ca.ChangeSeq, OccurredAt: nowStr, Subscription: snap,
	}
}

func markSubReplay(r *SubscriptionWriteResult) { r.IdempotentReplay = true }

// ListSubscriptionsQuery filters persisted subscriptions.
type ListSubscriptionsQuery struct {
	LifecycleStatus string `json:"lifecycle_status,omitempty"`
	AccountID       string `json:"account_id,omitempty"`
	Limit           int    `json:"limit,omitempty"`
}

// ListSubscriptionsPayload is returned by App.ListSubscriptions.
type ListSubscriptionsPayload struct {
	Items []SubscriptionSnapshot `json:"items"`
	Total int                    `json:"total"`
}

func validBillingPeriod(p string) bool {
	switch p {
	case "weekly", "monthly", "quarterly", "half_yearly", "yearly", "irregular", "unknown":
		return true
	default:
		return false
	}
}

func validSubscriptionLifecycle(s string) bool {
	switch s {
	case "trial", "active", "cancelled_pending_end", "suspected_stopped", "ended":
		return true
	default:
		return false
	}
}

const subSelectCols = `subscription_id, account_id, source_id, merchant_name, plan_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision`

func scanSubscription(row interface{ Scan(...any) error }) (SubscriptionSnapshot, error) {
	var s SubscriptionSnapshot
	err := row.Scan(&s.SubscriptionID, &s.AccountID, &s.SourceID, &s.MerchantName, &s.PlanName,
		&s.PriceMinor, &s.Currency, &s.BillingPeriod, &s.NextRenewalAt, &s.LifecycleStatus, &s.Revision)
	return s, err
}

func loadSubscriptionSnapshot(ctx context.Context, tx *sql.Tx, subscriptionID string) (SubscriptionSnapshot, error) {
	s, err := scanSubscription(tx.QueryRowContext(ctx, `SELECT `+subSelectCols+` FROM subscriptions WHERE subscription_id = ?`, subscriptionID))
	if err != nil {
		return SubscriptionSnapshot{}, mapNotFoundErr(err, fmt.Sprintf("找不到订阅 %s", subscriptionID), "subscription_id", subscriptionID)
	}
	if _, s.UpdatedAt, err = entityRevisionAndUpdated(ctx, tx, "subscription", subscriptionID); err != nil {
		return SubscriptionSnapshot{}, err
	}
	return s, nil
}

func verifySubscriptionAccount(ctx context.Context, tx *sql.Tx, accountID, currency string) error {
	var acctCurrency, acctStatus string
	err := tx.QueryRowContext(ctx, `SELECT currency, status FROM account WHERE account_id = ?`, accountID).Scan(&acctCurrency, &acctStatus)
	if errors.Is(err, sql.ErrNoRows) {
		err = tx.QueryRowContext(ctx, `SELECT currency, status FROM ledger_accounts WHERE account_id = ?`, accountID).Scan(&acctCurrency, &acctStatus)
		if errors.Is(err, sql.ErrNoRows) {
			return NewError(CodeNotFound, false, fmt.Sprintf("账户不存在: %s", accountID)).WithDetail("account_id", accountID)
		}
	}
	if err != nil {
		return err
	}
	if acctStatus != "active" {
		return NewError(CodeInvalidArgument, false, fmt.Sprintf("账户未启用: %s", accountID)).WithDetail("account_id", accountID)
	}
	if acctCurrency != currency {
		return NewError(CodeInvalidArgument, false, fmt.Sprintf("订阅币种 %s 与账户币种 %s 不一致", currency, acctCurrency)).WithDetail("field", "currency")
	}
	var inLegacy bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, accountID).Scan(&inLegacy); err != nil {
		return err
	}
	if !inLegacy {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id)
			SELECT account_id, name, account_type, institution, currency, status, source_id FROM account WHERE account_id = ?`, accountID)
		return err
	}
	return nil
}

func checkDuplicateSubscriptionPlan(ctx context.Context, tx *sql.Tx, sourceID, merchantName string, planName *string, excludeID string) error {
	if planName == nil {
		return nil
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, `
		SELECT EXISTS(SELECT 1 FROM subscriptions WHERE source_id = ? AND merchant_name = ? AND plan_name = ? AND subscription_id <> ?)`,
		sourceID, merchantName, *planName, excludeID,
	).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return NewError(CodeDuplicate, false, fmt.Sprintf("同来源已存在相同商户与套餐的订阅: %s (%s)", merchantName, *planName)).WithDetail("field", "plan_name")
	}
	return nil
}

// CreateSubscription creates a new subscription with idempotency, audit chain, and changelog.
func (a *App) CreateSubscription(ctx context.Context, req SubscriptionWriteRequest) (SubscriptionWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), false, "")
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	merchant := strings.TrimSpace(req.MerchantName)
	if merchant == "" {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "merchant_name 必填").WithDetail("field", "merchant_name")
	}
	planName, accountID, sourceID := trimOptionalString(req.PlanName), trimOptionalString(req.AccountID), strings.TrimSpace(req.SourceID)
	if req.PriceMinor != nil && *req.PriceMinor < 0 {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "订阅金额不能为负数（未知请留空 null）").WithDetail("field", "price_minor")
	}
	currency, err := normalizeCurrencyOrDefault(req.Currency, a.config.DefaultCurrency)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	period := strings.ToLower(strings.TrimSpace(req.BillingPeriod))
	if period == "" {
		period = "unknown"
	}
	if !validBillingPeriod(period) {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的计费周期: %q", req.BillingPeriod)).WithDetail("field", "billing_period")
	}
	lifecycle := strings.ToLower(strings.TrimSpace(req.LifecycleStatus))
	if lifecycle == "" {
		lifecycle = "active"
	}
	if lifecycle != "trial" && lifecycle != "active" {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("新增订阅初始状态仅允许 trial 或 active，收到: %q", req.LifecycleStatus)).WithDetail("field", "lifecycle_status")
	}
	nextRenewal, err := parseOptionalTimestamp("next_renewal_at", req.NextRenewalAt)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := HashSnapshot(struct {
		Action          string   `json:"action"`
		ActorType       string   `json:"actor_type"`
		ActorID         string   `json:"actor_id"`
		Entrypoint      string   `json:"entrypoint"`
		AccountID       *string  `json:"account_id"`
		SourceID        string   `json:"source_id"`
		MerchantName    string   `json:"merchant_name"`
		PlanName        *string  `json:"plan_name"`
		PriceMinor      *int64   `json:"price_minor"`
		Currency        string   `json:"currency"`
		BillingPeriod   string   `json:"billing_period"`
		NextRenewalAt   *string  `json:"next_renewal_at"`
		LifecycleStatus string   `json:"lifecycle_status"`
		Reason          string   `json:"reason"`
		EvidenceRefs    []string `json:"evidence_refs"`
	}{ActionSubscriptionCreate, w.actor.Type, w.actor.ID, w.actor.Entrypoint, accountID, sourceID, merchant, planName, req.PriceMinor, currency, period, nextRenewal, lifecycle, reason, req.EvidenceRefs})

	return runIdempotentTx(ctx, a, ActionSubscriptionCreate, w.key, w.actor, inputHash, w.nowStr, markSubReplay, func(tx *sql.Tx) (SubscriptionWriteResult, error) {
		resolvedSourceID := sourceID
		if resolvedSourceID == "" {
			resolvedSourceID = manualSubscriptionSourceID
			if err := ensureManualSource(ctx, tx, resolvedSourceID, "手工订阅管理", w.nowStr); err != nil {
				return SubscriptionWriteResult{}, err
			}
		} else if err := requireRowExists(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id = ?)`, resolvedSourceID, fmt.Sprintf("来源不存在: %s", resolvedSourceID), "source_id"); err != nil {
			return SubscriptionWriteResult{}, err
		}
		if accountID != nil {
			if err := verifySubscriptionAccount(ctx, tx, *accountID, currency); err != nil {
				return SubscriptionWriteResult{}, err
			}
		}
		if err := checkDuplicateSubscriptionPlan(ctx, tx, resolvedSourceID, merchant, planName, ""); err != nil {
			return SubscriptionWriteResult{}, err
		}
		snap := SubscriptionSnapshot{
			SubscriptionID: "sub_" + model.NewRequestID(), AccountID: accountID, SourceID: resolvedSourceID,
			MerchantName: merchant, PlanName: planName, PriceMinor: req.PriceMinor, Currency: currency,
			BillingPeriod: period, NextRenewalAt: nextRenewal, LifecycleStatus: lifecycle, Revision: 1, UpdatedAt: &w.nowStr,
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO subscriptions(`+subSelectCols+`) VALUES (?,?,?,?,?,?,?,?,?,?,1)`,
			snap.SubscriptionID, nullableStr(snap.AccountID), snap.SourceID, snap.MerchantName, nullableStr(snap.PlanName),
			nullableInt64(snap.PriceMinor), snap.Currency, snap.BillingPeriod, nullableStr(snap.NextRenewalAt), snap.LifecycleStatus,
		); err != nil {
			return SubscriptionWriteResult{}, err
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionSubscriptionCreate, Permission: "D", EntityType: "subscription", EntityID: snap.SubscriptionID, Op: "create", Revision: 1,
			EvidenceRefs: req.EvidenceRefs, AfterHash: HashSnapshot(snap),
			ChangePayload: struct {
				After  SubscriptionSnapshot `json:"after"`
				Reason string               `json:"reason,omitempty"`
			}{After: snap, Reason: reason},
		})
		if err != nil {
			return SubscriptionWriteResult{}, err
		}
		return buildSubWriteResult(snap, ca, w.nowStr), nil
	})
}

// EditSubscription updates mutable fields of a non-ended subscription using optimistic revision locking.
func (a *App) EditSubscription(ctx context.Context, subscriptionID string, req SubscriptionWriteRequest) (SubscriptionWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, "编辑订阅必须提供正整数 expected_revision")
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	if subscriptionID, err = requireEntityID("subscription_id", subscriptionID); err != nil {
		return SubscriptionWriteResult{}, err
	}
	merchant := strings.TrimSpace(req.MerchantName)
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency != "" && !validCurrency(currency) {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
	}
	period := strings.ToLower(strings.TrimSpace(req.BillingPeriod))
	if period != "" && !validBillingPeriod(period) {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的计费周期: %q", req.BillingPeriod)).WithDetail("field", "billing_period")
	}
	lifecycle := strings.ToLower(strings.TrimSpace(req.LifecycleStatus))
	if lifecycle != "" && !validSubscriptionLifecycle(lifecycle) {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的订阅状态: %q（遵守 C03 裁决，仅允许 trial|active|cancelled_pending_end|suspected_stopped|ended）", req.LifecycleStatus)).WithDetail("field", "lifecycle_status")
	}
	if req.PriceMinor != nil && *req.PriceMinor < 0 {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "订阅金额不能为负数（未知请清空为 null）").WithDetail("field", "price_minor")
	}
	nextRenewal, err := parseOptionalTimestamp("next_renewal_at", req.NextRenewalAt)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	if merchant == "" && currency == "" && period == "" && lifecycle == "" &&
		req.AccountID == nil && !req.ClearAccountID && req.PlanName == nil && !req.ClearPlanName &&
		req.PriceMinor == nil && !req.ClearPriceMinor && req.NextRenewalAt == nil && !req.ClearNextRenewalAt {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "至少提供一个待修改字段").WithDetail("field", "merchant_name")
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := HashSnapshot(struct {
		Action             string   `json:"action"`
		SubscriptionID     string   `json:"subscription_id"`
		ExpectedRevision   int      `json:"expected_revision"`
		ActorType          string   `json:"actor_type"`
		ActorID            string   `json:"actor_id"`
		Entrypoint         string   `json:"entrypoint"`
		AccountID          *string  `json:"account_id"`
		MerchantName       string   `json:"merchant_name"`
		PlanName           *string  `json:"plan_name"`
		PriceMinor         *int64   `json:"price_minor"`
		Currency           string   `json:"currency"`
		BillingPeriod      string   `json:"billing_period"`
		NextRenewalAt      *string  `json:"next_renewal_at"`
		LifecycleStatus    string   `json:"lifecycle_status"`
		ClearAccountID     bool     `json:"clear_account_id"`
		ClearPlanName      bool     `json:"clear_plan_name"`
		ClearPriceMinor    bool     `json:"clear_price_minor"`
		ClearNextRenewalAt bool     `json:"clear_next_renewal_at"`
		Reason             string   `json:"reason"`
		EvidenceRefs       []string `json:"evidence_refs"`
	}{ActionSubscriptionEdit, subscriptionID, req.ExpectedRevision, w.actor.Type, w.actor.ID, w.actor.Entrypoint, trimOptionalString(req.AccountID), merchant, trimOptionalString(req.PlanName), req.PriceMinor, currency, period, nextRenewal, lifecycle, req.ClearAccountID, req.ClearPlanName, req.ClearPriceMinor, req.ClearNextRenewalAt, reason, req.EvidenceRefs})

	return runIdempotentTx(ctx, a, ActionSubscriptionEdit, w.key, w.actor, inputHash, w.nowStr, markSubReplay, func(tx *sql.Tx) (SubscriptionWriteResult, error) {
		before, err := loadSubscriptionSnapshot(ctx, tx, subscriptionID)
		if err != nil {
			return SubscriptionWriteResult{}, err
		}
		if err := checkExpectedRevision("subscription_id", subscriptionID, before.Revision, req.ExpectedRevision); err != nil {
			return SubscriptionWriteResult{}, err
		}
		if before.LifecycleStatus == "ended" {
			return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "已退订结束的订阅不可编辑").WithDetail("subscription_id", subscriptionID)
		}
		after := before
		if merchant != "" {
			after.MerchantName = merchant
		}
		if currency != "" {
			after.Currency = currency
		}
		if period != "" {
			after.BillingPeriod = period
		}
		if lifecycle != "" {
			after.LifecycleStatus = lifecycle
		}
		if req.ClearAccountID {
			after.AccountID = nil
		} else if req.AccountID != nil {
			after.AccountID = trimOptionalString(req.AccountID)
		}
		if req.ClearPlanName {
			after.PlanName = nil
		} else if req.PlanName != nil {
			after.PlanName = trimOptionalString(req.PlanName)
		}
		if req.ClearPriceMinor {
			after.PriceMinor = nil
		} else if req.PriceMinor != nil {
			v := *req.PriceMinor
			after.PriceMinor = &v
		}
		if req.ClearNextRenewalAt {
			after.NextRenewalAt = nil
		} else if req.NextRenewalAt != nil {
			after.NextRenewalAt = nextRenewal
		}
		if after.AccountID != nil {
			if err := verifySubscriptionAccount(ctx, tx, *after.AccountID, after.Currency); err != nil {
				return SubscriptionWriteResult{}, err
			}
		}
		if err := checkDuplicateSubscriptionPlan(ctx, tx, after.SourceID, after.MerchantName, after.PlanName, subscriptionID); err != nil {
			return SubscriptionWriteResult{}, err
		}
		after.Revision = before.Revision + 1
		after.UpdatedAt = &w.nowStr
		res, err := tx.ExecContext(ctx, `
			UPDATE subscriptions SET account_id=?, merchant_name=?, plan_name=?, price_minor=?, currency=?,
			       billing_period=?, next_renewal_at=?, lifecycle_status=?, revision=revision+1
			WHERE subscription_id=? AND revision=?`,
			nullableStr(after.AccountID), after.MerchantName, nullableStr(after.PlanName), nullableInt64(after.PriceMinor),
			after.Currency, after.BillingPeriod, nullableStr(after.NextRenewalAt), after.LifecycleStatus, subscriptionID, req.ExpectedRevision,
		)
		if err != nil {
			return SubscriptionWriteResult{}, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return SubscriptionWriteResult{}, err
		} else if n != 1 {
			return SubscriptionWriteResult{}, NewError(CodeRevisionConflict, false, "并发编辑订阅导致版本冲突").WithDetail("subscription_id", subscriptionID)
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionSubscriptionEdit, Permission: "C", EntityType: "subscription", EntityID: subscriptionID, Op: "update",
			Revision: after.Revision, ExpectedRevision: req.ExpectedRevision, EvidenceRefs: req.EvidenceRefs,
			BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Before SubscriptionSnapshot `json:"before"`
				After  SubscriptionSnapshot `json:"after"`
				Reason string               `json:"reason,omitempty"`
			}{Before: before, After: after, Reason: reason},
		})
		if err != nil {
			return SubscriptionWriteResult{}, err
		}
		return buildSubWriteResult(after, ca, w.nowStr), nil
	})
}

func (a *App) transitionSubscription(
	ctx context.Context, subscriptionID string, req SubscriptionWriteRequest,
	action, intent, revErrMsg, casErrMsg, inputHash string,
	apply func(before SubscriptionSnapshot) (SubscriptionSnapshot, error),
) (SubscriptionWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, revErrMsg)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	if subscriptionID, err = requireEntityID("subscription_id", subscriptionID); err != nil {
		return SubscriptionWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)
	return runIdempotentTx(ctx, a, action, w.key, w.actor, inputHash, w.nowStr, markSubReplay, func(tx *sql.Tx) (SubscriptionWriteResult, error) {
		before, err := loadSubscriptionSnapshot(ctx, tx, subscriptionID)
		if err != nil {
			return SubscriptionWriteResult{}, err
		}
		if err := checkExpectedRevision("subscription_id", subscriptionID, before.Revision, req.ExpectedRevision); err != nil {
			return SubscriptionWriteResult{}, err
		}
		after, err := apply(before)
		if err != nil {
			return SubscriptionWriteResult{}, err
		}
		after.Revision = before.Revision + 1
		after.UpdatedAt = &w.nowStr
		res, err := tx.ExecContext(ctx, `UPDATE subscriptions SET lifecycle_status=?, next_renewal_at=?, revision=revision+1 WHERE subscription_id=? AND revision=?`,
			after.LifecycleStatus, nullableStr(after.NextRenewalAt), subscriptionID, req.ExpectedRevision)
		if err != nil {
			return SubscriptionWriteResult{}, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return SubscriptionWriteResult{}, err
		} else if n != 1 {
			return SubscriptionWriteResult{}, NewError(CodeRevisionConflict, false, casErrMsg).WithDetail("subscription_id", subscriptionID)
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: action, Permission: "C", EntityType: "subscription", EntityID: subscriptionID, Op: "status_change",
			Revision: after.Revision, ExpectedRevision: req.ExpectedRevision, EvidenceRefs: req.EvidenceRefs,
			BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Intent string               `json:"intent"`
				Before SubscriptionSnapshot `json:"before"`
				After  SubscriptionSnapshot `json:"after"`
				Reason string               `json:"reason,omitempty"`
			}{Intent: intent, Before: before, After: after, Reason: reason},
		})
		if err != nil {
			return SubscriptionWriteResult{}, err
		}
		return buildSubWriteResult(after, ca, w.nowStr), nil
	})
}

// PauseSubscription transitions an active or trial subscription to lifecycle_status="suspected_stopped".
func (a *App) PauseSubscription(ctx context.Context, subscriptionID string, req SubscriptionWriteRequest) (SubscriptionWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, "暂停订阅必须提供正整数 expected_revision")
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	if subscriptionID, err = requireEntityID("subscription_id", subscriptionID); err != nil {
		return SubscriptionWriteResult{}, err
	}
	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		SubscriptionID   string   `json:"subscription_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{ActionSubscriptionPause, subscriptionID, req.ExpectedRevision, w.actor.Type, w.actor.ID, w.actor.Entrypoint, strings.TrimSpace(req.Reason), req.EvidenceRefs})
	return a.transitionSubscription(ctx, subscriptionID, req, ActionSubscriptionPause, "pause",
		"暂停订阅必须提供正整数 expected_revision", "并发暂停订阅导致版本冲突", inputHash,
		func(before SubscriptionSnapshot) (SubscriptionSnapshot, error) {
			switch before.LifecycleStatus {
			case "trial", "active":
			case "suspected_stopped":
				return SubscriptionSnapshot{}, NewError(CodeInvalidArgument, false, "订阅已处于暂停/停扣状态").WithDetail("subscription_id", subscriptionID)
			default:
				return SubscriptionSnapshot{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("当前状态 %s 不可暂停", before.LifecycleStatus)).WithDetail("subscription_id", subscriptionID)
			}
			after := before
			after.LifecycleStatus = "suspected_stopped"
			after.NextRenewalAt = nil
			return after, nil
		})
}

// CancelSubscription marks a subscription as ended or cancelled_pending_end (never deleting the row).
func (a *App) CancelSubscription(ctx context.Context, subscriptionID string, req SubscriptionWriteRequest) (SubscriptionWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, "退订必须提供正整数 expected_revision")
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	if subscriptionID, err = requireEntityID("subscription_id", subscriptionID); err != nil {
		return SubscriptionWriteResult{}, err
	}
	targetStatus := "ended"
	if req.PendingEnd || strings.EqualFold(strings.TrimSpace(req.LifecycleStatus), "cancelled_pending_end") {
		targetStatus = "cancelled_pending_end"
	} else if s := strings.ToLower(strings.TrimSpace(req.LifecycleStatus)); s != "" && s != "ended" {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("退订目标状态仅允许 ended 或 cancelled_pending_end，收到: %q", req.LifecycleStatus)).WithDetail("field", "lifecycle_status")
	}
	nextRenewal, err := parseOptionalTimestamp("next_renewal_at", req.NextRenewalAt)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		SubscriptionID   string   `json:"subscription_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		TargetStatus     string   `json:"target_status"`
		NextRenewalAt    *string  `json:"next_renewal_at"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{ActionSubscriptionCancel, subscriptionID, req.ExpectedRevision, w.actor.Type, w.actor.ID, w.actor.Entrypoint, targetStatus, nextRenewal, strings.TrimSpace(req.Reason), req.EvidenceRefs})
	return a.transitionSubscription(ctx, subscriptionID, req, ActionSubscriptionCancel, "cancel",
		"退订必须提供正整数 expected_revision", "并发退订导致版本冲突", inputHash,
		func(before SubscriptionSnapshot) (SubscriptionSnapshot, error) {
			if before.LifecycleStatus == "ended" {
				return SubscriptionSnapshot{}, NewError(CodeInvalidArgument, false, "订阅已退订结束").WithDetail("subscription_id", subscriptionID)
			}
			if before.LifecycleStatus == "cancelled_pending_end" && targetStatus == "cancelled_pending_end" {
				return SubscriptionSnapshot{}, NewError(CodeInvalidArgument, false, "订阅已处于待到期退订状态").WithDetail("subscription_id", subscriptionID)
			}
			after := before
			after.LifecycleStatus = targetStatus
			if targetStatus == "ended" {
				after.NextRenewalAt = nil
			} else if nextRenewal != nil {
				after.NextRenewalAt = nextRenewal
			}
			return after, nil
		})
}

// GetSubscription returns the current persisted snapshot of a subscription.
func (a *App) GetSubscription(ctx context.Context, subscriptionID string) (SubscriptionSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionSnapshot{}, err
	}
	var err error
	if subscriptionID, err = requireEntityID("subscription_id", subscriptionID); err != nil {
		return SubscriptionSnapshot{}, err
	}
	var snap SubscriptionSnapshot
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		snap, err = loadSubscriptionSnapshot(ctx, tx, subscriptionID)
		return err
	}); err != nil {
		return SubscriptionSnapshot{}, MapError(err)
	}
	return snap, nil
}

// ListSubscriptions queries persisted subscriptions through a consistent read-only snapshot.
func (a *App) ListSubscriptions(ctx context.Context, q ListSubscriptionsQuery) (ListSubscriptionsPayload, error) {
	if err := a.requireStore(); err != nil {
		return ListSubscriptionsPayload{}, err
	}
	status := strings.ToLower(strings.TrimSpace(q.LifecycleStatus))
	if status != "" && status != "all" && !validSubscriptionLifecycle(status) {
		return ListSubscriptionsPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的订阅状态过滤: %q", q.LifecycleStatus)).WithDetail("field", "lifecycle_status")
	}
	limit, err := normalizeListLimit(q.Limit)
	if err != nil {
		return ListSubscriptionsPayload{}, err
	}
	var conds []string
	var args []any
	if status != "" && status != "all" {
		conds = append(conds, "lifecycle_status = ?")
		args = append(args, status)
	}
	if acct := strings.TrimSpace(q.AccountID); acct != "" {
		conds = append(conds, "account_id = ?")
		args = append(args, acct)
	}
	whereClause := ""
	if len(conds) > 0 {
		whereClause = " WHERE " + strings.Join(conds, " AND ")
	}
	out := ListSubscriptionsPayload{Items: []SubscriptionSnapshot{}}
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM subscriptions`+whereClause, args...).Scan(&out.Total); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT `+subSelectCols+` FROM subscriptions`+whereClause+` ORDER BY merchant_name ASC, subscription_id ASC LIMIT ?`, append(append([]any{}, args...), limit)...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			s, err := scanSubscription(rows)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, s)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for i := range out.Items {
			if _, out.Items[i].UpdatedAt, err = entityRevisionAndUpdated(ctx, tx, "subscription", out.Items[i].SubscriptionID); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return ListSubscriptionsPayload{}, MapError(err)
	}
	return out, nil
}
