-- ledger_entries contains exactly the 18 domain-model §2.1 fields.
CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY NOT NULL);
CREATE TABLE IF NOT EXISTS ledger_sources (
    source_id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, source_type TEXT NOT NULL,
    last_success_at TEXT, coverage_start TEXT, coverage_end TEXT, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger_accounts (
    account_id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, account_type TEXT NOT NULL,
    institution TEXT, currency TEXT NOT NULL, status TEXT NOT NULL, source_id TEXT
);
CREATE TABLE IF NOT EXISTS ledger_categories (category_id TEXT PRIMARY KEY NOT NULL);
CREATE TABLE IF NOT EXISTS import_batches (
    import_batch_id TEXT PRIMARY KEY NOT NULL, source_id TEXT NOT NULL,
    file_hash TEXT NOT NULL, status TEXT NOT NULL, row_count INTEGER NOT NULL,
    accepted_count INTEGER NOT NULL, duplicate_count INTEGER NOT NULL, error_count INTEGER NOT NULL,
    started_at TEXT NOT NULL, finished_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lineage_records (
    lineage_id TEXT PRIMARY KEY NOT NULL, source_id TEXT NOT NULL, content_hash TEXT NOT NULL,
    locator TEXT NOT NULL, raw_label TEXT, imported_at TEXT NOT NULL,
    raw_row TEXT NOT NULL, immutable INTEGER NOT NULL DEFAULT 1 CHECK (immutable = 1),
    UNIQUE(source_id, content_hash, locator)
);
CREATE TABLE IF NOT EXISTS ledger_entries (
    entry_id TEXT PRIMARY KEY NOT NULL CHECK (entry_id GLOB 'led_?*'),
    occurred_at TEXT NOT NULL,
    business_date TEXT NOT NULL,
    amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    direction TEXT NOT NULL CHECK (direction IN ('expense','income','refund','transfer')),
    account_id TEXT NOT NULL REFERENCES ledger_accounts(account_id),
    category_id TEXT REFERENCES ledger_categories(category_id),
    merchant_name TEXT,
    note TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending','confirmed','excluded')),
    pending_reason TEXT CHECK (pending_reason IN ('missing_evidence','amount_inferred','source_conflict','duplicate_candidate','invalid_mapping')),
    confirmed_at TEXT,
    excluded_reason TEXT CHECK (excluded_reason IN ('duplicate','not_personal','user_excluded','reversed')),
    dedupe_key TEXT NOT NULL UNIQUE CHECK (length(dedupe_key) > 0),
    import_batch_id TEXT REFERENCES import_batches(import_batch_id),
    lineage_id TEXT NOT NULL REFERENCES lineage_records(lineage_id),
    external_ref TEXT,
    CHECK ((status='pending' AND pending_reason IS NOT NULL AND confirmed_at IS NULL AND excluded_reason IS NULL)
        OR (status='confirmed' AND confirmed_at IS NOT NULL AND pending_reason IS NULL AND excluded_reason IS NULL)
        OR (status='excluded' AND excluded_reason IS NOT NULL AND pending_reason IS NULL AND confirmed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_ledger_business_date ON ledger_entries(business_date);
CREATE INDEX IF NOT EXISTS idx_ledger_status ON ledger_entries(status);
-- Public common envelope (§1) is separate from the exact 18 ledger fields.
CREATE TABLE IF NOT EXISTS ledger_entry_metadata (
    entry_id TEXT PRIMARY KEY NOT NULL REFERENCES ledger_entries(entry_id),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0), source_refs TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS immutable_lineage_update BEFORE UPDATE ON lineage_records
BEGIN SELECT RAISE(ABORT,'lineage is immutable'); END;
CREATE TRIGGER IF NOT EXISTS immutable_lineage_delete BEFORE DELETE ON lineage_records
BEGIN SELECT RAISE(ABORT,'lineage is immutable'); END;
