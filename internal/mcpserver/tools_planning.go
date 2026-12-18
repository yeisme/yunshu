package mcpserver

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

const (
	ToolCashflowForecast    = "yunshu.cashflow.forecast"
	ToolBalanceSnapshot     = "yunshu.balance.snapshot"
	ToolGoalsList           = "yunshu.goals.list"
	ToolGoalsSimulate       = "yunshu.goals.simulate"
	ToolGoalsCoordinate     = "yunshu.goals.coordinate"
	ToolShockPreview        = "yunshu.shock.preview"
	ToolBudgetList          = "yunshu.budget.list"
	ToolBudgetStatus        = "yunshu.budget.status"
	ToolBudgetSet           = "yunshu.budget.set"
	ToolBudgetCopy          = "yunshu.budget.copy"
	ToolAnnualReview        = "yunshu.annual.review"
	ToolRulesList           = "yunshu.rules.list"
	ToolRulesCreate         = "yunshu.rules.create"
	ToolTasksList           = "yunshu.tasks.list"
	ToolTasksCreate         = "yunshu.tasks.create"
	ToolTasksUpdate         = "yunshu.tasks.update"
	ToolTasksRelink         = "yunshu.tasks.relink"
	ToolTasksArchive        = "yunshu.tasks.archive"
	ToolTasksClearCompleted = "yunshu.tasks.clear_completed"
	ToolTasksSubtaskAdd     = "yunshu.tasks.subtask_add"
	ToolTasksSubtaskToggle  = "yunshu.tasks.subtask_toggle"
	ToolTasksSubtaskArchive = "yunshu.tasks.subtask_archive"
	ToolProxyStatus         = "yunshu.proxy.status"
	ToolProxySave           = "yunshu.proxy.save"
	ToolProxyDelete         = "yunshu.proxy.delete"
	ToolProxySettings       = "yunshu.proxy.settings"
	ToolProxyTest           = "yunshu.proxy.test"
)

type (
	MCPCashflowEvent struct {
		planning.CashflowEvent
		Label UntrustedText `json:"label"`
	}
	MCPCashflowForecastData struct {
		Currency             string                 `json:"currency"`
		HorizonDays          int                    `json:"horizon_days"`
		StartingBalanceMinor *int64                 `json:"starting_balance_minor"`
		Days                 []planning.CashflowDay `json:"days"`
		Events               []MCPCashflowEvent     `json:"events"`
		SafeToSpend          planning.SafeToSpend   `json:"safe_to_spend"`
	}
	MCPAssetValuation struct {
		planning.AssetValuation
		Name         UntrustedText  `json:"name"`
		Note         *UntrustedText `json:"note,omitempty"`
		NoteRedacted bool           `json:"note_redacted"`
	}
	MCPLiability struct {
		planning.Liability
		Name         UntrustedText  `json:"name"`
		Note         *UntrustedText `json:"note,omitempty"`
		NoteRedacted bool           `json:"note_redacted"`
	}
	MCPBalanceSnapshotData struct {
		planning.BalanceSheetScreen
		Assets      []MCPAssetValuation `json:"assets"`
		Liabilities []MCPLiability      `json:"liabilities"`
	}
	MCPGoalSnapshot struct {
		app.GoalSnapshot
		Name              UntrustedText  `json:"name"`
		FundsNeededReason *UntrustedText `json:"funds_needed_reason"`
	}
	GoalsListData        = PlainList[MCPGoalSnapshot]
	MCPGoalsSimulateData struct {
		planning.SimulateResult
		GoalName *UntrustedText `json:"goal_name,omitempty"`
	}
	MCPCoordinateLoanImpactItem struct {
		planning.CoordinateLoanImpactItem
		Name     UntrustedText `json:"name"`
		LoanName UntrustedText `json:"loan_name"`
	}
	MCPCoordinateLoanImpact struct {
		planning.CoordinateLoanImpact
		Loans []MCPCoordinateLoanImpactItem `json:"loans"`
	}
	MCPGoalsCoordinateData struct {
		planning.CoordinateResult
		LoanImpact MCPCoordinateLoanImpact  `json:"loan_impact"`
		GoalNames  map[string]UntrustedText `json:"goal_names,omitempty"`
	}
	BudgetProgressData struct {
		app.BudgetProgress
		CategoryName UntrustedText `json:"category_name"`
	}
	BudgetSetData struct {
		app.BudgetItem
		IdempotencyKey   string `json:"idempotency_key"`
		IdempotentReplay bool   `json:"idempotent_replay"`
	}
	BudgetCopyData struct {
		app.CopyMonthBudgetsResult
		IdempotencyKey   string `json:"idempotency_key"`
		IdempotentReplay bool   `json:"idempotent_replay"`
	}
	MCPClassificationRule struct {
		app.ClassificationRuleSnapshot
		MatcherValue UntrustedText `json:"matcher_value"`
		CategoryName UntrustedText `json:"category_name"`
	}
	RulesListData   = PlainList[MCPClassificationRule]
	RulesCreateData struct {
		RuleID  string                `json:"rule_id"`
		Rule    MCPClassificationRule `json:"rule"`
		Receipt DraftReceipt          `json:"receipt"`
	}
	MCPPlanningSubtask struct {
		app.PlanningSubtask
		Title UntrustedText `json:"title"`
	}
	MCPPlanningTask struct {
		app.PlanningTask
		Title    UntrustedText        `json:"title"`
		Notes    UntrustedText        `json:"notes"`
		Subtasks []MCPPlanningSubtask `json:"subtasks"`
	}
	TasksListData       = PlainList[MCPPlanningTask]
	MCPProxyProfileView struct {
		netproxy.ProxyProfileView
		Name     UntrustedText `json:"name"`
		Host     UntrustedText `json:"host"`
		Username UntrustedText `json:"username"`
	}
	MCPProxyConfigView struct {
		netproxy.ProxyConfigView
		BypassHosts []UntrustedText       `json:"bypass_hosts"`
		Profiles    []MCPProxyProfileView `json:"profiles"`
	}
	taskSubjArgs struct {
		SubjectKind string `json:"subject_kind,omitempty"`
		SubjectID   string `json:"subject_id,omitempty"`
	}
	subtaskRefArgs struct {
		TaskID    string `json:"task_id"`
		SubtaskID string `json:"subtask_id"`
	}
)

func projectBudgetStatus(report app.BudgetStatusReport) any {
	data := struct {
		app.BudgetStatusReport
		Overall    *BudgetProgressData  `json:"overall"`
		Categories []BudgetProgressData `json:"categories"`
	}{BudgetStatusReport: report, Categories: make([]BudgetProgressData, 0, len(report.Categories))}
	if report.Overall != nil {
		p := BudgetProgressData{*report.Overall, markUntrusted("category_name", report.Overall.CategoryName)}
		data.Overall = &p
	}
	for _, p := range report.Categories {
		data.Categories = append(data.Categories, BudgetProgressData{p, markUntrusted("category_name", p.CategoryName)})
	}
	return data
}

