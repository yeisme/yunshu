package model

import (
	"fmt"
	"math/big"
)

// FX error codes aligned with spec/money-and-currency.md & spec/error-and-degradation.md.
const (
	CodeAmountOverflow = "YUNSHU_AMOUNT_OVERFLOW"
)

// FXError reports deterministic FX domain validation or overflow failures.
type FXError struct {
	Code    string
	Message string
}

func (e *FXError) Error() string {
	return e.Code + ": " + e.Message
}

var currencyMinorExponents = map[string]int{
	"CNY": 2,
	"USD": 2,
	"EUR": 2,
	"GBP": 2,
	"HKD": 2,
	"SGD": 2,
	"AUD": 2,
	"CAD": 2,
	"CHF": 2,
	"JPY": 0,
	"KRW": 0,
	"KWD": 3,
	"BHD": 3,
	"OMR": 3,
}

// CurrencyExponent returns the ISO 4217 minor-unit exponent for supported
// uppercase 3-letter currency codes.
func CurrencyExponent(code string) (int, bool) {
	exp, ok := currencyMinorExponents[code]
	return exp, ok
}

func pow10Big(exp int) *big.Int {
	base := big.NewInt(10)
	return new(big.Int).Exp(base, big.NewInt(int64(exp)), nil)
}

// ConvertMinor converts sourceMinor from baseCurrency to quoteCurrency using an
// exact rational rate (rateNum / rateDen quote main units per 1 base main unit)
// with arbitrary-precision integers and round_half_away_from_zero rounding.
func ConvertMinor(sourceMinor int64, baseCurrency, quoteCurrency string, rateNum, rateDen int64) (int64, error) {
	baseExp, ok := CurrencyExponent(baseCurrency)
	if !ok {
		return 0, &FXError{
			Code:    CodeInvalidArgument,
			Message: fmt.Sprintf("不支持或格式错误的源币种 %q", baseCurrency),
		}
	}
	quoteExp, ok := CurrencyExponent(quoteCurrency)
	if !ok {
		return 0, &FXError{
			Code:    CodeInvalidArgument,
			Message: fmt.Sprintf("不支持或格式错误的目标币种 %q", quoteCurrency),
		}
	}
	if rateNum <= 0 || rateDen <= 0 {
		return 0, &FXError{
			Code:    CodeInvalidArgument,
			Message: "汇率分子和分母必须为正整数",
		}
	}
	if sourceMinor == 0 {
		return 0, nil
	}

	negative := sourceMinor < 0
	absSource := new(big.Int).Abs(big.NewInt(sourceMinor))

	num := new(big.Int).Mul(absSource, big.NewInt(rateNum))
	num.Mul(num, pow10Big(quoteExp))

	den := new(big.Int).Mul(big.NewInt(rateDen), pow10Big(baseExp))

	quo, rem := new(big.Int).QuoRem(num, den, new(big.Int))
	doubledRem := new(big.Int).Lsh(rem, 1)
	if doubledRem.Cmp(den) >= 0 {
		quo.Add(quo, big.NewInt(1))
	}
	if negative {
		quo.Neg(quo)
	}
	if !quo.IsInt64() {
		return 0, &FXError{
			Code:    CodeAmountOverflow,
			Message: fmt.Sprintf("汇率换算金额超出 int64 范围 (%s -> %s)", baseCurrency, quoteCurrency),
		}
	}
	return quo.Int64(), nil
}

// FXRateSnapshot is an immutable, human-confirmed exchange rate snapshot
// conforming to spec/money-and-currency.md §4 & §12.
type FXRateSnapshot struct {
	SnapshotID           string `json:"snapshot_id"`
	BaseCurrency         string `json:"base_currency"`
	QuoteCurrency        string `json:"quote_currency"`
	RateNum              int64  `json:"rate_num"`
	RateDen              int64  `json:"rate_den"`
	RateRef              string `json:"rate_ref"`
	RateTimestamp        string `json:"rate_timestamp"`
	RateTimestampEpochMS int64  `json:"-"`
	StaleAfterSeconds    int64  `json:"stale_after_seconds"`
	RoundingMode         string `json:"rounding_mode"`
	ConfirmedBy          string `json:"confirmed_by"`
	AuditID              string `json:"audit_id"`
	CreatedAt            string `json:"created_at"`
}

// FXConversionInput represents one monetary amount to be converted cleanly.
type FXConversionInput struct {
	Ref         string `json:"ref,omitempty"`
	AmountMinor int64  `json:"amount_minor"`
	Currency    string `json:"currency"`
}

// FXConversionItem holds either a converted integer minor amount or nil with
// diagnostic warning when a snapshot is missing or stale.
type FXConversionItem struct {
	Ref            string  `json:"ref,omitempty"`
	SourceMinor    int64   `json:"source_minor"`
	SourceCurrency string  `json:"source_currency"`
	TargetMinor    *int64  `json:"target_minor"`
	TargetCurrency string  `json:"target_currency"`
	SnapshotID     *string `json:"snapshot_id,omitempty"`
	RateRef        *string `json:"rate_ref,omitempty"`
	Warning        *string `json:"warning,omitempty"`
	Converted      bool    `json:"converted"`
}

// FXConversionReport summarizes explicit reporting-currency conversion status.
type FXConversionReport struct {
	State             string             `json:"state"` // complete|partial|error
	ReportingCurrency string             `json:"reporting_currency"`
	ConversionAsOf    string             `json:"conversion_as_of"`
	TotalMinor        *int64             `json:"total_minor"`
	ConvertedCount    int                `json:"converted_count"`
	UnconvertedCount  int                `json:"unconverted_count"`
	Items             []FXConversionItem `json:"items"`
	Refs              []string           `json:"refs"`
	Warnings          []string           `json:"warnings"`
}
