package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/importsvc"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	toolQuickCaptureDraft              = "yunshu.quick_capture.draft"
	toolReimbursementList              = "yunshu.reimbursement.list"
	toolReimbursementDraftSettle       = "yunshu.reimbursement.draft_settlement"
	toolReimbursementConfirmSettlement = "yunshu.reimbursement.confirm_settlement"
	toolFXList                         = "yunshu.fx.list"
	toolFXDraftSnapshot                = "yunshu.fx.draft_snapshot"
	toolFXConfirmSnapshot              = "yunshu.fx.confirm_snapshot"
	toolAttachmentsList                = "yunshu.attachments.list"
	toolArchiveCandidates              = "yunshu.archive.candidates"
	toolArchiveExport                  = "yunshu.archive.export"

	v06DraftKindSettlement = "reimbursement_settlement"
	v06DraftKindFX         = "fx_snapshot"
)

type archiveExportResult struct {
	Fingerprint string            `json:"-"`
	Data        archiveExportData `json:"data"`
}

func v06OpsTools() []registeredTool {
	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolQuickCaptureDraft,
				Description: "Parse natural-language quick capture text and create a pending ledger draft with idempotency_key. Always creates status=pending (never auto-confirms); input and tokens are marked untrusted_text. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"text":            map[string]any{"type": "string", "minLength": 1, "maxLength": 1000},
					"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
					"as_of":           map[string]any{"type": "string", "description": "Optional YYYY-MM-DD or RFC 3339 reference timestamp"},
					"account_id":      map[string]any{"type": "string"},
				}, "text", "idempotency_key"),
				Annotations: ToolAnnotations{
					Title:             "Create Quick-Capture Pending Draft",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "D",
					HumanConfirmation: true,
				},
			},
			handler: handleQuickCaptureDraft,
		},
		{
			def: ToolDefinition{
				Name:        toolReimbursementList,
				Description: "Read-only query of persisted reimbursement claims and in-transit receivables. Claim titles, counterparties, and merchant strings are marked untrusted_text. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"status":   map[string]any{"type": "string", "enum": []string{"all", "in_transit", "draft", "submitted", "partially_settled", "settled", "rejected", "written_off"}},
					"currency": map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
					"limit":    map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
				}),
				Annotations: ToolAnnotations{
					Title:             "List Reimbursement Claims (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleReimbursementList,
		},
		{
			def: ToolDefinition{
				Name:        toolReimbursementDraftSettle,
				Description: "Create a D-level pending reimbursement settlement draft without settling or modifying the claim. Requires idempotency_key and strict integer settled_minor. Human confirmation via local CLI/UI is required to apply. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"claim_id":          map[string]any{"type": "string", "minLength": 1},
					"entry_id":          map[string]any{"type": "string", "minLength": 1},
					"settled_minor":     map[string]any{"type": "integer", "minimum": 1},
					"idempotency_key":   map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
					"settled_on":        map[string]any{"type": "string", "description": "Optional YYYY-MM-DD"},
					"fx_snapshot_id":    map[string]any{"type": "string"},
					"expected_revision": map[string]any{"type": "integer", "minimum": 1},
					"reason":            map[string]any{"type": "string", "maxLength": 512},
				}, "claim_id", "entry_id", "settled_minor", "idempotency_key"),
				Annotations: ToolAnnotations{
					Title:             "Draft Reimbursement Settlement",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "D",
					HumanConfirmation: true,
				},
			},
			handler: handleReimbursementDraftSettlement,
		},
		{
			def: ToolDefinition{
				Name:        toolReimbursementConfirmSettlement,
				Description: "Confirm and apply a staged reimbursement settlement draft, settling the claim and recording immutable audit/changelog entries. Requires a single-use human-issued confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"settlement_draft_id": map[string]any{"type": "string", "minLength": 1},
					"confirmation_token":  map[string]any{"type": "string", "minLength": 1, "description": "Single-use human-issued confirmation token"},
					"expected_revision":   map[string]any{"type": "integer", "minimum": 1},
					"reason":              map[string]any{"type": "string", "maxLength": 1024},
				}, "settlement_draft_id", "confirmation_token", "expected_revision"),
				Annotations: ToolAnnotations{
					Title:             "Confirm Reimbursement Settlement",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    false,
					OpenWorldHint:     false,
					PermissionLevel:   "C",
					HumanConfirmation: true,
				},
			},
			handler: handleReimbursementConfirmSettlement,
		},
		{
			def: ToolDefinition{
				Name:        toolFXList,
				Description: "Read-only list of immutable FX rate snapshots, optionally filtered by base_currency and quote_currency. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"base_currency":  map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
					"quote_currency": map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
				}),
				Annotations: ToolAnnotations{
					Title:             "List FX Snapshots (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleFXList,
		},
		{
			def: ToolDefinition{
				Name:        toolFXDraftSnapshot,
				Description: "Create an immutable D-level FX rate snapshot draft with strict integer rational rate_num/rate_den and idempotency_key. Never overwrites existing FX snapshots or auto-confirms. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"base_currency":       map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
					"quote_currency":      map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"},
					"rate_num":            map[string]any{"type": "integer", "minimum": 1},
					"rate_den":            map[string]any{"type": "integer", "minimum": 1},
					"rate_ref":            map[string]any{"type": "string", "minLength": 1, "maxLength": 256},
					"rate_timestamp":      map[string]any{"type": "string", "format": "date-time"},
					"stale_after_seconds": map[string]any{"type": "integer", "minimum": 1},
					"idempotency_key":     map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
					"reason":              map[string]any{"type": "string", "maxLength": 512},
				}, "base_currency", "quote_currency", "rate_num", "rate_den", "rate_ref", "rate_timestamp", "stale_after_seconds", "idempotency_key"),
				Annotations: ToolAnnotations{
					Title:             "Draft Immutable FX Snapshot",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "D",
					HumanConfirmation: true,
				},
			},
			handler: handleFXDraftSnapshot,
		},
		{
			def: ToolDefinition{
				Name:        toolFXConfirmSnapshot,
				Description: "Confirm and persist an immutable FX rate snapshot from a staged FX snapshot draft. Requires a single-use human-issued confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"fx_draft_id":        map[string]any{"type": "string", "minLength": 1},
					"confirmation_token": map[string]any{"type": "string", "minLength": 1, "description": "Single-use human-issued confirmation token"},
					"expected_revision":  map[string]any{"type": "integer", "minimum": 1},
					"reason":             map[string]any{"type": "string", "maxLength": 1024},
				}, "fx_draft_id", "confirmation_token", "expected_revision"),
				Annotations: ToolAnnotations{
					Title:             "Confirm FX Rate Snapshot",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    false,
					OpenWorldHint:     false,
					PermissionLevel:   "C",
					HumanConfirmation: true,
				},
			},
			handler: handleFXConfirmSnapshot,
		},
		{
			def: ToolDefinition{
				Name:        toolAttachmentsList,
				Description: "Read-only list of attachment metadata linked to an entity (never exposes raw image bytes). Captions and filenames are marked untrusted_text. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"entity_type": map[string]any{"type": "string", "enum": []string{"entry", "reimbursement", "goal", "asset", "liability", "valuation", "account"}},
					"entity_id":   map[string]any{"type": "string", "minLength": 1},
				}, "entity_type", "entity_id"),
				Annotations: ToolAnnotations{
					Title:             "List Entity Attachments (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleAttachmentsList,
		},
		{
			def: ToolDefinition{
				Name:        toolArchiveCandidates,
				Description: "Read-only inspection of existing .ysarchive.zip archive bundles and archivable/soft-removed database candidate counts. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"archive_dir": map[string]any{"type": "string", "minLength": 1},
				}),
				Annotations: ToolAnnotations{
					Title:             "Inspect Archive Candidates (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleArchiveCandidates,
		},
		{
			def: ToolDefinition{
				Name:        toolArchiveExport,
				Description: "Export a self-contained .ysarchive.zip bundle (database snapshot, manifest, and active attachments) with idempotency_key. Archive restore remains strictly CLI-only. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
					"dest_dir":        map[string]any{"type": "string", "minLength": 1},
				}, "idempotency_key"),
				Annotations: ToolAnnotations{
					Title:             "Export Archive Bundle",
					ReadOnlyHint:      false,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "D",
					HumanConfirmation: true,
				},
			},
			handler: handleArchiveExport,
		},
	}
}

