package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

type localChangelogRow struct {
	Seq            int64
	ChangeID       string
	EntityType     string
	EntityID       string
	Op             string
	Revision       int
	PayloadJSON    string
	AuditID        string
	IdempotencyKey string
	ActorID        string
	Entrypoint     string
	OccurredAt     string
}

type changelogEnvelopeExtract struct {
	After      json.RawMessage          `json:"after"`
	Venture    json.RawMessage          `json:"venture"`
	Intent     string                   `json:"intent"`
	AfterLink  *app.VentureLinkSnapshot `json:"after_link"`
	BeforeLink *app.VentureLinkSnapshot `json:"before_link"`
}

type ventureLinkExtra struct {
	Intent     string                   `json:"intent"`
	AfterLink  *app.VentureLinkSnapshot `json:"after_link,omitempty"`
	BeforeLink *app.VentureLinkSnapshot `json:"before_link,omitempty"`
}

// extractSnapshotFromChangelog returns the entity snapshot JSON and optional extra payload
// stored in a local changelog row created by internal/app.
func extractSnapshotFromChangelog(row localChangelogRow) (snapshot json.RawMessage, extra json.RawMessage, err error) {
	var parsed changelogEnvelopeExtract
	if err := json.Unmarshal([]byte(row.PayloadJSON), &parsed); err != nil {
		return nil, nil, fmt.Errorf("parse changelog payload seq=%d: %w", row.Seq, err)
	}
	if len(parsed.After) > 0 && string(parsed.After) != "null" {
		snapshot = parsed.After
	} else if len(parsed.Venture) > 0 && string(parsed.Venture) != "null" {
		snapshot = parsed.Venture
	}
	if row.EntityType == "venture" && (parsed.Intent == "link" || parsed.Intent == "unlink") {
		rawExtra, mErr := json.Marshal(ventureLinkExtra{
			Intent:     parsed.Intent,
			AfterLink:  parsed.AfterLink,
			BeforeLink: parsed.BeforeLink,
		})
		if mErr != nil {
			return nil, nil, mErr
		}
		extra = rawExtra
	}
	if len(snapshot) == 0 {
		snapshot = json.RawMessage(row.PayloadJSON)
	}
	return snapshot, extra, nil
}

// loadCurrentEntitySnapshotTx reads the current persisted local state of an entity for
// conflict resolution or audit before_hash calculation. Returns (nil, false, nil) if absent.
func loadCurrentEntitySnapshotTx(ctx context.Context, tx *sql.Tx, entityType, entityID string) ([]byte, bool, error) {
	switch entityType {
	case "ledger_entry":
		snap, ok, err := loadEntrySnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "subscription":
		snap, ok, err := loadSubscriptionSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "goal":
		snap, ok, err := loadGoalSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "account":
		snap, ok, err := loadAccountSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "venture":
		snap, ok, err := loadVentureSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "category":
		snap, ok, err := loadCategorySnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "classification_rule":
		snap, ok, err := loadClassificationRuleSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "budget", "category_budget":
		snap, ok, err := loadBudgetSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "planning_task":
		snap, ok, err := loadPlanningTaskSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "planning_subtask":
		snap, ok, err := loadPlanningSubtaskSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "fx_default_rate":
		snap, err := store.GetDefaultFXRateTx(ctx, tx, entityID)
		if err != nil || snap == nil {
			return nil, false, err
		}
		raw, err := json.Marshal(*snap)
		return raw, true, err
	case "fx_rate_snapshot":
		snap, ok, err := loadFXRateSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "entity_appearance":
		snap, ok, err := loadEntityAppearanceSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "account_balance_snapshot":
		snap, ok, err := loadBalanceSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "recurring_cashflow":
		snap, ok, err := loadRecurringCashflowSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	case "entity_memo":
		snap, ok, err := loadEntityMemoSnapshotTx(ctx, tx, entityID)
		if err != nil || !ok {
			return nil, ok, err
		}
		raw, err := json.Marshal(snap)
		return raw, true, err
	default:
		var baseJSON string
		err := tx.QueryRowContext(ctx, `SELECT base_snapshot_json FROM sync_entity_state WHERE entity_type = ? AND entity_id = ?`, entityType, entityID).Scan(&baseJSON)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, false, nil
		}
		if err != nil {
			return nil, false, err
		}
		return []byte(baseJSON), true, nil
	}
}

func isKnownSyncEntityType(entityType string) bool {
	switch entityType {
	case "ledger_entry", "subscription", "goal", "account", "venture", "category",
		"classification_rule", "budget", "category_budget",
		"planning_task", "planning_subtask",
		"fx_default_rate", "fx_rate_snapshot",
		"entity_appearance", "account_balance_snapshot", "recurring_cashflow", "entity_memo":
		return true
	default:
		return false
	}
}

func entityTopoOrder(entityType string) int {
	switch entityType {
	case "category":
		return 0
	case "account":
		return 1
	case "planning_task":
		return 2
	case "planning_subtask":
		return 3
	default:
		return 4
	}
}

