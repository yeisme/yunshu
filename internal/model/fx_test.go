package model

import (
	"errors"
	"math"
	"testing"
)

func assertFXErrorCode(t *testing.T, err error, wantCode string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error %q, got nil", wantCode)
	}
	var fxErr *FXError
	if !errors.As(err, &fxErr) || fxErr.Code != wantCode {
		t.Fatalf("expected error code %q, got %v", wantCode, err)
	}
}

func TestCurrencyExponent(t *testing.T) {
	cases := []struct {
		code string
		exp  int
		ok   bool
	}{
		{"CNY", 2, true},
		{"USD", 2, true},
		{"JPY", 0, true},
		{"KRW", 0, true},
		{"KWD", 3, true},
		{"BHD", 3, true},
		{"OMR", 3, true},
		{"usd", 0, false},
		{"", 0, false},
		{"ZZZ", 0, false},
	}
	for _, tc := range cases {
		exp, ok := CurrencyExponent(tc.code)
		if exp != tc.exp || ok != tc.ok {
			t.Fatalf("CurrencyExponent(%q) = (%d, %v), want (%d, %v)", tc.code, exp, ok, tc.exp, tc.ok)
		}
	}
}

func TestConvertMinorRFC4VectorsAndRounding(t *testing.T) {
	cases := []struct {
		name      string
		minor     int64
		base      string
		quote     string
		num, den  int64
		wantMinor int64
	}{
		// RFC-4 vector 1: 20.00 USD * 7.1234 -> 14246.8 -> 14247 (¥142.47)
		{"usd_to_cny", 2000, "USD", "CNY", 71234, 10000, 14247},
		// RFC-4 vector 2: 1000 JPY * 0.0475 -> 1000 * 475 * 100 / 10000 = 4750 (¥47.50)
		{"jpy_to_cny", 1000, "JPY", "CNY", 475, 10000, 4750},
		// Asymmetric 3 -> 2 decimals: 1.000 KWD (1000 fils) at rate 23.450 -> 2345 CNY fen
		{"kwd_to_cny", 1000, "KWD", "CNY", 23450, 1000, 2345},
		// Symmetric 2 -> 3 decimals: 10.00 USD at 0.308 KWD/USD -> 3.080 KWD (3080 fils)
		{"usd_to_kwd", 1000, "USD", "KWD", 308, 1000, 3080},
		// Asymmetric 2 -> 0 decimals: 100.00 CNY (10000 fen) at 21.05 JPY/CNY -> 2105 JPY
		{"cny_to_jpy", 10000, "CNY", "JPY", 2105, 100, 2105},
		// Exact .5 ties half_away_from_zero (positive & negative)
		{"pos_half_tie_0_5", 1, "USD", "CNY", 1, 2, 1},
		{"pos_half_tie_1_5", 3, "USD", "CNY", 1, 2, 2},
		{"neg_half_tie_0_5", -1, "USD", "CNY", 1, 2, -1},
		{"neg_half_tie_1_5", -3, "USD", "CNY", 1, 2, -2},
		// Zero stays zero
		{"zero", 0, "USD", "CNY", 71234, 10000, 0},
		// Same currency identity
		{"same_currency", 12345, "CNY", "CNY", 1, 1, 12345},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ConvertMinor(tc.minor, tc.base, tc.quote, tc.num, tc.den)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tc.wantMinor {
				t.Fatalf("ConvertMinor(%d, %s->%s, %d/%d) = %d, want %d", tc.minor, tc.base, tc.quote, tc.num, tc.den, got, tc.wantMinor)
			}
		})
	}
}

func TestConvertMinorOverflowAndValidation(t *testing.T) {
	// Near MaxInt64 times rate > 1 must overflow cleanly with YUNSHU_AMOUNT_OVERFLOW.
	_, err := ConvertMinor(math.MaxInt64, "USD", "CNY", 2, 1)
	assertFXErrorCode(t, err, CodeAmountOverflow)

	// Negative overflow too.
	_, err = ConvertMinor(math.MinInt64, "USD", "CNY", 2, 1)
	assertFXErrorCode(t, err, CodeAmountOverflow)

	// JPY -> CNY scales by 100 even when rate == 1.
	_, err = ConvertMinor(math.MaxInt64/10, "JPY", "CNY", 1, 1)
	assertFXErrorCode(t, err, CodeAmountOverflow)

	// Invalid currencies & non-positive rates.
	for _, tc := range []struct {
		name     string
		base     string
		quote    string
		num, den int64
	}{
		{"lowercase_base", "usd", "CNY", 7, 1},
		{"unknown_quote", "USD", "XXX", 7, 1},
		{"zero_num", "USD", "CNY", 0, 1},
		{"neg_den", "USD", "CNY", 7, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ConvertMinor(100, tc.base, tc.quote, tc.num, tc.den)
			assertFXErrorCode(t, err, CodeInvalidArgument)
		})
	}
}
