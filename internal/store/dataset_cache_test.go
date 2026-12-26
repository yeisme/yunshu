package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
	"yunshu/internal/testfixture"

	"yunshu/internal/model"
)

func TestDatasetCacheHitAndMissOnAsOf(t *testing.T) {
	s := testStore(t)
	if err := s.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
		t.Fatal(err)
	}

	ds1, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	ds2, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if ds1 != ds2 {
		t.Fatalf("expected cache hit returning same *ledger.Dataset pointer for identical asOf; got %p vs %p", ds1, ds2)
	}

	// Same instant in a different Location has identical UnixNano and must also hit cache.
	dsUTC, err := s.Dataset(testAsOf.UTC())
	if err != nil {
		t.Fatal(err)
	}
	if dsUTC != ds1 {
		t.Fatalf("expected cache hit for same instant in UTC; got %p vs %p", dsUTC, ds1)
	}

	// Different asOf must miss cache and return a distinct snapshot with updated AsOf.
	otherAsOf := testAsOf.Add(time.Hour)
	ds3, err := s.Dataset(otherAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if ds3 == ds1 {
		t.Fatalf("expected cache miss for different asOf %v vs %v", otherAsOf, testAsOf)
	}
	if !ds3.AsOf().Equal(otherAsOf) {
		t.Fatalf("ds3.AsOf() = %v, want %v", ds3.AsOf(), otherAsOf)
	}
}

