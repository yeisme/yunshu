-- v6 -> v7: hot-path ledger indexes (docs/architecture-product-roadmap-claude-2026-11-29.md §3.3).
-- Installed after ensureAppSchema, whose ledger_entries rebuild recreates only
-- the indexes declared in ledgerEntriesAppDDL.

-- Per-category aggregates (category list and snapshots, merge) seek by
-- category_id and read status from the index.
CREATE INDEX IF NOT EXISTS idx_ledger_category ON ledger_entries(category_id, status);

-- Newest-first timeline pages read rows in index order instead of sorting the
-- whole ledger; the ascending Dataset read scans it backwards for the same reason.
CREATE INDEX IF NOT EXISTS idx_ledger_occurred ON ledger_entries(occurred_at_epoch_ms DESC, entry_id DESC);
