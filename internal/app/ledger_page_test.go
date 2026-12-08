package app_test

import (
	"cmp"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
	"yunshu/internal/testfixture"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func ledgerPageSQL(t *testing.T, st *store.Store, query string, args ...any) {
	t.Helper()
	if err := st.WithTx(t.Context(), func(tx *sql.Tx) error { _, err := tx.Exec(query, args...); return err }); err != nil {
		t.Fatal(err)
	}
}

func readLedgerPages(t *testing.T, a *app.App, q app.LedgerPageQuery, expected int) []model.EntryRow {
	t.Helper()
	out := []model.EntryRow{}
	seen := map[string]bool{}
	for {
		p, err := a.QueryEntriesPage(t.Context(), q)
		if err != nil {
			t.Fatal(err)
		}
		if p.Total != expected {
			t.Fatalf("total %d want %d", p.Total, expected)
		}
		for _, r := range p.Rows {
			if seen[r.EntryID] {
				t.Fatalf("entry repeated: %s", r.EntryID)
			}
			seen[r.EntryID] = true
		}
		for _, r := range p.Rows {
			out = append(out, r.EntryRow)
		}
		if p.NextCursor == nil {
			break
		}
		q.Cursor = *p.NextCursor
	}
	return out
}

func pageText(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func TestLedgerPageAllRowsAgainstSnapshotEverySortAndSize(t *testing.T) {
	demo := testfixture.Ledger()
	a, st := openTestApp(t, app.WithClock(demo.AsOf))
	if err := st.Seed(demo.SeedData()); err != nil {
		t.Fatal(err)
	}
	ds, err := st.Dataset(demo.AsOf())
	if err != nil {
		t.Fatal(err)
	}
	all := ds.Entries("", "", "all", 0).Rows
	first, err := a.QueryEntriesPage(t.Context(), app.LedgerPageQuery{})
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(first)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Rows) != 50 || len(b) > 100*1024 {
		t.Fatalf("first page rows=%d bytes=%d", len(first.Rows), len(b))
	}
	t.Logf("full ledger %d rows; default page %d rows, %d JSON bytes", len(all), len(first.Rows), len(b))
	for _, column := range []string{"business_date", "merchant_name", "category_name", "account_name", "status", "amount_minor"} {
		for _, desc := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/desc=%t", column, desc), func(t *testing.T) {
				want := slices.Clone(all)
				slices.SortFunc(want, func(a, b model.EntryRow) int {
					var order int
					switch column {
					case "business_date":
						at, _ := time.Parse(time.RFC3339Nano, a.OccurredAt)
						bt, _ := time.Parse(time.RFC3339Nano, b.OccurredAt)
						order = at.Compare(bt)
					case "merchant_name":
						order = strings.Compare(pageText(a.MerchantName), pageText(b.MerchantName))
					case "category_name":
						order = strings.Compare(a.CategoryName, b.CategoryName)
					case "account_name":
						order = strings.Compare(a.AccountName, b.AccountName)
					case "status":
						order = strings.Compare(a.Status, b.Status)
					case "amount_minor":
						order = cmp.Compare(a.AmountMinor, b.AmountMinor)
					}
					if order == 0 {
						order = strings.Compare(a.EntryID, b.EntryID)
					}
					if desc {
						return -order
					}
					return order
				})
				got := readLedgerPages(t, a, app.LedgerPageQuery{Sort: column, Desc: &desc, PageSize: 43}, len(want))
				if !reflect.DeepEqual(got, want) {
					for i := range got {
						if !reflect.DeepEqual(got[i], want[i]) {
							t.Fatalf("row %d: got %+v, want %+v", i, got[i], want[i])
						}
					}
					t.Fatalf("row count %d want %d", len(got), len(want))
				}
			})
		}
	}
}