// applyEntitySnapshotTx writes a decrypted or merged snapshot into the corresponding local SQLite
// business tables with full FK & trigger safety, and appends an immutable hash-chained audit record.
// The returned bool reports whether the entity was hydrated into business tables (false when
// entity_type is unknown or a required parent FK dependency has not arrived yet).
// When recordSyncedChangelog is true, it also inserts a changelog row (tagged in
// sync_applied_changelog_seqs so Push never echoes it back) so changelog-derived entity revisions
// remain exact for subsequent local app.App edits.
func applyEntitySnapshotTx(
	ctx context.Context,
	tx *sql.Tx,
	entityType, entityID string,
	localOp string,
	targetRevision int64,
	snapshotJSON []byte,
	extraJSON []byte,
	auditAction string,
	permissionUsed string,
	resourceRefs []string,
	evidenceRefs []string,
	auditIdemKey string,
	deviceActorID string,
	nowStr string,
	recordSyncedChangelog bool,
) (app.AuditEntry, bool, error) {
	if targetRevision <= 0 {
		targetRevision = 1
	}

	if entityType == EntityTypeSyncConflict {
		var conf ConflictRecord
		if err := json.Unmarshal(snapshotJSON, &conf); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode sync_conflict %s: %w", entityID, err)
		}
		if conf.ConflictID == "" {
			conf.ConflictID = entityID
		}
		if err := upsertConflictTx(ctx, tx, conf); err != nil {
			return app.AuditEntry{}, false, err
		}
		return app.AuditEntry{}, true, nil
	}

	beforeRaw, existed, err := loadCurrentEntitySnapshotTx(ctx, tx, entityType, entityID)
	if err != nil {
		return app.AuditEntry{}, false, err
	}
	beforeHash := ""
	if existed {
		beforeHash = app.HashSnapshot(json.RawMessage(beforeRaw))
	}

	if len(resourceRefs) == 0 {
		resourceRefs = []string{entityID}
	}
	if evidenceRefs == nil {
		evidenceRefs = []string{}
	}
	if deviceActorID == "" {
		deviceActorID = "sync-client"
	}

	appendAudit := func(appliedSnap any) (app.AuditEntry, error) {
		afterHash := app.HashSnapshot(appliedSnap)
		var auditWriter app.SQLAuditWriter
		return auditWriter.Append(ctx, tx, app.AuditRecord{
			ActorID:        deviceActorID,
			ActorType:      "system",
			Entrypoint:     "scheduler",
			Action:         auditAction,
			PermissionUsed: permissionUsed,
			ResourceRefs:   resourceRefs,
			EvidenceRefs:   evidenceRefs,
			IdempotencyKey: auditIdemKey,
			BeforeHash:     beforeHash,
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
	}

	var appliedSnapshot any
	var auditEntry app.AuditEntry
	var auditWritten bool
	hydrated := true

	switch entityType {
	case "ledger_entry":
		var snap app.EntrySnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode ledger_entry %s: %w", entityID, err)
		}
		snap.EntryID = entityID
		snap.Revision = int(targetRevision)
		if err := applyLedgerEntryTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "subscription":
		var snap app.SubscriptionSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode subscription %s: %w", entityID, err)
		}
		snap.SubscriptionID = entityID
		snap.Revision = int(targetRevision)
		if err := applySubscriptionTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "goal":
		var snap app.GoalSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode goal %s: %w", entityID, err)
		}
		snap.GoalID = entityID
		snap.Revision = int(targetRevision)
		if err := applyGoalTx(ctx, tx, snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "account":
		var snap app.AccountSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode account %s: %w", entityID, err)
		}
		snap.AccountID = entityID
		snap.Revision = int(targetRevision)
		if err := applyAccountTx(ctx, tx, snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "venture":
		var snap app.VentureSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode venture %s: %w", entityID, err)
		}
		snap.VentureID = entityID
		snap.Revision = int(targetRevision)
		if err := applyVentureTx(ctx, tx, &snap, extraJSON, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "category":
		var snap app.CategorySnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode category %s: %w", entityID, err)
		}
		snap.CategoryID = entityID
		snap.Revision = int(targetRevision)
		if err := applyCategoryTx(ctx, tx, snap); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "classification_rule":
		var snap app.ClassificationRuleSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode classification_rule %s: %w", entityID, err)
		}
		snap.RuleID = entityID
		snap.Revision = int(targetRevision)
		if strings.TrimSpace(snap.CategoryID) != "" {
			var catExists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id = ?)`, snap.CategoryID).Scan(&catExists); err != nil {
				return app.AuditEntry{}, false, err
			}
			if !catExists {
				return app.AuditEntry{}, false, nil
			}
		}
		if err := applyClassificationRuleTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "budget", "category_budget":
		var snap app.BudgetItem
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode budget %s: %w", entityID, err)
		}
		snap.BudgetID = entityID
		if snap.Scope == "category" && strings.TrimSpace(snap.CategoryID) != "" {
			var catExists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id = ?)`, snap.CategoryID).Scan(&catExists); err != nil {
				return app.AuditEntry{}, false, err
			}
			if !catExists {
				return app.AuditEntry{}, false, nil
			}
		}
		if err := applyBudgetTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "planning_task":
		var snap app.PlanningTask
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode planning_task %s: %w", entityID, err)
		}
		snap.TaskID = entityID
		if err := applyPlanningTaskTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "planning_subtask":
		var snap app.PlanningSubtask
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode planning_subtask %s: %w", entityID, err)
		}
		snap.SubtaskID = entityID
		var taskExists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM planning_tasks WHERE task_id = ?)`, snap.TaskID).Scan(&taskExists); err != nil {
			return app.AuditEntry{}, false, err
		}
		if !taskExists {
			return app.AuditEntry{}, false, nil
		}
		if err := applyPlanningSubtaskTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "fx_default_rate":
		var snap model.FXDefaultRate
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode fx_default_rate %s: %w", entityID, err)
		}
		snap.BaseCurrency = entityID
		if snap.QuoteCurrency == "" {
			snap.QuoteCurrency = "CNY"
		}
		if strings.TrimSpace(snap.UpdatedAt) == "" {
			snap.UpdatedAt = nowStr
		}
		saved, err := store.UpsertDefaultFXRateTx(ctx, tx, snap)
		if err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = saved
	case "fx_rate_snapshot":
		var snap model.FXRateSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode fx_rate_snapshot %s: %w", entityID, err)
		}
		snap.SnapshotID = entityID
		if snap.RoundingMode == "" {
			snap.RoundingMode = "half_away_from_zero"
		}
		if strings.TrimSpace(snap.ConfirmedBy) == "" {
			snap.ConfirmedBy = deviceActorID
		}
		if strings.TrimSpace(snap.CreatedAt) == "" {
			snap.CreatedAt = nowStr
		}
		rt, rtErr := parseTimestampFlexible(snap.RateTimestamp)
		if rtErr != nil {
			rt, _ = parseTimestampFlexible(nowStr)
			snap.RateTimestamp = nowStr
		}
		snap.RateTimestampEpochMS = rt.UnixMilli()
		auditEntry, err = appendAudit(snap)
		if err != nil {
			return app.AuditEntry{}, false, err
		}
		auditWritten = true
		snap.AuditID = auditEntry.AuditID
		if err := applyFXRateSnapshotTx(ctx, tx, snap); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "entity_appearance":
		var snap store.EntityAppearance
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode entity_appearance %s: %w", entityID, err)
		}
		if strings.TrimSpace(snap.AppearanceID) == "" {
			snap.AppearanceID = entityID
		}
		if err := applyEntityAppearanceTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "account_balance_snapshot":
		var snap store.BalanceSnapshotRecord
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode account_balance_snapshot %s: %w", entityID, err)
		}
		snap.SnapshotID = entityID
		var acctExists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, snap.AccountID).Scan(&acctExists); err != nil {
			return app.AuditEntry{}, false, err
		}
		if !acctExists {
			return app.AuditEntry{}, false, nil
		}
		if strings.TrimSpace(snap.CreatedAt) == "" {
			snap.CreatedAt = nowStr
		}
		asOfTime, asOfErr := parseTimestampFlexible(snap.AsOf)
		if asOfErr != nil {
			asOfTime, _ = parseTimestampFlexible(nowStr)
			snap.AsOf = nowStr
		}
		snap.AsOfEpochMS = asOfTime.UnixMilli()
		auditEntry, err = appendAudit(snap)
		if err != nil {
			return app.AuditEntry{}, false, err
		}
		auditWritten = true
		snap.AuditID = auditEntry.AuditID
		if err := applyBalanceSnapshotTx(ctx, tx, snap); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "recurring_cashflow":
		var snap store.RecurringCashflowRecord
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode recurring_cashflow %s: %w", entityID, err)
		}
		snap.RecurringID = entityID
		snap.Revision = int(targetRevision)
		if err := applyRecurringCashflowTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	case "entity_memo":
		var snap store.EntityMemo
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("decode entity_memo %s: %w", entityID, err)
		}
		if strings.TrimSpace(snap.MemoID) == "" {
			snap.MemoID = entityID
		}
		if err := applyEntityMemoTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, false, err
		}
		appliedSnapshot = snap
	default:
		// Unknown future entity type: keep snapshot in sync_entity_state with hydrated_at = NULL.
		hydrated = false
		appliedSnapshot = json.RawMessage(snapshotJSON)
	}

	if !auditWritten {
		auditEntry, err = appendAudit(appliedSnapshot)
		if err != nil {
			return app.AuditEntry{}, false, err
		}
	}

	if recordSyncedChangelog {
		chOp := normalizeLocalChangelogOp(localOp, existed)
		payloadBytes, err := json.Marshal(struct {
			After any `json:"after"`
		}{After: appliedSnapshot})
		if err != nil {
			return app.AuditEntry{}, false, err
		}
		changeID := "chg_" + model.NewRequestID()
		res, err := tx.ExecContext(ctx, `
			INSERT INTO changelog(
				change_id, entity_type, entity_id, op, revision, payload_json,
				audit_id, idempotency_key, actor_id, entrypoint, occurred_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduler', ?)`,
			changeID, entityType, entityID, chOp, targetRevision, string(payloadBytes),
			auditEntry.AuditID, auditIdemKey, deviceActorID, nowStr,
		)
		if err != nil {
			return app.AuditEntry{}, false, fmt.Errorf("insert synced changelog: %w", err)
		}
		localSeq, err := res.LastInsertId()
		if err != nil {
			return app.AuditEntry{}, false, err
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO sync_applied_changelog_seqs(local_seq) VALUES(?)`, localSeq); err != nil {
			return app.AuditEntry{}, false, err
		}
	}

	return auditEntry, hydrated, nil
}

func normalizeLocalChangelogOp(op string, existed bool) string {
	switch strings.ToLower(strings.TrimSpace(op)) {
	case "create", "update", "void", "confirm", "status_change":
		return strings.ToLower(strings.TrimSpace(op))
	default:
		if existed {
			return "update"
		}
		return "create"
	}
}

// ---- Per-entity SQLite apply & read helpers ----

func ensureSourceTx(ctx context.Context, tx *sql.Tx, sourceID, nowStr string) error {
	if strings.TrimSpace(sourceID) == "" {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_sources(source_id, name, source_type, last_success_at, coverage_start, coverage_end, status)
		VALUES(?, '同步来源', 'manual', ?, NULL, NULL, 'active')
		ON CONFLICT(source_id) DO NOTHING`, sourceID, nowStr); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO source(source_id, name, source_type, last_success_at, coverage_start, coverage_end, status)
		VALUES(?, '同步来源', 'manual', ?, NULL, NULL, 'active')
		ON CONFLICT(source_id) DO NOTHING`, sourceID, nowStr)
	return err
}

func ensureAccountForFKTx(ctx context.Context, tx *sql.Tx, accountID, currency, sourceID string) error {
	if strings.TrimSpace(accountID) == "" {
		return nil
	}
	if currency == "" {
		currency = "CNY"
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account WHERE account_id = ?)`, accountID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		placeholderName := fmt.Sprintf("同步账户 (%s)", accountID)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO account(account_id, name, account_type, institution, currency, last4, status, source_id, opened_on, closed_on)
			VALUES(?, ?, 'cash', NULL, ?, NULL, 'active', NULL, NULL, NULL)
			ON CONFLICT(account_id) DO NOTHING`, accountID, placeholderName, currency); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id)
		SELECT account_id, name, account_type, institution, currency, status, source_id
		FROM account WHERE account_id = ?
		ON CONFLICT(account_id) DO NOTHING`, accountID)
	return err
}

