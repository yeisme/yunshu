package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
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
		if t := strings.TrimSpace(part); t != "" {
			*s = append(*s, t)
		}
	}
	return nil
}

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
	fs, done, c := r.parse("balance", "balance "+sub, args[1:], nil, nil)
	if done {
		return c
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "balance 不接受位置参数"))
	}
	return r.withApp(func(a *app.App) int {
		snap, err := a.BuildBalanceSheetSnapshot(ctx)
		if err != nil {
			return r.fail(err)
		}
		switch sub {
		case "snapshot":
			return r.emitOrPrint(snap, "balance.snapshot", func() {
				var nw, assets, liab int64
				if len(snap.Health) > 0 {
					m := snap.Health[0].Metrics
					nw, assets, liab = m.NetWorthMinor, m.AssetsMinor, m.LiabilitiesMinor
				}
				fmt.Fprintf(r.stdout, "净资产 %s | 资产 %s (%d 项) | 负债 %s (%d 项)\n", cli.FormatMinor(nw, "CNY"), cli.FormatMinor(assets, "CNY"), len(snap.Assets), cli.FormatMinor(liab, "CNY"), len(snap.Liabilities))
			})
		case "assets":
			return r.emitOrPrint(map[string]any{"assets": snap.Assets, "total": len(snap.Assets)}, "balance.assets", func() {
				for _, ast := range snap.Assets {
					fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\n", ast.AssetID, ast.Name, ast.AssetClass, cli.FormatMinor(ast.MarketValueMinor, "CNY"), ast.ValuationStatus)
				}
				fmt.Fprintf(r.stdout, "共 %d 项资产\n", len(snap.Assets))
			})
		case "liabilities":
			return r.emitOrPrint(map[string]any{"liabilities": snap.Liabilities, "total": len(snap.Liabilities)}, "balance.liabilities", func() {
				for _, lia := range snap.Liabilities {
					fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\n", lia.LiabilityID, lia.Name, lia.Type, cli.FormatOptionalMinor(lia.BalanceMinor, "CNY"), lia.LinkStatus)
				}
				fmt.Fprintf(r.stdout, "共 %d 项负债\n", len(snap.Liabilities))
			})
		default:
			return r.emitOrPrint(map[string]any{"health": snap.Health, "thresholds": snap.Thresholds}, "balance.health", func() {
				for _, h := range snap.Health {
					fmt.Fprintf(r.stdout, "%s (%s)\t净资产=%s\t流动=%s\t评级=%s\n", h.Key, h.Label, cli.FormatMinor(h.Metrics.NetWorthMinor, "CNY"), cli.FormatMinor(h.Metrics.LiquidMinor, "CNY"), h.Metrics.Worst)
				}
			})
		}
	})
}

func (r *completeRunner) cmdGoals(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "goals", args, map[string]subHandler{
		"list":       r.goalsList,
		"simulate":   r.goalsSimulate,
		"coordinate": r.goalsCoordinate,
		"baseline":   r.goalsBaseline,
	})
}

func (r *completeRunner) goalsList(ctx context.Context, args []string) int {
	var status string
	var limit int
	return r.runFlags("goals", "goals list", args, nil, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&status, "status", "", "status")
		fs.IntVar(&limit, "limit", 50, "limit")
	}, func(*flag.FlagSet) int {
		return r.withApp(func(a *app.App) int {
			res, err := a.ListGoals(ctx, app.ListGoalsQuery{Status: status, Limit: limit})
			return r.reply(res, err, "goals.list", func() {
				for _, g := range res.Items {
					fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\tP%d\t%s\n", g.GoalID, g.Name, g.Status, cli.FormatOptionalMinor(g.TargetAmountMinor, g.Currency), g.PriorityRank, g.TargetDate)
				}
				fmt.Fprintf(r.stdout, "共 %d 个目标\n", res.Total)
			})
		})
	})
}

