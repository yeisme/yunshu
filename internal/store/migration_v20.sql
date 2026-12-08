-- v19 -> v20 preserves the currency and rollover behavior of existing budgets.
ALTER TABLE category_budgets ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY';
ALTER TABLE category_budgets ADD COLUMN rollover_mode TEXT NOT NULL DEFAULT 'none' CHECK (rollover_mode IN ('none', 'carry_surplus'));
