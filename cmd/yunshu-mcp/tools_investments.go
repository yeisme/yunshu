package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// investments MCP workflow tool registrations and handlers.
func investmentsWorkflowTools() []registeredTool {
	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolInvestmentsPositions,
				Description: "Read-only query of security positions with valuation timestamps, price sources, and staleness flags. Unknown valuations remain null (never 0). Never executes trades. [permission_level=R; human_confirmation=false]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"as_of":        map[string]any{"type": "string", "description": "YYYY-MM-DD or RFC 3339 snapshot timestamp"},
						"account_ids":  map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
						"symbol":       map[string]any{"type": "string"},
						"include_lots": map[string]any{"type": "boolean"},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Query Investment Positions (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleInvestmentsPositions,
		},
		{
			def: ToolDefinition{
				Name:        toolInvestmentsReconcileDraft,
				Description: "Generate a D-level reconciliation diff draft comparing statement positions against stored holdings. Strictly read-and-diff only; NEVER executes trades, orders, or asset writes. [permission_level=D; human_confirmation=true]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"required":             []string{"account_id", "statement_ref", "observed_positions", "idempotency_key"},
					"properties": map[string]any{
						"account_id":      map[string]any{"type": "string", "minLength": 1},
						"statement_ref":   map[string]any{"type": "string", "minLength": 1, "maxLength": 512},
						"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
						"observed_positions": map[string]any{
							"type":     "array",
							"minItems": 1,
							"items": map[string]any{
								"type":                 "object",
								"additionalProperties": false,
								"required":             []string{"symbol", "quantity_decimal", "currency"},
								"properties": map[string]any{
									"asset_id":           map[string]any{"type": "string"},
									"symbol":             map[string]any{"type": "string", "minLength": 1, "maxLength": 64},
									"quantity_decimal":   map[string]any{"type": "string", "minLength": 1},
									"market_value_minor": map[string]any{"type": "integer", "minimum": 0},
									"currency":           map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
								},
							},
						},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Create Investment Reconcile Diff Draft",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "D",
					HumanConfirmation: true,
				},
			},
			handler: handleInvestmentsReconcileDraft,
		},
		{
			def: ToolDefinition{
				Name:        toolInvestmentsConfirmReconcile,
				Description: "Confirm and apply a staged investment reconciliation diff draft by appending immutable asset_valuation_history rows and updating asset valuation snapshots after verifying holdings have not drifted. NEVER executes trades or mutates ledger entries. Requires single-use confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"draft_id":           map[string]any{"type": "string", "minLength": 1},
					"confirmation_token": map[string]any{"type": "string", "minLength": 1, "description": "Single-use human-issued confirmation token"},
					"expected_revision":  map[string]any{"type": "integer", "minimum": 1},
					"reason":             map[string]any{"type": "string", "maxLength": 1024},
				}, "draft_id", "confirmation_token", "expected_revision"),
				Annotations: ToolAnnotations{
					Title:             "Confirm Investment Reconcile",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    false,
					OpenWorldHint:     false,
					PermissionLevel:   "C",
					HumanConfirmation: true,
				},
			},
			handler: handleInvestmentsConfirmReconcile,
		},
	}
}

type investmentsPositionsArgs struct {
	AsOf        string   `json:"as_of,omitempty"`
	AccountIDs  []string `json:"account_ids,omitempty"`
	Symbol      string   `json:"symbol,omitempty"`
	IncludeLots bool     `json:"include_lots,omitempty"`
}

type investmentsPositionsData struct {
	Positions             []app.InvestmentPosition `json:"positions"`
	ValuationTime         *string                  `json:"valuation_time"`
	PriceSources          []string                 `json:"price_sources"`
	StaleAfter            string                   `json:"stale_after"`
	TradeExecutionAllowed bool                     `json:"trade_execution_allowed"`
}

