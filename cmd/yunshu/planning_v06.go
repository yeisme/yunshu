package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

type stringListFlag []string

func (s *stringListFlag) String() string { return strings.Join(*s, ",") }
func (s *stringListFlag) Set(v string) error {
	for _, part := range strings.Split(v, ",") {
		trimmed := strings.TrimSpace(part)
		if trimmed != "" {
			*s = append(*s, trimmed)
		}
	}
	return nil
}

// --- balance: snapshot|assets|liabilities|health ---

func (r *completeRunner) cmdBalance(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args[:1]) {
		r.usage("balance")
		return cli.ExitOK
	}
	sub := args[0]
	if sub != "snapshot" && sub != "assets" && sub != "liabilities" && sub != "health" {
		r.usage("balance")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 balance 子命令"))
	}
	fs := flag.NewFlagSet("balance "+sub, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	if handled, code := r.parseCompleteFlags(fs, args[1:], nil, func() { r.usage("balance") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "balance 不接受位置参数"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	snap, err := a.BuildBalanceSheetSnapshot(ctx)
	if err != nil {
		return r.fail(err)
	}
	switch sub {
	case "snapshot":
		if r.json {
			return r.emit(snap, "balance.snapshot")
		}
		var nw, assets, liab int64
		if len(snap.Health) > 0 {
			m := snap.Health[0].Metrics
			nw, assets, liab = m.NetWorthMinor, m.AssetsMinor, m.LiabilitiesMinor
		}
		fmt.Fprintf(r.stdout, "净资产 %s | 资产 %s (%d 项) | 负债 %s (%d 项)\n",
			cli.FormatMinor(nw, "CNY"), cli.FormatMinor(assets, "CNY"), len(snap.Assets), cli.FormatMinor(liab, "CNY"), len(snap.Liabilities))
		return cli.ExitOK
	case "assets":
		if r.json {
			return r.emit(map[string]any{"assets": snap.Assets, "total": len(snap.Assets)}, "balance.assets")
		}
		for _, ast := range snap.Assets {
			fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\n", ast.AssetID, ast.Name, ast.AssetClass, cli.FormatMinor(ast.MarketValueMinor, "CNY"), ast.ValuationStatus)
		}
		fmt.Fprintf(r.stdout, "共 %d 项资产\n", len(snap.Assets))
		return cli.ExitOK
	case "liabilities":
		if r.json {
			return r.emit(map[string]any{"liabilities": snap.Liabilities, "total": len(snap.Liabilities)}, "balance.liabilities")
		}
		for _, lia := range snap.Liabilities {
			fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\n", lia.LiabilityID, lia.Name, lia.Type, cli.FormatOptionalMinor(lia.BalanceMinor, "CNY"), lia.LinkStatus)
		}
		fmt.Fprintf(r.stdout, "共 %d 项负债\n", len(snap.Liabilities))
		return cli.ExitOK
	case "health":
		if r.json {
			return r.emit(map[string]any{"health": snap.Health, "thresholds": snap.Thresholds}, "balance.health")
		}
		for _, h := range snap.Health {
			fmt.Fprintf(r.stdout, "%s (%s)\t净资产=%s\t流动=%s\t评级=%s\n", h.Key, h.Label, cli.FormatMinor(h.Metrics.NetWorthMinor, "CNY"), cli.FormatMinor(h.Metrics.LiquidMinor, "CNY"), h.Metrics.Worst)
		}
		return cli.ExitOK
	}
	return cli.ExitOK
}

// --- goals: list|simulate|coordinate|baseline ---

func (r *completeRunner) cmdGoals(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args[:1]) {
		r.usage("goals")
		return cli.ExitOK
	}
	switch args[0] {
	case "list":
		return r.goalsList(ctx, args[1:])
	case "simulate":
		return r.goalsSimulate(ctx, args[1:])
	case "coordinate":
		return r.goalsCoordinate(ctx, args[1:])
	case "baseline":
		return r.goalsBaseline(ctx, args[1:])
	default:
		r.usage("goals")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 goals 子命令"))
	}
}

func (r *completeRunner) goalsList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("goals list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var status string
	var limit int
	fs.StringVar(&status, "status", "", "status filter")
	fs.IntVar(&limit, "limit", 50, "limit")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("goals") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "goals list 不接受位置参数"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	res, err := a.ListGoals(ctx, app.ListGoalsQuery{Status: status, Limit: limit})
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(res, "goals.list")
	}
	for _, g := range res.Items {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\tP%d\t%s\n", g.GoalID, g.Name, g.Status, cli.FormatOptionalMinor(g.TargetAmountMinor, g.Currency), g.PriorityRank, g.TargetDate)
	}
	fmt.Fprintf(r.stdout, "共 %d 个目标\n", res.Total)
	return cli.ExitOK
}

