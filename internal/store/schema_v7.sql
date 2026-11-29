-- Schema v7: tables behind the MCP C-level workflows (spec/agent-api.md §3).
-- Moved verbatim from internal/app/confirmation.go, where ensureMCPWorkflowSchema
-- used to run all of it inside every workflow write transaction. Migration v7
-- installs it once; store.EnsureWorkflowSchema replays it only for databases
-- that were never migrated to v7. Every statement is IF NOT EXISTS because v6
-- databases that ran a workflow already hold these objects, and their rows.
CREATE TABLE IF NOT EXISTS app_confirmation_tokens (
    token_id TEXT PRIMARY KEY NOT NULL CHECK (token_id GLOB 'ctok_?*'),
    token_hash TEXT NOT NULL UNIQUE,
    action TEXT NOT NULL CHECK (length(trim(action)) > 0),
    target_id TEXT NOT NULL CHECK (length(trim(target_id)) > 0),
    expected_revision INTEGER NOT NULL CHECK (expected_revision > 0),
    summary_hash TEXT NOT NULL CHECK (length(trim(summary_hash)) > 0),
    issued_by TEXT NOT NULL CHECK (length(trim(issued_by)) > 0),
    entrypoint TEXT NOT NULL CHECK (entrypoint IN ('native','webview','cli','ui')),
    issued_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    consumed_at TEXT,
    consumed_audit_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_app_confirm_target ON app_confirmation_tokens(action, target_id);

CREATE TABLE IF NOT EXISTS app_workflow_drafts (
    draft_id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('subscription_change','anomaly_triage','amortization_apply','investment_reconcile')),
    target_id TEXT NOT NULL CHECK (length(trim(target_id)) > 0),
    base_revision INTEGER NOT NULL DEFAULT 1 CHECK (base_revision > 0),
    state TEXT NOT NULL CHECK (state IN ('pending','applied','rejected','expired')),
    idempotency_key TEXT NOT NULL,
    actor_type TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    entrypoint TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
    audit_id TEXT NOT NULL REFERENCES audit_events(audit_id),
    applied_audit_id TEXT REFERENCES audit_events(audit_id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(kind, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_app_workflow_drafts_target ON app_workflow_drafts(kind, target_id, state);

CREATE TABLE IF NOT EXISTS subscription_lifecycle_events (
    event_id TEXT PRIMARY KEY NOT NULL CHECK (event_id GLOB 'subevt_?*'),
    subscription_id TEXT NOT NULL REFERENCES subscriptions(subscription_id),
    change_draft_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('pause','cancel','change_plan','record_price')),
    effective_at TEXT NOT NULL,
    reason TEXT NOT NULL,
    before_json TEXT NOT NULL CHECK (json_valid(before_json)),
    after_json TEXT NOT NULL CHECK (json_valid(after_json)),
    revision_before INTEGER NOT NULL CHECK (revision_before > 0),
    revision_after INTEGER NOT NULL CHECK (revision_after > 0),
    audit_id TEXT NOT NULL REFERENCES audit_events(audit_id),
    occurred_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS sub_lifecycle_events_no_update BEFORE UPDATE ON subscription_lifecycle_events
BEGIN SELECT RAISE(ABORT, 'subscription lifecycle event is immutable'); END;
CREATE TRIGGER IF NOT EXISTS sub_lifecycle_events_no_delete BEFORE DELETE ON subscription_lifecycle_events
BEGIN SELECT RAISE(ABORT, 'subscription lifecycle event is immutable'); END;

CREATE TABLE IF NOT EXISTS anomaly_triage_records (
    triage_record_id TEXT PRIMARY KEY NOT NULL CHECK (triage_record_id GLOB 'trgr_?*'),
    case_id TEXT NOT NULL REFERENCES event_cases(case_id),
    triage_draft_id TEXT NOT NULL,
    disposition TEXT NOT NULL CHECK (disposition IN ('ignore','link','split','request_review')),
    links_json TEXT NOT NULL CHECK (json_type(links_json) = 'array'),
    note TEXT,
    before_json TEXT NOT NULL CHECK (json_valid(before_json)),
    after_json TEXT NOT NULL CHECK (json_valid(after_json)),
    revision_before INTEGER NOT NULL CHECK (revision_before > 0),
    revision_after INTEGER NOT NULL CHECK (revision_after > 0),
    audit_id TEXT NOT NULL REFERENCES audit_events(audit_id),
    occurred_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS anomaly_triage_no_update BEFORE UPDATE ON anomaly_triage_records
BEGIN SELECT RAISE(ABORT, 'anomaly triage record is immutable'); END;
CREATE TRIGGER IF NOT EXISTS anomaly_triage_no_delete BEFORE DELETE ON anomaly_triage_records
BEGIN SELECT RAISE(ABORT, 'anomaly triage record is immutable'); END;

CREATE TABLE IF NOT EXISTS amortization_slices (
    slice_id TEXT PRIMARY KEY NOT NULL CHECK (slice_id GLOB 'am_?*'),
    draft_id TEXT NOT NULL,
    source_entry_id TEXT NOT NULL REFERENCES ledger_entries(entry_id),
    slice_index INTEGER NOT NULL CHECK (slice_index >= 0),
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL CHECK (period_end >= period_start),
    amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    method TEXT NOT NULL CHECK (method IN ('straight_line','custom')),
    schedule_hash TEXT NOT NULL,
    remainder_minor INTEGER NOT NULL DEFAULT 0 CHECK (remainder_minor >= 0),
    status TEXT NOT NULL CHECK (status IN ('preview','applied','voided')),
    source_refs TEXT NOT NULL CHECK (json_type(source_refs) = 'array'),
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_amortization_slices_source ON amortization_slices(source_entry_id, status);
CREATE INDEX IF NOT EXISTS idx_amortization_slices_draft ON amortization_slices(draft_id);
