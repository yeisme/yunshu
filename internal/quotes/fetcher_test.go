package quotes

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPublicPrices(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/fund" {
			if r.URL.Query().Get("fundCode") != "110011" {
				t.Error(r.URL)
			}
			fmt.Fprint(w, `{"Data":{"LSJZList":[{"DWJZ":"1.235","FSRQ":"2026-03-01"}]}}`)
			return
		}
		symbol := strings.TrimPrefix(r.URL.Path, "/")
		cur := map[string]string{"AAPL": "USD", "0700.HK": "HKD", "510300.SS": "CNY", "000001.SZ": "CNY"}[symbol]
		fmt.Fprintf(w, `{"chart":{"result":[{"meta":{"currency":%q,"symbol":%q,"regularMarketTime":1760000000,"regularMarketPrice":1.235}}]}}`, cur, symbol)
	}))
	defer s.Close()
	f := Fetcher{Client: s.Client(), ChartURL: s.URL, FundURL: s.URL + "/fund"}
	for _, i := range []Instrument{{"510300.SH", "CN_A", "CNY"}, {"000001.SZ", "CN_A", "CNY"}, {"00700.HK", "HK", "HKD"}, {"AAPL", "US", "USD"}, {"110011", "CN_FUND", "CNY"}} {
		q, err := f.Fetch(context.Background(), i)
		if err != nil || q.PriceMinor != 124 {
			t.Fatal(i, q, err)
		}
	}
}
func TestFetchFailures(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/SLOW":
			<-r.Context().Done()
		case "/BAD":
			fmt.Fprint(w, "broken")
		default:
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	f := Fetcher{Client: s.Client(), ChartURL: s.URL, Timeout: 50 * time.Millisecond}
	for _, sym := range []string{"BAD", "SLOW", "MISSING"} {
		if _, err := f.Fetch(context.Background(), Instrument{sym, "US", "USD"}); err == nil {
			t.Fatal(sym)
		}
	}
}
