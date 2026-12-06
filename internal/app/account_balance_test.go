package app_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"
	"yunshu/internal/app"
)

func unified(t *testing.T, a *app.App, name, kind, currency string, opening *int64) app.UnifiedAccountCreateResult {
	t.Helper()
	r := app.UnifiedAccountCreateRequest{Kind: kind, AccountWriteRequest: app.AccountWriteRequest{Name: name, IdempotencyKey: "create-" + name, Currency: currency, OpeningBalanceMinor: opening}}
	if opening != nil {
		r.OpeningBalanceDate = strp("2026-10-01")
	}
	got, err := a.CreateUnifiedAccount(context.Background(), r)
	if err != nil {
		t.Fatal(err)
	}
	replay, err := a.CreateUnifiedAccount(context.Background(), r)
	if err != nil || !replay.IdempotentReplay || replay.AccountID != got.AccountID {
		t.Fatal(replay, err)
	}
	return got
}
func balance(t *testing.T, a *app.App, id, date string) app.AccountBalanceItem {
	t.Helper()
	out, err := a.ListAccountBalances(context.Background(), date)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range out.Items {
		if item.AccountID == id {
			return item
		}
	}
	t.Fatalf("missing balance %s", id)
	return app.AccountBalanceItem{}
}
func checkMinor(t *testing.T, v *int64, want int64) {
	t.Helper()
	if v == nil {
		t.Fatalf("nil amount, want %d", want)
	}
	if *v != want {
		t.Fatalf("amount %d, want %d", *v, want)
	}
}
func entryForBalance(t *testing.T, a *app.App, id, key, dir, date string, amount int64, confirmed bool) app.WriteResult {
	t.Helper()
	ctx := context.Background()
	res, err := a.RecordEntry(ctx, app.WriteRequest{AccountID: id, IdempotencyKey: key, Direction: dir, OccurredAt: date, AmountMinor: amount})
	if err != nil {
		t.Fatal(err)
	}
	if confirmed {
		list, err := a.ConfirmEntries(ctx, []string{res.EntryID}, app.WriteRequest{IdempotencyKey: "confirm-" + key})
		if err != nil {
			t.Fatal(err)
		}
		return list[0]
	}
	return res
}

func TestAccountBalanceAndReconciliation(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()
	unknown := unified(t, a, "unknown", "investment_physical", "CNY", nil)
	if unknown.LinkedAssetID == nil || balance(t, a, unknown.AccountID, "2026-11-01").ComputedBalanceMinor != nil {
		t.Fatal("unknown asset")
	}
	cash := unified(t, a, "cash", "cash_account", "CNY", int64p(10000))
	if cash.LinkedAssetID == nil {
		t.Fatal("unlinked cash")
	}
	id := cash.AccountID
	entryForBalance(t, a, id, "salary", "income", "2026-11-02", 600, true)
	entryForBalance(t, a, id, "food", "expense", "2026-11-03", 300, true)
	entryForBalance(t, a, id, "refund", "refund", "2026-11-03", 75, true)
	entryForBalance(t, a, id, "pending", "expense", "2026-11-03", 200, false)
	void := entryForBalance(t, a, id, "void", "expense", "2026-11-03", 500, true)
	if _, err := a.VoidEntry(ctx, void.EntryID, app.WriteRequest{IdempotencyKey: "void-food", ExpectedRevision: void.Revision, Reason: "wrong"}); err != nil {
		t.Fatal(err)
	}
	checkMinor(t, balance(t, a, id, "2026-11-04").ComputedBalanceMinor, 10375)
	for _, mode := range []string{"snapshot_only", "adjustment_entry"} {
		amount := int64(12100)
		if mode == "adjustment_entry" {
			amount = 11900
		}
		req := app.AccountReconcileRequest{AccountID: id, IdempotencyKey: mode, AsOfDate: "2026-11-04", ActualBalanceMinor: amount, Mode: mode}
		res, err := a.ReconcileAccountBalance(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		if mode == "adjustment_entry" && (res.AdjustmentEntry == nil || res.AdjustmentEntry.AmountMinor != 200 || res.AdjustmentEntry.Direction != "expense") {
			t.Fatal(res)
		}
		replay, err := a.ReconcileAccountBalance(ctx, req)
		if err != nil || !replay.IdempotentReplay || res.AuditID != replay.AuditID {
			t.Fatal(replay, err)
		}
		checkMinor(t, res.Account.ComputedBalanceMinor, amount)
	}
	if n := countQuery(t, s, "SELECT count(*) FROM account_balance_snapshot WHERE account_id=?", id); n != 3 {
		t.Fatal(n)
	}
	if chain, err := a.VerifyAuditChain(ctx); err != nil || !chain.Valid {
		t.Fatal(chain, err)
	}
}

func TestAccountCardCycleAndUnknownFX(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()
	card := unified(t, a, "visa", "credit_debt", "CNY", int64p(-10000))
	if card.LinkedLiabilityID == nil {
		t.Fatal("unlinked debt")
	}
	edit := app.AccountWriteRequest{ExpectedRevision: 1, IdempotencyKey: "cycle", StatementDay: intp(10), DueDay: intp(20), CreditLimitMinor: int64p(50000)}
	if _, err := a.EditAccount(ctx, card.AccountID, edit); err != nil {
		t.Fatal(err)
	}
	entryForBalance(t, a, card.AccountID, "new-purchase", "expense", "2026-11-12", 222, true)
	item := balance(t, a, card.AccountID, "2026-11-13")
	checkMinor(t, item.BilledMinor, 10000)
	checkMinor(t, item.UnbilledMinor, 222)
	checkMinor(t, item.AvailableCreditMinor, 39778)
	if item.DaysUntilDue == nil || *item.DaysUntilDue != 7 {
		t.Fatal(item)
	}
	edit.IdempotencyKey = "bad-day"
	edit.StatementDay = intp(31)
	edit.ExpectedRevision++
	if _, err := a.EditAccount(ctx, card.AccountID, edit); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatal(err)
	}
	unified(t, a, "foreign", "cash_account", "USD", int64p(100))
	totals, err := a.ListAccountBalances(ctx, "2026-11-13")
	if err != nil || totals.NetWorthMinor != nil || len(totals.Warnings) == 0 {
		t.Fatal(totals, err)
	}
}

