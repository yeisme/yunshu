INSERT INTO ledger_entries (
    entry_id,occurred_at,business_date,amount_minor,currency,direction,account_id,category_id,
    merchant_name,note,status,pending_reason,confirmed_at,excluded_reason,dedupe_key,import_batch_id,
    lineage_id,external_ref,source_id,match_fingerprint,occurred_at_epoch_ms
)
SELECT e.entry_id,e.occurred_at,b.business_date,e.amount_minor,e.currency,e.direction,e.account_id,e.category_id,
    e.merchant_name,e.note,e.status,e.pending_reason,e.confirmed_at,e.excluded_reason,e.dedupe_key,e.import_batch_id,
    e.lineage_id,e.external_ref,b.source_id,b.match_fingerprint,b.occurred_at_epoch_ms
FROM temp.ledger_v1_rows e JOIN temp.ledger_v2_backfill b USING (entry_id);

INSERT INTO ledger_entry_metadata SELECT * FROM temp.ledger_v1_metadata;
DROP TABLE temp.ledger_v1_metadata;
DROP TABLE temp.ledger_v1_rows;
DROP TABLE temp.ledger_v2_backfill;