func (r *completeRunner) goalsSimulate(ctx context.Context, args []string) int {
	var paceMinor int64
	var paceYuan string
	var annualRate float64
	return r.runFlags("goals", "goals simulate", args, nil, 1, func(fs *flag.FlagSet) {
		fs.Int64Var(&paceMinor, "pace-minor", 0, "pace minor")
		fs.StringVar(&paceYuan, "pace", "", "pace yuan")
		fs.Float64Var(&annualRate, "annual-rate", 0, "annual rate")
	}, func(fs *flag.FlagSet) int {
		if paceMinor == 0 && strings.TrimSpace(paceYuan) != "" {
			v, err := cli.ParseYuanToMinor(paceYuan)
			if err != nil {
				return r.fail(err)
			}
			paceMinor = v
		}
		return r.withApp(func(a *app.App) int {
			svc, err := a.BuildLivePlanningService(ctx)
			if err != nil {
				return r.fail(err)
			}
			env := svc.SimulateEnvelope(fs.Arg(0), paceMinor, annualRate)
			if env.State == model.StateError && env.Error != nil {
				return r.fail(app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
			}
			return r.emitOrPrint(env.Data, "goals.simulate", func() {
				fmt.Fprintf(r.stdout, "目标 %s 模拟: 月储蓄=%s 年化=%.2f%% 预计达成=%s on_time=%t\n", env.Data.GoalID, cli.FormatMinor(env.Data.PaceMinor, "CNY"), env.Data.AnnualRate*100, derefString(env.Data.ProjectedDate), env.Data.OnTime)
			}, fs.Arg(0))
		})
	})
}

func (r *completeRunner) goalsCoordinate(ctx context.Context, args []string) int {
	var inputFile string
	var inc, out, debt, emer int64
	var allocRatio, annualRate float64
	return r.runFlags("goals", "goals coordinate", args, nil, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&inputFile, "input-file", "", "input JSON")
		fs.Int64Var(&inc, "income-minor", -1, "income")
		fs.Int64Var(&out, "outflow-minor", -1, "outflow")
		fs.Int64Var(&debt, "debt-service-minor", -1, "debt")
		fs.Int64Var(&emer, "emergency-minor", -1, "emergency")
		fs.Float64Var(&allocRatio, "allocation-ratio", 0, "alloc")
		fs.Float64Var(&annualRate, "annual-rate", 0, "rate")
	}, func(*flag.FlagSet) int {
		return r.withApp(func(a *app.App) int {
			svc, err := a.BuildLivePlanningService(ctx)
			if err != nil {
				return r.fail(err)
			}
			var in planning.CoordinateInput
			if strings.TrimSpace(inputFile) != "" {
				if raw, err := os.ReadFile(filepath.Clean(inputFile)); err != nil || json.Unmarshal(raw, &in) != nil {
					return r.invalid("input-file 无效")
				}
			} else {
				screen, err := svc.Goals()
				if err != nil {
					return r.fail(err)
				}
				in = planning.CoordinateInput{IncomeMinor: screen.Profile.IncomeMinor, OutflowMinor: screen.Profile.ExpenseMinor, DebtServiceMinor: screen.Profile.DebtServiceMinor, Investment: planning.CoordinateInvestment{AllocationRatio: allocRatio, AnnualRate: annualRate}}
				for _, g := range screen.Goals {
					in.Goals = append(in.Goals, planning.CoordinateGoalInput{GoalID: g.GoalID, Enabled: true, Priority: g.PriorityRank, TargetDate: g.TargetDate, PaceMinor: g.Pace.VMinor})
				}
			}
			for _, p := range []struct {
				dst *int64
				v   int64
			}{{&in.IncomeMinor, inc}, {&in.OutflowMinor, out}, {&in.DebtServiceMinor, debt}, {&in.EmergencyFundMinor, emer}} {
				if p.v >= 0 {
					*p.dst = p.v
				}
			}
			env := svc.CoordinateEnvelope(in)
			if env.State == model.StateError && env.Error != nil {
				return r.fail(app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
			}
			return r.emitOrPrint(env.Data, "goals.coordinate", func() {
				fmt.Fprintf(r.stdout, "多目标协调: state=%s feasibility=%s allocations=%d conflicts=%d\n", env.Data.State, env.Data.Feasibility.Tier, len(env.Data.Allocation), len(env.Data.Conflicts))
			})
		})
	})
}

