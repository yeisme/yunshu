package app

import (
	"context"
	"database/sql"
	"math/big"
	"time"

	"yunshu/internal/model"
)

type LoanScheduleRequest struct {
	LiabilityID     string `json:"liability_id,omitempty"`
	Method          string `json:"method"`
	PrincipalMinor  int64  `json:"principal_minor"`
	AnnualRateBps   *int64 `json:"annual_rate_bps"`
	TotalMonths     int    `json:"total_months"`
	PaidMonths      int    `json:"paid_months,omitempty"`
	StartDate       string `json:"start_date"`
	PrepaymentMinor int64  `json:"prepayment_minor,omitempty"`
	PrepaymentMonth int    `json:"prepayment_month,omitempty"`
	PrepaymentMode  string `json:"prepayment_mode,omitempty"`
}
type LoanScheduleRow struct {
	MonthIndex              int    `json:"month_index"`
	DueDate                 string `json:"due_date"`
	PaymentMinor            int64  `json:"payment_minor"`
	PrincipalMinor          int64  `json:"principal_minor"`
	InterestMinor           int64  `json:"interest_minor"`
	RemainingPrincipalMinor int64  `json:"remaining_principal_minor"`
	PrepaymentMinor         int64  `json:"prepayment_minor"`
	Paid                    bool   `json:"paid"`
}
type LoanScheduleResult struct {
	Schedule              []LoanScheduleRow `json:"schedule"`
	OriginalSchedule      []LoanScheduleRow `json:"original_schedule,omitempty"`
	TotalInterestMinor    int64             `json:"total_interest_minor"`
	OriginalInterestMinor int64             `json:"original_interest_minor"`
	InterestSavedMinor    int64             `json:"interest_saved_minor"`
	OriginalMonths        int               `json:"original_months"`
	ActualMonths          int               `json:"actual_months"`
}

func roundPositiveMinor(num, den *big.Int) (int64, error) {
	rounded := new(big.Int).Add(num, new(big.Int).Quo(den, big.NewInt(2)))
	return exactMinor(rounded.Quo(rounded, den))
}

func monthlyLoanInterest(principal, annualBps int64) (int64, error) {
	return roundPositiveMinor(new(big.Int).Mul(big.NewInt(principal), big.NewInt(annualBps)), big.NewInt(120000))
}

// For r = annual_bps / 120000, payment = P * r / (1 - (1+r)^-n).
// Evaluate a single integer fraction; round only the resulting minor units.
func regularLoanPayment(method string, principal, bps int64, months int) (int64, error) {
	if method != "equal_installment" || bps == 0 {
		return principal / int64(months), nil
	}
	scale := big.NewInt(120000)
	up := new(big.Int).Add(scale, big.NewInt(bps))
	power := new(big.Int).Exp(up, big.NewInt(int64(months)), nil)
	base := new(big.Int).Exp(scale, big.NewInt(int64(months)), nil)
	den := new(big.Int).Mul(scale, new(big.Int).Sub(power, base))
	num := new(big.Int).Mul(big.NewInt(principal), big.NewInt(bps))
	num.Mul(num, power)
	return roundPositiveMinor(num, den)
}

func loanRows(ctx context.Context, r LoanScheduleRequest, start time.Time, original []LoanScheduleRow) ([]LoanScheduleRow, int64, error) {
	remaining := r.PrincipalMinor
	bps := *r.AnnualRateBps
	regular, err := regularLoanPayment(r.Method, remaining, bps, r.TotalMonths)
	if err != nil {
		return nil, 0, err
	}
	var fixedFee, totalInterest int64
	if r.Method == "fixed_fee" {
		fixedFee, err = monthlyLoanInterest(remaining, bps)
		if err != nil {
			return nil, 0, err
		}
	}
	rows := make([]LoanScheduleRow, 0, r.TotalMonths)
	for month := 1; month <= r.TotalMonths; month++ {
		if err := ctx.Err(); err != nil {
			return nil, 0, err
		}
		interest := fixedFee
		if r.Method != "fixed_fee" {
			interest, err = monthlyLoanInterest(remaining, bps)
			if err != nil {
				return nil, 0, err
			}
		}
		principal := regular
		if r.Method == "equal_installment" {
			principal = max(int64(0), regular-interest)
		}
		// After a recast the exact outstanding principal cannot exceed the
		// original schedule. Prevent a rounded-down instalment from erasing
		// a small prepayment over a long term.
		if r.PrepaymentMode == "reduce_payment" && month > r.PrepaymentMonth && month <= len(original) {
			principal = max(principal, remaining-original[month-1].RemainingPrincipalMinor)
		}
		principal = min(remaining, principal)
		if month == r.TotalMonths {
			principal = remaining
		}
		remaining -= principal
		extra := int64(0)
		if month == r.PrepaymentMonth {
			extra = r.PrepaymentMinor
			if extra > remaining {
				return nil, 0, invalidField("prepayment_minor")
			}
			principal += extra
			remaining -= extra
			if remaining > 0 && r.PrepaymentMode == "reduce_payment" {
				regular, err = regularLoanPayment(r.Method, remaining, bps, r.TotalMonths-month)
				if err != nil {
					return nil, 0, err
				}
				// Assume future flat fees are reduced proportionately on a recast.
				if r.Method == "fixed_fee" {
					fixedFee, err = roundPositiveMinor(new(big.Int).Mul(big.NewInt(fixedFee), big.NewInt(remaining)), big.NewInt(remaining+extra))
					if err != nil {
						return nil, 0, err
					}
				}
			}
		}
		payment, err := checkedAddInt64(principal, interest)
		if err != nil {
			return nil, 0, err
		}
		totalInterest, err = checkedAddInt64(totalInterest, interest)
		if err != nil {
			return nil, 0, err
		}
		rows = append(rows, LoanScheduleRow{MonthIndex: month, DueDate: shiftBillingMonth(start, month).Format(time.DateOnly), PaymentMinor: payment, PrincipalMinor: principal, InterestMinor: interest, RemainingPrincipalMinor: remaining, PrepaymentMinor: extra, Paid: month <= r.PaidMonths})
		if remaining == 0 {
			break
		}
	}
	if r.PrepaymentMonth > len(rows) {
		return nil, 0, invalidField("prepayment_month")
	}
	return rows, totalInterest, nil
}

