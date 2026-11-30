package store

import (
	"context"
	"database/sql"
	_ "embed"
)

//go:embed app_schema.sql
var appSchemaSQL string

const ledgerEntriesAppDDL = `
CREATE TABLE ledger_entries (
    entry_id TEXT PRIMARY KEY NOT NULL CHECK (entry_id GLOB 'led_?*'),
    occurred_at TEXT NOT NULL,
    business_date TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    direction TEXT NOT NULL CHECK (direction IN ('expense','income','refund','transfer')),
    account_id TEXT NOT NULL REFERENCES account(account_id) ON DELETE RESTRICT,
    category_id TEXT REFERENCES category(category_id) ON DELETE RESTRICT,
    merchant_name TEXT,
    note TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending','confirmed','excluded','voided')),
    pending_reason TEXT CHECK (pending_reason IN ('missing_evidence','amount_inferred','source_conflict','duplicate_candidate','invalid_mapping')),
    confirmed_at TEXT,
    excluded_reason TEXT CHECK (excluded_reason IN ('duplicate','not_personal','user_excluded','reversed')),
    dedupe_key TEXT NOT NULL CHECK (length(dedupe_key) > 0),
    import_batch_id TEXT REFERENCES import_batches(import_batch_id),
    lineage_id TEXT NOT NULL REFERENCES lineage_records(lineage_id),
    external_ref TEXT,
    source_id TEXT NOT NULL CHECK (length(source_id) > 0),
    match_fingerprint TEXT NOT NULL CHECK (length(match_fingerprint) > 0),
    occurred_at_epoch_ms INTEGER NOT NULL,
    CHECK ((status='pending' AND pending_reason IS NOT NULL AND confirmed_at IS NULL AND excluded_reason IS NULL)
        OR (status='confirmed' AND confirmed_at IS NOT NULL AND pending_reason IS NULL AND excluded_reason IS NULL)
        OR (status='excluded' AND excluded_reason IS NOT NULL AND pending_reason IS NULL AND confirmed_at IS NULL)
        OR (status='voided' AND pending_reason IS NULL))
);
CREATE INDEX idx_ledger_business_date ON ledger_entries(business_date, occurred_at_epoch_ms);
CREATE INDEX idx_ledger_status ON ledger_entries(status);
CREATE INDEX idx_ledger_account ON ledger_entries(account_id);
CREATE UNIQUE INDEX ledger_source_external_ref ON ledger_entries(source_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX ledger_match_fingerprint ON ledger_entries(match_fingerprint);
CREATE INDEX ledger_lineage_lookup ON ledger_entries(lineage_id);

CREATE TABLE ledger_entry_metadata (
    entry_id TEXT PRIMARY KEY NOT NULL REFERENCES ledger_entries(entry_id),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    source_refs TEXT NOT NULL,
    voided_at TEXT,
    void_reason TEXT,
    updated_at TEXT
);

CREATE TABLE review_queue (
    review_id TEXT PRIMARY KEY NOT NULL CHECK(review_id GLOB 'review_?*'),
    draft_id TEXT NOT NULL REFERENCES ledger_entries(entry_id),
    import_job_id TEXT REFERENCES import_job(import_job_id),
    pending_reason TEXT NOT NULL CHECK(pending_reason IN ('missing_evidence','amount_inferred','source_conflict','duplicate_candidate','invalid_mapping')),
    status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','expired','confirmed')),
    confidence REAL CHECK(confidence BETWEEN 0 AND 1),
    evidence_refs TEXT NOT NULL CHECK(json_type(evidence_refs)='array' AND json_array_length(evidence_refs)>0),
    assigned_to TEXT,
    revision INTEGER NOT NULL CHECK(revision>0),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX review_queue_active_draft ON review_queue(draft_id) WHERE status IN ('pending','approved');
CREATE INDEX review_queue_job ON review_queue(import_job_id);

CREATE TRIGGER expand_entry_insert AFTER INSERT ON ledger_entries BEGIN
    INSERT INTO migration_review_queue(entity_type,entity_id,missing_source_id)
    SELECT 'ledger_entry',NEW.entry_id,NEW.source_id
    WHERE NOT EXISTS(SELECT 1 FROM source WHERE source_id=NEW.source_id)
    ON CONFLICT(entity_type,entity_id) DO NOTHING;
END;

CREATE TRIGGER ledger_entries_no_delete BEFORE DELETE ON ledger_entries
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_PHYSICAL_DELETE_FORBIDDEN: ledger entries cannot be deleted; use voided status');
END;

CREATE TRIGGER ledger_entries_void_requires_timestamp AFTER UPDATE OF status ON ledger_entries
WHEN NEW.status = 'voided'
 AND NOT EXISTS (SELECT 1 FROM ledger_entry_metadata WHERE entry_id = NEW.entry_id AND voided_at IS NOT NULL AND length(trim(voided_at)) > 0)
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_INVALID_ARGUMENT: voided entry requires voided_at');
END;
`

