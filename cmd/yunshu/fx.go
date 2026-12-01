package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
)

func (r *completeRunner) cmdFX(ctx context.Context, args []string) int {
	if hasCompleteHelp(args) {
		r.usage("fx")
		return cli.ExitOK
	}
	if len(args) == 0 {
		r.usage("fx")
		return cli.ExitOK
	}
	switch args[0] {
	case "list":
		return r.fxList(ctx, args[1:])
	case "record":
		return r.fxRecord(ctx, args[1:])
	default:
		r.usage("fx")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 fx 子命令"))
	}
}

func (r *completeRunner) fxList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("fx list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var base, quote string
	fs.StringVar(&base, "base", "", "base currency")
	fs.StringVar(&quote, "quote", "", "quote currency")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("fx") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "fx list 不接受位置参数"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	snapshots, err := a.ListFXSnapshots(ctx, base, quote)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(snapshots, "fx.list")
	}
	for _, snapshot := range snapshots {
		fmt.Fprintf(r.stdout, "%s\t%s/%s\t%d/%d\t%s\t%s\n", snapshot.SnapshotID, snapshot.BaseCurrency, snapshot.QuoteCurrency, snapshot.RateNum, snapshot.RateDen, snapshot.RateRef, snapshot.RateTimestamp)
	}
	fmt.Fprintf(r.stdout, "共 %d 条\n", len(snapshots))
	return cli.ExitOK
}

func (r *completeRunner) fxRecord(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("fx record", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var req app.FXSnapshotWriteRequest
	var dry, yes bool
	fs.StringVar(&req.BaseCurrency, "base", "", "base currency")
	fs.StringVar(&req.QuoteCurrency, "quote", "", "quote currency")
	fs.Int64Var(&req.RateNum, "rate-num", 0, "rate numerator")
	fs.Int64Var(&req.RateDen, "rate-den", 0, "rate denominator")
	fs.StringVar(&req.RateRef, "rate-ref", "", "rate reference")
	fs.StringVar(&req.RateTimestamp, "rate-timestamp", "", "RFC3339 rate timestamp")
	fs.Int64Var(&req.StaleAfterSeconds, "stale-after", 86400, "stale-after seconds")
	fs.StringVar(&req.IdempotencyKey, "idempotency-key", "", "idempotency key")
	fs.StringVar(&req.Reason, "reason", "", "reason")
	fs.BoolVar(&dry, "dry-run", false, "preview only")
	fs.BoolVar(&yes, "yes", false, "write")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("fx") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "fx record 不接受位置参数"))
	}
	if strings.TrimSpace(req.BaseCurrency) == "" || strings.TrimSpace(req.QuoteCurrency) == "" || req.RateNum <= 0 || req.RateDen <= 0 || strings.TrimSpace(req.RateRef) == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "fx record 需要 --base、--quote、--rate-num、--rate-den 和 --rate-ref"))
	}
	if req.StaleAfterSeconds <= 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--stale-after 必须大于 0"))
	}
	if strings.TrimSpace(req.RateTimestamp) == "" {
		req.RateTimestamp = r.now().UTC().Format(time.RFC3339)
	}
	if strings.TrimSpace(req.IdempotencyKey) == "" {
		req.IdempotencyKey = cli.NewIdempotencyKey("fx-record", r.now())
	}
	if dry || !yes {
		preview := map[string]any{
			"dry_run":             true,
			"action":              app.ActionFXSnapshotRecord,
			"base_currency":       req.BaseCurrency,
			"quote_currency":      req.QuoteCurrency,
			"rate_num":            req.RateNum,
			"rate_den":            req.RateDen,
			"rate_ref":            req.RateRef,
			"rate_timestamp":      req.RateTimestamp,
			"stale_after_seconds": req.StaleAfterSeconds,
			"idempotency_key":     req.IdempotencyKey,
		}
		if r.json {
			return r.emit(preview, "fx.record; dry_run=true")
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] 将记录 %s/%s 汇率 %d/%d（%s）。未落库。\n", req.BaseCurrency, req.QuoteCurrency, req.RateNum, req.RateDen, req.RateRef)
		return cli.ExitOK
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	req.ActorType = "user"
	req.ActorID = "cli-user"
	req.Entrypoint = "cli"
	result, err := a.RecordFXSnapshot(ctx, req)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(result, "fx.record", result.SnapshotID, result.AuditID)
	}
	fmt.Fprintf(r.stdout, "汇率快照 %s 已记录，审计 %s\n", result.SnapshotID, result.AuditID)
	return cli.ExitOK
}
