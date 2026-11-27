package main

import (
	"context"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/obs"
)

// activeApp builds an app.App backed by the bound SQLite store and clock.
// Writes are explicitly forbidden in demo dataset mode to keep demo/real isolated.
func activeApp() (*app.App, error) {
	mu.RLock()
	key, s, clock := current, appStore, realClock
	mu.RUnlock()
	if key == "demo" {
		return nil, app.NewError(model.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行写操作")
	}
	if s == nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	return app.New(s, app.WithClock(clock), app.WithLogger(obs.Default().Logger("app")), app.WithConfig(app.Config{
		DefaultCurrency:   "CNY",
		DefaultEntrypoint: "webview",
		DefaultActorType:  "user",
		DefaultActorID:    "local-user",
	})), nil
}

// activeReadApp builds an app.App for read-only snapshots of persisted SQLite entities.
func activeReadApp() (*app.App, error) {
	s, err := ensureNativeStore()
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	mu.RLock()
	clock := realClock
	mu.RUnlock()
	return app.New(s, app.WithClock(clock), app.WithLogger(obs.Default().Logger("app")), app.WithConfig(app.Config{
		DefaultCurrency:   "CNY",
		DefaultEntrypoint: "webview",
		DefaultActorType:  "user",
		DefaultActorID:    "local-user",
	})), nil
}

// ---- Ledger entry writes (v61 / v66) ----

// CreateEntry creates a new pending ledger entry with idempotency, audit chain,
// and changelog written atomically in a single SQLite transaction.
func (Ledger) CreateEntry(req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.CreateEntry")
	a, err := activeApp()
	if err != nil {
		return app.WriteResult{}, err
	}
	return a.RecordEntry(context.Background(), req)
}

// UpdateEntry edits an existing non-voided entry using optimistic revision locking
// and records before/after snapshot hashes in the audit chain.
func (Ledger) UpdateEntry(entryID string, req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.UpdateEntry")
	a, err := activeApp()
	if err != nil {
		return app.WriteResult{}, err
	}
	return a.EditEntry(context.Background(), entryID, req)
}

// VoidEntry marks an entry as status="voided" with voided_at (never physical delete)
// and appends an immutable audit event and changelog entry in the same transaction.
func (Ledger) VoidEntry(entryID string, req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.VoidEntry")
	a, err := activeApp()
	if err != nil {
		return app.WriteResult{}, err
	}
	return a.VoidEntry(context.Background(), entryID, req)
}

// ConfirmEntries atomically confirms one or more pending entries in a single
// SQLite transaction (all-or-nothing), chaining one audit event per entry.
func (Ledger) ConfirmEntries(entryIDs []string, req app.WriteRequest) ([]app.WriteResult, error) {
	logCall("Ledger.ConfirmEntries")
	a, err := activeApp()
	if err != nil {
		return nil, err
	}
	return a.ConfirmEntries(context.Background(), entryIDs, req)
}

// ---- Subscriptions CRUD & lifecycle bindings (v70 / S3) ----

// Subscriptions exposes audited subscription CRUD and lifecycle transitions
// (create, edit, pause, cancel) backed by internal/app.
type Subscriptions struct{}

// ListSubscriptions queries persisted subscriptions (including ended/cancelled rows).
func (Subscriptions) ListSubscriptions(q app.ListSubscriptionsQuery) (app.ListSubscriptionsPayload, error) {
	logCall("Subscriptions.ListSubscriptions")
	a, err := activeReadApp()
	if err != nil {
		return app.ListSubscriptionsPayload{}, err
	}
	return a.ListSubscriptions(context.Background(), q)
}

// GetSubscription returns the current persisted snapshot of one subscription.
func (Subscriptions) GetSubscription(subscriptionID string) (app.SubscriptionSnapshot, error) {
	logCall("Subscriptions.GetSubscription")
	a, err := activeReadApp()
	if err != nil {
		return app.SubscriptionSnapshot{}, err
	}
	return a.GetSubscription(context.Background(), subscriptionID)
}

// CreateSubscription creates a new subscription with idempotency, audit chain,
// and changelog in one SQLite transaction.
func (Subscriptions) CreateSubscription(req app.SubscriptionWriteRequest) (app.SubscriptionWriteResult, error) {
	logCall("Subscriptions.CreateSubscription")
	a, err := activeApp()
	if err != nil {
		return app.SubscriptionWriteResult{}, err
	}
	return a.CreateSubscription(context.Background(), req)
}

// UpdateSubscription edits mutable fields of a non-ended subscription using
// optimistic revision locking.
func (Subscriptions) UpdateSubscription(subscriptionID string, req app.SubscriptionWriteRequest) (app.SubscriptionWriteResult, error) {
	logCall("Subscriptions.UpdateSubscription")
	a, err := activeApp()
	if err != nil {
		return app.SubscriptionWriteResult{}, err
	}
	return a.EditSubscription(context.Background(), subscriptionID, req)
}

// PauseSubscription pauses an active/trial subscription via status transition
// to suspected_stopped (never physical delete).
func (Subscriptions) PauseSubscription(subscriptionID string, req app.SubscriptionWriteRequest) (app.SubscriptionWriteResult, error) {
	logCall("Subscriptions.PauseSubscription")
	a, err := activeApp()
	if err != nil {
		return app.SubscriptionWriteResult{}, err
	}
	return a.PauseSubscription(context.Background(), subscriptionID, req)
}

// CancelSubscription unsubscribes a subscription via status transition to
// ended (or cancelled_pending_end when pending_end=true), preserving the row.
func (Subscriptions) CancelSubscription(subscriptionID string, req app.SubscriptionWriteRequest) (app.SubscriptionWriteResult, error) {
	logCall("Subscriptions.CancelSubscription")
	a, err := activeApp()
	if err != nil {
		return app.SubscriptionWriteResult{}, err
	}
	return a.CancelSubscription(context.Background(), subscriptionID, req)
}

// ---- Goals CRUD & archive bindings (v70 / S3) ----

// Goals exposes audited goal CRUD and archive transitions backed by internal/app.
type Goals struct{}

// ListGoals queries persisted goals (including archived/cancelled rows).
func (Goals) ListGoals(q app.ListGoalsQuery) (app.ListGoalsPayload, error) {
	logCall("Goals.ListGoals")
	a, err := activeReadApp()
	if err != nil {
		return app.ListGoalsPayload{}, err
	}
	return a.ListGoals(context.Background(), q)
}

// GetGoal returns the current persisted snapshot of one goal.
func (Goals) GetGoal(goalID string) (app.GoalSnapshot, error) {
	logCall("Goals.GetGoal")
	a, err := activeReadApp()
	if err != nil {
		return app.GoalSnapshot{}, err
	}
	return a.GetGoal(context.Background(), goalID)
}

// CreateGoal creates a new goal with idempotency, audit chain, and changelog in one transaction.
func (Goals) CreateGoal(req app.GoalWriteRequest) (app.GoalWriteResult, error) {
	logCall("Goals.CreateGoal")
	a, err := activeApp()
	if err != nil {
		return app.GoalWriteResult{}, err
	}
	return a.CreateGoal(context.Background(), req)
}

// UpdateGoal edits a non-cancelled goal using optimistic revision locking.
func (Goals) UpdateGoal(goalID string, req app.GoalWriteRequest) (app.GoalWriteResult, error) {
	logCall("Goals.UpdateGoal")
	a, err := activeApp()
	if err != nil {
		return app.GoalWriteResult{}, err
	}
	return a.EditGoal(context.Background(), goalID, req)
}

// ArchiveGoal archives a goal via status transition (default cancelled; also supports
// achieved/converted) without deleting the record.
func (Goals) ArchiveGoal(goalID string, req app.GoalWriteRequest) (app.GoalWriteResult, error) {
	logCall("Goals.ArchiveGoal")
	a, err := activeApp()
	if err != nil {
		return app.GoalWriteResult{}, err
	}
	return a.ArchiveGoal(context.Background(), goalID, req)
}

// ---- Ventures transactional CRUD & link bindings (v70 / S3) ----
// Legacy v40 methods in web/venture.go remain signature-compatible for existing UI
// consumers; new callers should adopt these audited internal/app bindings.

// ListVentureSnapshots returns persisted ventures with their current optimistic-locking revisions.
func (Ventures) ListVentureSnapshots(q app.ListVenturesQuery) (app.ListVenturesPayload, error) {
	logCall("Ventures.ListVentureSnapshots")
	a, err := activeReadApp()
	if err != nil {
		return app.ListVenturesPayload{}, err
	}
	return a.ListVentures(context.Background(), q)
}

// GetVenture returns one venture snapshot with its current optimistic-locking revision.
func (Ventures) GetVenture(ventureID string) (app.VentureSnapshot, error) {
	logCall("Ventures.GetVenture")
	a, err := activeReadApp()
	if err != nil {
		return app.VentureSnapshot{}, err
	}
	return a.GetVenture(context.Background(), ventureID)
}

// CreateVentureRecord creates a new venture atomically with idempotency, audit, and changelog.
func (Ventures) CreateVentureRecord(req app.VentureWriteRequest) (app.VentureWriteResult, error) {
	logCall("Ventures.CreateVentureRecord")
	a, err := activeApp()
	if err != nil {
		return app.VentureWriteResult{}, err
	}
	return a.CreateVenture(context.Background(), req)
}

// UpdateVentureRecord edits a non-ended venture with optimistic revision locking, audit, and changelog.
func (Ventures) UpdateVentureRecord(ventureID string, req app.VentureWriteRequest) (app.VentureWriteResult, error) {
	logCall("Ventures.UpdateVentureRecord")
	a, err := activeApp()
	if err != nil {
		return app.VentureWriteResult{}, err
	}
	return a.EditVenture(context.Background(), ventureID, req)
}

// ArchiveVentureRecord transitions a venture to status="ended" atomically (never deleting the row).
func (Ventures) ArchiveVentureRecord(ventureID string, req app.VentureWriteRequest) (app.VentureWriteResult, error) {
	logCall("Ventures.ArchiveVentureRecord")
	a, err := activeApp()
	if err != nil {
		return app.VentureWriteResult{}, err
	}
	return a.ArchiveVenture(context.Background(), ventureID, req)
}

// LinkVentureSubject attaches/updates a subject link on a venture with explicit share_bp
// (cross-venture sum <= 10000 bp), optimistic locking, audit, and changelog.
func (Ventures) LinkVentureSubject(ventureID string, req app.VentureLinkRequest) (app.VentureLinkWriteResult, error) {
	logCall("Ventures.LinkVentureSubject")
	a, err := activeApp()
	if err != nil {
		return app.VentureLinkWriteResult{}, err
	}
	return a.LinkVentureSubject(context.Background(), ventureID, req)
}

// UnlinkVentureSubject detaches a subject link from a venture atomically with optimistic
// locking, audit, and changelog.
func (Ventures) UnlinkVentureSubject(ventureID, subjectKind, subjectID string, req app.VentureUnlinkRequest) (app.VentureLinkWriteResult, error) {
	logCall("Ventures.UnlinkVentureSubject")
	a, err := activeApp()
	if err != nil {
		return app.VentureLinkWriteResult{}, err
	}
	return a.UnlinkVentureSubject(context.Background(), ventureID, subjectKind, subjectID, req)
}

// ---- Accounts CRUD & disable bindings (v70 / S3) ----

// Accounts exposes audited account CRUD and disable transitions backed by internal/app.
type Accounts struct{}

// ListAccounts queries persisted accounts (including disabled/archived rows).
func (Accounts) ListAccounts(q app.ListAccountsQuery) (app.ListAccountsPayload, error) {
	logCall("Accounts.ListAccounts")
	a, err := activeReadApp()
	if err != nil {
		return app.ListAccountsPayload{}, err
	}
	return a.ListAccounts(context.Background(), q)
}

// GetAccount returns the current persisted snapshot of one account.
func (Accounts) GetAccount(accountID string) (app.AccountSnapshot, error) {
	logCall("Accounts.GetAccount")
	a, err := activeReadApp()
	if err != nil {
		return app.AccountSnapshot{}, err
	}
	return a.GetAccount(context.Background(), accountID)
}

// CreateAccount creates a new active account with idempotency, audit chain, and changelog.
func (Accounts) CreateAccount(req app.AccountWriteRequest) (app.AccountWriteResult, error) {
	logCall("Accounts.CreateAccount")
	a, err := activeApp()
	if err != nil {
		return app.AccountWriteResult{}, err
	}
	return a.CreateAccount(context.Background(), req)
}

// UpdateAccount edits an active account using optimistic revision locking.
func (Accounts) UpdateAccount(accountID string, req app.AccountWriteRequest) (app.AccountWriteResult, error) {
	logCall("Accounts.UpdateAccount")
	a, err := activeApp()
	if err != nil {
		return app.AccountWriteResult{}, err
	}
	return a.EditAccount(context.Background(), accountID, req)
}

// DisableAccount transitions an account to status="archived" (never physical delete).
func (Accounts) DisableAccount(accountID string, req app.AccountWriteRequest) (app.AccountWriteResult, error) {
	logCall("Accounts.DisableAccount")
	a, err := activeApp()
	if err != nil {
		return app.AccountWriteResult{}, err
	}
	return a.DisableAccount(context.Background(), accountID, req)
}

// ---- Classification rules CRUD, preview & apply bindings ----

// Rules exposes audited classification_rule CRUD, deterministic dry-run preview,
// and transactional rule application backed by internal/app.
type Rules struct{}

// ListRules queries persisted classification rules ordered by enabled, priority, and specificity.
func (Rules) ListRules(q app.ListClassificationRulesQuery) (app.ListClassificationRulesPayload, error) {
	logCall("Rules.ListRules")
	a, err := activeReadApp()
	if err != nil {
		return app.ListClassificationRulesPayload{}, err
	}
	return a.ListClassificationRules(context.Background(), q)
}

// CreateRule validates and persists a new classification rule with idempotency,
// audit hash chain, and changelog in one SQLite transaction.
func (Rules) CreateRule(req app.ClassificationRuleWriteRequest) (app.ClassificationRuleWriteResult, error) {
	logCall("Rules.CreateRule")
	a, err := activeApp()
	if err != nil {
		return app.ClassificationRuleWriteResult{}, err
	}
	return a.CreateClassificationRule(context.Background(), req)
}

// UpdateRule edits an existing classification rule using optimistic revision locking.
func (Rules) UpdateRule(ruleID string, req app.ClassificationRuleWriteRequest) (app.ClassificationRuleWriteResult, error) {
	logCall("Rules.UpdateRule")
	a, err := activeApp()
	if err != nil {
		return app.ClassificationRuleWriteResult{}, err
	}
	return a.UpdateClassificationRule(context.Background(), ruleID, req)
}

// PreviewRule performs a read-only dry-run of an existing or draft classification rule.
func (Rules) PreviewRule(req app.ClassificationRulePreviewRequest) (app.ClassificationRulePreviewResult, error) {
	logCall("Rules.PreviewRule")
	a, err := activeReadApp()
	if err != nil {
		return app.ClassificationRulePreviewResult{}, err
	}
	return a.PreviewClassificationRule(context.Background(), req)
}

// ApplyRule applies an enabled classification rule to matching pending/uncategorized
// entries in one transaction, skipping conflicted matches without guessing.
func (Rules) ApplyRule(ruleID string, req app.ClassificationRuleApplyRequest) (app.ClassificationRuleApplyResult, error) {
	logCall("Rules.ApplyRule")
	a, err := activeApp()
	if err != nil {
		return app.ClassificationRuleApplyResult{}, err
	}
	return a.ApplyClassificationRule(context.Background(), ruleID, req)
}
