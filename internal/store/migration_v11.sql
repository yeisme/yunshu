-- v10 -> v11: per-entry settlement lookup indexes (RFC-6).
CREATE INDEX IF NOT EXISTS idx_entry_settlement_entry ON entry_settlement(entry_id, created_at);
CREATE INDEX IF NOT EXISTS idx_entry_settlement_snapshot ON entry_settlement(fx_snapshot_id) WHERE fx_snapshot_id IS NOT NULL;
