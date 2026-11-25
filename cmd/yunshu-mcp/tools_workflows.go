package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

const (
	toolLedgerConfirm              = "yunshu.ledger.confirm"
	toolLedgerReverse              = "yunshu.ledger.reverse"
	toolSubscriptionsDraftChange   = "yunshu.subscriptions.draft_change"
	toolSubscriptionsConfirmChange = "yunshu.subscriptions.confirm_change"
	toolAnomaliesList              = "yunshu.anomalies.list"
	toolAnomaliesTriageDraft       = "yunshu.anomalies.triage_draft"
	toolAnomaliesConfirmTriage     = "yunshu.anomalies.confirm_triage"
	toolAmortizationPreview        = "yunshu.amortization.preview"
	toolAmortizationDraftApply     = "yunshu.amortization.draft_apply"
	toolInvestmentsPositions       = "yunshu.investments.positions"
	toolInvestmentsReconcileDraft  = "yunshu.investments.reconcile_draft"
)

type confirmReceipt struct {
	AuditID       string `json:"audit_id"`
	ChangeID      string `json:"change_id"`
	ChangeSeq     int64  `json:"change_seq"`
	TokenID       string `json:"token_id"`
	ConfirmedBy   string `json:"confirmed_by"`
	BeforeHash    string `json:"before_hash"`
	AfterHash     string `json:"after_hash"`
	PrevEventHash string `json:"prev_event_hash,omitempty"`
	EventHash     string `json:"event_hash"`
	OccurredAt    string `json:"occurred_at"`
}

