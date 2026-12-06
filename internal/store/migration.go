package store

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

// Install after migration and repair, which can rebuild the indexed tables.
func ensurePerformanceIndexes(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `
		CREATE INDEX IF NOT EXISTS idx_ledger_status_dir_date ON ledger_entries(status, direction, business_date);
		CREATE INDEX IF NOT EXISTS idx_ledger_status_cur_date ON ledger_entries(status, currency, business_date);
		CREATE INDEX IF NOT EXISTS idx_planning_tasks_due_prio ON planning_tasks(status, due_date, priority);
		CREATE INDEX IF NOT EXISTS idx_category_budgets_active_month ON category_budgets(enabled, month, scope);
	`); err != nil {
		return err
	}
	return tx.Commit()
}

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
		v13Installed, err := hasV13Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v14Installed, err := hasV14Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v15Installed, err := hasV15Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v16Installed, err := hasV16Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v17Installed, err := hasV17Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v18Installed, err := hasV18Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v19Installed, err := hasV19Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v20Installed, err := hasV20Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v21Installed, err := hasV21Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v22Installed, err := hasV22Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		v23Installed, err := hasV23Schema(ctx, tx)
		if err != nil {
			return false, err
		}
		needsRepair := !v23Installed || !v22Installed || !v21Installed || !appInstalled || !v7Installed || !v8Installed || !v9Installed || !v10Installed || !v11Installed || !v12Installed || !v13Installed || !v14Installed || !v15Installed || !v16Installed || !v17Installed || !v18Installed || !v19Installed || !v20Installed
		if needsRepair {
			// v7/v8/v9/v10 objects go last: ensureAppSchema may rebuild ledger_entries,
			// which drops the v7 ledger indexes.
			if !appInstalled {
				if err := repairCurrentAppObjects(ctx, tx); err != nil {
					return false, err
				}
			}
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
			if err = installV13(ctx, tx); err != nil {
				return false, err
			}
			if err = installV14(ctx, tx); err != nil {
				return false, err
			}
			if err = installV15(ctx, tx); err != nil {
				return false, err
			}
			if err = installV16(ctx, tx); err != nil {
				return false, err
			}
			if err = installV17(ctx, tx); err != nil {
				return false, err
			}
			if err = installV18(ctx, tx); err != nil {
				return false, err
			}
			if err = installV19(ctx, tx); err != nil {
				return false, err
			}
			if err = installV20(ctx, tx); err != nil {
				return false, err
			}
			if err = installV21(ctx, tx); err != nil {
				return false, err
			}
			if err = installV22(ctx, tx); err != nil {
				return false, err
			}
			if err = installV23(ctx, tx); err != nil {
				return false, err
			}
			if err = checkSQLite(ctx, tx); err != nil {
				return false, err
			}
		}
		if err = tx.Commit(); err != nil {
			return false, err
		}
		if needsRepair {
			s.bumpWriteEpochLocked()
		}
		return true, nil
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
		if err = tx.Commit(); err == nil {
			s.bumpWriteEpochLocked()
		}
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
		if err = installV12(ctx, tx); err != nil {
			return err
		}
		if err = installV13(ctx, tx); err != nil {
			return err
		}
		if err = installV14(ctx, tx); err != nil {
			return err
		}
		if err = installV15(ctx, tx); err != nil {
			return err
		}
		if err = installV16(ctx, tx); err != nil {
			return err
		}
		if err = installV17(ctx, tx); err != nil {
			return err
		}
		if err = installV18(ctx, tx); err != nil {
			return err
		}
		if err = installV19(ctx, tx); err != nil {
			return err
		}
		if err = installV20(ctx, tx); err != nil {
			return err
		}
		if err = installV21(ctx, tx); err != nil {
			return err
		}
		if err = installV22(ctx, tx); err != nil {
			return err
		}
		err = installV23(ctx, tx)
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
	case 12:
		err = installV13(ctx, tx)
	case 13:
		err = installV14(ctx, tx)
	case 14:
		err = installV15(ctx, tx)
	case 15:
		err = installV16(ctx, tx)
	case 16:
		err = installV17(ctx, tx)
	case 17:
		err = installV18(ctx, tx)
	case 18:
		err = installV19(ctx, tx)
	case 19:
		err = installV20(ctx, tx)
	case 20:
		err = installV21(ctx, tx)
	case 21:
		err = installV22(ctx, tx)
	case 22:
		err = installV23(ctx, tx)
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

