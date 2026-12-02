package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

const (
	toolCashflowForecast = "yunshu.cashflow.forecast"
	toolBalanceSnapshot  = "yunshu.balance.snapshot"
	toolGoalsList        = "yunshu.goals.list"
	toolShockPreview     = "yunshu.shock.preview"
)

func v06PlanningTools() []registeredTool {
	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolCashflowForecast,
				Description: "Read-only 30/90-day deterministic cashflow forecast and Safe-to-Spend floor computed from persisted balance anchors, active recurring cashflows, and active subscriptions. Labels are marked untrusted_text. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"as_of":        map[string]any{"type": "string", "description": "YYYY-MM-DD or RFC 3339 timestamp"},
					"horizon_days": map[string]any{"type": "integer", "enum": []int{30, 90}},
					"account_ids":  map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"currency":     map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
				}),
				Annotations: ToolAnnotations{
					Title:             "Forecast Cashflow (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleCashflowForecast,
		},
		{
			def: ToolDefinition{
				Name:        toolBalanceSnapshot,
				Description: "Read-only balance sheet snapshot returning assets, liabilities, net worth series, currency exposure, and financial health indicators. Asset/liability names and notes are marked untrusted_text. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"account_ids":       map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"include_sensitive": map[string]any{"type": "boolean"},
				}),
				Annotations: ToolAnnotations{
					Title:             "Balance Sheet Snapshot (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleBalanceSnapshot,
		},
		{
			def: ToolDefinition{
				Name:        toolGoalsList,
				Description: "Read-only query of persisted financial goals with status filter and pagination limit. Goal names and reasons are marked untrusted_text. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"status": map[string]any{"type": "string", "enum": []string{"all", "draft", "active", "paused", "achieved", "converted", "overdue", "cancelled"}},
					"limit":  map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
				}),
				Annotations: ToolAnnotations{
					Title:             "List Financial Goals (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleGoalsList,
		},
		{
			def: ToolDefinition{
				Name:        toolShockPreview,
				Description: "Read-only shock runway stress test calling BuildLiveShockService and ShockRunwayEnvelope without mutating persisted state. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"income_stop_months": map[string]any{"type": "integer", "minimum": 0, "maximum": 12},
					"one_off_minor":      map[string]any{"type": "integer", "minimum": 0},
					"fixed_cost_pct":     map[string]any{"type": "integer", "minimum": 0, "maximum": 50},
					"cut_categories":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
				}),
				Annotations: ToolAnnotations{
					Title:             "Preview Shock Runway (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleShockPreview,
		},
	}
}

// validateStrictInt64Keys rejects floats, strings, booleans, null, and int64 overflow
// for integer fields while allowing Go structs to use int64/*int64 directly.
func validateStrictInt64Keys(rawArgs json.RawMessage, keys ...string) error {
	trimmed := bytes.TrimSpace(rawArgs)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return nil
	}
	for _, key := range keys {
		raw, exists := obj[key]
		if !exists {
			continue
		}
		tok := strings.TrimSpace(string(raw))
		if tok == "" || tok == "null" {
			return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("%s 必须为整数，不能为 null", key))
		}
		for i := 0; i < len(tok); i++ {
			c := tok[i]
			if i == 0 && c == '-' {
				continue
			}
			if c < '0' || c > '9' {
				return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("%s 必须为精确 int64 整数，收到 %s", key, tok))
			}
		}
		if _, err := strconv.ParseInt(tok, 10, 64); err != nil {
			return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("%s int64 溢出: %s", key, tok))
		}
	}
	return nil
}

func parseAsOfTimestamp(raw string, fallback time.Time) (time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback.In(model.Shanghai), nil
	}
	if len(trimmed) == 10 {
		d, err := time.ParseInLocation(time.DateOnly, trimmed, model.Shanghai)
		if err != nil {
			return time.Time{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("as_of 格式无效: %q", raw))
		}
		return time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 59, 0, model.Shanghai), nil
	}
	t, err := time.Parse(time.RFC3339Nano, trimmed)
	if err != nil {
		return time.Time{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("as_of 必须是 YYYY-MM-DD 或带 offset 的 RFC 3339 时间: %q", raw))
	}
	return t.In(model.Shanghai), nil
}