func ledgerPageSeed(t *testing.T, st *store.Store, at time.Time, entries []model.LedgerEntry) {
	t.Helper()
	data := testfixture.HistoricalSample().SeedData()
	prototype := data.Entries[0]
	data.At = at
	data.Entries = nil
	data.Sources[0].CoverageStart = strp("2026-08-01")
	data.Sources[0].CoverageEnd = strp("2026-11-30")
	for i, r := range entries {
		r.EntryID = "led_" + r.EntryID
		r.LineageID = fmt.Sprintf("lin_page_%03d", i)
		r.ImportBatchID = prototype.ImportBatchID
		r.SourceRefs = prototype.SourceRefs
		r.AccountID = prototype.AccountID
		r.DedupeKey = r.EntryID
		r.Revision = 1
		if r.Currency == "" {
			r.Currency = "CNY"
		}
		if r.Direction == "" {
			r.Direction = "expense"
		}
		if r.Status == "" {
			r.Status = "confirmed"
		}
		switch r.Status {
		case "confirmed":
			r.ConfirmedAt = &r.OccurredAt
		case "pending":
			r.PendingReason = strp("missing_evidence")
		case "excluded":
			r.ExcludedReason = strp("duplicate")
		}
		data.Entries = append(data.Entries, r)
	}
	if err := st.Seed(data); err != nil {
		t.Fatal(err)
	}
}

func TestLedgerPageExactCutoffOffsetsAndCursor(t *testing.T) {
	at := time.Date(2026, 11, 24, 0, 1, 0, 123456789, model.Shanghai)
	now := at
	a, st := openTestApp(t, app.WithClock(func() time.Time { return now }))
	ledgerPageSeed(t, st, at, []model.LedgerEntry{
		{EntryID: "future", OccurredAt: "2026-11-23T16:01:00.123456790Z", AmountMinor: 999},
		{EntryID: "equal_a", OccurredAt: "2026-11-23T11:01:00.123456789-05:00", AmountMinor: 30},
		{EntryID: "equal_b", OccurredAt: "2026-11-24T00:01:00.123456789+08:00", AmountMinor: 20},
		{EntryID: "z_earlier", OccurredAt: "2026-11-23T16:01:00.123456788Z", AmountMinor: 15},
		{EntryID: "before_midnight", OccurredAt: "2026-11-23T15:59:00Z", AmountMinor: 10},
	})
	q := app.LedgerPageQuery{From: "2026-11-24", To: "2026-11-24", PageSize: 1}
	p, err := a.QueryEntriesPage(t.Context(), q)
	if err != nil || len(p.Rows) != 1 || p.Rows[0].EntryID != "led_equal_b" || p.Total != 3 || p.NextCursor == nil {
		t.Fatalf("first=%+v err=%v", p, err)
	}
	q.Cursor = *p.NextCursor
	now = at.AddDate(0, 0, 1)
	tail := readLedgerPages(t, a, q, 3)
	if len(tail) != 2 || tail[0].EntryID != "led_equal_a" || tail[1].EntryID != "led_z_earlier" {
		t.Fatalf("tail=%+v", tail)
	}
	s, err := a.EntriesSummary(t.Context(), q)
	if err != nil || s.AsOf != p.AsOf || s.Total != 3 || s.TotalMinor == nil || *s.TotalMinor != 65 {
		t.Fatalf("summary=%+v err=%v", s, err)
	}
	assertWarmSummary(t, a, q, s)
	for _, bad := range []app.LedgerPageQuery{
		{PageSize: -1},
		{PageSize: 201},
		{Status: "incomplete"},
		{Sort: "injection"},
		{From: "2026-02-30"},
		{From: "2027-01-01", To: "2026-12-31"},
		{Days: 91},
		{AsOf: "bad"},
		{Cursor: "lpage_Zg"},
		{Cursor: "lpage_e30"},
		{Cursor: q.Cursor, Status: "pending"},
		{Cursor: q.Cursor, Sort: "merchant_name"},
		{Cursor: q.Cursor, From: q.From, To: q.To, AsOf: now.Format(time.RFC3339Nano)},
		{EntryIDs: []string{" "}},
	} {
		if _, err := a.QueryEntriesPage(t.Context(), bad); err == nil {
			t.Errorf("page accepted %+v", bad)
		}
		if _, err := a.EntriesSummary(t.Context(), bad); err == nil {
			t.Errorf("summary accepted %+v", bad)
		}
	}
}

