package app_test

import (
	"context"
	"math"
	"testing"
	"yunshu/internal/app"
	"yunshu/internal/planning"
)

func TestLoanScheduleConservationAndPrepayment(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()
	for _, method := range []string{"equal_installment", "equal_principal", "fixed_fee"} {
		t.Run(method, func(t *testing.T) {
			r := app.LoanScheduleRequest{Method: method, PrincipalMinor: 1000003, AnnualRateBps: int64p(600), TotalMonths: 36, StartDate: "2026-01-31", PaidMonths: 2}
			base, err := a.PreviewLoanSchedule(ctx, r)
			if err != nil {
				t.Fatal(err)
			}
			if len(base.Schedule) != 36 || base.Schedule[0].DueDate != "2026-02-28" || base.Schedule[1].DueDate != "2026-03-31" || !base.Schedule[1].Paid || base.Schedule[2].Paid {
				t.Fatal(base)
			}
			if base.Schedule[0].InterestMinor != 5000 {
				t.Fatal(base.Schedule[0])
			}
			for _, mode := range []string{"", "reduce_term", "reduce_payment"} {
				if mode != "" {
					r.PrepaymentMode = mode
					r.PrepaymentMonth = 6
					r.PrepaymentMinor = 200000
				}
				got, err := a.PreviewLoanSchedule(ctx, r)
				if err != nil {
					t.Fatal(err)
				}
				var principal, interest int64
				for _, row := range got.Schedule {
					principal += row.PrincipalMinor
					interest += row.InterestMinor
					if row.PaymentMinor != row.InterestMinor+row.PrincipalMinor || row.RemainingPrincipalMinor != r.PrincipalMinor-principal {
						t.Fatal(row)
					}
				}
				if principal != r.PrincipalMinor || interest != got.TotalInterestMinor || got.InterestSavedMinor != base.TotalInterestMinor-interest {
					t.Fatal(got)
				}
				if mode != "" && (got.InterestSavedMinor <= 0 || len(got.OriginalSchedule) != 36) {
					t.Fatal(got)
				}
				if mode == "reduce_term" && got.ActualMonths >= 36 {
					t.Fatal(got.ActualMonths)
				}
				if mode == "reduce_payment" && (got.ActualMonths != 36 || got.Schedule[6].PaymentMinor >= base.Schedule[6].PaymentMinor) {
					t.Fatal(got)
				}
			}
		})
	}
}
func TestLoanScheduleZeroLargeAndInvalid(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()
	r := app.LoanScheduleRequest{Method: "equal_installment", PrincipalMinor: math.MaxInt64, AnnualRateBps: int64p(0), TotalMonths: 600, StartDate: "2026-01-01"}
	got, err := a.PreviewLoanSchedule(ctx, r)
	if err != nil || got.TotalInterestMinor != 0 || len(got.Schedule) != 600 || got.Schedule[599].RemainingPrincipalMinor != 0 {
		t.Fatal(err, got)
	}
	for _, f := range []func(*app.LoanScheduleRequest){func(r *app.LoanScheduleRequest) { r.PrincipalMinor = 0 }, func(r *app.LoanScheduleRequest) { r.TotalMonths = 0 }, func(r *app.LoanScheduleRequest) { r.TotalMonths = 601 }, func(r *app.LoanScheduleRequest) { r.AnnualRateBps = nil }} {
		bad := r
		f(&bad)
		if _, err := a.PreviewLoanSchedule(ctx, bad); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatal(err)
		}
	}
	r.AnnualRateBps = int64p(math.MaxInt64)
	if _, err := a.PreviewLoanSchedule(ctx, r); app.ErrorCode(err) != "YUNSHU_AMOUNT_OVERFLOW" {
		t.Fatal(err)
	}
}
func TestLoanScheduleLiabilityDefaults(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()
	debt, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{IdempotencyKey: "mortgage", Name: "mortgage", Type: "mortgage", PrincipalMinor: int64p(120000), AnnualRateBps: int64p(600), Installment: &planning.Installment{What: "home", TermMonths: 12}})
	if err != nil {
		t.Fatal(err)
	}
	n := countQuery(t, s, "SELECT count(*) FROM audit_events")
	got, err := a.PreviewLoanSchedule(ctx, app.LoanScheduleRequest{LiabilityID: debt.Liability.LiabilityID, Method: "equal_principal", StartDate: "2026-01-01"})
	if err != nil || len(got.Schedule) != 12 || got.Schedule[0].PrincipalMinor != 10000 || got.Schedule[0].InterestMinor != 600 {
		t.Fatal(got, err)
	}
	if countQuery(t, s, "SELECT count(*) FROM audit_events") != n {
		t.Fatal("preview wrote an audit")
	}
}