// --- yunshu.cashflow.forecast ---

type cashflowForecastArgs struct {
	AsOf        string   `json:"as_of,omitempty"`
	HorizonDays *int     `json:"horizon_days,omitempty"`
	AccountIDs  []string `json:"account_ids,omitempty"`
	Currency    string   `json:"currency,omitempty"`
}

type mcpCashflowEvent struct {
	EventDate   string        `json:"event_date"`
	SourceKind  string        `json:"source_kind"`
	SourceID    string        `json:"source_id"`
	Direction   string        `json:"direction"`
	Label       UntrustedText `json:"label"`
	AmountMinor int64         `json:"amount_minor"`
	Currency    string        `json:"currency"`
}

type mcpCashflowForecastData struct {
	Currency             string                 `json:"currency"`
	HorizonDays          int                    `json:"horizon_days"`
	StartingBalanceMinor *int64                 `json:"starting_balance_minor"`
	Days                 []planning.CashflowDay `json:"days"`
	Events               []mcpCashflowEvent     `json:"events"`
	SafeToSpend          planning.SafeToSpend   `json:"safe_to_spend"`
}

func handleCashflowForecast(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	if err := validateStrictInt64Keys(rawArgs, "horizon_days"); err != nil {
		return s.errorToolResult(asOf, "cashflow.forecast", planning.CashflowFormula, err)
	}
	var args cashflowForecastArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "cashflow.forecast", planning.CashflowFormula, err)
	}
	targetAsOf, err := parseAsOfTimestamp(args.AsOf, asOf)
	if err != nil {
		return s.errorToolResult(asOf, "cashflow.forecast", planning.CashflowFormula, err)
	}
	horizon := 30
	if args.HorizonDays != nil {
		horizon = *args.HorizonDays
	}
	if horizon != 30 && horizon != 90 {
		return s.errorToolResult(asOf, "cashflow.forecast", planning.CashflowFormula,
			app.NewError(app.CodeInvalidArgument, false, "horizon_days 仅支持 30 或 90"))
	}
	currency := strings.ToUpper(strings.TrimSpace(args.Currency))
	if currency == "" {
		currency = "CNY"
	}
	if _, ok := model.CurrencyExponent(currency); !ok {
		return s.errorToolResult(asOf, "cashflow.forecast", planning.CashflowFormula,
			app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("不支持的币种: %q", args.Currency)))
	}
	effectiveAccounts, err := s.intersectAccountScope(args.AccountIDs)
	if err != nil {
		return s.errorToolResult(asOf, "cashflow.forecast", planning.CashflowFormula, err)
	}
	if s.store == nil {
		return s.errorToolResult(asOf, "cashflow.forecast", planning.CashflowFormula,
			app.NewError(app.CodeStorageUnavailable, true, "现金流预测未绑定本地存储"))
	}

	acctFilter := map[string]bool{}
	for _, id := range effectiveAccounts {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			acctFilter[trimmed] = true
		}
	}

	src := planning.CashflowSource{DataScope: "cashflow; dataset=real"}
	err = s.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		anchors, err := store.LatestBalanceSnapshotsTx(ctx, tx, targetAsOf.UnixMilli())
		if err != nil {
			return err
		}
		for _, a := range anchors {
			if len(acctFilter) > 0 && !acctFilter[a.AccountID] {
				continue
			}
			src.Anchors = append(src.Anchors, planning.BalanceAnchor{
				SnapshotID:        a.SnapshotID,
				AccountID:         a.AccountID,
				AsOf:              a.AsOf,
				BalanceMinor:      a.BalanceMinor,
				Currency:          a.Currency,
				SourceRef:         a.SourceRef,
				StaleAfterSeconds: a.StaleAfterSeconds,
			})
		}
		recs, err := store.ListActiveRecurringCashflowsTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, rec := range recs {
			endDate, srcRef := "", ""
			if rec.EndDate != nil {
				endDate = *rec.EndDate
			}
			if rec.SourceRef != nil {
				srcRef = *rec.SourceRef
			}
			src.Recurring = append(src.Recurring, planning.RecurringCashflow{
				RecurringID: rec.RecurringID,
				Kind:        rec.Kind,
				Label:       rec.Label,
				AmountMinor: rec.AmountMinor,
				Currency:    rec.Currency,
				Cadence:     rec.Cadence,
				AnchorDate:  rec.AnchorDate,
				EndDate:     endDate,
				Status:      rec.Status,
				SourceRef:   srcRef,
			})
		}
		subs, err := store.ListCashflowSubscriptionsTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, sub := range subs {
			nextRenewal := ""
			if sub.NextRenewalAt != nil {
				nextRenewal = *sub.NextRenewalAt
			}
			src.Subscriptions = append(src.Subscriptions, planning.CashflowSubscription{
				SubscriptionID:  sub.SubscriptionID,
				MerchantName:    sub.MerchantName,
				PriceMinor:      sub.PriceMinor,
				Currency:        sub.Currency,
				BillingPeriod:   sub.BillingPeriod,
				NextRenewalAt:   nextRenewal,
				LifecycleStatus: sub.LifecycleStatus,
			})
		}
		return nil
	})
	if err != nil {
		return s.errorToolResult(asOf, "cashflow.forecast", planning.CashflowFormula, err)
	}

	env := planning.Forecast(src, planning.CashflowQuery{
		AsOf:        targetAsOf.Format(time.RFC3339Nano),
		HorizonDays: horizon,
		Currency:    currency,
	})
	if env.State == model.StateError && env.Error != nil {
		return s.errorToolResult(asOf, "cashflow.forecast", planning.CashflowFormula,
			app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
	}

	events := make([]mcpCashflowEvent, 0, len(env.Data.Events))
	for _, ev := range env.Data.Events {
		events = append(events, mcpCashflowEvent{
			EventDate:   ev.EventDate,
			SourceKind:  ev.SourceKind,
			SourceID:    ev.SourceID,
			Direction:   ev.Direction,
			Label:       markUntrusted("cashflow_label", ev.Label),
			AmountMinor: ev.AmountMinor,
			Currency:    ev.Currency,
		})
	}
	days := env.Data.Days
	if days == nil {
		days = []planning.CashflowDay{}
	}
	data := mcpCashflowForecastData{
		Currency:             env.Data.Currency,
		HorizonDays:          env.Data.HorizonDays,
		StartingBalanceMinor: env.Data.StartingBalanceMinor,
		Days:                 days,
		Events:               events,
		SafeToSpend:          env.Data.SafeToSpend,
	}
	outEnv := makeSuccessEnvelope(targetAsOf, env.State, env.DataScope, env.Formula, env.Coverage, &data, env.Refs, env.Warnings)
	return s.packEnvelopeResult(outEnv, false)
}

