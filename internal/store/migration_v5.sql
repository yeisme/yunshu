-- v4 -> v5 is additive: legacy review tickets are not agent proposals and
-- are never backfilled. Keep the review/draft histories independent.
-- Idempotent repair of the expiry index after the new table is installed.
CREATE INDEX IF NOT EXISTS agent_draft_expiry ON agent_draft(expires_at_ms)
WHERE state IN ('proposed','awaiting_confirmation');
