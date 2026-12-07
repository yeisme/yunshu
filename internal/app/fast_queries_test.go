package app_test

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func TestSearchFastFTS5AmountFiltersTriggersAndValidation(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "fast-search.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	now := time.Date(2026, 11, 25, 10, 0, 0, 0, model.Shanghai)
	a := app.New(st, app.WithClock(func() time.Time { return now }))

	catFood, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "fs-cat-food", Name: "精品咖啡餐饮", Kind: "expense"})
	if err != nil {
		t.Fatal(err)
	}
	catCloud, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "fs-cat-cloud", Name: "云端基础设施", Kind: "expense"})
	if err != nil {
		t.Fatal(err)
	}

	e1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "fs-e1",
		OccurredAt:     "2026-11-10T09:30:00+08:00",
		AmountMinor:    3800,
		Currency:       "CNY",
		Direction:      "expense",
		CategoryID:     &catFood.CategoryID,
		MerchantName:   strp("上海星巴克臻选店"),
		Note:           strp("燕麦拿铁咖啡"),
	})
	if err != nil {
		t.Fatal(err)
	}
	e2, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "fs-e2",
		OccurredAt:     "2026-11-12T14:00:00+08:00",
		AmountMinor:    68000,
		Currency:       "CNY",
		Direction:      "expense",
		CategoryID:     &catCloud.CategoryID,
		MerchantName:   strp("阿里云计算ECS"),
		Note:           strp("年度续费"),
	})
	if err != nil {
		t.Fatal(err)
	}
	e3, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "fs-e3",
		OccurredAt:     "2026-11-15T18:00:00+08:00",
		AmountMinor:    50000,
		Currency:       "CNY",
		Direction:      "income",
		MerchantName:   strp("客户回款"),
		Note:           strp("设计尾款"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{e1.EntryID, e2.EntryID}, app.WriteRequest{
		IdempotencyKey:    "fs-confirm",
		ExpectedRevisions: map[string]int{e1.EntryID: e1.Revision, e2.EntryID: e2.Revision},
	}); err != nil {
		t.Fatal(err)
	}

	// 1. FTS5 Chinese trigram substring match (middle of merchant name!).
	res, err := a.SearchFast(ctx, app.FastSearchRequest{Query: "星巴克"})
	if err != nil || !res.UsedFTS || res.TotalCount != 1 || len(res.Rows) != 1 || res.Rows[0].EntryID != e1.EntryID {
		t.Fatalf("SearchFast(星巴克) = %+v err=%v", res, err)
	}

	// 2. Short 2-char token falls back cleanly without FTS5 failure.
	res, err = a.SearchFast(ctx, app.FastSearchRequest{Query: "拿铁"})
	if err != nil || res.UsedFTS || res.TotalCount != 1 || res.Rows[0].EntryID != e1.EntryID {
		t.Fatalf("SearchFast(拿铁) = %+v err=%v", res, err)
	}

	// 3. Inline amount predicates: >500 excludes 500.00 (50000) and matches 680.00 (68000).
	res, err = a.SearchFast(ctx, app.FastSearchRequest{Query: ">500"})
	if err != nil || res.TotalCount != 1 || res.Rows[0].EntryID != e2.EntryID {
		t.Fatalf("SearchFast(>500) = %+v err=%v", res, err)
	}
	// >=500 includes 500.00 (e3) and 680.00 (e2).
	res, err = a.SearchFast(ctx, app.FastSearchRequest{Query: ">=500"})
	if err != nil || res.TotalCount != 2 {
		t.Fatalf("SearchFast(>=500) = %+v err=%v", res, err)
	}
	// Combined FTS + range + status + month.
	res, err = a.SearchFast(ctx, app.FastSearchRequest{Query: "阿里云 500-800", Status: "confirmed", Month: "2026-11"})
	if err != nil || !res.UsedFTS || res.TotalCount != 1 || res.Rows[0].EntryID != e2.EntryID {
		t.Fatalf("SearchFast(阿里云 500-800) = %+v err=%v", res, err)
	}
	// Uncategorized filter matches e3 (nil category_id).
	res, err = a.SearchFast(ctx, app.FastSearchRequest{CategoryID: "uncategorized"})
	if err != nil || res.TotalCount != 1 || res.Rows[0].EntryID != e3.EntryID {
		t.Fatalf("SearchFast(uncategorized) = %+v err=%v", res, err)
	}
	// Special FTS5 punctuation must never raise a syntax error.
	res, err = a.SearchFast(ctx, app.FastSearchRequest{Query: `foo"bar* -OR (NOT:baz)`})
	if err != nil || res.TotalCount != 0 {
		t.Fatalf("SearchFast(special chars) = %+v err=%v", res, err)
	}

	// 4. UPDATE trigger keeps FTS5 synchronized when merchant_name changes.
	if _, err := a.EditEntry(ctx, e1.EntryID, app.WriteRequest{
		IdempotencyKey:   "fs-edit-e1",
		ExpectedRevision: 2,
		MerchantName:     strp("蓝瓶咖啡上海店"),
	}); err != nil {
		t.Fatal(err)
	}
	resOld, err := a.SearchFast(ctx, app.FastSearchRequest{Query: "星巴克"})
	if err != nil || resOld.TotalCount != 0 {
		t.Fatalf("after edit, old term still matched: %+v err=%v", resOld, err)
	}
	resNew, err := a.SearchFast(ctx, app.FastSearchRequest{Query: "蓝瓶咖啡"})
	if err != nil || resNew.TotalCount != 1 || resNew.Rows[0].EntryID != e1.EntryID {
		t.Fatalf("after edit, new term did not match: %+v err=%v", resNew, err)
	}

	// 5. Existing DB backfill: drop FTS5 + triggers, close & reopen -> EnsurePerfIndexes rebuilds FTS5.
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			DROP TRIGGER ledger_entries_fts_ai;
			DROP TRIGGER ledger_entries_fts_ad;
			DROP TRIGGER ledger_entries_fts_au;
			DROP TABLE ledger_entries_fts;
		`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	a2 := app.New(reopened, app.WithClock(func() time.Time { return now }))
	resBackfill, err := a2.SearchFast(ctx, app.FastSearchRequest{Query: "阿里云"})
	if err != nil || resBackfill.TotalCount != 1 || resBackfill.Rows[0].EntryID != e2.EntryID {
		t.Fatalf("after FTS5 backfill on reopen, SearchFast(阿里云) = %+v err=%v", resBackfill, err)
	}

	// 6. Negative validation cases.
	negCases := []struct {
		name string
		req  app.FastSearchRequest
		code string
	}{
		{"nul_query", app.FastSearchRequest{Query: "abc\x00def"}, app.CodeInvalidArgument},
		{"bad_status", app.FastSearchRequest{Status: "unknown"}, app.CodeInvalidArgument},
		{"bad_direction", app.FastSearchRequest{Direction: "sideways"}, app.CodeInvalidArgument},
		{"bad_month", app.FastSearchRequest{Month: "2026-13"}, app.CodeInvalidArgument},
		{"bad_range", app.FastSearchRequest{From: "2026-11-20", To: "2026-11-10"}, app.CodeInvalidRange},
		{"bad_limit_neg", app.FastSearchRequest{Limit: -1}, app.CodeInvalidArgument},
		{"bad_limit_over", app.FastSearchRequest{Limit: 201}, app.CodeInvalidArgument},
		{"bad_offset", app.FastSearchRequest{Offset: -5}, app.CodeInvalidArgument},
		{"bad_min_minor", app.FastSearchRequest{MinMinor: int64p(-1)}, app.CodeInvalidArgument},
		{"bad_max_minor", app.FastSearchRequest{MaxMinor: int64p(-1)}, app.CodeInvalidArgument},
	}
	for _, tc := range negCases {
		if _, err := a2.SearchFast(ctx, tc.req); app.ErrorCode(err) != tc.code {
			t.Errorf("%s: got err=%v (code=%s), want %s", tc.name, err, app.ErrorCode(err), tc.code)
		}
	}
}

func TestCalendarMonthCategoriesAndSubscriptionForecastFast(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, model.Shanghai)
	a, _ := openTestApp(t, app.WithClock(func() time.Time { return now }))

	catFood, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "cm-cat-food", Name: "工作日餐饮", Kind: "expense"})
	if err != nil {
		t.Fatal(err)
	}
	eExp, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "cm-e1", OccurredAt: "2026-11-05T10:00:00+08:00",
		AmountMinor: 12000, Currency: "CNY", Direction: "expense", CategoryID: &catFood.CategoryID, MerchantName: strp("午餐"),
	})
	if err != nil {
		t.Fatal(err)
	}
	eInc, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "cm-e2", OccurredAt: "2026-11-05T18:00:00+08:00",
		AmountMinor: 50000, Currency: "CNY", Direction: "income", MerchantName: strp("工资"),
	})
	if err != nil {
		t.Fatal(err)
	}
	ePend, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "cm-e3", OccurredAt: "2026-11-05T20:00:00+08:00",
		AmountMinor: 3500, Currency: "CNY", Direction: "expense", MerchantName: strp("待确认外卖"),
	})
	if err != nil {
		t.Fatal(err)
	}
	eVoid, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "cm-e4", OccurredAt: "2026-11-05T21:00:00+08:00",
		AmountMinor: 99900, Currency: "CNY", Direction: "expense", MerchantName: strp("作废条目"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{eExp.EntryID, eInc.EntryID}, app.WriteRequest{
		IdempotencyKey:    "cm-conf",
		ExpectedRevisions: map[string]int{eExp.EntryID: eExp.Revision, eInc.EntryID: eInc.Revision},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.VoidEntry(ctx, eVoid.EntryID, app.WriteRequest{
		IdempotencyKey: "cm-void", ExpectedRevision: eVoid.Revision, Reason: "重复",
	}); err != nil {
		t.Fatal(err)
	}
	_ = ePend

	cal, err := a.CalendarMonth(ctx, "2026-11")
	if err != nil {
		t.Fatal(err)
	}
	if cal.Month != "2026-11" || len(cal.Days) != 1 || cal.TotalExpenseMinor != 12000 || cal.TotalIncomeMinor != 50000 || cal.TotalCount != 3 || cal.TotalPendingCount != 1 {
		t.Fatalf("CalendarMonth(2026-11) = %+v", cal)
	}
	if cal.Days[0].Date != "2026-11-05" || cal.Days[0].ExpenseMinor != 12000 || cal.Days[0].IncomeMinor != 50000 || cal.Days[0].PendingCount != 1 {
		t.Fatalf("CalendarMonth day[0] = %+v", cal.Days[0])
	}
	// Empty month returns non-nil empty slice.
	emptyCal, err := a.CalendarMonth(ctx, "2025-01")
	if err != nil || emptyCal.Days == nil || len(emptyCal.Days) != 0 {
		t.Fatalf("CalendarMonth(2025-01) = %+v err=%v", emptyCal, err)
	}
	if _, err := a.CalendarMonth(ctx, "2026-13"); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("bad month expected CodeInvalidArgument, got %v", err)
	}

	// MonthlyCategorySummaryFast
	catSum, err := a.MonthlyCategorySummaryFast(ctx, "2026-11")
	if err != nil || catSum.TotalExpenseMinor != 12000 || catSum.TotalIncomeMinor != 50000 || catSum.PendingCount != 1 {
		t.Fatalf("MonthlyCategorySummaryFast = %+v err=%v", catSum, err)
	}
	if len(catSum.Items) < 1 || catSum.Items[0].CategoryID != catFood.CategoryID || catSum.Items[0].ShareBp != 10000 {
		t.Fatalf("MonthlyCategorySummaryFast items = %+v", catSum.Items)
	}
	if _, err := a.MonthlyCategorySummaryFast(ctx, "invalid"); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("bad category month expected CodeInvalidArgument, got %v", err)
	}

	// SubscriptionForecastFast
	if _, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey: "sub-f1", MerchantName: "iCloud+", PriceMinor: int64p(2100),
		BillingPeriod: "monthly", NextRenewalAt: strp("2026-11-25"),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey: "sub-f2", MerchantName: "JetBrains", PriceMinor: int64p(120000),
		BillingPeriod: "yearly", NextRenewalAt: strp("2026-12-10"),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey: "sub-f3", MerchantName: "未知价格服务", PriceMinor: nil,
		BillingPeriod: "monthly", NextRenewalAt: strp("2027-01-05"),
	}); err != nil {
		t.Fatal(err)
	}
	fc, err := a.SubscriptionForecastFast(ctx, "2026-11-20")
	if err != nil {
		t.Fatal(err)
	}
	// Monthly eq: 2100 + 120000/12 (10000) = 12100. Annual eq: 2100*12 (25200) + 120000 = 145200.
	if fc.ActiveCount != 3 || fc.UnknownPriceCount != 1 || fc.MonthlyEquivalentMinor != 12100 || fc.AnnualEquivalentMinor != 145200 {
		t.Fatalf("SubscriptionForecastFast totals = %+v", fc)
	}
	if fc.DueIn7dCount != 1 || fc.DueIn7dMinor != 2100 || fc.DueIn30dCount != 2 || fc.DueIn30dMinor != 122100 || fc.DueIn90dCount != 3 {
		t.Fatalf("SubscriptionForecastFast buckets = %+v", fc)
	}
	if _, err := a.SubscriptionForecastFast(ctx, "not-a-date"); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("bad asOf expected CodeInvalidArgument, got %v", err)
	}
}

func TestFastQueries50KPerformanceAndPlans(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping 50K benchmark test in -short mode")
	}
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "bench50k.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// Seed 50,000 deterministic ledger entries in one transaction.
	const totalRows = 50000
	baseTime := time.Date(2026, 11, 30, 23, 0, 0, 0, model.Shanghai)
	a := app.New(st, app.WithClock(func() time.Time { return baseTime }))
	acct, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "bench50k-acct", Name: "基准测试卡", AccountType: "bank", Currency: "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	var cats []string
	for idx, name := range []string{"基准餐饮", "基准交通", "基准购物", "基准水电", "基准云服务"} {
		c, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
			IdempotencyKey: fmt.Sprintf("bench50k-cat-%d", idx), Name: name, Kind: "expense",
		})
		if err != nil {
			t.Fatal(err)
		}
		cats = append(cats, c.CategoryID)
	}
	merchants := []string{"日常超市", "滴滴出行", "美团外卖", "瑞幸咖啡", "京东商城", "盒马鲜生", "地铁通勤", "电费缴纳"}
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO ledger_sources(source_id, name, source_type, status) VALUES('src_bench', 'Bench', 'manual', 'active');
			INSERT OR IGNORE INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row) VALUES('lin_bench', 'src_bench', 'h_bench', 'loc_bench', '2026-01-01T00:00:00+08:00', '{}');
		`); err != nil {
			return err
		}
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO ledger_entries(
				entry_id, occurred_at, business_date, amount_minor, currency, direction,
				account_id, category_id, merchant_name, note, status, pending_reason, confirmed_at,
				dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms
			) VALUES (?, ?, ?, ?, 'CNY', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'lin_bench', 'src_bench', ?, ?)`)
		if err != nil {
			return err
		}
		defer stmt.Close()
		metaStmt, err := tx.PrepareContext(ctx, `INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES(?, 1, '["src_bench"]')`)
		if err != nil {
			return err
		}
		defer metaStmt.Close()

		for i := range totalRows {
			id := fmt.Sprintf("led_b%06d", i)
			ts := baseTime.Add(-time.Duration(i) * 15 * time.Minute)
			bdate := ts.Format(time.DateOnly)
			occ := ts.Format(time.RFC3339)
			epochMS := ts.UnixMilli()

			merchant := merchants[i%len(merchants)]
			if i%75 == 0 {
				merchant = "上海星巴克臻选店"
			} else if i%223 == 0 {
				merchant = "阿里云计算服务"
			}
			amt := int64((i%1000)+1) * 100 // 1.00 .. 1000.00 CNY (~50% > 500)
			dir := "expense"
			if i%10 == 0 {
				dir = "income"
			}
			status := "confirmed"
			var pendReason, confAt any = nil, occ
			if i%5 == 0 {
				status = "pending"
				pendReason = "missing_evidence"
				confAt = nil
			}
			cat := cats[i%len(cats)]
			if _, err := stmt.ExecContext(ctx, id, occ, bdate, amt, dir, acct.AccountID, cat, merchant, "基准测试备注", status, pendReason, confAt, id, id, epochMS); err != nil {
				return err
			}
			if _, err := metaStmt.ExecContext(ctx, id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	measure := func(name string, fn func() error) time.Duration {
		t.Helper()
		// Warmup once, then measure median of 5 runs.
		if err := fn(); err != nil {
			t.Fatalf("%s warmup: %v", name, err)
		}
		var total time.Duration
		const runs = 5
		for range runs {
			start := time.Now()
			if err := fn(); err != nil {
				t.Fatalf("%s run: %v", name, err)
			}
			total += time.Since(start)
		}
		avg := total / runs
		t.Logf("[50K] %-32s avg=%v", name, avg)
		return avg
	}

	var sbCount, aliCount, gt500Count int
	dSB := measure("SearchFast(星巴克)", func() error {
		r, err := a.SearchFast(ctx, app.FastSearchRequest{Query: "星巴克", Limit: 50})
		sbCount = r.TotalCount
		return err
	})
	dAli := measure("SearchFast(阿里云)", func() error {
		r, err := a.SearchFast(ctx, app.FastSearchRequest{Query: "阿里云", Limit: 50})
		aliCount = r.TotalCount
		return err
	})
	dGT500 := measure("SearchFast(>500)", func() error {
		r, err := a.SearchFast(ctx, app.FastSearchRequest{Query: ">500", Limit: 50})
		gt500Count = r.TotalCount
		return err
	})
	dCal := measure("CalendarMonth(2026-11)", func() error {
		r, err := a.CalendarMonth(ctx, "2026-11")
		if err != nil {
			return err
		}
		if len(r.Days) == 0 {
			return fmt.Errorf("empty calendar month")
		}
		return nil
	})
	dCat := measure("MonthlyCategorySummaryFast", func() error {
		r, err := a.MonthlyCategorySummaryFast(ctx, "2026-11")
		if err != nil {
			return err
		}
		if len(r.Items) == 0 {
			return fmt.Errorf("empty category summary")
		}
		return nil
	})
	dConfPage := measure("QueryEntriesPage(confirmed,p1+p2)", func() error {
		p1, err := a.QueryEntriesPage(ctx, app.LedgerPageQuery{Status: "confirmed", PageSize: 50})
		if err != nil || len(p1.Rows) != 50 || p1.NextCursor == nil {
			return fmt.Errorf("confirmed p1: len=%d cursor=%v err=%v", len(p1.Rows), p1.NextCursor, err)
		}
		p2, err := a.QueryEntriesPage(ctx, app.LedgerPageQuery{Status: "confirmed", PageSize: 50, Cursor: *p1.NextCursor})
		if err != nil || len(p2.Rows) != 50 {
			return fmt.Errorf("confirmed p2: len=%d err=%v", len(p2.Rows), err)
		}
		return nil
	})
	_ = dConfPage

	if sbCount == 0 || aliCount == 0 || gt500Count < 20000 {
		t.Fatalf("unexpected hit counts: sb=%d ali=%d >500=%d", sbCount, aliCount, gt500Count)
	}
	// Verify EXPLAIN QUERY PLAN for CalendarMonth uses covering index (no full table scan).
	if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `EXPLAIN QUERY PLAN
			SELECT business_date, SUM(amount_minor)
			FROM ledger_entries
			WHERE business_date >= '2026-11-01' AND business_date <= '2026-11-30' AND status <> 'voided'
			GROUP BY business_date`)
		if err != nil {
			return err
		}
		defer rows.Close()
		var plans []string
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				return err
			}
			plans = append(plans, detail)
		}
		joined := strings.Join(plans, " | ")
		t.Logf("[50K] CalendarMonth plan: %s", joined)
		if !strings.Contains(joined, "COVERING INDEX idx_ledger_date_status_dir_amt") {
			t.Errorf("expected covering index idx_ledger_date_status_dir_amt, got %s", joined)
		}
		return rows.Err()
	}); err != nil {
		t.Fatal(err)
	}
	// Generous upper bounds for CI machines while logging exact sub-ms/few-ms timings.
	if dSB > 50*time.Millisecond || dAli > 50*time.Millisecond || dGT500 > 50*time.Millisecond || dCal > 20*time.Millisecond || dCat > 20*time.Millisecond {
		t.Fatalf("50K latencies exceeded budget: sb=%v ali=%v >500=%v cal=%v cat=%v", dSB, dAli, dGT500, dCal, dCat)
	}
}