// --- yunshu.balance.snapshot ---

type balanceSnapshotArgs struct {
	AccountIDs       []string `json:"account_ids,omitempty"`
	IncludeSensitive bool     `json:"include_sensitive,omitempty"`
}

type mcpAssetValuation struct {
	AssetID            string         `json:"asset_id"`
	Name               UntrustedText  `json:"name"`
	AssetType          string         `json:"asset_type,omitempty"`
	AccountID          string         `json:"account_id,omitempty"`
	AssetClass         string         `json:"asset_class"`
	Liquidity          string         `json:"liquidity"`
	MarketValueMinor   int64          `json:"market_value_minor"`
	CostMinor          *int64         `json:"cost_minor"`
	OriginalCostMinor  *int64         `json:"original_cost_minor,omitempty"`
	ValuationSource    string         `json:"valuation_source"`
	ValuationAt        *string        `json:"valuation_at"`
	StaleAfterDays     *int           `json:"stale_after_days"`
	StaleDays          *int           `json:"stale_days"`
	ValuationStatus    string         `json:"valuation_status"`
	GoalID             *string        `json:"goal_id"`
	AutoInflowMinor    *int64         `json:"auto_inflow_minor"`
	Currency           string         `json:"currency,omitempty"`
	OriginalValueMinor *int64         `json:"original_value_minor,omitempty"`
	FXRateNum          *int64         `json:"fx_rate_num,omitempty"`
	FXRateDen          *int64         `json:"fx_rate_den,omitempty"`
	Note               *UntrustedText `json:"note,omitempty"`
	NoteRedacted       bool           `json:"note_redacted"`
}