func (r *completeRunner) goalsBaseline(ctx context.Context, args []string) int {
	sub, rest := "get", args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub, rest = args[0], args[1:]
	}
	if hasCompleteHelp(args) {
		r.usage("goals")
		return cli.ExitOK
	}
	switch sub {
	case "get":
		fs, done, c := r.parse("goals", "goals baseline get", rest, nil, nil)
		if done {
			return c
		}
		if fs.NArg() != 0 {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "goals baseline get 不接受位置参数"))
		}
		return r.withApp(func(a *app.App) int {
			b, err := a.GetPlanningBaseline(ctx)
			return r.reply(b, err, "goals.baseline", func() {
				fmt.Fprintf(r.stdout, "基线(%s): 收入=%s 支出=%s 月供=%s\n", b.Currency, formatMinorPointer(b.MonthlyIncomeMinor), formatMinorPointer(b.MonthlyExpenseMinor), formatMinorPointer(b.MonthlyDebtServiceMinor))
			})
		})
	case "set":
		var inc, exp, debt int64
		var currency, note, idem string
		var dry, yes bool
		fs, done, c := r.parse("goals", "goals baseline set", rest, map[string]bool{"dry-run": true, "yes": true}, func(fs *flag.FlagSet) {
			fs.Int64Var(&inc, "income-minor", 0, "income")
			fs.Int64Var(&exp, "expense-minor", -1, "expense")
			fs.Int64Var(&debt, "debt-service-minor", -1, "debt")
			fs.StringVar(&currency, "currency", "CNY", "currency")
			fs.StringVar(&note, "note", "", "note")
			fs.StringVar(&idem, "idempotency-key", "", "key")
			fs.BoolVar(&dry, "dry-run", false, "dry")
			fs.BoolVar(&yes, "yes", false, "yes")
		})
		if done {
			return c
		}
		if fs.NArg() != 0 || inc <= 0 {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "goals baseline set 需要 --income-minor > 0"))
		}
		var expPtr, debtPtr *int64
		if exp >= 0 {
			expPtr = &exp
		}
		if debt >= 0 {
			debtPtr = &debt
		}
		if strings.TrimSpace(idem) == "" {
			idem = cli.NewIdempotencyKey("goals-baseline", r.now())
		}
		if dry || !yes {
			prev := map[string]any{"dry_run": true, "action": app.ActionGoalBaselineUpdate, "monthly_income_minor": inc, "monthly_expense_minor": expPtr, "monthly_debt_service_minor": debtPtr, "currency": currency, "idempotency_key": idem}
			return r.emitOrPrint(prev, "goals.baseline.set; dry_run=true", func() {
				fmt.Fprintf(r.stdout, "[DRY-RUN] 将更新规划收支基线（收入 %s）。未落库。\n", cli.FormatMinor(inc, currency))
			})
		}
		return r.withApp(func(a *app.App) int {
			saved, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{IdempotencyKey: idem, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli", MonthlyIncomeMinor: &inc, MonthlyExpenseMinor: expPtr, MonthlyDebtServiceMinor: debtPtr, Currency: currency, Note: note})
			return r.reply(saved, err, "goals.baseline.set", func() {
				fmt.Fprintf(r.stdout, "规划基线已保存（收入 %s）\n", cli.FormatOptionalMinor(saved.MonthlyIncomeMinor, saved.Currency))
			}, saved.BaselineID)
		})
	case "clear":
		var dry, yes bool
		if _, done, c := r.parse("goals", "goals baseline clear", rest, map[string]bool{"dry-run": true, "yes": true}, func(fs *flag.FlagSet) {
			fs.BoolVar(&dry, "dry-run", false, "dry")
			fs.BoolVar(&yes, "yes", false, "yes")
		}); done {
			return c
		}
		if dry || !yes {
			return r.emitOrPrint(map[string]any{"dry_run": true, "action": app.ActionGoalBaselineClear}, "goals.baseline.clear; dry_run=true", func() { fmt.Fprintln(r.stdout, "[DRY-RUN] 将清除手动规划收支基线。未落库。") })
		}
		return r.withApp(func(a *app.App) int {
			return r.reply(map[string]any{"cleared": true}, a.ClearPlanningBaseline(ctx, store.AuditActor{ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"}), "goals.baseline.clear", func() { fmt.Fprintln(r.stdout, "手动规划基线已清除") })
		})
	default:
		r.usage("goals")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 goals baseline 子命令"))
	}
}

func (r *completeRunner) cmdShock(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args[:1]) {
		r.usage("shock")
		return cli.ExitOK
	}
	if args[0] != "preview" {
		r.usage("shock")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 shock 子命令（仅支持 preview）"))
	}
	var stopMonths, fixedPct int
	var oneOffMinor int64
	var cuts stringListFlag
	fs, done, c := r.parse("shock", "shock preview", args[1:], nil, func(fs *flag.FlagSet) {
		fs.IntVar(&stopMonths, "income-stop-months", 0, "months")
		fs.Int64Var(&oneOffMinor, "one-off-minor", 0, "one-off")
		fs.IntVar(&fixedPct, "fixed-cost-pct", 0, "fixed pct")
		fs.Var(&cuts, "cut", "cut category")
	})
	if done {
		return c
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "shock preview 不接受位置参数"))
	}
	return r.withApp(func(a *app.App) int {
		svc, err := a.BuildLiveShockService(ctx)
		if err != nil {
			return r.fail(err)
		}
		env := svc.ShockRunwayEnvelope(planning.ShockInput{IncomeStopMonths: stopMonths, OneOffMinor: oneOffMinor, FixedCostPct: fixedPct, CutCategories: cuts})
		if env.State == model.StateError && env.Error != nil {
			return r.fail(app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
		}
		return r.emitOrPrint(env.Data, env.DataScope, func() {
			runway := "∞"
			if env.Data.RunwayMonthsJSON != nil {
				runway = fmt.Sprintf("%.1f 个月", *env.Data.RunwayMonthsJSON)
			}
			fmt.Fprintf(r.stdout, "压力测试 (%s): 流动资金=%s 刚性月支=%s 月缺口=%s 续航=%s\n", env.Data.State, cli.FormatMinor(env.Data.LiquidMinor, "CNY"), cli.FormatMinor(env.Data.RigidMonthlyMinor, "CNY"), cli.FormatMinor(env.Data.MonthlyGapMinor, "CNY"), runway)
		}, env.Refs...)
	})
}
