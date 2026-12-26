package desktop

import (
	"context"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// SearchFast executes single-roundtrip O(log N) FTS5 + SQL filtered search across the active dataset.
func (s *Service) SearchFast(req app.FastSearchRequest) (app.FastSearchResult, error) {
	a, err := s.ReadApp()
	if err != nil {
		return app.FastSearchResult{}, err
	}
	return a.SearchFast(context.Background(), req)
}

// CalendarMonth aggregates one calendar month's daily confirmed totals and counts via SQL GROUP BY.
func (s *Service) CalendarMonth(month string) (app.CalendarMonthSummary, error) {
	a, err := s.ReadApp()
	if err != nil {
		return app.CalendarMonthSummary{}, err
	}
	return a.CalendarMonth(context.Background(), month)
}

// MonthReview reads a calendar, statement and category breakdown from one snapshot.
func (s *Service) MonthReview(month string) (model.MonthReview, error) {
	a, err := s.ReadApp()
	if err != nil {
		return model.MonthReview{}, err
	}
	return a.MonthReview(context.Background(), month)
}

// CategoriesMonthlySummaryFast aggregates one month's per-category totals via SQL GROUP BY.
func (s *Service) CategoriesMonthlySummaryFast(month string) (app.CategoryMonthlyFastSummary, error) {
	a, err := s.ReadApp()
	if err != nil {
		return app.CategoryMonthlyFastSummary{}, err
	}
	return a.MonthlyCategorySummaryFast(context.Background(), month)
}

// SubscriptionsForecastFast computes subscription run-rate and 7/30/90-day renewal commitments.
func (s *Service) SubscriptionsForecastFast(asOf string) (app.SubscriptionForecastSummary, error) {
	a, err := s.ReadApp()
	if err != nil {
		return app.SubscriptionForecastSummary{}, err
	}
	return a.SubscriptionForecastFast(context.Background(), asOf)
}
