package main

import (
	"context"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/model"
	"yunshu/internal/render"
	"yunshu/internal/store"
)

// This file, sync_bindings.go, diagnostics.go and store_bindings.go are
// identical in web/ and app/: each bound method is a thin wrapper over the
// shared internal/desktop service. The only shell-specific piece is
// shellStore in main.go.

// shellRuntime adapts this executable's binding state to desktop.Runtime:
// the dataset selector and clock guarded by mu, the SQLite store from
// shellStore, and Workspace.Info.
type shellRuntime struct{}

func (shellRuntime) Dataset() string {
	mu.RLock()
	defer mu.RUnlock()
	return current
}

func (shellRuntime) Clock() func() time.Time {
	mu.RLock()
	defer mu.RUnlock()
	return realClock
}

func (shellRuntime) Store() (*store.Store, error) { return shellStore() }

func (shellRuntime) Workspace() (desktop.WorkspaceStatus, error) {
	info, err := (Workspace{}).Info()
	if err != nil {
		return desktop.WorkspaceStatus{}, err
	}
	return desktop.WorkspaceStatus{Dataset: info.Dataset, AsOf: info.AsOf, Datasets: info.Datasets}, nil
}

// shared is the desktop service behind every binding in these four files.
var shared = desktop.New(shellRuntime{})

// QueryEntriesPage returns a bounded keyset page at a fixed ledger cutoff.
func (Ledger) QueryEntriesPage(q app.LedgerPageQuery) (app.LedgerPage, error) {
	return shared.QueryEntriesPage(q)
}

// EntriesSummary aggregates the complete matching ledger independently of its page size.
func (Ledger) EntriesSummary(q app.LedgerPageQuery) (app.LedgerSummary, error) {
	return shared.EntriesSummary(q)
}

// ---- Ledger entry writes (v61 / v66) ----

// CreateEntry creates a new pending ledger entry with idempotency, audit chain,
// and changelog written atomically in a single SQLite transaction.
func (Ledger) CreateEntry(req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.CreateEntry")
	return desktop.Command(shared, (*app.App).RecordEntry, req)
}

// UpdateEntry edits an existing non-voided entry using optimistic revision locking
// and records before/after snapshot hashes in the audit chain.
func (Ledger) UpdateEntry(entryID string, req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.UpdateEntry")
	return desktop.CommandOn(shared, (*app.App).EditEntry, entryID, req)
}

// VoidEntry marks an entry as status="voided" with voided_at (never physical delete)
// and appends an immutable audit event and changelog entry in the same transaction.
func (Ledger) VoidEntry(entryID string, req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.VoidEntry")
	return desktop.CommandOn(shared, (*app.App).VoidEntry, entryID, req)
}

// ConfirmEntries atomically confirms one or more pending entries in a single
// SQLite transaction (all-or-nothing), chaining one audit event per entry.
func (Ledger) ConfirmEntries(entryIDs []string, req app.WriteRequest) ([]app.WriteResult, error) {
	logCall("Ledger.ConfirmEntries")
	return desktop.CommandOn(shared, (*app.App).ConfirmEntries, entryIDs, req)
}

// RecordEntrySettlement records or supersedes an immutable per-entry settlement
// (actual billed amount or FX snapshot conversion) without mutating the entry amount.
func (Ledger) RecordEntrySettlement(entryID string, req app.EntrySettlementWriteRequest) (app.EntrySettlementWriteResult, error) {
	logCall("Ledger.RecordEntrySettlement")
	return shared.RecordEntrySettlement(entryID, req)
}

// ListEntrySettlements lists active and superseded settlements for one entry.
func (Ledger) ListEntrySettlements(entryID string) ([]model.EntrySettlement, error) {
	logCall("Ledger.ListEntrySettlements")
	return shared.ListEntrySettlements(entryID)
}

// ---- Subscriptions CRUD & lifecycle bindings (v70 / S3) ----

// Subscriptions exposes audited subscription CRUD and lifecycle transitions
// (create, edit, pause, cancel) backed by internal/app.
type Subscriptions struct{}

// ListSubscriptions queries persisted subscriptions (including ended/cancelled rows).
func (Subscriptions) ListSubscriptions(q app.ListSubscriptionsQuery) (app.ListSubscriptionsPayload, error) {
	logCall("Subscriptions.ListSubscriptions")
	return desktop.Query(shared, (*app.App).ListSubscriptions, q)
}

