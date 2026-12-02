-- Schema v16: Configurable default fixed FX rates to CNY.
CREATE TABLE IF NOT EXISTS fx_default_rates (
    base_currency  TEXT PRIMARY KEY NOT NULL CHECK (base_currency GLOB '[A-Z][A-Z][A-Z]' AND base_currency != 'CNY'),
    quote_currency TEXT NOT NULL DEFAULT 'CNY' CHECK (quote_currency = 'CNY'),
    rate_num       INTEGER NOT NULL CHECK (typeof(rate_num) = 'integer' AND rate_num > 0),
    rate_den       INTEGER NOT NULL CHECK (typeof(rate_den) = 'integer' AND rate_den > 0),
    enabled        INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    updated_at     TEXT NOT NULL
);
