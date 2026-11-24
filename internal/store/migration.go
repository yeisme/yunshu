package store

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
)

func (s *Store) migrateOne(ctx context.Context) (bool, error) {
	// BEGIN IMMEDIATE excludes competing SQLite writers (including the other
	// shell). The snapshot runs outside this transaction on a read connection.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	v, err := migrationVersion(ctx, tx)
	if err != nil {
		return false, err
	}
	if v == schemaVersion {
		installed, err := hasAppSchema(ctx, tx)
		if err != nil {
			return false, err
		}
		if !installed {
			if err = ensureAppSchema(ctx, tx); err != nil {
				return false, err
			}
			if err = checkSQLite(ctx, tx); err != nil {
				return false, err
			}
		}
		return true, tx.Commit()
	}
	if v < 0 || v > schemaVersion {
		return false, fmt.Errorf("unsupported schema_version %d", v)
	}
	next := v + 1
	if v == 0 {
		next = schemaVersion
	}
	var m Manifest
	if v > 0 && s.path != ":memory:" {
		reader, err := sql.Open("sqlite", sqliteFileURI(s.path, "mode=ro&_pragma=busy_timeout(5000)"))
		if err != nil {
			return false, err
		}
		// Do not prune before the step succeeds. A failed step must retain its exact checkpoint.
		m, err = s.backup(ctx, reader, s.migrationBackupDir(), 0, &MigrationManifest{FromVersion: v, ToVersion: next, StartedAt: s.now().UTC()})
		reader.Close()
		if err != nil {
			return false, fmt.Errorf("backup before migration v%d: %w", v, err)
		}
	}
	if err = applyMigration(ctx, tx, v, next); err == nil {
		err = tx.Commit()
	}
	if err != nil && m.Path != "" {
		return false, fmt.Errorf("migration v%d to v%d failed: %w; recovery snapshot retained, from internal/: go run ./store/cmd/yunshu-backup restore -db %q -backup %q", v, next, err, s.path, m.Path)
	}
	if err != nil {
		return false, fmt.Errorf("migration v%d to v%d: %w", v, next, err)
	}
	// Rotate after the entire upgrade. Keep all checkpoints when a later step fails.
	return false, nil
}

func (s *Store) migrationBackupDir() string {
	return filepath.Join(filepath.Dir(s.path), filepath.Base(s.path)+".migration-backups")
}

func migrationVersion(ctx context.Context, tx *sql.Tx) (int, error) {
	var hasVersion bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_version')`).Scan(&hasVersion); err != nil {
		return 0, err
	}
	if hasVersion {
		v, err := readSchemaVersion(tx)
		if err != nil || v != 0 {
			return v, err
		}
	}
	// Refuse unversioned databases with data instead of treating them as fresh.
	var hasData bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name<>'schema_version' AND name NOT LIKE 'sqlite_%')`).Scan(&hasData); err != nil {
		return 0, err
	}
	if hasData {
		return 0, fmt.Errorf("unversioned database is not empty")
	}
	return 0, nil
}

func applyMigration(ctx context.Context, tx *sql.Tx, from, to int) error {
	var err error
	switch from {
	case 0:
		if _, err = tx.ExecContext(ctx, schemaSQL); err != nil {
			return err
		}
		if err = migrateV3(ctx, tx); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, schemaV4+"\n"+migrationV4+"\n"+schemaV5+"\n"+migrationV5+"\n"+schemaV6+"\n"+migrationV6); err != nil {
			return err
		}
		err = ensureAppSchema(ctx, tx)
	case 1:
		err = migrateV2(ctx, tx)
	case 2:
		err = migrateV3(ctx, tx)
	case 3:
		_, err = tx.ExecContext(ctx, schemaV4+"\n"+migrationV4)
	case 4:
		_, err = tx.ExecContext(ctx, schemaV5+"\n"+migrationV5)
	case 5:
		if _, err = tx.ExecContext(ctx, schemaV6+"\n"+migrationV6); err != nil {
			return err
		}
		err = ensureAppSchema(ctx, tx)
	}
	if err != nil {
		return err
	}
	if err = checkSQLite(ctx, tx); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO schema_version(version) VALUES(?)`, to)
	return err
}
