package main

import (
	"context"
	"encoding/json"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

const (
	toolBudgetList   = "yunshu.budget.list"
	toolBudgetStatus = "yunshu.budget.status"
	toolAnnualReview = "yunshu.annual.review"
)

func v10Tools() []registeredTool {
	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolBudgetList,
				Description: "List recurring and month-specific budget limits in CNY minor units. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{}),
				Annotations: readAnnotations("List Budgets"),
			},
			handler: handleBudgetList,
		},
		{
			def: ToolDefinition{
				Name:        toolBudgetStatus,
				Description: "Read whole-ledger budget progress for a Shanghai calendar month. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"month": map[string]any{"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])$", "description": "Defaults to the current month in Asia/Shanghai."},
				}),
				Annotations: readAnnotations("Monthly Budget Status"),
			},
			handler: handleBudgetStatus,
		},
		{
			def: ToolDefinition{
				Name:        toolAnnualReview,
				Description: "Read a calendar-year financial review. Merchant names are masked unless sensitive data is allowed. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"year": map[string]any{"type": "integer", "minimum": 1, "maximum": 9999, "description": "Defaults to the current year in Asia/Shanghai."},
				}),
				Annotations: readAnnotations("Annual Financial Review"),
			},
			handler: handleAnnualReview,
		},
	}
}

func readAnnotations(title string) ToolAnnotations {
	return ToolAnnotations{Title: title, ReadOnlyHint: true, IdempotentHint: true, PermissionLevel: "R"}
}

func handleBudgetList(ctx context.Context, s *Server, raw json.RawMessage) callToolResult {
	const scope, formula = "budget.list", "budget-v1"
	now := s.now()
	if err := decodeStrictArgs(raw, &struct{}{}); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	items, err := s.app.ListBudgets(ctx)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := map[string]any{"items": items, "total": len(items)}
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, nil, nil), false)
}

// Replace free-text labels before serializing either MCP content representation.
type budgetProgressData struct {
	app.BudgetProgress
	CategoryName UntrustedText `json:"category_name"`
}

func budgetProgress(p app.BudgetProgress) budgetProgressData {
	return budgetProgressData{p, markUntrusted("category_name", p.CategoryName)}
}

func handleBudgetStatus(ctx context.Context, s *Server, raw json.RawMessage) callToolResult {
	const scope, formula = "budget.status", "budget-v1"
	now := s.now()
	month := now.Format("2006-01")
	args := struct {
		Month *string `json:"month"`
	}{&month}
	if err := decodeStrictArgs(raw, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	if args.Month == nil {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, "月份必须为 YYYY-MM"))
	}
	report, err := s.app.BudgetStatus(ctx, *args.Month)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := struct {
		app.BudgetStatusReport
		Overall    *budgetProgressData  `json:"overall"`
		Categories []budgetProgressData `json:"categories"`
	}{BudgetStatusReport: report, Categories: make([]budgetProgressData, 0, len(report.Categories))}
	if report.Overall != nil {
		p := budgetProgress(*report.Overall)
		data.Overall = &p
	}
	for _, p := range report.Categories {
		data.Categories = append(data.Categories, budgetProgress(p))
	}
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, nil, nil), false)
}

func handleAnnualReview(ctx context.Context, s *Server, raw json.RawMessage) callToolResult {
	const scope, formula = "annual.review", "annual-review-v1"
	now := s.now()
	year := now.Year()
	args := struct {
		Year *int `json:"year"`
	}{&year}
	if err := decodeStrictArgs(raw, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	if args.Year == nil {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, "年份必须是整数"))
	}
	report, err := s.app.BuildAnnualReview(ctx, *args.Year)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := annualReviewData(report, s.policy.AllowSensitive)
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, nil, nil), false)
}

func annualReviewData(r app.AnnualReviewReport, allowSensitive bool) map[string]any {
	goals := make([]UntrustedText, 0, len(r.AchievedGoals))
	for _, goal := range r.AchievedGoals {
		goals = append(goals, markUntrusted("goal_name", goal))
	}
	merchants := make([]map[string]any, 0, len(r.TopMerchants))
	for _, m := range r.TopMerchants {
		name := "[redacted]"
		if allowSensitive {
			name = m.Merchant
		}
		merchants = append(merchants, map[string]any{"merchant": markUntrusted("merchant", name), "expense_minor": m.ExpenseMinor, "entry_count": m.EntryCount})
	}
	categories := make([]map[string]any, 0, len(r.TopCategories))
	for _, c := range r.TopCategories {
		categories = append(categories, map[string]any{"category_id": c.CategoryID, "category_name": markUntrusted("category_name", c.CategoryName), "expense_minor": c.ExpenseMinor, "share_bp": c.ShareBp, "entry_count": c.EntryCount})
	}
	return map[string]any{
		"year":                r.Year,
		"as_of":               r.AsOf,
		"total_income_minor":  r.TotalIncomeMinor,
		"total_expense_minor": r.TotalExpenseMinor,
		"net_savings_minor":   r.NetSavingsMinor,
		"savings_rate_bp":     r.SavingsRateBp,
		"active_months":       r.ActiveMonths,
		"estimated_fx_count":  r.EstimatedFXCount,
		"net_worth_minor":     r.NetWorthMinor,
		"monthly_series":      r.MonthlySeries,
		"achieved_goals":      goals,
		"top_categories":      categories,
		"top_merchants":       merchants,
		"markdown":            markUntrusted("annual_review", r.Markdown),
		"ventures": map[string]any{"venture_count": r.Ventures.VentureCount,
			"total_revenue_minor":       r.Ventures.TotalRevenueMinor,
			"total_cost_minor":          r.Ventures.TotalCostMinor,
			"total_net_minor":           r.Ventures.TotalNetMinor,
			"top_venture_name":          markUntrusted("venture_name", r.Ventures.TopVentureName),
			"top_venture_revenue_minor": r.Ventures.TopVentureRevenueMinor},
	}
}
