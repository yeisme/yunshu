-- v7 -> v8: explicit multi-currency FX snapshot lookup index (RFC-4).
-- Ascending rate_timestamp_epoch_ms pairs with implicit rowid ASC so backward index scan satisfies
-- ORDER BY rate_timestamp_epoch_ms DESC, rowid DESC LIMIT 1 with no TEMP B-TREE.
CREATE INDEX IF NOT EXISTS idx_fx_lookup ON fx_rate_snapshot(base_currency, quote_currency, rate_timestamp_epoch_ms);
