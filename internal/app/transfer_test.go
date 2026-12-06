package app_test

import (
	"context"
	"database/sql"
	"testing"
	"yunshu/internal/app"
)

func TestTransferRepaymentFeeAndVoid(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()
	cash := unified(t, a, "cash", "cash_account", "CNY", int64p(12000))
	card := unified(t, a, "card", "credit_debt", "CNY", int64p(-5000))
	r := app.TransferCreateRequest{IdempotencyKey: "repayment", FromAccountID: cash.AccountID, ToAccountID: card.AccountID, Kind: "credit_card_repayment", BusinessDate: "2026-11-22", Currency: "CNY", AmountMinor: 2000, FeeMinor: 30}
	got, err := a.CreateTransfer(ctx, r)
	if err != nil {
		t.Fatal(err)
	}
	checkMinor(t, got.FromAccount.ComputedBalanceMinor, 9970)
	checkMinor(t, got.ToAccount.ComputedBalanceMinor, -3000)
	replay, err := a.CreateTransfer(ctx, r)
	if err != nil || !replay.IdempotentReplay || replay.TransferGroupID != got.TransferGroupID {
		t.Fatal(replay, err)
	}
	list, err := a.ListTransfers(ctx, app.TransferListQuery{AccountID: card.AccountID})
	if err != nil || list.Total != 1 || list.Items[0].Kind != r.Kind || list.Items[0].ChargeEntry.AmountMinor != 30 {
		t.Fatal(list, err)
	}
	summary, err := a.EntriesSummary(ctx, app.LedgerPageQuery{})
	if err != nil {
		t.Fatal(err)
	}
	checkMinor(t, summary.TotalMinor, 30)
	today := a.Today(ctx)
	if today.Data == nil {
		t.Fatal(today)
	}
	checkMinor(t, today.Data.Mtd.TotalMinor, 30)
	report, err := a.GenerateReport(ctx, app.ReportQuery{Report: "monthly_review", Period: "2026-11"})
	if err != nil {
		t.Fatal(err)
	}
	checkMinor(t, report.ConfirmedExpense, 30)
	checkMinor(t, report.ConfirmedIncome, 0)
	if _, err := a.VoidEntry(ctx, got.Inflow.EntryID, app.WriteRequest{IdempotencyKey: "single-leg", ExpectedRevision: 1, Reason: "wrong"}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatal(err)
	}
	// Failure on the second leg rolls back the first leg and its audit.
	fail := func(query string) {
		t.Helper()
		if err := s.WithTx(ctx, func(tx *sql.Tx) error { _, err := tx.Exec(query); return err }); err != nil {
			t.Fatal(err)
		}
	}
	fail(`CREATE TRIGGER fail_inflow BEFORE UPDATE ON ledger_entries WHEN OLD.transfer_role='inflow' BEGIN SELECT RAISE(ABORT,'fail'); END`)
	void := app.WriteRequest{IdempotencyKey: "reverse", ExpectedRevision: 1}
	if _, err := a.VoidTransfer(ctx, got.TransferGroupID, void); err == nil {
		t.Fatal("partial void")
	}
	if n := countQuery(t, s, "SELECT count(*) FROM ledger_entries WHERE transfer_group_id=? AND status='confirmed'", got.TransferGroupID); n != 3 {
		t.Fatal(n)
	}
	fail("DROP TRIGGER fail_inflow")
	res, err := a.VoidTransfer(ctx, got.TransferGroupID, void)
	if err != nil {
		t.Fatal(err)
	}
	checkMinor(t, res.FromAccount.ComputedBalanceMinor, 12000)
	checkMinor(t, res.ToAccount.ComputedBalanceMinor, -5000)
	if res.ChargeEntry.Status != "voided" {
		t.Fatal(res)
	}
	again, err := a.VoidTransfer(ctx, got.TransferGroupID, void)
	if err != nil || !again.IdempotentReplay {
		t.Fatal(again, err)
	}
}

func TestCrossCurrencyTransferValidation(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()
	from := unified(t, a, "cny", "cash_account", "CNY", int64p(20000))
	to := unified(t, a, "usd", "cash_account", "USD", int64p(0))
	r := app.TransferCreateRequest{IdempotencyKey: "fx", FromAccountID: from.AccountID, ToAccountID: to.AccountID, Currency: "CNY", ToCurrency: "USD", AmountMinor: 700, ToAmountMinor: int64p(100), BusinessDate: "2026-11-01"}
	got, err := a.CreateTransfer(ctx, r)
	if err != nil {
		t.Fatal(err)
	}
	checkMinor(t, got.FromAccount.ComputedBalanceMinor, 19300)
	checkMinor(t, got.ToAccount.ComputedBalanceMinor, 100)
	for _, change := range []func(*app.TransferCreateRequest){func(r *app.TransferCreateRequest) { r.ToAccountID = r.FromAccountID }, func(r *app.TransferCreateRequest) { r.AmountMinor = 0 }, func(r *app.TransferCreateRequest) { r.ToAmountMinor = nil }, func(r *app.TransferCreateRequest) { r.ToCurrency = "EUR" }} {
		bad := r
		bad.IdempotencyKey = "invalid"
		change(&bad)
		if _, err := a.CreateTransfer(ctx, bad); err == nil {
			t.Fatal(bad)
		}
	}
	if n := countQuery(t, s, "SELECT count(*) FROM ledger_entries"); n != 2 {
		t.Fatal(n)
	}
}