func projectClassificationRule(r app.ClassificationRuleSnapshot) MCPClassificationRule {
	return MCPClassificationRule{r, markUntrusted("rule_matcher_value", r.MatcherValue), markUntrusted("category_name", r.CategoryName)}
}

func projectPlanningTask(t app.PlanningTask) MCPPlanningTask {
	subs := make([]MCPPlanningSubtask, 0, len(t.Subtasks))
	for _, s := range t.Subtasks {
		subs = append(subs, MCPPlanningSubtask{s, markUntrusted("subtask_title", s.Title)})
	}
	return MCPPlanningTask{t, markUntrusted("task_title", t.Title), markUntrusted("task_notes", t.Notes), subs}
}

func projectProxyConfigView(v netproxy.ProxyConfigView) MCPProxyConfigView {
	bypass, profs := make([]UntrustedText, 0, len(v.BypassHosts)), make([]MCPProxyProfileView, 0, len(v.Profiles))
	for _, h := range v.BypassHosts {
		bypass = append(bypass, markUntrusted("bypass_hosts", h))
	}
	for _, p := range v.Profiles {
		profs = append(profs, MCPProxyProfileView{p, markUntrusted("proxy_name", p.Name), markUntrusted("proxy_host", p.Host), markUntrusted("proxy_username", p.Username)})
	}
	return MCPProxyConfigView{v, bypass, profs}
}

func (s *Server) openProxyStoreMCP() (*netproxy.Store, error) {
	if err := s.requireWholeLedgerAccess(); err != nil {
		return nil, err
	}
	dir, err := s.resolveProxyDir()
	if err != nil {
		return nil, err
	}
	return netproxy.NewStore(dir, s.clock), nil
}

func mapProxyErr(err error, profiles ...netproxy.ProxyProfile) error {
	code := app.CodeInvalidArgument
	if errors.Is(err, netproxy.ErrProfileNotFound) {
		code = app.CodeNotFound
	}
	return app.NewError(code, false, netproxy.SanitizeError(err, profiles...))
}

