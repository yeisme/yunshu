-- v8 -> v9: cashflow lookup indexes (RFC-1).
CREATE INDEX IF NOT EXISTS idx_balance_snapshot_account ON account_balance_snapshot(account_id, as_of_epoch_ms);
CREATE INDEX IF NOT EXISTS idx_recurring_cashflow_status ON recurring_cashflow(status, cadence);