func workflowTools() []registeredTool {
	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolLedgerConfirm,
				Description: "Confirm a pending ledger draft into confirmed state. Requires a single-use human-issued confirmation_token and matching expected_revision; token is burned on first use. [permission_level=C; human_confirmation=true]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"required":             []string{"draft_id", "confirmation_token", "expected_revision"},
					"properties": map[string]any{
						"draft_id":           map[string]any{"type": "string", "minLength": 1},
						"confirmation_token": map[string]any{"type": "string", "minLength": 1, "description": "Single-use human-issued confirmation token"},
						"expected_revision":  map[string]any{"type": "integer", "minimum": 1},
						"reason":             map[string]any{"type": "string", "maxLength": 1024},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Confirm Ledger Draft",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    false,
					OpenWorldHint:     false,
					PermissionLevel:   "C",
					HumanConfirmation: true,
				},
			},
			handler: handleLedgerConfirm,
		},
		{
			def: ToolDefinition{
				Name:        toolLedgerReverse,
				Description: "Reverse a confirmed ledger entry by creating a compensating reversal entry while preserving the original record intact (never physically deletes or overwrites history). Requires single-use confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"required":             []string{"entry_id", "idempotency_key", "reason", "expected_revision", "confirmation_token"},
					"properties": map[string]any{
						"entry_id":           map[string]any{"type": "string", "minLength": 1},
						"idempotency_key":    map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
						"reason":             map[string]any{"type": "string", "minLength": 1, "maxLength": 1024},
						"expected_revision":  map[string]any{"type": "integer", "minimum": 1},
						"confirmation_token": map[string]any{"type": "string", "minLength": 1, "description": "Single-use human-issued confirmation token"},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Reverse Confirmed Ledger Entry",
					ReadOnlyHint:      false,
					DestructiveHint:   true,
					IdempotentHint:    false,
					OpenWorldHint:     false,
					PermissionLevel:   "C",
					HumanConfirmation: true,
				},
			},
			handler: handleLedgerReverse,
		},
		{
			def: ToolDefinition{
				Name:        toolSubscriptionsDraftChange,
				Description: "Create a D-level staged change draft for a subscription (pause, cancel, change_plan, record_price) with before/after impact preview. Never mutates active subscription state or deletes history. [permission_level=D; human_confirmation=true]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"required":             []string{"subscription_id", "operation", "effective_at", "reason", "idempotency_key"},
					"properties": map[string]any{
						"subscription_id": map[string]any{"type": "string", "minLength": 1},
						"operation":       map[string]any{"type": "string", "enum": []string{"pause", "cancel", "change_plan", "record_price"}},
						"effective_at":    map[string]any{"type": "string", "description": "RFC 3339 timestamp with offset or YYYY-MM-DD"},
						"reason":          map[string]any{"type": "string", "minLength": 1, "maxLength": 1024},
						"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
						"plan_name":       map[string]any{"type": "string", "maxLength": 256},
						"price_minor":     map[string]any{"type": "integer", "minimum": 0},
						"billing_period":  map[string]any{"type": "string", "enum": []string{"weekly", "monthly", "quarterly", "half_yearly", "yearly", "irregular", "unknown"}},
						"pending_end":     map[string]any{"type": "boolean"},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Draft Subscription Change",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "D",
					HumanConfirmation: true,
				},
			},
			handler: handleSubscriptionsDraftChange,
		},
		{
			def: ToolDefinition{
				Name:        toolSubscriptionsConfirmChange,
				Description: "Confirm and apply a staged subscription change draft via immutable lifecycle event without physically deleting or overwriting history. Requires single-use confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"required":             []string{"change_draft_id", "confirmation_token", "expected_revision"},
					"properties": map[string]any{
						"change_draft_id":    map[string]any{"type": "string", "minLength": 1},
						"confirmation_token": map[string]any{"type": "string", "minLength": 1},
						"expected_revision":  map[string]any{"type": "integer", "minimum": 1},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Confirm Subscription Change",
					ReadOnlyHint:      false,
					DestructiveHint:   true,
					IdempotentHint:    false,
					OpenWorldHint:     false,
					PermissionLevel:   "C",
					HumanConfirmation: true,
				},
			},
			handler: handleSubscriptionsConfirmChange,
		},
		{
			def: ToolDefinition{
				Name:        toolAnomaliesList,
				Description: "List anomaly event cases with status, severity, kind, since filters and cursor pagination. [permission_level=R; human_confirmation=false]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"status":    map[string]any{"type": "string", "enum": []string{"all", "detected", "open", "resolved", "ignored", "observing", "archived"}},
						"severity":  map[string]any{"type": "string", "enum": []string{"all", "urgent", "attention", "notice"}},
						"kind":      map[string]any{"type": "string"},
						"since":     map[string]any{"type": "string", "description": "YYYY-MM-DD or RFC 3339 lower bound"},
						"cursor":    map[string]any{"type": "string"},
						"page_size": map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "List Anomalies",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleAnomaliesList,
		},
		{
			def: ToolDefinition{
				Name:        toolAnomaliesTriageDraft,
				Description: "Create a D-level staged triage draft for an anomaly case (ignore, link, split, request_review). Never mutates event_cases until human-confirmed. [permission_level=D; human_confirmation=true]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"required":             []string{"anomaly_id", "disposition", "idempotency_key"},
					"properties": map[string]any{
						"anomaly_id":      map[string]any{"type": "string", "minLength": 1},
						"disposition":     map[string]any{"type": "string", "enum": []string{"ignore", "link", "split", "request_review"}},
						"links":           map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
						"note":            map[string]any{"type": "string", "maxLength": 4096},
						"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Create Anomaly Triage Draft",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "D",
					HumanConfirmation: true,
				},
			},
			handler: handleAnomaliesTriageDraft,
		},
		{
			def: ToolDefinition{
				Name:        toolAnomaliesConfirmTriage,
				Description: "Confirm and apply a staged anomaly triage draft without deleting or overwriting history. Requires single-use confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
				InputSchema: map[string]any{
					"$schema":              jsonSchemaDraft202012,
					"type":                 "object",
					"additionalProperties": false,
					"required":             []string{"triage_draft_id", "confirmation_token", "expected_revision"},
					"properties": map[string]any{
						"triage_draft_id":    map[string]any{"type": "string", "minLength": 1},
						"confirmation_token": map[string]any{"type": "string", "minLength": 1},
						"expected_revision":  map[string]any{"type": "integer", "minimum": 1},
					},
				},
				Annotations: ToolAnnotations{
					Title:             "Confirm Anomaly Triage",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    false,
					OpenWorldHint:     false,
					PermissionLevel:   "C",
					HumanConfirmation: true,
				},
			},
			handler: handleAnomaliesConfirmTriage,
		},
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
	}
}

