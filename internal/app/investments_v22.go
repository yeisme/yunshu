package app

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
	"yunshu/internal/quotes"
)

type InstrumentCreateRequest struct {
	IdempotencyKey string  `json:"idempotency_key"`
	Symbol         string  `json:"symbol"`
	Market         string  `json:"market"`
	Name           string  `json:"name"`
	AssetClass     string  `json:"asset_class"`
	Currency       string  `json:"currency"`
	AccountID      string  `json:"account_id"`
	LinkedAssetID  *string `json:"linked_asset_id,omitempty"`
}
type InstrumentSnapshot struct {
	MutationReceipt
	InstrumentID  string  `json:"instrument_id"`
	Symbol        string  `json:"symbol"`
	Market        string  `json:"market"`
	Name          string  `json:"name"`
	AssetClass    string  `json:"asset_class"`
	Currency      string  `json:"currency"`
	AccountID     string  `json:"account_id"`
	LinkedAssetID *string `json:"linked_asset_id,omitempty"`
	Status        string  `json:"status"`
}
type InvestmentTradeRequest struct {
	IdempotencyKey  string  `json:"idempotency_key"`
	InstrumentID    string  `json:"instrument_id"`
	TradeType       string  `json:"trade_type"`
	TradeDate       string  `json:"trade_date"`
	QuantityDecimal string  `json:"quantity_decimal"`
	UnitPriceMinor  *int64  `json:"unit_price_minor"`
	AmountMinor     int64   `json:"amount_minor"`
	FeeMinor        int64   `json:"fee_minor"`
	Currency        string  `json:"currency"`
	LinkedEntryID   *string `json:"linked_entry_id,omitempty"`
	Note            string  `json:"note"`
}
type InvestmentTradeRow struct {
	TradeID         string  `json:"trade_id"`
	InstrumentID    string  `json:"instrument_id"`
	TradeType       string  `json:"trade_type"`
	TradeDate       string  `json:"trade_date"`
	QuantityDecimal string  `json:"quantity_decimal"`
	UnitPriceMinor  *int64  `json:"unit_price_minor"`
	AmountMinor     int64   `json:"amount_minor"`
	FeeMinor        int64   `json:"fee_minor"`
	Currency        string  `json:"currency"`
	LinkedEntryID   *string `json:"linked_entry_id,omitempty"`
	Note            string  `json:"note"`
	VoidedAt        *string `json:"voided_at"`
	CreatedAt       string  `json:"created_at"`
}
type InvestmentTradeResult struct {
	MutationReceipt
	InvestmentTradeRow
}
type QuoteRecordRequest struct {
	IdempotencyKey string `json:"idempotency_key"`
	InstrumentID   string `json:"instrument_id"`
	PriceMinor     int64  `json:"price_minor"`
	Currency       string `json:"currency"`
	AsOf           string `json:"as_of"`
	Source         string `json:"source"`
}
type QuoteSnapshotRow struct {
	MutationReceipt
	QuoteID      string `json:"quote_id"`
	InstrumentID string `json:"instrument_id"`
	PriceMinor   int64  `json:"price_minor"`
	Currency     string `json:"currency"`
	AsOf         string `json:"as_of"`
	Source       string `json:"source"`
	RecordedAt   string `json:"recorded_at"`
}
type PortfolioPosition struct {
	InstrumentSnapshot
	Shares             string   `json:"shares"`
	AvgCostMinor       *int64   `json:"avg_cost_minor"`
	TotalCostMinor     int64    `json:"total_cost_minor"`
	LatestPriceMinor   *int64   `json:"latest_price_minor"`
	MarketValueMinor   *int64   `json:"market_value_minor"`
	UnrealizedPnLMinor *int64   `json:"unrealized_pnl_minor"`
	UnrealizedPnLRatio *float64 `json:"unrealized_pnl_ratio"`
	RealizedPnLMinor   int64    `json:"realized_pnl_minor"`
	DividendTotalMinor int64    `json:"dividend_total_minor"`
	QuoteAsOf          *string  `json:"quote_as_of"`
}
type AllocationBucket struct {
	AssetClass string  `json:"asset_class"`
	ValueMinor int64   `json:"value_minor"`
	Ratio      float64 `json:"ratio"`
}
type InvestmentPortfolioView struct {
	AsOf              string              `json:"as_of"`
	Positions         []PortfolioPosition `json:"positions"`
	AllocationBuckets []AllocationBucket  `json:"allocation_buckets"`
	StaleCount        int                 `json:"stale_count"`
	FXWarnings        []string            `json:"fx_warnings"`
}
type QuoteFailure struct {
	InstrumentID string `json:"instrument_id"`
	Symbol       string `json:"symbol"`
	Error        string `json:"error"`
}
type QuoteRefreshResult struct {
	Quotes   []QuoteSnapshotRow `json:"quotes"`
	Failures []QuoteFailure     `json:"failures"`
}

