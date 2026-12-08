CREATE INDEX IF NOT EXISTS idx_ledger_transfer_group ON ledger_entries(transfer_group_id) WHERE transfer_group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ledger_account_date ON ledger_entries(account_id,status,business_date);

CREATE TABLE IF NOT EXISTS subscription_charge_links (
    link_id TEXT PRIMARY KEY NOT NULL CHECK (link_id GLOB 'scl_?*'),
    subscription_id TEXT NOT NULL REFERENCES subscriptions(subscription_id),
    billing_cycle_key TEXT NOT NULL,
    entry_id TEXT NOT NULL REFERENCES ledger_entries(entry_id),
    booked_amount_minor INTEGER NOT NULL,
    currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
    booked_at TEXT NOT NULL,
    UNIQUE(subscription_id,billing_cycle_key)
);

-- Existing single-entry APIs may edit labels and notes but cannot change the
-- economics or void just one side of a transfer. VoidTransfer records each
-- leg's audit and revision in the same transaction before applying its void.
CREATE TRIGGER IF NOT EXISTS trg_transfer_pair_update BEFORE UPDATE ON ledger_entries
WHEN OLD.transfer_group_id IS NOT NULL AND (
    NEW.transfer_group_id IS NOT OLD.transfer_group_id OR NEW.transfer_role IS NOT OLD.transfer_role OR
    NEW.account_id <> OLD.account_id OR NEW.direction <> OLD.direction OR NEW.amount_minor <> OLD.amount_minor OR
    NEW.currency <> OLD.currency OR NEW.business_date <> OLD.business_date OR NEW.occurred_at <> OLD.occurred_at OR
    (NEW.status <> OLD.status AND (NEW.status <> 'voided' OR NOT EXISTS (
        SELECT 1 FROM changelog c JOIN audit_events a ON a.audit_id=c.audit_id
        WHERE c.entity_type='ledger_entry' AND c.entity_id=OLD.entry_id
          AND c.op='void' AND a.action='entry.transfer_void'
    )))
)
BEGIN
    SELECT RAISE(ABORT,'YUNSHU_INVALID_ARGUMENT: use VoidTransfer for a paired transfer');
END;