type mcpLiability struct {
	LiabilityID            string                `json:"liability_id"`
	AccountID              *string               `json:"account_id,omitempty"`
	Name                   UntrustedText         `json:"name"`
	Type                   string                `json:"type"`
	LinkStatus             string                `json:"link_status"`
	BalanceMinor           *int64                `json:"balance_minor"`
	BilledMinor            *int64                `json:"billed_minor"`
	UnbilledMinor          *int64                `json:"unbilled_minor"`
	UnbilledKnown          bool                  `json:"unbilled_known"`
	ShortTermMinor         *int64                `json:"short_term_minor"`
	OriginalShortTermMinor *int64                `json:"original_short_term_minor,omitempty"`
	AnnualRate             *float64              `json:"annual_rate"`
	Apr                    *float64              `json:"apr"`
	Installment            *planning.Installment `json:"installment"`
	DueOn                  *string               `json:"due_on"`
	Note                   *UntrustedText        `json:"note,omitempty"`
	NoteRedacted           bool                  `json:"note_redacted"`
	Currency               string                `json:"currency,omitempty"`
	OriginalBalanceMinor   *int64                `json:"original_balance_minor,omitempty"`
	FXRateNum              *int64                `json:"fx_rate_num,omitempty"`
	FXRateDen              *int64                `json:"fx_rate_den,omitempty"`
	FXMissing              bool                  `json:"fx_missing,omitempty"`
}

type mcpBalanceSnapshotData struct {
	planning.BalanceSheetScreen
	Assets      []mcpAssetValuation `json:"assets"`
	Liabilities []mcpLiability      `json:"liabilities"`
}