// --- C-level: yunshu.ledger.confirm ---

type ledgerConfirmArgs struct {
	DraftID           string `json:"draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	Reason            string `json:"reason,omitempty"`
}

type ledgerConfirmData struct {
	EntryID  string         `json:"entry_id"`
	Status   string         `json:"status"`
	Revision int            `json:"revision"`
	Entry    mcpLedgerEntry `json:"entry"`
	Receipt  confirmReceipt `json:"receipt"`
}

func handleLedgerConfirm(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "ledger.confirm; permission=C"
	const formula = "confirm-v1"

	var args ledgerConfirmArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	// Missing confirmation_token MUST return YUNSHU_CONFIRMATION_REQUIRED with where-to-confirm info.
	if strings.TrimSpace(args.ConfirmationToken) == "" {
		info := app.BuildConfirmationEntryInfo(app.ActionConfirmLedger, args.DraftID, args.ExpectedRevision)
		return s.errorToolResult(asOf, scope, formula, confirmationRequiredErr(info))
	}

	// Enforce ResourceScope on the target entry's account before mutation.
	if len(s.policy.ResourceScope.AccountIDs) > 0 && strings.TrimSpace(args.DraftID) != "" {
		if snap, err := s.app.GetEntry(ctx, args.DraftID); err == nil {
			if !s.policy.ResourceScope.AllowsAccount(snap.AccountID) {
				return s.errorToolResult(asOf, scope, formula,
					app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s，拒绝确认 %s", snap.AccountID, args.DraftID)))
			}
		}
	}

	res, err := s.app.ConfirmLedgerDraft(ctx, app.ConfirmLedgerDraftRequest{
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

	data := ledgerConfirmData{
		EntryID:  res.EntryID,
		Status:   res.Status,
		Revision: res.Revision,
		Entry:    projectLedgerEntry(res.Entry, nil, s.policy.AllowSensitive),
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
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.EntryID, res.AuditID, res.ChangeID, res.TokenID}, nil)
	return s.packEnvelopeResult(env, false)
}

// --- C-level: yunshu.ledger.reverse ---

type ledgerReverseArgs struct {
	EntryID           string `json:"entry_id"`
	IdempotencyKey    string `json:"idempotency_key"`
	Reason            string `json:"reason"`
	ExpectedRevision  int    `json:"expected_revision"`
	ConfirmationToken string `json:"confirmation_token"`
}

type ledgerReverseData struct {
	ReversalDraftID      string                       `json:"reversal_draft_id"`
	ReversalEntryID      string                       `json:"reversal_entry_id"`
	OriginalEntryID      string                       `json:"original_entry_id"`
	OriginalEntry        mcpLedgerEntry               `json:"original_entry"`
	ReversalEntry        mcpLedgerEntry               `json:"reversal_entry"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              confirmReceipt               `json:"receipt"`
}