func ensureCategoryForFKTx(ctx context.Context, tx *sql.Tx, categoryID, direction string) error {
	if strings.TrimSpace(categoryID) == "" {
		return nil
	}
	kind := direction
	if kind == "refund" || (kind != "expense" && kind != "income" && kind != "transfer") {
		kind = "expense"
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id = ?)`, categoryID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO category(category_id, name, kind, is_system, sort_order, status)
			VALUES(?, ?, ?, 0, 999, 'active')
			ON CONFLICT(category_id) DO NOTHING`, categoryID, categoryID, kind); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO ledger_categories(category_id) VALUES(?)`, categoryID)
	return err
}

func applyLedgerEntryTx(ctx context.Context, tx *sql.Tx, snap *app.EntrySnapshot, nowStr string) error {
	if snap.Currency == "" {
		snap.Currency = "CNY"
	}
	if snap.SourceID == "" {
		snap.SourceID = "src_sync_" + snap.BusinessDate
	}
	if err := ensureSourceTx(ctx, tx, snap.SourceID, nowStr); err != nil {
		return fmt.Errorf("ensure entry source: %w", err)
	}
	if err := ensureAccountForFKTx(ctx, tx, snap.AccountID, snap.Currency, snap.SourceID); err != nil {
		return fmt.Errorf("ensure entry account: %w", err)
	}
	if snap.CategoryID != nil && *snap.CategoryID != "" {
		if err := ensureCategoryForFKTx(ctx, tx, *snap.CategoryID, snap.Direction); err != nil {
			return fmt.Errorf("ensure entry category: %w", err)
		}
	}

	occTime, err := parseTimestampFlexible(snap.OccurredAt)
	if err != nil {
		occTime = time.Now().In(model.Shanghai)
		snap.OccurredAt = occTime.Format(time.RFC3339Nano)
	}
	if snap.BusinessDate == "" {
		snap.BusinessDate = occTime.In(model.Shanghai).Format(time.DateOnly)
	}
	epochMS := occTime.UnixMilli()

	// Enforce status invariants matching SQLite CHECK constraints.
	switch snap.Status {
	case "pending":
		if snap.PendingReason == nil || strings.TrimSpace(*snap.PendingReason) == "" {
			r := "missing_evidence"
			snap.PendingReason = &r
		}
		snap.ConfirmedAt = nil
		snap.ExcludedReason = nil
	case "confirmed":
		if snap.ConfirmedAt == nil || strings.TrimSpace(*snap.ConfirmedAt) == "" {
			t := nowStr
			snap.ConfirmedAt = &t
		}
		snap.PendingReason = nil
		snap.ExcludedReason = nil
	case "excluded":
		if snap.ExcludedReason == nil || strings.TrimSpace(*snap.ExcludedReason) == "" {
			r := "user_excluded"
			snap.ExcludedReason = &r
		}
		snap.PendingReason = nil
		snap.ConfirmedAt = nil
	case "voided":
		snap.PendingReason = nil
		if snap.VoidedAt == nil || strings.TrimSpace(*snap.VoidedAt) == "" {
			t := nowStr
			snap.VoidedAt = &t
		}
	default:
		snap.Status = "pending"
		r := "missing_evidence"
		snap.PendingReason = &r
		snap.ConfirmedAt = nil
		snap.ExcludedReason = nil
	}

	if snap.LineageID == "" {
		snap.LineageID = "lin_" + strings.TrimPrefix(snap.EntryID, "led_")
	}
	me := model.LedgerEntry{
		EntryID:           snap.EntryID,
		OccurredAt:        snap.OccurredAt,
		BusinessDate:      snap.BusinessDate,
		AmountMinor:       snap.AmountMinor,
		Currency:          snap.Currency,
		Direction:         snap.Direction,
		AccountID:         snap.AccountID,
		CategoryID:        snap.CategoryID,
		MerchantName:      snap.MerchantName,
		Note:              snap.Note,
		Status:            snap.Status,
		PendingReason:     snap.PendingReason,
		ConfirmedAt:       snap.ConfirmedAt,
		ExcludedReason:    snap.ExcludedReason,
		LineageID:         snap.LineageID,
		ExternalRef:       snap.ExternalRef,
		SourceID:          snap.SourceID,
		OccurredAtEpochMS: epochMS,
	}
	if snap.DedupeKey == "" {
		snap.DedupeKey = store.DedupeKey(snap.SourceID, me)
	}
	me.DedupeKey = snap.DedupeKey
	matchFP := store.MatchFingerprint(me)

	// Ensure immutable lineage_records row exists.
	var linExists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM lineage_records WHERE lineage_id = ?)`, snap.LineageID).Scan(&linExists); err != nil {
		return err
	}
	if !linExists {
		rawSnap, _ := json.Marshal(snap)
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO lineage_records(lineage_id, source_id, content_hash, locator, raw_label, imported_at, raw_row)
			VALUES(?, ?, ?, ?, ?, ?, ?)`,
			snap.LineageID, snap.SourceID, app.HashSnapshot(snap), snap.EntryID, nullableString(snap.MerchantName), nowStr, string(rawSnap),
		); err != nil {
			return fmt.Errorf("insert synced lineage: %w", err)
		}
	}

	sourceRefs := snap.SourceRefs
	if len(sourceRefs) == 0 {
		sourceRefs = []string{snap.SourceID}
	}
	refsJSON, _ := json.Marshal(sourceRefs)
	updatedAt := nowStr
	if snap.UpdatedAt != nil && strings.TrimSpace(*snap.UpdatedAt) != "" {
		updatedAt = *snap.UpdatedAt
	}

	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, snap.EntryID).Scan(&exists); err != nil {
		return err
	}

	if !exists {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_entries(
				entry_id, occurred_at, business_date, amount_minor, currency, direction,
				account_id, category_id, merchant_name, note, status, pending_reason,
				confirmed_at, excluded_reason, dedupe_key, import_batch_id, lineage_id,
				external_ref, source_id, match_fingerprint, occurred_at_epoch_ms
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
			snap.EntryID, snap.OccurredAt, snap.BusinessDate, snap.AmountMinor, snap.Currency, snap.Direction,
			snap.AccountID, nullableString(snap.CategoryID), nullableString(snap.MerchantName), nullableString(snap.Note),
			snap.Status, nullableString(snap.PendingReason), nullableString(snap.ConfirmedAt), nullableString(snap.ExcludedReason),
			snap.DedupeKey, snap.LineageID, nullableString(snap.ExternalRef), snap.SourceID, matchFP, epochMS,
		); err != nil {
			return fmt.Errorf("insert synced ledger_entry: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, voided_at, void_reason, updated_at)
			VALUES(?, ?, ?, ?, ?, ?)`,
			snap.EntryID, snap.Revision, string(refsJSON), nullableString(snap.VoidedAt), nullableString(snap.VoidReason), updatedAt,
		); err != nil {
			return fmt.Errorf("insert synced ledger_entry_metadata: %w", err)
		}
		if snap.Status == "pending" && snap.PendingReason != nil {
			if _, err := tx.ExecContext(ctx, `
				INSERT OR IGNORE INTO review_queue(review_id, draft_id, import_job_id, pending_reason, status, evidence_refs, revision, created_at, updated_at)
				VALUES(?, ?, NULL, ?, 'pending', json_array(?), ?, ?, ?)`,
				"review_"+snap.EntryID, snap.EntryID, *snap.PendingReason, snap.LineageID, snap.Revision, nowStr, updatedAt,
			); err != nil {
				return fmt.Errorf("insert synced review_queue: %w", err)
			}
		}
		return nil
	}

	// Update metadata FIRST so voided_at is present before status='voided' trigger fires.
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, voided_at, void_reason, updated_at)
		VALUES(?, ?, ?, ?, ?, ?)
		ON CONFLICT(entry_id) DO UPDATE SET
			revision = excluded.revision,
			source_refs = excluded.source_refs,
			voided_at = excluded.voided_at,
			void_reason = excluded.void_reason,
			updated_at = excluded.updated_at`,
		snap.EntryID, snap.Revision, string(refsJSON), nullableString(snap.VoidedAt), nullableString(snap.VoidReason), updatedAt,
	); err != nil {
		return fmt.Errorf("update synced ledger_entry_metadata: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE ledger_entries
		SET occurred_at = ?, business_date = ?, amount_minor = ?, currency = ?, direction = ?,
		    account_id = ?, category_id = ?, merchant_name = ?, note = ?, status = ?,
		    pending_reason = ?, confirmed_at = ?, excluded_reason = ?, dedupe_key = ?,
		    external_ref = ?, match_fingerprint = ?, occurred_at_epoch_ms = ?
		WHERE entry_id = ?`,
		snap.OccurredAt, snap.BusinessDate, snap.AmountMinor, snap.Currency, snap.Direction,
		snap.AccountID, nullableString(snap.CategoryID), nullableString(snap.MerchantName), nullableString(snap.Note),
		snap.Status, nullableString(snap.PendingReason), nullableString(snap.ConfirmedAt), nullableString(snap.ExcludedReason),
		snap.DedupeKey, nullableString(snap.ExternalRef), matchFP, epochMS, snap.EntryID,
	); err != nil {
		return fmt.Errorf("update synced ledger_entry: %w", err)
	}

	// Keep review_queue consistent with entry status.
	switch snap.Status {
	case "confirmed":
		_, err = tx.ExecContext(ctx, `UPDATE review_queue SET status = 'confirmed', revision = ?, updated_at = ? WHERE draft_id = ? AND status IN ('pending','approved')`, snap.Revision, updatedAt, snap.EntryID)
	case "voided", "excluded":
		_, err = tx.ExecContext(ctx, `UPDATE review_queue SET status = 'rejected', revision = ?, updated_at = ? WHERE draft_id = ? AND status IN ('pending','approved')`, snap.Revision, updatedAt, snap.EntryID)
	case "pending":
		_, err = tx.ExecContext(ctx, `UPDATE review_queue SET revision = ?, updated_at = ? WHERE draft_id = ? AND status IN ('pending','approved')`, snap.Revision, updatedAt, snap.EntryID)
	}
	return err
}

