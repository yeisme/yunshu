-- Invoked under the writer transaction after the existing ledger and metadata
-- have been staged in TEMP tables. IDs, amounts, raw labels and lineage are not rewritten.
INSERT INTO category (category_id,name,kind,is_system,sort_order,status) VALUES
    ('cat_housing','居住','expense',1,1,'active'),
    ('cat_food','餐饮','expense',1,2,'active'),
    ('cat_transport','交通','expense',1,3,'active'),
    ('cat_subscription','订阅','expense',1,4,'active'),
    ('cat_cloud','云服务','expense',1,5,'active'),
    ('cat_software','软件','expense',1,6,'active'),
    ('cat_shopping','购物','expense',1,7,'active'),
    ('cat_health','健康','expense',1,8,'active'),
    ('cat_family','家庭','expense',1,9,'active'),
    ('cat_other','其他','expense',1,10,'active')
ON CONFLICT(category_id) DO NOTHING;

-- Keep the v2 FK catalogue ready for downgrade, including categories first used in v3.
INSERT OR IGNORE INTO ledger_categories(category_id) SELECT category_id FROM category;

INSERT INTO source(source_id,name,source_type,last_success_at,coverage_start,coverage_end,status)
SELECT source_id,name,source_type,last_success_at,coverage_start,coverage_end,status
FROM ledger_sources WHERE true
ON CONFLICT(source_id) DO NOTHING;

INSERT INTO account(account_id,name,account_type,institution,currency,status,source_id)
SELECT a.account_id,a.name,a.account_type,a.institution,a.currency,a.status,s.source_id
FROM ledger_accounts a LEFT JOIN source s ON s.source_id=a.source_id WHERE true
ON CONFLICT(account_id) DO NOTHING;

INSERT INTO migration_review_queue
SELECT 'account',a.account_id,a.source_id
FROM ledger_accounts a LEFT JOIN source s ON s.source_id=a.source_id
WHERE a.source_id IS NOT NULL AND s.source_id IS NULL
ON CONFLICT(entity_type,entity_id) DO NOTHING;

INSERT INTO migration_review_queue
SELECT 'ledger_entry',e.entry_id,e.source_id
FROM temp.ledger_expand_entries e LEFT JOIN source s ON s.source_id=e.source_id
WHERE s.source_id IS NULL
ON CONFLICT(entity_type,entity_id) DO NOTHING;
