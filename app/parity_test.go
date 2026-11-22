package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"yunshu/app/pages"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// Parity uses the production web executable's headless binding entrance,
// not a reimplementation of active() or the aggregation in this test.
func TestNativeWebTodayParity(t *testing.T) {
	root := t.TempDir()
	web := filepath.Join(root, "web")
	buildForTest(t, "../web", web)
	dbPath := isolatedLedgerPath(t, root)
	local := &localToday{}
	defer local.close()
	fixture := filepath.Join("..", "testdata", "e2e", "tencent.csv")
	at := func(day int) time.Time { return time.Date(2026, 11, day, 15, 0, 0, 0, model.Shanghai) }
	compare := func(t *testing.T, asOf time.Time, state string, minor *int64, confirmed, pending, covered, gaps, daily int) model.Envelope[model.LedgerTodayPayload] {
		t.Helper()
		native := (TodayService{Provider: func() model.Envelope[model.LedgerTodayPayload] { return local.query(asOf) }}).Today()
		var webView json.RawMessage
		runJSON(t, &webView, web, "today-envelope", asOf.Format(time.RFC3339))
		assertSameToday(t, native, webView)
		if native.State != state || native.Coverage.CoveredDays != covered || len(native.Coverage.MissingRanges) != gaps {
			t.Fatalf("state/coverage = %s/%+v, want %s with %d days and %d gaps", native.State, native.Coverage, state, covered, gaps)
		}
		if state == model.StateError {
			if native.Data != nil || native.Error == nil || native.Error.Code != "YUNSHU_CURRENCY_MIXED" || native.Error.Retryable {
				t.Fatalf("expected mixed-currency error without stale data, got %+v", native)
			}
		} else if d := native.Data; d == nil || !reflect.DeepEqual(d.Mtd.TotalMinor, minor) || d.Mtd.EntryCount != confirmed || d.Pending.Count != pending || len(d.Daily) != daily {
			t.Fatalf("unexpected payload: %+v", d)
		}
		value := "null"
		if minor != nil {
			value = pages.FormatMinor(minor, "CNY")
		}
		t.Logf("PARITY_EQUAL state=%s mtd=%s mtd_count=%d pending=%d covered_days=%d gaps=%d daily_points=%d", state, value, confirmed, pending, covered, gaps, daily)
		return native
	}

	t.Run("empty", func(t *testing.T) {
		got := compare(t, at(17), model.StateEmpty, nil, 0, 0, 0, 0, 0)
		if pages.EmptyMessage(got) != "还没有账单" {
			t.Fatal("empty state rendered as a number")
		}
	})
	before, err := os.Stat(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	// Write the real fixture through the native short flow; the independently
	// built web executable is never given the CSV or a copy of the database.
	preview, err := local.previewCSVFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	imported, err := local.commitCSV(preview)
	if err != nil || imported.Imported != 18 || imported.Pending != 18 || len(imported.FailureReport) != 0 {
		t.Fatalf("native CSV receipt: %+v, %v", imported, err)
	}

	t.Run("complete", func(t *testing.T) {
		zero := int64(0)
		compare(t, at(17), model.StateComplete, &zero, 0, 18, 17, 0, 30)
	})
	// Confirm only the Oct 31 record and Nov 1–16, leaving Nov 17 pending.
	// This uses the durable review/ticket path instead of rewriting statuses.
	confirmParityEntries(t, local, imported.EntryIDs[:17])
	t.Run("partial", func(t *testing.T) {
		minor := int64(124689)
		got := compare(t, at(21), model.StatePartial, &minor, 16, 1, 17, 2, 30)
		comparison := got.Data.Comparison
		if comparison.Ratio != nil || pages.ComparisonLabel(comparison) != "上月无记录，暂不可比" {
			t.Fatalf("comparison must not compute a ratio with no prior-period records: %+v", comparison)
		}
		gap := got.Data.Daily[17] // Nov 18 is outside this CSV's coverage.
		if gap.State != "unavailable" || gap.AmountMinor != nil {
			t.Fatalf("uncovered day must be a gap, got %+v", gap)
		}
		if got.Data.Pending.Items[0].EntryID != imported.EntryIDs[17] {
			t.Fatal("pending row should be the exact imported Nov 17 entry")
		}
	})
	t.Run("error", func(t *testing.T) {
		// A data-level error is returned by both real bindings after opening the
		// same SQLite file; a corrupt file would exit before Web binds anything.
		path := filepath.Join(root, "mixed.csv")
		if err := os.WriteFile(path, []byte("date,merchant,amount,currency,status\n2026-11-19,foreign,1.00,USD,confirmed\n"), 0600); err != nil {
			t.Fatal(err)
		}
		preview, err := local.previewCSVFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := local.commitCSV(preview); err != nil {
			t.Fatal(err)
		}
		compare(t, at(21), model.StateError, nil, 0, 0, 0, 0, 0)
	})
	if after, err := os.Stat(dbPath); err != nil || !os.SameFile(before, after) {
		t.Fatalf("expected the same SQLite file throughout: %v", err)
	}
	t.Log("PARITY_SAME_SQLITE_FILE_OK fixture=testdata/e2e/tencent.csv native_imported=18 web_binding=LedgerEnvelope.Today")
}

func assertSameToday(t *testing.T, native model.Envelope[model.LedgerTodayPayload], web json.RawMessage) {
	t.Helper()
	// Compare every JSON field and nested value (and exact integers), without
	// decoding Web into the native type and dropping any extra fields.
	n, w := jsonObject(t, native), jsonObject(t, web)
	webID, _ := w["request_id"].(string)
	if native.RequestID == "" || webID == "" || native.RequestID == webID {
		t.Fatal("two independent reads must have independent request IDs")
	}
	delete(n, "request_id")
	delete(w, "request_id")
	for key, want := range w {
		if got, ok := n[key]; !ok || !reflect.DeepEqual(got, want) {
			t.Errorf("%s differs: native=%+v web=%+v", key, got, want)
		}
	}
	if len(n) != len(w) {
		t.Errorf("envelope key count differs (excluding request_id): native=%d web=%d", len(n), len(w))
	}
	if t.Failed() {
		t.FailNow()
	}
}

func confirmParityEntries(t *testing.T, local *localToday, ids []string) {
	t.Helper()
	if err := local.withStore(func(db *store.Store) error {
		items := make([]store.ReviewItem, len(ids))
		for i, id := range ids {
			items[i] = store.ReviewItem{ReviewID: "review_" + id, ExpectedRevision: 1}
		}
		cmd := store.ReviewCommand{ActorID: "parity-test", Entrypoint: "native", Reason: "fixture review", Items: items}
		for _, action := range []string{store.ReviewApprove, store.ReviewConfirm} {
			cmd.Action = action
			ticket, err := db.IssueReviewTicket(cmd)
			if err != nil {
				return err
			}
			if _, err := db.CommitReview(cmd, ticket, "parity-"+action); err != nil {
				return err
			}
			for i := range items {
				items[i].ExpectedRevision++
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func isolatedLedgerPath(t *testing.T, root string) string {
	t.Helper()
	home := filepath.Join(root, "profile")
	for _, key := range []string{"HOME", "USERPROFILE", "XDG_CONFIG_HOME", "APPDATA"} {
		t.Setenv(key, home)
	}
	t.Setenv("MYGO_GENERATE", "")
	oldName := mygo.App.Name()
	mygo.App.SetName(store.AppName)
	t.Cleanup(func() { mygo.App.SetName(oldName) })
	path, err := store.UserDBPath()
	if err != nil || !strings.HasPrefix(path, home+string(os.PathSeparator)) {
		t.Fatalf("test DB must be in isolated profile: %s (%v)", path, err)
	}
	return path
}

func TestNativeCSVSummaryUsesCommittedRowsNotExistingQueue(t *testing.T) {
	root := t.TempDir()
	isolatedLedgerPath(t, root)
	local := &localToday{}
	defer local.close()
	path := filepath.Join(root, "name,with\nnewline.csv")
	csv := "date,amount,merchant,status\n2026-11-01,1.50,first,\n2026-11-02,broken,bad,\n2026-11-03,2.00,third,confirmed\n"
	if err := os.WriteFile(path, []byte(csv), 0600); err != nil {
		t.Fatal(err)
	}
	preview, err := local.previewCSVFile(path)
	if err != nil {
		t.Fatal(err)
	}
	asOf := time.Date(2026, 11, 3, 15, 0, 0, 0, model.Shanghai)
	if e := local.query(asOf); e.State != model.StateEmpty {
		t.Fatalf("preview must not publish ledger rows before confirmation: %s", e.State)
	}
	for _, want := range []string{"导入 2 条 / 失败 1 条 / 待确认 1 条 / 重复跳过 0 条", "导入 0 条 / 失败 1 条 / 待确认 0 条 / 重复跳过 2 条"} {
		result, err := local.commitCSV(preview)
		got := importSummary(result)
		if err != nil || got != want {
			t.Fatalf("summary: %q, want %q (err=%v)", got, want, err)
		}
		t.Log(got)
	}
	if e := local.query(asOf); e.Data == nil || e.Data.Pending.Count != 1 {
		t.Fatal("replay did not preserve the existing pending queue")
	}
}