func TestLoanSchedulePrepaymentDisabledAndValidation(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	baseReq := app.LoanScheduleRequest{
		Method:         "equal_installment",
		PrincipalMinor: 100_000_000, // ¥1,000,000
		AnnualRateBps:  int64p(345), // 3.45%
		TotalMonths:    360,
		StartDate:      "2026-11-30",
	}
	pureBase, err := a.PreviewLoanSchedule(ctx, baseReq)
	if err != nil {
		t.Fatalf("pure baseline failed: %v", err)
	}
	if len(pureBase.Schedule) != 360 || pureBase.OriginalMonths != 360 || pureBase.ActualMonths != 360 {
		t.Fatalf("unexpected pure baseline lengths: %+v", pureBase)
	}

	// 1. prepayment_minor == 0 gracefully ignores prepayment_mode & prepayment_month and computes full standard schedule.
	for _, tc := range []struct {
		name  string
		mode  string
		month int
	}{
		{"shorten_term_no_month", "shorten_term", 0},
		{"shorten_term_with_month", "shorten_term", 24},
		{"reduce_payment_with_month", "reduce_payment", 24},
		{"unknown_mode_ignored_when_zero", "any_ui_default", 999},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := baseReq
			req.PrepaymentMinor = 0
			req.PrepaymentMode = tc.mode
			req.PrepaymentMonth = tc.month
			got, err := a.PreviewLoanSchedule(ctx, req)
			if err != nil {
				t.Fatalf("expected prepayment_minor=0 (%s) to succeed, got %v", tc.name, err)
			}
			if len(got.Schedule) != 360 || got.OriginalMonths != 360 || got.ActualMonths != 360 {
				t.Fatalf("unexpected schedule lengths: len=%d orig=%d actual=%d", len(got.Schedule), got.OriginalMonths, got.ActualMonths)
			}
			if got.InterestSavedMinor != 0 || got.TotalInterestMinor != pureBase.TotalInterestMinor || len(got.OriginalSchedule) != 0 {
				t.Fatalf("expected identical baseline schedule when prepayment disabled: got interest=%d saved=%d origLen=%d",
					got.TotalInterestMinor, got.InterestSavedMinor, len(got.OriginalSchedule))
			}
		})
	}

	// 2. prepayment_minor < 0 is still rejected with YUNSHU_INVALID_ARGUMENT.
	negReq := baseReq
	negReq.PrepaymentMinor = -100
	negReq.PrepaymentMode = "shorten_term"
	negReq.PrepaymentMonth = 24
	if _, err := a.PreviewLoanSchedule(ctx, negReq); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument for negative prepayment_minor, got %v", err)
	}

	// 3. prepayment_minor > 0 rejects invalid/empty prepayment_mode, while accepting shorten_term as reduce_term alias.
	for _, badMode := range []string{"", "bogus_mode"} {
		badReq := baseReq
		badReq.PrepaymentMinor = 10_000_000
		badReq.PrepaymentMonth = 24
		badReq.PrepaymentMode = badMode
		if _, err := a.PreviewLoanSchedule(ctx, badReq); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("expected invalid argument for prepayment_mode=%q with positive prepayment, got %v", badMode, err)
		}
	}

	shortenReq := baseReq
	shortenReq.PrepaymentMinor = 10_000_000
	shortenReq.PrepaymentMonth = 24
	shortenReq.PrepaymentMode = "shorten_term"
	shortenRes, err := a.PreviewLoanSchedule(ctx, shortenReq)
	if err != nil {
		t.Fatalf("shorten_term with positive prepayment failed: %v", err)
	}
	reduceReq := shortenReq
	reduceReq.PrepaymentMode = "reduce_term"
	reduceRes, err := a.PreviewLoanSchedule(ctx, reduceReq)
	if err != nil {
		t.Fatalf("reduce_term with positive prepayment failed: %v", err)
	}
	if shortenRes.ActualMonths != reduceRes.ActualMonths || shortenRes.TotalInterestMinor != reduceRes.TotalInterestMinor || shortenRes.InterestSavedMinor <= 0 {
		t.Fatalf("shorten_term mismatch vs reduce_term: shorten=(%d,%d,%d) reduce=(%d,%d,%d)",
			shortenRes.ActualMonths, shortenRes.TotalInterestMinor, shortenRes.InterestSavedMinor,
			reduceRes.ActualMonths, reduceRes.TotalInterestMinor, reduceRes.InterestSavedMinor)
	}
}