func (a *App) PreviewLoanSchedule(ctx context.Context, r LoanScheduleRequest) (LoanScheduleResult, error) {
	var out LoanScheduleResult
	if r.LiabilityID != "" {
		if err := a.requireStore(); err != nil {
			return out, err
		}
		err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
			var principal, rate *int64
			var months *int
			err := tx.QueryRowContext(ctx, `SELECT COALESCE(principal_minor,json_extract(repayment,'$.original_minor')),annual_rate_bps,
 COALESCE(json_extract(repayment,'$.term_months'),json_extract(repayment,'$.total_months')) FROM liabilities WHERE liability_id=?`, r.LiabilityID).Scan(&principal, &rate, &months)
			if err != nil {
				return err
			}
			if r.PrincipalMinor == 0 && principal != nil {
				r.PrincipalMinor = *principal
			}
			if r.AnnualRateBps == nil {
				r.AnnualRateBps = rate
			}
			if r.TotalMonths == 0 && months != nil {
				r.TotalMonths = *months
			}
			return nil
		})
		if err != nil {
			return out, MapError(err)
		}
	}
	switch r.Method {
	case "equal_installment", "equal_principal", "fixed_fee":
	default:
		return out, invalidField("method")
	}
	if r.PrincipalMinor <= 0 {
		return out, invalidField("principal_minor")
	}
	if r.AnnualRateBps == nil || *r.AnnualRateBps < 0 {
		return out, invalidField("annual_rate_bps")
	}
	if r.TotalMonths < 1 || r.TotalMonths > 600 {
		return out, invalidField("total_months")
	}
	if r.PaidMonths < 0 || r.PaidMonths > r.TotalMonths {
		return out, invalidField("paid_months")
	}
	start, err := time.ParseInLocation(time.DateOnly, r.StartDate, model.Shanghai)
	if err != nil {
		return out, invalidField("start_date")
	}
	if r.PrepaymentMinor < 0 {
		return out, invalidField("prepayment_minor")
	}
	if r.PrepaymentMinor > 0 {
		if r.PrepaymentMode == "shorten_term" {
			r.PrepaymentMode = "reduce_term"
		}
		if r.PrepaymentMode != "reduce_term" && r.PrepaymentMode != "reduce_payment" {
			return out, invalidField("prepayment_mode")
		}
		if r.PrepaymentMonth <= r.PaidMonths || r.PrepaymentMonth >= r.TotalMonths {
			return out, invalidField("prepayment_month")
		}
	} else {
		// Prepayment is disabled when prepayment_minor == 0; ignore UI default mode/month.
		r.PrepaymentMode = ""
		r.PrepaymentMonth = 0
	}
	baseline := r
	baseline.PrepaymentMinor = 0
	baseline.PrepaymentMonth = 0
	baseline.PrepaymentMode = ""
	rows, total, err := loanRows(ctx, baseline, start, nil)
	if err != nil {
		return out, err
	}
	out = LoanScheduleResult{Schedule: rows, OriginalMonths: len(rows), ActualMonths: len(rows), OriginalInterestMinor: total, TotalInterestMinor: total}
	if r.PrepaymentMinor > 0 {
		out.OriginalSchedule = rows
		out.Schedule, out.TotalInterestMinor, err = loanRows(ctx, r, start, rows)
		if err != nil {
			return LoanScheduleResult{}, err
		}
		out.ActualMonths = len(out.Schedule)
		out.InterestSavedMinor = total - out.TotalInterestMinor
	}
	return out, nil
}