func (r *completeRunner) goalsSimulate(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("goals simulate", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var paceMinor int64
	var paceYuan string
	var annualRate float64
	fs.Int64Var(&paceMinor, "pace-minor", 0, "monthly savings pace in minor units")
	fs.StringVar(&paceYuan, "pace", "", "monthly savings pace in yuan")
	fs.Float64Var(&annualRate, "annual-rate", 0, "annual return rate")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("goals") }); handled {
		return code
	}
	if fs.NArg() != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "goals simulate 需要 <goal-id>"))
	}
	if paceMinor == 0 && strings.TrimSpace(paceYuan) != "" {
		v, err := cli.ParseYuanToMinor(paceYuan)
		if err != nil {
			return r.fail(err)
		}
		paceMinor = v
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	svc, err := a.BuildLivePlanningService(ctx)
	if err != nil {
		return r.fail(err)
	}
	env := svc.SimulateEnvelope(fs.Arg(0), paceMinor, annualRate)
	if env.State == model.StateError && env.Error != nil {
		return r.fail(app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
	}
	if r.json {
		return r.emit(env.Data, "goals.simulate", fs.Arg(0))
	}
	proj := "—"
	if env.Data.ProjectedDate != nil {
		proj = *env.Data.ProjectedDate
	}
	fmt.Fprintf(r.stdout, "目标 %s 模拟: 月储蓄=%s 年化=%.2f%% 预计达成=%s on_time=%t\n",
		env.Data.GoalID, cli.FormatMinor(env.Data.PaceMinor, "CNY"), env.Data.AnnualRate*100, proj, env.Data.OnTime)
	return cli.ExitOK
}

func (r *completeRunner) goalsCoordinate(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("goals coordinate", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var inputFile string
	var incomeMinor, outflowMinor, debtMinor, emergencyMinor int64
	var allocRatio, annualRate float64
	fs.StringVar(&inputFile, "input-file", "", "optional JSON CoordinateInput file")
	fs.Int64Var(&incomeMinor, "income-minor", -1, "monthly income minor")
	fs.Int64Var(&outflowMinor, "outflow-minor", -1, "monthly outflow minor")
	fs.Int64Var(&debtMinor, "debt-service-minor", -1, "monthly debt service minor")
	fs.Int64Var(&emergencyMinor, "emergency-minor", -1, "emergency fund minor")
	fs.Float64Var(&allocRatio, "allocation-ratio", 0, "investment allocation ratio")
	fs.Float64Var(&annualRate, "annual-rate", 0, "investment annual rate")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("goals") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "goals coordinate 不接受位置参数"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	svc, err := a.BuildLivePlanningService(ctx)
	if err != nil {
		return r.fail(err)
	}
	var in planning.CoordinateInput
	if strings.TrimSpace(inputFile) != "" {
		raw, err := os.ReadFile(filepath.Clean(inputFile))
		if err != nil {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
		}
		if err := json.Unmarshal(raw, &in); err != nil {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "input-file JSON 无效"))
		}
	} else {
		screen, err := svc.Goals()
		if err != nil {
			return r.fail(err)
		}
		in = planning.CoordinateInput{
			IncomeMinor:      screen.Profile.IncomeMinor,
			OutflowMinor:     screen.Profile.ExpenseMinor,
			DebtServiceMinor: screen.Profile.DebtServiceMinor,
			Investment:       planning.CoordinateInvestment{AllocationRatio: allocRatio, AnnualRate: annualRate},
		}
		for _, g := range screen.Goals {
			in.Goals = append(in.Goals, planning.CoordinateGoalInput{
				GoalID:     g.GoalID,
				Enabled:    true,
				Priority:   g.PriorityRank,
				TargetDate: g.TargetDate,
				PaceMinor:  g.Pace.VMinor,
			})
		}
	}
	if incomeMinor >= 0 {
		in.IncomeMinor = incomeMinor
	}
	if outflowMinor >= 0 {
		in.OutflowMinor = outflowMinor
	}
	if debtMinor >= 0 {
		in.DebtServiceMinor = debtMinor
	}
	if emergencyMinor >= 0 {
		in.EmergencyFundMinor = emergencyMinor
	}
	env := svc.CoordinateEnvelope(in)
	if env.State == model.StateError && env.Error != nil {
		return r.fail(app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
	}
	if r.json {
		return r.emit(env.Data, "goals.coordinate")
	}
	fmt.Fprintf(r.stdout, "多目标协调: state=%s feasibility=%s allocations=%d conflicts=%d\n",
		env.Data.State, env.Data.Feasibility.Tier, len(env.Data.Allocation), len(env.Data.Conflicts))
	return cli.ExitOK
}

func (r *completeRunner) goalsBaseline(ctx context.Context, args []string) int {
	sub := "get"
	rest := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub = args[0]
		rest = args[1:]
	}
	if hasCompleteHelp(args) {
		r.usage("goals")
		return cli.ExitOK
	}
	switch sub {
	case "get":
		fs := flag.NewFlagSet("goals baseline get", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		if handled, code := r.parseCompleteFlags(fs, rest, nil, func() { r.usage("goals") }); handled {
			return code
		}
		if fs.NArg() != 0 {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "goals baseline get 不接受位置参数"))
		}
		a, closeFn, err := r.open()
		if err != nil {
			return r.fail(err)
		}
		defer closeFn()
		b, err := a.GetPlanningBaseline(ctx)
		if err != nil {
			return r.fail(err)
		}
		if r.json {
			return r.emit(b, "goals.baseline")
		}
		fmt.Fprintf(r.stdout, "基线(%s): 收入=%s 支出=%s 月供=%s\n",
			b.Currency, formatMinorPointer(b.MonthlyIncomeMinor), formatMinorPointer(b.MonthlyExpenseMinor), formatMinorPointer(b.MonthlyDebtServiceMinor))
		return cli.ExitOK
	case "set":
		fs := flag.NewFlagSet("goals baseline set", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		var incMinor, expMinor, debtMinor int64
		var currency, note, idem string
		var dry, yes bool
		fs.Int64Var(&incMinor, "income-minor", 0, "monthly income minor")
		fs.Int64Var(&expMinor, "expense-minor", -1, "monthly expense minor")
		fs.Int64Var(&debtMinor, "debt-service-minor", -1, "monthly debt service minor")
		fs.StringVar(&currency, "currency", "CNY", "currency")
		fs.StringVar(&note, "note", "", "note")
		fs.StringVar(&idem, "idempotency-key", "", "idempotency key")
		fs.BoolVar(&dry, "dry-run", false, "preview only")
		fs.BoolVar(&yes, "yes", false, "write")
		if handled, code := r.parseCompleteFlags(fs, rest, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("goals") }); handled {
			return code
		}
		if fs.NArg() != 0 || incMinor <= 0 {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "goals baseline set 需要 --income-minor > 0"))
		}
		var expPtr, debtPtr *int64
		if expMinor >= 0 {
			expPtr = &expMinor
		}
		if debtMinor >= 0 {
			debtPtr = &debtMinor
		}
		key := strings.TrimSpace(idem)
		if key == "" {
			key = cli.NewIdempotencyKey("goals-baseline", r.now())
		}
		if dry || !yes {
			preview := map[string]any{
				"dry_run":                    true,
				"action":                     app.ActionGoalBaselineUpdate,
				"monthly_income_minor":       incMinor,
				"monthly_expense_minor":      expPtr,
				"monthly_debt_service_minor": debtPtr,
				"currency":                   currency,
				"idempotency_key":            key,
			}
			if r.json {
				return r.emit(preview, "goals.baseline.set; dry_run=true")
			}
			fmt.Fprintf(r.stdout, "[DRY-RUN] 将更新规划收支基线（收入 %s）。未落库。\n", cli.FormatMinor(incMinor, currency))
			return cli.ExitOK
		}
		a, closeFn, err := r.open()
		if err != nil {
			return r.fail(err)
		}
		defer closeFn()
		saved, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{
			IdempotencyKey:          key,
			ActorType:               "user",
			ActorID:                 "cli-user",
			Entrypoint:              "cli",
			MonthlyIncomeMinor:      &incMinor,
			MonthlyExpenseMinor:     expPtr,
			MonthlyDebtServiceMinor: debtPtr,
			Currency:                currency,
			Note:                    note,
		})
		if err != nil {
			return r.fail(err)
		}
		if r.json {
			return r.emit(saved, "goals.baseline.set", saved.BaselineID)
		}
		fmt.Fprintf(r.stdout, "规划基线已保存（收入 %s）\n", cli.FormatOptionalMinor(saved.MonthlyIncomeMinor, saved.Currency))
		return cli.ExitOK
	case "clear":
		fs := flag.NewFlagSet("goals baseline clear", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		var dry, yes bool
		fs.BoolVar(&dry, "dry-run", false, "preview only")
		fs.BoolVar(&yes, "yes", false, "clear")
		if handled, code := r.parseCompleteFlags(fs, rest, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("goals") }); handled {
			return code
		}
		if dry || !yes {
			if r.json {
				return r.emit(map[string]any{"dry_run": true, "action": app.ActionGoalBaselineClear}, "goals.baseline.clear; dry_run=true")
			}
			fmt.Fprintln(r.stdout, "[DRY-RUN] 将清除手动规划收支基线。未落库。")
			return cli.ExitOK
		}
		a, closeFn, err := r.open()
		if err != nil {
			return r.fail(err)
		}
		defer closeFn()
		if err := a.ClearPlanningBaseline(ctx, store.AuditActor{ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"}); err != nil {
			return r.fail(err)
		}
		if r.json {
			return r.emit(map[string]any{"cleared": true}, "goals.baseline.clear")
		}
		fmt.Fprintln(r.stdout, "手动规划基线已清除")
		return cli.ExitOK
	default:
		r.usage("goals")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 goals baseline 子命令"))
	}
}

