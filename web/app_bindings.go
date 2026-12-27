package main

import (
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/agentrt"
	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// Each bound method is a thin wrapper over the shared internal/desktop service.
// The only shell-specific piece is shellStore in main.go.

// shellRuntime adapts this executable's binding state to desktop.Runtime:
// the clock guarded by mu, the SQLite store from
// shellStore, and Workspace.Info.
type shellRuntime struct{}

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

// SearchFast runs O(log N) FTS5 + SQL filtered ledger search returning top K rows + exact count.
func (Ledger) SearchFast(req app.FastSearchRequest) (app.FastSearchResult, error) {
	logCall("Ledger.SearchFast")
	return shared.SearchFast(req)
}

// CalendarMonth returns one month's daily expense/income/refund totals and entry/pending counts.
func (Ledger) CalendarMonth(month string) (app.CalendarMonthSummary, error) {
	logCall("Ledger.CalendarMonth")
	return shared.CalendarMonth(month)
}

// MonthReview returns a month-scoped statement and daily calendar in CNY.
func (Ledger) MonthReview(month string) (model.MonthReview, error) {
	logCall("Ledger.MonthReview")
	return shared.MonthReview(month)
}

// Categories exposes fast SQL category summary projections.
type Categories struct{}

// MonthlySummaryFast aggregates one month's per-category expense/income totals via SQL GROUP BY.
func (Categories) MonthlySummaryFast(month string) (app.CategoryMonthlyFastSummary, error) {
	logCall("Categories.MonthlySummaryFast")
	return shared.CategoriesMonthlySummaryFast(month)
}

// Category bindings expose the persisted catalogue and audited mutations.
type Category struct{}

func (Category) List(q app.ListCategoriesQuery) (app.ListCategoriesPayload, error) {
	return desktop.Query(shared, (*app.App).ListCategories, q)
}
func (Category) Create(req app.CategoryWriteRequest) (app.CategoryWriteResult, error) {
	return desktop.Command(shared, (*app.App).CreateCategory, req)
}
func (Category) Update(id string, req app.CategoryWriteRequest) (app.CategoryWriteResult, error) {
	return desktop.CommandOn(shared, (*app.App).UpdateCategory, id, req)
}
func (Category) Archive(id string, req app.CategoryWriteRequest) (app.CategoryWriteResult, error) {
	return desktop.CommandOn(shared, (*app.App).ArchiveCategory, id, req)
}
func (Category) Restore(id string, req app.CategoryWriteRequest) (app.CategoryWriteResult, error) {
	return desktop.CommandOn(shared, (*app.App).RestoreCategory, id, req)
}
func (Category) Merge(id string, req app.CategoryWriteRequest) (app.CategoryWriteResult, error) {
	return desktop.CommandOn(shared, (*app.App).MergeCategory, id, req)
}
func (Category) Reorder(req app.CategoryReorderRequest) ([]app.CategoryWriteResult, error) {
	return desktop.Command(shared, (*app.App).ReorderCategories, req)
}

// ---- Ledger entry writes (v61 / v66) ----

// CreateEntry creates a new pending ledger entry with idempotency, audit chain,
// and changelog written atomically in a single SQLite transaction.
func (Ledger) CreateEntry(req app.WriteRequest) (app.WriteResult, error) {
	logCall("Ledger.CreateEntry")
	return desktop.Command(shared, (*app.App).RecordEntry, req)
}

// CreateEntryConfirmed 保存并直接确认：同一事务写入 entry.record 与 entry.confirm 两条审计事件；外部 Agent、MCP、导入渠道不可用。
func (Ledger) CreateEntryConfirmed(req app.WriteRequest) (app.RecordConfirmResult, error) {
	logCall("Ledger.CreateEntryConfirmed")
	return desktop.Command(shared, (*app.App).RecordAndConfirmEntry, req)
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

// AttachRemoteURL attaches remote URL evidence in either "archive" (SSRF-safe download into local vault)
// or "link" (lightweight remote reference) mode.
func (Attachments) AttachRemoteURL(req desktop.AttachRemoteURLRequest) (store.AttachmentItem, error) {
	logCall("Attachments.AttachRemoteURL")
	return shared.AttachRemoteURL(req)
}

// PromoteRemoteAttachment downloads and archives an existing remote_link attachment into the local vault.
func (Attachments) PromoteRemoteAttachment(linkID string) (store.AttachmentItem, error) {
	logCall("Attachments.PromoteRemoteAttachment")
	return shared.PromoteRemoteAttachment(linkID)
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

// ApprovePendingConfirmation approves and executes a pending agent confirmation item under local owner identity.
func (AgentAuth) ApprovePendingConfirmation(tokenID, reason string) (app.ApproveConfirmationResult, error) {
	logCall("AgentAuth.ApprovePendingConfirmation")
	return shared.ApprovePendingAgentConfirmation(tokenID, reason)
}

// ApproveLedgerEntry confirms a specific pending ledger entry through the audited D→C pipeline.
func (AgentAuth) ApproveLedgerEntry(entryID, reason string) (app.ApproveConfirmationResult, error) {
	logCall("AgentAuth.ApproveLedgerEntry")
	return shared.ApproveLedgerEntryDirect(entryID, reason)
}

// AgentRuntime exposes the built-in autonomous financial Agent runtime, provider profiles,
// multi-session async runs, live event streaming, reusable artifacts, and memories.
type AgentRuntime struct{}

func (AgentRuntime) Workspace() (agentrt.WorkspaceSnapshot, error) {
	logCall("AgentRuntime.Workspace")
	return shared.AgentWorkspace()
}
func (AgentRuntime) ListProviders() ([]agentrt.ProviderProfile, error) {
	logCall("AgentRuntime.ListProviders")
	return shared.AgentListProviders()
}
func (AgentRuntime) SaveProvider(req agentrt.ProviderProfileSaveRequest) (agentrt.ProviderProfile, error) {
	logCall("AgentRuntime.SaveProvider")
	return shared.AgentSaveProvider(req)
}
func (AgentRuntime) DeleteProvider(profileID string) error {
	logCall("AgentRuntime.DeleteProvider")
	return shared.AgentDeleteProvider(profileID)
}
func (AgentRuntime) TestProvider(req agentrt.ProviderTestRequest) (agentrt.ProviderTestResult, error) {
	logCall("AgentRuntime.TestProvider")
	return shared.AgentTestProvider(req)
}
func (AgentRuntime) ListProviderModels(req agentrt.ProviderTestRequest) ([]string, error) {
	logCall("AgentRuntime.ListProviderModels")
	return shared.AgentListProviderModels(req)
}
func (AgentRuntime) ListSessions(includeArchived bool) ([]agentrt.SessionSummary, error) {
	logCall("AgentRuntime.ListSessions")
	return shared.AgentListSessions(includeArchived)
}
func (AgentRuntime) CreateSession(req agentrt.SessionCreateRequest) (agentrt.SessionSummary, error) {
	logCall("AgentRuntime.CreateSession")
	return shared.AgentCreateSession(req)
}
func (AgentRuntime) RenameSession(sessionID, title string) (agentrt.SessionSummary, error) {
	logCall("AgentRuntime.RenameSession")
	return shared.AgentRenameSession(sessionID, title)
}
func (AgentRuntime) ArchiveSession(sessionID string) error {
	logCall("AgentRuntime.ArchiveSession")
	return shared.AgentArchiveSession(sessionID)
}
func (AgentRuntime) GetSession(sessionID string) (agentrt.SessionDetail, error) {
	logCall("AgentRuntime.GetSession")
	return shared.AgentGetSession(sessionID)
}
func (AgentRuntime) StartRun(req agentrt.RunStartRequest) (agentrt.RunSnapshot, error) {
	logCall("AgentRuntime.StartRun")
	return shared.AgentStartRun(req)
}
func (AgentRuntime) GetRun(runID string) (agentrt.RunSnapshot, error) {
	logCall("AgentRuntime.GetRun")
	return shared.AgentGetRun(runID)
}
func (AgentRuntime) PollRunEvents(runID string, afterEventID int64) (agentrt.RunEventsPage, error) {
	logCall("AgentRuntime.PollRunEvents")
	return shared.AgentPollRunEvents(runID, afterEventID)
}
func (AgentRuntime) CancelRun(runID string) (agentrt.RunSnapshot, error) {
	logCall("AgentRuntime.CancelRun")
	return shared.AgentCancelRun(runID)
}
func (AgentRuntime) RetryRun(runID string) (agentrt.RunSnapshot, error) {
	logCall("AgentRuntime.RetryRun")
	return shared.AgentRetryRun(runID)
}
func (AgentRuntime) ListArtifacts(sessionID string, limit int) ([]agentrt.ArtifactRecord, error) {
	logCall("AgentRuntime.ListArtifacts")
	return shared.AgentListArtifacts(sessionID, limit)
}
func (AgentRuntime) UpdateArtifact(artifactID string, req agentrt.ArtifactUpdateRequest) (agentrt.ArtifactRecord, error) {
	logCall("AgentRuntime.UpdateArtifact")
	return shared.AgentUpdateArtifact(artifactID, req)
}
func (AgentRuntime) DeleteArtifact(artifactID string) error {
	logCall("AgentRuntime.DeleteArtifact")
	return shared.AgentDeleteArtifact(artifactID)
}
func (AgentRuntime) ListMemories(enabledOnly bool) ([]agentrt.MemoryRecord, error) {
	logCall("AgentRuntime.ListMemories")
	return shared.AgentListMemories(enabledOnly)
}
func (AgentRuntime) UpsertMemory(req agentrt.MemoryUpsertRequest) (agentrt.MemoryRecord, error) {
	logCall("AgentRuntime.UpsertMemory")
	return shared.AgentUpsertMemory(req)
}
func (AgentRuntime) DeleteMemory(memoryID string) error {
	logCall("AgentRuntime.DeleteMemory")
	return shared.AgentDeleteMemory(memoryID)
}

// GetUsageStats aggregates agent key counts, policy flags, 7-day call & entry-write metrics,
// pending review count, daily series, per-key usage breakdown, and recent agent/CLI/MCP activity.
func (AgentAuth) GetUsageStats(days int) (desktop.AgentUsageStats, error) {
	logCall("AgentAuth.GetUsageStats")
	return shared.GetUsageStats(days)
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

// ForecastFast computes active subscription monthly/annual run-rate and 7/30/90-day upcoming renewals.
func (Subscriptions) ForecastFast(asOf string) (app.SubscriptionForecastSummary, error) {
	logCall("Subscriptions.ForecastFast")
	return shared.SubscriptionsForecastFast(asOf)
}
func (BalanceSheet) PreviewLoanSchedule(req app.LoanScheduleRequest) (app.LoanScheduleResult, error) {
	return shared.PreviewLoanSchedule(req)
}
func (Cashflow) MonthlyCenter(month string) (app.CashflowMonthlyCenter, error) {
	return shared.MonthlyCenter(month)
}

type Investments struct{}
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