func handleLedgerReverse(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "ledger.reverse; permission=C; history_preserved=true"
	const formula = "reverse-v1"

	var args ledgerReverseArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.ConfirmationToken) == "" {
		info := app.BuildConfirmationEntryInfo(app.ActionReverseLedger, args.EntryID, args.ExpectedRevision)
		return s.errorToolResult(asOf, scope, formula, confirmationRequiredErr(info))
	}

	if len(s.policy.ResourceScope.AccountIDs) > 0 && strings.TrimSpace(args.EntryID) != "" {
		if snap, err := s.app.GetEntry(ctx, args.EntryID); err == nil {
			if !s.policy.ResourceScope.AllowsAccount(snap.AccountID) {
				return s.errorToolResult(asOf, scope, formula,
					app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s，拒绝冲销 %s", snap.AccountID, args.EntryID)))
			}
		}
	}

	res, err := s.app.ReverseLedgerEntry(ctx, app.ReverseLedgerEntryRequest{
		EntryID:           args.EntryID,
		IdempotencyKey:    args.IdempotencyKey,
		Reason:            args.Reason,
		ExpectedRevision:  args.ExpectedRevision,
		ConfirmationToken: args.ConfirmationToken,
		ActorType:         "agent",
		ActorID:           s.policy.ActorID,
		Entrypoint:        "mcp",
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	data := ledgerReverseData{
		ReversalDraftID: res.ReversalEntryID,
		ReversalEntryID: res.ReversalEntryID,
		OriginalEntryID: res.OriginalEntryID,
		OriginalEntry:   projectLedgerEntry(res.OriginalEntry, nil, s.policy.AllowSensitive),
		ReversalEntry:   projectLedgerEntry(res.ReversalEntry, nil, s.policy.AllowSensitive),
		RequiredConfirmation: draftConfirmationRequirement{
			Required:         false,
			PermissionLevel:  "C",
			ExpectedRevision: res.OriginalEntry.Revision,
			EntryPoint:       "ui://ledger/entry/" + res.OriginalEntryID,
			Reason:           "已通过一次性人工确认令牌完成反向冲销，原记录完整保留",
		},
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
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.OriginalEntryID, res.ReversalEntryID, res.AuditID, res.TokenID}, nil)
	return s.packEnvelopeResult(env, false)
}

// --- D-level: yunshu.subscriptions.draft_change ---

type subscriptionsDraftChangeArgs struct {
	SubscriptionID string       `json:"subscription_id"`
	Operation      string       `json:"operation"`
	EffectiveAt    string       `json:"effective_at"`
	Reason         string       `json:"reason"`
	IdempotencyKey string       `json:"idempotency_key"`
	PlanName       *string      `json:"plan_name,omitempty"`
	PriceMinor     *strictInt64 `json:"price_minor,omitempty"`
	BillingPeriod  string       `json:"billing_period,omitempty"`
	PendingEnd     *bool        `json:"pending_end,omitempty"`
}

type subscriptionsDraftChangeData struct {
	ChangeDraftID        string                       `json:"change_draft_id"`
	SubscriptionID       string                       `json:"subscription_id"`
	Before               mcpSubscription              `json:"before"`
	After                mcpSubscription              `json:"after"`
	Impact               app.SubscriptionChangeImpact `json:"impact"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}

func projectSubscriptionSnapshot(s app.SubscriptionSnapshot) mcpSubscription {
	refs := []string{}
	if s.SourceID != "" {
		refs = append(refs, s.SourceID)
	}
	return mcpSubscription{
		SubscriptionID:  s.SubscriptionID,
		AccountID:       s.AccountID,
		SourceID:        s.SourceID,
		Merchant:        markUntrusted("merchant", s.MerchantName),
		PlanName:        markUntrustedPtr("plan_name", s.PlanName),
		PriceMinor:      s.PriceMinor,
		Currency:        s.Currency,
		BillingPeriod:   s.BillingPeriod,
		NextRenewalAt:   s.NextRenewalAt,
		LifecycleStatus: s.LifecycleStatus,
		SourceRefs:      refs,
		Revision:        s.Revision,
	}
}

func handleSubscriptionsDraftChange(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "subscriptions.draft_change; permission=D; staged=true"
	const formula = "subs-v1"

	var args subscriptionsDraftChangeArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	subID := strings.TrimSpace(args.SubscriptionID)
	if subID != "" && !s.policy.ResourceScope.AllowsSubscription(subID) {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含订阅 %s", subID)))
	}
	if len(s.policy.ResourceScope.AccountIDs) > 0 && subID != "" {
		if snap, err := s.app.GetSubscription(ctx, subID); err == nil && snap.AccountID != nil {
			if !s.policy.ResourceScope.AllowsAccount(*snap.AccountID) {
				return s.errorToolResult(asOf, scope, formula,
					app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含订阅关联账户 %s", *snap.AccountID)))
			}
		}
	}

	var pricePtr *int64
	if args.PriceMinor != nil && args.PriceMinor.set {
		v := args.PriceMinor.value
		pricePtr = &v
	}

	res, err := s.app.DraftSubscriptionChange(ctx, app.SubscriptionChangeDraftRequest{
		SubscriptionID: args.SubscriptionID,
		Operation:      args.Operation,
		EffectiveAt:    args.EffectiveAt,
		Reason:         args.Reason,
		IdempotencyKey: args.IdempotencyKey,
		PlanName:       args.PlanName,
		PriceMinor:     pricePtr,
		BillingPeriod:  args.BillingPeriod,
		PendingEnd:     args.PendingEnd,
		ActorType:      "agent",
		ActorID:        s.policy.ActorID,
		Entrypoint:     "mcp",
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	info := app.BuildConfirmationEntryInfo(app.ActionConfirmSubscriptionChange, res.ChangeDraftID, res.ExpectedRevision)
	warnings := []string{}
	if res.IdempotentReplay {
		warnings = append(warnings, "idempotent_replay=true：复用既有订阅变更草稿")
	}
	data := subscriptionsDraftChangeData{
		ChangeDraftID:  res.ChangeDraftID,
		SubscriptionID: res.SubscriptionID,
		Before:         projectSubscriptionSnapshot(res.Before),
		After:          projectSubscriptionSnapshot(res.After),
		Impact:         res.Impact,
		RequiredConfirmation: draftConfirmationRequirement{
			Required:         true,
			PermissionLevel:  "C",
			ExpectedRevision: res.ExpectedRevision,
			EntryPoint:       info.UIURI,
			CLICommand:       info.CLICommand,
			Reason:           info.Instructions,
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
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.SubscriptionID, res.ChangeDraftID, res.AuditID}, warnings)
	return s.packEnvelopeResult(env, false)
}

// --- C-level: yunshu.subscriptions.confirm_change ---

type subscriptionsConfirmChangeArgs struct {
	ChangeDraftID     string `json:"change_draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
}

type mcpSubscriptionLifecycleEvent struct {
	EventID        string          `json:"event_id"`
	SubscriptionID string          `json:"subscription_id"`
	ChangeDraftID  string          `json:"change_draft_id"`
	Operation      string          `json:"operation"`
	EffectiveAt    string          `json:"effective_at"`
	Reason         UntrustedText   `json:"reason"`
	Before         mcpSubscription `json:"before"`
	After          mcpSubscription `json:"after"`
	RevisionBefore int             `json:"revision_before"`
	RevisionAfter  int             `json:"revision_after"`
	AuditID        string          `json:"audit_id"`
	OccurredAt     string          `json:"occurred_at"`
}

type subscriptionsConfirmChangeData struct {
	SubscriptionID string                        `json:"subscription_id"`
	LifecycleEvent mcpSubscriptionLifecycleEvent `json:"lifecycle_event"`
	Revision       int                           `json:"revision"`
	Receipt        confirmReceipt                `json:"receipt"`
}

func handleSubscriptionsConfirmChange(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "subscriptions.confirm_change; permission=C; history_preserved=true"
	const formula = "subs-v1"

	var args subscriptionsConfirmChangeArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.ConfirmationToken) == "" {
		info := app.BuildConfirmationEntryInfo(app.ActionConfirmSubscriptionChange, args.ChangeDraftID, args.ExpectedRevision)
		return s.errorToolResult(asOf, scope, formula, confirmationRequiredErr(info))
	}

	if (len(s.policy.ResourceScope.SubscriptionIDs) > 0 || len(s.policy.ResourceScope.AccountIDs) > 0) && strings.TrimSpace(args.ChangeDraftID) != "" {
		if subID, err := s.app.GetWorkflowDraftTarget(ctx, args.ChangeDraftID, "subscription_change"); err == nil {
			if !s.policy.ResourceScope.AllowsSubscription(subID) {
				return s.errorToolResult(asOf, scope, formula,
					app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含订阅 %s", subID)))
			}
			if len(s.policy.ResourceScope.AccountIDs) > 0 {
				if snap, err := s.app.GetSubscription(ctx, subID); err == nil && snap.AccountID != nil && !s.policy.ResourceScope.AllowsAccount(*snap.AccountID) {
					return s.errorToolResult(asOf, scope, formula,
						app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含订阅关联账户 %s", *snap.AccountID)))
				}
			}
		}
	}

	res, err := s.app.ConfirmSubscriptionChange(ctx, app.ConfirmSubscriptionChangeRequest{
		ChangeDraftID:     args.ChangeDraftID,
		ConfirmationToken: args.ConfirmationToken,
		ExpectedRevision:  args.ExpectedRevision,
		ActorType:         "agent",
		ActorID:           s.policy.ActorID,
		Entrypoint:        "mcp",
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	data := subscriptionsConfirmChangeData{
		SubscriptionID: res.SubscriptionID,
		LifecycleEvent: mcpSubscriptionLifecycleEvent{
			EventID:        res.LifecycleEvent.EventID,
			SubscriptionID: res.LifecycleEvent.SubscriptionID,
			ChangeDraftID:  res.LifecycleEvent.ChangeDraftID,
			Operation:      res.LifecycleEvent.Operation,
			EffectiveAt:    res.LifecycleEvent.EffectiveAt,
			Reason:         markUntrusted("reason", res.LifecycleEvent.Reason),
			Before:         projectSubscriptionSnapshot(res.LifecycleEvent.Before),
			After:          projectSubscriptionSnapshot(res.LifecycleEvent.After),
			RevisionBefore: res.LifecycleEvent.RevisionBefore,
			RevisionAfter:  res.LifecycleEvent.RevisionAfter,
			AuditID:        res.LifecycleEvent.AuditID,
			OccurredAt:     res.LifecycleEvent.OccurredAt,
		},
		Revision: res.Revision,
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
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.SubscriptionID, res.LifecycleEvent.EventID, res.AuditID, res.TokenID}, nil)
	return s.packEnvelopeResult(env, false)
}

// --- R-level: yunshu.anomalies.list ---

type anomaliesListArgs struct {
	Status   string `json:"status,omitempty"`
	Severity string `json:"severity,omitempty"`
	Kind     string `json:"kind,omitempty"`
	Since    string `json:"since,omitempty"`
	Cursor   string `json:"cursor,omitempty"`
	PageSize int    `json:"page_size,omitempty"`
}

type mcpAnomaly struct {
	AnomalyID    string   `json:"anomaly_id"`
	CaseID       string   `json:"case_id"`
	Kind         string   `json:"kind"`
	Severity     string   `json:"severity"`
	Status       string   `json:"status"`
	ResourceRefs []string `json:"resource_refs"`
	DedupeKey    string   `json:"dedupe_key"`
	DetectedAt   string   `json:"detected_at"`
	Revision     int      `json:"revision"`
}

type anomaliesListData struct {
	Items      []mcpAnomaly `json:"items"`
	Total      int          `json:"total"`
	NextCursor *string      `json:"next_cursor"`
}

func projectAnomaly(c model.EventCase) mcpAnomaly {
	refs := c.ResourceRefs
	if refs == nil {
		refs = []string{}
	}
	return mcpAnomaly{
		AnomalyID:    c.CaseID,
		CaseID:       c.CaseID,
		Kind:         c.Kind,
		Severity:     c.Severity,
		Status:       c.Status,
		ResourceRefs: refs,
		DedupeKey:    c.DedupeKey,
		DetectedAt:   c.DetectedAt,
		Revision:     c.Revision,
	}
}

func handleAnomaliesList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "review-v1"

	var args anomaliesListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "anomalies.list", formula, err)
	}

	res, err := s.app.QueryAnomalies(ctx, app.AnomalyQuery{
		Status:   args.Status,
		Severity: args.Severity,
		Kind:     args.Kind,
		Since:    args.Since,
		Cursor:   args.Cursor,
		PageSize: args.PageSize,
	})
	if err != nil {
		return s.errorToolResult(asOf, "anomalies.list", formula, err)
	}

	items := make([]mcpAnomaly, 0, len(res.Items))
	refs := make([]string, 0, len(res.Items))
	for _, c := range res.Items {
		if !s.policy.ResourceScope.AllowsAnomaly(c.CaseID) {
			continue
		}
		items = append(items, projectAnomaly(c))
		refs = append(refs, c.CaseID)
	}

	total := res.Total
	if len(s.policy.ResourceScope.AnomalyIDs) > 0 {
		total = len(items)
	}
	state := model.StateComplete
	if total == 0 {
		state = model.StateEmpty
	}
	scope := fmt.Sprintf("anomalies.list; status=%s; severity=%s; kind=%s", emptyDash(args.Status), emptyDash(args.Severity), emptyDash(args.Kind))
	data := anomaliesListData{
		Items:      items,
		Total:      total,
		NextCursor: res.NextCursor,
	}
	env := makeSuccessEnvelope(res.AsOf, state, scope, formula, res.Coverage, &data, refs, nil)
	return s.packEnvelopeResult(env, false)
}

