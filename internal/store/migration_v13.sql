-- v12 -> v13: extend assets and liabilities and add valuation/balance-sheet indexes.
ALTER TABLE assets ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE assets ADD COLUMN liquidity TEXT NOT NULL DEFAULT 'T+1';
ALTER TABLE assets ADD COLUMN cost_minor INTEGER CHECK (cost_minor IS NULL OR (typeof(cost_minor) = 'integer' AND cost_minor >= 0));
ALTER TABLE assets ADD COLUMN valuation_source TEXT NOT NULL DEFAULT 'statement';
ALTER TABLE assets ADD COLUMN stale_after_days INTEGER CHECK (stale_after_days IS NULL OR stale_after_days >= 0);
ALTER TABLE assets ADD COLUMN goal_id TEXT;
ALTER TABLE assets ADD COLUMN auto_inflow_minor INTEGER;
ALTER TABLE assets ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE assets ADD COLUMN archived_at TEXT;

ALTER TABLE liabilities ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE liabilities ADD COLUMN short_term_minor INTEGER CHECK (short_term_minor IS NULL OR (typeof(short_term_minor) = 'integer' AND short_term_minor >= 0));
ALTER TABLE liabilities ADD COLUMN annual_rate_bps INTEGER;
ALTER TABLE liabilities ADD COLUMN apr_bps INTEGER;
ALTER TABLE liabilities ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE liabilities ADD COLUMN archived_at TEXT;

CREATE INDEX IF NOT EXISTS idx_asset_valuation_history_asset ON asset_valuation_history(asset_id, valuation_at DESC, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_assets_archived ON assets(archived_at);
CREATE INDEX IF NOT EXISTS idx_liabilities_archived ON liabilities(archived_at);
