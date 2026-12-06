package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"yunshu/internal/app"
	"yunshu/internal/model"
)

const (
	v20Balances   = "yunshu.accounts.balances"
	v20Reconcile  = "yunshu.accounts.reconcile"
	v20Transfer   = "yunshu.accounts.transfer"
	v20Portfolio  = "yunshu.investments.portfolio"
	v20Trade      = "yunshu.investments.trade"
	v20Trades     = "yunshu.investments.trades"
	v20Refresh    = "yunshu.investments.refresh"
	v20Parse      = "yunshu.quick.parse"
	v20Tags       = "yunshu.tags.list"
	v20TagUpsert  = "yunshu.tags.upsert"
	v20SetTags    = "yunshu.tags.set_entry"
	v20Splits     = "yunshu.splits.list"
	v20SaveSplits = "yunshu.splits.save"
)

func v20Tool[A any](name, description, level string, schema map[string]any, call func(context.Context, *Server, A) (any, error)) registeredTool {
	hints := readAnnotations(name)
	if level != "R" {
		hints = writeDAnnotations(name, name == v20Refresh)
		hints.PermissionLevel = level
	}
	if name == v20Parse {
		hints.OpenWorldHint = true
	}
	return registeredTool{def: ToolDefinition{Name: name, Description: description, InputSchema: schema, Annotations: hints}, handler: func(ctx context.Context, s *Server, raw json.RawMessage) callToolResult {
		now := s.now()
		fail := func(err error) callToolResult { return s.errorToolResult(now, name, "v20", err) }
		var args A
		if err := decodeStrictArgs(raw, &args); err != nil {
			return fail(err)
		}
		var fields map[string]json.RawMessage
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &fields); err != nil {
				return fail(err)
			}
		}
		required, _ := schema["required"].([]string)
		for _, key := range required {
			val := fields[key]
			if len(val) == 0 || bytes.Equal(bytes.TrimSpace(val), []byte("null")) {
				return fail(app.NewError(app.CodeInvalidArgument, false, "缺少 "+key))
			}
		}
		result, err := call(ctx, s, args)
		if err != nil {
			return fail(err)
		}
		data, err := v20PublicResult(result, s.policy.AllowSensitive)
		if err != nil {
			return fail(err)
		}
		return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, name, "v20", model.EmptyCoverage(), &data, nil, nil), false)
	}}
}

// Preserve JSON integers while marking ledger-originated free text at the MCP boundary.
func v20PublicResult(value any, sensitive bool) (any, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	var result any
	if err = d.Decode(&result); err != nil {
		return nil, err
	}
	var clean func(string, any) any
	clean = func(key string, v any) any {
		switch x := v.(type) {
		case map[string]any:
			for k, e := range x {
				x[k] = clean(k, e)
			}
		case []any:
			for i, e := range x {
				x[i] = clean(key, e)
			}
		case string:
			switch key {
			case "note", "counterparty", "last4":
				if !sensitive {
					return nil
				}
				return markUntrusted(key, x)
			case "name", "merchant_name", "institution", "symbol", "tag_names", "tokens_matched", "error", "fx_warnings":
				return markUntrusted(key, x)
			}
		}
		return v
	}
	return clean("", result), nil
}

type v20Date struct {
	AsOf string `json:"as_of"`
}
type v20TradeQuery struct {
	InstrumentID string `json:"instrument_id"`
	Limit        int    `json:"limit"`
}
type v20Entry struct {
	EntryID string `json:"entry_id"`
}
type v20Attach struct {
	EntryID        string   `json:"entry_id"`
	TagIDs         []string `json:"tag_ids"`
	IdempotencyKey string   `json:"idempotency_key"`
}
type v20SplitWrite struct {
	EntryID string `json:"entry_id"`
	app.EntrySplitsSaveRequest
}
type v20Finance struct {
	Request           json.RawMessage `json:"request"`
	ConfirmationToken string          `json:"confirmation_token"`
	ExpectedRevision  int             `json:"expected_revision"`
}

