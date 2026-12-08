package desktop

import (
	"context"
	"yunshu/internal/app"
)

func (s *Service) ListAccountBalances(asOf string) (app.AccountBalancesPayload, error) {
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
	return Query(s, (*app.App).ListTransfers, q)
}
func (s *Service) VoidTransfer(id string, req app.WriteRequest) (app.TransferVoidResult, error) {
	return CommandOn(s, (*app.App).VoidTransfer, id, req)
}
func (s *Service) BookCharge(req app.SubscriptionBookChargeRequest) (app.SubscriptionBookChargeResult, error) {
	return Command(s, (*app.App).BookSubscriptionCharge, req)
}
func (s *Service) ListChargeLinks(id string) ([]app.SubscriptionChargeLink, error) {
	return Query(s, (*app.App).ListSubscriptionChargeLinks, id)
}
func (s *Service) PreviewLoanSchedule(req app.LoanScheduleRequest) (app.LoanScheduleResult, error) {
	if req.LiabilityID == "" {
		return s.newApp(nil).PreviewLoanSchedule(context.Background(), req)
	}
	return Query(s, (*app.App).PreviewLoanSchedule, req)
}
func (s *Service) MonthlyCenter(month string) (app.CashflowMonthlyCenter, error) {
	a, err := s.ReadApp()
	if err != nil {
		return app.CashflowMonthlyCenter{}, err
	}
	return a.CashflowMonthlyCenter(context.Background(), month)
}
