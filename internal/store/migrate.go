package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"yunshu/internal/model"
)

func migrateV2(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `CREATE TEMP TABLE ledger_v2_backfill (entry_id TEXT PRIMARY KEY, business_date TEXT, source_id TEXT, match_fingerprint TEXT, occurred_at_epoch_ms INTEGER)`); err != nil {
		return err
	}
	var expected int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM ledger_entries`).Scan(&expected); err != nil {
		return err
	}
	if err := backfillLedger(ctx, tx); err != nil {
		return err
	}
	// Rebuild the table to remove SQLite's autoindex for the v1 inline UNIQUE.
	// Drop the child first so foreign_keys stays ON throughout the migration.
	if _, err := tx.ExecContext(ctx, `CREATE TEMP TABLE ledger_v1_rows AS SELECT * FROM ledger_entries;
 CREATE TEMP TABLE ledger_v1_metadata AS SELECT * FROM ledger_entry_metadata;
 DROP TABLE ledger_entry_metadata;
 DROP TABLE ledger_entries;`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, schemaSQL); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, migrationV2Copy); err != nil {
		return err
	}
	var actual int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM ledger_entries`).Scan(&actual); err != nil {
		return err
	}
	if actual != expected {
		return fmt.Errorf("entry count changed from %d to %d", expected, actual)
	}
	rows, err := tx.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return err
	}
	defer rows.Close()
	if rows.Next() {
		return fmt.Errorf("foreign_key_check found orphaned rows")
	}
	return rows.Err()
}

func backfillLedger(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `SELECT e.entry_id,e.occurred_at,e.amount_minor,e.currency,e.direction,e.merchant_name,l.source_id FROM ledger_entries e JOIN lineage_records l USING(lineage_id)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO temp.ledger_v2_backfill VALUES(?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for rows.Next() {
		var e model.LedgerEntry
		var source string
		if err := rows.Scan(&e.EntryID, &e.OccurredAt, &e.AmountMinor, &e.Currency, &e.Direction, &e.MerchantName, &source); err != nil {
			return err
		}
		at, err := time.Parse(time.RFC3339, e.OccurredAt)
		if err != nil {
			return fmt.Errorf("invalid occurred_at for %s: %w", e.EntryID, err)
		}
		e.BusinessDate = at.In(model.Shanghai).Format(time.DateOnly)
		if _, err := stmt.ExecContext(ctx, e.EntryID, e.BusinessDate, source, matchFingerprint(e), at.UnixMilli()); err != nil {
			return err
		}
	}
	return rows.Err()
}
