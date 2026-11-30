-- Schema v10: RFC-2 reimbursement claims, append-only items with tombstones, and immutable settlements.
-- Confirmed ledger_entries rows are never mutated by reimbursement state transitions.
CREATE TABLE IF NOT EXISTS reimbursement_claim (
    claim_id     TEXT PRIMARY KEY NOT NULL CHECK (claim_id GLOB 'rc_?*'),
    title        TEXT NOT NULL CHECK (length(trim(title)) > 0),
    counterparty TEXT,
    currency     TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    status       TEXT NOT NULL CHECK (status IN ('draft','submitted','partially_settled','settled','rejected','written_off')),
    submitted_on TEXT CHECK (submitted_on IS NULL OR submitted_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    revision     INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at   TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
    updated_at   TEXT NOT NULL CHECK (length(trim(updated_at)) > 0)
);

-- Append-only claim items: removal sets removed_at/removed_audit_id tombstones rather than physical DELETE.
CREATE TABLE IF NOT EXISTS reimbursement_claim_item (
    claim_id         TEXT NOT NULL REFERENCES reimbursement_claim(claim_id),
    entry_id         TEXT NOT NULL REFERENCES ledger_entries(entry_id),
    claimed_minor    INTEGER NOT NULL CHECK (claimed_minor > 0),
    fx_snapshot_id   TEXT REFERENCES fx_rate_snapshot(snapshot_id),
    added_at         TEXT NOT NULL CHECK (length(trim(added_at)) > 0),
    audit_id         TEXT NOT NULL REFERENCES audit_events(audit_id),
    removed_at       TEXT,
    removed_audit_id TEXT REFERENCES audit_events(audit_id),
    PRIMARY KEY (claim_id, entry_id, added_at)
);

CREATE TRIGGER IF NOT EXISTS trg_reimb_item_no_delete BEFORE DELETE ON reimbursement_claim_item
BEGIN
    SELECT RAISE(ABORT, 'reimbursement_claim_item is append-only; use removed_at tombstone');
END;

CREATE TRIGGER IF NOT EXISTS trg_reimb_item_tombstone_only BEFORE UPDATE ON reimbursement_claim_item
WHEN OLD.removed_at IS NOT NULL
  OR NEW.claim_id <> OLD.claim_id
  OR NEW.entry_id <> OLD.entry_id
  OR NEW.claimed_minor <> OLD.claimed_minor
  OR COALESCE(NEW.fx_snapshot_id, '') <> COALESCE(OLD.fx_snapshot_id, '')
  OR NEW.added_at <> OLD.added_at
  OR NEW.audit_id <> OLD.audit_id
  OR NEW.removed_at IS NULL
  OR length(trim(NEW.removed_at)) = 0
  OR NEW.removed_audit_id IS NULL
  OR length(trim(NEW.removed_audit_id)) = 0
BEGIN
    SELECT RAISE(ABORT, 'reimbursement_claim_item only allows one-time removed_at tombstone');
END;

-- Immutable settlement links associating incoming entries with reimbursement claims.
CREATE TABLE IF NOT EXISTS reimbursement_settlement (
    settlement_id  TEXT PRIMARY KEY NOT NULL CHECK (settlement_id GLOB 'rs_?*'),
    claim_id       TEXT NOT NULL REFERENCES reimbursement_claim(claim_id),
    entry_id       TEXT NOT NULL REFERENCES ledger_entries(entry_id),
    settled_minor  INTEGER NOT NULL CHECK (settled_minor > 0),
    fx_snapshot_id TEXT REFERENCES fx_rate_snapshot(snapshot_id),
    settled_on     TEXT NOT NULL CHECK (settled_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    audit_id       TEXT NOT NULL REFERENCES audit_events(audit_id),
    created_at     TEXT NOT NULL CHECK (length(trim(created_at)) > 0)
);

CREATE TRIGGER IF NOT EXISTS trg_reimb_settlement_no_update BEFORE UPDATE ON reimbursement_settlement
BEGIN
    SELECT RAISE(ABORT, 'reimbursement_settlement is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_reimb_settlement_no_delete BEFORE DELETE ON reimbursement_settlement
BEGIN
    SELECT RAISE(ABORT, 'reimbursement_settlement is immutable');
END;
