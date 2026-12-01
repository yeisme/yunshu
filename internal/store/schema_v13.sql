-- Schema v13: Extended assets/liabilities metadata and append-only asset_valuation_history.
CREATE TABLE IF NOT EXISTS assets (
    asset_id TEXT PRIMARY KEY NOT NULL CHECK (asset_id GLOB 'ast_?*'),
    asset_type TEXT NOT NULL CHECK (asset_type IN ('security','cash','property','other')),
    account_id TEXT NOT NULL REFERENCES ledger_accounts(account_id),
    asset_class TEXT CHECK (asset_class IN ('cash','fixed_income','equity','mixed','locked','self_use')),
    quantity_decimal TEXT,
    market_value_minor INTEGER CHECK (typeof(market_value_minor) = 'integer' AND market_value_minor >= 0 OR market_value_minor IS NULL),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    valuation_status TEXT NOT NULL CHECK (valuation_status IN ('observed','stale','unavailable','pending')),
    valuation_at TEXT,
    valuation_source_id TEXT REFERENCES ledger_sources(source_id),
    name TEXT NOT NULL DEFAULT '',
    liquidity TEXT NOT NULL DEFAULT 'T+1',
    cost_minor INTEGER CHECK (cost_minor IS NULL OR (typeof(cost_minor) = 'integer' AND cost_minor >= 0)),
    valuation_source TEXT NOT NULL DEFAULT 'statement',
    stale_after_days INTEGER CHECK (stale_after_days IS NULL OR stale_after_days >= 0),
    goal_id TEXT,
    auto_inflow_minor INTEGER,
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    UNIQUE(account_id, asset_id)
);

CREATE TABLE IF NOT EXISTS liabilities (
    liability_id TEXT PRIMARY KEY NOT NULL CHECK (liability_id GLOB 'lia_?*'),
    account_id TEXT REFERENCES ledger_accounts(account_id),
    liability_type TEXT NOT NULL CHECK (liability_type IN ('mortgage','auto_loan','credit_card','consumer_loan','bnpl','other')),
    principal_minor INTEGER CHECK (typeof(principal_minor) = 'integer' AND principal_minor >= 0 OR principal_minor IS NULL),
    billed_minor INTEGER CHECK (typeof(billed_minor) = 'integer' AND billed_minor >= 0 OR billed_minor IS NULL),
    unbilled_minor INTEGER CHECK (typeof(unbilled_minor) = 'integer' AND unbilled_minor >= 0 OR unbilled_minor IS NULL),
    unbilled_known INTEGER NOT NULL CHECK (unbilled_known IN (0,1)),
    repayment TEXT CHECK (json_type(repayment) = 'object'),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    link_status TEXT NOT NULL CHECK (link_status IN ('linked','manual','unlinked')),
    due_on TEXT,
    name TEXT NOT NULL DEFAULT '',
    short_term_minor INTEGER CHECK (short_term_minor IS NULL OR (typeof(short_term_minor) = 'integer' AND short_term_minor >= 0)),
    annual_rate_bps INTEGER,
    apr_bps INTEGER,
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    CHECK ((unbilled_known = 0 AND unbilled_minor IS NULL) OR (unbilled_known = 1 AND unbilled_minor IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS asset_valuation_history (
    valuation_id TEXT PRIMARY KEY NOT NULL CHECK (valuation_id GLOB 'val_?*'),
    asset_id TEXT NOT NULL REFERENCES assets(asset_id),
    market_value_minor INTEGER NOT NULL CHECK (typeof(market_value_minor) = 'integer' AND market_value_minor >= 0),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    cny_equivalent_minor INTEGER CHECK (cny_equivalent_minor IS NULL OR typeof(cny_equivalent_minor) = 'integer'),
    fx_rate_num INTEGER,
    fx_rate_den INTEGER,
    valuation_at TEXT NOT NULL,
    valuation_source TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    recorded_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS trg_asset_valuation_history_no_update BEFORE UPDATE ON asset_valuation_history
BEGIN
    SELECT RAISE(ABORT, 'asset_valuation_history is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_asset_valuation_history_no_delete BEFORE DELETE ON asset_valuation_history
BEGIN
    SELECT RAISE(ABORT, 'asset_valuation_history is append-only');
END;
