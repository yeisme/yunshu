package app_test

import (
	"context"
	"database/sql"
	"math"
	"slices"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func saveBudget(t *testing.T, a *app.App, req app.BudgetUpsertRequest) app.BudgetItem {
	t.Helper()
	item, err := a.UpsertBudget(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	return item
}

func budgetEntry(t *testing.T, a *app.App, key, date, currency, direction string, amountMinor int64, category *string, confirmed bool) string {
	t.Helper()
	ctx := t.Context()
	r, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: key, OccurredAt: date, Currency: currency, Direction: direction, AmountMinor: amountMinor, CategoryID: category, MerchantName: strp(key)})
	if err != nil {
		t.Fatal(err)
	}
	if confirmed {
		if _, err := a.ConfirmEntries(ctx, []string{r.EntryID}, app.WriteRequest{IdempotencyKey: "confirm-" + key}); err != nil {
			t.Fatal(err)
		}
	}
	return r.EntryID
}

func TestBudgetStatusMonthlyProgressAndFXPrecedence(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := t.Context()
	food := strp("cat_food")
	overall := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "default", LimitMinor: 3000})
	foodDefault := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: *food, Month: "default", LimitMinor: 2000})
	override := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: *food, Month: "2026-11", LimitMinor: 1800})
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: "cat_health", Month: "default", LimitMinor: 600})
	const early = "2026-11-02T19:00:00+08:00"
	const later = "2026-11-12T15:00:00+08:00"
	// USD before the snapshot uses the enabled 7.20 default. Subsequent USD uses the 6.50 snapshot.
	if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{IdempotencyKey: "budget-usd", BaseCurrency: "USD", QuoteCurrency: "CNY", RateNum: 650, RateDen: 100, RateRef: "bank", RateTimestamp: "2026-11-12T09:00:00+08:00", StaleAfterSeconds: 86400}); err != nil {
		t.Fatal(err)
	}
	budgetEntry(t, a, "usd-default", early, "USD", "expense", 100, food, true)
	budgetEntry(t, a, "usd-snapshot", later, "USD", "expense", 100, food, true)
	usdSettled := budgetEntry(t, a, "usd-settled", later, "USD", "expense", 100, food, true)
	for i, minor := range []int64{300, 500} {
		if _, err := a.RecordEntrySettlement(ctx, usdSettled, app.EntrySettlementWriteRequest{IdempotencyKey: []string{"settle1", "settle2"}[i], Reason: "bank statement", EntrySettlementInput: app.EntrySettlementInput{SettlementCurrency: "CNY", SettlementAmountMinor: minor, SettlementMode: "actual_billed", SettlementDate: "2026-11-12"}}); err != nil {
			t.Fatal(err)
		}
	}
	budgetEntry(t, a, "food-expense", later, "CNY", "expense", 50, food, true)
	budgetEntry(t, a, "food-refund", later, "CNY", "refund", 100, food, true)
	// Shanghai midnight puts this uncategorized expense in November.
	budgetEntry(t, a, "uncategorized", "2026-10-31T16:00:00Z", "CNY", "expense", 580, nil, true)
	budgetEntry(t, a, "prior-month", "2026-10-31T15:59:59Z", "CNY", "expense", 151, nil, true)
	budgetEntry(t, a, "pending", later, "CNY", "expense", 991, food, false)
	budgetEntry(t, a, "income", later, "CNY", "income", 992, nil, true)
	budgetEntry(t, a, "transfer", later, "CNY", "transfer", 993, nil, true)
	report, err := a.BudgetStatus(ctx, "2026-11")
	if err != nil {
		t.Fatal(err)
	}
	if report.Month != "2026-11" || report.DaysInMonth != 30 || report.DaysElapsed != 24 || report.DaysRemaining != 6 || report.EstimatedFXCount != 1 || report.ExceededCount != 1 || report.WarningCount != 1 {
		t.Fatalf("report: %+v", report)
	}
	wantOverall := app.BudgetProgress{BudgetID: overall.BudgetID, Scope: "overall", Month: "2026-11", Enabled: true, Currency: "CNY", RolloverMode: "none", EffectiveLimitMinor: 3000, LimitMinor: 3000, SpentMinor: 2400, RemainingMinor: 600, DailyRemainingMinor: 100, UsageBp: 8000, WarnPct: 80, Status: "warning"}
	if report.Overall == nil || *report.Overall != wantOverall {
		t.Fatalf("overall: %+v", report.Overall)
	}
	wantFood := app.BudgetProgress{BudgetID: override.BudgetID, Scope: "category", CategoryID: *food, CategoryName: "餐饮", Month: "2026-11", Enabled: true, Currency: "CNY", RolloverMode: "none", EffectiveLimitMinor: 1800, LimitMinor: 1800, SpentMinor: 1820, RemainingMinor: -20, DailyRemainingMinor: 0, UsageBp: 10111, WarnPct: 80, Status: "exceeded"}
	if len(report.Categories) != 2 || report.Categories[0] != wantFood || report.Categories[1].Status != "ok" || report.Categories[1].SpentMinor != 0 {
		t.Fatalf("category progress: %+v", report.Categories)
	}
	if err := a.DeleteBudget(ctx, override.BudgetID); err != nil {
		t.Fatal(err)
	}
	report, err = a.BudgetStatus(ctx, "2026-11")
	if err != nil || len(report.Categories) != 1 || report.Categories[0].CategoryID != "cat_health" || report.ExceededCount != 0 {
		t.Fatalf("disabled monthly override: %+v %v", report, err)
	}
	report, err = a.BudgetStatus(ctx, "2026-12")
	if err != nil || len(report.Categories) != 2 || report.Categories[0].BudgetID != foodDefault.BudgetID || report.DaysElapsed != 0 || report.DaysRemaining != 31 {
		t.Fatalf("next month: %+v %v", report, err)
	}
	if _, err := a.SetDefaultFXRateEnabled(ctx, "USD", false); err != nil {
		t.Fatal(err)
	}
	report, err = a.BudgetStatus(ctx, "2026-11")
	if app.ErrorCode(err) != app.CodeCurrencyMixed || report.Overall != nil || len(report.Categories) != 0 {
		t.Fatalf("unpriced entry: %+v %v", report, err)
	}
}

