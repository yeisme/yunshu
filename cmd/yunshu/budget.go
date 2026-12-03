package main

import (
	"context"
	"flag"
	"fmt"
	"io"

	"yunshu/internal/app"
	"yunshu/internal/cli"
)

func (r *completeRunner) cmdBudget(ctx context.Context, args []string) int {
	sub := args[0]
	fs := flag.NewFlagSet("budget "+sub, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var req app.BudgetUpsertRequest
	var month string
	var fromMonth string
	var toMonth string
	var overwrite bool
	switch sub {
	case "list":
	case "status":
		fs.StringVar(&month, "month", r.now().Format("2006-01"), "YYYY-MM")
	case "set":
		fs.StringVar(&req.Scope, "scope", "", "overall|category")
		fs.StringVar(&req.CategoryID, "category", "", "category ID")
		fs.StringVar(&req.Month, "month", "default", "default|YYYY-MM")
		fs.Int64Var(&req.LimitMinor, "limit-minor", 0, "预算上限（分）")
		fs.IntVar(&req.WarnPct, "warn-pct", 80, "预警百分比（1 到 100）")
	case "copy":
		fs.StringVar(&fromMonth, "from", "", "YYYY-MM")
		fs.StringVar(&toMonth, "to", "", "YYYY-MM")
		fs.BoolVar(&overwrite, "overwrite", false, "覆盖目标月份已有预算")
	default:
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 budget 子命令"))
	}
	if handled, code := r.parseCompleteFlags(fs, args[1:], nil, func() { r.usage("budget") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "budget 不接受位置参数"))
	}
	if sub == "set" && req.WarnPct == 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "预算提醒阈值须在 1 到 100 之间"))
	}
	if r.auth != nil && len(r.auth.AccountIDs) > 0 {
		return r.fail(app.NewError(app.CodePermissionDenied, false, "预算需要完整账本的访问权限"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	switch sub {
	case "list":
		items, err := a.ListBudgets(ctx)
		if err != nil {
			return r.fail(err)
		}
		if r.json {
			return r.emit(map[string]any{"items": items, "total": len(items)}, "budget.list")
		}
		for _, b := range items {
			r.printBudget(b)
		}
		fmt.Fprintf(r.stdout, "共 %d 项预算\n", len(items))
	case "set":
		saved, err := a.UpsertBudget(ctx, req)
		if err != nil {
			return r.fail(err)
		}
		if r.json {
			return r.emit(saved, "budget.set", saved.BudgetID)
		}
		r.printBudget(saved)
	case "copy":
		result, err := a.CopyMonthBudgets(ctx, app.CopyMonthBudgetsRequest{
			FromMonth: fromMonth,
			ToMonth:   toMonth,
			Overwrite: overwrite,
		})
		if err != nil {
			return r.fail(err)
		}
		if r.json {
			return r.emit(result, "budget.copy")
		}
		fmt.Fprintf(r.stdout, "已从 %s 复制 %d 项预算至 %s（跳过 %d 项）\n", result.FromMonth, result.CopiedCount, result.ToMonth, result.SkippedCount)
	case "status":
		report, err := a.BudgetStatus(ctx, month)
		if err != nil {
			return r.fail(err)
		}
		if r.json {
			return r.emit(report, "budget.status")
		}
		fmt.Fprintf(r.stdout, "%s 预算：%d 项预警，%d 项超支\n", report.Month, report.WarningCount, report.ExceededCount)
		printProgress := func(label string, p app.BudgetProgress) {
			fmt.Fprintf(r.stdout, "%s\t已用 %s / %s\t剩余 %s\t%s\n", label, cli.FormatMinor(p.SpentMinor, "CNY"), cli.FormatMinor(p.LimitMinor, "CNY"), cli.FormatMinor(p.RemainingMinor, "CNY"), p.Status)
		}
		if report.Overall != nil {
			printProgress("总预算", *report.Overall)
		}
		for _, p := range report.Categories {
			printProgress(p.CategoryName, p)
		}
	}
	return cli.ExitOK
}

func (r *completeRunner) printBudget(b app.BudgetItem) {
	fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\t预警 %d%%\t启用=%t\n", b.BudgetID, b.Month, b.Scope, b.CategoryID, cli.FormatMinor(b.LimitMinor, "CNY"), b.WarnPct, b.Enabled)
}
