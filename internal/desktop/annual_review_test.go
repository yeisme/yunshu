package desktop

import (
	"strings"
	"testing"
)

func TestAnnualReviewDatasetSwitch(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))
	real, err := svc.AnnualReview(2026)
	if err != nil || real.ActiveMonths != 0 || len(real.MonthlySeries) != 12 {
		t.Fatalf("real report: %+v, %v", real, err)
	}
	rt.setDataset(DatasetDemo)
	rt.setStore(nil, nil)
	demo, err := svc.AnnualReview(2026)
	if err != nil || len(demo.MonthlySeries) != 12 || demo.ActiveMonths != 11 || demo.TotalIncomeMinor <= 0 || demo.TotalExpenseMinor <= 0 || len(demo.TopMerchants) != 10 || len(demo.TopCategories) != 10 || !strings.Contains(demo.Markdown, "演示账本") {
		t.Fatalf("demo report: %+v, %v", demo, err)
	}
	if _, err := svc.AnnualReview(10000); err == nil {
		t.Fatal("invalid demo year accepted")
	}
}
