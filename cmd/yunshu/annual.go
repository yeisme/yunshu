package main

import (
	"context"
	"flag"
	"io"

	"yunshu/internal/app"
	"yunshu/internal/cli"
)

func (r *completeRunner) cmdAnnual(ctx context.Context, args []string) int {
	if args[0] != "review" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 annual 子命令"))
	}
	fs := flag.NewFlagSet("annual review", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	year := fs.Int("year", r.now().Year(), "YYYY")
	defaultFormat := "markdown"
	if r.json {
		defaultFormat = "json"
	}
	format := fs.String("format", defaultFormat, "json|markdown")
	if handled, code := r.parseCompleteFlags(fs, args[1:], nil, func() { r.usage("annual") }); handled {
		return code
	}
	if fs.NArg() != 0 || (*format != "json" && *format != "markdown") {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "annual review 接受 --year YYYY 和 --format json|markdown"))
	}
	if *format == "json" {
		r.json = true
	}
	if r.auth != nil && len(r.auth.AccountIDs) > 0 {
		return r.fail(app.NewError(app.CodePermissionDenied, false, "年鉴需要完整账本的访问权限"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	report, err := a.BuildAnnualReview(ctx, *year)
	if err != nil {
		return r.fail(err)
	}
	if *format == "markdown" {
		if r.json {
			return r.emit(map[string]string{"markdown": report.Markdown}, "annual.review")
		}
		if _, err := io.WriteString(r.stdout, report.Markdown); err != nil {
			return r.fail(err)
		}
		return cli.ExitOK
	}
	if r.auth != nil && r.auth.Authenticated && !r.auth.AllowSensitive {
		for i := range report.TopMerchants {
			report.TopMerchants[i].Merchant = "[redacted]"
		}
	}
	return r.emit(report, "annual.review")
}
