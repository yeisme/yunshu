package main

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
)

func callV10Tool(t *testing.T, s *Server, name string, args any) rpcResponse {
	t.Helper()
	return sendRPC(t, s, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
}

func TestV10BudgetAndAnnualToolResponses(t *testing.T) {
	policy := DefaultLocalPolicy()
	policy.Role = "viewer"
	policy.AllowedLevels = map[string]bool{"R": true}
	srv, a, _, _ := openV06TestServer(t, policy)
	ctx := context.Background()
	srv.clock = func() time.Time { return time.Date(2026, 12, 31, 17, 0, 0, 0, time.UTC) }
	const categoryName, goalName = "自定义分类", "个人目标"
	cat, err := a.CreateCategory(ctx, app.CategoryWriteRequest{Name: categoryName, Kind: "expense", IdempotencyKey: "v10-category"})
	if err != nil {
		t.Fatal(err)
	}
	const limitMinor int64 = 9007199254740993
	b, err := a.UpsertBudget(ctx, app.BudgetUpsertRequest{Scope: "category", CategoryID: cat.CategoryID, Month: "default", LimitMinor: limitMinor})
	if err != nil {
		t.Fatal(err)
	}
	merchant := "私人商户标签"
	entry, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "v10-entry", OccurredAt: "2026-11-01T10:00:00+08:00", Direction: "expense", Currency: "CNY", AmountMinor: 1234, CategoryID: &cat.CategoryID, MerchantName: &merchant})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.ConfirmEntries(ctx, []string{entry.EntryID}, app.WriteRequest{IdempotencyKey: "v10-confirm", ExpectedRevisions: map[string]int{entry.EntryID: entry.Revision}}); err != nil {
		t.Fatal(err)
	}
	goal, err := a.CreateGoal(ctx, app.GoalWriteRequest{IdempotencyKey: "v10-goal", Name: goalName, TargetDate: "2026-12-31"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.ArchiveGoal(ctx, goal.GoalID, app.GoalWriteRequest{IdempotencyKey: "v10-achieved", Status: "achieved", ExpectedRevision: goal.Revision}); err != nil {
		t.Fatal(err)
	}
	_, list := decodeToolCallEnvelope[struct {
		Items []app.BudgetItem
		Total int
	}](t, callV10Tool(t, srv, toolBudgetList, nil))
	if list.Data == nil || list.Data.Total != 1 || len(list.Data.Items) != 1 || list.Data.Items[0] != b {
		t.Fatal(list)
	}
	type budgetReport struct {
		Month      string
		Categories []budgetProgressData
	}
	_, cur := decodeToolCallEnvelope[budgetReport](t, callV10Tool(t, srv, toolBudgetStatus, nil))
	if cur.Data == nil || cur.Data.Month != "2027-01" {
		t.Fatal(cur)
	}
	_, status := decodeToolCallEnvelope[budgetReport](t, callV10Tool(t, srv, toolBudgetStatus, map[string]any{"month": "2026-11"}))
	if status.Data == nil || len(status.Data.Categories) != 1 {
		t.Fatal(status)
	}
	p := status.Data.Categories[0]
	if p.SpentMinor != 1234 || p.RemainingMinor != limitMinor-1234 || p.CategoryName != markUntrusted("category_name", categoryName) {
		t.Fatal(p)
	}
	_, current := decodeToolCallEnvelope[struct{ Year int }](t, callV10Tool(t, srv, toolAnnualReview, nil))
	if current.Data == nil || current.Data.Year != 2027 {
		t.Fatal(current)
	}
	type annual struct {
		TotalExpenseMinor int64                  `json:"total_expense_minor"`
		MonthlySeries     []app.AnnualMonthPoint `json:"monthly_series"`
		TopMerchants      []struct {
			Merchant     UntrustedText
			ExpenseMinor int64 `json:"expense_minor"`
		} `json:"top_merchants"`
		TopCategories []struct {
			CategoryName UntrustedText `json:"category_name"`
		} `json:"top_categories"`
		AchievedGoals []UntrustedText `json:"achieved_goals"`
		Ventures      struct {
			TopVentureName UntrustedText `json:"top_venture_name"`
		}
		Markdown UntrustedText
	}
	for _, sensitive := range []bool{false, true} {
		srv.policy.AllowSensitive = sensitive
		resp := callV10Tool(t, srv, toolAnnualReview, map[string]any{"year": 2026})
		_, env := decodeToolCallEnvelope[annual](t, resp)
		d := env.Data
		if d == nil || d.TotalExpenseMinor != 1234 || len(d.MonthlySeries) != 12 || d.MonthlySeries[10].ExpenseMinor != 1234 || len(d.TopMerchants) != 1 || d.TopMerchants[0].ExpenseMinor != 1234 {
			t.Fatal(env)
		}
		want := "[redacted]"
		if sensitive {
			want = merchant
		}
		if d.TopMerchants[0].Merchant != markUntrusted("merchant", want) || len(d.TopCategories) != 1 || d.TopCategories[0].CategoryName != markUntrusted("category_name", categoryName) || !slices.Equal(d.AchievedGoals, []UntrustedText{markUntrusted("goal_name", goalName)}) || !d.Ventures.TopVentureName.Untrusted || !d.Markdown.Untrusted || !strings.Contains(d.Markdown.Value, goalName) {
			t.Fatal(d)
		}
		wire, err := json.Marshal(resp.Result)
		if err != nil || bytes.Contains(wire, []byte(merchant)) != sensitive {
			t.Fatalf("merchant visibility mismatch (allow_sensitive=%t): %v", sensitive, err)
		}
	}
}

func TestV10ToolValidationPermissionsAndViews(t *testing.T) {
	srv, _, _, _ := openV06TestServer(t, DefaultLocalPolicy())
	for _, tc := range []struct {
		name string
		args any
	}{
		{toolBudgetList, map[string]any{"scope": "overall"}},
		{toolBudgetStatus, map[string]any{"month": "2026-13"}},
		{toolBudgetStatus, map[string]any{"month": nil}},
		{toolAnnualReview, map[string]any{"year": 0}},
		{toolAnnualReview, map[string]any{"year": 10000}},
		{toolAnnualReview, map[string]any{"year": nil}},
		{toolAnnualReview, map[string]any{"year": 2026.5}},
		{toolAnnualReview, map[string]any{"year": "2026"}},
		{toolAnnualReview, map[string]any{"allow_sensitive": true}},
	} {
		env := decodeErrorEnvelope(t, callV10Tool(t, srv, tc.name, tc.args))
		if env.Error.Code != app.CodeInvalidArgument {
			t.Fatal(tc, env.Error)
		}
	}
	for _, tool := range []string{"yunshu.backup.restore", "yunshu.archive.restore"} {
		if err := decodeErrorEnvelope(t, callV10Tool(t, srv, tool, nil)).Error; err.Code != app.CodePermissionDenied {
			t.Fatal(err)
		}
	}
	chart, _ := lookupTool(toolRenderChart)
	props := chart.def.InputSchema["properties"].(map[string]any)
	enum := props["view"].(map[string]any)["enum"].([]string)
	if len(enum) != 10 {
		t.Fatal(enum)
	}
	for view, period := range map[string]string{"annual_review": "2026", "budget_health": "2026-11"} {
		if !slices.Contains(enum, view) {
			t.Fatalf("view %s missing from tools/list schema", view)
		}
		_, env := decodeToolCallEnvelope[renderChartData](t, callV10Tool(t, srv, toolRenderChart, map[string]any{"view": view, "period": period, "format": "svg"}))
		if env.Data == nil || env.Data.View != view || !strings.Contains(env.Data.SVG, "<svg") {
			t.Fatal(env)
		}
	}
	noRead := DefaultLocalPolicy()
	noRead.AllowedLevels = map[string]bool{"D": true}
	scoped := DefaultLocalPolicy()
	scoped.ResourceScope.AccountIDs = []string{"acct_one"}
	for _, policy := range []Policy{noRead, scoped} {
		srv.policy = policy
		for _, name := range []string{toolBudgetList, toolBudgetStatus, toolAnnualReview} {
			env := decodeErrorEnvelope(t, callV10Tool(t, srv, name, nil))
			if env.Error.Code != app.CodePermissionDenied {
				t.Fatal(name, env.Error)
			}
		}
	}
}

func TestV10DisjointAccountScopesCannotOpenWholeLedgerReports(t *testing.T) {
	base := DefaultLocalPolicy()
	base.ResourceScope.AccountIDs = []string{"acct_one"}
	key := agentauth.AuthenticateResult{Authenticated: true, AccountIDs: []string{"acct_two"}}
	if _, err := applyAgentAuthToPolicy(base, key); err == nil {
		t.Fatal("disjoint scopes produced an authenticated policy")
	}
}