// GetSubscription returns the current persisted snapshot of one subscription.
func (Subscriptions) GetSubscription(subscriptionID string) (app.SubscriptionSnapshot, error) {
	logCall("Subscriptions.GetSubscription")
	return desktop.Query(shared, (*app.App).GetSubscription, subscriptionID)
}

// CreateSubscription creates a new subscription with idempotency, audit chain,
// and changelog in one SQLite transaction.
func (Subscriptions) CreateSubscription(req app.SubscriptionWriteRequest) (app.SubscriptionWriteResult, error) {
	logCall("Subscriptions.CreateSubscription")
	return desktop.Command(shared, (*app.App).CreateSubscription, req)
}

// UpdateSubscription edits mutable fields of a non-ended subscription using
// optimistic revision locking.
func (Subscriptions) UpdateSubscription(subscriptionID string, req app.SubscriptionWriteRequest) (app.SubscriptionWriteResult, error) {
	logCall("Subscriptions.UpdateSubscription")
	return desktop.CommandOn(shared, (*app.App).EditSubscription, subscriptionID, req)
}

// PauseSubscription pauses an active/trial subscription via status transition
// to suspected_stopped (never physical delete).
func (Subscriptions) PauseSubscription(subscriptionID string, req app.SubscriptionWriteRequest) (app.SubscriptionWriteResult, error) {
	logCall("Subscriptions.PauseSubscription")
	return desktop.CommandOn(shared, (*app.App).PauseSubscription, subscriptionID, req)
}

// CancelSubscription unsubscribes a subscription via status transition to
// ended (or cancelled_pending_end when pending_end=true), preserving the row.
func (Subscriptions) CancelSubscription(subscriptionID string, req app.SubscriptionWriteRequest) (app.SubscriptionWriteResult, error) {
	logCall("Subscriptions.CancelSubscription")
	return desktop.CommandOn(shared, (*app.App).CancelSubscription, subscriptionID, req)
}

// ---- Goals CRUD & archive bindings (v70 / S3) ----

// Goals exposes audited goal CRUD and archive transitions backed by internal/app.
type Goals struct{}

// ListGoals queries persisted goals (including archived/cancelled rows).
func (Goals) ListGoals(q app.ListGoalsQuery) (app.ListGoalsPayload, error) {
	logCall("Goals.ListGoals")
	return desktop.Query(shared, (*app.App).ListGoals, q)
}

// GetGoal returns the current persisted snapshot of one goal.
func (Goals) GetGoal(goalID string) (app.GoalSnapshot, error) {
	logCall("Goals.GetGoal")
	return desktop.Query(shared, (*app.App).GetGoal, goalID)
}

// CreateGoal creates a new goal with idempotency, audit chain, and changelog in one transaction.
func (Goals) CreateGoal(req app.GoalWriteRequest) (app.GoalWriteResult, error) {
	logCall("Goals.CreateGoal")
	return desktop.Command(shared, (*app.App).CreateGoal, req)
}

// UpdateGoal edits a non-cancelled goal using optimistic revision locking.
func (Goals) UpdateGoal(goalID string, req app.GoalWriteRequest) (app.GoalWriteResult, error) {
	logCall("Goals.UpdateGoal")
	return desktop.CommandOn(shared, (*app.App).EditGoal, goalID, req)
}

// ArchiveGoal archives a goal via status transition (default cancelled; also supports
// achieved/converted) without deleting the record.
func (Goals) ArchiveGoal(goalID string, req app.GoalWriteRequest) (app.GoalWriteResult, error) {
	logCall("Goals.ArchiveGoal")
	return desktop.CommandOn(shared, (*app.App).ArchiveGoal, goalID, req)
}

// ---- Ventures transactional CRUD & link bindings (v70 / S3) ----
// Legacy v40 methods in web/venture.go remain signature-compatible for existing UI
// consumers; new callers should adopt these audited internal/app bindings.

// ListVentureSnapshots returns persisted ventures with their current optimistic-locking revisions.
func (Ventures) ListVentureSnapshots(q app.ListVenturesQuery) (app.ListVenturesPayload, error) {
	logCall("Ventures.ListVentureSnapshots")
	return desktop.Query(shared, (*app.App).ListVentures, q)
}

