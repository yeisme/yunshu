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

// ComputeEffectiveRational derives the exact effective rate (quote main units per 1 base main
// unit) implied by a source amount and the amount actually settled:
//
//	rate = (targetMinor / 10^e_target) / (sourceMinor / 10^e_source)
//	     = targetMinor * 10^e_source / (sourceMinor * 10^e_target)
//
// The fraction is reduced by GCD with big.Int (no float64). Both amounts must be positive so the
// result satisfies the rate_num > 0 && rate_den > 0 contract; a reduced numerator or denominator
// above int64 returns CodeAmountOverflow.
func ComputeEffectiveRational(sourceMinor int64, sourceCurrency string, targetMinor int64, targetCurrency string) (rateNum, rateDen int64, err error) {
	sourceExp, ok := CurrencyExponent(sourceCurrency)
	if !ok {
		return 0, 0, &FXError{Code: CodeInvalidArgument, Message: fmt.Sprintf("不支持或格式错误的源币种 %q", sourceCurrency)}
	}
	targetExp, ok := CurrencyExponent(targetCurrency)
	if !ok {
		return 0, 0, &FXError{Code: CodeInvalidArgument, Message: fmt.Sprintf("不支持或格式错误的目标币种 %q", targetCurrency)}
	}
	if sourceMinor <= 0 || targetMinor <= 0 {
		return 0, 0, &FXError{Code: CodeInvalidArgument, Message: "有效汇率要求原始金额与结算金额均为正整数"}
	}
	num := new(big.Int).Mul(big.NewInt(targetMinor), pow10Big(sourceExp))
	den := new(big.Int).Mul(big.NewInt(sourceMinor), pow10Big(targetExp))
	g := new(big.Int).GCD(nil, nil, num, den)
	num.Quo(num, g)
	den.Quo(den, g)
	if !num.IsInt64() || !den.IsInt64() {
		return 0, 0, &FXError{Code: CodeAmountOverflow, Message: fmt.Sprintf("有效汇率超出 int64 范围 (%s -> %s)", sourceCurrency, targetCurrency)}
	}
	return num.Int64(), den.Int64(), nil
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
	// BusinessDate (YYYY-MM-DD, Asia/Shanghai) optionally pins this item to the confirmed
	// snapshot in force at the end of that day. Empty falls back to conversion_as_of.
	BusinessDate string `json:"business_date,omitempty"`
}

// FXDefaultRate is a configurable default fixed exchange rate to CNY (schema v16).
type FXDefaultRate struct {
	BaseCurrency  string `json:"base_currency"`
	QuoteCurrency string `json:"quote_currency"`
	RateNum       int64  `json:"rate_num"`
	RateDen       int64  `json:"rate_den"`
	Enabled       bool   `json:"enabled"`
	UpdatedAt     string `json:"updated_at"`
}

// FXRateRational is an exact integer ratio (RateNum / RateDen) for currency conversion.
type FXRateRational struct {
	RateNum int64 `json:"rate_num"`
	RateDen int64 `json:"rate_den"`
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
	IsDefault      bool    `json:"is_default,omitempty"`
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

// FXDateRateResult describes a per-business-date FX lookup without implicit
// inversion or triangulation (spec/money-and-currency.md §4.3).
type FXDateRateResult struct {
	Found        bool            `json:"found"`
	Stale        bool            `json:"stale"`
	IsDefault    bool            `json:"is_default,omitempty"`
	Warning      *string         `json:"warning,omitempty"`
	BusinessDate string          `json:"business_date"`
	Snapshot     *FXRateSnapshot `json:"snapshot,omitempty"`
}

// EntrySettlement is an immutable per-entry settlement record (schema v11,
// spec/money-and-currency.md §4.2). Updates only mark superseded_at / superseded_by.
type EntrySettlement struct {
	SettlementID          string  `json:"settlement_id"`
	EntryID               string  `json:"entry_id"`
	SettlementCurrency    string  `json:"settlement_currency"`
	SettlementAmountMinor int64   `json:"settlement_amount_minor"`
	SettlementMode        string  `json:"settlement_mode"` // actual_billed|fx_snapshot
	SettlementDate        string  `json:"settlement_date"`
	FXSnapshotID          *string `json:"fx_snapshot_id,omitempty"`
	EffectiveRateNum      int64   `json:"effective_rate_num"`
	EffectiveRateDen      int64   `json:"effective_rate_den"`
	RateRef               *string `json:"rate_ref,omitempty"`
	SourceRef             *string `json:"source_ref,omitempty"`
	AuditID               string  `json:"audit_id"`
	CreatedAt             string  `json:"created_at"`
	SupersededAt          *string `json:"superseded_at,omitempty"`
	SupersededBy          *string `json:"superseded_by,omitempty"`
}