// --- D-level: yunshu.anomalies.triage_draft ---

type anomaliesTriageDraftArgs struct {
	AnomalyID      string   `json:"anomaly_id"`
	Disposition    string   `json:"disposition"`
	Links          []string `json:"links,omitempty"`
	Note           string   `json:"note,omitempty"`
	IdempotencyKey string   `json:"idempotency_key"`
}

type anomaliesTriageDraftData struct {
	TriageDraftID        string                       `json:"triage_draft_id"`
	AnomalyID            string                       `json:"anomaly_id"`
	ProposedDisposition  string                       `json:"proposed_disposition"`
	TargetStatus         string                       `json:"target_status"`
	Links                []string                     `json:"links"`
	Note                 *UntrustedText               `json:"note"`
	Evidence             []string                     `json:"evidence"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}

func handleAnomaliesTriageDraft(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "anomalies.triage_draft; permission=D; staged=true"
	const formula = "review-v1"

	var args anomaliesTriageDraftArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	anomID := strings.TrimSpace(args.AnomalyID)
	if anomID != "" && !s.policy.ResourceScope.AllowsAnomaly(anomID) {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含异常 %s", anomID)))
	}

	res, err := s.app.DraftAnomalyTriage(ctx, app.AnomalyTriageDraftRequest{
		AnomalyID:      args.AnomalyID,
		Disposition:    args.Disposition,
		Links:          args.Links,
		Note:           args.Note,
		IdempotencyKey: args.IdempotencyKey,
		ActorType:      "agent",
		ActorID:        s.policy.ActorID,
		Entrypoint:     "mcp",
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	var noteUT *UntrustedText
	if res.Note != "" {
		u := markUntrusted("note", res.Note)
		noteUT = &u
	}
	info := app.BuildConfirmationEntryInfo(app.ActionConfirmAnomalyTriage, res.TriageDraftID, res.ExpectedRevision)
	warnings := []string{}
	if res.IdempotentReplay {
		warnings = append(warnings, "idempotent_replay=true：复用既有异常分诊草稿")
	}
	data := anomaliesTriageDraftData{
		TriageDraftID:       res.TriageDraftID,
		AnomalyID:           res.AnomalyID,
		ProposedDisposition: res.ProposedDisposition,
		TargetStatus:        res.TargetStatus,
		Links:               res.Links,
		Note:                noteUT,
		Evidence:            res.Evidence,
		RequiredConfirmation: draftConfirmationRequirement{
			Required:         true,
			PermissionLevel:  "C",
			ExpectedRevision: res.ExpectedRevision,
			EntryPoint:       info.UIURI,
			CLICommand:       info.CLICommand,
			Reason:           info.Instructions,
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
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.AnomalyID, res.TriageDraftID, res.AuditID}, warnings)
	return s.packEnvelopeResult(env, false)
}

// --- C-level: yunshu.anomalies.confirm_triage ---

type anomaliesConfirmTriageArgs struct {
	TriageDraftID     string `json:"triage_draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
}

