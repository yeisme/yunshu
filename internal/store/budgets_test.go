package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestBudgetsSchemaConstraintsAndArchiveRestore(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	const insert = `INSERT INTO category_budgets(budget_id,scope,limit_minor,updated_at) VALUES(?,?,?,'test')`
	for _, bad := range []struct {
		id, scope  string
		limitMinor int64
	}{
		{"bad_id", "overall", 10}, {"bdg_bad", "both", 10}, {"bdg_zero", "overall", 0}, {"bdg_negative", "overall", -1},
	} {
		if _, err := s.db.Exec(insert, bad.id, bad.scope, bad.limitMinor); err == nil {
			t.Fatalf("invalid row accepted: %+v", bad)
		}
	}
	if _, err := s.db.Exec(insert, "bdg_fraction", "overall", "1.25"); err == nil {
		t.Fatal("fractional limit_minor accepted")
	}
	execSQL(t, s.db, insert, "bdg_keep", "overall", 12345)
	if _, err := s.db.Exec(insert, "bdg_dup", "overall", 100); err == nil {
		t.Fatal("duplicate overall/default accepted")
	}
	for _, update := range []string{"warn_pct=0", "warn_pct=101", "enabled=2", "rollover_mode='carry_debt'"} {
		if _, err := s.db.Exec(`UPDATE category_budgets SET ` + update); err == nil {
			t.Fatalf("invalid update accepted: %s", update)
		}
	}
	m, err := s.ExportArchiveBundle(ctx, t.TempDir())
	if err != nil || m.RowCounts["category_budgets"] != 1 {
		t.Fatalf("archive row counts %v, err=%v", m.RowCounts, err)
	}
	execSQL(t, s.db, `UPDATE category_budgets SET enabled=0,limit_minor=7`)
	restored, err := s.RestoreArchiveBundle(ctx, m.Path)
	if err != nil || restored.RowCounts["category_budgets"] != 1 {
		t.Fatalf("restore row counts %v, err=%v", restored.RowCounts, err)
	}
	checkCount(t, s, `SELECT count(*) FROM category_budgets WHERE budget_id='bdg_keep' AND scope='overall' AND category_id='' AND month='default' AND limit_minor=12345 AND warn_pct=80 AND enabled=1`, 1)
}

func TestMigrateV19BudgetRolloverAndRestore(t *testing.T) {
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := t.Context()
	for range 18 {
		if done, err := s.migrateOne(ctx); done || err != nil {
			t.Fatalf("prepare v19: done=%v err=%v", done, err)
		}
	}
	execSQL(t, s.db, `INSERT INTO category_budgets(budget_id,scope,limit_minor,updated_at) VALUES('bdg_legacy','overall',5000,'legacy')`)
	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("version=%d err=%v, want %d", v, err, schemaVersion)
	}
	const legacyRow = `SELECT count(*) FROM category_budgets WHERE budget_id='bdg_legacy' AND limit_minor=5000 AND currency='CNY' AND rollover_mode='none'`
	checkCount(t, s, legacyRow, 1)
	files := migrationFiles(t, s, 19)
	if len(files) != 1 {
		t.Fatalf("v19 backups: %v", files)
	}
	path := filepath.Join(t.TempDir(), "restored.db")
	if err := RestoreTo(path, files[0]); err != nil {
		t.Fatal(err)
	}
	restored, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	checkCount(t, restored, legacyRow, 1)

	// Repair either missing column without overwriting its populated sibling.
	execSQL(t, s.db, `UPDATE category_budgets SET currency='USD'; ALTER TABLE category_budgets DROP COLUMN rollover_mode`)
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	checkCount(t, s, `SELECT count(*) FROM category_budgets WHERE currency='USD' AND rollover_mode='none'`, 1)
	execSQL(t, s.db, `UPDATE category_budgets SET rollover_mode='carry_surplus'; ALTER TABLE category_budgets DROP COLUMN currency`)
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	checkCount(t, s, `SELECT count(*) FROM category_budgets WHERE currency='CNY' AND rollover_mode='carry_surplus'`, 1)
	checkCount(t, s, `SELECT count(*) FROM schema_version WHERE version=20`, 1)
}
