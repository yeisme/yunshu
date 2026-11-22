-- Legacy-side writers continue to populate the normalized catalogues. V3-only
-- fields are never overwritten by these compatibility triggers.
CREATE TRIGGER expand_source_insert AFTER INSERT ON ledger_sources BEGIN
    INSERT INTO source(source_id,name,source_type,last_success_at,coverage_start,coverage_end,status)
    VALUES(NEW.source_id,NEW.name,NEW.source_type,NEW.last_success_at,NEW.coverage_start,NEW.coverage_end,NEW.status)
    ON CONFLICT(source_id) DO NOTHING;

    UPDATE account SET source_id=NEW.source_id
    WHERE source_id IS NULL AND account_id IN (
        SELECT entity_id FROM migration_review_queue WHERE entity_type='account' AND missing_source_id=NEW.source_id
    );
    DELETE FROM migration_review_queue WHERE missing_source_id=NEW.source_id;
END;

CREATE TRIGGER expand_source_update AFTER UPDATE ON ledger_sources BEGIN
    INSERT INTO source(source_id,name,source_type,last_success_at,coverage_start,coverage_end,status)
    VALUES(NEW.source_id,NEW.name,NEW.source_type,NEW.last_success_at,NEW.coverage_start,NEW.coverage_end,NEW.status)
    ON CONFLICT(source_id) DO UPDATE SET
        name=CASE WHEN OLD.name IS NOT NEW.name THEN NEW.name ELSE source.name END,
        source_type=CASE WHEN OLD.source_type IS NOT NEW.source_type THEN NEW.source_type ELSE source.source_type END,
        last_success_at=CASE WHEN OLD.last_success_at IS NOT NEW.last_success_at THEN NEW.last_success_at ELSE source.last_success_at END,
        coverage_start=CASE WHEN OLD.coverage_start IS NOT NEW.coverage_start THEN NEW.coverage_start ELSE source.coverage_start END,
        coverage_end=CASE WHEN OLD.coverage_end IS NOT NEW.coverage_end THEN NEW.coverage_end ELSE source.coverage_end END,
        status=CASE WHEN OLD.status IS NOT NEW.status THEN NEW.status ELSE source.status END;
END;

CREATE TRIGGER expand_account_insert AFTER INSERT ON ledger_accounts BEGIN
    INSERT INTO account(account_id,name,account_type,institution,currency,status,source_id)
    VALUES(NEW.account_id,NEW.name,NEW.account_type,NEW.institution,NEW.currency,NEW.status,
        (SELECT source_id FROM source WHERE source_id=NEW.source_id))
    ON CONFLICT(account_id) DO NOTHING;

    INSERT INTO migration_review_queue(entity_type,entity_id,missing_source_id)
    SELECT 'account',NEW.account_id,NEW.source_id
    WHERE NEW.source_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM source WHERE source_id=NEW.source_id)
    ON CONFLICT(entity_type,entity_id) DO NOTHING;
END;

CREATE TRIGGER expand_entry_insert AFTER INSERT ON ledger_entries BEGIN
    INSERT INTO migration_review_queue(entity_type,entity_id,missing_source_id)
    SELECT 'ledger_entry',NEW.entry_id,NEW.source_id
    WHERE NOT EXISTS(SELECT 1 FROM source WHERE source_id=NEW.source_id)
    ON CONFLICT(entity_type,entity_id) DO NOTHING;
END;
