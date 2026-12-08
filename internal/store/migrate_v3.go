package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/json"
	"fmt"
	"math/big"
	"strings"
)

//go:embed schema_v3.sql
var schemaV3 string

//go:embed migration_v3.sql
var migrationV3 string

//go:embed expand_writers_v3.sql
var expandWritersV3 string

type entryReconciliation struct {
	Count          int
	MinorSum       string
	DistinctDedupe int
	Hash           string
}

// Hash all persisted ledger columns and sidecar metadata in primary-key order.
// Sum with arbitrary-precision integers so a large ledger cannot overflow.
func reconcileEntries(ctx context.Context, tx *sql.Tx) (entryReconciliation, error) {
	var out entryReconciliation
	if err := tx.QueryRowContext(ctx, `SELECT count(*),count(DISTINCT dedupe_key) FROM ledger_entries`).Scan(&out.Count, &out.DistinctDedupe); err != nil {
		return out, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT e.amount_minor,e.entry_id,e.occurred_at,e.business_date,e.amount_minor,e.currency,e.direction,e.account_id,e.category_id,e.merchant_name,e.note,e.status,e.pending_reason,e.confirmed_at,e.excluded_reason,e.dedupe_key,e.import_batch_id,e.lineage_id,e.external_ref,e.source_id,e.match_fingerprint,e.occurred_at_epoch_ms,m.revision,m.source_refs FROM ledger_entries e LEFT JOIN ledger_entry_metadata m USING(entry_id) ORDER BY e.entry_id`)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return out, err
	}
	vals, dest := make([]any, len(cols)), make([]any, len(cols))
	var minor int64
	dest[0] = &minor
	for i := 1; i < len(vals); i++ {
		dest[i] = &vals[i]
	}
	var sum, amount big.Int
	hash := sha256.New()
	enc := json.NewEncoder(hash)
	for rows.Next() {
		if err := rows.Scan(dest...); err != nil {
			return out, err
		}
		sum.Add(&sum, amount.SetInt64(minor))
		if err := enc.Encode(vals[1:]); err != nil {
			return out, err
		}
	}
	out.MinorSum = sum.String()
	out.Hash = fmt.Sprintf("%x", hash.Sum(nil))
	return out, rows.Err()
}

// Swap only the FK targets on the existing columns. Both DDL and data copy are
// transactional; FK enforcement stays on and legacy catalogues remain intact.
func stageLedger(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TEMP TABLE ledger_expand_entries AS SELECT * FROM ledger_entries;
 CREATE TEMP TABLE ledger_expand_metadata AS SELECT * FROM ledger_entry_metadata;
 DROP TABLE ledger_entry_metadata;
 DROP TABLE ledger_entries;`)
	return err
}

