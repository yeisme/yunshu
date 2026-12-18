package store

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

var perfFTSObjects = []string{
	"ledger_entries_fts",
	"ledger_entries_fts_ai",
	"ledger_entries_fts_ad",
	"ledger_entries_fts_au",
}

// EnsurePerfIndexes idempotently installs the v2.2 covering composite indexes,
// external-content FTS5 virtual table, maintenance triggers, and backfills
// existing ledger_entries rows when FTS5 was newly installed or repaired.
func EnsurePerfIndexes(ctx context.Context, db *sql.DB) error {
	return ensurePerformanceIndexes(ctx, db)
}

// Install after migration and repair, which can rebuild the indexed tables.
func ensurePerformanceIndexes(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	hadFTS, err := hasAllSQLiteObjects(ctx, tx, perfFTSObjects)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, schemaV22Perf); err != nil {
		return err
	}
	if !hadFTS {
		var hasRows bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_entries LIMIT 1)`).Scan(&hasRows); err != nil {
			return err
		}
		if hasRows {
			if _, err := tx.ExecContext(ctx, `INSERT INTO ledger_entries_fts(ledger_entries_fts) VALUES('rebuild')`); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

var createdObjectPattern = regexp.MustCompile(`(?i)\bCREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER)\s+IF\s+NOT\s+EXISTS\s+(\w+)`)

func createdObjectNames(ddl string) []string {
	var names []string
	for _, m := range createdObjectPattern.FindAllStringSubmatch(ddl, -1) {
		names = append(names, m[1])
	}
	return names
}

var (
	v7Objects  = createdObjectNames(schemaV7 + "\n" + migrationV7)
	v8Objects  = createdObjectNames(schemaV8 + "\n" + migrationV8)
	v9Objects  = createdObjectNames(schemaV9 + "\n" + migrationV9)
	v10Objects = createdObjectNames(schemaV10 + "\n" + migrationV10)
	v11Objects = createdObjectNames(schemaV11 + "\n" + migrationV11)
	v12Objects = createdObjectNames(schemaV12 + "\n" + migrationV12)
	v13Objects = createdObjectNames(schemaV13 + "\n" + migrationV13)
	v15Objects = createdObjectNames(schemaV15 + "\n" + migrationV15)
	v16Objects = createdObjectNames(schemaV16 + "\n" + migrationV16)
	v19Objects = createdObjectNames(schemaV19 + "\n" + migrationV19)
	v21Objects = createdObjectNames(schemaV21)
	v22Objects = createdObjectNames(schemaV22 + "\n" + migrationV22)
	v23Objects = createdObjectNames(schemaV23 + "\n" + migrationV23)
	v24Objects = createdObjectNames(schemaV24 + "\n" + migrationV24)
)

type schemaStep struct {
	version      int
	ddl          string
	colMigration string
	colTables    []string
	colBeforeDDL bool
	objects      []string
	reqCols      map[string][]string
	customCheck  func(context.Context, *sql.Tx) (bool, error)
	customInst   func(context.Context, *sql.Tx) error
}

func (st schemaStep) installed(ctx context.Context, tx *sql.Tx) (bool, error) {
	if st.customCheck != nil {
		return st.customCheck(ctx, tx)
	}
	if len(st.objects) > 0 {
		ok, err := hasAllSQLiteObjects(ctx, tx, st.objects)
		if err != nil || !ok {
			return ok, err
		}
	}
	return hasTableColumns(ctx, tx, st.reqCols)
}

func (st schemaStep) install(ctx context.Context, tx *sql.Tx) error {
	if st.customInst != nil {
		return st.customInst(ctx, tx)
	}
	if st.colBeforeDDL && st.colMigration != "" {
		if err := applyColumnMigration(ctx, tx, st.colMigration, st.colTables...); err != nil {
			return err
		}
	}
	if st.ddl != "" {
		if _, err := tx.ExecContext(ctx, st.ddl); err != nil {
			return err
		}
	}
	if !st.colBeforeDDL && st.colMigration != "" {
		return applyColumnMigration(ctx, tx, st.colMigration, st.colTables...)
	}
	return nil
}

var postAppSchemaSteps = []schemaStep{
	{version: 7, ddl: schemaV7 + "\n" + migrationV7, objects: v7Objects},
	{version: 8, ddl: schemaV8 + "\n" + migrationV8, objects: v8Objects},
	{version: 9, ddl: schemaV9 + "\n" + migrationV9, objects: v9Objects},
	{version: 10, ddl: schemaV10 + "\n" + migrationV10, objects: v10Objects},
	{version: 11, ddl: schemaV11 + "\n" + migrationV11, objects: v11Objects},
	{version: 12, ddl: schemaV12 + "\n" + migrationV12, objects: v12Objects},
	{
		version: 13, ddl: schemaV13, colMigration: migrationV13, colTables: []string{"assets", "liabilities"},
		objects: v13Objects,
		reqCols: map[string][]string{
			"assets":      {"name", "liquidity", "cost_minor", "valuation_source", "stale_after_days", "goal_id", "auto_inflow_minor", "note", "archived_at"},
			"liabilities": {"name", "short_term_minor", "annual_rate_bps", "apr_bps", "note", "archived_at"},
		},
	},
	{version: 14, ddl: schemaV14 + "\n" + migrationV14, objects: []string{"planning_baseline"}},
	{
		version: 15, ddl: schemaV15, colMigration: migrationV15, colTables: []string{"account", "ledger_accounts"},
		objects: v15Objects,
		reqCols: map[string][]string{"account": {"card_network"}, "ledger_accounts": {"card_network"}},
	},
	{version: 16, ddl: schemaV16 + "\n" + migrationV16, objects: v16Objects},
	{version: 17, customCheck: hasV17Schema, customInst: installV17},
	{version: 18, ddl: schemaV18 + "\n" + migrationV18, objects: []string{"category_budgets"}},
	{version: 19, ddl: schemaV19 + "\n" + migrationV19, objects: v19Objects},
	{
		version: 20, ddl: schemaV20, colMigration: migrationV20, colTables: []string{"category_budgets"},
		reqCols: map[string][]string{"category_budgets": {"currency", "rollover_mode"}},
	},
	{
		version: 21, ddl: schemaV21, colMigration: migrationV21, colTables: []string{"account", "ledger_entries"}, colBeforeDDL: true,
		objects: v21Objects,
		reqCols: map[string][]string{
			"account":        {"opening_balance_minor", "opening_balance_date", "balance_mode", "credit_limit_minor", "statement_day", "due_day", "include_in_net_worth"},
			"ledger_entries": {"transfer_group_id", "transfer_role"},
		},
	},
	{version: 22, ddl: schemaV22 + "\n" + migrationV22, objects: v22Objects},
	{version: 23, ddl: schemaV23 + "\n" + migrationV23, objects: v23Objects},
	{version: 24, ddl: schemaV24 + "\n" + migrationV24, objects: v24Objects},
}

func stepForVersion(version int) (schemaStep, bool) {
	for _, st := range postAppSchemaSteps {
		if st.version == version {
			return st, true
		}
	}
	return schemaStep{}, false
}

func installPostAppSteps(ctx context.Context, tx *sql.Tx) error {
	for _, st := range postAppSchemaSteps {
		if err := st.install(ctx, tx); err != nil {
			return err
		}
	}
	return nil
}

func hasV13Schema(ctx context.Context, tx *sql.Tx) (bool, error) {
	st, _ := stepForVersion(13)
	return st.installed(ctx, tx)
}

func installV18(ctx context.Context, tx *sql.Tx) error {
	st, _ := stepForVersion(18)
	return st.install(ctx, tx)
}

func (s *Store) migrateOne(ctx context.Context) (bool, error) {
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
		needsRepair := !appInstalled
		if !needsRepair {
			for _, st := range postAppSchemaSteps {
				ok, err := st.installed(ctx, tx)
				if err != nil {
					return false, err
				}
				if !ok {
					needsRepair = true
					break
				}
			}
		}
		if needsRepair {
			if !appInstalled {
				if err := repairCurrentAppObjects(ctx, tx); err != nil {
					return false, err
				}
			}
			if err = ensureAppSchema(ctx, tx); err != nil {
				return false, err
			}
			if err = installPostAppSteps(ctx, tx); err != nil {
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
		err = installPostAppSteps(ctx, tx)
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
	default:
		if from == 6 {
			if err = ensureAppSchema(ctx, tx); err != nil {
				return err
			}
		}
		if st, ok := stepForVersion(from + 1); ok {
			err = st.install(ctx, tx)
		}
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

func installV17(ctx context.Context, tx *sql.Tx) error {
	installed, err := hasV17Schema(ctx, tx)
	if err != nil || installed {
		return err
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
			tbl, col := strings.ToLower(fields[2]), strings.ToLower(fields[5])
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

func hasTableColumns(ctx context.Context, tx *sql.Tx, req map[string][]string) (bool, error) {
	for tbl, names := range req {
		cols, err := tableColumns(ctx, tx, tbl)
		if err != nil {
			return false, err
		}
		for _, name := range names {
			if !cols[name] {
				return false, nil
			}
		}
	}
	return true, nil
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

const workflowSchemaVersion = 7

// EnsureWorkflowSchema makes the MCP workflow tables available inside tx.
func EnsureWorkflowSchema(ctx context.Context, tx *sql.Tx) error {
	var current bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM schema_version WHERE version >= ?)`, workflowSchemaVersion).Scan(&current); err == nil && current {
		return nil
	}
	_, err := tx.ExecContext(ctx, schemaV7)
	return err
}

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