var (
	v13AssetColumns = []string{
		"name", "liquidity", "cost_minor", "valuation_source",
		"stale_after_days", "goal_id", "auto_inflow_minor", "note", "archived_at",
	}
	v13LiabilityColumns = []string{
		"name", "short_term_minor", "annual_rate_bps", "apr_bps", "note", "archived_at",
	}
)

var v13Objects = createdObjectNames(schemaV13 + "\n" + migrationV13)

func installV13(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, schemaV13); err != nil {
		return err
	}
	return applyColumnMigration(ctx, tx, migrationV13, "assets", "liabilities")
}

func hasV13Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	ok, err := hasAllSQLiteObjects(ctx, tx, v13Objects)
	if err != nil || !ok {
		return ok, err
	}
	assetCols, err := tableColumns(ctx, tx, "assets")
	if err != nil {
		return false, err
	}
	for _, col := range v13AssetColumns {
		if !assetCols[col] {
			return false, nil
		}
	}
	liabCols, err := tableColumns(ctx, tx, "liabilities")
	if err != nil {
		return false, err
	}
	for _, col := range v13LiabilityColumns {
		if !liabCols[col] {
			return false, nil
		}
	}
	return true, nil
}

func installV14(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV14+"\n"+migrationV14)
	return err
}

func hasV14Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, []string{"planning_baseline"})
}

var v15Objects = createdObjectNames(schemaV15 + "\n" + migrationV15)

func installV15(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, schemaV15); err != nil {
		return err
	}
	return applyColumnMigration(ctx, tx, migrationV15, "account", "ledger_accounts")
}

// SQLite lacks ADD COLUMN IF NOT EXISTS. Check each column independently so
// both version upgrades and repairs can run against partially installed schemas.
func applyColumnMigration(ctx context.Context, tx *sql.Tx, migration string, tables ...string) error {
	cols := map[string]map[string]bool{}
	for _, tbl := range tables {
		c, err := tableColumns(ctx, tx, tbl)
		if err != nil {
			return err
		}
		cols[tbl] = c
	}
	for _, rawStmt := range strings.Split(migration, ";") {
		stmt := stripSQLComments(rawStmt)
		if stmt == "" {
			continue
		}
		fields := strings.Fields(stmt)
		if len(fields) >= 6 &&
			strings.EqualFold(fields[0], "ALTER") &&
			strings.EqualFold(fields[1], "TABLE") &&
			strings.EqualFold(fields[3], "ADD") &&
			strings.EqualFold(fields[4], "COLUMN") {
			tbl := strings.ToLower(fields[2])
			col := strings.ToLower(fields[5])
			if cols[tbl][col] {
				continue
			}
			if _, err := tx.ExecContext(ctx, stmt); err != nil {
				return err
			}
			if cols[tbl] != nil {
				cols[tbl][col] = true
			}
			continue
		}
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

func hasV15Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	ok, err := hasAllSQLiteObjects(ctx, tx, v15Objects)
	if err != nil || !ok {
		return ok, err
	}
	for _, tbl := range []string{"account", "ledger_accounts"} {
		c, err := tableColumns(ctx, tx, tbl)
		if err != nil {
			return false, err
		}
		if !c["card_network"] {
			return false, nil
		}
	}
	return true, nil
}

var v16Objects = createdObjectNames(schemaV16 + "\n" + migrationV16)

func installV16(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV16+"\n"+migrationV16)
	return err
}

func hasV16Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v16Objects)
}