func TestEntriesSummaryFinancialSemanticsAndFilters(t *testing.T) {
	a, st := openTestApp(t)
	ctx := t.Context()
	at := "2026-11-24T08:00:00+08:00"
	cat := strp("cat_food")
	shop := strp("Café 50%_off")
	ledgerPageSeed(t, st, fixedClock, []model.LedgerEntry{
		{EntryID: "expense", OccurredAt: at, AmountMinor: 1000, CategoryID: cat, MerchantName: shop},
		{EntryID: "refund", OccurredAt: at, AmountMinor: 1200, Direction: "refund", CategoryID: cat, MerchantName: shop},
		{EntryID: "previous", OccurredAt: "2026-10-16T09:00:00+08:00", AmountMinor: 1500},
		{EntryID: "excluded", OccurredAt: at, AmountMinor: 150, Status: "excluded", Currency: "USD"},
		{EntryID: "income", OccurredAt: at, AmountMinor: 10000, Direction: "income", Currency: "USD"},
		{EntryID: "pending", OccurredAt: at, AmountMinor: 350, Status: "pending"},
		{EntryID: "old", OccurredAt: "2026-11-03T07:00:00Z", AmountMinor: 502},
	})
	ledgerPageSQL(t, st, "UPDATE category SET name='归档餐饮',status='archived' WHERE category_id='cat_food'")
	ledgerPageSQL(t, st, `INSERT INTO attachment_blob(blob_id,sha256,mime_type,ext,byte_size,exif_stripped,rel_path,created_at) VALUES('blb_page','digest','image/png','png',1,1,'test',?)`, at)
	ledgerPageSQL(t, st, `INSERT INTO attachment_link(link_id,blob_id,entity_type,entity_id,role,created_at,removed_at) VALUES('att_a','blb_page','entry','led_refund','receipt',?,NULL),('att_b','blb_page','entry','led_refund','invoice',?,NULL),('att_c','blb_page','entry','led_expense','receipt',?,?)`, at, at, at, at)
	rec, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "page-settle", OccurredAt: at, MerchantName: strp("Dollar shop"), Currency: "USD", AmountMinor: 20000, Settlement: &app.EntrySettlementInput{SettlementCurrency: "CNY", SettlementAmountMinor: 135678, SettlementMode: "actual_billed", SettlementDate: "2026-11-24"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{rec.EntryID}, app.WriteRequest{IdempotencyKey: "page-confirm"}); err != nil {
		t.Fatal(err)
	}
	s, err := a.EntriesSummary(ctx, app.LedgerPageQuery{Days: 14, PageSize: 1})
	if err != nil {
		t.Fatal(err)
	}
	day := s.Daily[13]
	if s.Total != 8 || s.TotalMinor == nil || *s.TotalMinor != 137480 ||
		s.CurrentMinor == nil || *s.CurrentMinor != 135980 || s.PreviousMinor == nil || *s.PreviousMinor != 1500 {
		t.Fatalf("ledger and fixed-window totals: %+v", s)
	}
	if s.DailyTotalMinor != 135478 || day.PendingMinor != 350 || day.Count != 3 ||
		s.CurrentCoveredDays != 30 || s.DailyCoveredDays != 14 || !s.PrevCovered || s.MissingFX != 0 {
		t.Fatalf("daily amounts and coverage: %+v last=%+v", s, day)
	}
	if s.EvidenceCount != 1 || s.PendingAmountMinor == nil || *s.PendingAmountMinor != 350 ||
		s.ExcludedAmountMinor == nil || *s.ExcludedAmountMinor != 150 || pageText(s.ExcludedCurrency) != "USD" {
		t.Fatalf("queues and evidence: %+v", s)
	}
	if len(s.Merchants) != 1 || s.Merchants[0].NowMinor != 135678 {
		t.Fatalf("merchants=%+v", s.Merchants)
	}
	yes, no := true, false
	for _, f := range []struct {
		q     app.LedgerPageQuery
		count int
	}{
		{app.LedgerPageQuery{CategoryID: "cat_food", MerchantName: *shop}, 2},
		{app.LedgerPageQuery{Status: "draft"}, 1},
		{app.LedgerPageQuery{CategoryID: "uncategorized"}, 6},
		{app.LedgerPageQuery{Keyword: "归档餐饮"}, 2},
		{app.LedgerPageQuery{Keyword: "cafÉ 50%_"}, 2},
		{app.LedgerPageQuery{Keyword: "1,356.78"}, 1},
		{app.LedgerPageQuery{Keyword: "1356.78"}, 1},
		{app.LedgerPageQuery{EntryIDs: []string{"led_refund", "led_expense", "led_expense"}}, 2},
		{app.LedgerPageQuery{HasEvidence: &yes, AccountID: "acct_cloud"}, 1},
		{app.LedgerPageQuery{HasEvidence: &no}, 7},
		{app.LedgerPageQuery{Keyword: "%_absent"}, 0},
	} {
		p, err := a.QueryEntriesPage(ctx, f.q)
		if err != nil || p.Total != f.count {
			t.Fatalf("query %+v: page=%+v err=%v", f.q, p, err)
		}
		summary, err := a.EntriesSummary(ctx, f.q)
		if err != nil || summary.Total != f.count {
			t.Fatalf("query %+v: summary=%+v err=%v", f.q, summary, err)
		}
		assertWarmSummary(t, a, f.q, summary)
		if f.q.HasEvidence == &yes && (p.Rows[0].AttachmentCount != 2 || p.Rows[0].CategoryName != "归档餐饮" || summary.TotalMinor == nil || *summary.TotalMinor != -1200) {
			t.Fatal("evidence projection/filtered refund", p, summary)
		}
	}
	// An enabled USD default rate is present in every migrated store. Only a
	// persisted settlement represents billed CNY on this screen.
	usd, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "page-unsettled", OccurredAt: at, MerchantName: shop, AmountMinor: 123, Currency: "USD"})
	if err != nil {
		t.Fatal(err)
	}
	pendingFX, err := a.EntriesSummary(ctx, app.LedgerPageQuery{})
	if err != nil || pendingFX.DailyMissingFX != 1 || pendingFX.MissingFX != 0 || pendingFX.PendingCurrency != nil || pendingFX.PendingAmountMinor != nil {
		t.Fatalf("pendingFx=%+v err=%v", pendingFX, err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{usd.EntryID}, app.WriteRequest{IdempotencyKey: "page-confirm-usd"}); err != nil {
		t.Fatal(err)
	}
	s, err = a.EntriesSummary(ctx, app.LedgerPageQuery{})
	if err != nil || s.MissingFX != 1 || s.CurrentMissingFX != 1 || s.DailyMissingFX != 1 || s.MerchantMissingFX != 1 || s.TotalMinor != nil || s.CurrentMinor != nil || s.PreviousMinor != nil {
		t.Fatalf("foreign summary=%+v err=%v", s, err)
	}
	assertWarmSummary(t, a, app.LedgerPageQuery{}, s)
}