func applySubscriptionTx(ctx context.Context, tx *sql.Tx, snap *app.SubscriptionSnapshot, nowStr string) error {
	if snap.SourceID == "" {
		snap.SourceID = "src_manual_subscriptions"
	}
	if err := ensureSourceTx(ctx, tx, snap.SourceID, nowStr); err != nil {
		return err
	}
	if snap.AccountID != nil && *snap.AccountID != "" {
		if err := ensureAccountForFKTx(ctx, tx, *snap.AccountID, snap.Currency, snap.SourceID); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO subscriptions(
			subscription_id, account_id, source_id, merchant_name, plan_name,
			price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(subscription_id) DO UPDATE SET
			account_id = excluded.account_id,
			source_id = excluded.source_id,
			merchant_name = excluded.merchant_name,
			plan_name = excluded.plan_name,
			price_minor = excluded.price_minor,
			currency = excluded.currency,
			billing_period = excluded.billing_period,
			next_renewal_at = excluded.next_renewal_at,
			lifecycle_status = excluded.lifecycle_status,
			revision = excluded.revision`,
		snap.SubscriptionID, nullableString(snap.AccountID), snap.SourceID, snap.MerchantName, nullableString(snap.PlanName),
		nullableInt64Ptr(snap.PriceMinor), snap.Currency, snap.BillingPeriod, nullableString(snap.NextRenewalAt),
		snap.LifecycleStatus, snap.Revision,
	)
	return err
}

func applyGoalTx(ctx context.Context, tx *sql.Tx, snap app.GoalSnapshot, nowStr string) error {
	if snap.SourceID != nil && *snap.SourceID != "" {
		if err := ensureSourceTx(ctx, tx, *snap.SourceID, nowStr); err != nil {
			return err
		}
	}
	// Avoid UNIQUE collision on goals_active_priority when two devices concurrently created
	// distinct goals with the same auto-assigned priority_rank.
	if snap.Status == "active" || snap.Status == "overdue" {
		var clashID string
		err := tx.QueryRowContext(ctx, `
			SELECT goal_id FROM goals
			WHERE status IN ('active','overdue') AND priority_rank = ? AND goal_id <> ?
			LIMIT 1`, snap.PriorityRank, snap.GoalID).Scan(&clashID)
		if err == nil && clashID != "" {
			var nextRank int
			if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(priority_rank), 0) + 1 FROM goals`).Scan(&nextRank); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE goals SET priority_rank = ? WHERE goal_id = ?`, nextRank, clashID); err != nil {
				return err
			}
		}
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO goals(
			goal_id, name, currency, target_date, funds_needed_by, funds_needed_reason,
			target_amount_minor, priority_rank, status, source_id
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(goal_id) DO UPDATE SET
			name = excluded.name,
			currency = excluded.currency,
			target_date = excluded.target_date,
			funds_needed_by = excluded.funds_needed_by,
			funds_needed_reason = excluded.funds_needed_reason,
			target_amount_minor = excluded.target_amount_minor,
			priority_rank = excluded.priority_rank,
			status = excluded.status,
			source_id = excluded.source_id`,
		snap.GoalID, snap.Name, snap.Currency, snap.TargetDate, snap.FundsNeededBy, nullableString(snap.FundsNeededReason),
		nullableInt64Ptr(snap.TargetAmountMinor), snap.PriorityRank, snap.Status, nullableString(snap.SourceID),
	)
	return err
}

