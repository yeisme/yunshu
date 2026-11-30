package desktop

import (
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

func strPtrDesktop(s string) *string { return &s }

func demoReimbursementClaims(asOf time.Time) []app.ReimbursementClaimSnapshot {
	sh := asOf.In(model.Shanghai)
	d1 := sh.AddDate(0, 0, -6).Format(time.DateOnly)
	d2 := sh.AddDate(0, 0, -2).Format(time.DateOnly)
	ts1 := sh.AddDate(0, 0, -6).Format(time.RFC3339)
	ts2 := sh.AddDate(0, 0, -2).Format(time.RFC3339)
	return []app.ReimbursementClaimSnapshot{
		{
			ClaimID:        "rc_demo_travel",
			Title:          "北京差旅高铁与住宿",
			Counterparty:   strPtrDesktop("云舒科技"),
			Currency:       "CNY",
			Status:         "partially_settled",
			SubmittedOn:    &d1,
			Revision:       3,
			CreatedAt:      ts1,
			UpdatedAt:      ts2,
			ClaimedMinor:   175300,
			SettledMinor:   120000,
			RemainingMinor: 55300,
			Items: []app.ReimbursementClaimItemSnapshot{
				{
					ClaimID:           "rc_demo_travel",
					EntryID:           "led_demo_hotel",
					ClaimedMinor:      120000,
					AddedAt:           ts1,
					AuditID:           "aud_demo_reimb_1",
					EntryCurrency:     "CNY",
					EntryMerchant:     strPtrDesktop("全季酒店"),
					EntryBusinessDate: d1,
				},
				{
					ClaimID:           "rc_demo_travel",
					EntryID:           "led_demo_train",
					ClaimedMinor:      55300,
					AddedAt:           ts1,
					AuditID:           "aud_demo_reimb_2",
					EntryCurrency:     "CNY",
					EntryMerchant:     strPtrDesktop("铁路12306"),
					EntryBusinessDate: d1,
				},
			},
			Settlements: []app.ReimbursementSettlementSnapshot{
				{
					SettlementID:   "rs_demo_1",
					ClaimID:        "rc_demo_travel",
					EntryID:        "led_demo_reimb_in",
					SettledMinor:   120000,
					SettledOn:      d2,
					AuditID:        "aud_demo_reimb_3",
					CreatedAt:      ts2,
					EntryDirection: "income",
					EntryCurrency:  "CNY",
				},
			},
		},
		{
			ClaimID:        "rc_demo_office",
			Title:          "客户招待与办公耗材",
			Counterparty:   strPtrDesktop("云舒科技"),
			Currency:       "CNY",
			Status:         "draft",
			Revision:       1,
			CreatedAt:      ts2,
			UpdatedAt:      ts2,
			ClaimedMinor:   32800,
			SettledMinor:   0,
			RemainingMinor: 32800,
			Items: []app.ReimbursementClaimItemSnapshot{
				{
					ClaimID:           "rc_demo_office",
					EntryID:           "led_demo_coffee",
					ClaimedMinor:      32800,
					AddedAt:           ts2,
					AuditID:           "aud_demo_reimb_4",
					EntryCurrency:     "CNY",
					EntryMerchant:     strPtrDesktop("星巴克"),
					EntryBusinessDate: d2,
				},
			},
			Settlements: []app.ReimbursementSettlementSnapshot{},
		},
	}
}

func filterDemoClaims(claims []app.ReimbursementClaimSnapshot, q app.ListReimbursementClaimsQuery) app.ListReimbursementClaimsPayload {
	status := strings.TrimSpace(q.Status)
	if status == "" {
		status = "all"
	}
	currency := strings.ToUpper(strings.TrimSpace(q.Currency))
	if currency == "" {
		currency = "CNY"
	}
	out := app.ListReimbursementClaimsPayload{
		Items:    []app.ReimbursementClaimSnapshot{},
		Currency: currency,
	}
	for _, c := range claims {
		if c.Currency == currency && (c.Status == "submitted" || c.Status == "partially_settled") {
			out.InTransitReceivableMinor += c.RemainingMinor
		}
		if status == "in_transit" && c.Status != "submitted" && c.Status != "partially_settled" {
			continue
		}
		if status != "all" && status != "in_transit" && c.Status != status {
			continue
		}
		if q.Currency != "" && c.Currency != currency {
			continue
		}
		out.Items = append(out.Items, c)
		out.Total++
	}
	return out
}

// ListReimbursementClaims lists persisted claims (or deterministic demo claims in demo mode).
func (s *Service) ListReimbursementClaims(q app.ListReimbursementClaimsQuery) (app.ListReimbursementClaimsPayload, error) {
	if s.rt.Dataset() == DatasetDemo {
		return filterDemoClaims(demoReimbursementClaims(s.now()), q), nil
	}
	return Query(s, (*app.App).ListReimbursementClaims, q)
}

// GetReimbursementClaim loads one claim (demo or real mode).
func (s *Service) GetReimbursementClaim(claimID string) (app.ReimbursementClaimSnapshot, error) {
	if s.rt.Dataset() == DatasetDemo {
		for _, c := range demoReimbursementClaims(s.now()) {
			if c.ClaimID == strings.TrimSpace(claimID) {
				return c, nil
			}
		}
		return app.ReimbursementClaimSnapshot{}, app.NewError(app.CodeNotFound, false, "找不到演示报销单")
	}
	return Query(s, (*app.App).GetReimbursementClaim, claimID)
}

// ReimbursementBasisSummary computes agg-v1 or agg-net-reimb-v1 summary (demo or real mode).
func (s *Service) ReimbursementBasisSummary(q app.ReimbursementBasisQuery) (model.Envelope[app.ReimbursementBasisResult], error) {
	if s.rt.Dataset() == DatasetDemo {
		now := s.now().In(model.Shanghai)
		period := strings.TrimSpace(q.Period)
		if period == "" {
			period = now.Format("2006-01")
		}
		basis := strings.TrimSpace(q.Basis)
		if basis == "" {
			basis = "gross"
		}
		formula := app.FormulaAggV1
		if basis == "net_of_reimbursement" {
			formula = app.FormulaAggNetReimbV
		}
		grossExp := int64(825600)
		reimb := int64(208100)
		netExp := grossExp
		if basis == "net_of_reimbursement" {
			netExp = grossExp - reimb
		}
		grossInc := int64(1970000)
		settledExcluded := int64(120000)
		netInc := grossInc
		if basis == "net_of_reimbursement" {
			netInc = grossInc - settledExcluded
		}
		inTransit := int64(55300)
		res := app.ReimbursementBasisResult{
			Period:                     period,
			Basis:                      basis,
			Currency:                   "CNY",
			GrossSpendMinor:            &grossExp,
			ReimbursableMinor:          &reimb,
			NetPersonalSpendMinor:      &netExp,
			GrossIncomeMinor:           &grossInc,
			SettledIncomeExcludedMinor: &settledExcluded,
			NetPersonalIncomeMinor:     &netInc,
			InTransitReceivableMinor:   &inTransit,
			ActiveClaimCount:           2,
			SettledClaimCount:          0,
			RefluxedClaimCount:         0,
			ConfirmedExpenseCount:      12,
		}
		return model.Envelope[app.ReimbursementBasisResult]{
			RequestID: model.NewRequestID(),
			State:     model.StateComplete,
			Data:      &res,
			AsOf:      now.Format(time.RFC3339),
			Timezone:  model.Shanghai.String(),
			DataScope: "reimbursement; dataset=demo; basis=" + basis,
			Coverage:  model.Coverage{CoveredDays: 24, MissingRanges: []model.DateRange{}, Sources: []model.CoverageSource{}},
			Formula:   formula,
			Refs:      []string{"rc_demo_travel", "rc_demo_office"},
			Warnings:  []string{},
		}, nil
	}
	res, err := Query(s, (*app.App).ComputeReimbursementBasis, q)
	if err != nil {
		return ledger.ReadError[app.ReimbursementBasisResult](s.now().In(model.Shanghai), "reimbursement; dataset=real", app.FormulaAggNetReimbV, err), nil
	}
	return res, nil
}

// CreateReimbursementClaim delegates draft claim creation to internal/app.
func (s *Service) CreateReimbursementClaim(req app.ReimbursementClaimCreateRequest) (app.ReimbursementWriteResult, error) {
	return Command(s, (*app.App).CreateReimbursementClaim, req)
}

// AddReimbursementItem delegates claim item attachment to internal/app.
func (s *Service) AddReimbursementItem(claimID string, req app.ReimbursementItemAddRequest) (app.ReimbursementWriteResult, error) {
	return CommandOn(s, (*app.App).AddReimbursementItem, claimID, req)
}

// RemoveReimbursementItem delegates tombstone removal of a claim item to internal/app.
func (s *Service) RemoveReimbursementItem(claimID string, req app.ReimbursementItemRemoveRequest) (app.ReimbursementWriteResult, error) {
	return CommandOn(s, (*app.App).RemoveReimbursementItem, claimID, req)
}

// TransitionReimbursementClaim delegates claim status transition to internal/app.
func (s *Service) TransitionReimbursementClaim(claimID string, req app.ReimbursementTransitionRequest) (app.ReimbursementWriteResult, error) {
	return CommandOn(s, (*app.App).TransitionReimbursementClaim, claimID, req)
}

// RecordReimbursementSettlement delegates immutable settlement recording to internal/app.
func (s *Service) RecordReimbursementSettlement(claimID string, req app.ReimbursementSettlementRequest) (app.ReimbursementWriteResult, error) {
	return CommandOn(s, (*app.App).RecordReimbursementSettlement, claimID, req)
}
