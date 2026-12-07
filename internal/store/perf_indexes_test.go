package store_test

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/store"
)

func openPerformanceStore(tb testing.TB, path string) *store.Store {
	tb.Helper()
	s, err := store.OpenStore(path)
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() {
		if err := s.Close(); err != nil {
			tb.Error(err)
		}
	})
	return s
}

func TestPerformancePragmas(t *testing.T) {
	for _, path := range []string{filepath.Join(t.TempDir(), "perf.db"), ":memory:"} {
		s := openPerformanceStore(t, path)
		err := s.WithReadTx(t.Context(), func(tx *sql.Tx) error {
			var tempStore, cacheSize, busyTimeout int
			if err := tx.QueryRow(`PRAGMA temp_store`).Scan(&tempStore); err != nil {
				return err
			}
			if tempStore != 2 {
				t.Errorf("%s temp_store = %d, want 2", path, tempStore)
			}
			if err := tx.QueryRow(`PRAGMA cache_size`).Scan(&cacheSize); err != nil {
				return err
			}
			if cacheSize != -65536 {
				t.Errorf("%s cache_size = %d, want -65536", path, cacheSize)
			}
			if err := tx.QueryRow(`PRAGMA busy_timeout`).Scan(&busyTimeout); err != nil {
				return err
			}
			if busyTimeout != 5000 {
				t.Errorf("%s busy_timeout = %d, want 5000", path, busyTimeout)
			}
			if path != ":memory:" {
				var journal string
				var synchronous int
				var mmapSize int64
				if err := tx.QueryRow(`PRAGMA journal_mode`).Scan(&journal); err != nil {
					return err
				}
				if !strings.EqualFold(journal, "wal") {
					t.Errorf("%s journal_mode = %q, want wal", path, journal)
				}
				if err := tx.QueryRow(`PRAGMA synchronous`).Scan(&synchronous); err != nil {
					return err
				}
				if synchronous != 1 {
					t.Errorf("%s synchronous = %d, want 1 (NORMAL)", path, synchronous)
				}
				if err := tx.QueryRow(`PRAGMA mmap_size`).Scan(&mmapSize); err != nil {
					return err
				}
				if mmapSize < 0 {
					t.Errorf("%s mmap_size = %d, want >= 0", path, mmapSize)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestPerformanceIndexesOnOpenAndReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "perf.db")
	indexes := map[string]string{
		"idx_ledger_status_dir_date":        "status,direction,business_date",
		"idx_ledger_status_cur_date":        "status,currency,business_date",
		"idx_planning_tasks_due_prio":       "status,due_date,priority",
		"idx_category_budgets_active_month": "enabled,month,scope",
		"idx_ledger_status_date_amt":        "status,business_date,occurred_at_epoch_ms,amount_minor",
		"idx_ledger_status_occurred":        "status,occurred_at_epoch_ms,entry_id,amount_minor",
		"idx_ledger_occurred_amt":           "occurred_at_epoch_ms,entry_id,amount_minor",
		"idx_ledger_amt_status":             "amount_minor,status,business_date",
		"idx_ledger_cat_status_date":        "category_id,status,business_date",
		"idx_ledger_dir_status_date":        "direction,status,business_date",
		"idx_ledger_date_status_dir_amt":    "business_date,status,direction,category_id,amount_minor,currency",
	}
	for pass := range 2 {
		s := openPerformanceStore(t, path)
		if err := s.WithReadTx(t.Context(), func(tx *sql.Tx) error {
			for name, want := range indexes {
				var columns string
				err := tx.QueryRow(`SELECT group_concat(i.name, ',' ORDER BY i.seqno)
					FROM sqlite_master m, pragma_index_info(m.name) i
					WHERE m.type = 'index' AND m.name = ?`, name).Scan(&columns)
				if err != nil || columns != want {
					return fmt.Errorf("open %d, %s columns = %q, want %q (err %v)", pass, name, columns, want, err)
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if pass == 0 {
			// Simulate an existing v19 database with a partial set of indexes.
			if err := s.WithTx(t.Context(), func(tx *sql.Tx) error {
				_, err := tx.Exec(`DROP INDEX idx_ledger_status_dir_date; DROP INDEX idx_planning_tasks_due_prio`)
				return err
			}); err != nil {
				t.Fatal(err)
			}
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

const planningFixtureSize = 100

// Insert children in reverse display order to exercise the list's ordering.
func seedPlanningList(tb testing.TB, s *store.Store) {
	tb.Helper()
	stamp := benchAsOf.Format(time.RFC3339)
	err := s.WithTx(tb.Context(), func(tx *sql.Tx) error {
		for i := range planningFixtureSize {
			id := fmt.Sprintf("tsk_%03d", i)
			_, err := tx.Exec(`INSERT INTO planning_tasks(task_id, subject_kind, subject_id, title, due_date, sort_order, created_at, updated_at)
				VALUES (?, 'goal', ?, ?, ?, ?, ?, ?)`, id, fmt.Sprintf("goal_%03d", i), id, fmt.Sprintf("2026-11-%02d", 1+i%28), i, stamp, stamp)
			if err != nil {
				return err
			}
			for j := 2; j >= 0; j-- {
				subID := fmt.Sprintf("subt_%03d_%d", i, j)
				_, err := tx.Exec(`INSERT INTO planning_subtasks(subtask_id, task_id, title, sort_order, created_at, updated_at)
					VALUES (?, ?, ?, ?, ?, ?)`, subID, id, subID, j, stamp, stamp)
				if err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		tb.Fatal(err)
	}
}

func TestPlanningListAndDateRangePlans(t *testing.T) {
	s := openPerformanceStore(t, filepath.Join(t.TempDir(), "perf.db"))
	var csv strings.Builder
	csv.WriteString("date,amount,merchant,status\n")
	for i := range 500 {
		fmt.Fprintf(&csv, "2026-11-%02d,1.00,merchant-%d,confirmed\n", 1+i%28, i)
	}
	importer := store.NewImporter(s)
	preview, err := importer.PreviewCSV(csv.String())
	if err != nil {
		t.Fatal(err)
	}
	if result, err := importer.CommitImport(preview); err != nil || result.Imported != 500 {
		t.Fatalf("imported %d entries, want 500 (err %v)", result.Imported, err)
	}
	seedPlanningList(t, s)
	err = s.WithReadTx(t.Context(), func(tx *sql.Tx) error {
		for _, tc := range []struct {
			query   string
			indexes []string
		}{
			{`SELECT amount_minor FROM ledger_entries WHERE status = 'confirmed' AND direction = 'expense' AND business_date BETWEEN ? AND ?`, []string{"idx_ledger_status_dir_date", "idx_ledger_dir_status_date"}},
			{`SELECT task_id FROM planning_tasks WHERE status = 'active' AND due_date BETWEEN ? AND ? ORDER BY due_date, priority`, []string{"idx_planning_tasks_due_prio"}},
		} {
			var id, parent, unused int
			var detail string
			if err := tx.QueryRow("EXPLAIN QUERY PLAN "+tc.query, "2026-11-10", "2026-11-16").Scan(&id, &parent, &unused, &detail); err != nil {
				return err
			}
			matched := false
			for _, idx := range tc.indexes {
				if strings.Contains(detail, "INDEX "+idx+" (") {
					matched = true
					break
				}
			}
			if !strings.HasPrefix(detail, "SEARCH ") || !matched {
				t.Errorf("plan = %s, want indexed search with one of %v", detail, tc.indexes)
			}
			t.Log(detail)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// Time only the list, allowing headroom for race-enabled runs.
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	tasks, err := s.ListTasks(ctx, store.ListPlanningTasksQuery{})
	if err != nil || len(tasks) != planningFixtureSize {
		t.Fatalf("listed %d tasks, want %d (err %v)", len(tasks), planningFixtureSize, err)
	}
	for i, task := range tasks {
		if task.TaskID != fmt.Sprintf("tsk_%03d", i) || len(task.Subtasks) != 3 {
			t.Fatalf("task %d = %s with %d subtasks", i, task.TaskID, len(task.Subtasks))
		}
		for j, sub := range task.Subtasks {
			if sub.TaskID != task.TaskID || sub.SubtaskID != fmt.Sprintf("subt_%03d_%d", i, j) || sub.SortOrder != j {
				t.Fatalf("%s subtask %d = %+v", task.TaskID, j, sub)
			}
		}
	}
}

func TestPlanningListReadsOnlyMatchingSubtasks(t *testing.T) {
	s := openPerformanceStore(t, ":memory:")
	seedPlanningList(t, s)
	// SQLite permits text in this INTEGER column. Scanning the unrelated row
	// would fail, so this also detects a regression to filtering only in Go.
	if err := s.WithTx(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE planning_subtasks SET sort_order = 'invalid' WHERE task_id = 'tsk_000';
			UPDATE planning_subtasks SET status = 'archived' WHERE subtask_id = 'subt_042_1'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for _, archived := range []bool{false, true} {
		q := store.ListPlanningTasksQuery{SubjectKind: "goal", SubjectID: "goal_042", IncludeArchived: archived}
		tasks, err := s.ListTasks(t.Context(), q)
		if err != nil || len(tasks) != 1 || tasks[0].TaskID != "tsk_042" {
			t.Fatalf("list %+v = %+v, err %v", q, tasks, err)
		}
		want := []int{0, 2}
		if archived {
			want = []int{0, 1, 2}
		}
		subs := tasks[0].Subtasks
		if len(subs) != len(want) {
			t.Fatalf("list %+v returned %d subtasks, want %d", q, len(subs), len(want))
		}
		for i, order := range want {
			if subs[i].SubtaskID != fmt.Sprintf("subt_042_%d", order) {
				t.Fatalf("list %+v subtask %d = %+v", q, i, subs[i])
			}
		}
	}
}