func ensureMCPV06DraftsTableTx(ctx context.Context, tx *sql.Tx) error {
	return app.EnsureV06WorkflowDraftsTx(ctx, tx)
}

// --- yunshu.quick_capture.draft ---

type quickCaptureDraftArgs struct {
	Text           string `json:"text"`
	IdempotencyKey string `json:"idempotency_key"`
	AsOf           string `json:"as_of,omitempty"`
	AccountID      string `json:"account_id,omitempty"`
}

type mcpQuickCaptureToken struct {
	Kind  string        `json:"kind"`
	Text  UntrustedText `json:"text"`
	Start int           `json:"start"`
	End   int           `json:"end"`
}

type quickCaptureDraftData struct {
	DraftID              string                       `json:"draft_id"`
	Status               string                       `json:"status"`
	Input                UntrustedText                `json:"input"`
	Tokens               []mcpQuickCaptureToken       `json:"tokens"`
	Entry                mcpLedgerEntry               `json:"entry"`
	Warnings             []string                     `json:"warnings"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}

func handleQuickCaptureDraft(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "quick_capture.draft; permission=D; status=pending"
	const formula = "quick-capture-v1"

	var args quickCaptureDraftArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.IdempotencyKey) == "" || len(args.IdempotencyKey) > 200 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 必填且长度不能超过 200"))
	}
	if strings.TrimSpace(args.Text) == "" || len(args.Text) > 1000 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "text 必填且长度不能超过 1000"))
	}
	parsedAsOf, err := parseAsOfTimestamp(args.AsOf, asOf)
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	var parsed importsvc.QuickCaptureDraft
	if s.store != nil {
		imp := importsvc.NewImporter(s.store)
		parsed, err = imp.ParseQuickCapture(args.Text, parsedAsOf.Format(time.RFC3339))
	} else {
		parsed, err = importsvc.ParseQuickCapture(args.Text, parsedAsOf, nil, nil)
	}
	if err != nil {
		var se *importsvc.ServiceError
		if errors.As(err, &se) {
			return s.errorToolResult(asOf, scope, formula, app.NewError(se.Code, se.Retryable, se.Message))
		}
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}

	targetAccount := strings.TrimSpace(args.AccountID)
	if targetAccount == "" {
		targetAccount = "acct_manual_" + strings.ToLower(parsed.Currency)
	}
	if !s.policy.ResourceScope.AllowsAccount(targetAccount) {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s，拒绝创建快记草稿", targetAccount)))
	}

	var notePtr *string
	if strings.TrimSpace(parsed.Note) != "" {
		n := parsed.Note
		notePtr = &n
	}
	res, err := s.app.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: args.IdempotencyKey,
		ActorType:      "agent",
		ActorID:        s.policy.ActorID,
		Entrypoint:     "mcp",
		OccurredAt:     parsed.OccurredAt,
		AmountMinor:    parsed.AmountMinor,
		Currency:       parsed.Currency,
		Direction:      parsed.Direction,
		AccountID:      strings.TrimSpace(args.AccountID),
		CategoryID:     parsed.CategoryID,
		MerchantName:   parsed.MerchantName,
		Note:           notePtr,
		Status:         "pending",
		PendingReason:  "missing_evidence",
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	tokens := make([]mcpQuickCaptureToken, 0, len(parsed.Tokens))
	for _, tok := range parsed.Tokens {
		tokens = append(tokens, mcpQuickCaptureToken{
			Kind:  tok.Kind,
			Text:  markUntrusted("quick_capture_token", tok.Text),
			Start: tok.Start,
			End:   tok.End,
		})
	}
	warnings := append([]string{}, parsed.Warnings...)
	if res.IdempotentReplay {
		warnings = append(warnings, "idempotent_replay=true：复用既有快记草稿，未重复落库")
	}

	confirmInfo := app.BuildConfirmationEntryInfo(app.ActionConfirmLedger, res.EntryID, res.Revision)
	data := quickCaptureDraftData{
		DraftID:  res.EntryID,
		Status:   res.Entry.Status,
		Input:    markUntrusted("quick_capture_input", parsed.Input),
		Tokens:   tokens,
		Entry:    projectLedgerEntry(res.Entry, nil, true),
		Warnings: warnings,
		RequiredConfirmation: draftConfirmationRequirement{
			Required:         true,
			PermissionLevel:  "C",
			ExpectedRevision: res.Revision,
			EntryPoint:       confirmInfo.UIURI,
			CLICommand:       confirmInfo.CLICommand,
			Reason:           confirmInfo.Instructions,
		},
		Receipt: draftReceipt{
			AuditID:          res.AuditID,
			ChangeID:         res.ChangeID,
			ChangeSeq:        res.ChangeSeq,
			IdempotencyKey:   args.IdempotencyKey,
			IdempotentReplay: res.IdempotentReplay,
			AfterHash:        res.AfterHash,
			EventHash:        res.EventHash,
			OccurredAt:       res.OccurredAt,
		},
	}
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.EntryID, res.AuditID, res.ChangeID}, warnings)
	return s.packEnvelopeResult(env, false)
}

// --- yunshu.reimbursement.list ---

type reimbursementListArgs struct {
	Status   string `json:"status,omitempty"`
	Currency string `json:"currency,omitempty"`
	Limit    int    `json:"limit,omitempty"`
}

type mcpReimbursementItem struct {
	ClaimID           string         `json:"claim_id"`
	EntryID           string         `json:"entry_id"`
	ClaimedMinor      int64          `json:"claimed_minor"`
	FXSnapshotID      *string        `json:"fx_snapshot_id,omitempty"`
	AddedAt           string         `json:"added_at"`
	AuditID           string         `json:"audit_id"`
	RemovedAt         *string        `json:"removed_at,omitempty"`
	EntryCurrency     string         `json:"entry_currency,omitempty"`
	EntryMerchant     *UntrustedText `json:"entry_merchant,omitempty"`
	EntryBusinessDate string         `json:"entry_business_date,omitempty"`
}

type mcpReimbursementClaim struct {
	ClaimID        string                                `json:"claim_id"`
	Title          UntrustedText                         `json:"title"`
	Counterparty   *UntrustedText                        `json:"counterparty,omitempty"`
	Currency       string                                `json:"currency"`
	Status         string                                `json:"status"`
	SubmittedOn    *string                               `json:"submitted_on,omitempty"`
	Revision       int                                   `json:"revision"`
	CreatedAt      string                                `json:"created_at"`
	UpdatedAt      string                                `json:"updated_at"`
	ClaimedMinor   int64                                 `json:"claimed_minor"`
	SettledMinor   int64                                 `json:"settled_minor"`
	RemainingMinor int64                                 `json:"remaining_minor"`
	Items          []mcpReimbursementItem                `json:"items"`
	Settlements    []app.ReimbursementSettlementSnapshot `json:"settlements"`
}

type reimbursementListData struct {
	Items                    []mcpReimbursementClaim `json:"items"`
	Total                    int                     `json:"total"`
	InTransitReceivableMinor int64                   `json:"in_transit_receivable_minor"`
	Currency                 string                  `json:"currency"`
}

func handleReimbursementList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = app.FormulaAggNetReimbV
	if err := validateStrictInt64Keys(rawArgs, "limit"); err != nil {
		return s.errorToolResult(asOf, "reimbursement.list", formula, err)
	}
	var args reimbursementListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "reimbursement.list", formula, err)
	}
	res, err := s.app.ListReimbursementClaims(ctx, app.ListReimbursementClaimsQuery{
		Status:   args.Status,
		Currency: args.Currency,
		Limit:    args.Limit,
	})
	if err != nil {
		return s.errorToolResult(asOf, "reimbursement.list", formula, err)
	}

	items := make([]mcpReimbursementClaim, 0, len(res.Items))
	refs := make([]string, 0, len(res.Items))
	for _, c := range res.Items {
		cItems := make([]mcpReimbursementItem, 0, len(c.Items))
		for _, it := range c.Items {
			cItems = append(cItems, mcpReimbursementItem{
				ClaimID:           it.ClaimID,
				EntryID:           it.EntryID,
				ClaimedMinor:      it.ClaimedMinor,
				FXSnapshotID:      it.FXSnapshotID,
				AddedAt:           it.AddedAt,
				AuditID:           it.AuditID,
				RemovedAt:         it.RemovedAt,
				EntryCurrency:     it.EntryCurrency,
				EntryMerchant:     markUntrustedPtr("merchant", it.EntryMerchant),
				EntryBusinessDate: it.EntryBusinessDate,
			})
		}
		settlements := c.Settlements
		if settlements == nil {
			settlements = []app.ReimbursementSettlementSnapshot{}
		}
		items = append(items, mcpReimbursementClaim{
			ClaimID:        c.ClaimID,
			Title:          markUntrusted("reimbursement_title", c.Title),
			Counterparty:   markUntrustedPtr("reimbursement_counterparty", c.Counterparty),
			Currency:       c.Currency,
			Status:         c.Status,
			SubmittedOn:    c.SubmittedOn,
			Revision:       c.Revision,
			CreatedAt:      c.CreatedAt,
			UpdatedAt:      c.UpdatedAt,
			ClaimedMinor:   c.ClaimedMinor,
			SettledMinor:   c.SettledMinor,
			RemainingMinor: c.RemainingMinor,
			Items:          cItems,
			Settlements:    settlements,
		})
		refs = append(refs, c.ClaimID)
	}
	state := model.StateComplete
	if res.Total == 0 {
		state = model.StateEmpty
	}
	data := reimbursementListData{
		Items:                    items,
		Total:                    res.Total,
		InTransitReceivableMinor: res.InTransitReceivableMinor,
		Currency:                 res.Currency,
	}
	env := makeSuccessEnvelope(asOf, state, "reimbursement.list", formula, model.EmptyCoverage(), &data, refs, nil)
	return s.packEnvelopeResult(env, false)
}

// --- yunshu.reimbursement.draft_settlement ---

type reimbursementDraftSettlementArgs struct {
	ClaimID          string  `json:"claim_id"`
	EntryID          string  `json:"entry_id"`
	SettledMinor     *int64  `json:"settled_minor"`
	IdempotencyKey   string  `json:"idempotency_key"`
	SettledOn        string  `json:"settled_on,omitempty"`
	FXSnapshotID     *string `json:"fx_snapshot_id,omitempty"`
	ExpectedRevision int     `json:"expected_revision,omitempty"`
	Reason           string  `json:"reason,omitempty"`
}

type mcpClaimTotals struct {
	ClaimID                 string `json:"claim_id"`
	Status                  string `json:"status"`
	Currency                string `json:"currency"`
	Revision                int    `json:"revision"`
	ClaimedMinor            int64  `json:"claimed_minor"`
	SettledMinor            int64  `json:"settled_minor"`
	RemainingMinor          int64  `json:"remaining_minor"`
	ProjectedRemainingMinor int64  `json:"projected_remaining_minor"`
}

type reimbursementDraftSettlementData struct {
	SettlementDraftID    string                       `json:"settlement_draft_id"`
	Status               string                       `json:"status"`
	ClaimID              string                       `json:"claim_id"`
	EntryID              string                       `json:"entry_id"`
	SettledMinor         int64                        `json:"settled_minor"`
	SettledOn            string                       `json:"settled_on"`
	Currency             string                       `json:"currency"`
	ClaimBalanceMinor    int64                        `json:"claim_balance_minor"`
	ClaimTotals          mcpClaimTotals               `json:"claim_totals"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}