func applyAccountTx(ctx context.Context, tx *sql.Tx, snap app.AccountSnapshot, nowStr string) error {
	if snap.SourceID != nil && *snap.SourceID != "" {
		if err := ensureSourceTx(ctx, tx, *snap.SourceID, nowStr); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO account(
			account_id, name, account_type, institution, currency, last4, status, source_id, opened_on, closed_on
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(account_id) DO UPDATE SET
			name = excluded.name,
			account_type = excluded.account_type,
			institution = excluded.institution,
			currency = excluded.currency,
			last4 = excluded.last4,
			status = excluded.status,
			source_id = excluded.source_id,
			opened_on = excluded.opened_on,
			closed_on = excluded.closed_on`,
		snap.AccountID, snap.Name, snap.AccountType, nullableString(snap.Institution), snap.Currency,
		nullableString(snap.Last4), snap.Status, nullableString(snap.SourceID), nullableString(snap.OpenedOn), nullableString(snap.ClosedOn),
	); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(account_id) DO UPDATE SET
			name = excluded.name,
			account_type = excluded.account_type,
			institution = excluded.institution,
			currency = excluded.currency,
			status = excluded.status,
			source_id = excluded.source_id`,
		snap.AccountID, snap.Name, snap.AccountType, nullableString(snap.Institution),
		snap.Currency, snap.Status, nullableString(snap.SourceID),
	)
	return err
}

func applyVentureTx(ctx context.Context, tx *sql.Tx, snap *app.VentureSnapshot, extraJSON []byte, nowStr string) error {
	createdAt := snap.CreatedAt
	if strings.TrimSpace(createdAt) == "" {
		createdAt = nowStr
		snap.CreatedAt = createdAt
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO venture(
			venture_id, name, kind, started_on, ended_on, status, revenue_target_minor, notes, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(venture_id) DO UPDATE SET
			name = excluded.name,
			kind = excluded.kind,
			started_on = excluded.started_on,
			ended_on = excluded.ended_on,
			status = excluded.status,
			revenue_target_minor = excluded.revenue_target_minor,
			notes = excluded.notes`,
		snap.VentureID, snap.Name, snap.Kind, snap.StartedOn, nullableString(snap.EndedOn),
		snap.Status, nullableInt64Ptr(snap.RevenueTargetMinor), nullableString(snap.Notes), createdAt,
	); err != nil {
		return err
	}
	if len(extraJSON) > 0 && string(extraJSON) != "null" {
		var extra ventureLinkExtra
		if err := json.Unmarshal(extraJSON, &extra); err == nil {
			switch extra.Intent {
			case "link":
				if extra.AfterLink != nil {
					l := extra.AfterLink
					if _, err := tx.ExecContext(ctx, `
						INSERT INTO venture_link(link_id, venture_id, subject_kind, subject_id, role, share_bp, attribution, note)
						VALUES(?, ?, ?, ?, ?, ?, ?, ?)
						ON CONFLICT(venture_id, subject_kind, subject_id) DO UPDATE SET
							role = excluded.role,
							share_bp = excluded.share_bp,
							attribution = excluded.attribution,
							note = excluded.note`,
						l.LinkID, l.VentureID, l.SubjectKind, l.SubjectID, l.Role, l.ShareBp, l.Attribution, nullableString(l.Note),
					); err != nil {
						return err
					}
				}
			case "unlink":
				if extra.BeforeLink != nil {
					l := extra.BeforeLink
					if _, err := tx.ExecContext(ctx, `
						DELETE FROM venture_link WHERE venture_id = ? AND subject_kind = ? AND subject_id = ?`,
						l.VentureID, l.SubjectKind, l.SubjectID,
					); err != nil {
						return err
					}
				}
			}
		}
	}
	return nil
}

func applyCategoryTx(ctx context.Context, tx *sql.Tx, snap app.CategorySnapshot) error {
	isSys := 0
	if snap.IsSystem {
		isSys = 1
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO category(category_id, name, kind, is_system, sort_order, status)
		VALUES(?, ?, ?, ?, ?, ?)
		ON CONFLICT(category_id) DO UPDATE SET
			name = excluded.name,
			kind = excluded.kind,
			sort_order = excluded.sort_order,
			status = excluded.status`,
		snap.CategoryID, snap.Name, snap.Kind, isSys, snap.SortOrder, snap.Status,
	); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO ledger_categories(category_id) VALUES(?)`, snap.CategoryID)
	return err
}

func upsertConflictTx(ctx context.Context, tx *sql.Tx, conf ConflictRecord) error {
	fieldsJSON, err := json.Marshal(conf.ConflictingFields)
	if err != nil {
		return err
	}
	localJSON := normalizeRawJSON(conf.LocalSnapshot)
	remoteJSON := normalizeRawJSON(conf.RemoteSnapshot)
	mergedJSON := normalizeRawJSON(conf.MergedSnapshot)
	if conf.Resolution == "" {
		conf.Resolution = "lww"
	}
	if conf.Status == "" {
		conf.Status = "recorded"
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO sync_conflicts(
			conflict_id, entity_type, entity_id, base_revision, server_revision, resolved_revision,
			local_device_id, remote_device_id, winner_device_id, conflicting_fields_json,
			local_snapshot_json, remote_snapshot_json, merged_snapshot_json,
			audit_id, resolution, status, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(conflict_id) DO NOTHING`,
		conf.ConflictID, conf.EntityType, conf.EntityID, conf.BaseRevision, conf.ServerRevision, conf.ResolvedRevision,
		conf.LocalDeviceID, conf.RemoteDeviceID, conf.WinnerDeviceID, string(fieldsJSON),
		localJSON, remoteJSON, mergedJSON,
		conf.AuditID, conf.Resolution, conf.Status, conf.CreatedAt,
	)
	return err
}

func normalizeRawJSON(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || !json.Valid([]byte(s)) {
		return "{}"
	}
	return s
}

// ---- Read-only entity snapshot loaders inside syncclient (without modifying internal/app) ----

func loadEntrySnapshotTx(ctx context.Context, tx *sql.Tx, entryID string) (app.EntrySnapshot, bool, error) {
	var s app.EntrySnapshot
	var cat, merchant, note, pendingReason, confirmedAt, excludedReason, importBatch, externalRef sql.NullString
	var voidedAt, voidReason, updatedAt sql.NullString
	var refsRaw string
	err := tx.QueryRowContext(ctx, `
		SELECT e.entry_id, e.occurred_at, e.business_date, e.amount_minor, e.currency, e.direction,
		       e.account_id, e.category_id, e.merchant_name, e.note, e.status,
		       e.pending_reason, e.confirmed_at, e.excluded_reason,
		       e.dedupe_key, e.import_batch_id, e.lineage_id, e.external_ref, e.source_id,
		       m.revision, m.source_refs, m.voided_at, m.void_reason, m.updated_at
		FROM ledger_entries e
		JOIN ledger_entry_metadata m USING(entry_id)
		WHERE e.entry_id = ?`, entryID,
	).Scan(
		&s.EntryID, &s.OccurredAt, &s.BusinessDate, &s.AmountMinor, &s.Currency, &s.Direction,
		&s.AccountID, &cat, &merchant, &note, &s.Status,
		&pendingReason, &confirmedAt, &excludedReason,
		&s.DedupeKey, &importBatch, &s.LineageID, &externalRef, &s.SourceID,
		&s.Revision, &refsRaw, &voidedAt, &voidReason, &updatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return app.EntrySnapshot{}, false, nil
	}
	if err != nil {
		return app.EntrySnapshot{}, false, err
	}
	s.CategoryID = fromNullStr(cat)
	s.MerchantName = fromNullStr(merchant)
	s.Note = fromNullStr(note)
	s.PendingReason = fromNullStr(pendingReason)
	s.ConfirmedAt = fromNullStr(confirmedAt)
	s.ExcludedReason = fromNullStr(excludedReason)
	s.ImportBatchID = fromNullStr(importBatch)
	s.ExternalRef = fromNullStr(externalRef)
	s.VoidedAt = fromNullStr(voidedAt)
	s.VoidReason = fromNullStr(voidReason)
	s.UpdatedAt = fromNullStr(updatedAt)
	_ = json.Unmarshal([]byte(refsRaw), &s.SourceRefs)
	if s.SourceRefs == nil {
		s.SourceRefs = []string{}
	}
	return s, true, nil
}

func loadSubscriptionSnapshotTx(ctx context.Context, tx *sql.Tx, subID string) (app.SubscriptionSnapshot, bool, error) {
	var s app.SubscriptionSnapshot
	var acct, plan, renewal sql.NullString
	var price sql.NullInt64
	err := tx.QueryRowContext(ctx, `
		SELECT subscription_id, account_id, source_id, merchant_name, plan_name,
		       price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision
		FROM subscriptions WHERE subscription_id = ?`, subID,
	).Scan(&s.SubscriptionID, &acct, &s.SourceID, &s.MerchantName, &plan, &price, &s.Currency, &s.BillingPeriod, &renewal, &s.LifecycleStatus, &s.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		return app.SubscriptionSnapshot{}, false, nil
	}
	if err != nil {
		return app.SubscriptionSnapshot{}, false, err
	}
	s.AccountID = fromNullStr(acct)
	s.PlanName = fromNullStr(plan)
	s.PriceMinor = fromNullInt64(price)
	s.NextRenewalAt = fromNullStr(renewal)
	return s, true, nil
}

func loadGoalSnapshotTx(ctx context.Context, tx *sql.Tx, goalID string) (app.GoalSnapshot, bool, error) {
	var g app.GoalSnapshot
	var reason, src sql.NullString
	var targetAmt sql.NullInt64
	err := tx.QueryRowContext(ctx, `
		SELECT goal_id, name, currency, target_date, funds_needed_by, funds_needed_reason,
		       target_amount_minor, priority_rank, status, source_id
		FROM goals WHERE goal_id = ?`, goalID,
	).Scan(&g.GoalID, &g.Name, &g.Currency, &g.TargetDate, &g.FundsNeededBy, &reason, &targetAmt, &g.PriorityRank, &g.Status, &src)
	if errors.Is(err, sql.ErrNoRows) {
		return app.GoalSnapshot{}, false, nil
	}
	if err != nil {
		return app.GoalSnapshot{}, false, err
	}
	g.FundsNeededReason = fromNullStr(reason)
	g.TargetAmountMinor = fromNullInt64(targetAmt)
	g.SourceID = fromNullStr(src)
	g.Revision = latestChangelogRevTx(ctx, tx, "goal", goalID)
	return g, true, nil
}

func loadAccountSnapshotTx(ctx context.Context, tx *sql.Tx, accountID string) (app.AccountSnapshot, bool, error) {
	var a app.AccountSnapshot
	var inst, last4, src, opened, closed sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT account_id, name, account_type, institution, currency, last4, status, source_id, opened_on, closed_on
		FROM account WHERE account_id = ?`, accountID,
	).Scan(&a.AccountID, &a.Name, &a.AccountType, &inst, &a.Currency, &last4, &a.Status, &src, &opened, &closed)
	if errors.Is(err, sql.ErrNoRows) {
		return app.AccountSnapshot{}, false, nil
	}
	if err != nil {
		return app.AccountSnapshot{}, false, err
	}
	a.Institution = fromNullStr(inst)
	a.Last4 = fromNullStr(last4)
	a.SourceID = fromNullStr(src)
	a.OpenedOn = fromNullStr(opened)
	a.ClosedOn = fromNullStr(closed)
	a.Revision = latestChangelogRevTx(ctx, tx, "account", accountID)
	return a, true, nil
}

func loadVentureSnapshotTx(ctx context.Context, tx *sql.Tx, ventureID string) (app.VentureSnapshot, bool, error) {
	var v app.VentureSnapshot
	var endedOn, notes sql.NullString
	var revTarget sql.NullInt64
	err := tx.QueryRowContext(ctx, `
		SELECT venture_id, name, kind, started_on, ended_on, status, revenue_target_minor, notes, created_at
		FROM venture WHERE venture_id = ?`, ventureID,
	).Scan(&v.VentureID, &v.Name, &v.Kind, &v.StartedOn, &endedOn, &v.Status, &revTarget, &notes, &v.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return app.VentureSnapshot{}, false, nil
	}
	if err != nil {
		return app.VentureSnapshot{}, false, err
	}
	v.EndedOn = fromNullStr(endedOn)
	v.RevenueTargetMinor = fromNullInt64(revTarget)
	v.Notes = fromNullStr(notes)
	v.Revision = latestChangelogRevTx(ctx, tx, "venture", ventureID)
	return v, true, nil
}

func loadCategorySnapshotTx(ctx context.Context, tx *sql.Tx, categoryID string) (app.CategorySnapshot, bool, error) {
	var c app.CategorySnapshot
	var isSys int
	err := tx.QueryRowContext(ctx, `
		SELECT category_id, name, kind, is_system, sort_order, status
		FROM category WHERE category_id = ?`, categoryID,
	).Scan(&c.CategoryID, &c.Name, &c.Kind, &isSys, &c.SortOrder, &c.Status)
	if errors.Is(err, sql.ErrNoRows) {
		return app.CategorySnapshot{}, false, nil
	}
	if err != nil {
		return app.CategorySnapshot{}, false, err
	}
	c.IsSystem = isSys != 0
	c.Revision = latestChangelogRevTx(ctx, tx, "category", categoryID)
	return c, true, nil
}

func latestChangelogRevTx(ctx context.Context, tx *sql.Tx, entityType, entityID string) int {
	var rev int
	err := tx.QueryRowContext(ctx, `
		SELECT revision FROM changelog
		WHERE entity_type = ? AND entity_id = ?
		ORDER BY seq DESC LIMIT 1`, entityType, entityID).Scan(&rev)
	if err != nil || rev <= 0 {
		return 1
	}
	return rev
}

func nullableString(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func nullableInt64Ptr(p *int64) any {
	if p == nil {
		return nil
	}
	return *p
}

func fromNullStr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	v := ns.String
	return &v
}

func fromNullInt64(ni sql.NullInt64) *int64 {
	if !ni.Valid {
		return nil
	}
	v := ni.Int64
	return &v
}

// ---- Batch 1 Entity Apply & Read Helpers + Deferred Rehydration ----

func boolIntVal(b bool) int {
	if b {
		return 1
	}
	return 0
}

func applyClassificationRuleTx(ctx context.Context, tx *sql.Tx, snap *app.ClassificationRuleSnapshot, nowStr string) error {
	if strings.TrimSpace(snap.CreatedBy) == "" {
		snap.CreatedBy = "user"
	}
	if strings.TrimSpace(snap.CreatedAt) == "" {
		snap.CreatedAt = nowStr
	}
	if strings.TrimSpace(snap.UpdatedAt) == "" {
		snap.UpdatedAt = nowStr
	}
	if snap.Revision <= 0 {
		snap.Revision = 1
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO classification_rule(
			rule_id, matcher_type, matcher_value, category_id, priority, enabled,
			confirmed_count, created_by, revision, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(rule_id) DO UPDATE SET
			matcher_type = excluded.matcher_type,
			matcher_value = excluded.matcher_value,
			category_id = excluded.category_id,
			priority = excluded.priority,
			enabled = excluded.enabled,
			confirmed_count = excluded.confirmed_count,
			created_by = excluded.created_by,
			revision = excluded.revision,
			updated_at = excluded.updated_at`,
		snap.RuleID, snap.MatcherType, snap.MatcherValue, snap.CategoryID, snap.Priority,
		boolIntVal(snap.Enabled), snap.ConfirmedCount, snap.CreatedBy, snap.Revision,
		snap.CreatedAt, snap.UpdatedAt,
	)
	return err
}