func TestDatasetCacheInvalidatesOnSameConnectionWrites(t *testing.T) {
	ctx := context.Background()

	t.Run("WithTx", func(t *testing.T) {
		s := testStore(t)
		if err := s.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
			t.Fatal(err)
		}
		before, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if got := len(before.SeedData().Entries); got != 4 {
			t.Fatalf("before entries = %d, want 4", got)
		}

		if err := s.WithTx(ctx, func(tx *sql.Tx) error {
			_, err := UpsertDefaultFXRateTx(ctx, tx, model.FXDefaultRate{
				BaseCurrency:  "USD",
				QuoteCurrency: "CNY",
				RateNum:       725,
				RateDen:       100,
				Enabled:       true,
				UpdatedAt:     testAsOf.Format(time.RFC3339),
			})
			if err != nil {
				return err
			}
			confirmedAt := testAsOf.Format(time.RFC3339)
			_, err = insertEntry(tx, model.LedgerEntry{
				EntryID:      "led_tx_cache_1",
				OccurredAt:   testAsOf.Add(-time.Hour).Format(time.RFC3339),
				AmountMinor:  5000,
				Currency:     "CNY",
				Direction:    "expense",
				AccountID:    "acct_cloud",
				MerchantName: strPtr("tx-cache-test"),
				Status:       "confirmed",
				ConfirmedAt:  &confirmedAt,
				DedupeKey:    "tx_cache_1",
				LineageID:    "lin_real_0001",
				SourceRefs:   []string{"src_csv_import"},
				Revision:     1,
			})
			return err
		}); err != nil {
			t.Fatal(err)
		}

		after, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if after == before {
			t.Fatal("expected cache miss after WithTx commit")
		}
		if got := len(after.SeedData().Entries); got != 5 {
			t.Fatalf("after entries = %d, want 5", got)
		}
	})

	t.Run("WithTxRollbackPreservesCache", func(t *testing.T) {
		s := testStore(t)
		if err := s.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
			t.Fatal(err)
		}
		before, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		_ = s.WithTx(ctx, func(tx *sql.Tx) error {
			return sql.ErrTxDone
		})
		after, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if after != before {
			t.Fatal("rolled-back WithTx must not invalidate cache")
		}
	})

	t.Run("ImporterCommit", func(t *testing.T) {
		s := testStore(t)
		before, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if got := len(before.SeedData().Entries); got != 0 {
			t.Fatalf("before entries = %d, want 0", got)
		}

		imp := NewImporter(s)
		content := csvLines(2, 0)
		job := beginCSVJob(t, imp, content)
		preview, err := imp.Parse(job.ID, content, ImportMapping{})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := imp.Commit(preview.PreviewID, "cache-imp-key-1"); err != nil {
			t.Fatal(err)
		}

		after, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if after == before {
			t.Fatal("expected cache miss after Importer.Commit")
		}
		if got := len(after.SeedData().Entries); got != 2 {
			t.Fatalf("after entries = %d, want 2", got)
		}
	})

	t.Run("CommitDraft", func(t *testing.T) {
		s := draftFixture(t)
		before, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if got := len(before.SeedData().Entries); got != 0 {
			t.Fatalf("before entries = %d, want 0", got)
		}

		d := propose(t, s, proposal)
		ticket := issueAgentDraft(t, s, d)
		if _, err := s.CommitDraft(ticket.DraftID, ticket, ticket.Revision); err != nil {
			t.Fatal(err)
		}

		after, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if after == before {
			t.Fatal("expected cache miss after CommitDraft")
		}
		if got := len(after.SeedData().Entries); got != 1 {
			t.Fatalf("after entries = %d, want 1", got)
		}
	})

	t.Run("CommitReview", func(t *testing.T) {
		s := testStore(t)
		if err := s.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
			t.Fatal(err)
		}
		// HistoricalSample has 3 confirmed entries and 1 pending entry (led_real_0004).
		before, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if pq := before.PendingQueue(); pq.Count != 1 {
			t.Fatalf("before pending count = %d, want 1", pq.Count)
		}

		items, err := s.PendingReviewIDs()
		if err != nil || len(items) != 1 {
			t.Fatalf("PendingReviewIDs = %+v, %v", items, err)
		}

		approve := ReviewCommand{
			ActorID:    "cache-reviewer",
			Entrypoint: "native",
			Action:     ReviewApprove,
			Reason:     "approve for cache invalidation test",
			Items:      items,
		}
		ticket, err := s.IssueReviewTicket(approve)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.CommitReview(approve, ticket, "cache-review-approve"); err != nil {
			t.Fatal(err)
		}

		confirm := approve
		confirm.Action = ReviewConfirm
		confirm.Reason = "confirm for cache invalidation test"
		confirm.Items = []ReviewItem{{ReviewID: items[0].ReviewID, ExpectedRevision: items[0].ExpectedRevision + 1}}
		ticket2, err := s.IssueReviewTicket(confirm)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.CommitReview(confirm, ticket2, "cache-review-confirm"); err != nil {
			t.Fatal(err)
		}

		after, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if after == before {
			t.Fatal("expected cache miss after CommitReview")
		}
		if pq := after.PendingQueue(); pq.Count != 0 {
			t.Fatalf("after pending count = %d, want 0", pq.Count)
		}
	})

	t.Run("Restore", func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "yunshu.db")
		s, err := OpenStore(dbPath)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = s.Close() })
		s.now = func() time.Time { return testAsOf }

		if err := s.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
			t.Fatal(err)
		}
		manifest, err := s.Backup(filepath.Join(dir, "backups"))
		if err != nil {
			t.Fatal(err)
		}

		// Add an extra entry after backup so live DB has 5 entries.
		confirmedAt := testAsOf.Format(time.RFC3339)
		added, err := s.InsertEntry(model.LedgerEntry{
			EntryID:      "led_before_restore",
			OccurredAt:   testAsOf.Add(-2 * time.Hour).Format(time.RFC3339),
			AmountMinor:  900,
			Currency:     "CNY",
			Direction:    "expense",
			AccountID:    "acct_cloud",
			MerchantName: strPtr("extra-before-restore"),
			Status:       "confirmed",
			ConfirmedAt:  &confirmedAt,
			DedupeKey:    "before_restore_1",
			LineageID:    "lin_real_0001",
			SourceRefs:   []string{"src_csv_import"},
			Revision:     1,
		})
		if err != nil || !added {
			t.Fatalf("InsertEntry = (%v, %v)", added, err)
		}

		before, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if got := len(before.SeedData().Entries); got != 5 {
			t.Fatalf("before restore entries = %d, want 5", got)
		}

		if err := s.Restore(manifest.Path); err != nil {
			t.Fatal(err)
		}

		after, err := s.Dataset(testAsOf)
		if err != nil {
			t.Fatal(err)
		}
		if after == before {
			t.Fatal("expected cache miss after Restore")
		}
		if got := len(after.SeedData().Entries); got != 4 {
			t.Fatalf("after restore entries = %d, want 4", got)
		}
	})
}