// GetVenture returns one venture snapshot with its current optimistic-locking revision.
func (Ventures) GetVenture(ventureID string) (app.VentureSnapshot, error) {
	logCall("Ventures.GetVenture")
	return desktop.Query(shared, (*app.App).GetVenture, ventureID)
}

// CreateVentureRecord creates a new venture atomically with idempotency, audit, and changelog.
func (Ventures) CreateVentureRecord(req app.VentureWriteRequest) (app.VentureWriteResult, error) {
	logCall("Ventures.CreateVentureRecord")
	return desktop.Command(shared, (*app.App).CreateVenture, req)
}

// UpdateVentureRecord edits a non-ended venture with optimistic revision locking, audit, and changelog.
func (Ventures) UpdateVentureRecord(ventureID string, req app.VentureWriteRequest) (app.VentureWriteResult, error) {
	logCall("Ventures.UpdateVentureRecord")
	return desktop.CommandOn(shared, (*app.App).EditVenture, ventureID, req)
}

// ArchiveVentureRecord transitions a venture to status="ended" atomically (never deleting the row).
func (Ventures) ArchiveVentureRecord(ventureID string, req app.VentureWriteRequest) (app.VentureWriteResult, error) {
	logCall("Ventures.ArchiveVentureRecord")
	return desktop.CommandOn(shared, (*app.App).ArchiveVenture, ventureID, req)
}

// LinkVentureSubject attaches/updates a subject link on a venture with explicit share_bp
// (cross-venture sum <= 10000 bp), optimistic locking, audit, and changelog.
func (Ventures) LinkVentureSubject(ventureID string, req app.VentureLinkRequest) (app.VentureLinkWriteResult, error) {
	logCall("Ventures.LinkVentureSubject")
	return desktop.CommandOn(shared, (*app.App).LinkVentureSubject, ventureID, req)
}

// UnlinkVentureSubject detaches a subject link from a venture atomically with optimistic
// locking, audit, and changelog.
func (Ventures) UnlinkVentureSubject(ventureID, subjectKind, subjectID string, req app.VentureUnlinkRequest) (app.VentureLinkWriteResult, error) {
	logCall("Ventures.UnlinkVentureSubject")
	a, err := shared.WriteApp()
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
	return desktop.Query(shared, (*app.App).ListAccounts, q)
}

// GetAccount returns the current persisted snapshot of one account.
func (Accounts) GetAccount(accountID string) (app.AccountSnapshot, error) {
	logCall("Accounts.GetAccount")
	return desktop.Query(shared, (*app.App).GetAccount, accountID)
}

// CreateAccount creates a new active account with idempotency, audit chain, and changelog.
func (Accounts) CreateAccount(req app.AccountWriteRequest) (app.AccountWriteResult, error) {
	logCall("Accounts.CreateAccount")
	return desktop.Command(shared, (*app.App).CreateAccount, req)
}

// UpdateAccount edits an active account using optimistic revision locking.
func (Accounts) UpdateAccount(accountID string, req app.AccountWriteRequest) (app.AccountWriteResult, error) {
	logCall("Accounts.UpdateAccount")
	return desktop.CommandOn(shared, (*app.App).EditAccount, accountID, req)
}

// DisableAccount transitions an account to status="archived" (never physical delete).
func (Accounts) DisableAccount(accountID string, req app.AccountWriteRequest) (app.AccountWriteResult, error) {
	logCall("Accounts.DisableAccount")
	return desktop.CommandOn(shared, (*app.App).DisableAccount, accountID, req)
}

// ---- Classification rules CRUD, preview & apply bindings ----

// Rules exposes audited classification_rule CRUD, deterministic dry-run preview,
// and transactional rule application backed by internal/app.
type Rules struct{}

// ListRules queries persisted classification rules ordered by enabled, priority, and specificity.
func (Rules) ListRules(q app.ListClassificationRulesQuery) (app.ListClassificationRulesPayload, error) {
	logCall("Rules.ListRules")
	return desktop.Query(shared, (*app.App).ListClassificationRules, q)
}

