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
    dedupe_key TEXT NOT NULL CHECK (length(dedupe_key) > 0),
    import_batch_id TEXT REFERENCES import_batches(import_batch_id),
    lineage_id TEXT NOT NULL REFERENCES lineage_records(lineage_id),
    external_ref TEXT,
    source_id TEXT NOT NULL CHECK (length(source_id) > 0),
    match_fingerprint TEXT NOT NULL CHECK (length(match_fingerprint) > 0),
    occurred_at_epoch_ms INTEGER NOT NULL,
    CHECK ((status='pending' AND pending_reason IS NOT NULL AND confirmed_at IS NULL AND excluded_reason IS NULL)
        OR (status='confirmed' AND confirmed_at IS NOT NULL AND pending_reason IS NULL AND excluded_reason IS NULL)
        OR (status='excluded' AND excluded_reason IS NOT NULL AND pending_reason IS NULL AND confirmed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_ledger_business_date ON ledger_entries(business_date, occurred_at_epoch_ms);
CREATE INDEX IF NOT EXISTS idx_ledger_status ON ledger_entries(status);
CREATE INDEX IF NOT EXISTS idx_ledger_account ON ledger_entries(account_id);
CREATE UNIQUE INDEX IF NOT EXISTS ledger_source_external_ref ON ledger_entries(source_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS ledger_match_fingerprint ON ledger_entries(match_fingerprint);
CREATE INDEX IF NOT EXISTS ledger_lineage_lookup ON ledger_entries(lineage_id);

-- Public common envelope (§1) is separate from the exact 18 ledger fields.
CREATE TABLE IF NOT EXISTS ledger_entry_metadata (
    entry_id TEXT PRIMARY KEY NOT NULL REFERENCES ledger_entries(entry_id),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0), source_refs TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS immutable_lineage_update BEFORE UPDATE ON lineage_records
BEGIN SELECT RAISE(ABORT,'lineage is immutable'); END;
CREATE TRIGGER IF NOT EXISTS immutable_lineage_delete BEFORE DELETE ON lineage_records
BEGIN SELECT RAISE(ABORT,'lineage is immutable'); END;

CREATE TABLE IF NOT EXISTS subscriptions (
    subscription_id TEXT PRIMARY KEY NOT NULL CHECK (subscription_id GLOB 'sub_?*'),
    account_id TEXT REFERENCES ledger_accounts(account_id),
    source_id TEXT NOT NULL REFERENCES ledger_sources(source_id),
    merchant_name TEXT NOT NULL, plan_name TEXT CHECK (length(trim(plan_name)) > 0),
    price_minor INTEGER CHECK (typeof(price_minor) = 'integer' AND price_minor >= 0 OR price_minor IS NULL),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    billing_period TEXT NOT NULL CHECK (billing_period IN ('weekly','monthly','quarterly','half_yearly','yearly','irregular','unknown')),
    next_renewal_at TEXT,
    lifecycle_status TEXT NOT NULL CHECK (lifecycle_status IN ('trial','active','cancelled_pending_end','suspected_stopped','ended')),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    UNIQUE(source_id, merchant_name, plan_name)
);
CREATE INDEX IF NOT EXISTS subscription_lifecycle ON subscriptions(lifecycle_status);
CREATE INDEX IF NOT EXISTS subscription_renewal ON subscriptions(next_renewal_at);
CREATE TABLE IF NOT EXISTS goals (
    goal_id TEXT PRIMARY KEY NOT NULL CHECK (goal_id GLOB 'goal_?*'),
    name TEXT NOT NULL, currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    target_date TEXT NOT NULL, funds_needed_by TEXT NOT NULL, funds_needed_reason TEXT,
    target_amount_minor INTEGER CHECK (typeof(target_amount_minor) = 'integer' AND target_amount_minor >= 0 OR target_amount_minor IS NULL),
    priority_rank INTEGER NOT NULL CHECK (typeof(priority_rank) = 'integer' AND priority_rank >= 0),
    status TEXT NOT NULL CHECK (status IN ('draft','active','paused','achieved','converted','overdue','cancelled')),
    source_id TEXT REFERENCES ledger_sources(source_id),
    CHECK (funds_needed_by <= target_date OR COALESCE(length(trim(funds_needed_reason)), 0) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS goals_active_priority ON goals(priority_rank) WHERE status IN ('active','overdue');
CREATE INDEX IF NOT EXISTS goals_status ON goals(status);
CREATE INDEX IF NOT EXISTS goals_target_date ON goals(target_date);
CREATE TABLE IF NOT EXISTS event_cases (
    case_id TEXT PRIMARY KEY NOT NULL CHECK (case_id GLOB 'case_?*'),
    kind TEXT NOT NULL CHECK (kind IN ('threshold','duplicate','unknown_merchant','amount_change','source_gap','cancelled_but_charged','expiry_risk','offline','backup_stale','capacity_projection','reading_out_of_range','goal_deadline','goal_shortfall','goal_conversion')),
    severity TEXT NOT NULL CHECK (severity IN ('urgent','attention','notice')),
    status TEXT NOT NULL CHECK (status IN ('detected','open','resolved','ignored','observing','archived')),
    resource_refs TEXT NOT NULL CHECK (json_type(resource_refs) = 'array' AND json_array_length(resource_refs) > 0),
    dedupe_key TEXT NOT NULL, detected_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS event_cases_unclosed ON event_cases(dedupe_key) WHERE status IN ('detected','open','observing');
CREATE INDEX IF NOT EXISTS event_cases_status ON event_cases(status, severity);
CREATE INDEX IF NOT EXISTS event_cases_detected ON event_cases(detected_at);
CREATE TABLE IF NOT EXISTS health_readings (
    reading_id TEXT PRIMARY KEY NOT NULL CHECK (reading_id GLOB 'rd_?*'),
    source_id TEXT NOT NULL REFERENCES ledger_sources(source_id),
    metric TEXT NOT NULL CHECK (metric IN ('weight','sleep_duration','sleep_start','exercise','water','lab_value','other')),
    observed_at TEXT NOT NULL,
    value_decimal TEXT,
    unit TEXT NOT NULL,
    quality TEXT NOT NULL CHECK (quality IN ('observed','estimated','invalid')),
    status TEXT NOT NULL CHECK (status IN ('accepted','pending','excluded')),
    UNIQUE(source_id, observed_at, metric)
);
CREATE INDEX IF NOT EXISTS health_readings_metric ON health_readings(metric, observed_at);
CREATE INDEX IF NOT EXISTS health_readings_status ON health_readings(status);
CREATE TABLE IF NOT EXISTS assets (
    asset_id TEXT PRIMARY KEY NOT NULL CHECK (asset_id GLOB 'ast_?*'),
    asset_type TEXT NOT NULL CHECK (asset_type IN ('security','cash','property','other')),
    account_id TEXT NOT NULL REFERENCES ledger_accounts(account_id),
    asset_class TEXT CHECK (asset_class IN ('cash','fixed_income','equity','mixed','locked','self_use')),
    quantity_decimal TEXT,
    market_value_minor INTEGER CHECK (typeof(market_value_minor) = 'integer' AND market_value_minor >= 0 OR market_value_minor IS NULL),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    valuation_status TEXT NOT NULL CHECK (valuation_status IN ('observed','stale','unavailable','pending')),
    valuation_at TEXT,
    valuation_source_id TEXT REFERENCES ledger_sources(source_id),
    UNIQUE(account_id, asset_id)
);
CREATE INDEX IF NOT EXISTS assets_valuation_status ON assets(valuation_status);
CREATE INDEX IF NOT EXISTS assets_valuation_at ON assets(valuation_at);
CREATE TABLE IF NOT EXISTS liabilities (
    liability_id TEXT PRIMARY KEY NOT NULL CHECK (liability_id GLOB 'lia_?*'),
    account_id TEXT REFERENCES ledger_accounts(account_id),
    liability_type TEXT NOT NULL CHECK (liability_type IN ('mortgage','auto_loan','credit_card','consumer_loan','bnpl','other')),
    principal_minor INTEGER CHECK (typeof(principal_minor) = 'integer' AND principal_minor >= 0 OR principal_minor IS NULL),
    billed_minor INTEGER CHECK (typeof(billed_minor) = 'integer' AND billed_minor >= 0 OR billed_minor IS NULL),
    unbilled_minor INTEGER CHECK (typeof(unbilled_minor) = 'integer' AND unbilled_minor >= 0 OR unbilled_minor IS NULL),
    unbilled_known INTEGER NOT NULL CHECK (unbilled_known IN (0,1)),
    repayment TEXT CHECK (json_type(repayment) = 'object'),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    link_status TEXT NOT NULL CHECK (link_status IN ('linked','manual','unlinked')),
    due_on TEXT,
    CHECK ((unbilled_known = 0 AND unbilled_minor IS NULL) OR (unbilled_known = 1 AND unbilled_minor IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS liabilities_link_status ON liabilities(link_status);
CREATE INDEX IF NOT EXISTS liabilities_due_on ON liabilities(due_on);
CREATE TABLE IF NOT EXISTS audit_events (
    audit_id TEXT PRIMARY KEY NOT NULL CHECK (audit_id GLOB 'aud_?*'),
    trace_id TEXT NOT NULL, actor_id TEXT NOT NULL,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user','agent','scheduler','system','rule')),
    entrypoint TEXT NOT NULL CHECK (entrypoint IN ('native','webview','cli','mcp','import','scheduler','ui')),
    action TEXT NOT NULL, permission_used TEXT NOT NULL,
    resource_refs TEXT NOT NULL CHECK (json_type(resource_refs) = 'array'),
    evidence_refs TEXT NOT NULL CHECK (json_type(evidence_refs) = 'array'),
    idempotency_key TEXT,
    expected_revision INTEGER CHECK (expected_revision > 0),
    before_hash TEXT, after_hash TEXT, prev_event_hash TEXT,
    event_hash TEXT NOT NULL UNIQUE, occurred_at TEXT NOT NULL,
    UNIQUE(idempotency_key, action)
);
CREATE INDEX IF NOT EXISTS audit_events_trace ON audit_events(trace_id);
CREATE INDEX IF NOT EXISTS audit_events_action ON audit_events(action);
CREATE INDEX IF NOT EXISTS audit_events_occurred ON audit_events(occurred_at);
CREATE TRIGGER IF NOT EXISTS audit_events_no_update BEFORE UPDATE ON audit_events
BEGIN SELECT RAISE(ABORT,'audit event is immutable'); END;
CREATE TRIGGER IF NOT EXISTS audit_events_no_delete BEFORE DELETE ON audit_events
BEGIN SELECT RAISE(ABORT,'audit event is immutable'); END;