func handleReimbursementDraftSettlement(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "reimbursement.draft_settlement; permission=D; status=pending"
	const formula = "reimbursement-draft-v1"

	if err := validateStrictInt64Keys(rawArgs, "settled_minor", "expected_revision"); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	var args reimbursementDraftSettlementArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.ClaimID) == "" || strings.TrimSpace(args.EntryID) == "" || strings.TrimSpace(args.IdempotencyKey) == "" {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "claim_id、entry_id、idempotency_key 必填"))
	}
	if args.SettledMinor == nil || *args.SettledMinor <= 0 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "settled_minor 必须为正整数（分）"))
	}
	if s.store == nil {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeStorageUnavailable, true, "报销结清草稿未绑定本地存储"))
	}

	settledOn := strings.TrimSpace(args.SettledOn)
	if settledOn == "" {
		settledOn = asOf.In(model.Shanghai).Format(time.DateOnly)
	}
	if _, err := time.ParseInLocation(time.DateOnly, settledOn, model.Shanghai); err != nil {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "settled_on 必须为 YYYY-MM-DD"))
	}

	claim, err := s.app.GetReimbursementClaim(ctx, args.ClaimID)
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if args.ExpectedRevision > 0 && claim.Revision != args.ExpectedRevision {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodeRevisionConflict, false, fmt.Sprintf("报销单版本冲突: 期望 %d 实际 %d", args.ExpectedRevision, claim.Revision)))
	}
	if claim.Status != "submitted" && claim.Status != "partially_settled" {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("仅 submitted / partially_settled 状态允许登记结清草稿，当前状态为 %s", claim.Status)))
	}
	if *args.SettledMinor > claim.RemainingMinor {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodeReimbursementExceeded, false,
				fmt.Sprintf("结清金额 %d 分超出报销单 %s 剩余未结清金额 %d 分", *args.SettledMinor, claim.ClaimID, claim.RemainingMinor)))
	}

	entry, err := s.app.GetEntry(ctx, args.EntryID)
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if !s.policy.ResourceScope.AllowsAccount(entry.AccountID) {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", entry.AccountID)))
	}
	if entry.Status == "voided" {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "已作废账目不能用于报销结清"))
	}
	if entry.Direction != "income" && entry.Direction != "transfer" {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("结清回款仅支持 income 或 transfer，当前 direction=%s", entry.Direction)))
	}

	payload := struct {
		ClaimID          string  `json:"claim_id"`
		EntryID          string  `json:"entry_id"`
		SettledMinor     int64   `json:"settled_minor"`
		SettledOn        string  `json:"settled_on"`
		FXSnapshotID     *string `json:"fx_snapshot_id,omitempty"`
		ExpectedRevision int     `json:"expected_revision"`
		Reason           string  `json:"reason,omitempty"`
	}{
		ClaimID:          claim.ClaimID,
		EntryID:          entry.EntryID,
		SettledMinor:     *args.SettledMinor,
		SettledOn:        settledOn,
		FXSnapshotID:     args.FXSnapshotID,
		ExpectedRevision: claim.Revision,
		Reason:           strings.TrimSpace(args.Reason),
	}
	inputHash := app.HashSnapshot(struct {
		Kind    string `json:"kind"`
		ActorID string `json:"actor_id"`
		Payload any    `json:"payload"`
	}{Kind: v06DraftKindSettlement, ActorID: s.policy.ActorID, Payload: payload})

	nowStr := asOf.In(model.Shanghai).Format(time.RFC3339Nano)
	var data reimbursementDraftSettlementData
	err = s.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPV06DraftsTableTx(ctx, tx); err != nil {
			return err
		}
		var prevHash, prevResult string
		rowErr := tx.QueryRowContext(ctx, `
			SELECT input_hash, result_json FROM v06_workflow_drafts
			WHERE kind = ? AND idempotency_key = ?`, v06DraftKindSettlement, args.IdempotencyKey,
		).Scan(&prevHash, &prevResult)
		if rowErr == nil {
			if prevHash != inputHash {
				return app.NewError(app.CodeIdempotencyConflict, false, "idempotency_key 已绑定不同的报销结清草稿")
			}
			if err := json.Unmarshal([]byte(prevResult), &data); err != nil {
				return err
			}
			data.Receipt.IdempotentReplay = true
			return nil
		}
		if !errors.Is(rowErr, sql.ErrNoRows) {
			return rowErr
		}

		var usedByEntry int64
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(settled_minor), 0) FROM reimbursement_settlement WHERE entry_id = ?`, entry.EntryID).Scan(&usedByEntry); err != nil {
			return err
		}
		if entry.Currency == claim.Currency && usedByEntry+*args.SettledMinor > entry.AmountMinor {
			return app.NewError(app.CodeReimbursementExceeded, false,
				fmt.Sprintf("回款账目 %s 累计核销 %d 分超出原账金额 %d 分", entry.EntryID, usedByEntry+*args.SettledMinor, entry.AmountMinor))
		}

		draftID := "sd_" + model.NewRequestID()
		auditEntry, err := (&app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
			TraceID:          draftID,
			ActorID:          s.policy.ActorID,
			ActorType:        "agent",
			Entrypoint:       "mcp",
			Action:           "reimbursement.draft_settlement",
			PermissionUsed:   "D",
			ResourceRefs:     []string{draftID, claim.ClaimID, entry.EntryID},
			IdempotencyKey:   args.IdempotencyKey,
			ExpectedRevision: claim.Revision,
			BeforeHash:       app.HashSnapshot(claim),
			AfterHash:        app.HashSnapshot(payload),
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		data = reimbursementDraftSettlementData{
			SettlementDraftID: draftID,
			Status:            "pending",
			ClaimID:           claim.ClaimID,
			EntryID:           entry.EntryID,
			SettledMinor:      *args.SettledMinor,
			SettledOn:         settledOn,
			Currency:          claim.Currency,
			ClaimBalanceMinor: claim.RemainingMinor,
			ClaimTotals: mcpClaimTotals{
				ClaimID:                 claim.ClaimID,
				Status:                  claim.Status,
				Currency:                claim.Currency,
				Revision:                claim.Revision,
				ClaimedMinor:            claim.ClaimedMinor,
				SettledMinor:            claim.SettledMinor,
				RemainingMinor:          claim.RemainingMinor,
				ProjectedRemainingMinor: claim.RemainingMinor - *args.SettledMinor,
			},
			RequiredConfirmation: draftConfirmationRequirement{
				Required:         true,
				PermissionLevel:  "C",
				ExpectedRevision: claim.Revision,
				EntryPoint:       "ui://reimbursements/claims/" + claim.ClaimID + "/settlement-draft/" + draftID,
				CLICommand:       fmt.Sprintf("yunshu settlement confirm %s --confirm <token>", draftID),
				Reason:           "报销结清草稿需人工通过本地 CLI/UI 一次性令牌确认后才会变更申领单状态",
			},
			Receipt: draftReceipt{
				AuditID:          auditEntry.AuditID,
				IdempotencyKey:   args.IdempotencyKey,
				IdempotentReplay: false,
				AfterHash:        auditEntry.AfterHash,
				EventHash:        auditEntry.EventHash,
				OccurredAt:       nowStr,
			},
		}
		payloadBytes, _ := json.Marshal(payload)
		resultBytes, _ := json.Marshal(data)
		_, err = tx.ExecContext(ctx, `
			INSERT INTO v06_workflow_drafts(
				draft_id, kind, target_id, base_revision, state, idempotency_key,
				input_hash, payload_json, result_json, audit_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)`,
			draftID, v06DraftKindSettlement, claim.ClaimID, claim.Revision, args.IdempotencyKey,
			inputHash, string(payloadBytes), string(resultBytes), auditEntry.AuditID, nowStr, nowStr,
		)
		return err
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, app.MapError(err))
	}

	warnings := []string{}
	if data.Receipt.IdempotentReplay {
		warnings = append(warnings, "idempotent_replay=true：复用既有结清草稿，未重复落库")
	}
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{data.SettlementDraftID, claim.ClaimID, data.Receipt.AuditID}, warnings)
	return s.packEnvelopeResult(env, false)
}

func projectReimbursementClaim(c app.ReimbursementClaimSnapshot) mcpReimbursementClaim {
	cItems := make([]mcpReimbursementItem, 0, len(c.Items))
	for _, it := range c.Items {
		cItems = append(cItems, mcpReimbursementItem{
			ClaimID:           it.ClaimID,
			EntryID:           it.EntryID,
			ClaimedMinor:      it.ClaimedMinor,
			FXSnapshotID:      it.FXSnapshotID,
			AddedAt:           it.AddedAt,
			AuditID:           it.AuditID,
			RemovedAt:         it.RemovedAt,
			EntryCurrency:     it.EntryCurrency,
			EntryMerchant:     markUntrustedPtr("merchant", it.EntryMerchant),
			EntryBusinessDate: it.EntryBusinessDate,
		})
	}
	settlements := c.Settlements
	if settlements == nil {
		settlements = []app.ReimbursementSettlementSnapshot{}
	}
	return mcpReimbursementClaim{
		ClaimID:        c.ClaimID,
		Title:          markUntrusted("reimbursement_title", c.Title),
		Counterparty:   markUntrustedPtr("reimbursement_counterparty", c.Counterparty),
		Currency:       c.Currency,
		Status:         c.Status,
		SubmittedOn:    c.SubmittedOn,
		Revision:       c.Revision,
		CreatedAt:      c.CreatedAt,
		UpdatedAt:      c.UpdatedAt,
		ClaimedMinor:   c.ClaimedMinor,
		SettledMinor:   c.SettledMinor,
		RemainingMinor: c.RemainingMinor,
		Items:          cItems,
		Settlements:    settlements,
	}
}

// --- C-level: yunshu.reimbursement.confirm_settlement ---

type reimbursementConfirmSettlementArgs struct {
	SettlementDraftID string `json:"settlement_draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	Reason            string `json:"reason,omitempty"`
}

