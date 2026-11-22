package store

import (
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