func handleInvestmentsPositions(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "balance-v1"

	var args investmentsPositionsArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "investments.positions", formula, err)
	}

	effectiveAccounts, err := s.intersectAccountScope(args.AccountIDs)
	if err != nil {
		return s.errorToolResult(asOf, "investments.positions", formula, err)
	}

	res, err := s.app.QueryInvestmentPositions(ctx, app.InvestmentPositionsQuery{
		AsOf:        args.AsOf,
		AccountIDs:  effectiveAccounts,
		Symbol:      args.Symbol,
		IncludeLots: args.IncludeLots,
	})
	if err != nil {
		return s.errorToolResult(asOf, "investments.positions", formula, err)
	}

	refs := make([]string, 0, len(res.Positions))
	for _, p := range res.Positions {
		refs = append(refs, p.AssetID)
	}
	state := model.StateComplete
	warnings := []string{}
	if len(res.Positions) == 0 {
		state = model.StateEmpty
		warnings = append(warnings, "尚未配置证券持仓数据源或无匹配持仓（未知 ≠ 0）")
	} else if res.StaleCount > 0 {
		state = model.StatePartial
		warnings = append(warnings, fmt.Sprintf("有 %d 项持仓估值已过期或缺失（market_value_minor=null 或 stale=true，不伪装实时价）", res.StaleCount))
	}

	scope := fmt.Sprintf("investments.positions; read_only=true; symbol=%s", emptyDash(args.Symbol))
	data := investmentsPositionsData{
		Positions:             res.Positions,
		ValuationTime:         res.ValuationTime,
		PriceSources:          res.PriceSources,
		StaleAfter:            res.StaleAfter,
		TradeExecutionAllowed: false,
	}
	env := makeSuccessEnvelope(res.AsOf, state, scope, formula, res.Coverage, &data, refs, warnings)
	return s.packEnvelopeResult(env, false)
}

// --- D-level: yunshu.investments.reconcile_draft ---

type investmentsReconcileDraftArgs struct {
	AccountID         string                `json:"account_id"`
	StatementRef      string                `json:"statement_ref"`
	ObservedPositions []observedPositionArg `json:"observed_positions"`
	IdempotencyKey    string                `json:"idempotency_key"`
}

type investmentsReconcileDraftData struct {
	DraftID               string                        `json:"draft_id"`
	AccountID             string                        `json:"account_id"`
	StatementRef          UntrustedText                 `json:"statement_ref"`
	Differences           []app.InvestmentReconcileDiff `json:"differences"`
	Evidence              []string                      `json:"evidence"`
	TradeExecutionAllowed bool                          `json:"trade_execution_allowed"`
	RequiredConfirmation  draftConfirmationRequirement  `json:"required_confirmation"`
	Receipt               draftReceipt                  `json:"receipt"`
}

func handleInvestmentsReconcileDraft(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "investments.reconcile_draft; permission=D; diff_only=true; no_trade_execution=true"
	const formula = "balance-v1"

	var args investmentsReconcileDraftArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	acctID := strings.TrimSpace(args.AccountID)
	if acctID != "" && !s.policy.ResourceScope.AllowsAccount(acctID) {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", acctID)))
	}

	obs := make([]app.ObservedPosition, len(args.ObservedPositions))
	for i, op := range args.ObservedPositions {
		var mvPtr *int64
		if op.MarketValueMinor != nil && op.MarketValueMinor.set {
			v := op.MarketValueMinor.value
			mvPtr = &v
		}
		obs[i] = app.ObservedPosition{
			AssetID:          op.AssetID,
			Symbol:           op.Symbol,
			QuantityDecimal:  op.QuantityDecimal,
			MarketValueMinor: mvPtr,
			Currency:         op.Currency,
		}
	}

	res, err := s.app.DraftInvestmentReconcile(ctx, app.InvestmentReconcileDraftRequest{
		AccountID:         args.AccountID,
		StatementRef:      args.StatementRef,
		ObservedPositions: obs,
		IdempotencyKey:    args.IdempotencyKey,
		ActorType:         "agent",
		ActorID:           s.policy.ActorID,
		Entrypoint:        "mcp",
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	warnings := []string{}
	if res.IdempotentReplay {
		warnings = append(warnings, "idempotent_replay=true：复用既有投资对账差异草稿")
	}
	data := investmentsReconcileDraftData{
		DraftID:               res.DraftID,
		AccountID:             res.AccountID,
		StatementRef:          markUntrusted("statement_ref", res.StatementRef),
		Differences:           res.Differences,
		Evidence:              res.Evidence,
		TradeExecutionAllowed: false,
		RequiredConfirmation: draftConfirmationRequirement{
			Required:         true,
			PermissionLevel:  "C",
			ExpectedRevision: 1,
			EntryPoint:       "ui://investments/reconcile/" + res.DraftID,
			CLICommand:       fmt.Sprintf("yunshu investment reconcile %s --dry-run", res.StatementRef),
			Reason:           "仅生成投资持仓差异草稿，不修改资产且不执行任何证券买卖或转账",
		},
		Receipt: draftReceipt{
			AuditID:          res.AuditID,
			IdempotencyKey:   args.IdempotencyKey,
			IdempotentReplay: res.IdempotentReplay,
			AfterHash:        res.AfterHash,
			EventHash:        res.EventHash,
			OccurredAt:       res.OccurredAt,
		},
	}
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.AccountID, res.DraftID, res.AuditID}, warnings)
	return s.packEnvelopeResult(env, false)
}