type anomaliesConfirmTriageData struct {
	AnomalyID      string         `json:"anomaly_id"`
	TriageRecordID string         `json:"triage_record_id"`
	Disposition    string         `json:"disposition"`
	Status         string         `json:"status"`
	Revision       int            `json:"revision"`
	Anomaly        mcpAnomaly     `json:"anomaly"`
	AuditReceipt   confirmReceipt `json:"audit_receipt"`
}

func handleAnomaliesConfirmTriage(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "anomalies.confirm_triage; permission=C; history_preserved=true"
	const formula = "review-v1"

	var args anomaliesConfirmTriageArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.ConfirmationToken) == "" {
		info := app.BuildConfirmationEntryInfo(app.ActionConfirmAnomalyTriage, args.TriageDraftID, args.ExpectedRevision)
		return s.errorToolResult(asOf, scope, formula, confirmationRequiredErr(info))
	}

	if len(s.policy.ResourceScope.AnomalyIDs) > 0 && strings.TrimSpace(args.TriageDraftID) != "" {
		if anomID, err := s.app.GetWorkflowDraftTarget(ctx, args.TriageDraftID, "anomaly_triage"); err == nil {
			if !s.policy.ResourceScope.AllowsAnomaly(anomID) {
				return s.errorToolResult(asOf, scope, formula,
					app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含异常 %s", anomID)))
			}
		}
	}

	res, err := s.app.ConfirmAnomalyTriage(ctx, app.ConfirmAnomalyTriageRequest{
		TriageDraftID:     args.TriageDraftID,
		ConfirmationToken: args.ConfirmationToken,
		ExpectedRevision:  args.ExpectedRevision,
		ActorType:         "agent",
		ActorID:           s.policy.ActorID,
		Entrypoint:        "mcp",
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	data := anomaliesConfirmTriageData{
		AnomalyID:      res.AnomalyID,
		TriageRecordID: res.TriageRecordID,
		Disposition:    res.Disposition,
		Status:         res.Status,
		Revision:       res.Revision,
		Anomaly:        projectAnomaly(res.Anomaly),
		AuditReceipt: confirmReceipt{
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
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.AnomalyID, res.TriageRecordID, res.AuditID, res.TokenID}, nil)
	return s.packEnvelopeResult(env, false)
}

// --- R-level: yunshu.amortization.preview ---

type amortizationSliceArg struct {
	Index          int          `json:"index,omitempty"`
	PeriodStart    string       `json:"period_start"`
	PeriodEnd      string       `json:"period_end"`
	AmountMinor    strictInt64  `json:"amount_minor"`
	RemainderMinor *strictInt64 `json:"remainder_minor,omitempty"`
	Currency       string       `json:"currency,omitempty"`
	Status         string       `json:"status,omitempty"`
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

// --- R-level: yunshu.investments.positions ---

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

type observedPositionArg struct {
	AssetID          string       `json:"asset_id,omitempty"`
	Symbol           string       `json:"symbol"`
	QuantityDecimal  string       `json:"quantity_decimal"`
	MarketValueMinor *strictInt64 `json:"market_value_minor,omitempty"`
	Currency         string       `json:"currency"`
}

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

// --- helpers ---

func confirmationRequiredErr(info app.ConfirmationEntryInfo) *app.AppError {
	return app.NewError(app.CodeConfirmationRequired, false, fmt.Sprintf("需要人工确认：%s", info.Instructions)).
		WithDetail("action", info.Action).
		WithDetail("target_id", info.TargetID).
		WithDetail("confirm_ui_uri", info.UIURI).
		WithDetail("confirm_cli", info.CLICommand).
		WithDetail("instructions", info.Instructions)
}

func (s *Server) intersectAccountScope(requested []string) ([]string, error) {
	if len(s.policy.ResourceScope.AccountIDs) == 0 {
		return requested, nil
	}
	if len(requested) == 0 {
		return append([]string{}, s.policy.ResourceScope.AccountIDs...), nil
	}
	for _, id := range requested {
		trimmed := strings.TrimSpace(id)
		if trimmed != "" && !s.policy.ResourceScope.AllowsAccount(trimmed) {
			return nil, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", trimmed))
		}
	}
	return requested, nil
}