func planningAndOpsTools() []registeredTool {
	curPat, monthPat, idemProp := sPat("^[A-Z]{3}$"), sPat("^[0-9]{4}-(0[1-9]|1[0-2])$"), sStrLen(1, 200)
	subjEnum, prioEnum, proxyEnum := sEnum("goal", "venture", "subscription", "budget", "standalone"), sEnum("high", "normal", "low"), sEnum("direct", "socks5", "http", "https")

	return []registeredTool{
		regTool(toolSpec{
			name: ToolCashflowForecast, ann: readAnnotations("Forecast Cashflow (Read-Only)"), scope: "cashflow.forecast", formula: planning.CashflowFormula, strictIntKeys: []string{"horizon_days"},
			desc:   "Read-only 30/90-day deterministic cashflow forecast and Safe-to-Spend floor. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"as_of": sStr(), "horizon_days": M{"type": "integer", "enum": []int{30, 90}}, "account_ids": sArr(sStr()), "currency": curPat}),
		}, func(ctx context.Context, s *Server, a struct {
			AsOf        string   `json:"as_of,omitempty"`
			HorizonDays *int     `json:"horizon_days,omitempty"`
			AccountIDs  []string `json:"account_ids,omitempty"`
			Currency    string   `json:"currency,omitempty"`
		}, asOf time.Time) (toolResult, error) {
			targetAsOf, err := parseAsOfTimestamp(a.AsOf, asOf)
			if err != nil {
				return toolResult{}, err
			}
			horizon := 30
			overrideIf(&horizon, a.HorizonDays)
			if horizon != 30 && horizon != 90 {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "horizon_days 仅支持 30 或 90")
			}
			cur := strings.ToUpper(strings.TrimSpace(a.Currency))
			if cur == "" {
				cur = "CNY"
			}
			if _, ok := model.CurrencyExponent(cur); !ok {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("不支持的币种: %q", a.Currency))
			}
			accts, err := s.intersectAccountScope(a.AccountIDs)
			if err != nil {
				return toolResult{}, err
			}
			if s.store == nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, "现金流预测未绑定本地存储")
			}
			acctFilter, src := toSet(accts), planning.CashflowSource{DataScope: "cashflow; dataset=real"}
			err = s.store.WithReadTx(ctx, func(tx *sql.Tx) error {
				anchors, err := store.LatestBalanceSnapshotsTx(ctx, tx, targetAsOf.UnixMilli())
				if err != nil {
					return err
				}
				for _, an := range anchors {
					if len(acctFilter) == 0 || acctFilter[an.AccountID] {
						src.Anchors = append(src.Anchors, planning.BalanceAnchor{SnapshotID: an.SnapshotID, AccountID: an.AccountID, AsOf: an.AsOf, BalanceMinor: an.BalanceMinor, Currency: an.Currency, SourceRef: an.SourceRef, StaleAfterSeconds: an.StaleAfterSeconds})
					}
				}
				recs, err := store.ListActiveRecurringCashflowsTx(ctx, tx)
				if err != nil {
					return err
				}
				for _, r := range recs {
					src.Recurring = append(src.Recurring, planning.RecurringCashflow{RecurringID: r.RecurringID, Kind: r.Kind, Label: r.Label, AmountMinor: r.AmountMinor, Currency: r.Currency, Cadence: r.Cadence, AnchorDate: r.AnchorDate, EndDate: derefStr(r.EndDate, ""), Status: r.Status, SourceRef: derefStr(r.SourceRef, "")})
				}
				subs, err := store.ListCashflowSubscriptionsTx(ctx, tx)
				if err != nil {
					return err
				}
				for _, sub := range subs {
					src.Subscriptions = append(src.Subscriptions, planning.CashflowSubscription{SubscriptionID: sub.SubscriptionID, MerchantName: sub.MerchantName, PriceMinor: sub.PriceMinor, Currency: sub.Currency, BillingPeriod: sub.BillingPeriod, NextRenewalAt: derefStr(sub.NextRenewalAt, ""), LifecycleStatus: sub.LifecycleStatus})
				}
				return nil
			})
			if err != nil {
				return toolResult{}, err
			}
			env := planning.Forecast(src, planning.CashflowQuery{AsOf: targetAsOf.Format(time.RFC3339Nano), HorizonDays: horizon, Currency: cur})
			if env.State == model.StateError && env.Error != nil {
				return toolResult{}, app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message)
			}
			events := make([]MCPCashflowEvent, 0, len(env.Data.Events))
			for _, ev := range env.Data.Events {
				events = append(events, MCPCashflowEvent{ev, markUntrusted("cashflow_label", ev.Label)})
			}
			days := env.Data.Days
			if days == nil {
				days = []planning.CashflowDay{}
			}
			return toolResult{data: MCPCashflowForecastData{env.Data.Currency, env.Data.HorizonDays, env.Data.StartingBalanceMinor, days, events, env.Data.SafeToSpend}, state: env.State, asOf: targetAsOf, scope: env.DataScope, formula: env.Formula, cov: &env.Coverage, refs: env.Refs, warnings: env.Warnings}, nil
		}),

		regTool(toolSpec{
			name: ToolBalanceSnapshot, ann: readAnnotations("Balance Sheet Snapshot (Read-Only)"), scope: "balance.snapshot", formula: "balance-v1",
			desc:   "Read-only balance sheet snapshot returning assets, liabilities, net worth series, and health indicators. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"account_ids": sArr(sStr()), "include_sensitive": sBool()}),
		}, func(ctx context.Context, s *Server, a struct {
			AccountIDs       []string `json:"account_ids,omitempty"`
			IncludeSensitive bool     `json:"include_sensitive,omitempty"`
		}, _ time.Time) (toolResult, error) {
			accts, err := s.intersectAccountScope(a.AccountIDs)
			if err != nil {
				return toolResult{}, err
			}
			snap, err := s.app.BuildBalanceSheetSnapshot(ctx)
			if err != nil {
				return toolResult{}, err
			}
			acctFilter, showNotes := toSet(accts), s.policy.AllowSensitive && a.IncludeSensitive
			noteOf := func(src, raw string) (*UntrustedText, bool) {
				if strings.TrimSpace(raw) == "" {
					return nil, false
				}
				if showNotes {
					u := markUntrusted(src, raw)
					return &u, false
				}
				return nil, true
			}
			assets, liabs, refs := make([]MCPAssetValuation, 0, len(snap.Assets)), make([]MCPLiability, 0, len(snap.Liabilities)), make([]string, 0, len(snap.Assets)+len(snap.Liabilities))
			for _, ast := range snap.Assets {
				if len(acctFilter) == 0 || acctFilter[ast.AccountID] {
					n, red := noteOf("asset_note", ast.Note)
					assets, refs = append(assets, MCPAssetValuation{ast, markUntrusted("asset_name", ast.Name), n, red}), append(refs, ast.AssetID)
				}
			}
			for _, lia := range snap.Liabilities {
				if len(acctFilter) == 0 || (lia.AccountID != nil && acctFilter[*lia.AccountID]) {
					n, red := noteOf("liability_note", lia.Note)
					liabs, refs = append(liabs, MCPLiability{lia, markUntrusted("liability_name", lia.Name), n, red}), append(refs, lia.LiabilityID)
				}
			}
			state := stateOrEmpty(len(assets) + len(liabs))
			if state == model.StateComplete && (len(snap.Meta.Warnings) > 0 || snap.Meta.CoverageState == model.StatePartial) {
				state = model.StatePartial
			}
			return toolResult{data: MCPBalanceSnapshotData{snap, assets, liabs}, state: state, refs: refs, warnings: snap.Meta.Warnings}, nil
		}),

		regTool(toolSpec{
			name: ToolGoalsList, ann: readAnnotations("List Financial Goals (Read-Only)"), scope: "goals.list", formula: "goals-v1", strictIntKeys: []string{"limit"},
			desc:   "Read-only query of persisted financial goals. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"status": sEnum("all", "draft", "active", "paused", "achieved", "converted", "overdue", "cancelled"), "limit": sInt(1, 100)}),
		}, func(ctx context.Context, s *Server, a struct {
			Status string `json:"status,omitempty"`
			Limit  int    `json:"limit,omitempty"`
		}, _ time.Time) (toolResult, error) {
			res, err := s.app.ListGoals(ctx, app.ListGoalsQuery{Status: a.Status, Limit: a.Limit})
			if err != nil {
				return toolResult{}, err
			}
			items, refs := make([]MCPGoalSnapshot, 0, len(res.Items)), make([]string, 0, len(res.Items))
			for _, g := range res.Items {
				items, refs = append(items, MCPGoalSnapshot{g, markUntrusted("goal_name", g.Name), markUntrustedPtr("goal_reason", g.FundsNeededReason)}), append(refs, g.GoalID)
			}
			return toolResult{data: GoalsListData{items, res.Total}, state: stateOrEmpty(res.Total), refs: refs}, nil
		}),

		regTool(toolSpec{
			name: ToolGoalsSimulate, ann: readAnnotations("Simulate Goal Savings"), scope: "goals.simulate", formula: "plan-v1", strictIntKeys: []string{"pace_minor"}, wholeLedger: true,
			desc:   "Read-only goal savings pace simulation via live planning service. Denied for account-scoped sessions. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"goal_id": sStrLen(1, 0), "pace_minor": sIntMin(0), "annual_rate": sNum(0, 3)}, "goal_id", "pace_minor"),
		}, func(ctx context.Context, s *Server, a struct {
			GoalID     string  `json:"goal_id"`
			PaceMinor  *int64  `json:"pace_minor"`
			AnnualRate float64 `json:"annual_rate,omitempty"`
		}, _ time.Time) (toolResult, error) {
			if strings.TrimSpace(a.GoalID) == "" || a.PaceMinor == nil || *a.PaceMinor < 0 {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "goal_id 与非负 pace_minor 必填")
			}
			svc, err := s.app.BuildLivePlanningService(ctx)
			if err != nil {
				return toolResult{}, err
			}
			var goalName *UntrustedText
			if screen, err := svc.Goals(); err == nil {
				for _, g := range screen.Goals {
					if g.GoalID == a.GoalID {
						goalName = markUntrustedPtr("goal_name", &g.Name)
						break
					}
				}
			}
			env := svc.SimulateEnvelope(a.GoalID, *a.PaceMinor, a.AnnualRate)
			if env.State == model.StateError && env.Error != nil {
				return toolResult{}, app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message)
			}
			if env.Data == nil {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "无法模拟指定目标")
			}
			return toolResult{data: MCPGoalsSimulateData{*env.Data, goalName}, state: env.State, scope: env.DataScope, formula: env.Formula, cov: &env.Coverage, refs: env.Refs, warnings: env.Warnings}, nil
		}),

		regTool(toolSpec{
			name: ToolGoalsCoordinate, ann: readAnnotations("Coordinate Multiple Goals"), scope: "goals.coordinate", formula: "plan-coordinate-v1",
			strictIntKeys: []string{"income_minor", "outflow_minor", "debt_service_minor", "emergency_fund_minor"}, wholeLedger: true,
			desc: "Read-only multi-goal cashflow coordination what-if simulation. Denied for account-scoped sessions. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{
				"income_minor": sIntMin(0), "outflow_minor": sIntMin(0), "debt_service_minor": sIntMin(0), "emergency_fund_minor": sIntMin(0),
				"allocation_ratio": sNum(0, 1), "annual_rate": sNum(0, 3),
				"goals": sArr(sNestedObj(M{"goal_id": sStrLen(1, 0), "enabled": sBool(), "priority": sIntMin(1), "target_date": sStr(), "pace_minor": sIntMin(0)}, "goal_id")),
			}),
		}, func(ctx context.Context, s *Server, a struct {
			IncomeMinor        *int64            `json:"income_minor,omitempty"`
			OutflowMinor       *int64            `json:"outflow_minor,omitempty"`
			DebtServiceMinor   *int64            `json:"debt_service_minor,omitempty"`
			EmergencyFundMinor *int64            `json:"emergency_fund_minor,omitempty"`
			AllocationRatio    *float64          `json:"allocation_ratio,omitempty"`
			AnnualRate         *float64          `json:"annual_rate,omitempty"`
			Goals              []json.RawMessage `json:"goals,omitempty"`
		}, _ time.Time) (toolResult, error) {
			svc, err := s.app.BuildLivePlanningService(ctx)
			if err != nil {
				return toolResult{}, err
			}
			screen, err := svc.Goals()
			if err != nil {
				return toolResult{}, err
			}
			in := planning.CoordinateInput{IncomeMinor: screen.Profile.IncomeMinor, OutflowMinor: screen.Profile.ExpenseMinor, DebtServiceMinor: screen.Profile.DebtServiceMinor}
			overrideIf(&in.IncomeMinor, a.IncomeMinor)
			overrideIf(&in.OutflowMinor, a.OutflowMinor)
			overrideIf(&in.DebtServiceMinor, a.DebtServiceMinor)
			overrideIf(&in.EmergencyFundMinor, a.EmergencyFundMinor)
			overrideIf(&in.Investment.AllocationRatio, a.AllocationRatio)
			overrideIf(&in.Investment.AnnualRate, a.AnnualRate)
			goalByID, goalNames := make(map[string]planning.Goal, len(screen.Goals)), make(map[string]UntrustedText, len(screen.Goals))
			for _, g := range screen.Goals {
				goalByID[g.GoalID], goalNames[g.GoalID] = g, markUntrusted("goal_name", g.Name)
			}
			if len(a.Goals) == 0 {
				for _, g := range screen.Goals {
					in.Goals = append(in.Goals, planning.CoordinateGoalInput{GoalID: g.GoalID, Enabled: true, Priority: g.PriorityRank, TargetDate: g.TargetDate, PaceMinor: g.Pace.VMinor})
				}
			} else {
				for _, rawItem := range a.Goals {
					if err := validateStrictInt64Keys(rawItem, "pace_minor", "priority"); err != nil {
						return toolResult{}, err
					}
					var ag struct {
						GoalID     string `json:"goal_id"`
						Enabled    *bool  `json:"enabled,omitempty"`
						Priority   *int   `json:"priority,omitempty"`
						TargetDate string `json:"target_date,omitempty"`
						PaceMinor  *int64 `json:"pace_minor,omitempty"`
					}
					if err := decodeStrictArgs(rawItem, &ag); err != nil {
						return toolResult{}, err
					}
					g, ok := goalByID[ag.GoalID]
					cg := planning.CoordinateGoalInput{GoalID: ag.GoalID, Enabled: true, Priority: 1}
					if ok {
						cg.Priority, cg.TargetDate, cg.PaceMinor = g.PriorityRank, g.TargetDate, g.Pace.VMinor
					}
					overrideIf(&cg.Enabled, ag.Enabled)
					overrideIf(&cg.Priority, ag.Priority)
					overrideIf(&cg.PaceMinor, ag.PaceMinor)
					if t := strings.TrimSpace(ag.TargetDate); t != "" {
						cg.TargetDate = t
					}
					in.Goals = append(in.Goals, cg)
				}
			}
			env := svc.CoordinateEnvelope(in)
			if env.State == model.StateError && env.Error != nil {
				return toolResult{}, app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message)
			}
			if env.Data == nil {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "无法生成多目标统筹结果")
			}
			loans := make([]MCPCoordinateLoanImpactItem, 0, len(env.Data.LoanImpact.Loans))
			for _, l := range env.Data.LoanImpact.Loans {
				loans = append(loans, MCPCoordinateLoanImpactItem{l, markUntrusted("goal_name", l.Name), markUntrusted("loan_name", l.LoanName)})
			}
			return toolResult{data: MCPGoalsCoordinateData{*env.Data, MCPCoordinateLoanImpact{env.Data.LoanImpact, loans}, goalNames}, state: env.State, scope: env.DataScope, formula: env.Formula, cov: &env.Coverage, refs: env.Refs, warnings: env.Warnings}, nil
		}),

		regTool(toolSpec{
			name: ToolShockPreview, ann: readAnnotations("Preview Shock Runway (Read-Only)"), scope: "shock.preview", formula: "plan-shock-v1",
			strictIntKeys: []string{"income_stop_months", "one_off_minor", "fixed_cost_pct"},
			desc:          "Read-only shock runway stress test calling BuildLiveShockService. [permission_level=R; human_confirmation=false]",
			schema:        objectSchema(M{"income_stop_months": sInt(0, 12), "one_off_minor": sIntMin(0), "fixed_cost_pct": sInt(0, 50), "cut_categories": sArr(sStr())}),
		}, func(ctx context.Context, s *Server, a struct {
			IncomeStopMonths int      `json:"income_stop_months,omitempty"`
			OneOffMinor      *int64   `json:"one_off_minor,omitempty"`
			FixedCostPct     int      `json:"fixed_cost_pct,omitempty"`
			CutCategories    []string `json:"cut_categories,omitempty"`
		}, _ time.Time) (toolResult, error) {
			var oneOff int64
			overrideIf(&oneOff, a.OneOffMinor)
			svc, err := s.app.BuildLiveShockService(ctx)
			if err != nil {
				return toolResult{}, err
			}
			env := svc.ShockRunwayEnvelope(planning.ShockInput{IncomeStopMonths: a.IncomeStopMonths, OneOffMinor: oneOff, FixedCostPct: a.FixedCostPct, CutCategories: a.CutCategories})
			if env.State == model.StateError && env.Error != nil {
				return toolResult{}, app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message)
			}
			return toolResult{data: env.Data, state: env.State, scope: env.DataScope, formula: env.Formula, cov: &env.Coverage, refs: env.Refs, warnings: env.Warnings}, nil
		}),

		// --- Budgets & Annual Review ---
		regTool(toolSpec{
			name: ToolBudgetList, ann: readAnnotations("List Budgets"), scope: "budget.list", formula: "budget-v1", wholeLedger: true,
			desc:   "List recurring and month-specific budget limits in CNY minor units. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{}),
		}, func(ctx context.Context, s *Server, _ struct{}, _ time.Time) (toolResult, error) {
			items, err := s.app.ListBudgets(ctx)
			return toolResult{data: M{"items": items, "total": len(items)}}, err
		}),

		regTool(toolSpec{
			name: ToolBudgetStatus, ann: readAnnotations("Monthly Budget Status"), scope: "budget.status", formula: "budget-v1", wholeLedger: true,
			desc:   "Read whole-ledger budget progress for a Shanghai calendar month. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"month": sPat("^[0-9]{4}-(0[1-9]|1[0-2])$", "Defaults to the current month in Asia/Shanghai.")}),
		}, func(ctx context.Context, s *Server, a struct {
			Month json.RawMessage `json:"month"`
		}, now time.Time) (toolResult, error) {
			month := now.Format("2006-01")
			if len(a.Month) > 0 {
				var m *string
				if err := json.Unmarshal(a.Month, &m); err != nil || m == nil {
					return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "月份必须为 YYYY-MM")
				}
				month = *m
			}
			rep, err := s.app.BudgetStatus(ctx, month)
			return toolResult{data: projectBudgetStatus(rep)}, err
		}),

		regTool(toolSpec{
			name: ToolBudgetSet, ann: writeDAnnotations("Set Monthly Budget", false), scope: "budget.set", formula: "budget-v1", strictIntKeys: []string{"limit_minor", "warn_pct"}, wholeLedger: true,
			desc:   "Create or update an overall or category monthly budget limit with idempotency_key. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"scope": sEnum("overall", "category"), "category_id": sStr(), "month": sPat("^(default|[0-9]{4}-(0[1-9]|1[0-2]))$"), "limit_minor": sIntMin(1), "warn_pct": sInt(1, 100), "idempotency_key": idemProp}, "scope", "limit_minor", "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			Scope          string `json:"scope"`
			CategoryID     string `json:"category_id,omitempty"`
			Month          string `json:"month,omitempty"`
			LimitMinor     *int64 `json:"limit_minor"`
			WarnPct        *int   `json:"warn_pct,omitempty"`
			IdempotencyKey string `json:"idempotency_key"`
		}, now time.Time) (toolResult, error) {
			key := strings.TrimSpace(a.IdempotencyKey)
			if key == "" || len(key) > 200 || a.LimitMinor == nil || *a.LimitMinor <= 0 {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 与正整数 limit_minor 必填")
			}
			month, warnPct := strings.TrimSpace(a.Month), 80
			if month == "" {
				month = "default"
			}
			overrideIf(&warnPct, a.WarnPct)
			req := app.BudgetUpsertRequest{Scope: strings.TrimSpace(a.Scope), CategoryID: strings.TrimSpace(a.CategoryID), Month: month, LimitMinor: *a.LimitMinor, WarnPct: warnPct}
			ih := app.HashSnapshot(M{"action": ToolBudgetSet, "actor": s.policy.ActorID, "req": req})
			if prev, hit, err := lookupServerIdempotency[BudgetSetData](ctx, s, ToolBudgetSet, key, ih); err != nil {
				return toolResult{}, err
			} else if hit {
				prev.IdempotentReplay = true
				return toolResult{data: prev, refs: []string{prev.BudgetID}, warnings: []string{"idempotent_replay=true"}}, nil
			}
			saved, err := s.app.UpsertBudget(ctx, req)
			if err != nil {
				return toolResult{}, err
			}
			data := BudgetSetData{BudgetItem: saved, IdempotencyKey: key}
			if err := saveServerIdempotency(ctx, s, ToolBudgetSet, key, ih, data, now); err != nil {
				return toolResult{}, app.MapError(err)
			}
			return toolResult{data: data, refs: []string{saved.BudgetID}}, nil
		}),

		regTool(toolSpec{
			name: ToolBudgetCopy, ann: writeDAnnotations("Copy Monthly Budgets", false), scope: "budget.copy", formula: "budget-v1", wholeLedger: true,
			desc:   "Copy enabled budgets from one YYYY-MM month to another with idempotency_key. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"from_month": monthPat, "to_month": monthPat, "overwrite": sBool(), "idempotency_key": idemProp}, "from_month", "to_month", "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			FromMonth      string `json:"from_month"`
			ToMonth        string `json:"to_month"`
			Overwrite      bool   `json:"overwrite,omitempty"`
			IdempotencyKey string `json:"idempotency_key"`
		}, now time.Time) (toolResult, error) {
			key := strings.TrimSpace(a.IdempotencyKey)
			if key == "" || len(key) > 200 {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 必填且长度不能超过 200")
			}
			req := app.CopyMonthBudgetsRequest{FromMonth: strings.TrimSpace(a.FromMonth), ToMonth: strings.TrimSpace(a.ToMonth), Overwrite: a.Overwrite}
			ih := app.HashSnapshot(M{"action": ToolBudgetCopy, "actor": s.policy.ActorID, "req": req})
			budgetRefs := func(items []app.BudgetItem) []string {
				refs := make([]string, 0, len(items))
				for _, it := range items {
					refs = append(refs, it.BudgetID)
				}
				return refs
			}
			if prev, hit, err := lookupServerIdempotency[BudgetCopyData](ctx, s, ToolBudgetCopy, key, ih); err != nil {
				return toolResult{}, err
			} else if hit {
				prev.IdempotentReplay = true
				return toolResult{data: prev, refs: budgetRefs(prev.Items), warnings: []string{"idempotent_replay=true"}}, nil
			}
			copied, err := s.app.CopyMonthBudgets(ctx, req)
			if err != nil {
				return toolResult{}, err
			}
			data := BudgetCopyData{CopyMonthBudgetsResult: copied, IdempotencyKey: key}
			if err := saveServerIdempotency(ctx, s, ToolBudgetCopy, key, ih, data, now); err != nil {
				return toolResult{}, app.MapError(err)
			}
			return toolResult{data: data, refs: budgetRefs(copied.Items)}, nil
		}),

		regTool(toolSpec{
			name: ToolAnnualReview, ann: readAnnotations("Annual Financial Review"), scope: "annual.review", formula: "annual-review-v1", wholeLedger: true,
			desc:   "Read a calendar-year financial review. Merchant names are masked unless sensitive data is allowed. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"year": sInt(1, 9999)}),
		}, func(ctx context.Context, s *Server, a struct {
			Year json.RawMessage `json:"year"`
		}, now time.Time) (toolResult, error) {
			year := now.Year()
			if len(a.Year) > 0 {
				var y *int
				if err := json.Unmarshal(a.Year, &y); err != nil || y == nil {
					return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "年份必须是整数")
				}
				year = *y
			}
			rep, err := s.app.BuildAnnualReview(ctx, year)
			return toolResult{data: annualReviewData(rep, s.policy.AllowSensitive)}, err
		}),

		// --- Rules ---
		regTool(toolSpec{
			name: ToolRulesList, ann: readAnnotations("List Classification Rules"), scope: "rules.list", formula: "rules-v1", strictIntKeys: []string{"limit"}, wholeLedger: true,
			desc:   "List persisted classification rules ordered by priority. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"enabled_only": sBool(), "limit": sInt(1, 100)}),
		}, func(ctx context.Context, s *Server, a struct {
			EnabledOnly *bool `json:"enabled_only,omitempty"`
			Limit       int   `json:"limit,omitempty"`
		}, _ time.Time) (toolResult, error) {
			res, err := s.app.ListClassificationRules(ctx, app.ListClassificationRulesQuery{IncludeDisabled: a.EnabledOnly != nil && !*a.EnabledOnly, Limit: a.Limit})
			if err != nil {
				return toolResult{}, err
			}
			items, refs := make([]MCPClassificationRule, 0, len(res.Items)), make([]string, 0, len(res.Items))
			for _, r := range res.Items {
				items, refs = append(items, projectClassificationRule(r)), append(refs, r.RuleID)
			}
			return toolResult{data: RulesListData{items, res.Total}, state: stateOrEmpty(res.Total), refs: refs}, nil
		}),

		regTool(toolSpec{
			name: ToolRulesCreate, ann: writeDAnnotations("Create Classification Rule", false), scope: "rules.create", formula: "rules-v1", strictIntKeys: []string{"priority"}, wholeLedger: true,
			desc:   "Create a new classification rule with idempotency_key, audit trail, and changelog. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"matcher_type": sEnum("merchant_exact", "merchant_contains", "source_exact"), "matcher_value": sStrLen(1, 256), "category_id": sStrLen(1, 0), "priority": sIntMin(0), "enabled": sBool(), "created_by": sEnum("user", "system"), "reason": sStrLen(0, 512), "idempotency_key": idemProp}, "matcher_type", "matcher_value", "category_id", "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			MatcherType    string `json:"matcher_type"`
			MatcherValue   string `json:"matcher_value"`
			CategoryID     string `json:"category_id"`
			Priority       *int   `json:"priority,omitempty"`
			Enabled        *bool  `json:"enabled,omitempty"`
			CreatedBy      string `json:"created_by,omitempty"`
			Reason         string `json:"reason,omitempty"`
			IdempotencyKey string `json:"idempotency_key"`
		}, _ time.Time) (toolResult, error) {
			res, err := s.app.CreateClassificationRule(ctx, app.ClassificationRuleWriteRequest{IdempotencyKey: a.IdempotencyKey, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp", MatcherType: a.MatcherType, MatcherValue: a.MatcherValue, CategoryID: a.CategoryID, Priority: a.Priority, Enabled: a.Enabled, CreatedBy: a.CreatedBy, Reason: a.Reason})
			if err != nil {
				return toolResult{}, err
			}
			var warns []string
			if res.IdempotentReplay {
				warns = append(warns, "idempotent_replay=true")
			}
			return toolResult{
				data: RulesCreateData{res.RuleID, projectClassificationRule(res.Rule), DraftReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, a.IdempotencyKey, res.IdempotentReplay, res.AfterHash, res.EventHash, res.OccurredAt}},
				refs: []string{res.RuleID, res.AuditID, res.ChangeID}, warnings: warns,
			}, nil
		}),

		// --- Planning Tasks (9 tools) ---
		regTool(toolSpec{
			name: ToolTasksList, ann: readAnnotations("List Planning Tasks"), scope: "tasks.list", formula: "tasks-v1",
			desc:   "List planning tasks and nested subtasks. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"subject_kind": subjEnum, "subject_id": sStr(), "include_done": sBool(), "status": sEnum("active", "archived", "all")}),
		}, func(ctx context.Context, s *Server, a struct {
			taskSubjArgs
			IncludeDone bool   `json:"include_done,omitempty"`
			Status      string `json:"status,omitempty"`
		}, _ time.Time) (toolResult, error) {
			st := strings.ToLower(strings.TrimSpace(a.Status))
			if st == "" {
				st = "active"
			}
			if st != "active" && st != "archived" && st != "all" {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("不支持的 status: %q", a.Status))
			}
			items, err := s.app.ListTasks(ctx, app.ListPlanningTasksQuery{SubjectKind: a.SubjectKind, SubjectID: a.SubjectID, IncludeArchived: st != "active"})
			if err != nil {
				return toolResult{}, err
			}
			out, refs := make([]MCPPlanningTask, 0, len(items)), make([]string, 0, len(items))
			for _, it := range items {
				if (st == "active" && it.Status != "active") || (st == "archived" && it.Status != "archived") || (!a.IncludeDone && it.Done) {
					continue
				}
				out, refs = append(out, projectPlanningTask(it)), append(refs, it.TaskID)
			}
			return toolResult{data: TasksListData{out, len(out)}, state: stateOrEmpty(len(out)), refs: refs}, nil
		}),

		regTool(toolSpec{
			name: ToolTasksCreate, ann: writeDAnnotations("Create Planning Task", false), scope: "tasks.create", formula: "tasks-v1", strictIntKeys: []string{"target_amount_minor"},
			desc:   "Create a planning task linked to a subject or standalone milestone. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"title": sStrLen(1, 160), "subject_kind": subjEnum, "subject_id": sStr(), "notes": sStrLen(0, 4096), "due_date": sStr(), "priority": prioEnum, "starred": sBool(), "target_amount_minor": sIntMin(0)}, "title"),
		}, func(ctx context.Context, s *Server, a app.PlanningTaskCreateRequest, _ time.Time) (toolResult, error) {
			if strings.TrimSpace(a.SubjectKind) == "" {
				a.SubjectKind = "standalone"
			}
			created, err := s.app.CreateTask(ctx, a)
			return toolResult{data: projectPlanningTask(created), refs: []string{created.TaskID}}, err
		}),

		regTool(toolSpec{
			name: ToolTasksUpdate, ann: writeDAnnotations("Update Planning Task", false), scope: "tasks.update", formula: "tasks-v1", strictIntKeys: []string{"target_amount_minor"},
			desc:   "Patch mutable fields of an active planning task. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"task_id": sStrLen(1, 0), "title": sStrLen(1, 160), "notes": sStrLen(0, 4096), "due_date": sStr(), "clear_due_date": sBool(), "priority": prioEnum, "starred": sBool(), "done": sBool(), "target_amount_minor": sIntMin(0), "clear_target": sBool(), "subject_kind": subjEnum, "subject_id": sStr()}, "task_id"),
		}, func(ctx context.Context, s *Server, a struct {
			TaskID string `json:"task_id"`
			app.PlanningTaskUpdateRequest
		}, _ time.Time) (toolResult, error) {
			if (a.ClearDueDate && a.DueDate != nil) || (a.ClearTarget && a.TargetAmountMinor != nil) {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "冲突的更新与清除字段")
			}
			upd, err := s.app.UpdateTask(ctx, a.TaskID, a.PlanningTaskUpdateRequest)
			return toolResult{data: projectPlanningTask(upd), refs: []string{upd.TaskID}}, err
		}),

		regTool(toolSpec{
			name: ToolTasksRelink, ann: writeDAnnotations("Relink Planning Task", false), scope: "tasks.relink", formula: "tasks-v1",
			desc:   "Relink an active planning task to a different subject_kind and subject_id. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"task_id": sStrLen(1, 0), "subject_kind": subjEnum, "subject_id": sStr()}, "task_id", "subject_kind"),
		}, func(ctx context.Context, s *Server, a struct {
			TaskID string `json:"task_id"`
			taskSubjArgs
		}, _ time.Time) (toolResult, error) {
			kind, sid := strings.ToLower(strings.TrimSpace(a.SubjectKind)), strings.TrimSpace(a.SubjectID)
			if kind == "" || (kind != "standalone" && sid == "") {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "subject_kind 及对应 subject_id 必填")
			}
			if kind == "standalone" {
				sid = ""
			}
			upd, err := s.app.UpdateTask(ctx, a.TaskID, app.PlanningTaskUpdateRequest{SubjectKind: &kind, SubjectID: &sid})
			return toolResult{data: projectPlanningTask(upd), refs: []string{upd.TaskID}}, err
		}),

		regTool(toolSpec{
			name: ToolTasksArchive, ann: writeDAnnotations("Archive Planning Task", false), scope: "tasks.archive", formula: "tasks-v1",
			desc:   "Soft-archive a planning task. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"task_id": sStrLen(1, 0)}, "task_id"),
		}, func(ctx context.Context, s *Server, a struct {
			TaskID string `json:"task_id"`
		}, _ time.Time) (toolResult, error) {
			if err := s.app.ArchiveTask(ctx, a.TaskID); err != nil {
				return toolResult{}, err
			}
			task, err := s.app.GetTask(ctx, a.TaskID, true)
			return toolResult{data: projectPlanningTask(task), refs: []string{task.TaskID}}, err
		}),

		regTool(toolSpec{
			name: ToolTasksClearCompleted, ann: writeDAnnotations("Clear Completed Planning Tasks", false), scope: "tasks.clear_completed", formula: "tasks-v1",
			desc:   "Soft-archive all completed active tasks. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"subject_kind": subjEnum, "subject_id": sStr()}),
		}, func(ctx context.Context, s *Server, a taskSubjArgs, _ time.Time) (toolResult, error) {
			n, err := s.app.ClearCompletedTasks(ctx, a.SubjectKind, a.SubjectID)
			return toolResult{data: M{"archived_count": n}}, err
		}),

		regTool(toolSpec{
			name: ToolTasksSubtaskAdd, ann: writeDAnnotations("Add Planning Subtask", false), scope: "tasks.subtask_add", formula: "tasks-v1",
			desc:   "Add an active subtask under a planning task. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"task_id": sStrLen(1, 0), "title": sStrLen(1, 160)}, "task_id", "title"),
		}, func(ctx context.Context, s *Server, a struct {
			TaskID string `json:"task_id"`
			Title  string `json:"title"`
		}, _ time.Time) (toolResult, error) {
			sub, err := s.app.AddSubtask(ctx, a.TaskID, app.PlanningSubtaskCreateRequest{Title: a.Title})
			if err != nil {
				return toolResult{}, err
			}
			task, err := s.app.GetTask(ctx, a.TaskID, false)
			return toolResult{data: projectPlanningTask(task), refs: []string{task.TaskID, sub.SubtaskID}}, err
		}),

		regTool(toolSpec{
			name: ToolTasksSubtaskToggle, ann: writeDAnnotations("Toggle Planning Subtask", false), scope: "tasks.subtask_toggle", formula: "tasks-v1",
			desc:   "Toggle the done status of an active subtask. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"task_id": sStrLen(1, 0), "subtask_id": sStrLen(1, 0)}, "task_id", "subtask_id"),
		}, func(ctx context.Context, s *Server, a subtaskRefArgs, _ time.Time) (toolResult, error) {
			sub, err := s.app.ToggleSubtask(ctx, a.TaskID, a.SubtaskID)
			if err != nil {
				return toolResult{}, err
			}
			task, err := s.app.GetTask(ctx, a.TaskID, false)
			return toolResult{data: projectPlanningTask(task), refs: []string{task.TaskID, sub.SubtaskID}}, err
		}),

		regTool(toolSpec{
			name: ToolTasksSubtaskArchive, ann: writeDAnnotations("Archive Planning Subtask", false), scope: "tasks.subtask_archive", formula: "tasks-v1",
			desc:   "Soft-archive a subtask under a planning task. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"task_id": sStrLen(1, 0), "subtask_id": sStrLen(1, 0)}, "task_id", "subtask_id"),
		}, func(ctx context.Context, s *Server, a subtaskRefArgs, _ time.Time) (toolResult, error) {
			if err := s.app.ArchiveSubtask(ctx, a.TaskID, a.SubtaskID); err != nil {
				return toolResult{}, err
			}
			task, err := s.app.GetTask(ctx, a.TaskID, false)
			return toolResult{data: projectPlanningTask(task), refs: []string{task.TaskID, a.SubtaskID}}, err
		}),

		// --- Native Proxy (5 tools) ---
		regTool(toolSpec{
			name: ToolProxyStatus, ann: readAnnotations("Get Sync Proxy Status"), scope: "proxy.status", formula: "proxy-v1", wholeLedger: true,
			desc:   "Read machine-scoped native proxy configuration (passwords redacted). [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{}),
		}, func(_ context.Context, s *Server, _ struct{}, _ time.Time) (toolResult, error) {
			st, err := s.openProxyStoreMCP()
			if err != nil {
				return toolResult{}, err
			}
			cfg, err := st.Load()
			if err != nil {
				return toolResult{}, app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err)
			}
			return toolResult{data: projectProxyConfigView(cfg.View())}, nil
		}),

		regTool(toolSpec{
			name: ToolProxySave, ann: writeDAnnotations("Save Sync Proxy Profile", false), scope: "proxy.save", formula: "proxy-v1", strictIntKeys: []string{"port"}, wholeLedger: true,
			desc:   "Create or update a machine-scoped proxy profile without returning plaintext passwords. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"id": sStr(), "name": sStrLen(1, 64), "type": proxyEnum, "host": sStr(), "port": sInt(0, 65535), "username": sStr(), "password": sStr(), "clear_password": sBool(), "activate": sBool()}, "name", "type"),
		}, func(_ context.Context, s *Server, a struct {
			ID            string `json:"id,omitempty"`
			Name          string `json:"name"`
			Type          string `json:"type"`
			Host          string `json:"host,omitempty"`
			Port          int    `json:"port,omitempty"`
			Username      string `json:"username,omitempty"`
			Password      string `json:"password,omitempty"`
			ClearPassword bool   `json:"clear_password,omitempty"`
			Activate      bool   `json:"activate,omitempty"`
		}, _ time.Time) (toolResult, error) {
			if a.Password != "" && a.ClearPassword {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "password 与 clear_password 不能同时使用")
			}
			st, err := s.openProxyStoreMCP()
			if err != nil {
				return toolResult{}, err
			}
			cfg, saved, err := st.SaveProfile(netproxy.SaveProxyProfileRequest{ID: a.ID, Name: a.Name, Type: netproxy.ProxyType(a.Type), Host: a.Host, Port: a.Port, Username: a.Username, Password: a.Password, ClearPassword: a.ClearPassword, SetActive: a.Activate})
			if err != nil {
				return toolResult{}, mapProxyErr(err)
			}
			return toolResult{data: projectProxyConfigView(cfg.View()), refs: []string{saved.ID}}, nil
		}),

		regTool(toolSpec{
			name: ToolProxyDelete, ann: writeDAnnotations("Delete Sync Proxy Profile", false), scope: "proxy.delete", formula: "proxy-v1", wholeLedger: true,
			desc:   "Delete a machine-scoped proxy profile by profile_id. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"profile_id": sStrLen(1, 0)}, "profile_id"),
		}, func(_ context.Context, s *Server, a struct {
			ProfileID string `json:"profile_id"`
		}, _ time.Time) (toolResult, error) {
			if strings.TrimSpace(a.ProfileID) == "" {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "profile_id 必填")
			}
			st, err := s.openProxyStoreMCP()
			if err != nil {
				return toolResult{}, err
			}
			cfg, err := st.DeleteProfile(a.ProfileID)
			if err != nil {
				if errors.Is(err, netproxy.ErrProfileNotFound) {
					return toolResult{}, app.NewError(app.CodeNotFound, false, err.Error())
				}
				return toolResult{}, app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err)
			}
			return toolResult{data: projectProxyConfigView(cfg.View()), refs: []string{strings.TrimSpace(a.ProfileID)}}, nil
		}),

		regTool(toolSpec{
			name: ToolProxySettings, ann: writeDAnnotations("Update Sync Proxy Settings", false), scope: "proxy.settings", formula: "proxy-v1", wholeLedger: true,
			desc:   "Update machine-scoped proxy routing toggles and active profile selection. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"enabled": sBool(), "active_profile_id": sStr(), "bypass_private_lan": sBool(), "bypass_hosts": sArr(sStr()), "proxy_for_lan_hub": sBool()}),
		}, func(_ context.Context, s *Server, a struct {
			Enabled          *bool     `json:"enabled,omitempty"`
			ActiveProfileID  *string   `json:"active_profile_id,omitempty"`
			BypassPrivateLAN *bool     `json:"bypass_private_lan,omitempty"`
			BypassHosts      *[]string `json:"bypass_hosts,omitempty"`
			ProxyForLANHub   *bool     `json:"proxy_for_lan_hub,omitempty"`
		}, _ time.Time) (toolResult, error) {
			st, err := s.openProxyStoreMCP()
			if err != nil {
				return toolResult{}, err
			}
			cfg, err := st.Load()
			if err != nil {
				return toolResult{}, app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err)
			}
			req := netproxy.UpdateProxySettingsRequest{Enabled: cfg.Enabled, ActiveProfileID: cfg.ActiveProfileID, BypassPrivateLAN: cfg.BypassPrivateLAN, BypassHosts: cfg.BypassHosts, ProxyForLANHub: cfg.ProxyForLANHub}
			overrideIf(&req.Enabled, a.Enabled)
			overrideIf(&req.ActiveProfileID, a.ActiveProfileID)
			overrideIf(&req.BypassPrivateLAN, a.BypassPrivateLAN)
			overrideIf(&req.BypassHosts, a.BypassHosts)
			overrideIf(&req.ProxyForLANHub, a.ProxyForLANHub)
			upd, err := st.UpdateSettings(req)
			if err != nil {
				return toolResult{}, mapProxyErr(err, cfg.Profiles...)
			}
			return toolResult{data: projectProxyConfigView(upd.View())}, nil
		}),

		regTool(toolSpec{
			name: ToolProxyTest, ann: writeDAnnotations("Test Sync Proxy Connectivity", true), scope: "proxy.test", formula: "proxy-v1", strictIntKeys: []string{"port"}, wholeLedger: true,
			desc:   "Probe outbound connectivity through a saved or ephemeral proxy profile without following redirects. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"profile_id": sStr(), "type": proxyEnum, "host": sStr(), "port": sInt(0, 65535), "username": sStr(), "password": sStr(), "target_url": sStr(), "for_lan_hub": sBool()}),
		}, func(ctx context.Context, s *Server, a struct {
			ProfileID string `json:"profile_id,omitempty"`
			Type      string `json:"type,omitempty"`
			Host      string `json:"host,omitempty"`
			Port      int    `json:"port,omitempty"`
			Username  string `json:"username,omitempty"`
			Password  string `json:"password,omitempty"`
			TargetURL string `json:"target_url,omitempty"`
			ForLANHub bool   `json:"for_lan_hub,omitempty"`
		}, _ time.Time) (toolResult, error) {
			isAdhoc := a.Type != "" || a.Host != "" || a.Port != 0 || a.Username != "" || a.Password != ""
			if isAdhoc && strings.TrimSpace(a.ProfileID) != "" {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "profile_id 不能与临时代理参数同时使用")
			}
			var cfg netproxy.ProxyConfig
			if isAdhoc {
				prof := netproxy.ProxyProfile{ID: "__adhoc__", Name: "adhoc", Type: netproxy.ProxyType(a.Type), Host: a.Host, Port: a.Port, Username: a.Username, Password: a.Password}
				val, err := netproxy.NormalizeAndValidateProfile(prof)
				if err != nil {
					return toolResult{}, mapProxyErr(err, prof)
				}
				cfg = netproxy.DefaultConfig()
				cfg.Enabled, cfg.ActiveProfileID, cfg.Profiles = true, "__adhoc__", []netproxy.ProxyProfile{val}
			} else {
				st, err := s.openProxyStoreMCP()
				if err != nil {
					return toolResult{}, err
				}
				if cfg, err = st.Load(); err != nil {
					return toolResult{}, app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err)
				}
			}
			res, err := netproxy.ProbeProxy(ctx, cfg, netproxy.TestProxyRequest{ProfileID: strings.TrimSpace(a.ProfileID), TargetURL: a.TargetURL, ForLANHub: a.ForLANHub}, s.clock)
			if err != nil {
				return toolResult{}, mapProxyErr(err, cfg.Profiles...)
			}
			return toolResult{data: res}, nil
		}),
	}
}

