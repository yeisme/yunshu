-- Schema v20: monthly and recurring limits in the budget currency.
CREATE TABLE IF NOT EXISTS category_budgets (
    budget_id     TEXT PRIMARY KEY NOT NULL CHECK (budget_id GLOB 'bdg_?*'),
    scope         TEXT NOT NULL CHECK (scope IN ('overall', 'category')),
    category_id   TEXT NOT NULL DEFAULT '',
    month         TEXT NOT NULL DEFAULT 'default',
    limit_minor   INTEGER NOT NULL CHECK (typeof(limit_minor) = 'integer' AND limit_minor > 0),
    warn_pct      INTEGER NOT NULL DEFAULT 80 CHECK (warn_pct >= 1 AND warn_pct <= 100),
    enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    updated_at    TEXT NOT NULL,
    currency      TEXT NOT NULL DEFAULT 'CNY',
    rollover_mode TEXT NOT NULL DEFAULT 'none' CHECK (rollover_mode IN ('none', 'carry_surplus')),
    UNIQUE(scope, category_id, month)
);
