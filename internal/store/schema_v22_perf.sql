-- v2.2.0 SQLite 100x Turbo Engine: covering composite indexes and external-content FTS5.
-- Idempotent and safe to run on every Store.Migrate / OpenStore without bumping schema_version.

-- Existing hot-path indexes (retained for backward compatibility).
CREATE INDEX IF NOT EXISTS idx_ledger_status_dir_date ON ledger_entries(status, direction, business_date);
CREATE INDEX IF NOT EXISTS idx_ledger_status_cur_date ON ledger_entries(status, currency, business_date);
CREATE INDEX IF NOT EXISTS idx_planning_tasks_due_prio ON planning_tasks(status, due_date, priority);
CREATE INDEX IF NOT EXISTS idx_category_budgets_active_month ON category_budgets(enabled, month, scope);

-- v2.2 covering composite indexes eliminating full-table scans & TEMP B-TREE sorts.
CREATE INDEX IF NOT EXISTS idx_ledger_status_date_amt ON ledger_entries(status, business_date DESC, occurred_at_epoch_ms DESC, amount_minor);
CREATE INDEX IF NOT EXISTS idx_ledger_status_occurred ON ledger_entries(status, occurred_at_epoch_ms DESC, entry_id DESC, amount_minor);
CREATE INDEX IF NOT EXISTS idx_ledger_occurred_amt ON ledger_entries(occurred_at_epoch_ms DESC, entry_id DESC, amount_minor);
CREATE INDEX IF NOT EXISTS idx_ledger_amt_status ON ledger_entries(amount_minor, status, business_date);
CREATE INDEX IF NOT EXISTS idx_ledger_cat_status_date ON ledger_entries(category_id, status, business_date);
CREATE INDEX IF NOT EXISTS idx_ledger_dir_status_date ON ledger_entries(direction, status, business_date);
CREATE INDEX IF NOT EXISTS idx_ledger_date_status_dir_amt ON ledger_entries(business_date, status, direction, category_id, amount_minor, currency);

-- External-content FTS5 trigram index for O(log N) Chinese + English substring search.
-- Uses external content='ledger_entries' so trigger maintenance uses FTS5 'delete'
-- commands (zero DELETE FROM statements) and avoids duplicating text columns on disk.
CREATE VIRTUAL TABLE IF NOT EXISTS ledger_entries_fts USING fts5(
    merchant_name,
    note,
    category_id,
    account_id,
    content='ledger_entries',
    content_rowid='rowid',
    tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS ledger_entries_fts_ai AFTER INSERT ON ledger_entries BEGIN
    INSERT INTO ledger_entries_fts(rowid, merchant_name, note, category_id, account_id)
    VALUES (new.rowid, new.merchant_name, new.note, new.category_id, new.account_id);
END;

CREATE TRIGGER IF NOT EXISTS ledger_entries_fts_ad AFTER DELETE ON ledger_entries BEGIN
    INSERT INTO ledger_entries_fts(ledger_entries_fts, rowid, merchant_name, note, category_id, account_id)
    VALUES ('delete', old.rowid, old.merchant_name, old.note, old.category_id, old.account_id);
END;

CREATE TRIGGER IF NOT EXISTS ledger_entries_fts_au AFTER UPDATE OF merchant_name, note, category_id, account_id ON ledger_entries BEGIN
    INSERT INTO ledger_entries_fts(ledger_entries_fts, rowid, merchant_name, note, category_id, account_id)
    VALUES ('delete', old.rowid, old.merchant_name, old.note, old.category_id, old.account_id);
    INSERT INTO ledger_entries_fts(rowid, merchant_name, note, category_id, account_id)
    VALUES (new.rowid, new.merchant_name, new.note, new.category_id, new.account_id);
END;