type reimbursementConfirmSettlementData struct {
	SettlementDraftID string                `json:"settlement_draft_id"`
	SettlementID      string                `json:"settlement_id"`
	ClaimID           string                `json:"claim_id"`
	Status            string                `json:"status"`
	Revision          int                   `json:"revision"`
	Claim             mcpReimbursementClaim `json:"claim"`
	Receipt           confirmReceipt        `json:"receipt"`
}

func handleReimbursementConfirmSettlement(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "reimbursement.confirm_settlement; permission=C"
	const formula = "reimbursement-confirm-v1"

	if err := validateStrictInt64Keys(rawArgs, "expected_revision"); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	var args reimbursementConfirmSettlementArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.ConfirmationToken) == "" {
		info := app.BuildConfirmationEntryInfo(app.ActionConfirmReimbursementSettlement, args.SettlementDraftID, args.ExpectedRevision)
		return s.errorToolResult(asOf, scope, formula, confirmationRequiredErr(info))
	}

	if len(s.policy.ResourceScope.AccountIDs) > 0 && strings.TrimSpace(args.SettlementDraftID) != "" {
		if _, entryID, err := s.app.GetV06WorkflowDraftTarget(ctx, args.SettlementDraftID, v06DraftKindSettlement); err == nil && entryID != "" {
			if snap, err := s.app.GetEntry(ctx, entryID); err == nil {
				if !s.policy.ResourceScope.AllowsAccount(snap.AccountID) {
					return s.errorToolResult(asOf, scope, formula,
						app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", snap.AccountID)))
				}
			}
		}
	}

	res, err := s.app.ConfirmReimbursementSettlement(ctx, app.ConfirmReimbursementSettlementRequest{
		SettlementDraftID: args.SettlementDraftID,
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

	data := reimbursementConfirmSettlementData{
		SettlementDraftID: res.SettlementDraftID,
		SettlementID:      res.SettlementID,
		ClaimID:           res.ClaimID,
		Status:            res.Status,
		Revision:          res.Revision,
		Claim:             projectReimbursementClaim(res.Claim),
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
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.ClaimID, res.SettlementID, res.SettlementDraftID, res.AuditID, res.TokenID}, nil)
	return s.packEnvelopeResult(env, false)
}

// --- yunshu.fx.list ---

type fxListArgs struct {
	BaseCurrency  string `json:"base_currency,omitempty"`
	QuoteCurrency string `json:"quote_currency,omitempty"`
}

type mcpFXSnapshot struct {
	SnapshotID           string        `json:"snapshot_id"`
	BaseCurrency         string        `json:"base_currency"`
	QuoteCurrency        string        `json:"quote_currency"`
	RateNum              int64         `json:"rate_num"`
	RateDen              int64         `json:"rate_den"`
	RateRef              UntrustedText `json:"rate_ref"`
	RateTimestamp        string        `json:"rate_timestamp"`
	RateTimestampEpochMS int64         `json:"rate_timestamp_epoch_ms"`
	StaleAfterSeconds    int64         `json:"stale_after_seconds"`
	RoundingMode         string        `json:"rounding_mode"`
	ConfirmedBy          string        `json:"confirmed_by"`
	AuditID              string        `json:"audit_id,omitempty"`
	CreatedAt            string        `json:"created_at"`
}

type fxListData struct {
	Items []mcpFXSnapshot `json:"items"`
	Total int             `json:"total"`
}

func handleFXList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "fx-v1"
	var args fxListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "fx.list", formula, err)
	}
	snapshots, err := s.app.ListFXSnapshots(ctx, args.BaseCurrency, args.QuoteCurrency)
	if err != nil {
		return s.errorToolResult(asOf, "fx.list", formula, err)
	}
	items := make([]mcpFXSnapshot, 0, len(snapshots))
	refs := make([]string, 0, len(snapshots))
	for _, snap := range snapshots {
		items = append(items, mcpFXSnapshot{
			SnapshotID:           snap.SnapshotID,
			BaseCurrency:         snap.BaseCurrency,
			QuoteCurrency:        snap.QuoteCurrency,
			RateNum:              snap.RateNum,
			RateDen:              snap.RateDen,
			RateRef:              markUntrusted("rate_ref", snap.RateRef),
			RateTimestamp:        snap.RateTimestamp,
			RateTimestampEpochMS: snap.RateTimestampEpochMS,
			StaleAfterSeconds:    snap.StaleAfterSeconds,
			RoundingMode:         snap.RoundingMode,
			ConfirmedBy:          snap.ConfirmedBy,
			AuditID:              snap.AuditID,
			CreatedAt:            snap.CreatedAt,
		})
		refs = append(refs, snap.SnapshotID)
	}
	state := model.StateComplete
	if len(items) == 0 {
		state = model.StateEmpty
	}
	data := fxListData{Items: items, Total: len(items)}
	env := makeSuccessEnvelope(asOf, state, "fx.list", formula, model.EmptyCoverage(), &data, refs, nil)
	return s.packEnvelopeResult(env, false)
}