func TestDatasetCacheInvalidatesOnCrossConnectionWrite(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "shared.db")

	s1, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s1.Close() })
	s1.now = func() time.Time { return testAsOf }

	if err := s1.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
		t.Fatal(err)
	}

	// Warm s1's cache.
	ds1, err := s1.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if got := len(ds1.SeedData().Entries); got != 4 {
		t.Fatalf("s1 initial entries = %d, want 4", got)
	}
	ds1Hit, err := s1.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if ds1Hit != ds1 {
		t.Fatal("expected s1 cache hit before external write")
	}

	// Open a second Store connection (simulating CLI / MCP process) and insert an entry.
	s2, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s2.Close() })
	s2.now = func() time.Time { return testAsOf }

	confirmedAt := testAsOf.Format(time.RFC3339)
	added, err := s2.InsertEntry(model.LedgerEntry{
		EntryID:      "led_cross_conn_1",
		OccurredAt:   testAsOf.Add(-30 * time.Minute).Format(time.RFC3339),
		AmountMinor:  3300,
		Currency:     "CNY",
		Direction:    "expense",
		AccountID:    "acct_cloud",
		MerchantName: strPtr("cross-process-writer"),
		Status:       "confirmed",
		ConfirmedAt:  &confirmedAt,
		DedupeKey:    "cross_conn_1",
		LineageID:    "lin_real_0001",
		SourceRefs:   []string{"src_csv_import"},
		Revision:     1,
	})
	if err != nil || !added {
		t.Fatalf("s2.InsertEntry = (%v, %v)", added, err)
	}

	// s1 must observe PRAGMA data_version change and return the new entry.
	ds2, err := s1.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if ds2 == ds1 {
		t.Fatal("expected s1 cache invalidation after second-connection write via PRAGMA data_version")
	}
	if got := len(ds2.SeedData().Entries); got != 5 {
		t.Fatalf("s1 entries after external write = %d, want 5", got)
	}
	found := false
	for _, e := range ds2.SeedData().Entries {
		if e.EntryID == "led_cross_conn_1" {
			found = true
			break
		}
	}
	if !found {
		t.Fatal("s1 Dataset missing led_cross_conn_1 written by second connection")
	}
}

func TestDatasetCacheClearedOnClose(t *testing.T) {
	s, err := OpenStore(filepath.Join(t.TempDir(), "close.db"))
	if err != nil {
		t.Fatal(err)
	}
	s.now = func() time.Time { return testAsOf }
	if err := s.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
		t.Fatal(err)
	}

	ds, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if ds == nil {
		t.Fatal("expected non-nil dataset")
	}
	s.mu.Lock()
	cachedBefore := s.cachedDataset
	s.mu.Unlock()
	if cachedBefore == nil {
		t.Fatal("expected cachedDataset to be populated before Close()")
	}

	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s.mu.Lock()
	cachedAfter := s.cachedDataset
	s.mu.Unlock()
	if cachedAfter != nil {
		t.Fatalf("expected cachedDataset to be nil after Close(), got %p", cachedAfter)
	}

	if _, err := s.Dataset(testAsOf); err == nil {
		t.Fatal("expected Dataset() after Close() to fail")
	}
}

