package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"yunshu/internal/store"
)

// TestE2E is deliberately an integration smoke test: it starts with the CSV
// bytes on disk and ends with the same SQLite snapshot used by Ledger.Today.
func TestE2E(t *testing.T) {
	root := filepath.Join("..", "testdata", "e2e")
	csv, err := os.ReadFile(filepath.Join(root, "tencent.csv"))
	if err != nil {
		t.Fatal(err)
	}
	s, err := OpenStore(filepath.Join(t.TempDir(), "e2e.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	source := newImporter(s)
	source.ConfigureSource("src_e2e_tencent")

	// 1-2. Preview never writes ledger rows and resolves the Chinese headers.
	preview, err := source.PreviewCSV(string(csv))
	if err != nil {
		t.Fatal(err)
	}
	if len(preview.Drafts) != 18 || len(preview.Failures) != 0 {
		t.Fatalf("preview drafts=%d failures=%d", len(preview.Drafts), len(preview.Failures))
	}
	if preview.Mapping.Date != "日期" || preview.Mapping.Merchant != "商户" || preview.Mapping.Amount != "金额" || preview.Mapping.Note != "备注" {
		t.Fatalf("mapping=%+v", preview.Mapping)
	}
	if got, err := s.CountEntries(); err != nil || got != 0 {
		t.Fatalf("preview wrote %d entries: %v", got, err)
	}
	t.Logf("STEP 1-2 PREVIEW_OK rows=%d mapping=%+v", len(preview.Drafts), preview.Mapping)

	// 3. Commit creates pending ledger rows and durable review tickets.
	result, err := source.CommitImport(preview)
	if err != nil {
		t.Fatal(err)
	}
	if result.Imported != 18 || result.Duplicates != 0 {
		t.Fatalf("commit=%+v", result)
	}
	if got, err := s.CountEntries(); err != nil || got != 18 {
		t.Fatalf("entries=%d err=%v", got, err)
	}
	if got, err := s.CountEntriesByStatus("pending"); err != nil || got != 18 {
		t.Fatalf("pending=%d err=%v", got, err)
	}
	items, err := s.PendingReviewIDs()
	if err != nil || len(items) != 18 {
		t.Fatalf("review queue=%d err=%v", len(items), err)
	}
	pending, err := s.CountEntriesByStatus("pending")
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("STEP 3-4 IMPORT_OK imported=%d pending=%d review_queue=%d", result.Imported, pending, len(items))

	// 5. Approval then confirmation are separate audited review operations.
	approve := store.ReviewCommand{ActorID: "e2e-user", Entrypoint: "webview", Action: store.ReviewApprove, Reason: "e2e review"}
	wanted := map[string]bool{}
	for _, draft := range preview.Drafts {
		if draft.Entry.BusinessDate == "2026-10-31" || draft.Entry.BusinessDate == "2026-11-01" || draft.Entry.BusinessDate == "2026-11-02" {
			wanted["review_"+draft.Entry.EntryID] = true
		}
	}
	for _, item := range items {
		if wanted[item.ReviewID] {
			approve.Items = append(approve.Items, item)
		}
	}
	if len(approve.Items) != 3 {
		t.Fatalf("selected review items=%d", len(approve.Items))
	}
	ticket, err := s.IssueReviewTicket(approve)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.CommitReview(approve, ticket, "e2e-approve-1"); err != nil {
		t.Fatal(err)
	}
	confirm := approve
	confirm.Action = store.ReviewConfirm
	confirm.Reason = "e2e evidence confirmed"
	for i := range confirm.Items {
		confirm.Items[i].ExpectedRevision++
	}
	ticket, err = s.IssueReviewTicket(confirm)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.CommitReview(confirm, ticket, "e2e-confirm-1"); err != nil {
		t.Fatal(err)
	}
	if got, err := s.CountEntriesByStatus("confirmed"); err != nil || got != 3 {
		t.Fatalf("confirmed=%d err=%v", got, err)
	}
	if got, err := s.AuditEventCount("review.confirm"); err != nil || got != 3 {
		t.Fatalf("review audits=%d err=%v", got, err)
	}
	audits, err := s.AuditEventCount("review.confirm")
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("STEP 5 CONFIRM_OK confirmed=3 review_confirm_audits=%d", audits)

	// 6. The web Ledger reads the same DB snapshot and counts confirmed rows only.
	installTestStore(t, s)
	realClock = func() time.Time { return time.Date(2026, 11, 30, 23, 59, 0, 0, cst) }
	mtd, err := (Ledger{}).MonthSpend()
	if err != nil {
		t.Fatal(err)
	}
	// Confirmed: 88.00 (Nov 1) + 32.50 (Nov 2). The October row,
	// refund, and all other pending rows are excluded from November MTD.
	if mtd.TotalMinor == nil || *mtd.TotalMinor != 12050 || mtd.EntryCount != 2 {
		var total int64
		if mtd.TotalMinor != nil {
			total = *mtd.TotalMinor
		}
		t.Fatalf("month spend=%+v total=%d", mtd, total)
	}
	if got, err := s.CountEntriesByStatus("pending"); err != nil || got != 15 {
		t.Fatalf("pending after confirm=%d err=%v", got, err)
	}
	t.Logf("STEP 6 AGGREGATE_OK november_confirmed_minor=%d entries=%d pending_excluded=true", *mtd.TotalMinor, mtd.EntryCount)

	// 7. Re-reading and committing the same CSV is idempotent at the
	// content/lineage boundary (a new preview, not a replayed request).
	previewAgain, err := source.PreviewCSV(string(csv))
	if err != nil {
		t.Fatal(err)
	}
	replay, err := source.CommitImport(previewAgain)
	if err != nil {
		t.Fatal(err)
	}
	if replay.Imported != 0 || replay.Duplicates != 18 {
		t.Fatalf("idempotent replay=%+v", replay)
	}
	t.Logf("STEP 7 IDEMPOTENT_OK imported=%d duplicates=%d", replay.Imported, replay.Duplicates)

	// 8. Header-only input is represented as an empty preview and commit, not
	// as a zero-valued month in an otherwise populated source.
	emptyStore, err := OpenStore(filepath.Join(t.TempDir(), "empty.db"))
	if err != nil {
		t.Fatal(err)
	}
	emptyImporter := newImporter(emptyStore)
	empty, err := emptyImporter.PreviewCSV(filepath.Join(root, "empty.csv"))
	if err != nil {
		t.Fatal(err)
	}
	if len(empty.Drafts) != 0 || len(empty.Failures) != 0 {
		t.Fatalf("empty preview=%+v", empty)
	}
	if _, err = emptyImporter.CommitImport(empty); err != nil {
		t.Fatal(err)
	}
	installTestStore(t, emptyStore)
	emptyScreen, err := (Ledger{}).Today()
	if err != nil {
		t.Fatal(err)
	}
	if emptyScreen.Meta.CoverageState != "empty" || emptyScreen.Data.Mtd.TotalMinor != nil {
		t.Fatalf("empty state=%+v", emptyScreen)
	}
	emptyStore.Close()
	installTestStore(t, s)
	t.Logf("STEP 8 EMPTY_OK drafts=%d failures=%d coverage=%s", len(empty.Drafts), len(empty.Failures), emptyScreen.Meta.CoverageState)

	// 9. Invalid rows are reported while valid rows commit atomically as a
	// partial import; this is the CSV contract's partial-submit behavior.
	bad, err := source.PreviewCSV(filepath.Join(root, "bad.csv"))
	if err != nil {
		t.Fatal(err)
	}
	if len(bad.Drafts) != 2 || len(bad.Failures) != 1 || bad.Failures[0].Row != 3 {
		t.Fatalf("bad preview=%+v", bad)
	}
	badResult, err := source.CommitImport(bad)
	if err != nil {
		t.Fatal(err)
	}
	if badResult.Imported != 2 || len(badResult.FailureReport) != 1 {
		t.Fatalf("bad commit=%+v", badResult)
	}
	t.Logf("STEP 9 PARTIAL_OK imported=%d failures=%d failed_row=%d", badResult.Imported, len(badResult.FailureReport), badResult.FailureReport[0].Row)

	today, err := (Ledger{}).Today()
	if err != nil {
		t.Fatal(err)
	}
	if today.Data.Mtd.TotalMinor == nil || *today.Data.Mtd.TotalMinor != 12050 {
		t.Fatalf("today=%+v", today.Data.Mtd)
	}
	t.Logf("UI_READBACK today_mtd_minor=%d pending=%d coverage=%s", *today.Data.Mtd.TotalMinor, today.Data.Pending.Count, today.Meta.CoverageState)
}