func applyBudgetTx(ctx context.Context, tx *sql.Tx, snap *app.BudgetItem, nowStr string) error {
	if snap.WarnPct <= 0 || snap.WarnPct > 100 {
		snap.WarnPct = 80
	}
	if strings.TrimSpace(snap.Month) == "" {
		snap.Month = "default"
	}
	if strings.TrimSpace(snap.UpdatedAt) == "" {
		snap.UpdatedAt = nowStr
	}
	var existingID string
	err := tx.QueryRowContext(ctx, `
		SELECT budget_id FROM category_budgets
		WHERE scope = ? AND category_id = ? AND month = ?`,
		snap.Scope, snap.CategoryID, snap.Month,
	).Scan(&existingID)
	switch {
	case err == nil:
		_, err = tx.ExecContext(ctx, `
			UPDATE category_budgets
			SET budget_id = ?, limit_minor = ?, warn_pct = ?, enabled = ?, updated_at = ?
			WHERE scope = ? AND category_id = ? AND month = ?`,
			snap.BudgetID, snap.LimitMinor, snap.WarnPct, boolIntVal(snap.Enabled), snap.UpdatedAt,
			snap.Scope, snap.CategoryID, snap.Month,
		)
		return err
	case errors.Is(err, sql.ErrNoRows):
		_, err = tx.ExecContext(ctx, `
			INSERT INTO category_budgets(
				budget_id, scope, category_id, month, limit_minor, warn_pct, enabled, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(budget_id) DO UPDATE SET
				scope = excluded.scope,
				category_id = excluded.category_id,
				month = excluded.month,
				limit_minor = excluded.limit_minor,
				warn_pct = excluded.warn_pct,
				enabled = excluded.enabled,
				updated_at = excluded.updated_at`,
			snap.BudgetID, snap.Scope, snap.CategoryID, snap.Month, snap.LimitMinor,
			snap.WarnPct, boolIntVal(snap.Enabled), snap.UpdatedAt,
		)
		return err
	default:
		return err
	}
}

func applyPlanningTaskTx(ctx context.Context, tx *sql.Tx, snap *app.PlanningTask, nowStr string) error {
	if strings.TrimSpace(snap.Priority) == "" {
		snap.Priority = "normal"
	}
	if strings.TrimSpace(snap.Status) == "" {
		snap.Status = "active"
	}
	if strings.TrimSpace(snap.CreatedAt) == "" {
		snap.CreatedAt = nowStr
	}
	if strings.TrimSpace(snap.UpdatedAt) == "" {
		snap.UpdatedAt = nowStr
	}
	if snap.Done && (snap.CompletedAt == nil || strings.TrimSpace(*snap.CompletedAt) == "") {
		t := snap.UpdatedAt
		snap.CompletedAt = &t
	} else if !snap.Done {
		snap.CompletedAt = nil
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO planning_tasks(
			task_id, subject_kind, subject_id, title, notes, due_date, priority,
			starred, done, completed_at, target_amount_minor, status, sort_order,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(task_id) DO UPDATE SET
			subject_kind = excluded.subject_kind,
			subject_id = excluded.subject_id,
			title = excluded.title,
			notes = excluded.notes,
			due_date = excluded.due_date,
			priority = excluded.priority,
			starred = excluded.starred,
			done = excluded.done,
			completed_at = excluded.completed_at,
			target_amount_minor = excluded.target_amount_minor,
			status = excluded.status,
			sort_order = excluded.sort_order,
			updated_at = excluded.updated_at`,
		snap.TaskID, snap.SubjectKind, snap.SubjectID, snap.Title, snap.Notes,
		nullableString(snap.DueDate), snap.Priority, boolIntVal(snap.Starred), boolIntVal(snap.Done),
		nullableString(snap.CompletedAt), nullableInt64Ptr(snap.TargetAmountMinor),
		snap.Status, snap.SortOrder, snap.CreatedAt, snap.UpdatedAt,
	)
	return err
}

func applyPlanningSubtaskTx(ctx context.Context, tx *sql.Tx, snap *app.PlanningSubtask, nowStr string) error {
	if strings.TrimSpace(snap.Status) == "" {
		snap.Status = "active"
	}
	if strings.TrimSpace(snap.CreatedAt) == "" {
		snap.CreatedAt = nowStr
	}
	if strings.TrimSpace(snap.UpdatedAt) == "" {
		snap.UpdatedAt = nowStr
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO planning_subtasks(
			subtask_id, task_id, title, done, status, sort_order, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(subtask_id) DO UPDATE SET
			task_id = excluded.task_id,
			title = excluded.title,
			done = excluded.done,
			status = excluded.status,
			sort_order = excluded.sort_order,
			updated_at = excluded.updated_at`,
		snap.SubtaskID, snap.TaskID, snap.Title, boolIntVal(snap.Done), snap.Status,
		snap.SortOrder, snap.CreatedAt, snap.UpdatedAt,
	)
	return err
}

func applyFXRateSnapshotTx(ctx context.Context, tx *sql.Tx, snap model.FXRateSnapshot) error {
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM fx_rate_snapshot WHERE snapshot_id = ?)`, snap.SnapshotID).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return nil
	}
	return store.InsertFXSnapshotTx(ctx, tx, snap)
}

func applyEntityAppearanceTx(ctx context.Context, tx *sql.Tx, snap *store.EntityAppearance, nowStr string) error {
	mode := strings.ToLower(strings.TrimSpace(snap.IconMode))
	if mode == "" {
		mode = "auto"
	}
	snap.IconMode = mode
	if mode == "auto" || mode == "none" {
		snap.IconValue = ""
	}
	if strings.TrimSpace(snap.UpdatedAt) == "" {
		snap.UpdatedAt = nowStr
	}
	var existingID string
	err := tx.QueryRowContext(ctx, `
		SELECT appearance_id FROM entity_appearance
		WHERE entity_type = ? AND entity_id = ?`,
		snap.EntityType, snap.EntityID,
	).Scan(&existingID)
	switch {
	case err == nil:
		_, err = tx.ExecContext(ctx, `
			UPDATE entity_appearance
			SET appearance_id = ?, icon_mode = ?, icon_value = ?, card_style = ?, updated_at = ?
			WHERE entity_type = ? AND entity_id = ?`,
			snap.AppearanceID, snap.IconMode, snap.IconValue, snap.CardStyle, snap.UpdatedAt,
			snap.EntityType, snap.EntityID,
		)
		return err
	case errors.Is(err, sql.ErrNoRows):
		_, err = tx.ExecContext(ctx, `
			INSERT INTO entity_appearance(
				appearance_id, entity_type, entity_id, icon_mode, icon_value, card_style, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(appearance_id) DO UPDATE SET
				entity_type = excluded.entity_type,
				entity_id = excluded.entity_id,
				icon_mode = excluded.icon_mode,
				icon_value = excluded.icon_value,
				card_style = excluded.card_style,
				updated_at = excluded.updated_at`,
			snap.AppearanceID, snap.EntityType, snap.EntityID, snap.IconMode, snap.IconValue, snap.CardStyle, snap.UpdatedAt,
		)
		return err
	default:
		return err
	}
}

func applyBalanceSnapshotTx(ctx context.Context, tx *sql.Tx, snap store.BalanceSnapshotRecord) error {
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account_balance_snapshot WHERE snapshot_id = ?)`, snap.SnapshotID).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return nil
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO account_balance_snapshot(
			snapshot_id, account_id, as_of, as_of_epoch_ms, balance_minor,
			currency, source_ref, stale_after_seconds, audit_id, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		snap.SnapshotID, snap.AccountID, snap.AsOf, snap.AsOfEpochMS, snap.BalanceMinor,
		snap.Currency, snap.SourceRef, snap.StaleAfterSeconds, snap.AuditID, snap.CreatedAt,
	)
	return err
}