func hasAppSchema(ctx context.Context, tx *sql.Tx) (bool, error) {
	var count int
	err := tx.QueryRowContext(ctx, `
		SELECT (SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('changelog','app_idempotency','venture_monthly_output','classification_rule'))
		     + (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN ('ledger_entries_no_delete','ledger_entries_void_requires_timestamp'))`).Scan(&count)
	return count == 6, err
}

func hasLedgerAppRewrite(ctx context.Context, tx *sql.Tx) (bool, error) {
	var count int
	err := tx.QueryRowContext(ctx, `
		SELECT (SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('changelog','app_idempotency'))
		     + (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN ('ledger_entries_no_delete','ledger_entries_void_requires_timestamp'))`).Scan(&count)
	return count == 4, err
}

// ensureAppSchema idempotently installs the app-layer schema additions inside
// the active migration transaction:
//  1. Expands ledger_entries.status CHECK to allow 'voided' while keeping its exact 21 columns.
//  2. Extends ledger_entry_metadata with voided_at, void_reason, updated_at.
//  3. Installs DB-level guards forbidding physical DELETE on ledger_entries and requiring voided_at.
//  4. Creates append-only changelog, app_idempotency, venture_monthly_output, and classification_rule tables.
func ensureAppSchema(ctx context.Context, tx *sql.Tx) error {
	installed, err := hasAppSchema(ctx, tx)
	if err != nil || installed {
		return err
	}
	rewritten, err := hasLedgerAppRewrite(ctx, tx)
	if err != nil {
		return err
	}
	if rewritten {
		_, err = tx.ExecContext(ctx, appSchemaSQL)
		return err
	}
	before, err := reconcileEntries(ctx, tx)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `
		CREATE TEMP TABLE ledger_app_review_queue AS SELECT * FROM review_queue;
		CREATE TEMP TABLE ledger_app_metadata AS SELECT entry_id, revision, source_refs FROM ledger_entry_metadata;
		CREATE TEMP TABLE ledger_app_entries AS SELECT `+entryColumns+` FROM ledger_entries;
		DROP TABLE review_queue;
		DROP TABLE ledger_entry_metadata;
		DROP TABLE ledger_entries;
	`); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, ledgerEntriesAppDDL); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `
		INSERT INTO ledger_entries (`+entryColumns+`) SELECT `+entryColumns+` FROM temp.ledger_app_entries;
		INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) SELECT entry_id, revision, source_refs FROM temp.ledger_app_metadata;
		INSERT INTO review_queue SELECT * FROM temp.ledger_app_review_queue;
		DROP TABLE temp.ledger_app_review_queue;
		DROP TABLE temp.ledger_app_metadata;
		DROP TABLE temp.ledger_app_entries;
	`); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, appSchemaSQL); err != nil {
		return err
	}
	return requireReconciliation(ctx, tx, before)
}
