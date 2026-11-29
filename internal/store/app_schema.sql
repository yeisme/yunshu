-- App use-case layer schema extension (T-yunshu-v61-s1-app-layer).
-- ensureAppSchema installs it idempotently, without a schema_version bump, on
-- fresh installs, the v5 -> v6 and v6 -> v7 steps, and at-version repair.
-- Schema v7 objects live in schema_v7.sql and migration_v7.sql and are
-- installed after it, because its ledger_entries rebuild drops their indexes.

CREATE TABLE IF NOT EXISTS changelog (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    change_id TEXT NOT NULL UNIQUE CHECK (change_id GLOB 'chg_?*'),
    entity_type TEXT NOT NULL CHECK (length(trim(entity_type)) > 0),
    entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
    op TEXT NOT NULL CHECK (op IN ('create','update','void','confirm','status_change')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    audit_id TEXT NOT NULL REFERENCES audit_events(audit_id),
    idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) > 0),
    actor_id TEXT NOT NULL CHECK (length(trim(actor_id)) > 0),
    entrypoint TEXT NOT NULL CHECK (entrypoint IN ('native','webview','cli','mcp','import','scheduler','ui')),
    occurred_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_changelog_entity ON changelog(entity_type, entity_id, seq);
CREATE INDEX IF NOT EXISTS idx_changelog_occurred ON changelog(occurred_at);
CREATE INDEX IF NOT EXISTS idx_changelog_audit ON changelog(audit_id);

CREATE TRIGGER IF NOT EXISTS changelog_no_update BEFORE UPDATE ON changelog
BEGIN SELECT RAISE(ABORT, 'changelog is immutable'); END;

CREATE TRIGGER IF NOT EXISTS changelog_no_delete BEFORE DELETE ON changelog
BEGIN SELECT RAISE(ABORT, 'changelog is immutable'); END;

CREATE TABLE IF NOT EXISTS app_idempotency (
    action TEXT NOT NULL CHECK (length(trim(action)) > 0),
    idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) > 0),
    actor_id TEXT NOT NULL CHECK (length(trim(actor_id)) > 0),
    entrypoint TEXT NOT NULL CHECK (entrypoint IN ('native','webview','cli','mcp','import','scheduler','ui')),
    input_hash TEXT NOT NULL CHECK (length(trim(input_hash)) > 0),
    result_json TEXT NOT NULL CHECK (json_valid(result_json)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (action, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_app_idempotency_created ON app_idempotency(created_at);

CREATE TABLE IF NOT EXISTS venture_monthly_output (
    venture_id TEXT NOT NULL REFERENCES venture(venture_id) ON DELETE CASCADE,
    month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
    output_count INTEGER NOT NULL CHECK (typeof(output_count) = 'integer' AND output_count >= 0),
    unit_label TEXT NOT NULL DEFAULT '',
    note TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (venture_id, month)
);

CREATE TABLE IF NOT EXISTS classification_rule (
    rule_id TEXT PRIMARY KEY CHECK (rule_id GLOB 'rule_?*'),
    matcher_type TEXT NOT NULL CHECK (matcher_type IN ('merchant_exact','merchant_contains','source_exact')),
    matcher_value TEXT NOT NULL CHECK (length(trim(matcher_value)) > 0),
    category_id TEXT NOT NULL CHECK (length(trim(category_id)) > 0),
    priority INTEGER NOT NULL DEFAULT 100 CHECK (priority >= 0),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    confirmed_count INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_count >= 0),
    created_by TEXT NOT NULL DEFAULT 'user' CHECK (created_by IN ('user','system')),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_classification_rule_lookup ON classification_rule(enabled, priority, matcher_type);
