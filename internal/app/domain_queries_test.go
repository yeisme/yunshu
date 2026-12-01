package app_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func TestQueryEntriesPaginationFiltersAndLineage(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	// Seed 3 entries via app.RecordEntry (shared use-case layer).
	r1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "dq-1",
		OccurredAt:     "2026-11-20T09:00:00+08:00",
		AmountMinor:    3500,
		MerchantName:   strp("瑞幸咖啡"),
		CategoryID:     strp("cat_food"),
		Note:           strp("敏感备注-拿铁"),
	})
	if err != nil {
		t.Fatalf("record 1: %v", err)
	}
	r2, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "dq-2",
		OccurredAt:     "2026-11-22T12:00:00+08:00",
		AmountMinor:    8800,
		MerchantName:   strp("盒马鲜生"),
		CategoryID:     strp("cat_food"),
		Note:           strp("生鲜"),
	})
	if err != nil {
		t.Fatalf("record 2: %v", err)
	}
	r3, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "dq-3",
		OccurredAt:     "2026-11-24T10:00:00+08:00",
		AmountMinor:    12000,
		MerchantName:   strp("腾讯云"),
		CategoryID:     strp("cat_cloud"),
	})
	if err != nil {
		t.Fatalf("record 3: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{r1.EntryID, r3.EntryID}, app.WriteRequest{IdempotencyKey: "dq-confirm"}); err != nil {
		t.Fatalf("confirm: %v", err)
	}

	// Cursor pagination: page_size=2 -> 2 items + next_cursor -> 1 item + nil cursor.
	p1, err := a.QueryEntries(ctx, app.EntryQuery{PageSize: 2, IncludeLineage: true})
	if err != nil {
		t.Fatalf("page 1: %v", err)
	}
	if p1.Total != 3 || len(p1.Items) != 2 || p1.NextCursor == nil {
		t.Fatalf("unexpected page 1: total=%d len=%d cursor=%v", p1.Total, len(p1.Items), p1.NextCursor)
	}
	if p1.Items[0].EntryID != r3.EntryID || p1.Items[0].Lineage == nil || p1.Items[0].Lineage.LineageID != r3.Entry.LineageID {
		t.Fatalf("lineage missing on page 1 item 0: %+v", p1.Items[0])
	}

	p2, err := a.QueryEntries(ctx, app.EntryQuery{PageSize: 2, Cursor: *p1.NextCursor})
	if err != nil {
		t.Fatalf("page 2: %v", err)
	}
	if p2.Total != 3 || len(p2.Items) != 1 || p2.NextCursor != nil || p2.Items[0].EntryID != r1.EntryID {
		t.Fatalf("unexpected page 2: %+v", p2)
	}

	// Status alias "draft" maps to pending, category_ids filter works.
	drafts, err := a.QueryEntries(ctx, app.EntryQuery{Status: "draft", CategoryIDs: []string{"cat_food"}})
	if err != nil || drafts.Total != 1 || drafts.Items[0].EntryID != r2.EntryID {
		t.Fatalf("draft filter mismatch: %+v err=%v", drafts, err)
	}

	// Keyword does NOT match redacted notes when SearchNotes=false, DOES match when SearchNotes=true.
	noNoteMatch, err := a.QueryEntries(ctx, app.EntryQuery{Keyword: "敏感备注", SearchNotes: false})
	if err != nil || noNoteMatch.Total != 0 {
		t.Fatalf("expected SearchNotes=false not to leak note matches: %+v err=%v", noNoteMatch, err)
	}
	withNoteMatch, err := a.QueryEntries(ctx, app.EntryQuery{Keyword: "敏感备注", SearchNotes: true})
	if err != nil || withNoteMatch.Total != 1 || withNoteMatch.Items[0].EntryID != r1.EntryID {
		t.Fatalf("expected SearchNotes=true match: %+v err=%v", withNoteMatch, err)
	}

	// Invalid range & oversized page_size & invalid cursor.
	if _, err := a.QueryEntries(ctx, app.EntryQuery{From: "2026-11-25", To: "2026-11-01"}); !errors.Is(err, app.NewError(app.CodeInvalidRange, false, "")) {
		t.Fatalf("expected CodeInvalidRange, got %v", err)
	}
	if _, err := a.QueryEntries(ctx, app.EntryQuery{PageSize: 101}); !errors.Is(err, app.ErrInvalidArgument) {
		t.Fatalf("expected CodeInvalidArgument for page_size=101, got %v", err)
	}
	if _, err := a.QueryEntries(ctx, app.EntryQuery{Cursor: "bad-cursor"}); !errors.Is(err, app.ErrInvalidArgument) {
		t.Fatalf("expected CodeInvalidArgument for bad cursor, got %v", err)
	}
}

