CREATE INDEX IF NOT EXISTS idx_trade_instrument_date ON investment_trade(instrument_id, trade_date);
CREATE INDEX IF NOT EXISTS idx_quote_instrument_date ON investment_quote_snapshot(instrument_id, as_of DESC);
CREATE INDEX IF NOT EXISTS idx_instrument_linked_asset ON investment_instrument(linked_asset_id) WHERE linked_asset_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS trg_quote_no_update BEFORE UPDATE ON investment_quote_snapshot BEGIN SELECT RAISE(ABORT,'immutable quote'); END;
CREATE TRIGGER IF NOT EXISTS trg_quote_no_delete BEFORE DELETE ON investment_quote_snapshot BEGIN SELECT RAISE(ABORT,'immutable quote'); END;
CREATE TRIGGER IF NOT EXISTS trg_trade_no_delete BEFORE DELETE ON investment_trade BEGIN SELECT RAISE(ABORT,'immutable trade'); END;
CREATE TRIGGER IF NOT EXISTS trg_trade_immutable BEFORE UPDATE OF trade_id,instrument_id,trade_type,trade_date,quantity_decimal,unit_price_minor,amount_minor,fee_minor,currency,linked_entry_id,note,created_at ON investment_trade BEGIN SELECT RAISE(ABORT,'immutable trade'); END;
CREATE TRIGGER IF NOT EXISTS trg_trade_void_once BEFORE UPDATE OF voided_at ON investment_trade WHEN OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL BEGIN SELECT RAISE(ABORT,'immutable void'); END;
