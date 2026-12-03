package store

import (
	"context"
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
	for _, update := range []string{"warn_pct=0", "warn_pct=101", "enabled=2"} {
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