func TestListSubscriptionsAndQueryAuditEvents(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Seed source + two subscriptions (one with unknown price_minor=NULL).
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO ledger_sources VALUES('src_subs','订阅来源','manual','2026-11-24T08:00:00+08:00','2026-11-01','2026-11-24','active')`); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO subscriptions(subscription_id,account_id,source_id,merchant_name,plan_name,price_minor,currency,billing_period,next_renewal_at,lifecycle_status,revision) VALUES
			('sub_netflix',NULL,'src_subs','Netflix','Standard',6800,'CNY','monthly','2026-12-05T09:00:00+08:00','active',1),
			('sub_unknown',NULL,'src_subs','神秘云服务','按量',NULL,'CNY','irregular',NULL,'active',1),
			('sub_ended',NULL,'src_subs','旧会员','年卡',19800,'CNY','yearly','2025-11-01T00:00:00+08:00','ended',2)`); err != nil {
			return err
		}
		return nil
	}); err != nil {
		t.Fatalf("seed subscriptions: %v", err)
	}

	// All active with pagination.
	p1, err := a.QuerySubscriptions(ctx, app.SubscriptionQuery{Status: "active", PageSize: 1})
	if err != nil || p1.Total != 2 || len(p1.Items) != 1 || p1.NextCursor == nil {
		t.Fatalf("subs page 1 mismatch: %+v err=%v", p1, err)
	}
	if p1.Items[0].SubscriptionID != "sub_netflix" || p1.Items[0].PriceMinor == nil || *p1.Items[0].PriceMinor != 6800 {
		t.Fatalf("unexpected first sub: %+v", p1.Items[0])
	}
	p2, err := a.QuerySubscriptions(ctx, app.SubscriptionQuery{Status: "active", PageSize: 1, Cursor: *p1.NextCursor})
	if err != nil || p2.Total != 2 || len(p2.Items) != 1 || p2.NextCursor != nil {
		t.Fatalf("subs page 2 mismatch: %+v err=%v", p2, err)
	}
	if p2.Items[0].SubscriptionID != "sub_unknown" || p2.Items[0].PriceMinor != nil {
		t.Fatalf("unknown price must stay nil (never 0): %+v", p2.Items[0])
	}

	// RenewsBefore instant filter.
	due, err := a.QuerySubscriptions(ctx, app.SubscriptionQuery{Status: "active", RenewsBefore: "2026-12-06"})
	if err != nil || due.Total != 1 || due.Items[0].SubscriptionID != "sub_netflix" {
		t.Fatalf("renews_before filter mismatch: %+v err=%v", due, err)
	}

	// Audit query: write 2 entries via RecordEntry, verify filtering and cursor pagination.
	r1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "aud-q-1",
		ActorType:      "agent",
		ActorID:        "mcp-agent",
		Entrypoint:     "mcp",
		OccurredAt:     "2026-11-24T09:00:00+08:00",
		AmountMinor:    1500,
	})
	if err != nil {
		t.Fatalf("record 1: %v", err)
	}
	_, err = a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "aud-q-2",
		ActorType:      "user",
		ActorID:        "owner-1",
		Entrypoint:     "cli",
		OccurredAt:     "2026-11-24T10:00:00+08:00",
		AmountMinor:    2500,
	})
	if err != nil {
		t.Fatalf("record 2: %v", err)
	}

	audAll, err := a.QueryAuditEvents(ctx, app.AuditQuery{PageSize: 1})
	if err != nil || audAll.Total != 2 || len(audAll.Events) != 1 || audAll.NextCursor == nil {
		t.Fatalf("audit page 1 mismatch: %+v err=%v", audAll, err)
	}
	audFiltered, err := a.QueryAuditEvents(ctx, app.AuditQuery{Actor: "mcp-agent", ResourceID: r1.EntryID})
	if err != nil || audFiltered.Total != 1 || audFiltered.Events[0].AuditID != r1.AuditID {
		t.Fatalf("audit filter mismatch: %+v err=%v", audFiltered, err)
	}
}

