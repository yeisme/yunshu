-- BE-P2 normalized entities. Legacy ledger_* tables remain writable during expand.
CREATE TABLE IF NOT EXISTS source (
    source_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(source_id)) > 0),
    name TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK (source_type IN ('csv','ofx','health_connect','probe','manual','other')),
    last_success_at TEXT,
    last_synced_at TEXT GENERATED ALWAYS AS (last_success_at) VIRTUAL,
    coverage_start TEXT,
    coverage_end TEXT,
    status TEXT NOT NULL CHECK (status IN ('active','stale','failed','never_succeeded')),
    credential_ref TEXT,
    metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata)),
    CHECK (coverage_end >= coverage_start)
);
CREATE INDEX IF NOT EXISTS source_freshness ON source(status, last_synced_at);

CREATE TABLE IF NOT EXISTS account (
    account_id TEXT PRIMARY KEY NOT NULL CHECK (account_id GLOB 'acct_?*'),
    name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 120),
    account_type TEXT NOT NULL CHECK (account_type IN ('bank','card','wallet','cash','service','investment','other')),
    institution TEXT,
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    last4 TEXT CHECK (last4 GLOB '[0-9][0-9][0-9][0-9]'),
    status TEXT NOT NULL CHECK (status IN ('active','archived')),
    source_id TEXT REFERENCES source(source_id) ON DELETE RESTRICT,
    opened_on TEXT,
    closed_on TEXT,
    CHECK (closed_on >= opened_on)
);
CREATE INDEX IF NOT EXISTS account_source ON account(source_id);

CREATE TABLE IF NOT EXISTS category (
    category_id TEXT PRIMARY KEY NOT NULL CHECK (category_id GLOB 'cat_?*'),
    name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 64),
    kind TEXT NOT NULL CHECK (kind IN ('expense','income','transfer')),
    is_system INTEGER NOT NULL CHECK (is_system IN (0,1)),
    sort_order INTEGER NOT NULL CHECK (typeof(sort_order) = 'integer' AND sort_order >= 0),
    status TEXT NOT NULL CHECK (status IN ('active','archived'))
);
CREATE INDEX IF NOT EXISTS category_order ON category(kind, sort_order);

-- Missing source metadata can be reviewed without inventing names, types or dates.
-- Required ledger account/category conflicts, on the other hand, block migration.
CREATE TABLE IF NOT EXISTS migration_review_queue (
    entity_type TEXT NOT NULL CHECK (entity_type IN ('account','ledger_entry')),
    entity_id TEXT NOT NULL,
    missing_source_id TEXT NOT NULL,
    PRIMARY KEY (entity_type, entity_id)
) WITHOUT ROWID;
