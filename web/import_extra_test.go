package main

import "testing"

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

func TestCSVImportedEntriesVisibleToBoundLedgerImmediately(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)
	before, err := (Ledger{}).Entries("", "", "all", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(before.Rows) != 0 {
		t.Fatal("store not empty")
	}
	importCSV(t, s, "date,amount,merchant\n2026-11-20,88.00,商户\n")
	after, err := (Ledger{}).Today()
	if err != nil {
		t.Fatal(err)
	}
	if after.Data.Pending.Count != 1 || len(after.Data.RecentEntries) != 1 || after.Data.Mtd.TotalMinor == nil || *after.Data.Mtd.TotalMinor != 0 {
		t.Fatalf("bound ledger not refreshed: %+v", after)
	}
}