func TestDatasetCacheDraftProposeDoesNotBreakCommit(t *testing.T) {
	// Ensure ProposeDraft + IssueDraftTicket + CommitDraft work cleanly when Dataset is read between steps.
	s := draftFixture(t)
	d1, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	d := propose(t, s, proposal)
	d2, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if len(d2.SeedData().Entries) != 0 {
		t.Fatalf("pending draft proposal must not add ledger entries; got %d", len(d2.SeedData().Entries))
	}
	ticket := issueAgentDraft(t, s, d)
	if _, err := s.CommitDraft(ticket.DraftID, ticket, ticket.Revision); err != nil {
		t.Fatal(err)
	}
	d3, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if d3 == d1 || len(d3.SeedData().Entries) != 1 {
		t.Fatalf("expected 1 entry after CommitDraft, got %d", len(d3.SeedData().Entries))
	}
	_ = json.RawMessage(nil)
}

func TestDatasetPersistedCategoryAndExactCutoff(t *testing.T) {
	s := testStore(t)
	seed := testfixture.HistoricalSample().SeedData()
	custom := "cat_courses"
	if err := s.WithTx(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO category VALUES(?, '课程', 'expense', 0, 17, 'archived')", custom)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	seed.Categories = append(seed.Categories, model.Category{CategoryID: custom})
	seed.Entries[0].CategoryID = &custom
	if err := s.Seed(seed); err != nil {
		t.Fatal(err)
	}
	at, err := time.Parse(time.RFC3339, seed.Entries[0].OccurredAt)
	if err != nil {
		t.Fatal(err)
	}
	before, err := s.Dataset(at.Add(-time.Nanosecond))
	if err != nil {
		t.Fatal(err)
	}
	after, err := s.Dataset(at.UTC())
	if err != nil {
		t.Fatal(err)
	}
	if len(before.Entries("", "", "all", 0).Rows) != 0 {
		t.Fatal("earlier snapshot changed")
	}
	rows := after.Entries("", "", "all", 0).Rows
	if len(rows) != 1 || rows[0].CategoryName != "课程" {
		t.Fatalf("rows = %+v", rows)
	}
	cat := after.CategoryBreakdown()[0]
	if cat.CategoryID != custom || cat.AmountMinor != rows[0].AmountMinor {
		t.Fatalf("breakdown = %+v", cat)
	}
}

func TestDatasetCacheFXCutoffAcrossBusinessDays(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	seed := testfixture.HistoricalSample().SeedData()
	seed.Entries = seed.Entries[:1]
	seed.Entries[0].Currency = "USD"
	seed.Entries[0].AmountMinor = 100
	if err := s.Seed(seed); err != nil {
		t.Fatal(err)
	}
	asOf := seed.At

	// Both days see the same physical DB. Only the second business day can
	// use the newly recorded snapshot. Reading backwards must restore day one's rate.
	tomorrow := asOf.AddDate(0, 0, 1)
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		insertAuditRowForFXTest(t, tx, "aud_next_day")
		return InsertFXSnapshotTx(ctx, tx, model.FXRateSnapshot{
			SnapshotID: "fx_next_day", BaseCurrency: "USD", QuoteCurrency: "CNY", RateNum: 8, RateDen: 1,
			RateRef: "manual", RateTimestamp: tomorrow.Format(time.RFC3339), RateTimestampEpochMS: tomorrow.UnixMilli(),
			StaleAfterSeconds: 86400, ConfirmedBy: "owner", AuditID: "aud_next_day", CreatedAt: tomorrow.Format(time.RFC3339),
		})
	}); err != nil {
		t.Fatal(err)
	}
	first, err := s.Dataset(asOf)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		at   time.Time
		want int64
	}{
		{asOf, 720}, {tomorrow, 800}, {asOf, 720},
	} {
		d, err := s.Dataset(tc.at)
		if err != nil {
			t.Fatal(err)
		}
		got := d.MonthSpend().TotalMinor
		if got == nil || *got != tc.want {
			t.Fatalf("%v: total %v, want %d", tc.at, got, tc.want)
		}
		if &first.SeedData().Entries[0] != &d.SeedData().Entries[0] {
			t.Fatal("a cutoff change reloaded unchanged ledger rows")
		}
		if old := first.MonthSpend().TotalMinor; old == nil || *old != 720 || !first.AsOf().Equal(asOf) {
			t.Fatal("a cutoff change mutated an earlier reader's rates or timestamp")
		}
	}
}