func handleBalanceSnapshot(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "balance-v1"
	var args balanceSnapshotArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "balance.snapshot", formula, err)
	}
	effectiveAccounts, err := s.intersectAccountScope(args.AccountIDs)
	if err != nil {
		return s.errorToolResult(asOf, "balance.snapshot", formula, err)
	}
	snap, err := s.app.BuildBalanceSheetSnapshot(ctx)
	if err != nil {
		return s.errorToolResult(asOf, "balance.snapshot", formula, err)
	}

	acctFilter := map[string]bool{}
	for _, id := range effectiveAccounts {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			acctFilter[trimmed] = true
		}
	}
	showNotes := s.policy.AllowSensitive && args.IncludeSensitive

	assets := make([]mcpAssetValuation, 0, len(snap.Assets))
	refs := make([]string, 0, len(snap.Assets)+len(snap.Liabilities))
	for _, ast := range snap.Assets {
		if len(acctFilter) > 0 && !acctFilter[ast.AccountID] {
			continue
		}
		var note *UntrustedText
		redacted := false
		if strings.TrimSpace(ast.Note) != "" {
			if showNotes {
				u := markUntrusted("asset_note", ast.Note)
				note = &u
			} else {
				redacted = true
			}
		}
		assets = append(assets, mcpAssetValuation{
			AssetID:            ast.AssetID,
			Name:               markUntrusted("asset_name", ast.Name),
			AssetType:          ast.AssetType,
			AccountID:          ast.AccountID,
			AssetClass:         ast.AssetClass,
			Liquidity:          ast.Liquidity,
			MarketValueMinor:   ast.MarketValueMinor,
			CostMinor:          ast.CostMinor,
			OriginalCostMinor:  ast.OriginalCostMinor,
			ValuationSource:    ast.ValuationSource,
			ValuationAt:        ast.ValuationAt,
			StaleAfterDays:     ast.StaleAfterDays,
			StaleDays:          ast.StaleDays,
			ValuationStatus:    ast.ValuationStatus,
			GoalID:             ast.GoalID,
			AutoInflowMinor:    ast.AutoInflowMinor,
			Currency:           ast.Currency,
			OriginalValueMinor: ast.OriginalValueMinor,
			FXRateNum:          ast.FXRateNum,
			FXRateDen:          ast.FXRateDen,
			Note:               note,
			NoteRedacted:       redacted,
		})
		refs = append(refs, ast.AssetID)
	}

	liabilities := make([]mcpLiability, 0, len(snap.Liabilities))
	for _, lia := range snap.Liabilities {
		if len(acctFilter) > 0 {
			if lia.AccountID == nil || !acctFilter[*lia.AccountID] {
				continue
			}
		}
		var note *UntrustedText
		redacted := false
		if strings.TrimSpace(lia.Note) != "" {
			if showNotes {
				u := markUntrusted("liability_note", lia.Note)
				note = &u
			} else {
				redacted = true
			}
		}
		liabilities = append(liabilities, mcpLiability{
			LiabilityID:            lia.LiabilityID,
			AccountID:              lia.AccountID,
			Name:                   markUntrusted("liability_name", lia.Name),
			Type:                   lia.Type,
			LinkStatus:             lia.LinkStatus,
			BalanceMinor:           lia.BalanceMinor,
			BilledMinor:            lia.BilledMinor,
			UnbilledMinor:          lia.UnbilledMinor,
			UnbilledKnown:          lia.UnbilledKnown,
			ShortTermMinor:         lia.ShortTermMinor,
			OriginalShortTermMinor: lia.OriginalShortTermMinor,
			AnnualRate:             lia.AnnualRate,
			Apr:                    lia.Apr,
			Installment:            lia.Installment,
			DueOn:                  lia.DueOn,
			Note:                   note,
			NoteRedacted:           redacted,
			Currency:               lia.Currency,
			OriginalBalanceMinor:   lia.OriginalBalanceMinor,
			FXRateNum:              lia.FXRateNum,
			FXRateDen:              lia.FXRateDen,
			FXMissing:              lia.FXMissing,
		})
		refs = append(refs, lia.LiabilityID)
	}

	data := mcpBalanceSnapshotData{
		BalanceSheetScreen: snap,
		Assets:             assets,
		Liabilities:        liabilities,
	}
	state := model.StateComplete
	if len(assets) == 0 && len(liabilities) == 0 {
		state = model.StateEmpty
	} else if len(snap.Meta.Warnings) > 0 || snap.Meta.CoverageState == model.StatePartial {
		state = model.StatePartial
	}
	env := makeSuccessEnvelope(asOf, state, "balance.snapshot", formula, model.EmptyCoverage(), &data, refs, snap.Meta.Warnings)
	return s.packEnvelopeResult(env, false)
}

// --- yunshu.goals.list ---

type goalsListArgs struct {
	Status string `json:"status,omitempty"`
	Limit  int    `json:"limit,omitempty"`
}

type mcpGoalSnapshot struct {
	GoalID            string         `json:"goal_id"`
	Name              UntrustedText  `json:"name"`
	Currency          string         `json:"currency"`
	TargetDate        string         `json:"target_date"`
	FundsNeededBy     string         `json:"funds_needed_by"`
	FundsNeededReason *UntrustedText `json:"funds_needed_reason"`
	TargetAmountMinor *int64         `json:"target_amount_minor"`
	PriorityRank      int            `json:"priority_rank"`
	Status            string         `json:"status"`
	SourceID          *string        `json:"source_id,omitempty"`
	Revision          int            `json:"revision"`
	UpdatedAt         *string        `json:"updated_at,omitempty"`
}