const instrumentCols = "instrument_id,symbol,market,name,asset_class,currency,account_id,linked_asset_id,status"

func scanInstrument(row interface{ Scan(...any) error }) (i InstrumentSnapshot, err error) {
	err = row.Scan(&i.InstrumentID, &i.Symbol, &i.Market, &i.Name, &i.AssetClass, &i.Currency, &i.AccountID, &i.LinkedAssetID, &i.Status)
	return
}
func loadInstrument(ctx context.Context, tx *sql.Tx, id string) (InstrumentSnapshot, error) {
	return scanInstrument(tx.QueryRowContext(ctx, "SELECT "+instrumentCols+" FROM investment_instrument WHERE instrument_id=?", id))
}
func (a *App) CreateInstrument(ctx context.Context, r InstrumentCreateRequest) (InstrumentSnapshot, error) {
	return runAccountMutation(ctx, a, "investment.instrument_create", WriteRequest{IdempotencyKey: r.IdempotencyKey}, r, func(m accountMutation, out *InstrumentSnapshot) error {
		r.Symbol = strings.ToUpper(strings.TrimSpace(r.Symbol))
		r.Name = strings.TrimSpace(r.Name)
		if r.Symbol == "" || r.Name == "" || !validCurrency(r.Currency) {
			return invalidField("symbol/name/currency")
		}
		if r.LinkedAssetID != nil {
			var ok bool
			if err := m.tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM assets WHERE asset_id=? AND account_id=? AND currency=?)", r.LinkedAssetID, r.AccountID, r.Currency).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return invalidField("linked_asset_id")
			}
		}
		id := "ins_" + model.NewRequestID()
		var err error
		*out, err = scanInstrument(m.tx.QueryRowContext(ctx, "INSERT INTO investment_instrument("+instrumentCols+") VALUES(?,?,?,?,?,?,?,?,'active') RETURNING "+instrumentCols, id, r.Symbol, r.Market, r.Name, r.AssetClass, r.Currency, r.AccountID, r.LinkedAssetID))
		if err != nil {
			return err
		}
		out.MutationReceipt, err = m.change(ctx, "investment_instrument", id, "create", 1, nil, *out)
		return err
	})
}

const tradeCols = "trade_id,instrument_id,trade_type,trade_date,quantity_decimal,unit_price_minor,amount_minor,fee_minor,currency,linked_entry_id,note,voided_at,created_at"

func scanTrade(row interface{ Scan(...any) error }) (r InvestmentTradeRow, err error) {
	err = row.Scan(&r.TradeID, &r.InstrumentID, &r.TradeType, &r.TradeDate, &r.QuantityDecimal, &r.UnitPriceMinor, &r.AmountMinor, &r.FeeMinor, &r.Currency, &r.LinkedEntryID, &r.Note, &r.VoidedAt, &r.CreatedAt)
	return
}

var decimalQuantity = regexp.MustCompile(`^[0-9]+(\.[0-9]+)?$`)

