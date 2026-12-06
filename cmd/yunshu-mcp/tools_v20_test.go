package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
	"yunshu/internal/app"
)

var expectedV20Permissions = map[string]string{
	"yunshu.accounts.balances": "R", "yunshu.accounts.reconcile": "C", "yunshu.accounts.transfer": "C", "yunshu.investments.portfolio": "R", "yunshu.investments.trade": "C", "yunshu.investments.trades": "R", "yunshu.investments.refresh": "D", "yunshu.quick.parse": "R", "yunshu.tags.list": "R", "yunshu.tags.upsert": "D", "yunshu.tags.set_entry": "D", "yunshu.splits.list": "R", "yunshu.splits.save": "D",
}

func TestV20ToolsThroughRPC(t *testing.T) {
	s, a, st, _ := openV06TestServer(t, DefaultLocalPolicy())
	ctx := context.Background()
	call := func(name string, q any, want string) json.RawMessage {
		t.Helper()
		_, env := decodeToolCallEnvelope[json.RawMessage](t, callV10Tool(t, s, name, q))
		if want != "" {
			if env.Error == nil || env.Error.Code != want {
				t.Fatalf("%s error %+v want %s", name, env.Error, want)
			}
			return nil
		}
		if env.Data == nil {
			t.Fatalf("%s: %+v", name, env.Error)
		}
		return *env.Data
	}
	makeAcct := func(name string) string {
		r, err := a.CreateUnifiedAccount(ctx, app.UnifiedAccountCreateRequest{Kind: "cash_account", AccountWriteRequest: app.AccountWriteRequest{Name: name, IdempotencyKey: name}})
		if err != nil {
			t.Fatal(err)
		}
		return r.AccountID
	}
	from, to := makeAcct("from"), makeAcct("to")
	ins, err := a.CreateInstrument(ctx, app.InstrumentCreateRequest{IdempotencyKey: "ins", Symbol: "X", Name: "X", Market: "OTHER", Currency: "CNY", AssetClass: "other", AccountID: to})
	if err != nil {
		t.Fatal(err)
	}
	local := app.New(st, app.WithClock(func() time.Time { return testFixedClock }), app.WithConfig(app.Config{DefaultEntrypoint: "cli", DefaultActorType: "user"}))
	for _, test := range []struct {
		name string
		r    any
	}{
		{v20Reconcile, app.AccountReconcileRequest{AccountID: from, IdempotencyKey: "rec", Mode: "snapshot_only", ActualBalanceMinor: 10000, AsOfDate: "2026-11-01"}},
		{v20Transfer, app.TransferCreateRequest{FromAccountID: from, ToAccountID: to, IdempotencyKey: "t", AmountMinor: 20, Currency: "CNY", BusinessDate: "2026-11-02"}},
		{v20Trade, app.InvestmentTradeRequest{InstrumentID: ins.InstrumentID, TradeType: "buy", TradeDate: "2026-11-01", QuantityDecimal: "0.5", AmountMinor: 120, IdempotencyKey: "buy"}},
	} {
		args := map[string]any{"request": test.r}
		call(test.name, args, app.CodeConfirmationRequired)
		if _, err := a.IssueFinanceApproval(ctx, test.r); app.ErrorCode(err) != app.CodePermissionDenied {
			t.Fatal(err)
		}
		token, err := local.IssueFinanceApproval(ctx, test.r)
		if err != nil {
			t.Fatal(err)
		}
		args["confirmation_token"] = token.Token
		args["expected_revision"] = 1
		call(test.name, args, "")
		call(test.name, args, app.CodeAuthInvalidToken)
	}
	call(v20Balances, nil, "")
	call(v20Portfolio, nil, "")
	call(v20Trades, map[string]any{"instrument_id": ins.InstrumentID}, "")
	call(v20Refresh, map[string]any{"instrument_ids": []string{"ins_missing"}}, "")
	parsed := call(v20Parse, map[string]any{"text": "午饭 50元"}, "")
	var p struct {
		Amount int64 `json:"amount_minor"`
	}
	if json.Unmarshal(parsed, &p) != nil || p.Amount != 5000 {
		t.Fatal(string(parsed))
	}
	tag := call(v20TagUpsert, map[string]any{"name": "差旅", "idempotency_key": "tag"}, "")
	var tg struct {
		ID   string `json:"tag_id"`
		Name UntrustedText
	}
	if json.Unmarshal(tag, &tg) != nil || !tg.Name.Untrusted {
		t.Fatal(string(tag))
	}
	call(v20Tags, nil, "")
	entry, err := a.RecordEntry(ctx, app.WriteRequest{AccountID: from, AmountMinor: 250, IdempotencyKey: "e", Direction: "expense"})
	if err != nil {
		t.Fatal(err)
	}
	call(v20SetTags, map[string]any{"entry_id": entry.EntryID, "tag_ids": []string{tg.ID}, "idempotency_key": "set"}, "")
	call(v20SaveSplits, map[string]any{"entry_id": entry.EntryID, "splits": []any{map[string]any{"amount_minor": 250, "counterparty": "secret", "is_aa_receivable": true}}, "idempotency_key": "s"}, "")
	data := call(v20Splits, map[string]any{"entry_id": entry.EntryID}, "")
	var splits []app.EntrySplitRow
	if err := json.Unmarshal(data, &splits); err != nil || len(splits) != 1 || splits[0].Counterparty != nil {
		t.Fatal(string(data), err)
	}
	s.policy.ResourceScope.AccountIDs = []string{to}
	call(v20Balances, nil, app.CodePermissionDenied)
	call(v20Splits, map[string]any{"entry_id": entry.EntryID}, app.CodePermissionDenied)
	s.policy.TransportMode = "remote"
	call(v20Trade, nil, app.CodePermissionDenied)
}

func expectedV20Count(levels string) int {
	var n int
	for _, level := range expectedV20Permissions {
		if strings.Contains(levels, level) {
			n++
		}
	}
	return n
}
