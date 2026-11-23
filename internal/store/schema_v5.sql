CREATE TABLE IF NOT EXISTS agent_draft (
    draft_id TEXT PRIMARY KEY NOT NULL CHECK (draft_id GLOB 'drf_?*'),
    tool_name TEXT NOT NULL,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user','agent','scheduler','system','rule')),
    actor_id TEXT NOT NULL CHECK (length(trim(actor_id)) > 0),
    entrypoint TEXT NOT NULL CHECK (entrypoint IN ('native','webview','cli','mcp','scheduler','ui')),
    permission_used TEXT NOT NULL CHECK (permission_used IN ('R','D','C')),
    payload_json TEXT NOT NULL CHECK (json_type(payload_json) = 'object'),
    target_kind TEXT NOT NULL CHECK (target_kind IN ('ledger_entry','subscription','anomaly')),
    target_hash TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('proposed','awaiting_confirmation','applied','rejected','expired')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    applied_at TEXT,
    audit_id TEXT UNIQUE REFERENCES audit_events(audit_id),
    idempotency_key TEXT NOT NULL UNIQUE,
    ticket_id TEXT UNIQUE,
    ticket_token_hash TEXT UNIQUE,
    ticket_summary_hash TEXT,
    ticket_issued_at TEXT,
    ticket_revision INTEGER,
    receipt_json TEXT CHECK (json_type(receipt_json) = 'object'),
    CHECK ((state='applied') = (applied_at IS NOT NULL)),
    CHECK ((state='applied') = (audit_id IS NOT NULL)),
    CHECK ((state='applied') = (receipt_json IS NOT NULL)),
    CHECK ((ticket_id IS NULL) = (ticket_token_hash IS NULL)),
    CHECK ((ticket_id IS NULL) = (ticket_summary_hash IS NULL)),
    CHECK ((ticket_id IS NULL) = (ticket_issued_at IS NULL)),
    CHECK ((ticket_id IS NULL) = (ticket_revision IS NULL)),
    CHECK (state NOT IN ('awaiting_confirmation','applied') OR ticket_id IS NOT NULL)
);

CREATE TRIGGER IF NOT EXISTS agent_draft_initial_state BEFORE INSERT ON agent_draft
WHEN NEW.state <> 'proposed' OR NEW.revision <> 1 OR NEW.ticket_id IS NOT NULL OR NEW.permission_used <> 'D'
BEGIN SELECT RAISE(ABORT,'YUNSHU_INVALID_DRAFT_STATE'); END;

CREATE TRIGGER IF NOT EXISTS agent_draft_transition BEFORE UPDATE ON agent_draft
WHEN NEW.revision <> OLD.revision+1 OR NOT (
    (OLD.state='proposed' AND NEW.state IN ('awaiting_confirmation','rejected','expired')) OR
    (OLD.state='awaiting_confirmation' AND NEW.state IN ('applied','rejected','expired'))
) BEGIN SELECT RAISE(ABORT,'YUNSHU_INVALID_DRAFT_STATE'); END;

-- Freeze the proposal and issued ticket; approval cannot be transferred to a
-- different payload or actor. Terminal rows retain the replay receipt.
CREATE TRIGGER IF NOT EXISTS agent_draft_frozen BEFORE UPDATE ON agent_draft
WHEN NEW.draft_id IS NOT OLD.draft_id OR NEW.tool_name IS NOT OLD.tool_name
  OR NEW.payload_json IS NOT OLD.payload_json OR NEW.target_kind IS NOT OLD.target_kind
  OR NEW.target_hash IS NOT OLD.target_hash OR NEW.actor_id IS NOT OLD.actor_id
  OR NEW.actor_type IS NOT OLD.actor_type OR NEW.entrypoint IS NOT OLD.entrypoint
  OR NEW.permission_used IS NOT OLD.permission_used OR NEW.idempotency_key IS NOT OLD.idempotency_key
  OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at
  OR NEW.expires_at_ms IS NOT OLD.expires_at_ms
  OR (OLD.ticket_id IS NOT NULL AND (
      NEW.ticket_id IS NOT OLD.ticket_id OR NEW.ticket_token_hash IS NOT OLD.ticket_token_hash
      OR NEW.ticket_summary_hash IS NOT OLD.ticket_summary_hash OR NEW.ticket_issued_at IS NOT OLD.ticket_issued_at
      OR NEW.ticket_revision IS NOT OLD.ticket_revision))
BEGIN SELECT RAISE(ABORT,'YUNSHU_INVALID_DRAFT_STATE'); END;

CREATE TRIGGER IF NOT EXISTS agent_draft_no_delete BEFORE DELETE ON agent_draft
BEGIN SELECT RAISE(ABORT,'YUNSHU_INVALID_DRAFT_STATE'); END;

-- Optional caller request keys are claimed in addition to the deterministic
-- content key. Both aliases resolve to the same immutable proposal.
CREATE TABLE IF NOT EXISTS agent_draft_request_key (
    scope_key TEXT PRIMARY KEY NOT NULL,
    draft_id TEXT NOT NULL REFERENCES agent_draft(draft_id)
);
