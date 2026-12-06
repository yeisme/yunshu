package desktop

import (
	"context"
	"yunshu/internal/app"
)

func (s *Service) Portfolio(asOf string) (app.InvestmentPortfolioView, error) {
	a, err := s.ledgerPageApp()
	if err != nil {
		var zero app.InvestmentPortfolioView
		return zero, err
	}
	return a.InvestmentPortfolio(context.Background(), asOf)
}
func (s *Service) CreateInstrument(req app.InstrumentCreateRequest) (app.InstrumentSnapshot, error) {
	return Command(s, (*app.App).CreateInstrument, req)
}
func (s *Service) RecordTrade(req app.InvestmentTradeRequest) (app.InvestmentTradeResult, error) {
	return Command(s, (*app.App).RecordInvestmentTrade, req)
}
func (s *Service) ListTrades(instrumentID string, limit int) ([]app.InvestmentTradeRow, error) {
	a, err := s.ledgerPageApp()
	if err != nil {
		var zero []app.InvestmentTradeRow
		return zero, err
	}
	return a.ListInvestmentTrades(context.Background(), instrumentID, limit)
}
func (s *Service) VoidTrade(tradeID string, req app.WriteRequest) (app.InvestmentTradeResult, error) {
	return CommandOn(s, (*app.App).VoidInvestmentTrade, tradeID, req)
}
func (s *Service) RecordManualQuote(req app.QuoteRecordRequest) (app.QuoteSnapshotRow, error) {
	return Command(s, (*app.App).RecordManualQuote, req)
}
func (s *Service) RefreshQuotes(instrumentIDs []string) (app.QuoteRefreshResult, error) {
	a, err := s.WriteApp()
	if err != nil {
		var zero app.QuoteRefreshResult
		return zero, err
	}
	return a.RefreshInvestmentQuotesWithProxy(context.Background(), instrumentIDs, s.resolveSyncHubDir())
}
func (s *Service) ParseText(req app.NLPParseRequest) (app.NLPParseResult, error) {
	a, err := s.ledgerPageApp()
	if err != nil {
		var zero app.NLPParseResult
		return zero, err
	}
	return a.ParseQuickEntryText(context.Background(), req)
}
func (s *Service) GetAIConfig() (app.AIConfigView, error) {
	a, err := s.ledgerPageApp()
	if err != nil {
		var zero app.AIConfigView
		return zero, err
	}
	return a.GetAIConfig(context.Background())
}
func (s *Service) SaveAIConfig(req app.AIConfigSaveRequest) (app.AIConfigView, error) {
	return Command(s, (*app.App).SaveAIConfig, req)
}
func (s *Service) SaveEntrySplits(entryID string, req app.EntrySplitsSaveRequest) (app.EntrySplitsSaveResult, error) {
	return CommandOn(s, (*app.App).SaveEntrySplits, entryID, req)
}
func (s *Service) ListEntrySplits(entryID string) ([]app.EntrySplitRow, error) {
	a, err := s.ledgerPageApp()
	if err != nil {
		var zero []app.EntrySplitRow
		return zero, err
	}
	return a.ListEntrySplits(context.Background(), entryID)
}
func (s *Service) ListTags(includeArchived bool) ([]app.TagItem, error) {
	a, err := s.ledgerPageApp()
	if err != nil {
		var zero []app.TagItem
		return zero, err
	}
	return a.ListTags(context.Background(), includeArchived)
}
func (s *Service) UpsertTag(req app.TagUpsertRequest) (app.TagItem, error) {
	return Command(s, (*app.App).UpsertTag, req)
}
func (s *Service) SetEntryTags(entryID string, tagIDs []string, idempotencyKey string) ([]app.TagBrief, error) {
	a, err := s.WriteApp()
	if err != nil {
		var zero []app.TagBrief
		return zero, err
	}
	return a.SetEntryTags(context.Background(), entryID, tagIDs, idempotencyKey)
}