// --- yunshu.fx.draft_snapshot ---

type fxDraftSnapshotArgs struct {
	BaseCurrency      string `json:"base_currency"`
	QuoteCurrency     string `json:"quote_currency"`
	RateNum           *int64 `json:"rate_num"`
	RateDen           *int64 `json:"rate_den"`
	RateRef           string `json:"rate_ref"`
	RateTimestamp     string `json:"rate_timestamp"`
	StaleAfterSeconds *int64 `json:"stale_after_seconds"`
	IdempotencyKey    string `json:"idempotency_key"`
	Reason            string `json:"reason,omitempty"`
}

type fxDraftSnapshotData struct {
	FXDraftID            string                       `json:"fx_draft_id"`
	Status               string                       `json:"status"`
	BaseCurrency         string                       `json:"base_currency"`
	QuoteCurrency        string                       `json:"quote_currency"`
	RateNum              int64                        `json:"rate_num"`
	RateDen              int64                        `json:"rate_den"`
	RateRef              UntrustedText                `json:"rate_ref"`
	RateTimestamp        string                       `json:"rate_timestamp"`
	StaleAfterSeconds    int64                        `json:"stale_after_seconds"`
	RoundingMode         string                       `json:"rounding_mode"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}

func handleFXDraftSnapshot(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "fx.draft_snapshot; permission=D; status=pending"
	const formula = "fx-draft-v1"

	if err := validateStrictInt64Keys(rawArgs, "rate_num", "rate_den", "stale_after_seconds"); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	var args fxDraftSnapshotArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.IdempotencyKey) == "" || len(args.IdempotencyKey) > 200 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 必填"))
	}
	base := strings.ToUpper(strings.TrimSpace(args.BaseCurrency))
	quote := strings.ToUpper(strings.TrimSpace(args.QuoteCurrency))
	if _, ok := model.CurrencyExponent(base); !ok {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("不支持的 base_currency: %q", args.BaseCurrency)))
	}
	if _, ok := model.CurrencyExponent(quote); !ok {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("不支持的 quote_currency: %q", args.QuoteCurrency)))
	}
	if base == quote {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "base_currency 与 quote_currency 不能相同"))
	}
	if args.RateNum == nil || *args.RateNum <= 0 || args.RateDen == nil || *args.RateDen <= 0 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "rate_num 与 rate_den 必须为正整数"))
	}
	if args.StaleAfterSeconds == nil || *args.StaleAfterSeconds <= 0 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "stale_after_seconds 必须大于 0"))
	}
	rateRef := strings.TrimSpace(args.RateRef)
	if rateRef == "" {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "rate_ref 必填"))
	}
	rateTS := strings.TrimSpace(args.RateTimestamp)
	if _, err := time.Parse(time.RFC3339Nano, rateTS); err != nil {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "rate_timestamp 必须是带 offset 的 RFC 3339 时间"))
	}
	if s.store == nil {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeStorageUnavailable, true, "汇率草稿未绑定本地存储"))
	}

	payload := struct {
		BaseCurrency      string `json:"base_currency"`
		QuoteCurrency     string `json:"quote_currency"`
		RateNum           int64  `json:"rate_num"`
		RateDen           int64  `json:"rate_den"`
		RateRef           string `json:"rate_ref"`
		RateTimestamp     string `json:"rate_timestamp"`
		StaleAfterSeconds int64  `json:"stale_after_seconds"`
		Reason            string `json:"reason,omitempty"`
	}{
		BaseCurrency:      base,
		QuoteCurrency:     quote,
		RateNum:           *args.RateNum,
		RateDen:           *args.RateDen,
		RateRef:           rateRef,
		RateTimestamp:     rateTS,
		StaleAfterSeconds: *args.StaleAfterSeconds,
		Reason:            strings.TrimSpace(args.Reason),
	}
	inputHash := app.HashSnapshot(struct {
		Kind    string `json:"kind"`
		ActorID string `json:"actor_id"`
		Payload any    `json:"payload"`
	}{Kind: v06DraftKindFX, ActorID: s.policy.ActorID, Payload: payload})

	nowStr := asOf.In(model.Shanghai).Format(time.RFC3339Nano)
	var data fxDraftSnapshotData
	err := s.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPV06DraftsTableTx(ctx, tx); err != nil {
			return err
		}
		var prevHash, prevResult string
		rowErr := tx.QueryRowContext(ctx, `
			SELECT input_hash, result_json FROM v06_workflow_drafts
			WHERE kind = ? AND idempotency_key = ?`, v06DraftKindFX, args.IdempotencyKey,
		).Scan(&prevHash, &prevResult)
		if rowErr == nil {
			if prevHash != inputHash {
				return app.NewError(app.CodeIdempotencyConflict, false, "idempotency_key 已绑定不同的汇率草稿")
			}
			if err := json.Unmarshal([]byte(prevResult), &data); err != nil {
				return err
			}
			data.Receipt.IdempotentReplay = true
			return nil
		}
		if !errors.Is(rowErr, sql.ErrNoRows) {
			return rowErr
		}

		draftID := "fxd_" + model.NewRequestID()
		auditEntry, err := (&app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
			TraceID:        draftID,
			ActorID:        s.policy.ActorID,
			ActorType:      "agent",
			Entrypoint:     "mcp",
			Action:         "fx.draft_snapshot",
			PermissionUsed: "D",
			ResourceRefs:   []string{draftID, base + "/" + quote},
			IdempotencyKey: args.IdempotencyKey,
			BeforeHash:     "",
			AfterHash:      app.HashSnapshot(payload),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		data = fxDraftSnapshotData{
			FXDraftID:         draftID,
			Status:            "pending",
			BaseCurrency:      base,
			QuoteCurrency:     quote,
			RateNum:           *args.RateNum,
			RateDen:           *args.RateDen,
			RateRef:           markUntrusted("rate_ref", rateRef),
			RateTimestamp:     rateTS,
			StaleAfterSeconds: *args.StaleAfterSeconds,
			RoundingMode:      "half_away_from_zero",
			RequiredConfirmation: draftConfirmationRequirement{
				Required:         true,
				PermissionLevel:  "C",
				ExpectedRevision: 1,
				EntryPoint:       "ui://fx/drafts/" + draftID,
				CLICommand:       fmt.Sprintf("yunshu fx record --base %s --quote %s --rate-num %d --rate-den %d --rate-ref %q --rate-timestamp %s --stale-after %d --yes", base, quote, *args.RateNum, *args.RateDen, rateRef, rateTS, *args.StaleAfterSeconds),
				Reason:           "汇率快照草稿禁止原地修改或自动生效，须人工确认后追加不可变汇率快照",
			},
			Receipt: draftReceipt{
				AuditID:          auditEntry.AuditID,
				IdempotencyKey:   args.IdempotencyKey,
				IdempotentReplay: false,
				AfterHash:        auditEntry.AfterHash,
				EventHash:        auditEntry.EventHash,
				OccurredAt:       nowStr,
			},
		}
		payloadBytes, _ := json.Marshal(payload)
		resultBytes, _ := json.Marshal(data)
		_, err = tx.ExecContext(ctx, `
			INSERT INTO v06_workflow_drafts(
				draft_id, kind, target_id, base_revision, state, idempotency_key,
				input_hash, payload_json, result_json, audit_id, created_at, updated_at
			) VALUES (?, ?, ?, 1, 'pending', ?, ?, ?, ?, ?, ?, ?)`,
			draftID, v06DraftKindFX, base+"/"+quote, args.IdempotencyKey,
			inputHash, string(payloadBytes), string(resultBytes), auditEntry.AuditID, nowStr, nowStr,
		)
		return err
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, app.MapError(err))
	}

	warnings := []string{}
	if data.Receipt.IdempotentReplay {
		warnings = append(warnings, "idempotent_replay=true：复用既有汇率草稿，未重复落库")
	}
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{data.FXDraftID, data.Receipt.AuditID}, warnings)
	return s.packEnvelopeResult(env, false)
}

// --- C-level: yunshu.fx.confirm_snapshot ---

type fxConfirmSnapshotArgs struct {
	FXDraftID         string `json:"fx_draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	Reason            string `json:"reason,omitempty"`
}

