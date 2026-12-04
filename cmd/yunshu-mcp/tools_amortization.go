package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// amortization MCP workflow tool registrations and handlers.
func amortizationWorkflowTools() []registeredTool {
	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolAmortizationPreview,
				Description: "Generate a read-only integer-exact amortization schedule for a confirmed entry by method (straight_line|custom), start_date, and end_date with explicit rounding_remainder and preview_hash. [permission_level=R; human_confirmation=false]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"required":             []string{"source_entry_id", "method", "start_date", "end_date"},
					"properties": map[string]any{
						"source_entry_id": map[string]any{"type": "string", "minLength": 1},
						"method":          map[string]any{"type": "string", "enum": []string{"straight_line", "custom"}},
						"start_date":      map[string]any{"type": "string", "description": "YYYY-MM-DD inclusive"},
						"end_date":        map[string]any{"type": "string", "description": "YYYY-MM-DD inclusive"},
						"currency":        map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
						"custom_weights":  map[string]any{"type": "array", "items": map[string]any{"type": "integer", "minimum": 1}},
						"custom_slices": map[string]any{
							"type": "array",
							"items": map[string]any{
								"type":                 "object",
								"additionalProperties": false,
								"required":             []string{"period_start", "period_end", "amount_minor"},
								"properties": map[string]any{
									"period_start":    map[string]any{"type": "string"},
									"period_end":      map[string]any{"type": "string"},
									"amount_minor":    map[string]any{"type": "integer", "minimum": 0},
									"remainder_minor": map[string]any{"type": "integer", "minimum": 0},
									"currency":        map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
								},
							},
						},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Preview Amortization Schedule",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleAmortizationPreview,
		},
		{
			def: ToolDefinition{
				Name:        toolAmortizationDraftApply,
				Description: "Persist a D-level staged amortization schedule draft verified against preview_hash and source entry conservation. Never alters confirmed cash-basis ledger entries. [permission_level=D; human_confirmation=true]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"required":             []string{"preview_hash", "source_entry_id", "schedule", "idempotency_key"},
					"properties": map[string]any{
						"preview_hash":    map[string]any{"type": "string", "minLength": 1},
						"source_entry_id": map[string]any{"type": "string", "minLength": 1},
						"method":          map[string]any{"type": "string", "enum": []string{"straight_line", "custom"}},
						"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
						"schedule": map[string]any{
							"type":     "array",
							"minItems": 1,
							"items": map[string]any{
								"type":                 "object",
								"additionalProperties": false,
								"required":             []string{"period_start", "period_end", "amount_minor"},
								"properties": map[string]any{
									"index":           map[string]any{"type": "integer", "minimum": 0},
									"period_start":    map[string]any{"type": "string"},
									"period_end":      map[string]any{"type": "string"},
									"amount_minor":    map[string]any{"type": "integer", "minimum": 0},
									"remainder_minor": map[string]any{"type": "integer", "minimum": 0},
									"currency":        map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
									"status":          map[string]any{"type": "string"},
								},
							},
						},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Create Amortization Apply Draft",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "D",
					HumanConfirmation: true,
				},
			},
			handler: handleAmortizationDraftApply,
		},
		{
			def: ToolDefinition{
				Name:        toolAmortizationConfirmApply,
				Description: "Confirm and apply a staged amortization schedule draft (marking slices as applied without altering confirmed cash-basis ledger entries). Requires a single-use human-issued confirmation_token and expected_revision matching source entry revision. [permission_level=C; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"draft_id":           map[string]any{"type": "string", "minLength": 1},
					"confirmation_token": map[string]any{"type": "string", "minLength": 1, "description": "Single-use human-issued confirmation token"},
					"expected_revision":  map[string]any{"type": "integer", "minimum": 1},
					"reason":             map[string]any{"type": "string", "maxLength": 1024},
				}, "draft_id", "confirmation_token", "expected_revision"),
				Annotations: ToolAnnotations{
					Title:             "Confirm Amortization Apply",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    false,
					OpenWorldHint:     false,
					PermissionLevel:   "C",
					HumanConfirmation: true,
				},
			},
			handler: handleAmortizationConfirmApply,
		},
	}
}

type amortizationPreviewArgs struct {
	SourceEntryID string                 `json:"source_entry_id"`
	Method        string                 `json:"method"`
	StartDate     string                 `json:"start_date"`
	EndDate       string                 `json:"end_date"`
	Currency      string                 `json:"currency,omitempty"`
	CustomWeights []strictInt64          `json:"custom_weights,omitempty"`
	CustomSlices  []amortizationSliceArg `json:"custom_slices,omitempty"`
}