func TestLedgerPageRejectsOutOfBoundsAnchorAndFormatsFX(t *testing.T) {
	a, st := openTestApp(t)
	at := "2026-11-24T08:00:00+08:00"
	ledgerPageSeed(t, st, fixedClock, []model.LedgerEntry{{EntryID: "yen", OccurredAt: at, AmountMinor: 12345, Currency: "JPY"}, {EntryID: "dinar", OccurredAt: at, AmountMinor: 987654, Currency: "KWD"}})
	for _, term := range []string{"12,345", "12345", "987.654"} {
		p, err := a.QueryEntriesPage(t.Context(), app.LedgerPageQuery{Keyword: term})
		if err != nil || p.Total != 1 {
			t.Fatalf("search %s: %+v %v", term, p, err)
		}
	}
	p, err := a.QueryEntriesPage(t.Context(), app.LedgerPageQuery{PageSize: 1})
	if err != nil || p.NextCursor == nil {
		t.Fatal(p, err)
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(*p.NextCursor, "lpage_"))
	if err != nil {
		t.Fatal(err)
	}
	var anchor map[string]json.RawMessage
	if err = json.Unmarshal(raw, &anchor); err != nil {
		t.Fatal(err)
	}
	anchor["i"] = json.RawMessage(`"led_outside"`)
	raw, err = json.Marshal(anchor)
	if err != nil {
		t.Fatal(err)
	}
	q := app.LedgerPageQuery{Cursor: "lpage_" + base64.RawURLEncoding.EncodeToString(raw)}
	if _, err = a.QueryEntriesPage(t.Context(), q); err == nil {
		t.Fatal("accepted absent anchor")
	}
	if _, err = a.EntriesSummary(t.Context(), q); err == nil {
		t.Fatal("summary accepted absent anchor")
	}
}

