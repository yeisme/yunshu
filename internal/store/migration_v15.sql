-- v14 -> v15: add card_network to account and ledger_accounts.
ALTER TABLE account ADD COLUMN card_network TEXT NOT NULL DEFAULT '' CHECK (card_network IN ('', 'unionpay', 'visa', 'mastercard', 'amex', 'jcb', 'discover', 'unionpay_visa', 'unionpay_mastercard', 'unionpay_jcb', 'unionpay_amex'));
ALTER TABLE ledger_accounts ADD COLUMN card_network TEXT NOT NULL DEFAULT '' CHECK (card_network IN ('', 'unionpay', 'visa', 'mastercard', 'amex', 'jcb', 'discover', 'unionpay_visa', 'unionpay_mastercard', 'unionpay_jcb', 'unionpay_amex'));