func TestBudgetsLifecycleAuditAndRollback(t *testing.T) {
	a, s := openTestApp(t)
	ctx := t.Context()
	if list, err := a.ListBudgets(ctx); err != nil || list == nil || len(list) != 0 {
		t.Fatalf("fresh list %v %v", list, err)
	}
	req := app.BudgetUpsertRequest{Scope: "overall", Month: "default", LimitMinor: 1000}
	b := saveBudget(t, a, req)
	if !b.Enabled || b.Currency != "CNY" || b.RolloverMode != "none" || b.WarnPct != 80 || b.UpdatedAt != fixedClock.Format(time.RFC3339Nano) {
		t.Fatalf("defaults: %+v", b)
	}
	req.LimitMinor = 2500
	updated := saveBudget(t, a, req)
	if updated.BudgetID != b.BudgetID {
		t.Fatal("upsert changed budget ID")
	}
	if err := a.DeleteBudget(ctx, b.BudgetID); err != nil {
		t.Fatal(err)
	}
	items, err := a.ListBudgets(ctx)
	if err != nil || len(items) != 1 || items[0].Enabled || items[0].LimitMinor != 2500 {
		t.Fatalf("disable: %+v %v", items, err)
	}
	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid || chain.Count != 3 {
		t.Fatalf("budget audit chain: %+v %v", chain, err)
	}
	events, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 3 || events[0].Action != "budget.upsert" || events[0].BeforeHash != "" || events[0].AfterHash != app.HashSnapshot(b) ||
		events[1].BeforeHash != events[0].AfterHash || events[2].Action != "budget.disable" ||
		events[2].BeforeHash != events[1].AfterHash || events[2].AfterHash != app.HashSnapshot(items[0]) {
		t.Fatalf("budget history: %+v", events)
	}
	archive, err := s.ExportArchiveBundle(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	verify, err := store.VerifyArchiveBundle(ctx, archive.Path)
	if err != nil || !verify.AuditChainValid || verify.AuditHeadHash != chain.HeadHash || verify.RowCounts["category_budgets"] != 1 {
		t.Fatalf("archive verify: %+v %v", verify, err)
	}
	if saveBudget(t, a, req).Enabled {
		t.Fatal("editing disabled limit re-enabled it")
	}
	on := true
	req.Enabled = &on
	if !saveBudget(t, a, req).Enabled {
		t.Fatal("explicit re-enable failed")
	}
	failing := app.New(s, app.WithClock(func() time.Time { return fixedClock }), app.WithAuditWriter(app.AuditWriterFunc(func(context.Context, *sql.Tx, app.AuditRecord) (app.AuditEntry, error) {
		return app.AuditEntry{}, app.ErrAuditWriteFailed
	})))
	req.LimitMinor = 200
	if _, err := failing.UpsertBudget(ctx, req); app.ErrorCode(err) != app.CodeAuditWriteFailed {
		t.Fatal(err)
	}
	if err := failing.DeleteBudget(ctx, b.BudgetID); app.ErrorCode(err) != app.CodeAuditWriteFailed {
		t.Fatal(err)
	}
	items, err = a.ListBudgets(ctx)
	if err != nil || len(items) != 1 || items[0].LimitMinor != 2500 || !items[0].Enabled {
		t.Fatalf("rollback: %+v %v", items, err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM changelog WHERE entity_type='budget'`); got != 5 {
		t.Fatalf("after rollback: %d changes", got)
	}
}

func TestBudgetValidationAndExactArithmetic(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := t.Context()
	for _, req := range []app.BudgetUpsertRequest{
		{Scope: "overall", Month: "default", LimitMinor: 1, RolloverMode: "carry_debt"},
		{Scope: "overall", Month: "default", LimitMinor: 1, Currency: "invalid"},
		{Scope: "overall", Month: "default", LimitMinor: -1}, {Scope: "overall", Month: "2026-13", LimitMinor: 1},
		{Scope: "overall", Month: "default", LimitMinor: 1, WarnPct: 101}, {Scope: "category", Month: "default", LimitMinor: 1},
		{Scope: "overall", CategoryID: "cat_food", Month: "default", LimitMinor: 1}, {Scope: "invalid", Month: "default", LimitMinor: 1},
	} {
		if _, err := a.UpsertBudget(ctx, req); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("invalid budget %+v: %v", req, err)
		}
	}
	if _, err := a.UpsertBudget(ctx, app.BudgetUpsertRequest{Scope: "category", CategoryID: "cat_missing", Month: "default", LimitMinor: 1}); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatal(err)
	}
	if err := a.DeleteBudget(ctx, "bdg_missing"); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatal(err)
	}
	if _, err := a.BudgetStatus(ctx, "default"); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatal(err)
	}
	empty, err := a.BudgetStatus(ctx, "2024-02")
	if err != nil || empty.Overall != nil || empty.Categories == nil || empty.DaysElapsed != 29 || empty.DaysRemaining != 0 {
		t.Fatalf("leap February: %+v %v", empty, err)
	}
	req := app.BudgetUpsertRequest{Scope: "overall", LimitMinor: math.MaxInt64, Month: "default", WarnPct: 100}
	saveBudget(t, a, req)
	budgetEntry(t, a, "large", "2026-11-01T12:00:00+08:00", "CNY", "expense", math.MaxInt64, nil, true)
	report, err := a.BudgetStatus(ctx, "2026-11")
	if err != nil || report.Overall == nil || report.Overall.UsageBp != 10000 || report.Overall.Status != "warning" || report.Overall.RemainingMinor != 0 {
		t.Fatalf("at large limit: %+v %v", report.Overall, err)
	}
	req.LimitMinor = 1
	saveBudget(t, a, req)
	if _, err := a.BudgetStatus(ctx, "2026-11"); app.ErrorCode(err) != model.CodeAmountOverflow {
		t.Fatalf("overflow error: %v", err)
	}
	budgetEntry(t, a, "net-refund", "2026-10-01T12:00:00+08:00", "CNY", "refund", 12, nil, true)
	report, err = a.BudgetStatus(ctx, "2026-10")
	if err != nil || report.Overall == nil || report.Overall.SpentMinor != -12 || report.Overall.DailyRemainingMinor != 13 || report.Overall.UsageBp != -120000 || report.Overall.Status != "ok" {
		t.Fatalf("net refund: %+v %v", report.Overall, err)
	}
}
func TestBudgetAuditDetectsTamperingLiveAndInArchive(t *testing.T) {
	a, s := openTestApp(t)
	ctx := t.Context()
	saved := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "default", LimitMinor: 300})
	if err := a.DeleteBudget(ctx, saved.BudgetID); err != nil {
		t.Fatal(err)
	}
	// Corrupt only the terminal event's payload, leaving all stored hash links intact.
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DROP TRIGGER audit_events_no_update;
   UPDATE audit_events SET after_hash='changed' WHERE action='budget.disable'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.VerifyAuditChain(ctx); app.ErrorCode(err) != app.CodeAuditChainBroken {
		t.Fatalf("live payload tamper: %v", err)
	}
	archive, err := s.ExportArchiveBundle(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.VerifyArchiveBundle(ctx, archive.Path); err == nil || !strings.Contains(err.Error(), "audit_chain_broken") {
		t.Fatalf("archive payload tamper: %v", err)
	}
}

func TestCopyMonthBudgetsPrecedenceAndSkip(t *testing.T) {
	a, s := openTestApp(t)
	ctx := t.Context()
	const from, to = "2026-12", "2027-01"
	off := false
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "default", LimitMinor: 1000})
	overall := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: from, LimitMinor: math.MaxInt64, WarnPct: 97})
	food := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: "cat_food", Month: "default", LimitMinor: 2300, WarnPct: 65})
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: "cat_food", Month: from, LimitMinor: 500, Enabled: &off})
	disabledTarget := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: "cat_food", Month: to, LimitMinor: 1, Enabled: &off})
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: "cat_health", Month: from, LimitMinor: 99})
	skipped := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: "cat_health", Month: to, LimitMinor: 75})

	req := app.CopyMonthBudgetsRequest{FromMonth: from, ToMonth: to}
	result, err := a.CopyMonthBudgets(ctx, req)
	if err != nil || result.FromMonth != from || result.ToMonth != to || result.CopiedCount != 2 || result.SkippedCount != 1 || len(result.Items) != 2 {
		t.Fatalf("copy: %+v %v", result, err)
	}
	for i, src := range []app.BudgetItem{overall, food} {
		got := result.Items[i]
		if got.Scope != src.Scope || got.CategoryID != src.CategoryID || got.LimitMinor != src.LimitMinor || got.WarnPct != src.WarnPct || got.Month != to || !got.Enabled || got.BudgetID == src.BudgetID {
			t.Fatalf("source %+v copied as %+v", src, got)
		}
	}
	if result.Items[1].BudgetID != disabledTarget.BudgetID {
		t.Fatalf("re-enabled target: %+v", result.Items[1])
	}
	rows, err := a.ListBudgets(ctx)
	if err != nil || !slices.Contains(rows, skipped) || !slices.Contains(rows, result.Items[0]) || !slices.Contains(rows, result.Items[1]) {
		t.Fatalf("persisted budgets: %+v %v", rows, err)
	}
	retry, err := a.CopyMonthBudgets(ctx, req)
	if err != nil || retry.CopiedCount != 0 || retry.SkippedCount != 3 || retry.Items == nil || len(retry.Items) != 0 {
		t.Fatalf("second copy: %+v %v", retry, err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action='budget.upsert'`); got != 9 {
		t.Fatalf("expected 7 setup and 2 copy events, got %d", got)
	}
}

func TestCopyMonthBudgetsOverwriteAudit(t *testing.T) {
	a, s := openTestApp(t)
	ctx := t.Context()
	source := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "2026-11", LimitMinor: 12345, WarnPct: 89})
	target := saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "2026-10", LimitMinor: 1500, WarnPct: 60})
	result, err := a.CopyMonthBudgets(ctx, app.CopyMonthBudgetsRequest{FromMonth: source.Month, ToMonth: target.Month, Overwrite: true})
	if err != nil || result.CopiedCount != 1 || result.SkippedCount != 0 || len(result.Items) != 1 {
		t.Fatalf("overwrite: %+v %v", result, err)
	}
	want := target
	want.LimitMinor, want.WarnPct = source.LimitMinor, source.WarnPct
	if result.Items[0] != want {
		t.Fatalf("overwritten target: %+v, want %+v", result.Items[0], want)
	}
	events, err := a.ListAuditEvents(ctx, 0)
	if err != nil || len(events) != 3 || events[2].Action != "budget.upsert" || events[2].BeforeHash != app.HashSnapshot(target) || events[2].AfterHash != app.HashSnapshot(want) {
		t.Fatalf("overwrite audit: %+v %v", events, err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM changelog WHERE entity_type='budget' AND entity_id=? AND revision=2 AND audit_id=?`, target.BudgetID, events[2].AuditID); got != 1 {
		t.Fatalf("expected one audited target revision, got %d", got)
	}
}

func TestCopyMonthBudgetsValidationAndEmptySource(t *testing.T) {
	a, s := openTestApp(t)
	ctx := t.Context()
	const from, to = "2026-01", "2026-12"
	off := false
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "default", LimitMinor: 55, Enabled: &off})
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: to, LimitMinor: 999})
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "2026-02", LimitMinor: 77})
	for _, invalid := range []string{"", "default", "2026-13", "2026-00", "2026-1"} {
		for _, req := range []app.CopyMonthBudgetsRequest{{FromMonth: invalid, ToMonth: to}, {FromMonth: from, ToMonth: invalid}} {
			if _, err := a.CopyMonthBudgets(ctx, req); app.ErrorCode(err) != app.CodeInvalidArgument {
				t.Fatalf("invalid months %+v: %v", req, err)
			}
		}
	}
	if _, err := a.CopyMonthBudgets(ctx, app.CopyMonthBudgetsRequest{FromMonth: from, ToMonth: from}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("identical months: %v", err)
	}
	result, err := a.CopyMonthBudgets(ctx, app.CopyMonthBudgetsRequest{FromMonth: from, ToMonth: to, Overwrite: true})
	if err != nil || result.FromMonth != from || result.ToMonth != to || result.CopiedCount != 0 || result.SkippedCount != 0 || result.Items == nil || len(result.Items) != 0 {
		t.Fatalf("empty source: %+v %v", result, err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action='budget.upsert'`); got != 3 {
		t.Fatalf("expected only setup events, got %d", got)
	}
}