// CreateRule validates and persists a new classification rule with idempotency,
// audit hash chain, and changelog in one SQLite transaction.
func (Rules) CreateRule(req app.ClassificationRuleWriteRequest) (app.ClassificationRuleWriteResult, error) {
	logCall("Rules.CreateRule")
	return desktop.Command(shared, (*app.App).CreateClassificationRule, req)
}

// UpdateRule edits an existing classification rule using optimistic revision locking.
func (Rules) UpdateRule(ruleID string, req app.ClassificationRuleWriteRequest) (app.ClassificationRuleWriteResult, error) {
	logCall("Rules.UpdateRule")
	return desktop.CommandOn(shared, (*app.App).UpdateClassificationRule, ruleID, req)
}

// PreviewRule performs a read-only dry-run of an existing or draft classification rule.
func (Rules) PreviewRule(req app.ClassificationRulePreviewRequest) (app.ClassificationRulePreviewResult, error) {
	logCall("Rules.PreviewRule")
	return desktop.Query(shared, (*app.App).PreviewClassificationRule, req)
}

// ApplyRule applies an enabled classification rule to matching pending/uncategorized
// entries in one transaction, skipping conflicted matches without guessing.
func (Rules) ApplyRule(ruleID string, req app.ClassificationRuleApplyRequest) (app.ClassificationRuleApplyResult, error) {
	logCall("Rules.ApplyRule")
	return desktop.CommandOn(shared, (*app.App).ApplyClassificationRule, ruleID, req)
}

// ---- Reimbursement closed-loop bindings (RFC-2) ----

// Reimbursements exposes audited reimbursement claim & settlement flows backed by internal/desktop.
type Reimbursements struct{}

// ListClaims lists persisted claims (or demo claims in demo mode) with in-transit receivable total.
func (Reimbursements) ListClaims(q app.ListReimbursementClaimsQuery) (app.ListReimbursementClaimsPayload, error) {
	logCall("Reimbursements.ListClaims")
	return shared.ListReimbursementClaims(q)
}

// GetClaim returns one reimbursement claim snapshot.
func (Reimbursements) GetClaim(claimID string) (app.ReimbursementClaimSnapshot, error) {
	logCall("Reimbursements.GetClaim")
	return shared.GetReimbursementClaim(claimID)
}

// BasisSummary computes gross vs net_of_reimbursement spend and isolated in-transit receivables.
func (Reimbursements) BasisSummary(q app.ReimbursementBasisQuery) (model.Envelope[app.ReimbursementBasisResult], error) {
	logCall("Reimbursements.BasisSummary")
	return shared.ReimbursementBasisSummary(q)
}

// CreateClaim creates a draft reimbursement claim.
func (Reimbursements) CreateClaim(req app.ReimbursementClaimCreateRequest) (app.ReimbursementWriteResult, error) {
	logCall("Reimbursements.CreateClaim")
	return shared.CreateReimbursementClaim(req)
}

// AddItem attaches an expense slice onto a draft claim.
func (Reimbursements) AddItem(claimID string, req app.ReimbursementItemAddRequest) (app.ReimbursementWriteResult, error) {
	logCall("Reimbursements.AddItem")
	return shared.AddReimbursementItem(claimID, req)
}

// RemoveItem tombstones an active item on a draft claim.
func (Reimbursements) RemoveItem(claimID string, req app.ReimbursementItemRemoveRequest) (app.ReimbursementWriteResult, error) {
	logCall("Reimbursements.RemoveItem")
	return shared.RemoveReimbursementItem(claimID, req)
}

// TransitionClaim moves a claim along its lifecycle (submit, reject, write off).
func (Reimbursements) TransitionClaim(claimID string, req app.ReimbursementTransitionRequest) (app.ReimbursementWriteResult, error) {
	logCall("Reimbursements.TransitionClaim")
	return shared.TransitionReimbursementClaim(claimID, req)
}

// RecordSettlement records an immutable settlement link and updates claim status.
func (Reimbursements) RecordSettlement(claimID string, req app.ReimbursementSettlementRequest) (app.ReimbursementWriteResult, error) {
	logCall("Reimbursements.RecordSettlement")
	return shared.RecordReimbursementSettlement(claimID, req)
}

// FX exposes immutable exchange-rate snapshots and explicit reporting-currency conversion.
type FX struct{}

