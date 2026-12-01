package store

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"yunshu/internal/model"
)

func TestParseAmountMinor(t *testing.T) {
	cases := []struct {
		raw  string
		want int64
		bad  bool
	}{
		{"88.00", 8800, false}, {"-88.00", -8800, false}, {"+88.00", 8800, false}, {"¥88.00", 8800, false}, {"￥88.00", 8800, false}, {"-¥88.00", -8800, false}, {"¥-88.00", -8800, false}, {"1,088.00", 108800, false}, {"-1,088.00", -108800, false}, {"  ¥1,088.01  ", 108801, false}, {"0", 0, false}, {"0.01", 1, false}, {"1.5", 150, false}, {"92233720368547758.07", 9223372036854775807, false},
		{"-¥-88.00", 0, true}, {"¥￥88.00", 0, true}, {"", 0, true}, {"¥", 0, true}, {"abc", 0, true}, {"NaN", 0, true}, {"1e3", 0, true}, {"88.001", 0, true}, {"1,08.00", 0, true}, {"1,,088", 0, true}, {"88.", 0, true}, {"--88", 0, true}, {"88¥00", 0, true}, {"92233720368547758.08", 0, true}, {"-92233720368547758.08", 0, true},
	}
	for _, c := range cases {
		t.Run(c.raw, func(t *testing.T) {
			got, err := parseAmountMinor(c.raw)
			if c.bad {
				if err == nil {
					t.Fatalf("accepted invalid %q: %d", c.raw, got)
				}
				return
			}
			if err != nil || got != c.want {
				t.Fatalf("parse(%q)=%d,%v want %d", c.raw, got, err, c.want)
			}
		})
	}
}

func TestCSVPreviewCommitDedupeAndFailureReport(t *testing.T) {
	s := testStore(t)
	i := &Importer{store: s}
	content := "日期,金额,商户,备注,币种,状态\n2026-11-20,¥88.00,腾讯云,原始备注,CNY,\n2026/11/20,\"1,088.00\",盒马,测试,CNY,confirmed\n2026-11-20,非法金额,坏数据,,CNY,\n2026-11-99,10.00,坏日期,,CNY,\n"
	path := filepath.Join(t.TempDir(), "账单.csv")
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	p, err := i.PreviewCSV(path)
	if err != nil {
		t.Fatal(err)
	}
	n, err := s.CountEntries()
	if err != nil || n != 0 {
		t.Fatalf("preview wrote ledger: %d %v", n, err)
	}
	if len(p.Drafts) != 2 || len(p.Failures) != 2 || p.Failures[0].Row != 4 || p.Failures[1].Row != 5 {
		t.Fatalf("preview=%+v", p)
	}
	if p.Drafts[0].Entry.Status != "pending" || p.Drafts[0].Entry.PendingReason == nil || p.Drafts[1].Entry.Status != "confirmed" {
		t.Fatalf("status=%+v", p.Drafts)
	}
	r, err := i.CommitImport(p)
	if err != nil {
		t.Fatal(err)
	}
	if r.Imported != 2 || r.Duplicates != 0 || len(r.FailureReport) != 2 {
		t.Fatalf("commit=%+v", r)
	}
	p2, err := i.PreviewCSV(content)
	if err != nil {
		t.Fatal(err)
	}
	if p2.DuplicateCount != 2 {
		t.Fatalf("preview duplicates=%d", p2.DuplicateCount)
	}
	r, err = i.CommitImport(p2)
	if err != nil {
		t.Fatal(err)
	}
	if r.Imported != 0 || r.Duplicates != 2 {
		t.Fatalf("second import=%+v", r)
	}
	es, err := s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	if len(es) != 2 {
		t.Fatalf("stored=%+v", es)
	}
	var original model.LedgerEntry
	for _, e := range es {
		if e.Note != nil && *e.Note == "原始备注" {
			original = e
		}
	}
	if original.EntryID == "" {
		t.Fatal("original note not persisted")
	}
	var raw string
	if err := s.db.QueryRow(`SELECT raw_row FROM lineage_records WHERE lineage_id=?`, original.LineageID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(raw, "¥88.00") || !strings.Contains(raw, "腾讯云") {
		t.Fatalf("raw lineage=%s", raw)
	}
}

func TestCSVConfiguredMapping(t *testing.T) {
	s := testStore(t)
	i := &Importer{store: s}
	i.ConfigureMapping(ImportMapping{Date: "when", Amount: "paid", Merchant: "shop", Note: "memo", Currency: "ccy"})
	p, err := i.PreviewCSV("when,paid,shop,memo,ccy\n2026/11/20,88.00,商户,备注,CNY\n")
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Drafts) != 1 || *p.Drafts[0].Entry.Note != "备注" {
		t.Fatalf("mapping=%+v", p)
	}
	r, err := i.CommitImport(p)
	if err != nil || r.Imported != 1 {
		t.Fatalf("commit=%+v %v", r, err)
	}
}