func assertWarmSummary(t *testing.T, a *app.App, q app.LedgerPageQuery, want app.LedgerSummary) {
	t.Helper()
	got, err := a.EntriesSummary(t.Context(), q)
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("cached summary for %+v: %+v, want %+v, err=%v", q, got, want, err)
	}
}

func TestEntriesSummarySnapshotInvalidationAndCopy(t *testing.T) {
	now := fixedClock
	a, st := openTestApp(t, app.WithClock(func() time.Time { return now }))
	q := app.LedgerPageQuery{}
	cat := strp("cat_food")
	ledgerPageSeed(t, st, now, []model.LedgerEntry{
		{EntryID: "first", OccurredAt: now.Add(-time.Hour).Format(time.RFC3339Nano), AmountMinor: 100, CategoryID: cat, MerchantName: strp("shop")},
		{EntryID: "tomorrow", OccurredAt: now.AddDate(0, 0, 1).Format(time.RFC3339Nano), AmountMinor: 55},
		{EntryID: "prev", OccurredAt: now.AddDate(0, 0, -31).Format(time.RFC3339Nano), AmountMinor: 7},
		{EntryID: "pending", OccurredAt: now.Format(time.RFC3339Nano), AmountMinor: 80, Status: "pending"},
		{EntryID: "excluded", OccurredAt: now.Format(time.RFC3339Nano), AmountMinor: 50, Status: "excluded"},
	})
	read := func(total int, minor int64) app.LedgerSummary {
		t.Helper()
		s, err := a.EntriesSummary(t.Context(), q)
		if err != nil || s.Total != total || s.TotalMinor == nil || *s.TotalMinor != minor {
			t.Fatalf("want %d rows %d minor: %+v %v", total, minor, s, err)
		}
		return s
	}
	initial := read(4, 107)
	frozen, err := json.Marshal(initial)
	if err != nil {
		t.Fatal(err)
	}
	corrupt := func(s app.LedgerSummary) {
		s.StatusCounts["confirmed"] = 100
		s.AccountNames[0] = "changed"
		s.Daily[0].Date = "changed"
		s.Groups[0].Count = 123
		*s.Groups[0].TotalMinor = 111
		m := &s.Merchants[0]
		m.Count = 444
		*m.PrevMinor = 42
		*m.CategoryID = "other"
		for _, v := range []*int64{s.PendingAmountMinor, s.ExcludedAmountMinor, s.CurrentMinor, s.PreviousMinor, s.TotalMinor} {
			*v = -1
		}
		*s.PendingCurrency = "XYZ"
		*s.ExcludedCurrency = "XYZ"
	}
	corrupt(initial)
	corrupt(read(4, 107))
	got, err := json.Marshal(read(4, 107))
	if err != nil || string(got) != string(frozen) {
		t.Fatalf("caller mutation leaked into cache: %s %v", got, err)
	}
	backup, err := st.Backup(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ledgerPageSQL(t, st, "UPDATE ledger_entries SET amount_minor=101 WHERE entry_id='led_first'")
	read(4, 108)
	db, err := sql.Open("sqlite", st.Path())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("UPDATE ledger_entries SET amount_minor=105 WHERE entry_id='led_first'"); err != nil {
		t.Fatal(err)
	}
	read(4, 112)
	rolledBack := errors.New("roll back fixture update")
	err = st.WithTx(t.Context(), func(tx *sql.Tx) error {
		if _, err := tx.Exec("UPDATE ledger_entries SET amount_minor=888 WHERE entry_id='led_first'"); err != nil {
			return err
		}
		return rolledBack
	})
	if !errors.Is(err, rolledBack) {
		t.Fatal(err)
	}
	read(4, 112)
	if err := st.Restore(backup.Path); err != nil {
		t.Fatal(err)
	}
	read(4, 107)
	now = now.AddDate(0, 0, 1)
	s := read(5, 162)
	if s.Daily[len(s.Daily)-1].Date != now.Format(time.DateOnly) {
		t.Fatal(s.Daily)
	}
}

// The Dataset normalizes merchant aliases for display. The ledger summary has
// always grouped on stored labels, including when several aliases share a name.
func TestEntriesSummaryDatasetAndSQLParity(t *testing.T) {
	a, st := openTestApp(t)
	at := "2026-11-24T08:00:00.123456700+08:00"
	cat := strp("cat_food")
	merchant := strp("tencent cloud")
	ledgerPageSeed(t, st, fixedClock, []model.LedgerEntry{
		{EntryID: "a", OccurredAt: at, MerchantName: merchant, CategoryID: cat, AmountMinor: 450},
		{EntryID: "b", OccurredAt: at, MerchantName: merchant, AmountMinor: 100, Direction: "refund"},
		{EntryID: "later", OccurredAt: "2026-11-24T08:00:00.123456701+08:00", MerchantName: merchant, CategoryID: cat, AmountMinor: 1, Currency: "USD"},
		{EntryID: "alias", OccurredAt: at, MerchantName: strp("腾讯云"), CategoryID: cat, AmountMinor: 50},
	})
	ledgerPageSQL(t, st, "UPDATE category SET status='archived',name='归档餐饮' WHERE category_id='cat_food'")
	rec, err := a.RecordEntry(t.Context(), app.WriteRequest{IdempotencyKey: "settled-alias", OccurredAt: at, MerchantName: strp("腾讯云"), Currency: "USD", AmountMinor: 6, Settlement: &app.EntrySettlementInput{SettlementCurrency: "CNY", SettlementAmountMinor: 43, SettlementMode: "actual_billed", SettlementDate: "2026-11-24"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.ConfirmEntries(t.Context(), []string{rec.EntryID}, app.WriteRequest{IdempotencyKey: "confirm-alias"}); err != nil {
		t.Fatal(err)
	}
	q := app.LedgerPageQuery{}
	want, err := a.EntriesSummary(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	if want.MissingFX != 1 || len(want.Merchants) != 2 || want.Merchants[0].Merchant != *merchant || want.Merchants[0].NowMinor != 350 || want.Merchants[0].CategoryID != nil || want.Merchants[1].NowMinor != 93 {
		t.Fatalf("unexpected ranking: %+v", want)
	}
	// Clear the result cache without changing the selected data, then populate
	// the eligible snapshot on the very same connection.
	ledgerPageSQL(t, st, "UPDATE ledger_entries SET amount_minor=amount_minor WHERE entry_id='led_a'")
	if _, err = st.Dataset(fixedClock); err != nil {
		t.Fatal(err)
	}
	assertWarmSummary(t, a, q, want)
	assertWarmSummary(t, a, q, want)
}