// ListSnapshots lists confirmed FX snapshots, optionally filtered by base and quote currency.
func (FX) ListSnapshots(baseCurrency, quoteCurrency string) ([]model.FXRateSnapshot, error) {
	logCall("FX.ListSnapshots")
	return shared.ListFXSnapshots(baseCurrency, quoteCurrency)
}

// RecordSnapshot appends a confirmed immutable FX snapshot in the real dataset.
func (FX) RecordSnapshot(req app.FXSnapshotWriteRequest) (app.FXSnapshotWriteResult, error) {
	logCall("FX.RecordSnapshot")
	return shared.RecordFXSnapshot(req)
}

// LookupDateRate resolves the latest confirmed snapshot for a pair on or before businessDate.
func (FX) LookupDateRate(baseCurrency, quoteCurrency, businessDate string) (model.FXDateRateResult, error) {
	logCall("FX.LookupDateRate")
	return shared.LookupDateRate(baseCurrency, quoteCurrency, businessDate)
}

// ConvertCurrentMonth converts confirmed current-month expenses and refunds.
func (FX) ConvertCurrentMonth(reportingCurrency string) (model.Envelope[model.FXConversionReport], error) {
	logCall("FX.ConvertCurrentMonth")
	return shared.ConvertCurrentMonth(reportingCurrency)
}

// ListDefaultRates lists all configurable default fixed FX rates to CNY.
func (FX) ListDefaultRates() ([]model.FXDefaultRate, error) {
	logCall("FX.ListDefaultRates")
	return shared.ListDefaultFXRates()
}

// UpsertDefaultRate creates or updates a default fixed FX rate to CNY in the real dataset.
func (FX) UpsertDefaultRate(req app.FXDefaultRateUpsertRequest) (model.FXDefaultRate, error) {
	logCall("FX.UpsertDefaultRate")
	return shared.UpsertDefaultFXRate(req)
}

// SetDefaultRateEnabled toggles an existing default fixed FX rate in the real dataset.
func (FX) SetDefaultRateEnabled(baseCurrency string, enabled bool) (model.FXDefaultRate, error) {
	logCall("FX.SetDefaultRateEnabled")
	return shared.SetDefaultFXRateEnabled(baseCurrency, enabled)
}

// ---- Evidence Vault & Entity Memo bindings (v12 / v0.3.0 Phase B) ----

// Attachments exposes content-addressed attachment vault and structured entity memo bindings.
type Attachments struct{}

// Attach validates, sanitizes (stripping EXIF/GPS/XMP), deduplicates, and links an attachment to an entity.
func (Attachments) Attach(req app.AttachRequest) (app.AttachmentItem, error) {
	logCall("Attachments.Attach")
	return shared.AttachAttachment(req)
}

// List returns active (non-removed) attachments for (entityType, entityID).
func (Attachments) List(entityType, entityID string) ([]app.AttachmentItem, error) {
	logCall("Attachments.List")
	return shared.ListAttachments(entityType, entityID)
}

// ListEntitySummaries returns grouped active attachment summaries keyed by entity_id for entityType.
func (Attachments) ListEntitySummaries(entityType string) (map[string]store.EntityAttachmentSummary, error) {
	logCall("Attachments.ListEntitySummaries")
	return shared.ListEntityAttachmentSummaries(entityType)
}

// ReadDataURL returns a data URL for an active attachment link (or its thumbnail when thumb=true).
func (Attachments) ReadDataURL(linkID string, thumb bool) (app.AttachmentDataURL, error) {
	logCall("Attachments.ReadDataURL")
	return shared.ReadAttachmentDataURL(linkID, thumb)
}

// Remove soft-removes an active attachment link (sets removed_at and appends an audit event).
func (Attachments) Remove(linkID string) (app.AttachmentItem, error) {
	logCall("Attachments.Remove")
	return shared.RemoveAttachment(linkID)
}

// GetMemo returns the structured memo for (entityType, entityID), or null when none exists.
func (Attachments) GetMemo(entityType, entityID string) (*app.EntityMemo, error) {
	logCall("Attachments.GetMemo")
	return shared.GetEntityMemo(entityType, entityID)
}