func TestCSVSameSourceSimilarRowsWithoutRefsRemainDistinct(t *testing.T) {
	s := testStore(t)
	i := &Importer{store: s}
	p, err := i.PreviewCSV("date,amount,merchant\n2026-11-20,88.00, ACME  SHOP \n2026/11/20,88.00,ａｃｍｅ shop\n")
	if err != nil {
		t.Fatal(err)
	}
	if p.DuplicateCount != 0 {
		t.Fatalf("duplicates=%d", p.DuplicateCount)
	}
	r, err := i.CommitImport(p)
	if err != nil || r.Imported != 2 || r.Duplicates != 0 {
		t.Fatalf("result=%+v err=%v", r, err)
	}
}

func TestCommitCannotPromoteTamperedDraft(t *testing.T) {
	s := testStore(t)
	i := &Importer{store: s}
	p, err := i.PreviewCSV("date,amount,merchant\n2026-11-20,88.00,商户\n")
	if err != nil {
		t.Fatal(err)
	}
	p.Drafts[0].Entry.Status = "confirmed"
	p.Drafts[0].Entry.AmountMinor = 999999
	p.Drafts[0].Entry.BusinessDate = "2000-01-01"
	if _, err = i.CommitImport(p); err != nil {
		t.Fatal(err)
	}
	es, err := s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	if es[0].Status != "pending" || es[0].AmountMinor != 8800 || es[0].BusinessDate != "2026-11-20" {
		t.Fatalf("tampering persisted=%+v", es)
	}
	if _, err = i.CommitImport(ImportPreview{PreviewID: "forged"}); err == nil {
		t.Fatal("unpreviewed commit accepted")
	}
}

func TestCSVInvalidRowsDoNotCreateFakeSource(t *testing.T) {
	s := testStore(t)
	r := importCSV(t, s, "date,amount,merchant\n2026-11-20,NaN,坏金额\n")
	if r.Imported != 0 || len(r.FailureReport) != 1 {
		t.Fatalf("result=%+v", r)
	}
	d, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if d.MonthSpend().TotalMinor != nil {
		t.Fatal("failed import fabricated coverage")
	}
}

