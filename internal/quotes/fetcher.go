// Package quotes retrieves public prices only on an explicit Fetch call.
package quotes

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"regexp"
	"strings"
	"time"
)

type Instrument struct{ Symbol, Market, Currency string }
type Quote struct {
	PriceMinor int64
	AsOf       time.Time
}
type Fetcher struct {
	Client            *http.Client
	ChartURL, FundURL string
	Timeout           time.Duration
}

var cnCode = regexp.MustCompile("^[0-9]{6}$")
var hkCode = regexp.MustCompile("^[0-9]{1,5}$")
var usCode = regexp.MustCompile("^[A-Z][A-Z0-9.-]{0,14}$")
var pricePattern = regexp.MustCompile("^[0-9]+([.][0-9]+)?$")

func minor(raw string) (int64, error) {
	if len(raw) > 48 || !pricePattern.MatchString(raw) {
		return 0, fmt.Errorf("invalid price")
	}
	r, _ := new(big.Rat).SetString(raw)
	r.Mul(r, big.NewRat(100, 1)).Add(r, big.NewRat(1, 2))
	n := new(big.Int).Quo(r.Num(), r.Denom())
	if !n.IsInt64() {
		return 0, fmt.Errorf("price overflow")
	}
	return n.Int64(), nil
}
func (f Fetcher) Fetch(ctx context.Context, i Instrument) (Quote, error) {
	chart, fund := f.ChartURL, f.FundURL
	if chart == "" {
		chart = "https://query1.finance.yahoo.com/v8/finance/chart"
	}
	if fund == "" {
		fund = "https://api.fund.eastmoney.com/f10/lsjz"
	}
	symbol := strings.ToUpper(strings.TrimSpace(i.Symbol))
	currency := map[string]string{"US": "USD", "CN_A": "CNY", "HK": "HKD", "CN_FUND": "CNY"}[i.Market]
	if currency == "" || currency != i.Currency {
		return Quote{}, fmt.Errorf("unsupported quote market or currency")
	}
	var endpoint string
	switch i.Market {
	case "CN_A":
		code, suffix, _ := strings.Cut(symbol, ".")
		if !cnCode.MatchString(code) || (suffix != "SH" && suffix != "SZ") {
			return Quote{}, fmt.Errorf("invalid mainland ticker")
		}
		if suffix == "SH" {
			suffix = "SS"
		}
		symbol = code + "." + suffix
	case "HK":
		code := strings.TrimSuffix(symbol, ".HK")
		if !hkCode.MatchString(code) {
			return Quote{}, fmt.Errorf("invalid HK ticker")
		}
		code = strings.TrimLeft(code, "0")
		if code == "" {
			return Quote{}, fmt.Errorf("invalid HK ticker")
		}
		symbol = strings.Repeat("0", max(0, 4-len(code))) + code + ".HK"
	case "US":
		if !usCode.MatchString(symbol) {
			return Quote{}, fmt.Errorf("invalid US ticker")
		}
	case "CN_FUND":
		if !cnCode.MatchString(symbol) {
			return Quote{}, fmt.Errorf("invalid fund code")
		}
		endpoint = fund + "?fundCode=" + symbol + "&pageIndex=1&pageSize=1"
	}
	if endpoint == "" {
		endpoint = strings.TrimRight(chart, "/") + "/" + symbol + "?interval=1d&range=1d"
	}
	timeout := f.Timeout
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", endpoint, nil)
	if err != nil {
		return Quote{}, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Yunshu)")
	if i.Market == "CN_FUND" {
		req.Header.Set("Referer", "https://fundf10.eastmoney.com/")
	}
	c := f.Client
	if c == nil {
		c = http.DefaultClient
	}
	resp, err := c.Do(req)
	if err != nil {
		return Quote{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return Quote{}, fmt.Errorf("quote HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return Quote{}, err
	}
	var q Quote
	var price string
	if i.Market == "CN_FUND" {
		var doc struct {
			Data struct{ LSJZList []struct{ DWJZ, FSRQ string } }
		}
		if err = json.Unmarshal(data, &doc); err != nil || len(doc.Data.LSJZList) == 0 {
			return q, fmt.Errorf("missing fund NAV")
		}
		nav := doc.Data.LSJZList[0]
		price = nav.DWJZ
		q.AsOf, err = time.Parse(time.DateOnly, nav.FSRQ)
		if err != nil {
			return q, err
		}
	} else {
		var doc struct {
			Chart struct {
				Result []struct {
					Meta json.RawMessage
				}
			}
		}
		if err = json.Unmarshal(data, &doc); err != nil || len(doc.Chart.Result) != 1 {
			return q, fmt.Errorf("missing chart result")
		}
		raw := doc.Chart.Result[0].Meta
		var meta struct {
			Currency, Symbol  string
			RegularMarketTime int64
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &meta); err != nil {
			return q, err
		}
		if meta.Currency != currency || !strings.EqualFold(meta.Symbol, symbol) || meta.RegularMarketTime <= 0 {
			return q, fmt.Errorf("invalid chart metadata")
		}
		if err := json.Unmarshal(raw, &fields); err != nil {
			return q, err
		}
		// Convert the provider's original decimal token directly to minor units.
		price = string(fields["regularMarketPrice"])
		q.AsOf = time.Unix(meta.RegularMarketTime, 0).UTC()
	}
	q.PriceMinor, err = minor(price)
	return q, err
}