// UpsertMemo creates or updates structured tags, metadata, and markdown notes for an entity.
func (Attachments) UpsertMemo(req app.EntityMemoUpsertRequest) (app.EntityMemo, error) {
	logCall("Attachments.UpsertMemo")
	return shared.UpsertEntityMemo(req)
}

// SearchMemos searches persisted memos matching query across tags, order number, companion, location, story, and markdown.
func (Attachments) SearchMemos(query string) ([]app.EntityMemo, error) {
	logCall("Attachments.SearchMemos")
	return shared.SearchEntityMemos(query)
}

// ---- Entity Appearance & Icon Cache bindings (v15 / v0.7.0) ----

// Appearance exposes entity visual appearance customization and offline icon URL vault caching.
type Appearance struct{}

// Get returns the appearance configuration for (entityType, entityID), or null when none exists.
func (Appearance) Get(entityType, entityID string) (*app.EntityAppearance, error) {
	logCall("Appearance.Get")
	return shared.GetEntityAppearance(entityType, entityID)
}

// List returns persisted appearances filtered by entityType (empty returns all).
func (Appearance) List(entityType string) ([]app.EntityAppearance, error) {
	logCall("Appearance.List")
	return shared.ListEntityAppearances(entityType)
}

// Upsert validates and persists visual appearance settings for an entity with audit logging.
func (Appearance) Upsert(req app.EntityAppearanceUpsertRequest) (app.EntityAppearance, error) {
	logCall("Appearance.Upsert")
	return shared.UpsertEntityAppearance(req)
}

// CacheIconURL securely downloads an HTTPS icon image into the local attachment vault.
func (Appearance) CacheIconURL(req app.CacheIconURLRequest) (app.CacheIconURLResult, error) {
	logCall("Appearance.CacheIconURL")
	return shared.CacheIconURL(req)
}

// ---- Encrypted Agent Auth & Key Governance bindings (v0.7.0) ----

// AgentAuth exposes encrypted agent vault governance, fine-grained MCP/CLI keys, and Kill Switch controls.
type AgentAuth struct{}

// Status returns read-only status of the encrypted agent vault, global policy, and active keys (never plaintext).
func (AgentAuth) Status() (agentauth.VaultStatus, error) {
	logCall("AgentAuth.Status")
	return shared.AgentAuthStatus()
}

// InitializeVault initializes the Argon2id + AES-256-GCM encrypted agent vault with an owner passphrase.
func (AgentAuth) InitializeVault(req desktop.InitializeAgentVaultRequest) (agentauth.VaultStatus, error) {
	logCall("AgentAuth.InitializeVault")
	return shared.InitializeAgentVault(req)
}

// UpdatePolicy updates require_mcp_key, require_cli_key, and global kill_switch under owner passphrase.
func (AgentAuth) UpdatePolicy(req desktop.UpdateAgentPolicyRequest) (agentauth.AgentAccessPolicy, error) {
	logCall("AgentAuth.UpdatePolicy")
	return shared.UpdateAgentPolicy(req)
}

// CreateKey issues a new fine-grained MCP/CLI key and returns the plaintext once.
func (AgentAuth) CreateKey(req desktop.CreateAgentKeyRequest) (agentauth.IssuedKeyResult, error) {
	logCall("AgentAuth.CreateKey")
	return shared.CreateAgentKey(req)
}

// SetKeyEnabled pauses or resumes an issued agent key.
func (AgentAuth) SetKeyEnabled(req desktop.SetAgentKeyEnabledRequest) (agentauth.AgentKeySummary, error) {
	logCall("AgentAuth.SetKeyEnabled")
	return shared.SetAgentKeyEnabled(req)
}

// RotateKey rotates an issued agent key and returns the new plaintext once.
func (AgentAuth) RotateKey(req desktop.RotateAgentKeyRequest) (agentauth.IssuedKeyResult, error) {
	logCall("AgentAuth.RotateKey")
	return shared.RotateAgentKey(req)
}

// RevokeKey permanently revokes an issued agent key.
func (AgentAuth) RevokeKey(req desktop.RevokeAgentKeyRequest) (agentauth.AgentKeySummary, error) {
	logCall("AgentAuth.RevokeKey")
	return shared.RevokeAgentKey(req)
}

