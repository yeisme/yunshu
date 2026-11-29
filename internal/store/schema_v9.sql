-- Schema v9: RFC-1 cashflow anchors and recurring schedules (spec/aggregation.md §19).
-- account_balance_snapshot is append-only/immutable; corrections append a newer snapshot.
CREATE TABLE IF NOT EXISTS account_balance_snapshot (
    snapshot_id         TEXT PRIMARY KEY NOT NULL CHECK (snapshot_id GLOB 'abs_?*'),
    account_id          TEXT NOT NULL REFERENCES ledger_accounts(account_id),
    as_of               TEXT NOT NULL CHECK (length(trim(as_of)) > 0),
    as_of_epoch_ms      INTEGER NOT NULL,
    balance_minor       INTEGER NOT NULL,
    currency            TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    source_ref          TEXT NOT NULL CHECK (length(trim(source_ref)) > 0),
    stale_after_seconds INTEGER NOT NULL CHECK (stale_after_seconds > 0),
    audit_id            TEXT NOT NULL REFERENCES audit_events(audit_id),
    created_at          TEXT NOT NULL CHECK (length(trim(created_at)) > 0)
);

CREATE TRIGGER IF NOT EXISTS trg_balance_snapshot_no_update BEFORE UPDATE ON account_balance_snapshot
BEGIN SELECT RAISE(ABORT, 'account_balance_snapshot is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_balance_snapshot_no_delete BEFORE DELETE ON account_balance_snapshot
BEGIN SELECT RAISE(ABORT, 'account_balance_snapshot is immutable'); END;

CREATE TABLE IF NOT EXISTS recurring_cashflow (
    recurring_id TEXT PRIMARY KEY NOT NULL CHECK (recurring_id GLOB 'rcf_?*'),
    kind         TEXT NOT NULL CHECK (kind IN ('income','expense')),
    label        TEXT NOT NULL CHECK (length(trim(label)) > 0),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    currency     TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    cadence      TEXT NOT NULL CHECK (cadence IN ('weekly','biweekly','monthly','quarterly','half_yearly','yearly')),
    anchor_date  TEXT NOT NULL CHECK (anchor_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    end_date     TEXT CHECK (end_date IS NULL OR end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    status       TEXT NOT NULL CHECK (status IN ('active','paused','ended')),
    source_ref   TEXT,
    revision     INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at   TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
    updated_at   TEXT NOT NULL CHECK (length(trim(updated_at)) > 0)
);
