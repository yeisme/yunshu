package desktop

import (
	"testing"
	"yunshu/internal/app"
)

func TestV22V23Bindings(t *testing.T) {
	s, rt, _ := newTestService(t, openTestStore(t))
	acct, err := s.CreateUnifiedAccount(app.UnifiedAccountCreateRequest{Kind: "cash_account", AccountWriteRequest: app.AccountWriteRequest{Name: "unit", IdempotencyKey: "acct"}})
	if err != nil {
		t.Fatal(err)
	}
	i, err := s.CreateInstrument(app.InstrumentCreateRequest{IdempotencyKey: "ins", AccountID: acct.AccountID, Symbol: "ABC", Market: "US", Name: "ABC", AssetClass: "equity", Currency: "USD"})
	if err != nil {
		t.Fatal(err)
	}
	tr, err := s.RecordTrade(app.InvestmentTradeRequest{IdempotencyKey: "trade", InstrumentID: i.InstrumentID, TradeType: "buy", QuantityDecimal: "0.1", AmountMinor: 10, TradeDate: "2026-11-01"})
	if err != nil {
		t.Fatal(err)
	}
	if rows, err := s.ListTrades(i.InstrumentID, 1); err != nil || rows[0].TradeID != tr.TradeID {
		t.Fatal(rows, err)
	}
	p, err := s.Portfolio("2026-11-02")
	if err != nil || len(p.Positions) != 1 || p.Positions[0].Shares != "0.1" {
		t.Fatal(p, err)
	}
	if _, err = s.RecordManualQuote(app.QuoteRecordRequest{IdempotencyKey: "q", InstrumentID: i.InstrumentID, PriceMinor: 10}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.VoidTrade(tr.TradeID, app.WriteRequest{IdempotencyKey: "void"}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.UpsertTag(app.TagUpsertRequest{IdempotencyKey: "tag", Name: "示例"}); err != nil {
		t.Fatal(err)
	}
	if p, err := s.ParseText(app.NLPParseRequest{Text: "午餐 20元"}); err != nil || p.AmountMinor == nil || *p.AmountMinor != 2000 {
		t.Fatal(p, err)
	}
	rt.setDataset(DatasetDemo)
	if tags, err := s.ListTags(false); err != nil || len(tags) != 0 {
		t.Fatal(tags, err)
	}
	if _, err := s.RefreshQuotes(nil); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatal(err)
	}
	if _, err := s.SaveAIConfig(app.AIConfigSaveRequest{}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatal(err)
	}
}