func TestOpeningAnchorAndDatedFX(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()
	date := "2026-11-01"
	r := app.AccountWriteRequest{IdempotencyKey: "opening", Name: "foreign", AccountType: "bank", Currency: "USD", OpeningBalanceMinor: int64p(100), OpeningBalanceDate: &date}
	acc, err := a.CreateAccount(ctx, r)
	if err != nil {
		t.Fatal(err)
	}
	for _, rate := range []struct {
		date string
		num  int64
	}{{"2026-11-02", 7}, {"2026-11-20", 8}} {
		_, err = a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{IdempotencyKey: rate.date, BaseCurrency: "USD", QuoteCurrency: "CNY", RateNum: rate.num, RateDen: 1, RateRef: "manual", RateTimestamp: rate.date + "T12:00:00+08:00", StaleAfterSeconds: 86400})
		if err != nil {
			t.Fatal(err)
		}
	}
	got, err := a.ListAccountBalances(ctx, "2026-11-10")
	if err != nil {
		t.Fatal(err)
	}
	if got.Items[0].AnchorSource != "opening" {
		t.Fatal(got.Items[0])
	}
	checkMinor(t, got.NetWorthMinor, 700)
	if item := balance(t, a, acc.AccountID, "2026-10-31"); item.AnchorSource != "none" || item.ComputedBalanceMinor != nil {
		t.Fatal(item)
	}
	include := false
	if _, err := a.EditAccount(ctx, acc.AccountID, app.AccountWriteRequest{IdempotencyKey: "exclude", ExpectedRevision: 1, IncludeInNetWorth: &include}); err != nil {
		t.Fatal(err)
	}
	other := unified(t, a, "excluded-unknown", "cash_account", "CNY", nil)
	if _, err := a.EditAccount(ctx, other.AccountID, app.AccountWriteRequest{IdempotencyKey: "exclude-unknown", ExpectedRevision: 1, IncludeInNetWorth: &include}); err != nil {
		t.Fatal(err)
	}
	got, err = a.ListAccountBalances(ctx, "2026-11-10")
	if err != nil || got.UnknownBalanceCount != 1 {
		t.Fatal(got, err)
	}
	checkMinor(t, got.NetWorthMinor, 0)
}

func TestReconcileKnownZeroAndSameInstantPosting(t *testing.T) {
	var r app.AccountReconcileRequest
	for _, raw := range []string{`{}`, `{"actual_balance_minor":null}`} {
		if err := json.Unmarshal([]byte(raw), &r); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatal(err)
		}
	}
	if err := json.Unmarshal([]byte(`{"actual_balance_minor":0,"idempotency_key":"zero","mode":"snapshot_only","as_of_date":"2026-11-24"}`), &r); err != nil {
		t.Fatal(err)
	}
	a, _ := openTestApp(t)
	ctx := context.Background()
	from := unified(t, a, "src", "cash_account", "CNY", nil)
	to := unified(t, a, "dst", "cash_account", "CNY", nil)
	r.AccountID = from.AccountID
	got, err := a.ReconcileAccountBalance(ctx, r)
	if err != nil {
		t.Fatal(err)
	}
	checkMinor(t, got.Account.ComputedBalanceMinor, 0)
	_, err = a.CreateTransfer(ctx, app.TransferCreateRequest{IdempotencyKey: "same-instant", FromAccountID: from.AccountID, ToAccountID: to.AccountID, Currency: "CNY", AmountMinor: 50, BusinessDate: r.AsOfDate})
	if err != nil {
		t.Fatal(err)
	}
	checkMinor(t, balance(t, a, from.AccountID, fixedClock.Format(time.RFC3339Nano)).ComputedBalanceMinor, -50)
}