// applyTrade updates transient exact accumulators. Only the resulting minor-unit
// amounts are rounded; a partial sale never rounds the remaining cost basis.
func applyTrade(r InvestmentTradeRow, shares, cost, realized, dividends *big.Rat) error {
	if len(r.QuantityDecimal) > 64 || !decimalQuantity.MatchString(r.QuantityDecimal) {
		return invalidField("quantity_decimal")
	}
	qty, _ := new(big.Rat).SetString(r.QuantityDecimal)
	amount := new(big.Rat).SetInt64(r.AmountMinor)
	fee := new(big.Rat).SetInt64(r.FeeMinor)
	switch r.TradeType {
	case "buy", "transfer_in":
		if qty.Sign() == 0 {
			return invalidField("quantity_decimal")
		}
		shares.Add(shares, qty)
		cost.Add(cost, amount).Add(cost, fee)
	case "sell", "transfer_out":
		if qty.Sign() == 0 || qty.Cmp(shares) > 0 {
			return invalidField("quantity_decimal: 持仓不足")
		}
		removed := new(big.Rat).Quo(qty, shares)
		removed.Mul(removed, cost)
		shares.Sub(shares, qty)
		cost.Sub(cost, removed)
		if r.TradeType == "sell" {
			realized.Add(realized, amount).Sub(realized, removed)
		}
		realized.Sub(realized, fee)
	case "dividend", "fee":
		if qty.Sign() != 0 {
			return invalidField("quantity_decimal")
		}
		if r.TradeType == "dividend" {
			dividends.Add(dividends, amount)
		} else {
			realized.Sub(realized, amount)
		}
		realized.Sub(realized, fee)
	case "split":
		if qty.Sign() <= 0 || r.AmountMinor != 0 {
			return invalidField("split")
		}
		shares.Mul(shares, qty)
		realized.Sub(realized, fee)
	default:
		return invalidField("trade_type")
	}
	return nil
}
func investmentBook(ctx context.Context, tx *sql.Tx, id, day string, p *PortfolioPosition) error {
	var shares, cost, realized, dividends big.Rat
	rows, err := tx.QueryContext(ctx, "SELECT "+tradeCols+" FROM investment_trade WHERE instrument_id=? AND trade_date<=? AND voided_at IS NULL ORDER BY trade_date,rowid", id, day)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		r, err := scanTrade(rows)
		if err != nil {
			return err
		}
		if err := applyTrade(r, &shares, &cost, &realized, &dividends); err != nil {
			return err
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	prec, _ := shares.FloatPrec()
	p.Shares = shares.FloatString(prec)
	if p.TotalCostMinor, err = roundedMinor(&cost); err != nil {
		return err
	}
	if p.RealizedPnLMinor, err = roundedMinor(&realized); err != nil {
		return err
	}
	if p.DividendTotalMinor, err = roundedMinor(&dividends); err != nil {
		return err
	}
	if shares.Sign() > 0 {
		avg, err := roundedMinor(new(big.Rat).Quo(&cost, &shares))
		if err != nil {
			return err
		}
		p.AvgCostMinor = &avg
	}
	if p.LatestPriceMinor == nil {
		return nil
	}
	value := new(big.Rat).Mul(&shares, new(big.Rat).SetInt64(*p.LatestPriceMinor))
	mv, err := roundedMinor(value)
	if err != nil {
		return err
	}
	p.MarketValueMinor = &mv
	delta := new(big.Rat).Sub(value, &cost)
	pnl, err := roundedMinor(delta)
	if err != nil {
		return err
	}
	p.UnrealizedPnLMinor = &pnl
	if cost.Sign() > 0 {
		ratio, _ := new(big.Rat).Quo(delta, &cost).Float64()
		p.UnrealizedPnLRatio = &ratio
	}
	return nil
}
func (a *App) RecordInvestmentTrade(ctx context.Context, r InvestmentTradeRequest) (InvestmentTradeResult, error) {
	return runAccountMutation(ctx, a, "investment.trade_record", WriteRequest{IdempotencyKey: r.IdempotencyKey}, r, func(m accountMutation, out *InvestmentTradeResult) error {
		if _, _, err := parseBusinessDate("trade_date", r.TradeDate); err != nil {
			return err
		}
		i, err := loadInstrument(ctx, m.tx, r.InstrumentID)
		if err != nil {
			return err
		}
		if r.Currency == "" {
			r.Currency = i.Currency
		}
		if r.AmountMinor == 0 && (r.TradeType == "buy" || r.TradeType == "sell" || r.TradeType == "dividend" || r.TradeType == "fee") {
			return invalidField("amount_minor")
		}
		if r.Currency != i.Currency || r.AmountMinor < 0 || r.FeeMinor < 0 || (r.UnitPriceMinor != nil && *r.UnitPriceMinor < 0) {
			return invalidField("trade economics")
		}
		if r.QuantityDecimal == "" && (r.TradeType == "dividend" || r.TradeType == "fee") {
			r.QuantityDecimal = "0"
		}
		id := "trd_" + model.NewRequestID()
		out.InvestmentTradeRow, err = scanTrade(m.tx.QueryRowContext(ctx, "INSERT INTO investment_trade("+tradeCols+") VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL,?) RETURNING "+tradeCols, id, i.InstrumentID, r.TradeType, r.TradeDate, r.QuantityDecimal, r.UnitPriceMinor, r.AmountMinor, r.FeeMinor, r.Currency, r.LinkedEntryID, r.Note, m.now))
		if err != nil {
			return err
		}
		if err = investmentBook(ctx, m.tx, i.InstrumentID, "9999-12-31", &PortfolioPosition{}); err != nil {
			return err
		}
		out.MutationReceipt, err = m.change(ctx, "investment_trade", id, "create", 1, nil, out.InvestmentTradeRow)
		if err != nil {
			return err
		}
		return syncInstrumentAsset(ctx, m, i)
	})
}
func (a *App) VoidInvestmentTrade(ctx context.Context, id string, r WriteRequest) (InvestmentTradeResult, error) {
	return runAccountMutation(ctx, a, "investment.trade_void", r, []any{id, r}, func(m accountMutation, out *InvestmentTradeResult) error {
		before, err := scanTrade(m.tx.QueryRowContext(ctx, "SELECT "+tradeCols+" FROM investment_trade WHERE trade_id=?", id))
		if err != nil {
			return err
		}
		if before.VoidedAt != nil || r.ExpectedRevision > 1 {
			return NewError(CodeRevisionConflict, false, "交易已变更")
		}
		if _, err = m.tx.ExecContext(ctx, "UPDATE investment_trade SET voided_at=? WHERE trade_id=?", m.now, id); err != nil {
			return err
		}
		if err = investmentBook(ctx, m.tx, before.InstrumentID, "9999-12-31", &PortfolioPosition{}); err != nil {
			return err
		}
		out.InvestmentTradeRow = before
		out.VoidedAt = &m.now
		out.MutationReceipt, err = m.change(ctx, "investment_trade", id, "void", 2, before, out.InvestmentTradeRow)
		if err != nil {
			return err
		}
		i, err := loadInstrument(ctx, m.tx, before.InstrumentID)
		if err != nil {
			return err
		}
		return syncInstrumentAsset(ctx, m, i)
	})
}
func (a *App) ListInvestmentTrades(ctx context.Context, id string, limit int) ([]InvestmentTradeRow, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	n, err := normalizeListLimit(limit)
	if err != nil {
		return nil, err
	}
	out := []InvestmentTradeRow{}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+tradeCols+" FROM investment_trade WHERE instrument_id=? ORDER BY trade_date DESC,rowid DESC LIMIT ?", id, n)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			r, err := scanTrade(rows)
			if err != nil {
				return err
			}
			out = append(out, r)
		}
		return rows.Err()
	})
	if err != nil {
		return out, MapError(err)
	}
	return out, nil
}
func roundedMinor(r *big.Rat) (int64, error) {
	raw := r.FloatString(0)
	n, _ := new(big.Int).SetString(raw, 10)
	return exactMinor(n)
}
func portfolioCutoff(raw string, now time.Time) (time.Time, error) {
	if raw == "" {
		return now, nil
	}
	if len(raw) == 10 {
		_, end, err := parseBusinessDate("as_of", raw)
		return end, err
	}
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return t, invalidField("as_of")
	}
	return t, nil
}