// ListPendingConfirmations lists pending/expired MCP agent confirmation tokens for the desktop inbox.
func (AgentAuth) ListPendingConfirmations() ([]app.PendingConfirmationItem, error) {
	logCall("AgentAuth.ListPendingConfirmations")
	return shared.ListPendingAgentConfirmations()
}

// RejectPendingConfirmation permanently rejects a pending agent confirmation token with audit trail.
func (AgentAuth) RejectPendingConfirmation(tokenID, reason string) error {
	logCall("AgentAuth.RejectPendingConfirmation")
	return shared.RejectPendingAgentConfirmation(tokenID, reason)
}

// Budgets exposes monthly and recurring CNY budgets for the active dataset.
type Budgets struct{}

func (Budgets) ListBudgets() ([]app.BudgetItem, error) {
	logCall("Budgets.ListBudgets")
	return shared.ListBudgets()
}

func (Budgets) UpsertBudget(req app.BudgetUpsertRequest) (app.BudgetItem, error) {
	logCall("Budgets.UpsertBudget")
	return shared.UpsertBudget(req)
}

func (Budgets) DisableBudget(budgetID string) error {
	logCall("Budgets.DisableBudget")
	return shared.DisableBudget(budgetID)
}

func (Budgets) BudgetStatus(month string) (app.BudgetStatusReport, error) {
	logCall("Budgets.BudgetStatus")
	return shared.BudgetStatus(month)
}

func (Budgets) CopyMonthBudgets(req app.CopyMonthBudgetsRequest) (app.CopyMonthBudgetsResult, error) {
	logCall("Budgets.CopyMonthBudgets")
	return shared.CopyMonthBudgets(req)
}

// AnnualReview exposes annual financial review aggregation and Markdown export.
type AnnualReview struct{}

func (AnnualReview) Build(year int) (app.AnnualReviewReport, error) {
	logCall("AnnualReview.Build")
	return shared.AnnualReview(year)
}

func (AnnualReview) ExportPNG(year int, theme string) (desktop.AnnualReviewPNGExport, error) {
	logCall("AnnualReview.ExportPNG")
	return shared.ExportAnnualReviewPNG(year, theme)
}

func (AnnualReview) ListViews() ([]render.ViewSpec, error) {
	logCall("AnnualReview.ListViews")
	return shared.ListRenderViews()
}

func (AnnualReview) RenderChart(view, period, theme, format string, redact bool) (desktop.RenderChartExport, error) {
	logCall("AnnualReview.RenderChart")
	return shared.RenderChartAsset(view, period, theme, format, redact)
}

// Tasks exposes cross-module planning tasks and subtasks for timeline progress tracking.
type Tasks struct{}

func (Tasks) ListTasks(q app.ListPlanningTasksQuery) ([]app.PlanningTask, error) {
	logCall("Tasks.ListTasks")
	return shared.ListTasks(q)
}

func (Tasks) CreateTask(req app.PlanningTaskCreateRequest) (app.PlanningTask, error) {
	logCall("Tasks.CreateTask")
	return shared.CreateTask(req)
}

func (Tasks) UpdateTask(taskID string, req app.PlanningTaskUpdateRequest) (app.PlanningTask, error) {
	logCall("Tasks.UpdateTask")
	return shared.UpdateTask(taskID, req)
}

func (Tasks) ArchiveTask(taskID string) error {
	logCall("Tasks.ArchiveTask")
	return shared.ArchiveTask(taskID)
}

func (Tasks) ClearCompletedTasks(subjectKind, subjectID string) (int, error) {
	logCall("Tasks.ClearCompletedTasks")
	return shared.ClearCompletedTasks(subjectKind, subjectID)
}

func (Tasks) AddSubtask(taskID string, req app.PlanningSubtaskCreateRequest) (app.PlanningSubtask, error) {
	logCall("Tasks.AddSubtask")
	return shared.AddSubtask(taskID, req)
}

func (Tasks) ToggleSubtask(taskID, subtaskID string) (app.PlanningSubtask, error) {
	logCall("Tasks.ToggleSubtask")
	return shared.ToggleSubtask(taskID, subtaskID)
}

func (Tasks) ArchiveSubtask(taskID, subtaskID string) error {
	logCall("Tasks.ArchiveSubtask")
	return shared.ArchiveSubtask(taskID, subtaskID)
}