type fxConfirmSnapshotData struct {
	FXDraftID  string         `json:"fx_draft_id"`
	SnapshotID string         `json:"snapshot_id"`
	Snapshot   mcpFXSnapshot  `json:"snapshot"`
	Receipt    confirmReceipt `json:"receipt"`
}

func handleFXConfirmSnapshot(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "fx.confirm_snapshot; permission=C"
	const formula = "fx-confirm-v1"

	if err := validateStrictInt64Keys(rawArgs, "expected_revision"); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	var args fxConfirmSnapshotArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	if strings.TrimSpace(args.ConfirmationToken) == "" {
		info := app.BuildConfirmationEntryInfo(app.ActionConfirmFXSnapshot, args.FXDraftID, args.ExpectedRevision)
		return s.errorToolResult(asOf, scope, formula, confirmationRequiredErr(info))
	}

	res, err := s.app.ConfirmFXSnapshot(ctx, app.ConfirmFXSnapshotRequest{
		FXDraftID:         args.FXDraftID,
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

	data := fxConfirmSnapshotData{
		FXDraftID:  res.FXDraftID,
		SnapshotID: res.SnapshotID,
		Snapshot: mcpFXSnapshot{
			SnapshotID:           res.Snapshot.SnapshotID,
			BaseCurrency:         res.Snapshot.BaseCurrency,
			QuoteCurrency:        res.Snapshot.QuoteCurrency,
			RateNum:              res.Snapshot.RateNum,
			RateDen:              res.Snapshot.RateDen,
			RateRef:              markUntrusted("rate_ref", res.Snapshot.RateRef),
			RateTimestamp:        res.Snapshot.RateTimestamp,
			RateTimestampEpochMS: res.Snapshot.RateTimestampEpochMS,
			StaleAfterSeconds:    res.Snapshot.StaleAfterSeconds,
			RoundingMode:         res.Snapshot.RoundingMode,
			ConfirmedBy:          res.Snapshot.ConfirmedBy,
			AuditID:              res.Snapshot.AuditID,
			CreatedAt:            res.Snapshot.CreatedAt,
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
	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{res.SnapshotID, res.FXDraftID, res.AuditID, res.TokenID}, nil)
	return s.packEnvelopeResult(env, false)
}

// --- yunshu.attachments.list ---

type attachmentsListArgs struct {
	EntityType string `json:"entity_type"`
	EntityID   string `json:"entity_id"`
}

type mcpAttachmentItem struct {
	LinkID       string        `json:"link_id"`
	BlobID       string        `json:"blob_id"`
	EntityType   string        `json:"entity_type"`
	EntityID     string        `json:"entity_id"`
	Role         string        `json:"role"`
	Caption      UntrustedText `json:"caption"`
	SortOrder    int           `json:"sort_order"`
	CreatedAt    string        `json:"created_at"`
	SHA256       string        `json:"sha256"`
	MimeType     string        `json:"mime_type"`
	Ext          string        `json:"ext"`
	ByteSize     int64         `json:"byte_size"`
	Width        *int          `json:"width"`
	Height       *int          `json:"height"`
	OrigFilename UntrustedText `json:"orig_filename"`
	ExifStripped bool          `json:"exif_stripped"`
	HasThumb     bool          `json:"has_thumb"`
}

type attachmentsListData struct {
	Items []mcpAttachmentItem `json:"items"`
	Total int                 `json:"total"`
}

func handleAttachmentsList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "attachments-v1"
	var args attachmentsListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "attachments.list", formula, err)
	}
	if len(s.policy.ResourceScope.AccountIDs) > 0 {
		if args.EntityType == "account" && !s.policy.ResourceScope.AllowsAccount(args.EntityID) {
			return s.errorToolResult(asOf, "attachments.list", formula,
				app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", args.EntityID)))
		}
		if args.EntityType == "entry" {
			if snap, err := s.app.GetEntry(ctx, args.EntityID); err == nil && !s.policy.ResourceScope.AllowsAccount(snap.AccountID) {
				return s.errorToolResult(asOf, "attachments.list", formula,
					app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", snap.AccountID)))
			}
		}
	}
	items, err := s.app.ListAttachments(ctx, args.EntityType, args.EntityID)
	if err != nil {
		return s.errorToolResult(asOf, "attachments.list", formula, err)
	}
	out := make([]mcpAttachmentItem, 0, len(items))
	refs := make([]string, 0, len(items))
	for _, it := range items {
		out = append(out, mcpAttachmentItem{
			LinkID:       it.LinkID,
			BlobID:       it.BlobID,
			EntityType:   it.EntityType,
			EntityID:     it.EntityID,
			Role:         it.Role,
			Caption:      markUntrusted("attachment_caption", it.Caption),
			SortOrder:    it.SortOrder,
			CreatedAt:    it.CreatedAt,
			SHA256:       it.SHA256,
			MimeType:     it.MimeType,
			Ext:          it.Ext,
			ByteSize:     it.ByteSize,
			Width:        it.Width,
			Height:       it.Height,
			OrigFilename: markUntrusted("attachment_filename", it.OrigFilename),
			ExifStripped: it.ExifStripped,
			HasThumb:     it.HasThumb,
		})
		refs = append(refs, it.LinkID)
	}
	state := model.StateComplete
	if len(out) == 0 {
		state = model.StateEmpty
	}
	data := attachmentsListData{Items: out, Total: len(out)}
	env := makeSuccessEnvelope(asOf, state, "attachments.list", formula, model.EmptyCoverage(), &data, refs, nil)
	return s.packEnvelopeResult(env, false)
}

// --- yunshu.archive.candidates & yunshu.archive.export ---

type archiveCandidatesArgs struct {
	ArchiveDir string `json:"archive_dir,omitempty"`
}

type archiveCandidatesCounts struct {
	RemovedAttachmentLinks int `json:"removed_attachment_links"`
	VoidedEntries          int `json:"voided_entries"`
	ArchivedAssets         int `json:"archived_assets"`
	ArchivedLiabilities    int `json:"archived_liabilities"`
	EndedSubscriptions     int `json:"ended_subscriptions"`
	SettledReimbursements  int `json:"settled_reimbursements"`
	TerminalGoals          int `json:"terminal_goals"`
}

type archiveCandidatesData struct {
	ArchiveDir  string                  `json:"archive_dir"`
	Bundles     []store.ArchiveRecord   `json:"bundles"`
	Candidates  archiveCandidatesCounts `json:"candidates"`
	BundleCount int                     `json:"bundle_count"`
}

func resolveSafeMCPArchiveDir(s *Server, requested string) (string, error) {
	trimmed := strings.TrimSpace(requested)
	if trimmed == "" {
		if strings.TrimSpace(s.dbPath) != "" {
			return store.DefaultArchiveDir(s.dbPath), nil
		}
		if s.store != nil && strings.TrimSpace(s.store.Path()) != "" && s.store.Path() != ":memory:" {
			return store.DefaultArchiveDir(s.store.Path()), nil
		}
		return "", app.NewError(app.CodeStorageUnavailable, true, "未配置归档目录")
	}
	if strings.ContainsRune(trimmed, 0) {
		return "", app.NewError(app.CodeInvalidArgument, false, "归档目录路径无效")
	}
	for _, seg := range strings.Split(strings.ReplaceAll(trimmed, "\\", "/"), "/") {
		if seg == ".." {
			return "", app.NewError(app.CodeInvalidArgument, false, "归档目录不允许包含路径穿越片段")
		}
	}
	absDir, err := filepath.Abs(trimmed)
	if err != nil {
		return "", app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	if info, err := os.Lstat(absDir); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return "", app.NewError(app.CodeInvalidArgument, false, "归档目录不能是符号链接且必须为目录")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	return absDir, nil
}

func handleArchiveCandidates(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "archive-v1"
	var args archiveCandidatesArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "archive.candidates", formula, err)
	}
	if s.store == nil {
		return s.errorToolResult(asOf, "archive.candidates", formula, app.NewError(app.CodeStorageUnavailable, true, "归档工具未绑定本地存储"))
	}
	targetDir, err := resolveSafeMCPArchiveDir(s, args.ArchiveDir)
	if err != nil {
		return s.errorToolResult(asOf, "archive.candidates", formula, err)
	}
	bundles, err := store.ListArchiveBundles(targetDir)
	if err != nil {
		return s.errorToolResult(asOf, "archive.candidates", formula, app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	if bundles == nil {
		bundles = []store.ArchiveRecord{}
	}
	var counts archiveCandidatesCounts
	err = s.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		countIfExists := func(table, query string, dst *int) error {
			var exists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)`, table).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return nil
			}
			return tx.QueryRowContext(ctx, query).Scan(dst)
		}
		if err := countIfExists("attachment_link", `SELECT COUNT(*) FROM attachment_link WHERE removed_at IS NOT NULL`, &counts.RemovedAttachmentLinks); err != nil {
			return err
		}
		if err := countIfExists("ledger_entries", `SELECT COUNT(*) FROM ledger_entries WHERE status = 'voided'`, &counts.VoidedEntries); err != nil {
			return err
		}
		if err := countIfExists("assets", `SELECT COUNT(*) FROM assets WHERE archived_at IS NOT NULL`, &counts.ArchivedAssets); err != nil {
			return err
		}
		if err := countIfExists("liabilities", `SELECT COUNT(*) FROM liabilities WHERE archived_at IS NOT NULL`, &counts.ArchivedLiabilities); err != nil {
			return err
		}
		if err := countIfExists("subscriptions", `SELECT COUNT(*) FROM subscriptions WHERE lifecycle_status = 'ended'`, &counts.EndedSubscriptions); err != nil {
			return err
		}
		if err := countIfExists("reimbursement_claim", `SELECT COUNT(*) FROM reimbursement_claim WHERE status IN ('settled','rejected','written_off')`, &counts.SettledReimbursements); err != nil {
			return err
		}
		return countIfExists("goals", `SELECT COUNT(*) FROM goals WHERE status IN ('achieved','cancelled','converted')`, &counts.TerminalGoals)
	})
	if err != nil {
		return s.errorToolResult(asOf, "archive.candidates", formula, app.MapError(err))
	}
	refs := make([]string, 0, len(bundles))
	for _, b := range bundles {
		refs = append(refs, b.ArchiveFile)
	}
	data := archiveCandidatesData{
		ArchiveDir:  targetDir,
		Bundles:     bundles,
		Candidates:  counts,
		BundleCount: len(bundles),
	}
	env := makeSuccessEnvelope(asOf, model.StateComplete, "archive.candidates", formula, model.EmptyCoverage(), &data, refs, nil)
	return s.packEnvelopeResult(env, false)
}

type archiveExportArgs struct {
	IdempotencyKey string `json:"idempotency_key"`
	DestDir        string `json:"dest_dir,omitempty"`
}

type archiveExportReceipt struct {
	IdempotencyKey   string `json:"idempotency_key"`
	IdempotentReplay bool   `json:"idempotent_replay"`
	AuditID          string `json:"audit_id"`
}

type archiveExportData struct {
	ArchiveFile     string               `json:"archive_file"`
	ArchivePath     string               `json:"archive_path"`
	CreatedAt       string               `json:"created_at"`
	ArchiveBytes    int64                `json:"archive_bytes"`
	ArchiveSHA256   string               `json:"archive_sha256"`
	DBBytes         int64                `json:"db_bytes"`
	DBSHA256        string               `json:"db_sha256"`
	SchemaVersion   int                  `json:"schema_version"`
	AttachmentCount int                  `json:"attachment_count"`
	RowCounts       map[string]int64     `json:"row_counts"`
	AuditHeadHash   string               `json:"audit_head_hash,omitempty"`
	Receipt         archiveExportReceipt `json:"receipt"`
}

func handleArchiveExport(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "archive.export; permission=D"
	const formula = "archive-v1"
	var args archiveExportArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	key := strings.TrimSpace(args.IdempotencyKey)
	if key == "" || len(key) > 200 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 必填"))
	}
	if s.store == nil {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeStorageUnavailable, true, "归档导出未绑定本地存储"))
	}
	targetDir, err := resolveSafeMCPArchiveDir(s, args.DestDir)
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}
	fingerprint := fmt.Sprintf("%x", sha256.Sum256([]byte(targetDir)))

	s.backupMu.Lock()
	if prior, ok := s.archiveIdempotency[key]; ok {
		s.backupMu.Unlock()
		if prior.Fingerprint != fingerprint {
			return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeIdempotencyConflict, false, "idempotency_key 已绑定不同归档导出目录"))
		}
		replay := prior.Data
		replay.Receipt.IdempotentReplay = true
		env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &replay, []string{replay.ArchiveFile, replay.Receipt.AuditID}, []string{"idempotent replay"})
		return s.packEnvelopeResult(env, false)
	}
	s.backupMu.Unlock()

	m, err := s.store.ExportArchiveBundle(ctx, targetDir)
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	f, err := os.Open(m.Path)
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	h := sha256.New()
	n, copyErr := io.Copy(h, f)
	_ = f.Close()
	if copyErr != nil {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeStorageUnavailable, true, copyErr.Error()))
	}
	rowCounts := m.RowCounts
	if rowCounts == nil {
		rowCounts = map[string]int64{}
	}
	auditID := "audit_" + model.NewRequestID()
	data := archiveExportData{
		ArchiveFile:     filepath.Base(m.Path),
		ArchivePath:     m.Path,
		CreatedAt:       m.CreatedAt.In(model.Shanghai).Format(time.RFC3339),
		ArchiveBytes:    n,
		ArchiveSHA256:   hex.EncodeToString(h.Sum(nil)),
		DBBytes:         m.Bytes,
		DBSHA256:        m.SHA256,
		SchemaVersion:   m.SchemaVersion,
		AttachmentCount: len(m.AttachmentHashes),
		RowCounts:       rowCounts,
		AuditHeadHash:   m.AuditHeadHash,
		Receipt: archiveExportReceipt{
			IdempotencyKey:   key,
			IdempotentReplay: false,
			AuditID:          auditID,
		},
	}

	s.backupMu.Lock()
	s.archiveIdempotency[key] = archiveExportResult{Fingerprint: fingerprint, Data: data}
	s.backupMu.Unlock()

	env := makeSuccessEnvelope(asOf, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{data.ArchiveFile, auditID}, nil)
	return s.packEnvelopeResult(env, false)
}