type amortizationPreviewData struct {
	PreviewHash       string                  `json:"preview_hash"`
	SourceEntryID     string                  `json:"source_entry_id"`
	SourceRevision    int                     `json:"source_revision"`
	Method            string                  `json:"method"`
	Currency          string                  `json:"currency"`
	TotalAmountMinor  int64                   `json:"total_amount_minor"`
	Schedule          []app.AmortizationSlice `json:"schedule"`
	RoundingRemainder int64                   `json:"rounding_remainder"`
	RoundingMode      string                  `json:"rounding_mode"`
	SourceRefs        []string                `json:"source_refs"`
}

func handleAmortizationPreview(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "amort-v1"

	var args amortizationPreviewArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "amortization.preview", formula, err)
	}

	if len(s.policy.ResourceScope.AccountIDs) > 0 && strings.TrimSpace(args.SourceEntryID) != "" {
		if snap, err := s.app.GetEntry(ctx, args.SourceEntryID); err == nil {
			if !s.policy.ResourceScope.AllowsAccount(snap.AccountID) {
				return s.errorToolResult(asOf, "amortization.preview", formula,
					app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", snap.AccountID)))
			}
		}
	}

	var weights []int64
	if len(args.CustomWeights) > 0 {
		weights = make([]int64, len(args.CustomWeights))
		for i, w := range args.CustomWeights {
			weights[i] = w.value
		}
	}
	var customSlices []app.AmortizationSlice
	if len(args.CustomSlices) > 0 {
		customSlices = make([]app.AmortizationSlice, len(args.CustomSlices))
		for i, cs := range args.CustomSlices {
			var rem int64
			if cs.RemainderMinor != nil && cs.RemainderMinor.set {
				rem = cs.RemainderMinor.value
			}
			customSlices[i] = app.AmortizationSlice{
				Index:          i,
				PeriodStart:    cs.PeriodStart,
				PeriodEnd:      cs.PeriodEnd,
				AmountMinor:    cs.AmountMinor.value,
				RemainderMinor: rem,
				Currency:       cs.Currency,
			}
		}
	}

	res, err := s.app.PreviewAmortization(ctx, app.AmortizationPreviewRequest{
		SourceEntryID: args.SourceEntryID,
		Method:        args.Method,
		StartDate:     args.StartDate,
		EndDate:       args.EndDate,
		Currency:      args.Currency,
		CustomWeights: weights,
		CustomSlices:  customSlices,
	})
	if err != nil {
		return s.errorToolResult(asOf, "amortization.preview", formula, err)
	}

	scope := fmt.Sprintf("amortization.preview; entry=%s; method=%s; currency=%s; read_only", res.SourceEntryID, res.Method, res.Currency)
	data := amortizationPreviewData{
		PreviewHash:       res.PreviewHash,
		SourceEntryID:     res.SourceEntryID,
		SourceRevision:    res.SourceRevision,
		Method:            res.Method,
		Currency:          res.Currency,
		TotalAmountMinor:  res.TotalAmountMinor,
		Schedule:          res.Schedule,
		RoundingRemainder: res.RoundingRemainder,
		RoundingMode:      res.RoundingMode,
		SourceRefs:        res.SourceRefs,
	}
	env := makeSuccessEnvelope(res.AsOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, res.SourceRefs, nil)
	return s.packEnvelopeResult(env, false)
}

// --- D-level: yunshu.amortization.draft_apply ---

type amortizationDraftApplyArgs struct {
	PreviewHash    string                 `json:"preview_hash"`
	SourceEntryID  string                 `json:"source_entry_id"`
	Schedule       []amortizationSliceArg `json:"schedule"`
	Method         string                 `json:"method,omitempty"`
	IdempotencyKey string                 `json:"idempotency_key"`
}

