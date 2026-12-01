-- Schema v11: RFC-6 per-entry settlement (spec/money-and-currency.md §4.2).
-- The original ledger_entries amount/currency is never mutated; actual billed or FX-snapshot
-- settlements are appended here. A correction supersedes the prior row (superseded_at/by) and
-- keeps the full audit chain. superseded_by is deferred so a replacement can be inserted after
-- the prior row is marked inside the same transaction.
CREATE TABLE IF NOT EXISTS entry_settlement (
    settlement_id           TEXT PRIMARY KEY NOT NULL CHECK (settlement_id GLOB 'stl_?*'),
    entry_id                TEXT NOT NULL REFERENCES ledger_entries(entry_id),
    settlement_currency     TEXT NOT NULL CHECK (settlement_currency GLOB '[A-Z][A-Z][A-Z]'),
    settlement_amount_minor INTEGER NOT NULL CHECK (settlement_amount_minor >= 0),
    settlement_mode         TEXT NOT NULL CHECK (settlement_mode IN ('actual_billed','fx_snapshot')),
    settlement_date         TEXT NOT NULL CHECK (settlement_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    fx_snapshot_id          TEXT REFERENCES fx_rate_snapshot(snapshot_id),
    effective_rate_num      INTEGER NOT NULL CHECK (effective_rate_num > 0),
    effective_rate_den      INTEGER NOT NULL CHECK (effective_rate_den > 0),
    rate_ref                TEXT CHECK (rate_ref IS NULL OR length(trim(rate_ref)) > 0),
    source_ref              TEXT CHECK (source_ref IS NULL OR length(trim(source_ref)) > 0),
    audit_id                TEXT NOT NULL REFERENCES audit_events(audit_id),
    created_at              TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
    superseded_at           TEXT CHECK (superseded_at IS NULL OR length(trim(superseded_at)) > 0),
    superseded_by           TEXT REFERENCES entry_settlement(settlement_id) DEFERRABLE INITIALLY DEFERRED,
    CHECK (settlement_mode <> 'fx_snapshot' OR fx_snapshot_id IS NOT NULL),
    CHECK ((superseded_at IS NULL) = (superseded_by IS NULL))
);

-- At most one active settlement per (entry, settlement currency).
CREATE UNIQUE INDEX IF NOT EXISTS uq_entry_settlement_active ON entry_settlement(entry_id, settlement_currency) WHERE superseded_at IS NULL;

CREATE TRIGGER IF NOT EXISTS trg_entry_settlement_no_delete BEFORE DELETE ON entry_settlement
BEGIN
    SELECT RAISE(ABORT, 'entry_settlement is append-only; supersede instead of delete');
END;

-- Only a one-time superseded_at/superseded_by assignment is allowed; every other column is frozen.
CREATE TRIGGER IF NOT EXISTS trg_entry_settlement_supersede_only BEFORE UPDATE ON entry_settlement
WHEN OLD.superseded_at IS NOT NULL
  OR NEW.superseded_at IS NULL
  OR NEW.superseded_by IS NULL
  OR NEW.superseded_by = OLD.settlement_id
  OR NEW.settlement_id <> OLD.settlement_id
  OR NEW.entry_id <> OLD.entry_id
  OR NEW.settlement_currency <> OLD.settlement_currency
  OR NEW.settlement_amount_minor <> OLD.settlement_amount_minor
  OR NEW.settlement_mode <> OLD.settlement_mode
  OR NEW.settlement_date <> OLD.settlement_date
  OR NEW.fx_snapshot_id IS NOT OLD.fx_snapshot_id
  OR NEW.effective_rate_num <> OLD.effective_rate_num
  OR NEW.effective_rate_den <> OLD.effective_rate_den
  OR NEW.rate_ref IS NOT OLD.rate_ref
  OR NEW.source_ref IS NOT OLD.source_ref
  OR NEW.audit_id <> OLD.audit_id
  OR NEW.created_at <> OLD.created_at
BEGIN
    SELECT RAISE(ABORT, 'entry_settlement only allows one-time superseded_at/superseded_by');
END;