func installV17(ctx context.Context, tx *sql.Tx) error {
	installed, err := hasV17Schema(ctx, tx)
	if err != nil {
		return err
	}
	if installed {
		return nil
	}
	var hasTable bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='entity_appearance')`).Scan(&hasTable); err != nil {
		return err
	}
	if !hasTable {
		_, err := tx.ExecContext(ctx, schemaV17)
		return err
	}
	_, err = tx.ExecContext(ctx, migrationV17)
	return err
}

func hasV17Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	ok, err := hasAllSQLiteObjects(ctx, tx, []string{"entity_appearance", "idx_entity_appearance_type_id"})
	if err != nil || !ok {
		return ok, err
	}
	var ddl sql.NullString
	if err := tx.QueryRowContext(ctx, `SELECT sql FROM sqlite_schema WHERE type='table' AND name='entity_appearance'`).Scan(&ddl); err != nil {
		return false, err
	}
	return ddl.Valid && strings.Contains(ddl.String, "'venture'"), nil
}

func installV18(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV18+"\n"+migrationV18)
	return err
}

func hasV18Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, []string{"category_budgets"})
}

var v19Objects = createdObjectNames(schemaV19 + "\n" + migrationV19)

func installV19(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV19+"\n"+migrationV19)
	return err
}

func hasV19Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v19Objects)
}

func installV20(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, schemaV20); err != nil {
		return err
	}
	return applyColumnMigration(ctx, tx, migrationV20, "category_budgets")
}

func hasV20Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	cols, err := tableColumns(ctx, tx, "category_budgets")
	return cols["currency"] && cols["rollover_mode"], err
}

func tableColumns(ctx context.Context, tx *sql.Tx, table string) (map[string]bool, error) {
	rows, err := tx.QueryContext(ctx, `PRAGMA table_info(`+table+`)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols := make(map[string]bool)
	for rows.Next() {
		var cid, notnull, pk int
		var name, typ string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notnull, &dflt, &pk); err != nil {
			return nil, err
		}
		cols[strings.ToLower(name)] = true
	}
	return cols, rows.Err()
}

func stripSQLComments(raw string) string {
	var b strings.Builder
	for _, line := range strings.Split(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "--") {
			continue
		}
		if b.Len() > 0 {
			b.WriteByte('\n')
		}
		b.WriteString(trimmed)
	}
	return strings.TrimSpace(b.String())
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

// Once the ledger supports voiding, repairing guard triggers must not run
// the old v6 rebuild: that would discard transfer roles and void metadata.
func repairCurrentAppObjects(ctx context.Context, tx *sql.Tx) error {
	cols, err := tableColumns(ctx, tx, "ledger_entry_metadata")
	if err != nil || !cols["voided_at"] {
		return err
	}
	const guardStart = "CREATE TRIGGER ledger_entries_no_delete"
	_, guards, found := strings.Cut(ledgerEntriesAppDDL, guardStart)
	if !found {
		return fmt.Errorf("missing ledger guard DDL")
	}
	ddl := strings.ReplaceAll(guardStart+guards, "CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ")
	_, err = tx.ExecContext(ctx, ddl+appSchemaSQL)
	return err
}

func installV21(ctx context.Context, tx *sql.Tx) error {
	if err := applyColumnMigration(ctx, tx, migrationV21, "account", "ledger_entries"); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, schemaV21)
	return err
}

var v21Objects = createdObjectNames(schemaV21)

func hasV21Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	for table, names := range map[string][]string{
		"account":        {"opening_balance_minor", "opening_balance_date", "balance_mode", "credit_limit_minor", "statement_day", "due_day", "include_in_net_worth"},
		"ledger_entries": {"transfer_group_id", "transfer_role"},
	} {
		cols, err := tableColumns(ctx, tx, table)
		if err != nil {
			return false, err
		}
		for _, name := range names {
			if !cols[name] {
				return false, nil
			}
		}
	}
	return hasAllSQLiteObjects(ctx, tx, v21Objects)
}

var v22Objects = createdObjectNames(schemaV22 + "\n" + migrationV22)

func hasV22Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v22Objects)
}
func installV22(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV22+"\n"+migrationV22)
	return err
}

var v23Objects = createdObjectNames(schemaV23 + "\n" + migrationV23)

func hasV23Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	return hasAllSQLiteObjects(ctx, tx, v23Objects)
}
func installV23(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, schemaV23+"\n"+migrationV23)
	return err
}
