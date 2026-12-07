package desktop

import (
	"context"
	"yunshu/internal/app"
)

func (s *Service) ListAccountBalances(asOf string) (app.AccountBalancesPayload, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.AccountBalancesPayload{AsOf: asOf, Currency: "CNY", Items: []app.AccountBalanceItem{}, Warnings: []string{}}, nil
	}
	return Query(s, (*app.App).ListAccountBalances, asOf)
}
func (s *Service) ReconcileBalance(req app.AccountReconcileRequest) (app.AccountReconcileResult, error) {
	return Command(s, (*app.App).ReconcileAccountBalance, req)
}
func (s *Service) CreateUnifiedAccount(req app.UnifiedAccountCreateRequest) (app.UnifiedAccountCreateResult, error) {
	return Command(s, (*app.App).CreateUnifiedAccount, req)
}
func (s *Service) CreateTransfer(req app.TransferCreateRequest) (app.TransferCreateResult, error) {
	return Command(s, (*app.App).CreateTransfer, req)
}
func (s *Service) ListTransfers(q app.TransferListQuery) (app.TransferListPayload, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.TransferListPayload{Items: []app.TransferItem{}}, nil
	}
	return Query(s, (*app.App).ListTransfers, q)
}
func (s *Service) VoidTransfer(id string, req app.WriteRequest) (app.TransferVoidResult, error) {
	return CommandOn(s, (*app.App).VoidTransfer, id, req)
}
func (s *Service) BookCharge(req app.SubscriptionBookChargeRequest) (app.SubscriptionBookChargeResult, error) {
	return Command(s, (*app.App).BookSubscriptionCharge, req)
}
func (s *Service) ListChargeLinks(id string) ([]app.SubscriptionChargeLink, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []app.SubscriptionChargeLink{}, nil
	}
	return Query(s, (*app.App).ListSubscriptionChargeLinks, id)
}
func (s *Service) PreviewLoanSchedule(req app.LoanScheduleRequest) (app.LoanScheduleResult, error) {
	if req.LiabilityID == "" {
		return s.newApp(nil).PreviewLoanSchedule(context.Background(), req)
	}
	if s.rt.Dataset() == DatasetDemo {
		if req.PrincipalMinor > 0 && req.AnnualRateBps != nil && req.TotalMonths > 0 {
			req.LiabilityID = ""
			return s.newApp(nil).PreviewLoanSchedule(context.Background(), req)
		}
		return app.LoanScheduleResult{}, app.NewError(app.CodeNotFound, false, "演示数据中没有此负债")
	}
	return Query(s, (*app.App).PreviewLoanSchedule, req)
}
func (s *Service) MonthlyCenter(month string) (app.CashflowMonthlyCenter, error) {
	a, err := s.ledgerPageApp()
	if err != nil {
		return app.CashflowMonthlyCenter{}, err
	}
	return a.CashflowMonthlyCenter(context.Background(), month)
}
