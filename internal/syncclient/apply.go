package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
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

// applyEntitySnapshotTx writes a decrypted or merged snapshot into the corresponding local SQLite
// business tables with full FK & trigger safety, and appends an immutable hash-chained audit record.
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
) (app.AuditEntry, error) {
	if targetRevision <= 0 {
		targetRevision = 1
	}

	if entityType == EntityTypeSyncConflict {
		var conf ConflictRecord
		if err := json.Unmarshal(snapshotJSON, &conf); err != nil {
			return app.AuditEntry{}, fmt.Errorf("decode sync_conflict %s: %w", entityID, err)
		}
		if conf.ConflictID == "" {
			conf.ConflictID = entityID
		}
		if err := upsertConflictTx(ctx, tx, conf); err != nil {
			return app.AuditEntry{}, err
		}
		return app.AuditEntry{}, nil
	}

	beforeRaw, existed, err := loadCurrentEntitySnapshotTx(ctx, tx, entityType, entityID)
	if err != nil {
		return app.AuditEntry{}, err
	}
	beforeHash := ""
	if existed {
		beforeHash = app.HashSnapshot(json.RawMessage(beforeRaw))
	}

	var appliedSnapshot any
	switch entityType {
	case "ledger_entry":
		var snap app.EntrySnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, fmt.Errorf("decode ledger_entry %s: %w", entityID, err)
		}
		snap.EntryID = entityID
		snap.Revision = int(targetRevision)
		if err := applyLedgerEntryTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, err
		}
		appliedSnapshot = snap
	case "subscription":
		var snap app.SubscriptionSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, fmt.Errorf("decode subscription %s: %w", entityID, err)
		}
		snap.SubscriptionID = entityID
		snap.Revision = int(targetRevision)
		if err := applySubscriptionTx(ctx, tx, &snap, nowStr); err != nil {
			return app.AuditEntry{}, err
		}
		appliedSnapshot = snap
	case "goal":
		var snap app.GoalSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, fmt.Errorf("decode goal %s: %w", entityID, err)
		}
		snap.GoalID = entityID
		snap.Revision = int(targetRevision)
		if err := applyGoalTx(ctx, tx, snap, nowStr); err != nil {
			return app.AuditEntry{}, err
		}
		appliedSnapshot = snap
	case "account":
		var snap app.AccountSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, fmt.Errorf("decode account %s: %w", entityID, err)
		}
		snap.AccountID = entityID
		snap.Revision = int(targetRevision)
		if err := applyAccountTx(ctx, tx, snap, nowStr); err != nil {
			return app.AuditEntry{}, err
		}
		appliedSnapshot = snap
	case "venture":
		var snap app.VentureSnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, fmt.Errorf("decode venture %s: %w", entityID, err)
		}
		snap.VentureID = entityID
		snap.Revision = int(targetRevision)
		if err := applyVentureTx(ctx, tx, &snap, extraJSON, nowStr); err != nil {
			return app.AuditEntry{}, err
		}
		appliedSnapshot = snap
	case "category":
		var snap app.CategorySnapshot
		if err := json.Unmarshal(snapshotJSON, &snap); err != nil {
			return app.AuditEntry{}, fmt.Errorf("decode category %s: %w", entityID, err)
		}
		snap.CategoryID = entityID
		snap.Revision = int(targetRevision)
		if err := applyCategoryTx(ctx, tx, snap); err != nil {
			return app.AuditEntry{}, err
		}
		appliedSnapshot = snap
	default:
		// Unknown future entity type: keep snapshot in sync_entity_state without failing pull.
		appliedSnapshot = json.RawMessage(snapshotJSON)
	}

	afterHash := app.HashSnapshot(appliedSnapshot)
	if len(resourceRefs) == 0 {
		resourceRefs = []string{entityID}
	}
	if evidenceRefs == nil {
		evidenceRefs = []string{}
	}
	if deviceActorID == "" {
		deviceActorID = "sync-client"
	}

	var auditWriter app.SQLAuditWriter
	auditEntry, err := auditWriter.Append(ctx, tx, app.AuditRecord{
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
	if err != nil {
		return app.AuditEntry{}, err
	}

	if recordSyncedChangelog {
		chOp := normalizeLocalChangelogOp(localOp, existed)
		payloadBytes, err := json.Marshal(struct {
			After any `json:"after"`
		}{After: appliedSnapshot})
		if err != nil {
			return app.AuditEntry{}, err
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
			return app.AuditEntry{}, fmt.Errorf("insert synced changelog: %w", err)
		}
		localSeq, err := res.LastInsertId()
		if err != nil {
			return app.AuditEntry{}, err
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO sync_applied_changelog_seqs(local_seq) VALUES(?)`, localSeq); err != nil {
			return app.AuditEntry{}, err
		}
	}

	return auditEntry, nil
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