type amortizationDraftApplyData struct {
	DraftID              string                       `json:"draft_id"`
	SourceEntryID        string                       `json:"source_entry_id"`
	PreviewHash          string                       `json:"preview_hash"`
	RoundingRemainder    int64                        `json:"rounding_remainder"`
	CreatedSlices        []app.AmortizationSlice      `json:"created_slices"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}

func handleAmortizationDraftApply(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "amortization.draft_apply; permission=D; status=preview"
	const formula = "amort-v1"

	var args amortizationDraftApplyArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	if len(s.policy.ResourceScope.AccountIDs) > 0 && strings.TrimSpace(args.SourceEntryID) != "" {
		if snap, err := s.app.GetEntry(ctx, args.SourceEntryID); err == nil {
			if !s.policy.ResourceScope.AllowsAccount(snap.AccountID) {
				return s.errorToolResult(asOf, scope, formula,
					app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", snap.AccountID)))
			}
		}
	}

	slices := make([]app.AmortizationSlice, len(args.Schedule))
	for i, sl := range args.Schedule {
		var rem int64
		if sl.RemainderMinor != nil && sl.RemainderMinor.set {
			rem = sl.RemainderMinor.value
		}
		slices[i] = app.AmortizationSlice{
			Index:          i,
			PeriodStart:    sl.PeriodStart,
			PeriodEnd:      sl.PeriodEnd,
			AmountMinor:    sl.AmountMinor.value,
			RemainderMinor: rem,
			Currency:       sl.Currency,
		}
	}

	res, err := s.app.DraftApplyAmortization(ctx, app.AmortizationDraftApplyRequest{
		PreviewHash:    args.PreviewHash,
		SourceEntryID:  args.SourceEntryID,
		Schedule:       slices,
		Method:         args.Method,
		IdempotencyKey: args.IdempotencyKey,
		ActorType:      "agent",
		ActorID:        s.policy.ActorID,
		Entrypoint:     "mcp",
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	warnings := []string{}
	if res.IdempotentReplay {
		warnings = append(warnings, "idempotent_replay=true：复用既有摊销应用草稿")
	}
	refs := []string{res.SourceEntryID, res.DraftID, res.AuditID}
	for _, sl := range res.CreatedSlices {
		refs = append(refs, sl.SliceID)
	}
	data := amortizationDraftApplyData{
		DraftID:           res.DraftID,
		SourceEntryID:     res.SourceEntryID,
		PreviewHash:       res.PreviewHash,
		RoundingRemainder: res.RoundingRemainder,
		CreatedSlices:     res.CreatedSlices,
		RequiredConfirmation: draftConfirmationRequirement{
			Required:         true,
			PermissionLevel:  "C",
			ExpectedRevision: res.SourceRevision,
			EntryPoint:       "ui://amortization/draft/" + res.DraftID,
			CLICommand:       fmt.Sprintf("yunshu amortization apply %s --confirm <token>", res.PreviewHash),
			Reason:           "摊销切片已保存为 preview 草稿，不改变现金制已确认账目；需人工确认后生效",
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
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, refs, warnings)
	return s.packEnvelopeResult(env, false)
}

// --- C-level: yunshu.amortization.confirm_apply ---

type amortizationConfirmApplyArgs struct {
	DraftID           string `json:"draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	Reason            string `json:"reason,omitempty"`
}

type amortizationConfirmApplyData struct {
	DraftID        string                  `json:"draft_id"`
	SourceEntryID  string                  `json:"source_entry_id"`
	SourceRevision int                     `json:"source_revision"`
	PreviewHash    string                  `json:"preview_hash"`
	Method         string                  `json:"method"`
	AppliedSlices  []app.AmortizationSlice `json:"applied_slices"`
	Receipt        confirmReceipt          `json:"receipt"`
}

func handleAmortizationConfirmApply(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "amortization.confirm_apply; permission=C"
	const formula = "amort-v1"

	if err := validateStrictInt64Keys(rawArgs, "expected_revision"); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	var args amortizationConfirmApplyArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.ConfirmationToken) == "" {
		info := app.BuildConfirmationEntryInfo(app.ActionConfirmAmortizationApply, args.DraftID, args.ExpectedRevision)
		return s.errorToolResult(asOf, scope, formula, confirmationRequiredErr(info))
	}

	if len(s.policy.ResourceScope.AccountIDs) > 0 && strings.TrimSpace(args.DraftID) != "" {
		if entryID, err := s.app.GetWorkflowDraftTarget(ctx, args.DraftID, "amortization_apply"); err == nil {
			if snap, err := s.app.GetEntry(ctx, entryID); err == nil {
				if !s.policy.ResourceScope.AllowsAccount(snap.AccountID) {
					return s.errorToolResult(asOf, scope, formula,
						app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", snap.AccountID)))
				}
			}
		}
	}

	res, err := s.app.ConfirmAmortizationApply(ctx, app.ConfirmAmortizationApplyRequest{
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

	refs := []string{res.SourceEntryID, res.DraftID, res.AuditID, res.TokenID}
	for _, sl := range res.AppliedSlices {
		refs = append(refs, sl.SliceID)
	}
	data := amortizationConfirmApplyData{
		DraftID:        res.DraftID,
		SourceEntryID:  res.SourceEntryID,
		SourceRevision: res.SourceRevision,
		PreviewHash:    res.PreviewHash,
		Method:         res.Method,
		AppliedSlices:  res.AppliedSlices,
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

// --- R-level: yunshu.investments.positions ---