const quoteTimeLayout = "2006-01-02T15:04:05.000000000Z"

func positionAt(ctx context.Context, tx *sql.Tx, i InstrumentSnapshot, cut time.Time) (PortfolioPosition, error) {
	p := PortfolioPosition{InstrumentSnapshot: i}
	err := tx.QueryRowContext(ctx, "SELECT price_minor,as_of FROM investment_quote_snapshot WHERE instrument_id=? AND as_of<=? ORDER BY as_of DESC,rowid DESC LIMIT 1", i.InstrumentID, cut.UTC().Format(quoteTimeLayout)).Scan(&p.LatestPriceMinor, &p.QuoteAsOf)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return p, err
	}
	err = investmentBook(ctx, tx, i.InstrumentID, cut.In(model.Shanghai).Format(time.DateOnly), &p)
	return p, err
}
func syncInstrumentAsset(ctx context.Context, m accountMutation, i InstrumentSnapshot) error {
	if i.LinkedAssetID == nil {
		return nil
	}
	// A single account asset can project several instruments. Values add in
	// the asset currency; quantities from different instruments cannot be added.
	rows, err := m.tx.QueryContext(ctx, "SELECT "+instrumentCols+" FROM investment_instrument WHERE linked_asset_id=? AND status='active' ORDER BY instrument_id", i.LinkedAssetID)
	if err != nil {
		return err
	}
	var instruments []InstrumentSnapshot
	for rows.Next() {
		item, err := scanInstrument(rows)
		if err != nil {
			rows.Close()
			return err
		}
		instruments = append(instruments, item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	cut := m.app.now()
	var snapshot struct {
		MarketValueMinor *int64  `json:"market_value_minor"`
		CostMinor        int64   `json:"cost_minor"`
		QuantityDecimal  *string `json:"quantity_decimal"`
		AsOf             *string `json:"as_of"`
	}
	var totalValue, totalCost big.Int
	status, source := "observed", "investment_portfolio"
	for _, item := range instruments {
		p, err := positionAt(ctx, m.tx, item, cut)
		if err != nil {
			return err
		}
		totalCost.Add(&totalCost, big.NewInt(p.TotalCostMinor))
		if len(instruments) == 1 {
			snapshot.QuantityDecimal = &p.Shares
		}
		if p.MarketValueMinor == nil {
			status = "unavailable"
			continue
		}
		totalValue.Add(&totalValue, big.NewInt(*p.MarketValueMinor))
		if snapshot.AsOf == nil || *p.QuoteAsOf < *snapshot.AsOf {
			snapshot.AsOf = p.QuoteAsOf
		}
	}
	snapshot.CostMinor, err = exactMinor(&totalCost)
	if err != nil {
		return err
	}
	if status == "observed" && snapshot.AsOf != nil {
		value, err := exactMinor(&totalValue)
		if err != nil {
			return err
		}
		snapshot.MarketValueMinor = &value
		if len(instruments) == 1 {
			err = m.tx.QueryRowContext(ctx, "SELECT source FROM investment_quote_snapshot WHERE instrument_id=? AND as_of=? ORDER BY rowid DESC LIMIT 1", i.InstrumentID, *snapshot.AsOf).Scan(&source)
			if err != nil {
				return err
			}
		}
		_, err = m.tx.ExecContext(ctx, "INSERT INTO asset_valuation_history(valuation_id,asset_id,market_value_minor,currency,valuation_at,valuation_source,recorded_at) VALUES(?,?,?,?,?,?,?)", "val_"+model.NewRequestID(), i.LinkedAssetID, value, i.Currency, snapshot.AsOf, source, m.now)
		if err != nil {
			return err
		}
	} else {
		snapshot.AsOf = nil
	}
	_, err = m.tx.ExecContext(ctx, "UPDATE assets SET market_value_minor=?,quantity_decimal=?,cost_minor=?,valuation_status=?,valuation_at=?,valuation_source=? WHERE asset_id=?", snapshot.MarketValueMinor, snapshot.QuantityDecimal, snapshot.CostMinor, status, snapshot.AsOf, source, i.LinkedAssetID)
	if err != nil {
		return err
	}
	rev, _, err := entityRevisionAndUpdated(ctx, m.tx, "asset", *i.LinkedAssetID)
	if err != nil {
		return err
	}
	m.key = "asset-" + HashSnapshot([]string{m.key, *i.LinkedAssetID})
	_, err = m.change(ctx, "asset", *i.LinkedAssetID, "update", rev+1, nil, snapshot)
	return err
}
func (a *App) RecordManualQuote(ctx context.Context, r QuoteRecordRequest) (QuoteSnapshotRow, error) {
	return runAccountMutation(ctx, a, "investment.quote_record", WriteRequest{IdempotencyKey: r.IdempotencyKey}, r, func(m accountMutation, out *QuoteSnapshotRow) error {
		i, err := loadInstrument(ctx, m.tx, r.InstrumentID)
		if err != nil {
			return err
		}
		if r.Currency == "" {
			r.Currency = i.Currency
		}
		if r.Currency != i.Currency || r.PriceMinor < 0 {
			return invalidField("currency/price_minor")
		}
		if r.Source == "" {
			r.Source = "manual"
		}
		asOf, err := portfolioCutoff(r.AsOf, a.now())
		if err != nil {
			return err
		}
		if len(r.AsOf) == 10 {
			asOf, err = time.ParseInLocation(time.DateOnly, r.AsOf, model.Shanghai)
			if err != nil {
				return err
			}
		}
		*out = QuoteSnapshotRow{QuoteID: "quo_" + model.NewRequestID(), InstrumentID: i.InstrumentID, PriceMinor: r.PriceMinor, Currency: r.Currency, AsOf: asOf.UTC().Format(quoteTimeLayout), Source: r.Source, RecordedAt: m.now}
		_, err = m.tx.ExecContext(ctx, "INSERT INTO investment_quote_snapshot(quote_id,instrument_id,price_minor,currency,as_of,source,recorded_at) VALUES(?,?,?,?,?,?,?)", out.QuoteID, out.InstrumentID, out.PriceMinor, out.Currency, out.AsOf, out.Source, m.now)
		if err != nil {
			return err
		}
		out.MutationReceipt, err = m.change(ctx, "investment_quote", out.QuoteID, "create", 1, nil, *out)
		if err != nil {
			return err
		}
		return syncInstrumentAsset(ctx, m, i)
	})
}
func listInstruments(ctx context.Context, tx *sql.Tx) ([]InstrumentSnapshot, error) {
	rows, err := tx.QueryContext(ctx, "SELECT "+instrumentCols+" FROM investment_instrument WHERE status='active' ORDER BY instrument_id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []InstrumentSnapshot
	for rows.Next() {
		i, err := scanInstrument(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, i)
	}
	return out, rows.Err()
}
func (a *App) InvestmentPortfolio(ctx context.Context, asOf string) (InvestmentPortfolioView, error) {
	if err := a.requireStore(); err != nil {
		return InvestmentPortfolioView{}, err
	}
	cut, err := portfolioCutoff(asOf, a.now())
	if err != nil {
		return InvestmentPortfolioView{}, err
	}
	day := cut.In(model.Shanghai).Format(time.DateOnly)
	out := InvestmentPortfolioView{AsOf: cut.Format(time.RFC3339Nano), Positions: []PortfolioPosition{}, AllocationBuckets: []AllocationBucket{}, FXWarnings: []string{}}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		instruments, err := listInstruments(ctx, tx)
		if err != nil {
			return err
		}
		buckets := map[string]*big.Int{}
		total := new(big.Int)
		for _, i := range instruments {
			p, err := positionAt(ctx, tx, i, cut)
			if err != nil {
				return err
			}
			out.Positions = append(out.Positions, p)
			if p.QuoteAsOf == nil {
				out.StaleCount++
				continue
			}
			t, err := time.Parse(time.RFC3339Nano, *p.QuoteAsOf)
			if err != nil {
				return err
			}
			if cut.Sub(t) > 7*24*time.Hour {
				out.StaleCount++
			}
			value := *p.MarketValueMinor
			if i.Currency != "CNY" {
				num, den, _, _, err := resolveFXForDateTx(ctx, tx, i.Currency, day)
				if err != nil {
					return err
				}
				if num == nil || den == nil {
					out.FXWarnings = append(out.FXWarnings, i.Symbol+": "+i.Currency+"/CNY")
					continue
				}
				value, err = model.ConvertMinor(value, i.Currency, "CNY", *num, *den)
				if err != nil {
					return err
				}
			}
			if buckets[i.AssetClass] == nil {
				buckets[i.AssetClass] = new(big.Int)
			}
			buckets[i.AssetClass].Add(buckets[i.AssetClass], big.NewInt(value))
			total.Add(total, big.NewInt(value))
		}
		for class, n := range buckets {
			v, err := exactMinor(n)
			if err != nil {
				return err
			}
			ratio := 0.0
			if total.Sign() > 0 {
				ratio, _ = new(big.Rat).SetFrac(n, total).Float64()
			}
			out.AllocationBuckets = append(out.AllocationBuckets, AllocationBucket{class, v, ratio})
		}
		sort.Slice(out.AllocationBuckets, func(i, j int) bool { return out.AllocationBuckets[i].AssetClass < out.AllocationBuckets[j].AssetClass })
		return nil
	})
	if err != nil {
		return out, MapError(err)
	}
	return out, nil
}
func (a *App) RefreshInvestmentQuotes(ctx context.Context, ids []string) (QuoteRefreshResult, error) {
	dir := strings.TrimSpace(os.Getenv("YUNSHU_SYNC_HUB_DIR"))
	if dir == "" {
		configDir, err := os.UserConfigDir()
		if err != nil {
			return QuoteRefreshResult{}, err
		}
		dir = filepath.Join(configDir, "Yunshu")
	}
	return a.RefreshInvestmentQuotesWithProxy(ctx, ids, dir)
}
func (a *App) RefreshInvestmentQuotesWithProxy(ctx context.Context, ids []string, dir string) (QuoteRefreshResult, error) {
	cfg, err := netproxy.NewStore(dir, a.now).Load()
	if err != nil {
		return QuoteRefreshResult{}, err
	}
	transport, err := netproxy.NewHTTPTransport(cfg, netproxy.TransportOptions{})
	if err != nil {
		return QuoteRefreshResult{}, err
	}
	defer transport.CloseIdleConnections()
	return a.RefreshInvestmentQuotesWithFetcher(ctx, ids, quotes.Fetcher{Client: &http.Client{Transport: transport}})
}
func (a *App) RefreshInvestmentQuotesWithFetcher(ctx context.Context, ids []string, f quotes.Fetcher) (QuoteRefreshResult, error) {
	if err := a.requireStore(); err != nil {
		return QuoteRefreshResult{}, err
	}
	out := QuoteRefreshResult{Quotes: []QuoteSnapshotRow{}, Failures: []QuoteFailure{}}
	var items []InstrumentSnapshot
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if len(ids) == 0 {
			var err error
			items, err = listInstruments(ctx, tx)
			return err
		}
		seen := map[string]bool{}
		for _, id := range ids {
			if seen[id] {
				continue
			}
			seen[id] = true
			i, err := loadInstrument(ctx, tx, id)
			if errors.Is(err, sql.ErrNoRows) {
				out.Failures = append(out.Failures, QuoteFailure{id, "", "instrument not found"})
				continue
			}
			if err != nil {
				return err
			}
			items = append(items, i)
		}
		return nil
	})
	if err != nil {
		return out, MapError(err)
	}
	for _, i := range items {
		q, err := f.Fetch(ctx, quotes.Instrument{Symbol: i.Symbol, Market: i.Market, Currency: i.Currency})
		if err == nil {
			r := QuoteRecordRequest{InstrumentID: i.InstrumentID, Source: "public_quote", PriceMinor: q.PriceMinor, Currency: i.Currency, AsOf: q.AsOf.UTC().Format(quoteTimeLayout)}
			r.IdempotencyKey = "quote-" + HashSnapshot(r)
			var snap QuoteSnapshotRow
			snap, err = a.RecordManualQuote(ctx, r)
			if err == nil {
				out.Quotes = append(out.Quotes, snap)
			}
		}
		if err != nil {
			out.Failures = append(out.Failures, QuoteFailure{i.InstrumentID, i.Symbol, fmt.Sprint(err)})
		}
	}
	return out, ctx.Err()
}