func restoreLedger(ctx context.Context, tx *sql.Tx, ddl string) error {
	if _, err := tx.ExecContext(ctx, ddl); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO ledger_entries (`+entryColumns+`) SELECT `+entryColumns+` FROM temp.ledger_expand_entries;
 INSERT INTO ledger_entry_metadata SELECT * FROM temp.ledger_expand_metadata;
 DROP TABLE temp.ledger_expand_metadata;
 DROP TABLE temp.ledger_expand_entries;`)
	return err
}

func requireReconciliation(ctx context.Context, tx *sql.Tx, before entryReconciliation) error {
	after, err := reconcileEntries(ctx, tx)
	if err != nil {
		return err
	}
	if before != after {
		return fmt.Errorf("ledger reconciliation changed: before %+v, after %+v", before, after)
	}
	rows, err := tx.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return err
	}
	defer rows.Close()
	if rows.Next() {
		var table, parent string
		var rowid sql.NullInt64
		var fkid int
		if err := rows.Scan(&table, &rowid, &parent, &fkid); err != nil {
			return err
		}
		return fmt.Errorf("foreign_key_check: %s references %s (constraint %d)", table, parent, fkid)
	}
	return rows.Err()
}

func migrateV3(ctx context.Context, tx *sql.Tx) error {
	before, err := reconcileEntries(ctx, tx)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, schemaV3); err != nil {
		return err
	}
	if err = stageLedger(ctx, tx); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, migrationV3); err != nil {
		return err
	}
	var offender, category string
	err = tx.QueryRowContext(ctx, `SELECT e.entry_id,e.category_id FROM temp.ledger_expand_entries e LEFT JOIN category c USING(category_id) WHERE e.category_id IS NOT NULL AND c.category_id IS NULL ORDER BY e.entry_id LIMIT 1`).Scan(&offender, &category)
	if err == nil {
		return fmt.Errorf("entry %s has unmapped legacy category %q; resolve before migration", offender, category)
	}
	if err != sql.ErrNoRows {
		return err
	}
	ddl, err := v3LedgerDDL()
	if err != nil {
		return err
	}
	if err = restoreLedger(ctx, tx, ddl); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, expandWritersV3); err != nil {
		return err
	}
	return requireReconciliation(ctx, tx, before)
}

// V2 is the authoritative base definition; keep every check/index except for
// the two reference targets. Fail closed if the v2 DDL no longer matches.
func v3LedgerDDL() (string, error) {
	const old = "account_id TEXT NOT NULL REFERENCES ledger_accounts(account_id),\n    category_id TEXT REFERENCES ledger_categories(category_id),"
	const new = "account_id TEXT NOT NULL REFERENCES account(account_id) ON DELETE RESTRICT,\n    category_id TEXT REFERENCES category(category_id) ON DELETE RESTRICT,"
	normalized := strings.ReplaceAll(schemaSQL, "\r\n", "\n")
	if strings.Count(normalized, old) != 1 {
		return "", fmt.Errorf("v2 ledger FK definitions changed")
	}
	return strings.Replace(normalized, old, new, 1), nil
}

// DowngradeV2 restores the v2 ledger FK definitions and legacy read path. Call
// offline (with the app/web writers stopped); close this store before reopening
// it with the v2 binary. Reopening with the v3 binary upgrades it again.
// Refuse to discard normalized values which the legacy catalogues cannot hold.
func (s *Store) DowngradeV2(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	v, err := readSchemaVersion(tx)
	if err != nil {
		return err
	}
	if v == 2 {
		return tx.Commit()
	}
	if v != 3 {
		return fmt.Errorf("cannot downgrade schema version %d to v2", v)
	}
	if err = checkDowngradeV2(ctx, tx); err != nil {
		return err
	}
	before, err := reconcileEntries(ctx, tx)
	if err != nil {
		return err
	}
	if err = stageLedger(ctx, tx); err != nil {
		return err
	}
	if err = restoreLedger(ctx, tx, schemaSQL); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DROP TRIGGER expand_source_insert; DROP TRIGGER expand_source_update; DROP TRIGGER expand_account_insert;
 DROP TABLE migration_review_queue; DROP TABLE category; DROP TABLE account; DROP TABLE source;
 DELETE FROM schema_version WHERE version=3; INSERT OR IGNORE INTO schema_version VALUES(2);`); err != nil {
		return err
	}
	if err = requireReconciliation(ctx, tx, before); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.bumpWriteEpochLocked()
	return nil
}

func checkDowngradeV2(ctx context.Context, tx *sql.Tx) error {
	// Fixed system categories are reproducible. Reject v3-only values and changed
	// projections (notably credentials) rather than dropping them silently.
	var changed bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS (
 SELECT 1 FROM source s LEFT JOIN ledger_sources l USING(source_id) WHERE l.source_id IS NULL OR s.credential_ref IS NOT NULL OR s.metadata<>'{}'
 OR (s.name,s.source_type,s.last_success_at,s.coverage_start,s.coverage_end,s.status) IS NOT (l.name,l.source_type,l.last_success_at,l.coverage_start,l.coverage_end,l.status)
 UNION ALL
 SELECT 1 FROM account a LEFT JOIN ledger_accounts l USING(account_id) LEFT JOIN source s ON s.source_id=l.source_id WHERE l.account_id IS NULL OR a.opened_on IS NOT NULL OR a.closed_on IS NOT NULL OR a.last4 IS NOT NULL
 OR (a.name,a.account_type,a.institution,a.currency,a.status,a.source_id) IS NOT (l.name,l.account_type,l.institution,l.currency,l.status,s.source_id)
 UNION ALL
 SELECT 1 FROM category WHERE (name,kind,is_system,sort_order,status) IS NOT (
 CASE category_id WHEN 'cat_housing' THEN '居住' WHEN 'cat_food' THEN '餐饮' WHEN 'cat_transport' THEN '交通'
 WHEN 'cat_subscription' THEN '订阅' WHEN 'cat_cloud' THEN '云服务' WHEN 'cat_software' THEN '软件' WHEN 'cat_shopping' THEN '购物'
 WHEN 'cat_health' THEN '健康' WHEN 'cat_family' THEN '家庭' WHEN 'cat_other' THEN '其他' END,
 'expense',1,CASE category_id WHEN 'cat_housing' THEN 1 WHEN 'cat_food' THEN 2 WHEN 'cat_transport' THEN 3
 WHEN 'cat_subscription' THEN 4 WHEN 'cat_cloud' THEN 5 WHEN 'cat_software' THEN 6 WHEN 'cat_shopping' THEN 7
 WHEN 'cat_health' THEN 8 WHEN 'cat_family' THEN 9 WHEN 'cat_other' THEN 10 END,'active')
 )`).Scan(&changed)
	if err != nil {
		return err
	}
	if changed {
		return fmt.Errorf("downgrade would discard v3-only data; retain v3 and use legacy reads")
	}
	return nil
}