func annualReviewData(r app.AnnualReviewReport, allowSensitive bool) M {
	goals, merchants, cats := make([]UntrustedText, 0, len(r.AchievedGoals)), make([]M, 0, len(r.TopMerchants)), make([]M, 0, len(r.TopCategories))
	for _, g := range r.AchievedGoals {
		goals = append(goals, markUntrusted("goal_name", g))
	}
	for _, m := range r.TopMerchants {
		name := "[redacted]"
		if allowSensitive {
			name = m.Merchant
		}
		merchants = append(merchants, M{"merchant": markUntrusted("merchant", name), "expense_minor": m.ExpenseMinor, "entry_count": m.EntryCount})
	}
	for _, c := range r.TopCategories {
		cats = append(cats, M{"category_id": c.CategoryID, "category_name": markUntrusted("category_name", c.CategoryName), "expense_minor": c.ExpenseMinor, "share_bp": c.ShareBp, "entry_count": c.EntryCount})
	}
	return M{
		"year": r.Year, "as_of": r.AsOf, "total_income_minor": r.TotalIncomeMinor, "total_expense_minor": r.TotalExpenseMinor,
		"net_savings_minor": r.NetSavingsMinor, "savings_rate_bp": r.SavingsRateBp, "active_months": r.ActiveMonths,
		"estimated_fx_count": r.EstimatedFXCount, "net_worth_minor": r.NetWorthMinor, "monthly_series": r.MonthlySeries,
		"achieved_goals": goals, "top_categories": cats, "top_merchants": merchants, "markdown": markUntrusted("annual_review", r.Markdown),
	}
}
