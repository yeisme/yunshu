package app_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"yunshu/internal/app"
	"yunshu/internal/quotes"
)

func TestV22InvestmentLifecycle(t *testing.T) {
	a, st := openTestApp(t)
	ctx := context.Background()
	acct := unified(t, a, "fund-account", "investment_physical", "CNY", nil)
	i, err := a.CreateInstrument(ctx, app.InstrumentCreateRequest{IdempotencyKey: "fund", Name: "基金", Symbol: "510300.SH", Market: "CN_A", AssetClass: "equity", Currency: "CNY", AccountID: acct.AccountID, LinkedAssetID: acct.LinkedAssetID})
	if err != nil {
		t.Fatal(err)
	}
	trade := func(k, typ, qty string, amount int64) (app.InvestmentTradeResult, error) {
		return a.RecordInvestmentTrade(ctx, app.InvestmentTradeRequest{IdempotencyKey: k, InstrumentID: i.InstrumentID, TradeType: typ, TradeDate: "2026-11-01", QuantityDecimal: qty, AmountMinor: amount})
	}
	pos := func() app.PortfolioPosition {
		p, err := a.InvestmentPortfolio(ctx, "")
		if err != nil {
			t.Fatal(err)
		}
		return p.Positions[0]
	}
	for _, v := range []struct {
		k, typ, q string
		n         int64
	}{{"b1", "buy", "1.5", 300}, {"b2", "buy", "1.5", 150}, {"s1", "sell", "0.5", 100}, {"d1", "dividend", "0", 32}} {
		if _, err := trade(v.k, v.typ, v.q, v.n); err != nil {
			t.Fatal(err)
		}
	}
	p := pos()
	if p.Shares != "2.5" || p.RealizedPnLMinor != 25 || p.DividendTotalMinor != 32 || p.TotalCostMinor != 375 || p.LatestPriceMinor != nil || p.UnrealizedPnLMinor != nil || p.MarketValueMinor != nil {
		t.Fatal(p)
	}
	checkMinor(t, p.AvgCostMinor, 150)
	if _, err := trade("oversell", "sell", "3", 1000); err == nil {
		t.Fatal("oversell")
	}
	tr, err := trade("s2", "sell", "1", 20)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.VoidInvestmentTrade(ctx, tr.TradeID, app.WriteRequest{IdempotencyKey: "void"}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.RecordManualQuote(ctx, app.QuoteRecordRequest{IdempotencyKey: "price", InstrumentID: i.InstrumentID, PriceMinor: 200, AsOf: "2026-11-01"}); err != nil {
		t.Fatal(err)
	}
	p = pos()
	checkMinor(t, p.MarketValueMinor, 500)
	checkMinor(t, p.UnrealizedPnLMinor, 125)
	err = st.WithReadTx(ctx, func(tx *sql.Tx) error {
		var mv int64
		err := tx.QueryRow("SELECT market_value_minor FROM assets WHERE asset_id=?", acct.LinkedAssetID).Scan(&mv)
		if mv != 500 {
			t.Fatal(mv)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	list, err := a.ListInvestmentTrades(ctx, i.InstrumentID, 10)
	if err != nil || len(list) != 5 || list[0].VoidedAt == nil {
		t.Fatal(list, err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/510300.SS" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, `{"chart":{"result":[{"meta":{"symbol":"510300.SS","currency":"CNY","regularMarketPrice":3.00,"regularMarketTime":1794000000}}]}}`)
	}))
	defer server.Close()
	bad, err := a.CreateInstrument(ctx, app.InstrumentCreateRequest{IdempotencyKey: "bad", Name: "other", Symbol: "000002.SZ", Currency: "CNY", Market: "CN_A", AssetClass: "equity", AccountID: acct.AccountID})
	if err != nil {
		t.Fatal(err)
	}
	for j := 0; j < 2; j++ {
		r, err := a.RefreshInvestmentQuotesWithFetcher(ctx, []string{i.InstrumentID, bad.InstrumentID}, quotes.Fetcher{Client: server.Client(), ChartURL: server.URL})
		if err != nil || len(r.Quotes) != 1 || len(r.Failures) != 1 || r.Quotes[0].IdempotentReplay != (j == 1) {
			t.Fatal(r, err)
		}
	}

	if chain, err := a.VerifyAuditChain(ctx); err != nil || !chain.Valid {
		t.Fatal(chain, err)
	}
}
func TestQuoteAndTradeMissingMoney(t *testing.T) {
	for _, raw := range []string{`{}`, `{"price_minor":null}`, `{"price_minor":1.01}`} {
		var q app.QuoteRecordRequest
		if json.Unmarshal([]byte(raw), &q) == nil {
			t.Fatal(raw)
		}
	}
	var q app.QuoteRecordRequest
	if err := json.Unmarshal([]byte(`{"price_minor":0}`), &q); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{`{}`, `{"amount_minor":null}`, `{"amount_minor":0.3}`} {
		var tr app.InvestmentTradeRequest
		if json.Unmarshal([]byte(raw), &tr) == nil {
			t.Fatal(raw)
		}
	}
}
