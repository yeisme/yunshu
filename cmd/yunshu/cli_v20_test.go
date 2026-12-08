package main

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

func TestV20CLICommands(t *testing.T) {
	run := v10CLI(t)
	db := filepath.Join(t.TempDir(), "ledger.db")
	t.Setenv("YUNSHU_DB", db)
	cmd := func(args ...string) string { return run(0, append(args, "--json")...) }

	// Seed a ledger entry so default account exists.
	rec := cliV10Data[app.WriteResult](t, cmd("ledger", "add", "--amount", "30.00", "--date", "2025-12-01", "--merchant", "咖啡", "--yes"))
	cmd("ledger", "confirm", rec.EntryID, "--yes")

	cmd("tags", "add", "--name", "出差", "--yes")
	cmd("tags", "add", "--name", "学习", "--yes")
	if tags := cliV10Data[[]app.TagItem](t, cmd("tags", "list")); len(tags) != 2 {
		t.Fatal(tags)
	}
	st, err := store.OpenStore(db)
	if err != nil {
		t.Fatal(err)
	}
	a := app.New(st, app.WithClock(time.Now))
	acct, err := a.CreateUnifiedAccount(context.Background(), app.UnifiedAccountCreateRequest{Kind: "cash_account", AccountWriteRequest: app.AccountWriteRequest{Name: "other", IdempotencyKey: "new"}})
	if err != nil {
		t.Fatal(err)
	}
	ins, err := a.CreateInstrument(context.Background(), app.InstrumentCreateRequest{IdempotencyKey: "ins", AccountID: acct.AccountID, Name: "Sample", Symbol: "X", Market: "OTHER", Currency: "CNY", AssetClass: "equity"})
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	r := cliV10Data[app.AccountReconcileResult](t, cmd("account", "reconcile", "--account-id", acct.AccountID, "--actual-balance-minor", "0", "--as-of-date", "2025-12-01", "--yes"))
	if r.Account.ComputedBalanceMinor == nil || *r.Account.ComputedBalanceMinor != 0 {
		t.Fatal(r)
	}
	transfer := []string{"account", "transfer", "--from-account-id", acct.AccountID, "--to-account-id", rec.Entry.AccountID, "--amount-minor", "50", "--business-date", "2025-12-02"}
	if !strings.Contains(cmd(transfer...), "dry_run") {
		t.Fatal("missing preview")
	}
	tr := cliV10Data[app.TransferCreateResult](t, cmd(append(transfer, "--yes")...))
	if tr.TransferGroupID == "" {
		t.Fatal(tr)
	}
	if b := cliV10Data[app.AccountBalancesPayload](t, cmd("account", "balances")); len(b.Items) != 2 {
		t.Fatal(b)
	}
	cmd("invest", "trade", "--instrument-id", ins.InstrumentID, "--trade-type", "buy", "--quantity-decimal", "1.25", "--amount-minor", "123", "--trade-date", "2025-12-11", "--yes")
	if p := cliV10Data[app.InvestmentPortfolioView](t, cmd("invest", "portfolio")); len(p.Positions) != 1 || p.Positions[0].Shares != "1.25" || p.Positions[0].MarketValueMinor != nil {
		t.Fatal(p)
	}
	if f := cliV10Data[app.QuoteRefreshResult](t, cmd("invest", "refresh", "--instrument-id", ins.InstrumentID)); len(f.Failures) != 1 {
		t.Fatal(f)
	}
	run(2, "account", "transfer", "--amount-minor", "0.25")
	run(2, "account", "reconcile", "--account-id", acct.AccountID, "--yes")
}
