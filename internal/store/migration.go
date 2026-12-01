package store

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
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
		appInstalled, err := hasAppSchema(ctx, tx)
		if err != nil {
			return false, err
		}
		v7Installed, err := hasV7Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v8Installed, err := hasV8Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v9Installed, err := hasV9Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v10Installed, err := hasV10Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v11Installed, err := hasV11Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v12Installed, err := hasV12Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		if !appInstalled || !v7Installed || !v8Installed || !v9Installed || !v10Installed || !v11Installed || !v12Installed {
			// v7/v8/v9/v10 objects go last: ensureAppSchema may rebuild ledger_entries,
			// which drops the v7 ledger indexes.
			if err = ensureAppSchema(ctx, tx); err != nil {
				return false, err
			}
			if err = installV7(ctx, tx); err != nil {
				return false, err
			}
			if err = installV8(ctx, tx); err != nil {
				return false, err
			}
			if err = installV9(ctx, tx); err != nil {
				return false, err
			}
			if err = installV10(ctx, tx); err != nil {
				return false, err
			}
			if err = installV11(ctx, tx); err != nil {
				return false, err
			}
			if err = installV12(ctx, tx); err != nil {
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
		if err = ensureAppSchema(ctx, tx); err != nil {
			return err
		}
		if err = installV7(ctx, tx); err != nil {
			return err
		}
		if err = installV8(ctx, tx); err != nil {
			return err
		}
		if err = installV9(ctx, tx); err != nil {
			return err
		}
		if err = installV10(ctx, tx); err != nil {
			return err
		}
		if err = installV11(ctx, tx); err != nil {
			return err
		}
		err = installV12(ctx, tx)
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
	case 6:
		// A v6 file may predate the app-layer rewrite, which was installed at
		// v6 without a version bump; finish it before adding the v7 indexes.
		if err = ensureAppSchema(ctx, tx); err != nil {
			return err
		}
		err = installV7(ctx, tx)
	case 7:
		err = installV8(ctx, tx)
	case 8:
		err = installV9(ctx, tx)
	case 9:
		err = installV10(ctx, tx)
	case 10:
		err = installV11(ctx, tx)
	case 11:
		err = installV12(ctx, tx)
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

// installV7 idempotently adds the schema v7 objects: the MCP workflow tables
// and the hot-path ledger indexes. Run it after ensureAppSchema.
func installV7(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV7+"\n"+migrationV7)
	return err
}

// v7Objects names every table, index and trigger installV7 creates, parsed
// from the embedded DDL so the presence check cannot drift from it.
var v7Objects = createdObjectNames(schemaV7 + "\n" + migrationV7)

var createdObjectPattern = regexp.MustCompile(`(?i)\bCREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER)\s+IF\s+NOT\s+EXISTS\s+(\w+)`)

func createdObjectNames(ddl string) []string {
	var names []string
	for _, m := range createdObjectPattern.FindAllStringSubmatch(ddl, -1) {
		names = append(names, m[1])
	}
	return names
}

func hasV7Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v7Objects)
}

func installV8(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV8+"\n"+migrationV8)
	return err
}

var v8Objects = createdObjectNames(schemaV8 + "\n" + migrationV8)

func hasV8Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v8Objects)
}

func installV9(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV9+"\n"+migrationV9)
	return err
}

var v9Objects = createdObjectNames(schemaV9 + "\n" + migrationV9)

func hasV9Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v9Objects)
}

func installV10(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV10+"\n"+migrationV10)
	return err
}

var v10Objects = createdObjectNames(schemaV10 + "\n" + migrationV10)

func hasV10Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v10Objects)
}

func installV11(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV11+"\n"+migrationV11)
	return err
}

var v11Objects = createdObjectNames(schemaV11 + "\n" + migrationV11)

func hasV11Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v11Objects)
}

func installV12(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV12+"\n"+migrationV12)
	return err
}

var v12Objects = createdObjectNames(schemaV12 + "\n" + migrationV12)

func hasV12Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v12Objects)
}

func hasAllSQLiteObjects(ctx context.Context, tx *sql.Tx, names []string) (bool, error) {
	if len(names) == 0 {
		return true, nil
	}
	args := make([]any, len(names))
	for i, name := range names {
		args[i] = name
	}
	var count int
	err := tx.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_schema WHERE name IN (`+strings.TrimSuffix(strings.Repeat("?,", len(args)), ",")+`)`, args...).Scan(&count)
	return count == len(names), err
}

// workflowSchemaVersion is the first schema version whose migration installs
// the MCP workflow tables (schema_v7.sql).
const workflowSchemaVersion = 7

// EnsureWorkflowSchema makes the MCP workflow tables available inside tx. On a
// database at schema v7 or later it is one indexed schema_version read and
// runs no DDL. Databases never migrated to v7 (hand-built fixtures, a
// maintenance handle on an older file) get the idempotent DDL the workflows
// used to run in every transaction. A failed probe, such as a missing
// schema_version table, takes that path too; the DDL reports any real error.
func EnsureWorkflowSchema(ctx context.Context, tx *sql.Tx) error {
	var current bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM schema_version WHERE version >= ?)`, workflowSchemaVersion).Scan(&current); err == nil && current {
		return nil
	}
	_, err := tx.ExecContext(ctx, schemaV7)
	return err
}