func applyRecurringCashflowTx(ctx context.Context, tx *sql.Tx, snap *store.RecurringCashflowRecord, nowStr string) error {
	if snap.Revision <= 0 {
		snap.Revision = 1
	}
	if strings.TrimSpace(snap.CreatedAt) == "" {
		snap.CreatedAt = nowStr
	}
	if strings.TrimSpace(snap.UpdatedAt) == "" {
		snap.UpdatedAt = nowStr
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO recurring_cashflow(
			recurring_id, kind, label, amount_minor, currency, cadence,
			anchor_date, end_date, status, source_ref, revision, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(recurring_id) DO UPDATE SET
			kind = excluded.kind,
			label = excluded.label,
			amount_minor = excluded.amount_minor,
			currency = excluded.currency,
			cadence = excluded.cadence,
			anchor_date = excluded.anchor_date,
			end_date = excluded.end_date,
			status = excluded.status,
			source_ref = excluded.source_ref,
			revision = excluded.revision,
			updated_at = excluded.updated_at`,
		snap.RecurringID, snap.Kind, snap.Label, snap.AmountMinor, snap.Currency, snap.Cadence,
		snap.AnchorDate, nullableString(snap.EndDate), snap.Status, nullableString(snap.SourceRef),
		snap.Revision, snap.CreatedAt, snap.UpdatedAt,
	)
	return err
}

func applyEntityMemoTx(ctx context.Context, tx *sql.Tx, snap *store.EntityMemo, nowStr string) error {
	if snap.Tags == nil {
		snap.Tags = []string{}
	}
	tagsBytes, err := json.Marshal(snap.Tags)
	if err != nil {
		return err
	}
	if strings.TrimSpace(snap.UpdatedAt) == "" {
		snap.UpdatedAt = nowStr
	}
	var existingID string
	err = tx.QueryRowContext(ctx, `
		SELECT memo_id FROM entity_memo
		WHERE entity_type = ? AND entity_id = ?`,
		snap.EntityType, snap.EntityID,
	).Scan(&existingID)
	switch {
	case err == nil:
		_, err = tx.ExecContext(ctx, `
			UPDATE entity_memo
			SET memo_id = ?, tags_json = ?, order_no = ?, warranty_until = ?,
			    companion = ?, location = ?, external_url = ?, vision_story = ?,
			    memo_markdown = ?, updated_at = ?
			WHERE entity_type = ? AND entity_id = ?`,
			snap.MemoID, string(tagsBytes), snap.OrderNo, nullableString(snap.WarrantyUntil),
			snap.Companion, snap.Location, snap.ExternalURL, snap.VisionStory,
			snap.MemoMarkdown, snap.UpdatedAt,
			snap.EntityType, snap.EntityID,
		)
		return err
	case errors.Is(err, sql.ErrNoRows):
		_, err = tx.ExecContext(ctx, `
			INSERT INTO entity_memo(
				memo_id, entity_type, entity_id, tags_json, order_no, warranty_until,
				companion, location, external_url, vision_story, memo_markdown, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(memo_id) DO UPDATE SET
				entity_type = excluded.entity_type,
				entity_id = excluded.entity_id,
				tags_json = excluded.tags_json,
				order_no = excluded.order_no,
				warranty_until = excluded.warranty_until,
				companion = excluded.companion,
				location = excluded.location,
				external_url = excluded.external_url,
				vision_story = excluded.vision_story,
				memo_markdown = excluded.memo_markdown,
				updated_at = excluded.updated_at`,
			snap.MemoID, snap.EntityType, snap.EntityID, string(tagsBytes), snap.OrderNo,
			nullableString(snap.WarrantyUntil), snap.Companion, snap.Location, snap.ExternalURL,
			snap.VisionStory, snap.MemoMarkdown, snap.UpdatedAt,
		)
		return err
	default:
		return err
	}
}

type naturalKeyConflict struct {
	EntityID     string
	SnapshotJSON []byte
	UpdatedAt    string
	UnpushedSeqs []int64
}

func findNaturalKeyConflictTx(ctx context.Context, tx *sql.Tx, entityType, remoteEntityID string, remoteSnapshotJSON []byte, lastPushedSeq int64) (*naturalKeyConflict, error) {
	var natID string
	var natSnapJSON []byte
	var natUpdatedAt string

	switch entityType {
	case "entity_appearance":
		var snap store.EntityAppearance
		if err := json.Unmarshal(remoteSnapshotJSON, &snap); err != nil {
			return nil, nil
		}
		err := tx.QueryRowContext(ctx, `
			SELECT appearance_id FROM entity_appearance
			WHERE entity_type = ? AND entity_id = ?`,
			snap.EntityType, snap.EntityID,
		).Scan(&natID)
		if errors.Is(err, sql.ErrNoRows) || natID == "" || natID == remoteEntityID {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		cur, ok, err := loadEntityAppearanceSnapshotTx(ctx, tx, natID)
		if err != nil || !ok {
			return nil, err
		}
		natUpdatedAt = cur.UpdatedAt
		natSnapJSON, err = json.Marshal(cur)
		if err != nil {
			return nil, err
		}
	case "entity_memo":
		var snap store.EntityMemo
		if err := json.Unmarshal(remoteSnapshotJSON, &snap); err != nil {
			return nil, nil
		}
		err := tx.QueryRowContext(ctx, `
			SELECT memo_id FROM entity_memo
			WHERE entity_type = ? AND entity_id = ?`,
			snap.EntityType, snap.EntityID,
		).Scan(&natID)
		if errors.Is(err, sql.ErrNoRows) || natID == "" || natID == remoteEntityID {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		cur, ok, err := loadEntityMemoSnapshotTx(ctx, tx, natID)
		if err != nil || !ok {
			return nil, err
		}
		natUpdatedAt = cur.UpdatedAt
		natSnapJSON, err = json.Marshal(cur)
		if err != nil {
			return nil, err
		}
	case "budget", "category_budget":
		var snap app.BudgetItem
		if err := json.Unmarshal(remoteSnapshotJSON, &snap); err != nil {
			return nil, nil
		}
		if strings.TrimSpace(snap.Month) == "" {
			snap.Month = "default"
		}
		err := tx.QueryRowContext(ctx, `
			SELECT budget_id FROM category_budgets
			WHERE scope = ? AND category_id = ? AND month = ?`,
			snap.Scope, snap.CategoryID, snap.Month,
		).Scan(&natID)
		if errors.Is(err, sql.ErrNoRows) || natID == "" || natID == remoteEntityID {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		cur, ok, err := loadBudgetSnapshotTx(ctx, tx, natID)
		if err != nil || !ok {
			return nil, err
		}
		natUpdatedAt = cur.UpdatedAt
		natSnapJSON, err = json.Marshal(cur)
		if err != nil {
			return nil, err
		}
	default:
		return nil, nil
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT seq FROM changelog
		WHERE seq > ?
		  AND seq NOT IN (SELECT local_seq FROM sync_applied_changelog_seqs)
		  AND entity_type = ? AND entity_id = ?
		ORDER BY seq ASC`, lastPushedSeq, entityType, natID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var unpushed []int64
	for rows.Next() {
		var seq int64
		if err := rows.Scan(&seq); err != nil {
			return nil, err
		}
		unpushed = append(unpushed, seq)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return &naturalKeyConflict{
		EntityID:     natID,
		SnapshotJSON: natSnapJSON,
		UpdatedAt:    natUpdatedAt,
		UnpushedSeqs: unpushed,
	}, nil
}

func extractSnapshotUpdatedAt(raw []byte) string {
	m, err := decodeJSONMap(raw)
	if err != nil {
		return ""
	}
	if u, ok := m["updated_at"].(string); ok {
		return strings.TrimSpace(u)
	}
	return ""
}

// compareNaturalKeyLWW deterministically compares two concurrent natural-key
// entities with distinct PKs: later business updated_at wins, tie-broken by
// canonical entity_id order so every device converges to the identical PK & state.
func compareNaturalKeyLWW(localTS, remoteTS, localID, remoteID string) bool {
	lt, lerr := parseTimestampFlexible(localTS)
	rt, rerr := parseTimestampFlexible(remoteTS)
	if lerr == nil && rerr == nil {
		if lt.After(rt) {
			return true
		}
		if rt.After(lt) {
			return false
		}
	} else if localTS != remoteTS {
		return localTS > remoteTS
	}
	return localID >= remoteID
}

func loadClassificationRuleSnapshotTx(ctx context.Context, tx *sql.Tx, ruleID string) (app.ClassificationRuleSnapshot, bool, error) {
	var r app.ClassificationRuleSnapshot
	var enabled int
	err := tx.QueryRowContext(ctx, `
		SELECT cr.rule_id, cr.matcher_type, cr.matcher_value, cr.category_id,
		       COALESCE(c.name, cr.category_id), COALESCE(c.kind, 'expense'),
		       cr.priority, cr.enabled, cr.confirmed_count, cr.created_by, cr.revision, cr.created_at, cr.updated_at
		FROM classification_rule cr
		LEFT JOIN category c ON c.category_id = cr.category_id
		WHERE cr.rule_id = ?`, ruleID,
	).Scan(
		&r.RuleID, &r.MatcherType, &r.MatcherValue, &r.CategoryID,
		&r.CategoryName, &r.CategoryKind,
		&r.Priority, &enabled, &r.ConfirmedCount, &r.CreatedBy, &r.Revision, &r.CreatedAt, &r.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return app.ClassificationRuleSnapshot{}, false, nil
	}
	if err != nil {
		return app.ClassificationRuleSnapshot{}, false, err
	}
	r.Enabled = enabled != 0
	return r, true, nil
}

func loadBudgetSnapshotTx(ctx context.Context, tx *sql.Tx, budgetID string) (app.BudgetItem, bool, error) {
	var b app.BudgetItem
	var enabled int
	err := tx.QueryRowContext(ctx, `
		SELECT budget_id, scope, category_id, month, limit_minor, warn_pct, enabled, updated_at
		FROM category_budgets WHERE budget_id = ?`, budgetID,
	).Scan(&b.BudgetID, &b.Scope, &b.CategoryID, &b.Month, &b.LimitMinor, &b.WarnPct, &enabled, &b.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return app.BudgetItem{}, false, nil
	}
	if err != nil {
		return app.BudgetItem{}, false, err
	}
	b.Enabled = enabled != 0
	return b, true, nil
}

func loadPlanningTaskSnapshotTx(ctx context.Context, tx *sql.Tx, taskID string) (app.PlanningTask, bool, error) {
	t, err := store.GetPlanningTaskTx(ctx, tx, taskID, true)
	if errors.Is(err, store.ErrPlanningTaskNotFound) || errors.Is(err, sql.ErrNoRows) {
		return app.PlanningTask{}, false, nil
	}
	if err != nil {
		return app.PlanningTask{}, false, err
	}
	subs := make([]app.PlanningSubtask, len(t.Subtasks))
	for i, s := range t.Subtasks {
		subs[i] = app.PlanningSubtask{
			SubtaskID: s.SubtaskID,
			TaskID:    s.TaskID,
			Title:     s.Title,
			Done:      s.Done,
			Status:    s.Status,
			SortOrder: s.SortOrder,
			CreatedAt: s.CreatedAt,
			UpdatedAt: s.UpdatedAt,
		}
	}
	return app.PlanningTask{
		TaskID:            t.TaskID,
		SubjectKind:       t.SubjectKind,
		SubjectID:         t.SubjectID,
		Title:             t.Title,
		Notes:             t.Notes,
		DueDate:           t.DueDate,
		Priority:          t.Priority,
		Starred:           t.Starred,
		Done:              t.Done,
		CompletedAt:       t.CompletedAt,
		TargetAmountMinor: t.TargetAmountMinor,
		Status:            t.Status,
		SortOrder:         t.SortOrder,
		CreatedAt:         t.CreatedAt,
		UpdatedAt:         t.UpdatedAt,
		Subtasks:          subs,
	}, true, nil
}

func loadPlanningSubtaskSnapshotTx(ctx context.Context, tx *sql.Tx, subtaskID string) (app.PlanningSubtask, bool, error) {
	var s app.PlanningSubtask
	var done int
	err := tx.QueryRowContext(ctx, `
		SELECT subtask_id, task_id, title, done, status, sort_order, created_at, updated_at
		FROM planning_subtasks WHERE subtask_id = ?`, subtaskID,
	).Scan(&s.SubtaskID, &s.TaskID, &s.Title, &done, &s.Status, &s.SortOrder, &s.CreatedAt, &s.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return app.PlanningSubtask{}, false, nil
	}
	if err != nil {
		return app.PlanningSubtask{}, false, err
	}
	s.Done = done != 0
	return s, true, nil
}

func loadFXRateSnapshotTx(ctx context.Context, tx *sql.Tx, snapshotID string) (model.FXRateSnapshot, bool, error) {
	var s model.FXRateSnapshot
	err := tx.QueryRowContext(ctx, `
		SELECT snapshot_id, base_currency, quote_currency, rate_num, rate_den,
		       rate_ref, rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds,
		       rounding_mode, confirmed_by, audit_id, created_at
		FROM fx_rate_snapshot WHERE snapshot_id = ?`, snapshotID,
	).Scan(
		&s.SnapshotID, &s.BaseCurrency, &s.QuoteCurrency, &s.RateNum, &s.RateDen,
		&s.RateRef, &s.RateTimestamp, &s.RateTimestampEpochMS, &s.StaleAfterSeconds,
		&s.RoundingMode, &s.ConfirmedBy, &s.AuditID, &s.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return model.FXRateSnapshot{}, false, nil
	}
	if err != nil {
		return model.FXRateSnapshot{}, false, err
	}
	return s, true, nil
}

func loadEntityAppearanceSnapshotTx(ctx context.Context, tx *sql.Tx, appearanceID string) (store.EntityAppearance, bool, error) {
	var a store.EntityAppearance
	err := tx.QueryRowContext(ctx, `
		SELECT appearance_id, entity_type, entity_id, icon_mode, icon_value, card_style, updated_at
		FROM entity_appearance WHERE appearance_id = ?`, appearanceID,
	).Scan(&a.AppearanceID, &a.EntityType, &a.EntityID, &a.IconMode, &a.IconValue, &a.CardStyle, &a.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return store.EntityAppearance{}, false, nil
	}
	if err != nil {
		return store.EntityAppearance{}, false, err
	}
	return a, true, nil
}

func loadBalanceSnapshotTx(ctx context.Context, tx *sql.Tx, snapshotID string) (store.BalanceSnapshotRecord, bool, error) {
	var rec store.BalanceSnapshotRecord
	err := tx.QueryRowContext(ctx, `
		SELECT snapshot_id, account_id, as_of, as_of_epoch_ms, balance_minor,
		       currency, source_ref, stale_after_seconds, audit_id, created_at
		FROM account_balance_snapshot WHERE snapshot_id = ?`, snapshotID,
	).Scan(
		&rec.SnapshotID, &rec.AccountID, &rec.AsOf, &rec.AsOfEpochMS, &rec.BalanceMinor,
		&rec.Currency, &rec.SourceRef, &rec.StaleAfterSeconds, &rec.AuditID, &rec.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return store.BalanceSnapshotRecord{}, false, nil
	}
	if err != nil {
		return store.BalanceSnapshotRecord{}, false, err
	}
	return rec, true, nil
}

func loadRecurringCashflowSnapshotTx(ctx context.Context, tx *sql.Tx, recurringID string) (store.RecurringCashflowRecord, bool, error) {
	var r store.RecurringCashflowRecord
	var endDate, sourceRef sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT recurring_id, kind, label, amount_minor, currency, cadence,
		       anchor_date, end_date, status, source_ref, revision, created_at, updated_at
		FROM recurring_cashflow WHERE recurring_id = ?`, recurringID,
	).Scan(
		&r.RecurringID, &r.Kind, &r.Label, &r.AmountMinor, &r.Currency, &r.Cadence,
		&r.AnchorDate, &endDate, &r.Status, &sourceRef, &r.Revision, &r.CreatedAt, &r.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return store.RecurringCashflowRecord{}, false, nil
	}
	if err != nil {
		return store.RecurringCashflowRecord{}, false, err
	}
	r.EndDate = fromNullStr(endDate)
	r.SourceRef = fromNullStr(sourceRef)
	return r, true, nil
}

func loadEntityMemoSnapshotTx(ctx context.Context, tx *sql.Tx, memoID string) (store.EntityMemo, bool, error) {
	var m store.EntityMemo
	var tagsJSON string
	var warranty sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT memo_id, entity_type, entity_id, tags_json, order_no, warranty_until,
		       companion, location, external_url, vision_story, memo_markdown, updated_at
		FROM entity_memo WHERE memo_id = ?`, memoID,
	).Scan(
		&m.MemoID, &m.EntityType, &m.EntityID, &tagsJSON,
		&m.OrderNo, &warranty, &m.Companion, &m.Location,
		&m.ExternalURL, &m.VisionStory, &m.MemoMarkdown, &m.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return store.EntityMemo{}, false, nil
	}
	if err != nil {
		return store.EntityMemo{}, false, err
	}
	m.WarrantyUntil = fromNullStr(warranty)
	_ = json.Unmarshal([]byte(tagsJSON), &m.Tags)
	if m.Tags == nil {
		m.Tags = []string{}
	}
	return m, true, nil
}

// RehydrateDeferredEntities replays any sync_entity_state rows whose hydrated_at
// is NULL (e.g. entities pulled before an app upgrade or arriving before parent FKs)
// in topological dependency order and stamps hydrated_at once written.
func (c *Client) RehydrateDeferredEntities(ctx context.Context) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.rehydrateDeferredLocked(ctx)
}

func (c *Client) rehydrateDeferredLocked(ctx context.Context) (int, error) {
	type deferredEntity struct {
		EntityType       string
		EntityID         string
		ServerRevision   int64
		LastServerSeq    int64
		BaseSnapshotJSON string
	}
	var items []deferredEntity
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT entity_type, entity_id, server_revision, last_server_seq, base_snapshot_json
			FROM sync_entity_state
			WHERE hydrated_at IS NULL
			ORDER BY last_server_seq ASC, entity_type ASC, entity_id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var it deferredEntity
			if err := rows.Scan(&it.EntityType, &it.EntityID, &it.ServerRevision, &it.LastServerSeq, &it.BaseSnapshotJSON); err != nil {
				return err
			}
			items = append(items, it)
		}
		return rows.Err()
	})
	if err != nil || len(items) == 0 {
		return 0, err
	}

	sort.SliceStable(items, func(i, j int) bool {
		oi := entityTopoOrder(items[i].EntityType)
		oj := entityTopoOrder(items[j].EntityType)
		if oi != oj {
			return oi < oj
		}
		if items[i].LastServerSeq != items[j].LastServerSeq {
			return items[i].LastServerSeq < items[j].LastServerSeq
		}
		if items[i].EntityType != items[j].EntityType {
			return items[i].EntityType < items[j].EntityType
		}
		return items[i].EntityID < items[j].EntityID
	})

	nowStr := c.nowRFC3339()
	rehydrated := 0
	err = c.store.WithTx(ctx, func(tx *sql.Tx) error {
		for _, it := range items {
			if !isKnownSyncEntityType(it.EntityType) {
				continue
			}
			idemKey := fmt.Sprintf("sync_rehydrate:%s:%s:%d", it.EntityType, it.EntityID, it.ServerRevision)
			_, hydrated, err := applyEntitySnapshotTx(
				ctx, tx,
				it.EntityType, it.EntityID,
				"", it.ServerRevision,
				[]byte(it.BaseSnapshotJSON), nil,
				ActionSyncPullApply, PermissionSyncPull,
				[]string{it.EntityID}, []string{},
				idemKey, c.deviceID, nowStr,
				true,
			)
			if err != nil {
				return err
			}
			if !hydrated {
				continue
			}
			if _, err := tx.ExecContext(ctx, `
				UPDATE sync_entity_state
				SET hydrated_at = ?, last_updated_at = ?
				WHERE entity_type = ? AND entity_id = ?`,
				nowStr, nowStr, it.EntityType, it.EntityID,
			); err != nil {
				return err
			}
			rehydrated++
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return rehydrated, nil
}
