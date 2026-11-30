package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// ledger MCP workflow tool registrations and handlers.
func ledgerWorkflowTools() []registeredTool {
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
	}
}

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