// --- C-level: yunshu.investments.confirm_reconcile ---

type investmentsConfirmReconcileArgs struct {
	DraftID           string `json:"draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	Reason            string `json:"reason,omitempty"`
}

type investmentsConfirmReconcileData struct {
	DraftID               string                        `json:"draft_id"`
	AccountID             string                        `json:"account_id"`
	StatementRef          UntrustedText                 `json:"statement_ref"`
	Differences           []app.InvestmentReconcileDiff `json:"differences"`
	UpdatedAssetIDs       []string                      `json:"updated_asset_ids"`
	ValuationIDs          []string                      `json:"valuation_ids"`
	TradeExecutionAllowed bool                          `json:"trade_execution_allowed"`
	Receipt               confirmReceipt                `json:"receipt"`
}

func handleInvestmentsConfirmReconcile(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "investments.confirm_reconcile; permission=C; no_trade_execution=true"
	const formula = "balance-v1"

	if err := validateStrictInt64Keys(rawArgs, "expected_revision"); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	var args investmentsConfirmReconcileArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.ConfirmationToken) == "" {
		info := app.BuildConfirmationEntryInfo(app.ActionConfirmInvestmentReconcile, args.DraftID, args.ExpectedRevision)
		return s.errorToolResult(asOf, scope, formula, confirmationRequiredErr(info))
	}

	if len(s.policy.ResourceScope.AccountIDs) > 0 && strings.TrimSpace(args.DraftID) != "" {
		if acctID, err := s.app.GetWorkflowDraftTarget(ctx, args.DraftID, "investment_reconcile"); err == nil {
			if !s.policy.ResourceScope.AllowsAccount(acctID) {
				return s.errorToolResult(asOf, scope, formula,
					app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", acctID)))
			}
		}
	}

	res, err := s.app.ConfirmInvestmentReconcile(ctx, app.ConfirmInvestmentReconcileRequest{
		DraftID:           args.DraftID,
		ConfirmationToken: args.ConfirmationToken,
		ExpectedRevision:  args.ExpectedRevision,
		Reason:            args.Reason,
		ActorType:         "agent",
		ActorID:           s.policy.ActorID,
		Entrypoint:        "mcp",
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	refs := make([]string, 0, 3+len(res.UpdatedAssetIDs)+len(res.ValuationIDs))
	refs = append(refs, res.AccountID, res.DraftID, res.AuditID, res.TokenID)
	refs = append(refs, res.UpdatedAssetIDs...)
	refs = append(refs, res.ValuationIDs...)

	data := investmentsConfirmReconcileData{
		DraftID:               res.DraftID,
		AccountID:             res.AccountID,
		StatementRef:          markUntrusted("statement_ref", res.StatementRef),
		Differences:           res.Differences,
		UpdatedAssetIDs:       res.UpdatedAssetIDs,
		ValuationIDs:          res.ValuationIDs,
		TradeExecutionAllowed: false,
		Receipt: confirmReceipt{
			AuditID:       res.AuditID,
			ChangeID:      res.ChangeID,
			ChangeSeq:     res.ChangeSeq,
			TokenID:       res.TokenID,
			ConfirmedBy:   res.ConfirmedBy,
			BeforeHash:    res.BeforeHash,
			AfterHash:     res.AfterHash,
			PrevEventHash: res.PrevEventHash,
			EventHash:     res.EventHash,
			OccurredAt:    res.OccurredAt,
		},
	}
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, refs, nil)
	return s.packEnvelopeResult(env, false)
}