// --- shock: preview ---

func (r *completeRunner) cmdShock(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args[:1]) {
		r.usage("shock")
		return cli.ExitOK
	}
	if args[0] != "preview" {
		r.usage("shock")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 shock 子命令（仅支持 preview）"))
	}
	fs := flag.NewFlagSet("shock preview", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var stopMonths, fixedPct int
	var oneOffMinor int64
	var cuts stringListFlag
	fs.IntVar(&stopMonths, "income-stop-months", 0, "income stop months (0..12)")
	fs.Int64Var(&oneOffMinor, "one-off-minor", 0, "one-off shock in minor units")
	fs.IntVar(&fixedPct, "fixed-cost-pct", 0, "fixed cost increase percent (0..50)")
	fs.Var(&cuts, "cut", "discretionary category to cut (repeatable or comma-separated)")
	if handled, code := r.parseCompleteFlags(fs, args[1:], nil, func() { r.usage("shock") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "shock preview 不接受位置参数"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	svc, err := a.BuildLiveShockService(ctx)
	if err != nil {
		return r.fail(err)
	}
	env := svc.ShockRunwayEnvelope(planning.ShockInput{
		IncomeStopMonths: stopMonths,
		OneOffMinor:      oneOffMinor,
		FixedCostPct:     fixedPct,
		CutCategories:    cuts,
	})
	if env.State == model.StateError && env.Error != nil {
		return r.fail(app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
	}
	if r.json {
		return r.emit(env.Data, env.DataScope, env.Refs...)
	}
	runway := "∞"
	if env.Data.RunwayMonthsJSON != nil {
		runway = fmt.Sprintf("%.1f 个月", *env.Data.RunwayMonthsJSON)
	}
	fmt.Fprintf(r.stdout, "压力测试 (%s): 流动资金=%s 刚性月支=%s 月缺口=%s 续航=%s\n",
		env.Data.State,
		cli.FormatMinor(env.Data.LiquidMinor, "CNY"),
		cli.FormatMinor(env.Data.RigidMonthlyMinor, "CNY"),
		cli.FormatMinor(env.Data.MonthlyGapMinor, "CNY"),
		runway,
	)
	return cli.ExitOK
}