// Finance approvals bind a local human-reviewed create request (revision one)
// to the relevant account balances or trade history. Check and consume the
// capability inside the same transaction as both legs of a transfer.
type financeReview struct{ action, key, target, summary string }

func (a *App) reviewFinance(ctx context.Context, tx *sql.Tx, request any) (financeReview, error) {
	f := financeReview{target: HashSnapshot(request)}
	var accounts []string
	var date string
	var state []any
	switch r := request.(type) {
	case TransferCreateRequest:
		f.action = "yunshu.accounts.transfer"
		f.key = r.IdempotencyKey
		date = r.BusinessDate
		accounts = []string{r.FromAccountID, r.ToAccountID}
	case AccountReconcileRequest:
		f.action = "yunshu.accounts.reconcile"
		f.key = r.IdempotencyKey
		date = r.AsOfDate
		accounts = []string{r.AccountID}
	case InvestmentTradeRequest:
		f.action = "yunshu.investments.trade"
		f.key = r.IdempotencyKey
		i, err := loadInstrument(ctx, tx, r.InstrumentID)
		if err != nil {
			return f, err
		}
		var changes int64
		if err := tx.QueryRowContext(ctx, "SELECT count(*)+count(voided_at) FROM investment_trade WHERE instrument_id=?", i.InstrumentID).Scan(&changes); err != nil {
			return f, err
		}
		state = append(state, i, changes)
	default:
		return f, invalidField("request")
	}
	if _, err := validateIdempotencyKey(f.key); err != nil {
		return f, err
	}
	for _, id := range accounts {
		_, cut, err := parseBusinessDate("date", date)
		if err != nil {
			return f, err
		}
		acct, err := loadAccountSnapshot(ctx, tx, id)
		if err != nil {
			return f, err
		}
		balance, err := accountBalanceTx(ctx, tx, acct, cut)
		if err != nil {
			return f, err
		}
		state = append(state, balance)
	}
	f.summary = HashSnapshot([]any{f.target, state})
	return f, nil
}
func (a *App) IssueFinanceApproval(ctx context.Context, request any) (ConfirmationToken, error) {
	if err := a.requireStore(); err != nil {
		return ConfirmationToken{}, err
	}
	actor, err := a.resolveActor(WriteRequest{})
	if err != nil {
		return ConfirmationToken{}, err
	}
	if actor.Type != "user" || actor.Entrypoint != "cli" {
		return ConfirmationToken{}, NewError(CodePermissionDenied, false, "需要本机用户确认")
	}
	var out ConfirmationToken
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		f, err := a.reviewFinance(ctx, tx, request)
		if err != nil {
			return err
		}
		now := a.now()
		expires := now.Add(DefaultConfirmationTokenTTL)
		token := "yct_" + rand.Text()
		id := "ctok_" + model.NewRequestID()
		out = ConfirmationToken{TokenID: id, Token: token, Action: f.action, TargetID: f.target, SummaryHash: f.summary, ExpectedRevision: 1, IssuedBy: actor.ID, Entrypoint: "cli", IssuedAt: now.Format(time.RFC3339Nano), ExpiresAt: expires.Format(time.RFC3339Nano)}
		_, err = tx.ExecContext(ctx, `INSERT INTO app_confirmation_tokens(token_id,token_hash,action,target_id,expected_revision,summary_hash,issued_by,entrypoint,issued_at,expires_at,expires_at_ms) VALUES(?,?,?,?,1,?,?,'cli',?,?,?)`, id, hashSecretToken(token), f.action, f.target, f.summary, actor.ID, out.IssuedAt, out.ExpiresAt, expires.UnixMilli())
		if err != nil {
			return err
		}
		_, err = a.auditWriter.Append(ctx, tx, AuditRecord{ActorType: actor.Type, ActorID: actor.ID, Entrypoint: "cli", Action: ActionConfirmationTokenIssued, PermissionUsed: "C", ResourceRefs: []string{id, f.target}, IdempotencyKey: id, ExpectedRevision: 1, AfterHash: confirmationIssuanceHash(id, f.action, f.target, 1, f.summary), OccurredAt: out.IssuedAt})
		return err
	})
	if err != nil {
		return ConfirmationToken{}, MapError(err)
	}
	return out, nil
}
func (a *App) ApplyFinanceApproval(ctx context.Context, request any, token string, revision int) (MutationReceipt, error) {
	if err := a.requireStore(); err != nil {
		return MutationReceipt{}, err
	}
	var receipt MutationReceipt
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		f, err := a.reviewFinance(ctx, tx, request)
		if err != nil {
			return err
		}
		verified, err := verifyConfirmationTokenTx(ctx, tx, token, f.action, f.target, revision, 1, f.summary, a.now())
		if err != nil {
			return err
		}
		child := a.inTransaction(tx)
		switch r := request.(type) {
		case AccountReconcileRequest:
			result, e := child.ReconcileAccountBalance(ctx, r)
			receipt, err = result.MutationReceipt, e
		case TransferCreateRequest:
			result, e := child.CreateTransfer(ctx, r)
			receipt, err = result.MutationReceipt, e
		case InvestmentTradeRequest:
			result, e := child.RecordInvestmentTrade(ctx, r)
			receipt, err = result.MutationReceipt, e
		}
		if err != nil {
			return err
		}
		return consumeConfirmationTokenTx(ctx, tx, verified.TokenID, receipt.AuditID, a.now().Format(time.RFC3339Nano))
	})
	if err != nil {
		return MutationReceipt{}, MapError(err)
	}
	return receipt, nil
}

// JSON null or an omitted quote is unknown. The explicit number zero is valid.
func (r *QuoteRecordRequest) UnmarshalJSON(data []byte) error {
	type fields QuoteRecordRequest
	var in struct {
		fields
		PriceMinor *int64 `json:"price_minor"`
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(&in); err != nil {
		return err
	}
	if in.PriceMinor == nil {
		return invalidField("price_minor")
	}
	*r = QuoteRecordRequest(in.fields)
	r.PriceMinor = *in.PriceMinor
	return nil
}
func (r *InvestmentTradeRequest) UnmarshalJSON(data []byte) error {
	type fields InvestmentTradeRequest
	var in struct {
		fields
		AmountMinor *int64 `json:"amount_minor"`
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(&in); err != nil {
		return err
	}
	if in.AmountMinor == nil {
		return invalidField("amount_minor")
	}
	*r = InvestmentTradeRequest(in.fields)
	r.AmountMinor = *in.AmountMinor
	return nil
}
