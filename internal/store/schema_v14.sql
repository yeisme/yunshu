-- Schema v14: Manual planning cashflow baseline for real goals engine.
CREATE TABLE IF NOT EXISTS planning_baseline (
    baseline_id                TEXT PRIMARY KEY NOT NULL CHECK (baseline_id = 'default'),
    monthly_income_minor       INTEGER CHECK (monthly_income_minor IS NULL OR (typeof(monthly_income_minor) = 'integer' AND monthly_income_minor >= 0)),
    monthly_expense_minor      INTEGER CHECK (monthly_expense_minor IS NULL OR (typeof(monthly_expense_minor) = 'integer' AND monthly_expense_minor >= 0)),
    monthly_debt_service_minor INTEGER CHECK (monthly_debt_service_minor IS NULL OR (typeof(monthly_debt_service_minor) = 'integer' AND monthly_debt_service_minor >= 0)),
    currency                   TEXT NOT NULL DEFAULT 'CNY' CHECK (length(currency) = 3),
    note                       TEXT NOT NULL DEFAULT '',
    updated_at                 TEXT NOT NULL
);
