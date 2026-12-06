package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"slices"
	"strconv"
	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
)

const v20Usage = `account balances [--as-of DATE]
account reconcile --account-id ID --actual-balance-minor N --as-of-date DATE [--mode snapshot_only|adjustment_entry]
account transfer --from-account-id ID --to-account-id ID --amount-minor N --business-date DATE [--currency CNY]
invest portfolio [--as-of DATE]
invest trade --instrument-id ID --trade-type TYPE --quantity-decimal Q --amount-minor N --trade-date DATE
invest refresh [--instrument-id ID]
quick "中文句子" [--dry-run | --yes]
tags list [--include-archived]
tags add --name NAME [--color-token TOKEN]
写入使用 --yes 和可选 --idempotency-key KEY。`

func (r *completeRunner) cmdV20(ctx context.Context, args []string) int {
	group := args[0]
	args = args[1:]
	if hasCompleteHelp(args) || (group != "quick" && len(args) == 0) {
		fmt.Fprintln(r.stdout, v20Usage)
		return cli.ExitOK
	}
	op := group
	if group != "quick" {
		op += " " + args[0]
		args = args[1:]
	}
	fs := flag.NewFlagSet(op, flag.ContinueOnError)
	fs.SetOutput(r.stderr)
	yes := fs.Bool("yes", false, "commit")
	dry := fs.Bool("dry-run", false, "preview")
	key := fs.String("idempotency-key", "", "replay key")
	var asOf, id, name, color string
	var archived bool
	var reconcile app.AccountReconcileRequest
	var transfer app.TransferCreateRequest
	var trade app.InvestmentTradeRequest
	var toAmount, price string
	switch op {
	case "account balances", "invest portfolio":
		fs.StringVar(&asOf, "as-of", "", "date")
	case "account reconcile":
		fs.StringVar(&reconcile.AccountID, "account-id", "", "account")
		fs.Int64Var(&reconcile.ActualBalanceMinor, "actual-balance-minor", 0, "observed balance")
		fs.StringVar(&reconcile.AsOfDate, "as-of-date", "", "date")
		fs.StringVar(&reconcile.Mode, "mode", "snapshot_only", "mode")
	case "account transfer":
		fs.StringVar(&transfer.FromAccountID, "from-account-id", "", "debit account")
		fs.StringVar(&transfer.ToAccountID, "to-account-id", "", "credit account")
		fs.Int64Var(&transfer.AmountMinor, "amount-minor", 0, "amount")
		fs.Int64Var(&transfer.FeeMinor, "fee-minor", 0, "fee")
		fs.StringVar(&transfer.Currency, "currency", "CNY", "currency")
		fs.StringVar(&transfer.BusinessDate, "business-date", "", "date")
		fs.StringVar(&transfer.ToCurrency, "to-currency", "", "received currency")
		fs.StringVar(&toAmount, "to-amount-minor", "", "received amount")
		fs.StringVar(&transfer.Kind, "kind", "transfer", "kind")
	case "invest trade":
		fs.StringVar(&trade.InstrumentID, "instrument-id", "", "instrument")
		fs.StringVar(&trade.TradeType, "trade-type", "", "type")
		fs.StringVar(&trade.TradeDate, "trade-date", "", "date")
		fs.StringVar(&trade.QuantityDecimal, "quantity-decimal", "", "shares")
		fs.StringVar(&trade.Currency, "currency", "", "currency")
		fs.Int64Var(&trade.AmountMinor, "amount-minor", 0, "gross amount")
		fs.Int64Var(&trade.FeeMinor, "fee-minor", 0, "fee")
		fs.StringVar(&price, "unit-price-minor", "", "unit price")
	case "invest refresh":
		fs.StringVar(&id, "instrument-id", "", "instrument")
	case "tags list":
		fs.BoolVar(&archived, "include-archived", false, "include archived")
	case "tags add":
		fs.StringVar(&name, "name", "", "tag name")
		fs.StringVar(&color, "color-token", "", "color")
	case "quick":
	default:
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知命令 "+op))
	}
	if err := fs.Parse(reorderComplete(args, map[string]bool{"yes": true, "dry-run": true, "include-archived": true})); err != nil {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	if op == "quick" && fs.NArg() != 1 || op != "quick" && fs.NArg() != 0 || *yes && *dry {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "参数不匹配"))
	}
	set := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { set[f.Name] = true })
	if op == "account reconcile" && !set["actual-balance-minor"] || op == "invest trade" && !set["amount-minor"] {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "缺少金额参数"))
	}
	for _, v := range []struct {
		raw  string
		dest **int64
	}{{toAmount, &transfer.ToAmountMinor}, {price, &trade.UnitPriceMinor}} {
		if v.raw != "" {
			n, err := strconv.ParseInt(v.raw, 10, 64)
			if err != nil {
				return r.fail(app.NewError(app.CodeInvalidArgument, false, "金额必须是整数"))
			}
			*v.dest = &n
		}
	}
	level := "R"
	switch op {
	case "account reconcile", "account transfer", "invest trade", "quick":
		if *yes {
			level = "C"
		}
	case "tags add":
		if *yes {
			level = "D"
		}
	case "invest refresh":
		if !*dry {
			level = "D"
		}
	}
	if auth := r.auth; auth != nil && auth.Authenticated {
		if !slices.Contains(auth.EffectiveScopes, level) || len(auth.AccountIDs) > 0 {
			return r.fail(app.NewError(app.CodePermissionDenied, false, "CLI 凭据范围不允许此操作"))
		}
	}
	a, closeDB, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeDB()
	if *key == "" {
		*key = "cli-" + model.NewRequestID()
	}
	reconcile.IdempotencyKey = *key
	transfer.IdempotencyKey = *key
	trade.IdempotencyKey = *key
	var data any
	switch op {
	case "account balances":
		data, err = a.ListAccountBalances(ctx, asOf)
	case "invest portfolio":
		data, err = a.InvestmentPortfolio(ctx, asOf)
	case "account reconcile":
		data = reconcile
		if *yes {
			data, err = a.ReconcileAccountBalance(ctx, reconcile)
		}
	case "account transfer":
		data = transfer
		if *yes {
			data, err = a.CreateTransfer(ctx, transfer)
		}
	case "invest trade":
		data = trade
		if *yes {
			data, err = a.RecordInvestmentTrade(ctx, trade)
		}
	case "tags list":
		data, err = a.ListTags(ctx, archived)
	case "tags add":
		req := app.TagUpsertRequest{IdempotencyKey: *key, Name: name, ColorToken: color}
		data = req
		if *yes {
			data, err = a.UpsertTag(ctx, req)
		}
	case "quick":
		if *yes {
			data, err = a.BookQuickEntry(ctx, fs.Arg(0), *key)
		} else {
			data, err = a.ParseQuickEntryText(ctx, app.NLPParseRequest{Text: fs.Arg(0)})
		}
	case "invest refresh":
		ids := []string{}
		if id != "" {
			ids = append(ids, id)
		}
		data = ids
		if !*dry {
			dir, e := r.resolveProxyDir()
			if e != nil {
				return r.fail(e)
			}
			data, err = a.RefreshInvestmentQuotesWithProxy(ctx, ids, dir)
		}
	}
	if err != nil {
		return r.fail(err)
	}
	if !*yes && (op == "tags add" || op == "account reconcile" || op == "account transfer" || op == "invest trade") {
		data = map[string]any{"dry_run": true, "request": data}
	}
	if !r.json {
		enc := json.NewEncoder(r.stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(data); err != nil {
			return r.fail(err)
		}
	}
	return r.emit(data, op)
}
