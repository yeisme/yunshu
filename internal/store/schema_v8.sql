-- Schema v8: immutable multi-currency FX snapshot ledger (RFC-4, spec/money-and-currency.md §4 & §12).
-- Snapshots record exact rational multipliers (rate_num / rate_den quote main units per 1 base main unit)
-- and cannot be updated or deleted once confirmed; corrections insert a newer snapshot.
CREATE TABLE IF NOT EXISTS fx_rate_snapshot (
    snapshot_id             TEXT PRIMARY KEY NOT NULL CHECK (snapshot_id GLOB 'fx_?*'),
    base_currency           TEXT NOT NULL CHECK (base_currency GLOB '[A-Z][A-Z][A-Z]'),
    quote_currency          TEXT NOT NULL CHECK (quote_currency GLOB '[A-Z][A-Z][A-Z]'),
    rate_num                INTEGER NOT NULL CHECK (rate_num > 0),
    rate_den                INTEGER NOT NULL CHECK (rate_den > 0),
    rate_ref                TEXT NOT NULL CHECK (length(trim(rate_ref)) > 0),
    rate_timestamp          TEXT NOT NULL CHECK (length(trim(rate_timestamp)) > 0),
    rate_timestamp_epoch_ms INTEGER NOT NULL,
    stale_after_seconds     INTEGER NOT NULL CHECK (stale_after_seconds > 0),
    rounding_mode           TEXT NOT NULL DEFAULT 'half_away_from_zero' CHECK (rounding_mode = 'half_away_from_zero'),
    confirmed_by            TEXT NOT NULL CHECK (length(trim(confirmed_by)) > 0),
    audit_id                TEXT NOT NULL REFERENCES audit_events(audit_id),
    created_at              TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
    CHECK (base_currency <> quote_currency)
);

CREATE TRIGGER IF NOT EXISTS trg_fx_rate_snapshot_no_update BEFORE UPDATE ON fx_rate_snapshot
BEGIN SELECT RAISE(ABORT, 'fx_rate_snapshot is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_fx_rate_snapshot_no_delete BEFORE DELETE ON fx_rate_snapshot
BEGIN SELECT RAISE(ABORT, 'fx_rate_snapshot is immutable'); END;