type Transfers struct{}
type Cashflow struct{}

func (Accounts) ListAccountBalances(asOf string) (app.AccountBalancesPayload, error) {
	return shared.ListAccountBalances(asOf)
}
func (Accounts) ReconcileBalance(req app.AccountReconcileRequest) (app.AccountReconcileResult, error) {
	return shared.ReconcileBalance(req)
}
func (Accounts) CreateUnifiedAccount(req app.UnifiedAccountCreateRequest) (app.UnifiedAccountCreateResult, error) {
	return shared.CreateUnifiedAccount(req)
}
func (Transfers) CreateTransfer(req app.TransferCreateRequest) (app.TransferCreateResult, error) {
	return shared.CreateTransfer(req)
}
func (Transfers) ListTransfers(q app.TransferListQuery) (app.TransferListPayload, error) {
	return shared.ListTransfers(q)
}
func (Transfers) VoidTransfer(transferGroupID string, req app.WriteRequest) (app.TransferVoidResult, error) {
	return shared.VoidTransfer(transferGroupID, req)
}
func (Subscriptions) BookCharge(req app.SubscriptionBookChargeRequest) (app.SubscriptionBookChargeResult, error) {
	return shared.BookCharge(req)
}
func (Subscriptions) ListChargeLinks(subscriptionID string) ([]app.SubscriptionChargeLink, error) {
	return shared.ListChargeLinks(subscriptionID)
}
func (BalanceSheet) PreviewLoanSchedule(req app.LoanScheduleRequest) (app.LoanScheduleResult, error) {
	return shared.PreviewLoanSchedule(req)
}
func (Cashflow) MonthlyCenter(month string) (app.CashflowMonthlyCenter, error) {
	return shared.MonthlyCenter(month)
}

type Investments struct{}
type QuickEntry struct{}
type Tags struct{}

func (Investments) Portfolio(asOf string) (app.InvestmentPortfolioView, error) {
	return shared.Portfolio(asOf)
}
func (Investments) CreateInstrument(req app.InstrumentCreateRequest) (app.InstrumentSnapshot, error) {
	return shared.CreateInstrument(req)
}
func (Investments) RecordTrade(req app.InvestmentTradeRequest) (app.InvestmentTradeResult, error) {
	return shared.RecordTrade(req)
}
func (Investments) ListTrades(instrumentID string, limit int) ([]app.InvestmentTradeRow, error) {
	return shared.ListTrades(instrumentID, limit)
}
func (Investments) VoidTrade(tradeID string, req app.WriteRequest) (app.InvestmentTradeResult, error) {
	return shared.VoidTrade(tradeID, req)
}
func (Investments) RecordManualQuote(req app.QuoteRecordRequest) (app.QuoteSnapshotRow, error) {
	return shared.RecordManualQuote(req)
}
func (Investments) RefreshQuotes(instrumentIDs []string) (app.QuoteRefreshResult, error) {
	return shared.RefreshQuotes(instrumentIDs)
}
func (QuickEntry) ParseText(req app.NLPParseRequest) (app.NLPParseResult, error) {
	return shared.ParseText(req)
}
func (QuickEntry) GetAIConfig() (app.AIConfigView, error) { return shared.GetAIConfig() }
func (QuickEntry) SaveAIConfig(req app.AIConfigSaveRequest) (app.AIConfigView, error) {
	return shared.SaveAIConfig(req)
}
func (Ledger) SaveEntrySplits(entryID string, req app.EntrySplitsSaveRequest) (app.EntrySplitsSaveResult, error) {
	return shared.SaveEntrySplits(entryID, req)
}
func (Ledger) ListEntrySplits(entryID string) ([]app.EntrySplitRow, error) {
	return shared.ListEntrySplits(entryID)
}
func (Tags) ListTags(includeArchived bool) ([]app.TagItem, error) {
	return shared.ListTags(includeArchived)
}
func (Tags) UpsertTag(req app.TagUpsertRequest) (app.TagItem, error) { return shared.UpsertTag(req) }
func (Tags) SetEntryTags(entryID string, tagIDs []string, idempotencyKey string) ([]app.TagBrief, error) {
	return shared.SetEntryTags(entryID, tagIDs, idempotencyKey)
}