func TestCopyMonthBudgetsRollsBackOnSecondAuditFailure(t *testing.T) {
	a, s := openTestApp(t)
	ctx := t.Context()
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "default", LimitMinor: 9000})
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: "cat_food", Month: "default", LimitMinor: 3000})
	calls := 0
	failing := app.New(s, app.WithClock(func() time.Time { return fixedClock }), app.WithAuditWriter(app.AuditWriterFunc(func(ctx context.Context, tx *sql.Tx, rec app.AuditRecord) (app.AuditEntry, error) {
		calls++
		if calls == 2 {
			return app.AuditEntry{}, app.ErrAuditWriteFailed
		}
		return app.SQLAuditWriter{}.Append(ctx, tx, rec)
	})))
	result, err := failing.CopyMonthBudgets(ctx, app.CopyMonthBudgetsRequest{FromMonth: "2026-11", ToMonth: "2026-12"})
	if calls != 2 || app.ErrorCode(err) != app.CodeAuditWriteFailed || result.CopiedCount != 0 || len(result.Items) != 0 {
		t.Fatalf("failed copy: %+v %v (%d audit writes)", result, err, calls)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM category_budgets WHERE month='2026-12'`); got != 0 {
		t.Fatalf("partial copy left %d target rows", got)
	}
	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid || chain.Count != 2 || countQuery(t, s, `SELECT count(*) FROM changelog WHERE entity_type='budget'`) != 2 {
		t.Fatalf("expected only setup history after rollback: %+v %v", chain, err)
	}
}

func TestBudgetCarrySurplusUsesOnlyPrecedingMonth(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := t.Context()
	food := "cat_food"
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "default", LimitMinor: 1000, RolloverMode: "carry_surplus"})
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "2025-12", LimitMinor: 1400})
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "category", CategoryID: food, Month: "default", LimitMinor: 600, RolloverMode: "carry_surplus"})
	budgetEntry(t, a, "dec-food", "2025-12-31T22:00:00+08:00", "CNY", "expense", 800, &food, true)
	budgetEntry(t, a, "dec-refund", "2025-12-31T23:00:00+08:00", "CNY", "refund", 100, &food, true)
	budgetEntry(t, a, "dec-pending", "2025-12-01T10:00:00+08:00", "CNY", "expense", 3000, &food, false)
	budgetEntry(t, a, "jan-food", "2026-01-01T00:00:00+08:00", "CNY", "expense", 1190, &food, true)
	r, err := a.BudgetStatus(ctx, "2026-01")
	if err != nil || r.Overall == nil || len(r.Categories) != 1 {
		t.Fatalf("status: %+v %v", r, err)
	}
	b := r.Overall
	if b.CarryoverMinor != 700 || b.EffectiveLimitMinor != 1700 || b.SpentMinor != 1190 || b.RemainingMinor != 510 || b.DailyRemainingMinor != 510 || b.UsageBp != 7000 || b.Status != "ok" || b.RolloverMode != "carry_surplus" {
		t.Fatalf("overall: %+v", b)
	}
	if c := r.Categories[0]; c.CarryoverMinor != 0 || c.EffectiveLimitMinor != 600 || c.Status != "exceeded" || r.ExceededCount != 1 {
		t.Fatalf("overspent: %+v", r)
	}
	november, err := a.BudgetStatus(ctx, "2026-11")
	if err != nil || november.Overall == nil || november.DaysRemaining != 6 || november.Overall.CarryoverMinor != 1000 || november.Overall.DailyRemainingMinor != 333 {
		t.Fatalf("daily limit after rollover: %+v %v", november, err)
	}
	// The previous override shadows the default even if it is disabled.
	off := false
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "2025-12", LimitMinor: 1400, Enabled: &off})
	r, err = a.BudgetStatus(ctx, "2026-01")
	if err != nil || r.Overall == nil || r.Overall.CarryoverMinor != 0 || r.Overall.Status != "exceeded" {
		t.Fatalf("disabled prior: %+v %v", r, err)
	}
}

func TestBudgetRolloverCurrencyAndCopy(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := t.Context()
	source := app.BudgetUpsertRequest{Scope: "overall", Month: "2026-09", LimitMinor: 500, Currency: "USD", RolloverMode: "carry_surplus"}
	saveBudget(t, a, source)
	source.Currency, source.RolloverMode = "", "" // Old callers send only existing settings.
	b := saveBudget(t, a, source)
	if b.Currency != "USD" || b.RolloverMode != "carry_surplus" {
		t.Fatalf("legacy edit: %+v", b)
	}
	copied, err := a.CopyMonthBudgets(ctx, app.CopyMonthBudgetsRequest{FromMonth: "2026-09", ToMonth: "2026-10"})
	if err != nil || len(copied.Items) != 1 || copied.Items[0].Currency != "USD" || copied.Items[0].RolloverMode != "carry_surplus" {
		t.Fatalf("copy: %+v %v", copied, err)
	}
	budgetEntry(t, a, "sep-usd", "2026-09-01T12:00:00+08:00", "USD", "expense", 250, nil, true)
	budgetEntry(t, a, "oct-jpy", "2026-10-01T12:00:00+08:00", "JPY", "expense", 750, nil, true)
	if _, err := a.BudgetStatus(ctx, "2026-10"); app.ErrorCode(err) != app.CodeCurrencyMixed {
		t.Fatalf("missing JPY/USD: %v", err)
	}
	if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{IdempotencyKey: "budget-jpy-usd", BaseCurrency: "JPY", QuoteCurrency: "USD", RateNum: 1, RateDen: 150, RateRef: "bank", RateTimestamp: "2026-10-01T09:00:00+08:00", StaleAfterSeconds: 86400}); err != nil {
		t.Fatal(err)
	}
	r, err := a.BudgetStatus(ctx, "2026-10")
	if err != nil || r.Overall == nil || r.Overall.Currency != "USD" || r.Overall.SpentMinor != 500 || r.Overall.CarryoverMinor != 250 || r.Overall.EffectiveLimitMinor != 750 {
		t.Fatalf("USD rollover: %+v %v", r, err)
	}
	// A change of budget currency prices the previous surplus at month close.
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "2026-10", Currency: "CNY", LimitMinor: 500})
	r, err = a.BudgetStatus(ctx, "2026-10")
	if err != nil || r.Overall == nil || r.Overall.CarryoverMinor != 1800 || r.Overall.EffectiveLimitMinor != 2300 {
		t.Fatalf("USD to CNY rollover: %+v %v", r, err)
	}
}

func TestBudgetRolloverOverflow(t *testing.T) {
	a, _ := openTestApp(t)
	saveBudget(t, a, app.BudgetUpsertRequest{Scope: "overall", Month: "default", LimitMinor: math.MaxInt64, RolloverMode: "carry_surplus"})
	if _, err := a.BudgetStatus(t.Context(), "2026-11"); app.ErrorCode(err) != model.CodeAmountOverflow {
		t.Fatalf("effective limit overflow: %v", err)
	}
}
