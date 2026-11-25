package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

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
	PriceMinor      *int64  `json:"price_minor,omitempty"` // nil = unknown (never coerced to 0)
	Currency        string  `json:"currency,omitempty"`
	BillingPeriod   string  `json:"billing_period,omitempty"`
	NextRenewalAt   *string `json:"next_renewal_at,omitempty"`
	LifecycleStatus string  `json:"lifecycle_status,omitempty"`
	// PendingEnd toggles CancelSubscription into cancelled_pending_end (paid period still active)
	// instead of immediate ended.
	PendingEnd bool `json:"pending_end,omitempty"`

	// Explicit field-clearing flags for EditSubscription so omitted pointers keep
	// existing values while explicit clears reset nullable columns to SQL NULL.
	ClearAccountID     bool `json:"clear_account_id,omitempty"`
	ClearPlanName      bool `json:"clear_plan_name,omitempty"`
	ClearPriceMinor    bool `json:"clear_price_minor,omitempty"`
	ClearNextRenewalAt bool `json:"clear_next_renewal_at,omitempty"`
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

// ListSubscriptionsQuery filters persisted subscriptions.
type ListSubscriptionsQuery struct {
	LifecycleStatus string `json:"lifecycle_status,omitempty"` // ""|all|trial|active|cancelled_pending_end|suspected_stopped|ended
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

func loadSubscriptionSnapshot(ctx context.Context, tx *sql.Tx, subscriptionID string) (SubscriptionSnapshot, error) {
	var s SubscriptionSnapshot
	var acct, plan, renewal sql.NullString
	var price sql.NullInt64
	err := tx.QueryRowContext(ctx, `
		SELECT subscription_id, account_id, source_id, merchant_name, plan_name,
		       price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision
		FROM subscriptions
		WHERE subscription_id = ?`, subscriptionID,
	).Scan(
		&s.SubscriptionID, &acct, &s.SourceID, &s.MerchantName, &plan,
		&price, &s.Currency, &s.BillingPeriod, &renewal, &s.LifecycleStatus, &s.Revision,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return SubscriptionSnapshot{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到订阅 %s", subscriptionID)).WithDetail("subscription_id", subscriptionID)
	}
	if err != nil {
		return SubscriptionSnapshot{}, err
	}
	if acct.Valid {
		v := acct.String
		s.AccountID = &v
	}
	if plan.Valid {
		v := plan.String
		s.PlanName = &v
	}
	if price.Valid {
		v := price.Int64
		s.PriceMinor = &v
	}
	if renewal.Valid {
		v := renewal.String
		s.NextRenewalAt = &v
	}
	_, updatedAt, err := entityRevisionAndUpdated(ctx, tx, "subscription", subscriptionID)
	if err != nil {
		return SubscriptionSnapshot{}, err
	}
	s.UpdatedAt = updatedAt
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
	// Ensure legacy FK target ledger_accounts contains this active account (for accounts
	// inserted directly into v3 `account` without triggering expand_account_insert).
	var inLegacy bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, accountID).Scan(&inLegacy); err != nil {
		return err
	}
	if !inLegacy {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id)
			SELECT account_id, name, account_type, institution, currency, status, source_id
			FROM account WHERE account_id = ?`, accountID,
		); err != nil {
			return err
		}
	}
	return nil
}

func checkDuplicateSubscriptionPlan(ctx context.Context, tx *sql.Tx, sourceID, merchantName string, planName *string, excludeID string) error {
	if planName == nil {
		return nil
	}
	var exists bool
	err := tx.QueryRowContext(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM subscriptions
			WHERE source_id = ? AND merchant_name = ? AND plan_name = ? AND subscription_id <> ?
		)`, sourceID, merchantName, *planName, excludeID,
	).Scan(&exists)
	if err != nil {
		return err
	}
	if exists {
		return NewError(CodeDuplicate, false, fmt.Sprintf("同来源已存在相同商户与套餐的订阅: %s (%s)", merchantName, *planName)).WithDetail("field", "plan_name")
	}
	return nil
}

