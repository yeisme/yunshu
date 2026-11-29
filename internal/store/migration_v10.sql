-- v9 -> v10: reimbursement claim/item/settlement lookup indexes (RFC-2).
CREATE INDEX IF NOT EXISTS idx_reimb_claim_status ON reimbursement_claim(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_reimb_item_entry ON reimbursement_claim_item(entry_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reimb_item_claim ON reimbursement_claim_item(claim_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reimb_settlement_claim ON reimbursement_settlement(claim_id);
CREATE INDEX IF NOT EXISTS idx_reimb_settlement_entry ON reimbursement_settlement(entry_id);
