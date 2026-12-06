CREATE INDEX IF NOT EXISTS idx_entry_splits_entry ON ledger_entry_splits(entry_id);
CREATE INDEX IF NOT EXISTS idx_entry_tags_tag ON ledger_entry_tags(tag_id,entry_id);
CREATE TRIGGER IF NOT EXISTS trg_split_parent_amount BEFORE UPDATE OF amount_minor ON ledger_entries
WHEN OLD.amount_minor<>NEW.amount_minor AND EXISTS(SELECT 1 FROM ledger_entry_splits WHERE entry_id=OLD.entry_id)
BEGIN
    SELECT RAISE(ABORT,'YUNSHU_INVALID_ARGUMENT: amount conflicts with saved entry splits');
END;