// CreateSubscription creates a new subscription in SQLite with idempotency,
// hash-chained audit event, and immutable changelog in one transaction.
// Unknown price_minor stays nil (SQL NULL), never coerced to 0 (spec C03).
func (a *App) CreateSubscription(ctx context.Context, req SubscriptionWriteRequest) (SubscriptionWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionWriteResult{}, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	merchant := strings.TrimSpace(req.MerchantName)
	if merchant == "" {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "merchant_name 必填").WithDetail("field", "merchant_name")
	}
	planName := trimOptionalString(req.PlanName)
	accountID := trimOptionalString(req.AccountID)
	sourceID := strings.TrimSpace(req.SourceID)

	if req.PriceMinor != nil && *req.PriceMinor < 0 {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "订阅金额不能为负数（未知请留空 null）").WithDetail("field", "price_minor")
	}
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	if !validCurrency(currency) {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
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
	}{
		Action:          ActionSubscriptionCreate,
		ActorType:       actor.Type,
		ActorID:         actor.ID,
		Entrypoint:      actor.Entrypoint,
		AccountID:       accountID,
		SourceID:        sourceID,
		MerchantName:    merchant,
		PlanName:        planName,
		PriceMinor:      req.PriceMinor,
		Currency:        currency,
		BillingPeriod:   period,
		NextRenewalAt:   nextRenewal,
		LifecycleStatus: lifecycle,
		Reason:          reason,
		EvidenceRefs:    req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result SubscriptionWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[SubscriptionWriteResult](ctx, tx, ActionSubscriptionCreate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		resolvedSourceID := sourceID
		if resolvedSourceID == "" {
			resolvedSourceID = manualSubscriptionSourceID
			if err := ensureManualSource(ctx, tx, resolvedSourceID, "手工订阅管理", nowStr); err != nil {
				return err
			}
		} else {
			var srcExists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id = ?)`, resolvedSourceID).Scan(&srcExists); err != nil {
				return err
			}
			if !srcExists {
				return NewError(CodeNotFound, false, fmt.Sprintf("来源不存在: %s", resolvedSourceID)).WithDetail("source_id", resolvedSourceID)
			}
		}

		if accountID != nil {
			if err := verifySubscriptionAccount(ctx, tx, *accountID, currency); err != nil {
				return err
			}
		}
		if err := checkDuplicateSubscriptionPlan(ctx, tx, resolvedSourceID, merchant, planName, ""); err != nil {
			return err
		}

		subID := "sub_" + model.NewRequestID()
		snap := SubscriptionSnapshot{
			SubscriptionID:  subID,
			AccountID:       accountID,
			SourceID:        resolvedSourceID,
			MerchantName:    merchant,
			PlanName:        planName,
			PriceMinor:      req.PriceMinor,
			Currency:        currency,
			BillingPeriod:   period,
			NextRenewalAt:   nextRenewal,
			LifecycleStatus: lifecycle,
			Revision:        1,
			UpdatedAt:       &nowStr,
		}

		// 1. Business write.
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO subscriptions(
				subscription_id, account_id, source_id, merchant_name, plan_name,
				price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
			snap.SubscriptionID, nullableStr(snap.AccountID), snap.SourceID, snap.MerchantName, nullableStr(snap.PlanName),
			nullableInt64(snap.PriceMinor), snap.Currency, snap.BillingPeriod, nullableStr(snap.NextRenewalAt), snap.LifecycleStatus,
		); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionSubscriptionCreate,
			PermissionUsed: "D",
			ResourceRefs:   []string{subID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     "",
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			After  SubscriptionSnapshot `json:"after"`
			Reason string               `json:"reason,omitempty"`
		}{After: snap, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "subscription", subID, "create", 1, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = SubscriptionWriteResult{
			SubscriptionID:   subID,
			LifecycleStatus:  snap.LifecycleStatus,
			Revision:         snap.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Subscription:     snap,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionSubscriptionCreate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return SubscriptionWriteResult{}, MapError(err)
	}
	return result, nil
}

// EditSubscription updates mutable fields of a non-ended subscription using
// optimistic revision locking (subscriptions.revision). Supports resuming a
// paused (suspected_stopped) subscription back to active/trial.
func (a *App) EditSubscription(ctx context.Context, subscriptionID string, req SubscriptionWriteRequest) (SubscriptionWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionWriteResult{}, err
	}
	subscriptionID = strings.TrimSpace(subscriptionID)
	if subscriptionID == "" {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "subscription_id 必填").WithDetail("field", "subscription_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "编辑订阅必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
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

	hasMutation := merchant != "" || currency != "" || period != "" || lifecycle != "" ||
		req.AccountID != nil || req.ClearAccountID ||
		req.PlanName != nil || req.ClearPlanName ||
		req.PriceMinor != nil || req.ClearPriceMinor ||
		req.NextRenewalAt != nil || req.ClearNextRenewalAt
	if !hasMutation {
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
	}{
		Action:             ActionSubscriptionEdit,
		SubscriptionID:     subscriptionID,
		ExpectedRevision:   req.ExpectedRevision,
		ActorType:          actor.Type,
		ActorID:            actor.ID,
		Entrypoint:         actor.Entrypoint,
		AccountID:          trimOptionalString(req.AccountID),
		MerchantName:       merchant,
		PlanName:           trimOptionalString(req.PlanName),
		PriceMinor:         req.PriceMinor,
		Currency:           currency,
		BillingPeriod:      period,
		NextRenewalAt:      nextRenewal,
		LifecycleStatus:    lifecycle,
		ClearAccountID:     req.ClearAccountID,
		ClearPlanName:      req.ClearPlanName,
		ClearPriceMinor:    req.ClearPriceMinor,
		ClearNextRenewalAt: req.ClearNextRenewalAt,
		Reason:             reason,
		EvidenceRefs:       req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result SubscriptionWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[SubscriptionWriteResult](ctx, tx, ActionSubscriptionEdit, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadSubscriptionSnapshot(ctx, tx, subscriptionID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("subscription_id", subscriptionID)
		}
		if before.LifecycleStatus == "ended" {
			return NewError(CodeInvalidArgument, false, "已退订结束的订阅不可编辑").WithDetail("subscription_id", subscriptionID)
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
				return err
			}
		}
		if err := checkDuplicateSubscriptionPlan(ctx, tx, after.SourceID, after.MerchantName, after.PlanName, subscriptionID); err != nil {
			return err
		}

		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. Business write with CAS on native revision column.
		res, err := tx.ExecContext(ctx, `
			UPDATE subscriptions
			SET account_id = ?, merchant_name = ?, plan_name = ?, price_minor = ?,
			    currency = ?, billing_period = ?, next_renewal_at = ?, lifecycle_status = ?,
			    revision = revision + 1
			WHERE subscription_id = ? AND revision = ?`,
			nullableStr(after.AccountID), after.MerchantName, nullableStr(after.PlanName), nullableInt64(after.PriceMinor),
			after.Currency, after.BillingPeriod, nullableStr(after.NextRenewalAt), after.LifecycleStatus,
			subscriptionID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发编辑订阅导致版本冲突").WithDetail("subscription_id", subscriptionID)
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionSubscriptionEdit,
			PermissionUsed:   "C",
			ResourceRefs:     []string{subscriptionID},
			EvidenceRefs:     req.EvidenceRefs,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			Before SubscriptionSnapshot `json:"before"`
			After  SubscriptionSnapshot `json:"after"`
			Reason string               `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "subscription", subscriptionID, "update", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = SubscriptionWriteResult{
			SubscriptionID:   subscriptionID,
			LifecycleStatus:  after.LifecycleStatus,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Subscription:     after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionSubscriptionEdit, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return SubscriptionWriteResult{}, MapError(err)
	}
	return result, nil
}

// PauseSubscription transitions an active or trial subscription to
// lifecycle_status="suspected_stopped" (never deleting the row).
// Per P0 conflict resolution C03 (spec/CONFLICT-RESOLUTIONS.md), "paused" is
// forbidden on subscriptions.lifecycle_status; "suspected_stopped" is the
// canonical non-billing paused state already excluded by Venture P&L and forecasts.
func (a *App) PauseSubscription(ctx context.Context, subscriptionID string, req SubscriptionWriteRequest) (SubscriptionWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionWriteResult{}, err
	}
	subscriptionID = strings.TrimSpace(subscriptionID)
	if subscriptionID == "" {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "subscription_id 必填").WithDetail("field", "subscription_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "暂停订阅必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		SubscriptionID   string   `json:"subscription_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionSubscriptionPause,
		SubscriptionID:   subscriptionID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result SubscriptionWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[SubscriptionWriteResult](ctx, tx, ActionSubscriptionPause, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadSubscriptionSnapshot(ctx, tx, subscriptionID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("subscription_id", subscriptionID)
		}
		switch before.LifecycleStatus {
		case "trial", "active":
		case "suspected_stopped":
			return NewError(CodeInvalidArgument, false, "订阅已处于暂停/停扣状态").WithDetail("subscription_id", subscriptionID)
		default:
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("当前状态 %s 不可暂停", before.LifecycleStatus)).WithDetail("subscription_id", subscriptionID)
		}

		after := before
		after.LifecycleStatus = "suspected_stopped"
		after.NextRenewalAt = nil
		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. State transition (NO DELETE).
		res, err := tx.ExecContext(ctx, `
			UPDATE subscriptions
			SET lifecycle_status = 'suspected_stopped', next_renewal_at = NULL, revision = revision + 1
			WHERE subscription_id = ? AND revision = ?`,
			subscriptionID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发暂停订阅导致版本冲突").WithDetail("subscription_id", subscriptionID)
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionSubscriptionPause,
			PermissionUsed:   "C",
			ResourceRefs:     []string{subscriptionID},
			EvidenceRefs:     req.EvidenceRefs,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			Intent string               `json:"intent"`
			Before SubscriptionSnapshot `json:"before"`
			After  SubscriptionSnapshot `json:"after"`
			Reason string               `json:"reason,omitempty"`
		}{Intent: "pause", Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "subscription", subscriptionID, "status_change", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = SubscriptionWriteResult{
			SubscriptionID:   subscriptionID,
			LifecycleStatus:  after.LifecycleStatus,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Subscription:     after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionSubscriptionPause, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return SubscriptionWriteResult{}, MapError(err)
	}
	return result, nil
}

// CancelSubscription marks a subscription as cancelled (status change, NEVER
// physical delete): defaults to lifecycle_status="ended", or
// "cancelled_pending_end" when req.PendingEnd is true (paid period still running).
func (a *App) CancelSubscription(ctx context.Context, subscriptionID string, req SubscriptionWriteRequest) (SubscriptionWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionWriteResult{}, err
	}
	subscriptionID = strings.TrimSpace(subscriptionID)
	if subscriptionID == "" {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "subscription_id 必填").WithDetail("field", "subscription_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return SubscriptionWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return SubscriptionWriteResult{}, NewError(CodeInvalidArgument, false, "退订必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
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
	reason := strings.TrimSpace(req.Reason)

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
	}{
		Action:           ActionSubscriptionCancel,
		SubscriptionID:   subscriptionID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		TargetStatus:     targetStatus,
		NextRenewalAt:    nextRenewal,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result SubscriptionWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[SubscriptionWriteResult](ctx, tx, ActionSubscriptionCancel, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadSubscriptionSnapshot(ctx, tx, subscriptionID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("subscription_id", subscriptionID)
		}
		if before.LifecycleStatus == "ended" {
			return NewError(CodeInvalidArgument, false, "订阅已退订结束").WithDetail("subscription_id", subscriptionID)
		}
		if before.LifecycleStatus == "cancelled_pending_end" && targetStatus == "cancelled_pending_end" {
			return NewError(CodeInvalidArgument, false, "订阅已处于待到期退订状态").WithDetail("subscription_id", subscriptionID)
		}

		after := before
		after.LifecycleStatus = targetStatus
		if targetStatus == "ended" {
			after.NextRenewalAt = nil
		} else if nextRenewal != nil {
			after.NextRenewalAt = nextRenewal
		}
		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. State change (NO DELETE: record persists in subscriptions table).
		res, err := tx.ExecContext(ctx, `
			UPDATE subscriptions
			SET lifecycle_status = ?, next_renewal_at = ?, revision = revision + 1
			WHERE subscription_id = ? AND revision = ?`,
			after.LifecycleStatus, nullableStr(after.NextRenewalAt), subscriptionID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发退订导致版本冲突").WithDetail("subscription_id", subscriptionID)
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionSubscriptionCancel,
			PermissionUsed:   "C",
			ResourceRefs:     []string{subscriptionID},
			EvidenceRefs:     req.EvidenceRefs,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			Intent string               `json:"intent"`
			Before SubscriptionSnapshot `json:"before"`
			After  SubscriptionSnapshot `json:"after"`
			Reason string               `json:"reason,omitempty"`
		}{Intent: "cancel", Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "subscription", subscriptionID, "status_change", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = SubscriptionWriteResult{
			SubscriptionID:   subscriptionID,
			LifecycleStatus:  after.LifecycleStatus,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Subscription:     after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionSubscriptionCancel, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return SubscriptionWriteResult{}, MapError(err)
	}
	return result, nil
}

// GetSubscription returns the current persisted snapshot of a subscription.
func (a *App) GetSubscription(ctx context.Context, subscriptionID string) (SubscriptionSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionSnapshot{}, err
	}
	subscriptionID = strings.TrimSpace(subscriptionID)
	if subscriptionID == "" {
		return SubscriptionSnapshot{}, NewError(CodeInvalidArgument, false, "subscription_id 必填").WithDetail("field", "subscription_id")
	}
	var snap SubscriptionSnapshot
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snap, err = loadSubscriptionSnapshot(ctx, tx, subscriptionID)
		return err
	})
	if err != nil {
		return SubscriptionSnapshot{}, MapError(err)
	}
	return snap, nil
}

// ListSubscriptions queries persisted subscriptions (including cancelled/ended
// records) through a consistent read-only snapshot.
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
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM subscriptions`+whereClause, args...).Scan(&out.Total); err != nil {
			return err
		}
		queryArgs := append(append([]any{}, args...), limit)
		rows, err := tx.QueryContext(ctx, `
			SELECT subscription_id, account_id, source_id, merchant_name, plan_name,
			       price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision
			FROM subscriptions`+whereClause+`
			ORDER BY merchant_name ASC, subscription_id ASC
			LIMIT ?`, queryArgs...,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var s SubscriptionSnapshot
			var acct, plan, renewal sql.NullString
			var price sql.NullInt64
			if err := rows.Scan(
				&s.SubscriptionID, &acct, &s.SourceID, &s.MerchantName, &plan,
				&price, &s.Currency, &s.BillingPeriod, &renewal, &s.LifecycleStatus, &s.Revision,
			); err != nil {
				return err
			}
			if acct.Valid {
				v := acct.String
				s.AccountID = &v
			}
			if plan.Valid {
				v := plan.String
				s.PlanName = &v
			}
			if price.Valid {
				v := price.Int64
				s.PriceMinor = &v
			}
			if renewal.Valid {
				v := renewal.String
				s.NextRenewalAt = &v
			}
			out.Items = append(out.Items, s)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for i := range out.Items {
			_, updatedAt, err := entityRevisionAndUpdated(ctx, tx, "subscription", out.Items[i].SubscriptionID)
			if err != nil {
				return err
			}
			out.Items[i].UpdatedAt = updatedAt
		}
		return nil
	})
	if err != nil {
		return ListSubscriptionsPayload{}, MapError(err)
	}
	return out, nil
}