type goalsListData struct {
	Items []mcpGoalSnapshot `json:"items"`
	Total int               `json:"total"`
}

func handleGoalsList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "goals-v1"
	if err := validateStrictInt64Keys(rawArgs, "limit"); err != nil {
		return s.errorToolResult(asOf, "goals.list", formula, err)
	}
	var args goalsListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "goals.list", formula, err)
	}
	res, err := s.app.ListGoals(ctx, app.ListGoalsQuery{
		Status: args.Status,
		Limit:  args.Limit,
	})
	if err != nil {
		return s.errorToolResult(asOf, "goals.list", formula, err)
	}
	items := make([]mcpGoalSnapshot, 0, len(res.Items))
	refs := make([]string, 0, len(res.Items))
	for _, g := range res.Items {
		items = append(items, mcpGoalSnapshot{
			GoalID:            g.GoalID,
			Name:              markUntrusted("goal_name", g.Name),
			Currency:          g.Currency,
			TargetDate:        g.TargetDate,
			FundsNeededBy:     g.FundsNeededBy,
			FundsNeededReason: markUntrustedPtr("goal_reason", g.FundsNeededReason),
			TargetAmountMinor: g.TargetAmountMinor,
			PriorityRank:      g.PriorityRank,
			Status:            g.Status,
			SourceID:          g.SourceID,
			Revision:          g.Revision,
			UpdatedAt:         g.UpdatedAt,
		})
		refs = append(refs, g.GoalID)
	}
	state := model.StateComplete
	if res.Total == 0 {
		state = model.StateEmpty
	}
	data := goalsListData{Items: items, Total: res.Total}
	env := makeSuccessEnvelope(asOf, state, "goals.list", formula, model.EmptyCoverage(), &data, refs, nil)
	return s.packEnvelopeResult(env, false)
}

// --- yunshu.shock.preview ---

type shockPreviewArgs struct {
	IncomeStopMonths int      `json:"income_stop_months,omitempty"`
	OneOffMinor      *int64   `json:"one_off_minor,omitempty"`
	FixedCostPct     int      `json:"fixed_cost_pct,omitempty"`
	CutCategories    []string `json:"cut_categories,omitempty"`
}

func handleShockPreview(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "plan-shock-v1"
	if err := validateStrictInt64Keys(rawArgs, "income_stop_months", "one_off_minor", "fixed_cost_pct"); err != nil {
		return s.errorToolResult(asOf, "shock.preview", formula, err)
	}
	var args shockPreviewArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "shock.preview", formula, err)
	}
	var oneOff int64
	if args.OneOffMinor != nil {
		oneOff = *args.OneOffMinor
	}
	svc, err := s.app.BuildLiveShockService(ctx)
	if err != nil {
		return s.errorToolResult(asOf, "shock.preview", formula, err)
	}
	env := svc.ShockRunwayEnvelope(planning.ShockInput{
		IncomeStopMonths: args.IncomeStopMonths,
		OneOffMinor:      oneOff,
		FixedCostPct:     args.FixedCostPct,
		CutCategories:    args.CutCategories,
	})
	if env.Refs == nil {
		env.Refs = []string{}
	}
	if env.Warnings == nil {
		env.Warnings = []string{}
	}
	if env.Coverage.MissingRanges == nil {
		env.Coverage.MissingRanges = []model.DateRange{}
	}
	if env.Coverage.Sources == nil {
		env.Coverage.Sources = []model.CoverageSource{}
	}
	if env.State == model.StateError {
		return s.packEnvelopeResult(env, true)
	}
	return s.packEnvelopeResult(env, false)
}