func TestGenerateReportsEmptyPartialAndCurrencyMixed(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Empty DB -> state=empty, ConfirmedExpense=nil (never 0!).
	emptyRep, err := a.GenerateReport(ctx, app.ReportQuery{Report: "daily_check", Period: "2026-11-24"})
	if err != nil {
		t.Fatalf("empty report: %v", err)
	}
	if emptyRep.Status != model.StateEmpty || emptyRep.ConfirmedExpense != nil {
		t.Fatalf("empty report must keep unknown amount nil: %+v", emptyRep)
	}

	// Add confirmed CNY expense + pending entry, verify monthly_review counts only confirmed.
	r1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rep-1",
		OccurredAt:     "2026-11-24T09:00:00+08:00",
		AmountMinor:    6400,
		MerchantName:   strp("瑞幸咖啡"),
		CategoryID:     strp("cat_food"),
	})
	if err != nil {
		t.Fatalf("record 1: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{r1.EntryID}, app.WriteRequest{IdempotencyKey: "rep-c1"}); err != nil {
		t.Fatalf("confirm 1: %v", err)
	}
	if _, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rep-2-pending",
		OccurredAt:     "2026-11-24T10:00:00+08:00",
		AmountMinor:    9900,
		MerchantName:   strp("未确认商户"),
	}); err != nil {
		t.Fatalf("record 2: %v", err)
	}

	monRep, err := a.GenerateReport(ctx, app.ReportQuery{Report: "monthly_review", Period: "2026-11"})
	if err != nil {
		t.Fatalf("monthly review: %v", err)
	}
	if monRep.Status != model.StatePartial || monRep.ConfirmedExpense == nil || *monRep.ConfirmedExpense != 6400 || monRep.PendingCount != 1 {
		t.Fatalf("monthly review mismatch: %+v", monRep)
	}

	// Mixed currency confirmed entry -> YUNSHU_CURRENCY_MIXED (never silently summed!).
	rUSD, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rep-3-usd",
		OccurredAt:     "2026-11-24T10:10:00+08:00",
		AmountMinor:    1000,
		Currency:       "USD",
		MerchantName:   strp("AWS"),
	})
	if err != nil {
		t.Fatalf("record USD: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{rUSD.EntryID}, app.WriteRequest{IdempotencyKey: "rep-c3"}); err != nil {
		t.Fatalf("confirm USD: %v", err)
	}
	if _, err := a.GenerateReport(ctx, app.ReportQuery{Report: "monthly_review", Period: "2026-11"}); app.ErrorCode(err) != app.CodeCurrencyMixed {
		t.Fatalf("expected YUNSHU_CURRENCY_MIXED, got %v", err)
	}

	// Subscription & anomaly & investment reports on clean/partial data.
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO event_cases(case_id,kind,severity,status,resource_refs,dedupe_key,detected_at,revision) VALUES('case_1','duplicate','attention','open','["led_1"]','dk_1','2026-11-24T09:00:00+08:00',1)`)
		return err
	}); err != nil {
		t.Fatalf("seed anomaly: %v", err)
	}
	anomRep, err := a.GenerateReport(ctx, app.ReportQuery{Report: "anomaly", Period: "2026-11"})
	if err != nil || len(anomRep.Anomalies) != 1 || anomRep.PendingReviewCount != 1 {
		t.Fatalf("anomaly report mismatch: %+v err=%v", anomRep, err)
	}
	invRep, err := a.GenerateReport(ctx, app.ReportQuery{Report: "investment", Period: "2026-11"})
	if err != nil || invRep.Status != model.StateEmpty || invRep.SecurityMarketTotal != nil {
		t.Fatalf("investment report mismatch: %+v err=%v", invRep, err)
	}
}

func TestGenerateMonthlyReportReportingCurrencyUsesFXSnapshot(t *testing.T) {
	ctx := context.Background()
	newUSDEntry := func(t *testing.T, a *app.App, key string) app.WriteResult {
		t.Helper()
		entry, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: key, OccurredAt: "2026-11-24T09:00:00+08:00", AmountMinor: 200, Currency: "USD", MerchantName: strp("海外服务"), CategoryID: strp("cat_cloud")})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := a.ConfirmEntries(ctx, []string{entry.EntryID}, app.WriteRequest{IdempotencyKey: key + "-confirm"}); err != nil {
			t.Fatal(err)
		}
		return entry
	}

	t.Run("fresh snapshot", func(t *testing.T) {
		a, _ := openTestApp(t)
		entry := newUSDEntry(t, a, "report-fx-fresh")
		snapshot, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{IdempotencyKey: "report-fx-snapshot", BaseCurrency: "USD", QuoteCurrency: "CNY", RateNum: 725, RateDen: 100, RateRef: "test-rate", RateTimestamp: "2026-11-24T09:30:00+08:00", StaleAfterSeconds: 86400})
		if err != nil {
			t.Fatal(err)
		}
		report, err := a.GenerateReport(ctx, app.ReportQuery{Report: "monthly_review", Period: "2026-11", ReportingCurrency: "CNY"})
		if err != nil || report.Status != model.StateComplete || report.ConfirmedExpense == nil || *report.ConfirmedExpense != 1450 {
			t.Fatalf("report=%+v err=%v", report, err)
		}
		if !containsReportRef(report.Refs, snapshot.SnapshotID) || !containsReportRef(report.Refs, entry.EntryID) {
			t.Fatalf("report refs=%v", report.Refs)
		}
	})

	t.Run("missing snapshot", func(t *testing.T) {
		a, _ := openTestApp(t)
		newUSDEntry(t, a, "report-fx-missing")
		report, err := a.GenerateReport(ctx, app.ReportQuery{Report: "monthly_review", Period: "2026-11", ReportingCurrency: "CNY"})
		if err != nil || report.Status != model.StatePartial || !containsReportRef(report.Warnings, "fx_missing:USD/CNY") {
			t.Fatalf("report=%+v err=%v", report, err)
		}
	})

	t.Run("stale snapshot", func(t *testing.T) {
		a, _ := openTestApp(t)
		newUSDEntry(t, a, "report-fx-stale")
		if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{IdempotencyKey: "report-fx-stale-snapshot", BaseCurrency: "USD", QuoteCurrency: "CNY", RateNum: 725, RateDen: 100, RateRef: "stale-rate", RateTimestamp: "2026-11-24T00:00:00+08:00", StaleAfterSeconds: 60}); err != nil {
			t.Fatal(err)
		}
		report, err := a.GenerateReport(ctx, app.ReportQuery{Report: "monthly_review", Period: "2026-11", ReportingCurrency: "CNY"})
		if err != nil || report.Status != model.StatePartial || len(report.Warnings) == 0 || !containsReportWarningPrefix(report.Warnings, "fx_stale:") {
			t.Fatalf("report=%+v err=%v", report, err)
		}
	})
}

func containsReportRef(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func containsReportWarningPrefix(values []string, prefix string) bool {
	for _, value := range values {
		if len(value) >= len(prefix) && value[:len(prefix)] == prefix {
			return true
		}
	}
	return false
}
