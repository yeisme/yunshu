package desktop

import (
	"testing"

	"yunshu/internal/app"
)

func TestBudgetServiceSeparatesDemoAndReal(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))
	req := app.BudgetUpsertRequest{Month: "default", Scope: "overall", LimitMinor: 36000}
	item, err := svc.UpsertBudget(req)
	if err != nil {
		t.Fatal(err)
	}
	month := testAsOf.Format("2006-01")
	rt.setDataset(DatasetDemo)
	list, err := svc.ListBudgets()
	if err != nil || list == nil || len(list) != 0 {
		t.Fatalf("demo list: %+v %v", list, err)
	}
	report, err := svc.BudgetStatus(month)
	if err != nil || report.Overall != nil || report.Categories == nil || report.DaysElapsed != testAsOf.Day() {
		t.Fatalf("demo status: %+v %v", report, err)
	}
	if _, err := svc.UpsertBudget(req); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo upsert: %v", err)
	}
	if err := svc.DisableBudget(item.BudgetID); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo disable: %v", err)
	}
	rt.setDataset(DatasetReal)
	report, err = svc.BudgetStatus(month)
	if err != nil || report.Overall == nil || report.Overall.BudgetID != item.BudgetID {
		t.Fatalf("real status: %+v %v", report, err)
	}
	if err := svc.DisableBudget(item.BudgetID); err != nil {
		t.Fatal(err)
	}
	list, err = svc.ListBudgets()
	if err != nil || len(list) != 1 || list[0].Enabled {
		t.Fatalf("real list: %+v %v", list, err)
	}
}