func financeTool(name string) bool {
	return name == v20Reconcile || name == v20Transfer || name == v20Trade
}
func financeRequest(action string, raw json.RawMessage) (any, error) {
	switch action {
	case v20Reconcile:
		var r app.AccountReconcileRequest
		err := decodeStrictArgs(raw, &r)
		return r, err
	case v20Transfer:
		var r app.TransferCreateRequest
		err := decodeStrictArgs(raw, &r)
		return r, err
	case v20Trade:
		var r app.InvestmentTradeRequest
		err := decodeStrictArgs(raw, &r)
		return r, err
	}
	return nil, app.NewError(app.CodeInvalidArgument, false, "未知操作")
}
func checkV20Owner(ctx context.Context, s *Server, kind, id string) error {
	if len(s.policy.ResourceScope.AccountIDs) == 0 {
		return nil
	}
	switch kind {
	case "instrument", "entry":
		if s.store == nil {
			return app.NewError(app.CodeStorageUnavailable, true, "无法检查账户范围")
		}
		query := "SELECT account_id FROM investment_instrument WHERE instrument_id=?"
		if kind == "entry" {
			query = "SELECT account_id FROM ledger_entries WHERE entry_id=?"
		}
		var account string
		if err := s.store.WithReadTx(ctx, func(tx *sql.Tx) error { return tx.QueryRowContext(ctx, query, id).Scan(&account) }); err != nil {
			return err
		}
		id = account
	}
	if !s.policy.ResourceScope.AllowsAccount(id) {
		return app.NewError(app.CodePermissionDenied, false, "账户超出会话范围")
	}
	return nil
}
func v20Tools() []registeredTool {
	str := map[string]any{"type": "string"}
	integer := map[string]any{"type": "integer"}
	boolean := map[string]any{"type": "boolean"}
	ids := map[string]any{"type": "array", "items": str}
	date := objectSchema(map[string]any{"as_of": str})
	out := []registeredTool{
		v20Tool(v20Balances, "列出账户余额、估值依据及未知余额。", "R", date, func(ctx context.Context, s *Server, q v20Date) (any, error) {
			return s.app.ListAccountBalances(ctx, q.AsOf)
		}),
		v20Tool(v20Portfolio, "按日期读取持仓、成本、盈亏与资产配置。", "R", date, func(ctx context.Context, s *Server, q v20Date) (any, error) {
			return s.app.InvestmentPortfolio(ctx, q.AsOf)
		}),
		v20Tool(v20Trades, "读取标的的历史成交与作废状态。", "R", objectSchema(map[string]any{"instrument_id": str, "limit": integer}, "instrument_id"), func(ctx context.Context, s *Server, q v20TradeQuery) (any, error) {
			if err := checkV20Owner(ctx, s, "instrument", q.InstrumentID); err != nil {
				return nil, err
			}
			return s.app.ListInvestmentTrades(ctx, q.InstrumentID, q.Limit)
		}),
		v20Tool(v20Refresh, "显式刷新行情；同一标的的相同价格观察只记录一次。", "D", objectSchema(map[string]any{"instrument_ids": ids}, "instrument_ids"), func(ctx context.Context, s *Server, q struct {
			IDs []string `json:"instrument_ids"`
		}) (any, error) {
			dir, err := s.resolveProxyDir()
			if err != nil {
				return nil, err
			}
			return s.app.RefreshInvestmentQuotesWithProxy(ctx, q.IDs, dir)
		}),
		v20Tool(v20Parse, "解析快记；默认使用本地引擎。", "R", objectSchema(map[string]any{"text": str, "use_ai": boolean}, "text"), func(ctx context.Context, s *Server, q app.NLPParseRequest) (any, error) {
			return s.app.ParseQuickEntryText(ctx, q)
		}),
		v20Tool(v20Tags, "列出标签。", "R", objectSchema(map[string]any{"include_archived": boolean}), func(ctx context.Context, s *Server, q struct {
			Archived bool `json:"include_archived"`
		}) (any, error) {
			return s.app.ListTags(ctx, q.Archived)
		}),
		v20Tool(v20TagUpsert, "按名称复用标签或更新指定标签。", "D", objectSchema(map[string]any{"idempotency_key": str, "tag_id": str, "name": str, "color_token": str, "archived": boolean, "expected_revision": integer}, "idempotency_key", "name"), func(ctx context.Context, s *Server, q app.TagUpsertRequest) (any, error) {
			return s.app.UpsertTag(ctx, q)
		}),
		v20Tool(v20SetTags, "替换一笔流水的标签集合。", "D", objectSchema(map[string]any{"entry_id": str, "tag_ids": ids, "idempotency_key": str}, "entry_id", "tag_ids", "idempotency_key"), func(ctx context.Context, s *Server, q v20Attach) (any, error) {
			if err := checkV20Owner(ctx, s, "entry", q.EntryID); err != nil {
				return nil, err
			}
			return s.app.SetEntryTags(ctx, q.EntryID, q.TagIDs, q.IdempotencyKey)
		}),
		v20Tool(v20Splits, "读取流水的分类拆分和 AA 应收。", "R", objectSchema(map[string]any{"entry_id": str}, "entry_id"), func(ctx context.Context, s *Server, q v20Entry) (any, error) {
			if err := checkV20Owner(ctx, s, "entry", q.EntryID); err != nil {
				return nil, err
			}
			return s.app.ListEntrySplits(ctx, q.EntryID)
		}),
		v20Tool(v20SaveSplits, "原子替换流水拆分，金额总和须等于流水金额。", "D", objectSchema(map[string]any{"entry_id": str, "idempotency_key": str, "expected_revision": integer, "splits": map[string]any{"type": "array", "items": objectSchema(map[string]any{"amount_minor": integer, "category_id": str, "is_aa_receivable": boolean, "counterparty": str, "note": str, "reimbursement_id": str, "settled_at": str}, "amount_minor")}}, "entry_id", "idempotency_key", "splits"), func(ctx context.Context, s *Server, q v20SplitWrite) (any, error) {
			if err := checkV20Owner(ctx, s, "entry", q.EntryID); err != nil {
				return nil, err
			}
			return s.app.SaveEntrySplits(ctx, q.EntryID, q.EntrySplitsSaveRequest)
		}),
	}
	finance := []struct {
		name   string
		schema map[string]any
	}{
		{v20Transfer, objectSchema(map[string]any{"idempotency_key": str, "from_account_id": str, "to_account_id": str, "amount_minor": integer, "currency": str, "business_date": str, "to_amount_minor": integer, "to_currency": str, "fee_minor": integer, "kind": str, "note": str}, "idempotency_key", "from_account_id", "to_account_id", "amount_minor", "currency", "business_date")},
		{v20Reconcile, objectSchema(map[string]any{"idempotency_key": str, "account_id": str, "actual_balance_minor": integer, "as_of_date": str, "mode": str, "note": str, "expected_revision": integer}, "idempotency_key", "account_id", "actual_balance_minor", "as_of_date", "mode")},
		{v20Trade, objectSchema(map[string]any{"idempotency_key": str, "instrument_id": str, "trade_type": str, "trade_date": str, "quantity_decimal": str, "unit_price_minor": integer, "amount_minor": integer, "fee_minor": integer, "currency": str, "linked_entry_id": str, "note": str}, "idempotency_key", "instrument_id", "trade_type", "trade_date", "amount_minor")},
	}
	for _, f := range finance {
		schema := objectSchema(map[string]any{"request": f.schema, "confirmation_token": str, "expected_revision": integer}, "request")
		out = append(out, v20Tool(f.name, "记录已审核的本地财务操作。一次性令牌由本机 yunshu-mcp --issue-confirm-token --action "+f.name+" --target '<request JSON>' --expected-revision 1 签发。", "C", schema, func(ctx context.Context, s *Server, q v20Finance) (any, error) {
			r, err := financeRequest(f.name, q.Request)
			if err != nil {
				return nil, err
			}
			switch p := r.(type) {
			case app.TransferCreateRequest:
				for _, id := range []string{p.FromAccountID, p.ToAccountID} {
					if err := checkV20Owner(ctx, s, "account", id); err != nil {
						return nil, err
					}
				}
			case app.AccountReconcileRequest:
				err = checkV20Owner(ctx, s, "account", p.AccountID)
			case app.InvestmentTradeRequest:
				err = checkV20Owner(ctx, s, "instrument", p.InstrumentID)
				if err == nil && p.LinkedEntryID != nil {
					err = checkV20Owner(ctx, s, "entry", *p.LinkedEntryID)
				}
			}
			if err != nil {
				return nil, err
			}
			if q.ConfirmationToken == "" {
				return nil, app.NewError(app.CodeConfirmationRequired, false, fmt.Sprintf("请在本机核对 %s 的 request 并签发一次性确认令牌", f.name))
			}
			return s.app.ApplyFinanceApproval(ctx, r, q.ConfirmationToken, q.ExpectedRevision)
		}))
	}
	return out
}
