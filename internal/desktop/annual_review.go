package desktop

import "yunshu/internal/app"

func (s *Service) AnnualReview(year int) (app.AnnualReviewReport, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.DemoAnnualReview(year)
	}
	return Query(s, (*app.App).BuildAnnualReview, year)
}
