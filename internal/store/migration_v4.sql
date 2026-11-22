-- Existing pending ledger entries stay pending. Old import batches do not
-- encode a frozen preview/receipt, so do not manufacture historical jobs.
INSERT INTO review_queue(review_id,draft_id,pending_reason,status,evidence_refs,revision,created_at,updated_at)
SELECT 'review_'||e.entry_id,e.entry_id,e.pending_reason,'pending',json_array(e.lineage_id),m.revision,l.imported_at,l.imported_at
FROM ledger_entries e JOIN ledger_entry_metadata m USING(entry_id) JOIN lineage_records l USING(lineage_id)
WHERE e.status='pending' AND NOT EXISTS (SELECT 1 FROM review_queue r WHERE r.draft_id=e.entry_id)
ON CONFLICT(review_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS review_audit_detail (
    audit_id TEXT PRIMARY KEY NOT NULL REFERENCES audit_events(audit_id),
    detail TEXT NOT NULL CHECK(json_valid(detail))
);
CREATE TRIGGER IF NOT EXISTS review_audit_detail_no_update BEFORE UPDATE ON review_audit_detail
BEGIN SELECT RAISE(ABORT,'audit detail is immutable'); END;
CREATE TRIGGER IF NOT EXISTS review_audit_detail_no_delete BEFORE DELETE ON review_audit_detail
BEGIN SELECT RAISE(ABORT,'audit detail is immutable'); END;
