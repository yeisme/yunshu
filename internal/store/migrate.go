package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"yunshu/internal/model"
)

// backupV1 runs while the migration holds a RESERVED writer lock and before it
// changes v1 tables. VACUUM INTO copies a consistent snapshot, including WAL.
// Keep each backup in a new private directory; never overwrite a prior backup.
func (s *Store) backupV1(ctx context.Context) error {
	if s.path == ":memory:" {
		return nil
	}
	dir, err := os.MkdirTemp(filepath.Dir(s.path), filepath.Base(s.path)+".v1-backup-")
	if err != nil {
		return err
	}
	keep := false
	defer func() {
		if !keep {
			_ = os.RemoveAll(dir)
		}
	}()
	dst := filepath.Join(dir, "yunshu-v1.db")
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(s.path), RawQuery: "mode=ro&_pragma=busy_timeout(5000)"}
	reader, err := sql.Open("sqlite", u.String())
	if err != nil {
		return err
	}
	defer reader.Close()
	if _, err = reader.ExecContext(ctx, `VACUUM INTO ?`, dst); err != nil {
		return err
	}
	copyDB, err := sql.Open("sqlite", dst)
	if err != nil {
		return err
	}
	var result string
	err = copyDB.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&result)
	closeErr := copyDB.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if result != "ok" {
		return fmt.Errorf("backup integrity_check: %s", result)
	}
	f, err := os.OpenFile(dst, os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if err = f.Chmod(0600); err != nil {
		return err
	}
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	meta, err := json.MarshalIndent(map[string]any{"migration_id": filepath.Base(dir), "from_version": 1, "to_version": 2, "backup_ref": filepath.Base(dst), "db_hash_before": fmt.Sprintf("sha256:%x", h.Sum(nil)), "started_at": time.Now().Format(time.RFC3339)}, "", "  ")
	if err != nil {
		return err
	}
	manifest, err := os.OpenFile(filepath.Join(dir, "manifest.json"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = manifest.Write(meta)
	if err == nil {
		err = manifest.Sync()
	}
	closeErr = manifest.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	for _, path := range []string{dir, filepath.Dir(dir)} {
		d, err := os.Open(path)
		if err != nil {
			return err
		}
		syncErr := d.Sync()
		closeErr := d.Close()
		if syncErr != nil {
			return syncErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	keep = true
	return nil
}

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
