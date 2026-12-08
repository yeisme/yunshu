CREATE TABLE IF NOT EXISTS investment_instrument (
    instrument_id TEXT PRIMARY KEY NOT NULL CHECK (instrument_id GLOB 'ins_?*'),
    symbol TEXT NOT NULL,
    market TEXT NOT NULL CHECK (market IN ('CN_A','CN_FUND','HK','US','CRYPTO','OTHER')),
    name TEXT NOT NULL,
    asset_class TEXT NOT NULL CHECK (asset_class IN ('equity','fixed_income','mixed','cash','other')),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    account_id TEXT NOT NULL REFERENCES account(account_id),
    linked_asset_id TEXT REFERENCES assets(asset_id),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
    UNIQUE(account_id,symbol,market)
);
CREATE TABLE IF NOT EXISTS investment_trade (
    trade_id TEXT PRIMARY KEY NOT NULL CHECK (trade_id GLOB 'trd_?*'),
    instrument_id TEXT NOT NULL REFERENCES investment_instrument(instrument_id),
    trade_type TEXT NOT NULL CHECK (trade_type IN ('buy','sell','dividend','split','fee','transfer_in','transfer_out')),
    trade_date TEXT NOT NULL,
    quantity_decimal TEXT NOT NULL,
    unit_price_minor INTEGER CHECK (unit_price_minor IS NULL OR (typeof(unit_price_minor)='integer' AND unit_price_minor>=0)),
    amount_minor INTEGER NOT NULL CHECK (typeof(amount_minor)='integer' AND (amount_minor>0 OR (amount_minor=0 AND trade_type IN ('split','transfer_in','transfer_out')))),
    fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (typeof(fee_minor)='integer' AND fee_minor>=0),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    linked_entry_id TEXT REFERENCES ledger_entries(entry_id),
    note TEXT NOT NULL DEFAULT '',
    voided_at TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS investment_quote_snapshot (
    quote_id TEXT PRIMARY KEY NOT NULL CHECK (quote_id GLOB 'quo_?*'),
    instrument_id TEXT NOT NULL REFERENCES investment_instrument(instrument_id),
    price_minor INTEGER NOT NULL CHECK (typeof(price_minor)='integer' AND price_minor>=0),
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    as_of TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual','csv','public_quote','mcp')),
    recorded_at TEXT NOT NULL
);
