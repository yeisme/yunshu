ALTER TABLE account ADD COLUMN opening_balance_minor INTEGER;
ALTER TABLE account ADD COLUMN opening_balance_date TEXT;
ALTER TABLE account ADD COLUMN balance_mode TEXT NOT NULL DEFAULT 'manual' CHECK (balance_mode IN ('computed_from_ledger','manual'));
ALTER TABLE account ADD COLUMN credit_limit_minor INTEGER CHECK (credit_limit_minor IS NULL OR credit_limit_minor >= 0);
ALTER TABLE account ADD COLUMN statement_day INTEGER CHECK (statement_day IS NULL OR statement_day BETWEEN 1 AND 28);
ALTER TABLE account ADD COLUMN due_day INTEGER CHECK (due_day IS NULL OR due_day BETWEEN 1 AND 28);
ALTER TABLE account ADD COLUMN include_in_net_worth INTEGER NOT NULL DEFAULT 1 CHECK (include_in_net_worth IN (0,1));
ALTER TABLE ledger_entries ADD COLUMN transfer_group_id TEXT;
ALTER TABLE ledger_entries ADD COLUMN transfer_role TEXT CHECK (transfer_role IS NULL OR transfer_role IN ('outflow','inflow'));