func TestCSVCommitTransactionRollsBack(t *testing.T) {
	s := testStore(t)
	i := &Importer{store: s}
	p, err := i.PreviewCSV("date,amount,merchant\n2026-11-20,10.00,A\n2026-11-20,20.00,B\n")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec(`CREATE TRIGGER fail_second BEFORE INSERT ON ledger_entries WHEN NEW.amount_minor=2000 BEGIN SELECT RAISE(ABORT,'test failure'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err = i.CommitImport(p); err == nil {
		t.Fatal("expected transaction failure")
	}
	for _, table := range []string{"ledger_entries", "ledger_accounts", "lineage_records", "import_batches", "ledger_sources"} {
		var n int
		if err := s.db.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Fatalf("partial commit table=%s count=%d", table, n)
		}
	}
}

func TestConcurrentImportIsIdempotent(t *testing.T) {
	s := testStore(t)
	a, b := &Importer{store: s}, &Importer{store: s}
	content := "date,amount,merchant\n2026-11-20,88.00,商户\n"
	pa, err := a.PreviewCSV(content)
	if err != nil {
		t.Fatal(err)
	}
	pb, err := b.PreviewCSV(content)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make(chan ImportResult, 2)
	errs := make(chan error, 2)
	for _, job := range []struct {
		i *Importer
		p ImportPreview
	}{{a, pa}, {b, pb}} {
		wg.Add(1)
		go func(i *Importer, p ImportPreview) {
			defer wg.Done()
			r, err := i.CommitImport(p)
			results <- r
			errs <- err
		}(job.i, job.p)
	}
	wg.Wait()
	close(results)
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	added, dupes := 0, 0
	for r := range results {
		added += r.Imported
		dupes += r.Duplicates
	}
	if added != 1 || dupes != 1 {
		t.Fatalf("added=%d duplicates=%d", added, dupes)
	}
}

func TestCSVExternalRefUniqueWithinSource(t *testing.T) {
	s := testStore(t)
	i := &Importer{store: s}
	p, err := i.PreviewCSV("date,amount,merchant,external_ref\n2026-11-20,10.00,A,same-ref\n2026-11-20,20.00,B,same-ref\n")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = i.CommitImport(p); err == nil {
		t.Fatal("conflicting external_ref accepted")
	}
	n, err := s.CountEntries()
	if err != nil || n != 0 {
		t.Fatalf("failed batch not rolled back: %d %v", n, err)
	}
}

// TestCSVChineseDirectionMatrix pins spec/money-and-currency.md §2 for the direction labels
// that CSV exports really contain (D7). WeChat/Alipay 收/支 labels normalize to the four
// canonical directions on both the legacy adapter (PreviewCSV) and strict jobs (Parse). An
// explicit direction that contradicts the sign is source_conflict and is never confirmed; a
// missing one is inferred from the sign but stays pending; any other label fails the row.
func TestCSVChineseDirectionMatrix(t *testing.T) {
	type outcome struct {
		direction    string // "" = the row fails: YUNSHU_INVALID_MAPPING on field direction
		minor        int64
		legacyStatus string
		legacyReason string // "" = no pending_reason (confirmed)
		strictReason string // strict jobs are always pending
	}
	pending := func(direction string, minor int64) outcome {
		return outcome{direction, minor, "pending", "missing_evidence", "missing_evidence"}
	}
	conflict := func(direction string, minor int64) outcome {
		return outcome{direction, minor, "pending", "source_conflict", "source_conflict"}
	}
	cases := []struct {
		label, amount, status string
		want                  outcome
	}{
		{"支出", "19.00", "", pending("expense", 1900)},
		{"收入", "20.00", "", pending("income", 2000)},
		{"退款", "30.00", "", pending("refund", 3000)},
		{"不计收支", "1000.00", "", pending("transfer", 100000)}, // Alipay neutral row
		{"中性交易", "100.00", "", pending("transfer", 10000)},
		{"转账", "50.00", "", pending("transfer", 5000)},
		{"/", "100.00", "", pending("transfer", 10000)}, // WeChat neutral row (中性交易)
		{"／", "1.00", "", pending("transfer", 100)},     // full-width, NFKC
		{"消费", "1.00", "", pending("expense", 100)},
		{"入账", "1.00", "", pending("income", 100)},
		{"EXPENSE", "1.00", "", pending("expense", 100)},
		{"　支出　", "2.00", "", pending("expense", 200)},
		// A normalized label behaves exactly like its canonical value, including confirmation.
		{"支出", "19.00", "confirmed", outcome{"expense", 1900, "confirmed", "", "missing_evidence"}},
		// §13 #13: an explicit refund with a negative sign is a positive refund, not a conflict.
		{"退款", "-30.00", "", pending("refund", 3000)},
		// §2: an explicit direction against the sign is source_conflict, even if marked confirmed.
		{"支出", "-19.00", "confirmed", conflict("expense", 1900)},
		{"收入", "-20.00", "", conflict("income", 2000)},
		{"不计收支", "-5.00", "", conflict("transfer", 500)},
		// §2 / §6 #1: no direction is inferred from the sign, and an inferred refund stays pending.
		{"", "19.00", "", pending("expense", 1900)},
		{"", "-19.00", "", outcome{"refund", 1900, "pending", "missing_evidence", "amount_inferred"}},
		// Unknown or contradictory labels fail closed instead of guessing.
		{"其他", "1.00", "", outcome{}},
		{"支出/收入", "1.00", "", outcome{}},
		{"支付成功", "1.00", "", outcome{}},
	}
	var csv strings.Builder
	csv.WriteString("date,amount,merchant,account_id,direction,status\n")
	for n, c := range cases {
		fmt.Fprintf(&csv, "2026-11-20,%s,m%02d,acct_wallet,%s,%s\n", c.amount, n, c.label, c.status)
	}
	content := csv.String()
	s := testStore(t)
	i := &Importer{store: s}
	legacy, err := i.PreviewCSV(content)
	if err != nil {
		t.Fatal(err)
	}
	strict, err := i.Parse(beginCSVJob(t, i, content).ID, content, ImportMapping{})
	if err != nil {
		t.Fatal(err)
	}
	reason := func(e model.LedgerEntry) string {
		if e.PendingReason == nil {
			return ""
		}
		return *e.PendingReason
	}
	for _, run := range []struct {
		name    string
		preview ImportPreview
		legacy  bool
	}{{"legacy", legacy, true}, {"strict", strict, false}} {
		report, err := i.PreviewFailures(run.preview.PreviewID)
		if err != nil {
			t.Fatal(err)
		}
		drafts := map[int]model.LedgerEntry{}
		for _, d := range run.preview.Drafts {
			drafts[d.Row] = d.Entry
		}
		failed := map[int]RowFailure{}
		for _, f := range report {
			failed[f.Row] = f
		}
		for n, c := range cases {
			line := n + 2 // the header is line 1
			e, drafted := drafts[line]
			f, rejected := failed[line]
			if c.want.direction == "" {
				if drafted || !rejected || f.Code != "YUNSHU_INVALID_MAPPING" || f.Field != "direction" {
					t.Errorf("%s %q: want direction failure, got draft=%+v failure=%+v", run.name, c.label, e, f)
				}
				continue
			}
			status, why := "pending", c.want.strictReason
			if run.legacy {
				status, why = c.want.legacyStatus, c.want.legacyReason
			}
			if !drafted || rejected || e.Direction != c.want.direction || e.AmountMinor != c.want.minor || e.Status != status || reason(e) != why {
				t.Errorf("%s %q %s: got draft=%v %s/%d/%s/%s failure=%+v, want %s/%d/%s/%s", run.name, c.label, c.amount,
					drafted, e.Direction, e.AmountMinor, e.Status, reason(e), f, c.want.direction, c.want.minor, status, why)
			}
		}
		if len(drafts) != 19 || len(failed) != 3 {
			t.Errorf("%s: drafts=%d failures=%d", run.name, len(drafts), len(failed))
		}
	}
	t.Logf("CSV_DIRECTION_MATRIX cases=%d legacy_drafts=%d strict_drafts=%d", len(cases), len(legacy.Drafts), len(strict.Drafts))
}

// TestCSVLegacyNonCanonicalAccountCommit guards schema_v3's CHECK (account_id GLOB 'acct_?*'):
// raw payment-method labels mapped to the account column must never reach the ledger.
func TestCSVLegacyNonCanonicalAccountCommit(t *testing.T) {
	const header = "date,amount,merchant,account_id,direction\n"
	canonical := func(id string) bool { return strings.HasPrefix(id, "acct_") && len(id) > len("acct_") }
	entriesByMerchant := func(t *testing.T, s *Store) map[string]model.LedgerEntry {
		t.Helper()
		all, err := s.Entries()
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]model.LedgerEntry{}
		for _, e := range all {
			if e.MerchantName != nil {
				out[*e.MerchantName] = e
			}
		}
		return out
	}

	t.Run("legacy non-canonical falls back and commits", func(t *testing.T) {
		s := testStore(t)
		i := &Importer{store: s}
		content := header +
			"2026-11-20,10.00,m-label,零钱,expense\n" +
			"2026-11-20,11.00,m-slash,/,expense\n" +
			"2026-11-20,12.00,m-bare-prefix,acct_,expense\n" +
			"2026-11-20,13.00,m-empty,,expense\n"
		p, err := i.PreviewCSV(content)
		if err != nil {
			t.Fatal(err)
		}
		if len(p.Drafts) != 4 || len(p.Failures) != 0 {
			t.Fatalf("preview = %+v", p)
		}
		for _, d := range p.Drafts {
			if want := defaultCSVAccount(p.SourceID, d.Entry.Currency); d.Entry.AccountID != want {
				t.Fatalf("row %d account = %q, want fallback %q", d.Row, d.Entry.AccountID, want)
			}
		}
		r, err := i.CommitImport(p)
		if err != nil || r.Imported != 4 || r.Duplicates != 0 {
			t.Fatalf("commit = %+v err = %v", r, err)
		}
		got := entriesByMerchant(t, s)
		for _, m := range []string{"m-label", "m-slash", "m-bare-prefix", "m-empty"} {
			if e, ok := got[m]; !ok || !canonical(e.AccountID) {
				t.Fatalf("%s committed with account %q (found=%v)", m, e.AccountID, ok)
			}
		}
		// The raw label survives in lineage, not in the account column.
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM lineage_records WHERE raw_row LIKE '%零钱%'`).Scan(&n); err != nil || n != 1 {
			t.Fatalf("lineage raw label rows = %d err = %v", n, err)
		}
		replay, err := i.CommitImport(p)
		if err != nil || replay.Imported != 0 || replay.Duplicates != 4 {
			t.Fatalf("replay = %+v err = %v", replay, err)
		}
	})

	t.Run("canonical account preserved verbatim", func(t *testing.T) {
		s := testStore(t)
		i := &Importer{store: s}
		p, err := i.PreviewCSV(header + "2026-11-20,20.00,m-canon,acct_manual_cmb,expense\n")
		if err != nil || len(p.Drafts) != 1 {
			t.Fatalf("preview = %+v err = %v", p, err)
		}
		if p.Drafts[0].Entry.AccountID != "acct_manual_cmb" {
			t.Fatalf("account = %q", p.Drafts[0].Entry.AccountID)
		}
		r, err := i.CommitImport(p)
		if err != nil || r.Imported != 1 {
			t.Fatalf("commit = %+v err = %v", r, err)
		}
		if e := entriesByMerchant(t, s)["m-canon"]; e.AccountID != "acct_manual_cmb" {
			t.Fatalf("committed account = %q", e.AccountID)
		}
	})

	t.Run("strict mode still flags invalid_mapping", func(t *testing.T) {
		s := testStore(t)
		i := &Importer{store: s}
		content := header +
			"2026-11-20,30.00,s-label,零钱,expense\n" +
			"2026-11-20,31.00,s-bare-prefix,acct_,expense\n" +
			"2026-11-20,32.00,s-canon,acct_manual_cmb,expense\n"
		p, err := i.Parse(beginCSVJob(t, i, content).ID, content, ImportMapping{})
		if err != nil {
			t.Fatal(err)
		}
		if len(p.Drafts) != 3 {
			t.Fatalf("preview = %+v", p)
		}
		for _, d := range p.Drafts {
			if !canonical(d.Entry.AccountID) {
				t.Fatalf("row %d non-canonical account %q", d.Row, d.Entry.AccountID)
			}
		}
		r, err := i.Commit(p.PreviewID, "strict-acct-1")
		if err != nil || r.Imported != 3 {
			t.Fatalf("commit = %+v err = %v", r, err)
		}
		got := entriesByMerchant(t, s)
		for m, want := range map[string]string{"s-label": "invalid_mapping", "s-bare-prefix": "invalid_mapping", "s-canon": "missing_evidence"} {
			e := got[m]
			if e.PendingReason == nil || *e.PendingReason != want {
				t.Fatalf("%s pending_reason = %v, want %s", m, e.PendingReason, want)
			}
			if !canonical(e.AccountID) {
				t.Fatalf("%s committed non-canonical account %q", m, e.AccountID)
			}
		}
		if got["s-canon"].AccountID != "acct_manual_cmb" {
			t.Fatalf("canonical strict account = %q", got["s-canon"].AccountID)
		}
	})
}
