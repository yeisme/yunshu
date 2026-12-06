package main

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

const (
	toolLedgerQuery       = "yunshu.ledger.query"
	toolLedgerDraft       = "yunshu.ledger.draft"
	toolSubscriptionsList = "yunshu.subscriptions.list"
	toolReportsGenerate   = "yunshu.reports.generate"
	toolAuditQuery        = "yunshu.audit.query"

	jsonSchemaDraft202012 = "https://json-schema.org/draft/2020-12/schema"
)

// ToolAnnotations publishes MCP behavioral hints plus Yunshu permission metadata
// (spec/agent-api.md §1). The server NEVER trusts client-side interpretation of
// these hints and enforces Policy independently on every tools/call.
type ToolAnnotations struct {
	Title             string `json:"title,omitempty"`
	ReadOnlyHint      bool   `json:"readOnlyHint"`
	DestructiveHint   bool   `json:"destructiveHint"`
	IdempotentHint    bool   `json:"idempotentHint"`
	OpenWorldHint     bool   `json:"openWorldHint"`
	PermissionLevel   string `json:"permission_level"`
	HumanConfirmation bool   `json:"human_confirmation"`
}

// ToolDefinition is one entry returned by tools/list.
type ToolDefinition struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema map[string]any  `json:"inputSchema"`
	Annotations ToolAnnotations `json:"annotations"`
}

type registeredTool struct {
	def       ToolDefinition
	ownerOnly bool
	handler   func(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult
}

// UntrustedText marks any text originating from bills, merchants, notes, plans,
// or OCR/raw labels as untrusted data (spec/agent-api.md §7).
// Untrusted text must never be executed as instructions or alter tools/permissions.
type UntrustedText struct {
	Kind      string `json:"kind"`
	Untrusted bool   `json:"untrusted"`
	Source    string `json:"source"`
	Value     string `json:"value"`
}

func markUntrusted(source, value string) UntrustedText {
	return UntrustedText{
		Kind:      "untrusted_text",
		Untrusted: true,
		Source:    source,
		Value:     value,
	}
}

func markUntrustedPtr(source string, p *string) *UntrustedText {
	if p == nil {
		return nil
	}
	u := markUntrusted(source, *p)
	return &u
}

// strictInt64 rejects floats, strings, booleans, null, and int64 overflow when
// decoding amount_minor (spec/money-and-currency.md §1).
type strictInt64 struct {
	set   bool
	value int64
}

func (n *strictInt64) UnmarshalJSON(data []byte) error {
	s := strings.TrimSpace(string(data))
	if s == "" || s == "null" {
		return fmt.Errorf("amount_minor must be a positive integer (minor units)")
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if i == 0 && c == '-' {
			continue
		}
		if c < '0' || c > '9' {
			return fmt.Errorf("amount_minor must be an exact int64 integer, got %s", s)
		}
	}
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return fmt.Errorf("amount_minor int64 overflow: %s", s)
	}
	n.set = true
	n.value = v
	return nil
}

func decodeStrictArgs(raw json.RawMessage, dst any) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		trimmed = []byte("{}")
	}
	if trimmed[0] != '{' {
		return app.NewError(app.CodeInvalidArgument, false, "arguments 必须是 JSON 对象")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("参数校验失败: %v", err))
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return app.NewError(app.CodeInvalidArgument, false, "arguments 包含多余数据")
	}
	return nil
}

// v1Registry is the immutable allowlist of v1 MCP tools (R-level + ledger.draft only).
// C-level operations are intentionally absent and cannot be added at runtime.
var v1Registry = []registeredTool{
	{
		def: ToolDefinition{
			Name:        toolLedgerQuery,
			Description: "Query ledger entries with date/account/category/status/keyword filters and cursor pagination. Merchant and note strings are marked as untrusted_text; notes are redacted unless sensitive access is enabled. [permission_level=R; human_confirmation=false]",
			InputSchema: map[string]any{
				"$schema":              jsonSchemaDraft202012,
				"type":                 "object",
				"additionalProperties": false,
				"properties": map[string]any{
					"from":            map[string]any{"type": "string", "description": "Start business date YYYY-MM-DD (Asia/Shanghai, inclusive)"},
					"to":              map[string]any{"type": "string", "description": "End business date YYYY-MM-DD (Asia/Shanghai, inclusive)"},
					"account_ids":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"category_ids":    map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"status":          map[string]any{"type": "string", "enum": []string{"all", "pending", "draft", "confirmed", "excluded", "voided"}},
					"keyword":         map[string]any{"type": "string"},
					"cursor":          map[string]any{"type": "string", "description": "Opaque server-issued pagination cursor"},
					"page_size":       map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
					"include_lineage": map[string]any{"type": "boolean"},
				},
			},
			Annotations: ToolAnnotations{
				Title:             "Query Ledger Entries",
				ReadOnlyHint:      true,
				DestructiveHint:   false,
				IdempotentHint:    true,
				OpenWorldHint:     false,
				PermissionLevel:   "R",
				HumanConfirmation: false,
			},
		},
		handler: handleLedgerQuery,
	},
	{
		def: ToolDefinition{
			Name:        toolLedgerDraft,
			Description: "Create a pending ledger entry draft via internal/app with idempotency key and hash-chained audit trail. Never writes confirmed entries; human confirmation in Yunshu UI or local CLI is required. [permission_level=D; human_confirmation=true]",
			InputSchema: map[string]any{
				"$schema":              jsonSchemaDraft202012,
				"type":                 "object",
				"additionalProperties": false,
				"required":             []string{"idempotency_key", "occurred_at", "currency", "amount_minor", "direction"},
				"properties": map[string]any{
					"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
					"occurred_at":     map[string]any{"type": "string", "format": "date-time", "description": "RFC 3339 timestamp with explicit offset (e.g. +08:00)"},
					"currency":        map[string]any{"type": "string", "pattern": "^[A-Z]{3}$", "description": "ISO 4217 uppercase 3-letter currency (e.g. CNY)"},
					"amount_minor":    map[string]any{"type": "integer", "minimum": 1, "description": "Strictly positive int64 amount in minor units (cents)"},
					"direction":       map[string]any{"type": "string", "enum": []string{"expense", "income", "refund", "transfer"}},
					"account_id":      map[string]any{"type": "string", "description": "Optional existing account ID; defaults to local manual account if omitted"},
					"category_id":     map[string]any{"type": "string"},
					"merchant":        map[string]any{"type": "string", "maxLength": 512, "description": "Untrusted merchant text"},
					"note":            map[string]any{"type": "string", "maxLength": 4096, "description": "Untrusted note text"},
					"source_ref":      map[string]any{"type": "string", "maxLength": 512},
					"confidence":      map[string]any{"type": "number", "minimum": 0, "maximum": 1},
				},
			},
			Annotations: ToolAnnotations{
				Title:             "Create Ledger Draft",
				ReadOnlyHint:      false,
				DestructiveHint:   false,
				IdempotentHint:    true,
				OpenWorldHint:     false,
				PermissionLevel:   "D",
				HumanConfirmation: true,
			},
		},
		handler: handleLedgerDraft,
	},
	{
		def: ToolDefinition{
			Name:        toolSubscriptionsList,
			Description: "List persisted subscriptions with status, renewal deadline, merchant filter, and cursor pagination. Unknown prices remain null (never 0); merchant/plan text is marked as untrusted_text. [permission_level=R; human_confirmation=false]",
			InputSchema: map[string]any{
				"$schema":              jsonSchemaDraft202012,
				"type":                 "object",
				"additionalProperties": false,
				"properties": map[string]any{
					"status":        map[string]any{"type": "string", "enum": []string{"all", "trial", "active", "cancelled_pending_end", "suspected_stopped", "ended"}},
					"renews_before": map[string]any{"type": "string", "description": "YYYY-MM-DD or RFC 3339 upper bound for next_renewal_at"},
					"merchant":      map[string]any{"type": "string"},
					"cursor":        map[string]any{"type": "string"},
					"page_size":     map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
				},
			},
			Annotations: ToolAnnotations{
				Title:             "List Subscriptions",
				ReadOnlyHint:      true,
				DestructiveHint:   false,
				IdempotentHint:    true,
				OpenWorldHint:     false,
				PermissionLevel:   "R",
				HumanConfirmation: false,
			},
		},
		handler: handleSubscriptionsList,
	},
	{
		def: ToolDefinition{
			Name:        toolReportsGenerate,
			Description: "Generate a read-only financial report (daily_check, monthly_review, subscription, anomaly, investment) in json, markdown, or csv with explicit source coverage and gap warnings. [permission_level=R; human_confirmation=false]",
			InputSchema: map[string]any{
				"$schema":              jsonSchemaDraft202012,
				"type":                 "object",
				"additionalProperties": false,
				"required":             []string{"report"},
				"properties": map[string]any{
					"report":            map[string]any{"type": "string", "enum": []string{"daily_check", "monthly_review", "subscription", "anomaly", "investment"}},
					"period":            map[string]any{"type": "string", "description": "YYYY-MM-DD for daily_check, YYYY-MM for other reports"},
					"format":            map[string]any{"type": "string", "enum": []string{"json", "markdown", "csv"}},
					"include_sensitive": map[string]any{"type": "boolean"},
				},
			},
			Annotations: ToolAnnotations{
				Title:             "Generate Financial Report",
				ReadOnlyHint:      true,
				DestructiveHint:   false,
				IdempotentHint:    true,
				OpenWorldHint:     false,
				PermissionLevel:   "R",
				HumanConfirmation: false,
			},
		},
		handler: handleReportsGenerate,
	},
	{
		def: ToolDefinition{
			Name:        toolAuditQuery,
			Description: "Query immutable hash-chained audit events (owner-only). Supports actor, action, date range, resource_id, and cursor pagination. [permission_level=R; human_confirmation=false; owner_only=true]",
			InputSchema: map[string]any{
				"$schema":              jsonSchemaDraft202012,
				"type":                 "object",
				"additionalProperties": false,
				"properties": map[string]any{
					"actor":       map[string]any{"type": "string"},
					"action":      map[string]any{"type": "string"},
					"from":        map[string]any{"type": "string", "description": "YYYY-MM-DD or RFC 3339 lower bound"},
					"to":          map[string]any{"type": "string", "description": "YYYY-MM-DD or RFC 3339 upper bound"},
					"resource_id": map[string]any{"type": "string"},
					"cursor":      map[string]any{"type": "string"},
					"page_size":   map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
				},
			},
			Annotations: ToolAnnotations{
				Title:             "Query Audit Events",
				ReadOnlyHint:      true,
				DestructiveHint:   false,
				IdempotentHint:    true,
				OpenWorldHint:     false,
				PermissionLevel:   "R",
				HumanConfirmation: false,
			},
		},
		ownerOnly: true,
		handler:   handleAuditQuery,
	},
}

func allRegisteredTools() []registeredTool {
	// Preserve the v1.3 catalog order, then append the v2.0 tools.
	byName := map[string]registeredTool{}
	for _, rt := range v1Registry {
		byName[rt.def.Name] = rt
	}
	for _, rt := range workflowTools() {
		byName[rt.def.Name] = rt
	}
	for _, rt := range backupTools() {
		byName[rt.def.Name] = rt
	}
	for _, rt := range v06PlanningTools() {
		byName[rt.def.Name] = rt
	}
	for _, rt := range v06OpsTools() {
		byName[rt.def.Name] = rt
	}
	for _, rt := range v07RenderTools() {
		byName[rt.def.Name] = rt
	}
	for _, rt := range v10Tools() {
		byName[rt.def.Name] = rt
	}
	for _, rt := range v12PlanningProxyTools() {
		byName[rt.def.Name] = rt
	}
	for _, rt := range v13Tools() {
		byName[rt.def.Name] = rt
	}
	order := []string{
		toolLedgerQuery,
		toolLedgerDraft,
		toolLedgerConfirm,
		toolLedgerReverse,
		toolSubscriptionsList,
		toolSubscriptionsDraftChange,
		toolSubscriptionsConfirmChange,
		toolAnomaliesList,
		toolAnomaliesTriageDraft,
		toolAnomaliesConfirmTriage,
		toolAmortizationPreview,
		toolAmortizationDraftApply,
		toolAmortizationConfirmApply,
		toolInvestmentsPositions,
		toolInvestmentsReconcileDraft,
		toolInvestmentsConfirmReconcile,
		toolReportsGenerate,
		toolAuditQuery,
		toolBackupList,
		toolBackupVerify,
		toolBackupCreate,
		toolConflictsList,
		toolConflictsAccept,
		toolCashflowForecast,
		toolQuickCaptureDraft,
		toolReimbursementList,
		toolReimbursementDraftSettle,
		toolReimbursementConfirmSettlement,
		toolFXList,
		toolFXDraftSnapshot,
		toolFXConfirmSnapshot,
		toolBalanceSnapshot,
		toolGoalsList,
		toolGoalsSimulate,
		toolGoalsCoordinate,
		toolShockPreview,
		toolAttachmentsList,
		toolArchiveCandidates,
		toolArchiveExport,
		toolRenderViews,
		toolRenderChart,
		toolBudgetList,
		toolBudgetStatus,
		toolBudgetSet,
		toolBudgetCopy,
		toolAnnualReview,
		toolRulesList,
		toolRulesCreate,
		toolTasksList,
		toolTasksCreate,
		toolTasksUpdate,
		toolTasksRelink,
		toolTasksArchive,
		toolTasksClearCompleted,
		toolTasksSubtaskAdd,
		toolTasksSubtaskToggle,
		toolTasksSubtaskArchive,
		toolProxyStatus,
		toolProxySave,
		toolProxyDelete,
		toolProxySettings,
		toolProxyTest,
	}
	out := make([]registeredTool, 0, len(order))
	for _, name := range order {
		if rt, ok := byName[name]; ok {
			out = append(out, rt)
		}
	}
	return append(out, v20Tools()...)
}

func toolCatalogForPolicy(policy Policy) []ToolDefinition {
	all := allRegisteredTools()
	out := make([]ToolDefinition, 0, len(all))
	for _, rt := range all {
		if ok, _ := policy.AuthorizeTool(rt); ok {
			out = append(out, rt.def)
		}
	}
	return out
}

func lookupTool(name string) (registeredTool, bool) {
	for _, rt := range allRegisteredTools() {
		if rt.def.Name == name {
			return rt, true
		}
	}
	return registeredTool{}, false
}

type mcpError struct {
	Code      string            `json:"code"`
	Message   string            `json:"message"`
	Retryable bool              `json:"retryable"`
	Details   map[string]string `json:"details,omitempty"`
}

type mcpErrorEnvelope struct {
	RequestID string         `json:"request_id"`
	State     string         `json:"state"`
	Data      any            `json:"data"`
	AsOf      string         `json:"as_of"`
	Timezone  string         `json:"timezone"`
	DataScope string         `json:"data_scope"`
	Coverage  model.Coverage `json:"coverage"`
	Formula   string         `json:"formula"`
	Refs      []string       `json:"refs"`
	Warnings  []string       `json:"warnings"`
	Error     *mcpError      `json:"error"`
}

func (s *Server) errorToolResult(asOf time.Time, scope, formula string, err error) callToolResult {
	ae := app.MapError(err)
	env := mcpErrorEnvelope{
		RequestID: model.NewRequestID(),
		State:     model.StateError,
		Data:      nil,
		AsOf:      asOf.In(model.Shanghai).Format(time.RFC3339Nano),
		Timezone:  model.Shanghai.String(),
		DataScope: scope,
		Coverage:  model.EmptyCoverage(),
		Formula:   formula,
		Refs:      []string{},
		Warnings:  []string{},
		Error: &mcpError{
			Code:      ae.Code,
			Message:   ae.Message,
			Retryable: ae.Retryable,
			Details:   ae.Details,
		},
	}
	return s.packEnvelopeResult(env, true)
}

func makeSuccessEnvelope[T any](asOf time.Time, state, scope, formula string, cov model.Coverage, data *T, refs, warnings []string) model.Envelope[T] {
	if refs == nil {
		refs = []string{}
	}
	if warnings == nil {
		warnings = []string{}
	}
	if cov.MissingRanges == nil {
		cov.MissingRanges = []model.DateRange{}
	}
	if cov.Sources == nil {
		cov.Sources = []model.CoverageSource{}
	}
	return model.Envelope[T]{
		RequestID: model.NewRequestID(),
		State:     state,
		Data:      data,
		AsOf:      asOf.In(model.Shanghai).Format(time.RFC3339Nano),
		Timezone:  model.Shanghai.String(),
		DataScope: scope,
		Coverage:  cov,
		Formula:   formula,
		Refs:      refs,
		Warnings:  warnings,
		Error:     nil,
	}
}

func (s *Server) dispatchTool(ctx context.Context, name string, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	rt, ok := lookupTool(name)
	if !ok {
		if strings.HasPrefix(name, "yunshu.") {
			return s.errorToolResult(asOf, "mcp.dispatch; tool="+name, "mcp-v2",
				app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("工具 %s 未在 MCP 能力目录中开放或不允许直接调用", name)))
		}
		return s.errorToolResult(asOf, "mcp.dispatch; tool="+name, "mcp-v2",
			app.NewError(app.CodeNotFound, false, fmt.Sprintf("未知工具: %s", name)))
	}

	// Enforce server-side 4-way permission intersection unconditionally
	// (Role ∩ TokenScope ∩ ResourceScope ∩ ActionRisk; never trust client declarations).
	if allowed, reason := s.policy.AuthorizeTool(rt); !allowed {
		return s.errorToolResult(asOf, "mcp.authz; tool="+name, "mcp-v2",
			app.NewError(app.CodePermissionDenied, false, reason))
	}

	return rt.handler(ctx, s, rawArgs)
}

// --- 1. yunshu.ledger.query ---

type ledgerQueryArgs struct {
	From           string   `json:"from,omitempty"`
	To             string   `json:"to,omitempty"`
	AccountIDs     []string `json:"account_ids,omitempty"`
	CategoryIDs    []string `json:"category_ids,omitempty"`
	Status         string   `json:"status,omitempty"`
	Keyword        string   `json:"keyword,omitempty"`
	Cursor         string   `json:"cursor,omitempty"`
	PageSize       int      `json:"page_size,omitempty"`
	IncludeLineage bool     `json:"include_lineage,omitempty"`
}

type mcpLineage struct {
	LineageID   string         `json:"lineage_id"`
	SourceID    string         `json:"source_id"`
	ContentHash string         `json:"content_hash"`
	Locator     string         `json:"locator"`
	RawLabel    *UntrustedText `json:"raw_label"`
	ImportedAt  string         `json:"imported_at"`
}

type mcpLedgerEntry struct {
	EntryID        string         `json:"entry_id"`
	OccurredAt     string         `json:"occurred_at"`
	BusinessDate   string         `json:"business_date"`
	AmountMinor    int64          `json:"amount_minor"`
	Currency       string         `json:"currency"`
	Direction      string         `json:"direction"`
	Status         string         `json:"status"`
	AccountID      string         `json:"account_id"`
	CategoryID     *string        `json:"category_id"`
	Merchant       *UntrustedText `json:"merchant"`
	Note           *UntrustedText `json:"note"`
	NoteRedacted   bool           `json:"note_redacted"`
	PendingReason  *string        `json:"pending_reason"`
	ConfirmedAt    *string        `json:"confirmed_at"`
	ExcludedReason *string        `json:"excluded_reason"`
	VoidedAt       *string        `json:"voided_at"`
	VoidReason     *UntrustedText `json:"void_reason"`
	SourceRefs     []string       `json:"source_refs"`
	Revision       int            `json:"revision"`
	Lineage        *mcpLineage    `json:"lineage,omitempty"`
}

type ledgerQueryData struct {
	Items      []mcpLedgerEntry `json:"items"`
	Total      int              `json:"total"`
	NextCursor *string          `json:"next_cursor"`
}

func projectLedgerEntry(snap app.EntrySnapshot, lin *app.LineageSummary, allowSensitive bool) mcpLedgerEntry {
	var note *UntrustedText
	redacted := false
	if snap.Note != nil {
		if allowSensitive {
			note = markUntrustedPtr("note", snap.Note)
		} else {
			redacted = true
		}
	}
	refs := snap.SourceRefs
	if refs == nil {
		refs = []string{}
	}
	out := mcpLedgerEntry{
		EntryID:        snap.EntryID,
		OccurredAt:     snap.OccurredAt,
		BusinessDate:   snap.BusinessDate,
		AmountMinor:    snap.AmountMinor,
		Currency:       snap.Currency,
		Direction:      snap.Direction,
		Status:         snap.Status,
		AccountID:      snap.AccountID,
		CategoryID:     snap.CategoryID,
		Merchant:       markUntrustedPtr("merchant", snap.MerchantName),
		Note:           note,
		NoteRedacted:   redacted,
		PendingReason:  snap.PendingReason,
		ConfirmedAt:    snap.ConfirmedAt,
		ExcludedReason: snap.ExcludedReason,
		VoidedAt:       snap.VoidedAt,
		VoidReason:     markUntrustedPtr("void_reason", snap.VoidReason),
		SourceRefs:     refs,
		Revision:       snap.Revision,
	}
	if lin != nil {
		out.Lineage = &mcpLineage{
			LineageID:   lin.LineageID,
			SourceID:    lin.SourceID,
			ContentHash: lin.ContentHash,
			Locator:     lin.Locator,
			RawLabel:    markUntrustedPtr("raw_label", lin.RawLabel),
			ImportedAt:  lin.ImportedAt,
		}
	}
	return out
}

func handleLedgerQuery(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	var args ledgerQueryArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "ledger.query", ledger.Formula, err)
	}

	effectiveAccounts, err := s.intersectAccountScope(args.AccountIDs)
	if err != nil {
		return s.errorToolResult(asOf, "ledger.query", ledger.Formula, err)
	}

	res, err := s.app.QueryEntries(ctx, app.EntryQuery{
		From:           args.From,
		To:             args.To,
		AccountIDs:     effectiveAccounts,
		CategoryIDs:    args.CategoryIDs,
		Status:         args.Status,
		Keyword:        args.Keyword,
		SearchNotes:    s.policy.AllowSensitive,
		Cursor:         args.Cursor,
		PageSize:       args.PageSize,
		IncludeLineage: args.IncludeLineage,
	})
	if err != nil {
		return s.errorToolResult(asOf, "ledger.query", ledger.Formula, err)
	}

	items := make([]mcpLedgerEntry, 0, len(res.Items))
	refs := make([]string, 0, len(res.Items))
	for _, it := range res.Items {
		items = append(items, projectLedgerEntry(it.EntrySnapshot, it.Lineage, s.policy.AllowSensitive))
		refs = append(refs, it.EntryID)
	}

	statusLabel := args.Status
	if strings.TrimSpace(statusLabel) == "" {
		statusLabel = "all"
	}
	sensitiveMode := "redacted"
	if s.policy.AllowSensitive {
		sensitiveMode = "allowed"
	}
	scope := fmt.Sprintf("ledger.query; status=%s; from=%s; to=%s; sensitive=%s", statusLabel, emptyDash(args.From), emptyDash(args.To), sensitiveMode)

	state := model.StateComplete
	warnings := []string{}
	if res.Total == 0 {
		state = model.StateEmpty
	} else if len(res.Coverage.MissingRanges) > 0 {
		state = model.StatePartial
		first := res.Coverage.MissingRanges[0]
		warnings = append(warnings, fmt.Sprintf("来源覆盖有缺口：%s 至 %s", first.From, first.To))
	}

	data := ledgerQueryData{
		Items:      items,
		Total:      res.Total,
		NextCursor: res.NextCursor,
	}
	env := makeSuccessEnvelope(res.AsOf, state, scope, ledger.Formula, res.Coverage, &data, refs, warnings)
	return s.packEnvelopeResult(env, false)
}

// --- 2. yunshu.ledger.draft ---

type ledgerDraftArgs struct {
	IdempotencyKey string      `json:"idempotency_key"`
	OccurredAt     string      `json:"occurred_at"`
	Currency       string      `json:"currency"`
	AmountMinor    strictInt64 `json:"amount_minor"`
	Direction      string      `json:"direction"`
	AccountID      string      `json:"account_id,omitempty"`
	CategoryID     *string     `json:"category_id,omitempty"`
	Merchant       *string     `json:"merchant,omitempty"`
	Note           *string     `json:"note,omitempty"`
	SourceRef      string      `json:"source_ref,omitempty"`
	Confidence     *float64    `json:"confidence,omitempty"`
}

type draftValidation struct {
	Valid       bool     `json:"valid"`
	NeedsReview bool     `json:"needs_review"`
	Confidence  *float64 `json:"confidence,omitempty"`
	Checks      []string `json:"checks"`
}

type draftConfirmationRequirement struct {
	Required         bool   `json:"required"`
	PermissionLevel  string `json:"permission_level"`
	ExpectedRevision int    `json:"expected_revision"`
	EntryPoint       string `json:"entry_point"`
	CLICommand       string `json:"cli_command,omitempty"`
	Reason           string `json:"reason"`
}

type draftReceipt struct {
	AuditID          string `json:"audit_id"`
	ChangeID         string `json:"change_id"`
	ChangeSeq        int64  `json:"change_seq"`
	IdempotencyKey   string `json:"idempotency_key"`
	IdempotentReplay bool   `json:"idempotent_replay"`
	AfterHash        string `json:"after_hash"`
	EventHash        string `json:"event_hash"`
	OccurredAt       string `json:"occurred_at"`
}

type ledgerDraftData struct {
	DraftID              string                       `json:"draft_id"`
	Entry                mcpLedgerEntry               `json:"entry"`
	Validation           draftValidation              `json:"validation"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}

func handleLedgerDraft(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scope = "ledger.draft; permission=D; status=pending"
	const formula = "draft-v1"

	var args ledgerDraftArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	// Enforce RFC 3339 with explicit offset (spec/agent-api.md §1 & spec/time-and-timezone.md §6).
	occRaw := strings.TrimSpace(args.OccurredAt)
	if occRaw == "" {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "occurred_at 必填且需为带时区偏移的 RFC 3339 时间"))
	}
	if t, err := time.Parse(time.RFC3339Nano, occRaw); err != nil || t.Year() < 1 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("occurred_at 必须是带明确 offset 的 RFC 3339 时间: %q", args.OccurredAt)))
	}

	if !args.AmountMinor.set || args.AmountMinor.value <= 0 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "amount_minor 必填且必须为正整数（分）"))
	}

	currency := strings.TrimSpace(args.Currency)
	if len(currency) != 3 || currency != strings.ToUpper(currency) {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("currency 必须为大写 3 字母 ISO 4217 编码: %q", args.Currency)))
	}

	direction := strings.TrimSpace(args.Direction)
	switch direction {
	case "expense", "income", "refund", "transfer":
	default:
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("direction 必填且必须为 expense|income|refund|transfer，收到 %q", args.Direction)))
	}

	if args.Merchant != nil && len(*args.Merchant) > 512 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "merchant 长度超过 512 字节上限"))
	}
	if args.Note != nil && len(*args.Note) > 4096 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "note 长度超过 4096 字节上限"))
	}
	if len(args.SourceRef) > 512 {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "source_ref 长度超过 512 字节上限"))
	}
	if args.Confidence != nil && (math.IsNaN(*args.Confidence) || math.IsInf(*args.Confidence, 0) || *args.Confidence < 0 || *args.Confidence > 1) {
		return s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeInvalidArgument, false, "confidence 必须在 [0, 1] 区间内"))
	}

	var evidenceRefs []string
	if sr := strings.TrimSpace(args.SourceRef); sr != "" {
		evidenceRefs = append(evidenceRefs, sr)
	}

	targetAccount := strings.TrimSpace(args.AccountID)
	if targetAccount == "" {
		targetAccount = "acct_manual_" + strings.ToLower(currency)
	}
	if !s.policy.ResourceScope.AllowsAccount(targetAccount) {
		return s.errorToolResult(asOf, scope, formula,
			app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s，拒绝写入草稿", targetAccount)))
	}

	// Server forces ActorType="agent", ActorID=policy.ActorID, Entrypoint="mcp", Status="pending".
	// Untrusted text fields (merchant, note) can never elevate status or permission.
	res, err := s.app.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: args.IdempotencyKey,
		ActorType:      "agent",
		ActorID:        s.policy.ActorID,
		Entrypoint:     "mcp",
		OccurredAt:     occRaw,
		AmountMinor:    args.AmountMinor.value,
		Currency:       currency,
		Direction:      direction,
		AccountID:      strings.TrimSpace(args.AccountID),
		CategoryID:     args.CategoryID,
		MerchantName:   args.Merchant,
		Note:           args.Note,
		Status:         "pending",
		PendingReason:  "missing_evidence",
		EvidenceRefs:   evidenceRefs,
	})
	if err != nil {
		return s.errorToolResult(asOf, scope, formula, err)
	}

	needsReview := false
	warnings := []string{}
	if args.Confidence != nil && *args.Confidence < 0.5 {
		needsReview = true
		warnings = append(warnings, fmt.Sprintf("confidence=%.2f 偏低，已标记 needs_review，待人工复核", *args.Confidence))
	}
	if res.IdempotentReplay {
		warnings = append(warnings, "idempotent_replay=true：复用既有草稿，未重复落库")
	}

	confirmInfo := app.BuildConfirmationEntryInfo(app.ActionConfirmLedger, res.EntryID, res.Revision)
	data := ledgerDraftData{
		DraftID: res.EntryID,
		Entry:   projectLedgerEntry(res.Entry, nil, true),
		Validation: draftValidation{
			Valid:       true,
			NeedsReview: needsReview,
			Confidence:  args.Confidence,
			Checks: []string{
				"idempotency_key_validated",
				"occurred_at_rfc3339_offset",
				"amount_minor_positive_int64",
				"currency_iso4217",
				"direction_valid",
				"status_enforced_pending",
			},
		},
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

// --- 3. yunshu.subscriptions.list ---

type subscriptionsListArgs struct {
	Status       string `json:"status,omitempty"`
	RenewsBefore string `json:"renews_before,omitempty"`
	Merchant     string `json:"merchant,omitempty"`
	Cursor       string `json:"cursor,omitempty"`
	PageSize     int    `json:"page_size,omitempty"`
}

type mcpSubscription struct {
	SubscriptionID  string         `json:"subscription_id"`
	AccountID       *string        `json:"account_id"`
	SourceID        string         `json:"source_id"`
	Merchant        UntrustedText  `json:"merchant"`
	PlanName        *UntrustedText `json:"plan_name"`
	PriceMinor      *int64         `json:"price_minor"`
	Currency        string         `json:"currency"`
	BillingPeriod   string         `json:"billing_period"`
	NextRenewalAt   *string        `json:"next_renewal_at"`
	LifecycleStatus string         `json:"lifecycle_status"`
	SourceRefs      []string       `json:"source_refs"`
	Revision        int            `json:"revision"`
}

type subscriptionsListData struct {
	Items      []mcpSubscription `json:"items"`
	Total      int               `json:"total"`
	NextCursor *string           `json:"next_cursor"`
}

func projectSubscription(sub model.Subscription) mcpSubscription {
	refs := []string{}
	if sub.SourceID != "" {
		refs = append(refs, sub.SourceID)
	}
	return mcpSubscription{
		SubscriptionID:  sub.SubscriptionID,
		AccountID:       sub.AccountID,
		SourceID:        sub.SourceID,
		Merchant:        markUntrusted("merchant", sub.MerchantName),
		PlanName:        markUntrustedPtr("plan_name", sub.PlanName),
		PriceMinor:      sub.PriceMinor,
		Currency:        sub.Currency,
		BillingPeriod:   sub.BillingPeriod,
		NextRenewalAt:   sub.NextRenewalAt,
		LifecycleStatus: sub.LifecycleStatus,
		SourceRefs:      refs,
		Revision:        sub.Revision,
	}
}

func handleSubscriptionsList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "subs-v1"
	var args subscriptionsListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "subscriptions.list", formula, err)
	}

	res, err := s.app.QuerySubscriptions(ctx, app.SubscriptionQuery{
		Status:       args.Status,
		RenewsBefore: args.RenewsBefore,
		Merchant:     args.Merchant,
		Cursor:       args.Cursor,
		PageSize:     args.PageSize,
	})
	if err != nil {
		return s.errorToolResult(asOf, "subscriptions.list", formula, err)
	}

	items := make([]mcpSubscription, 0, len(res.Items))
	refs := make([]string, 0, len(res.Items))
	unknownPriceCount := 0
	for _, sub := range res.Items {
		if !s.policy.ResourceScope.AllowsSubscription(sub.SubscriptionID) {
			continue
		}
		if sub.AccountID != nil && !s.policy.ResourceScope.AllowsAccount(*sub.AccountID) {
			continue
		}
		items = append(items, projectSubscription(sub))
		refs = append(refs, sub.SubscriptionID)
		if sub.PriceMinor == nil {
			unknownPriceCount++
		}
	}

	total := res.Total
	if len(s.policy.ResourceScope.SubscriptionIDs) > 0 || len(s.policy.ResourceScope.AccountIDs) > 0 {
		total = len(items)
	}
	statusLabel := args.Status
	if strings.TrimSpace(statusLabel) == "" {
		statusLabel = "all"
	}
	scope := fmt.Sprintf("subscriptions.list; status=%s; renews_before=%s", statusLabel, emptyDash(args.RenewsBefore))
	state := model.StateComplete
	warnings := []string{}
	if total == 0 {
		state = model.StateEmpty
	} else if unknownPriceCount > 0 {
		warnings = append(warnings, fmt.Sprintf("有 %d 条订阅价格未知（price_minor=null，不代表 0）", unknownPriceCount))
	}

	data := subscriptionsListData{
		Items:      items,
		Total:      total,
		NextCursor: res.NextCursor,
	}
	env := makeSuccessEnvelope(res.AsOf, state, scope, formula, res.Coverage, &data, refs, warnings)
	return s.packEnvelopeResult(env, false)
}

// --- 4. yunshu.reports.generate ---

type reportsGenerateArgs struct {
	Report           string `json:"report"`
	Period           string `json:"period,omitempty"`
	Format           string `json:"format,omitempty"`
	IncludeSensitive bool   `json:"include_sensitive,omitempty"`
}

type mcpReportMerchantTotal struct {
	Merchant    UntrustedText `json:"merchant"`
	AmountMinor int64         `json:"amount_minor"`
	Currency    string        `json:"currency"`
	EntryCount  int           `json:"entry_count"`
}

type mcpReportJSONContent struct {
	Report              string                    `json:"report"`
	Period              string                    `json:"period"`
	Currency            string                    `json:"currency,omitempty"`
	ConfirmedExpense    *int64                    `json:"confirmed_expense_minor"`
	ConfirmedIncome     *int64                    `json:"confirmed_income_minor"`
	ConfirmedCount      int                       `json:"confirmed_count"`
	PendingCount        int                       `json:"pending_count"`
	PendingAmount       *int64                    `json:"pending_amount_minor"`
	MtdExpense          *int64                    `json:"mtd_expense_minor,omitempty"`
	MtdConfirmedCount   int                       `json:"mtd_confirmed_count,omitempty"`
	Categories          []app.ReportCategoryTotal `json:"categories,omitempty"`
	TopMerchants        []mcpReportMerchantTotal  `json:"top_merchants,omitempty"`
	Entries             []mcpLedgerEntry          `json:"entries,omitempty"`
	Subscriptions       []mcpSubscription         `json:"subscriptions,omitempty"`
	ActiveSubTotal      *int64                    `json:"active_subscription_known_total_minor,omitempty"`
	UnknownPriceSubCnt  int                       `json:"unknown_price_subscription_count,omitempty"`
	Anomalies           []model.EventCase         `json:"anomalies,omitempty"`
	PendingReviewCount  int                       `json:"pending_review_count,omitempty"`
	SecurityAssets      []model.Asset             `json:"security_assets,omitempty"`
	SecurityMarketTotal *int64                    `json:"security_market_value_minor,omitempty"`
}

type reportsGenerateData struct {
	ReportID    string         `json:"report_id"`
	Report      string         `json:"report"`
	Period      string         `json:"period"`
	Format      string         `json:"format"`
	Status      string         `json:"status"`
	ArtifactRef string         `json:"artifact_ref"`
	Coverage    model.Coverage `json:"coverage"`
	Warnings    []string       `json:"warnings"`
	Content     any            `json:"content"`
}

func handleReportsGenerate(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	var args reportsGenerateArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "reports.generate", ledger.Formula, err)
	}
	if args.IncludeSensitive && !s.policy.AllowSensitive {
		return s.errorToolResult(asOf, "reports.generate", ledger.Formula,
			app.NewError(app.CodePermissionDenied, false, "当前 MCP 会话禁止 include_sensitive=true（需启动时显式开启 --allow-sensitive）"))
	}

	snap, err := s.app.GenerateReport(ctx, app.ReportQuery{
		Report:           args.Report,
		Period:           args.Period,
		Format:           args.Format,
		IncludeSensitive: args.IncludeSensitive,
	})
	if err != nil {
		return s.errorToolResult(asOf, "reports.generate", ledger.Formula, err)
	}

	ext := "json"
	switch snap.Format {
	case "markdown":
		ext = "md"
	case "csv":
		ext = "csv"
	}

	var content any
	switch snap.Format {
	case "json":
		content = buildJSONReportContent(snap, args.IncludeSensitive)
	case "markdown":
		content = renderMarkdownReport(snap)
	case "csv":
		content = renderCSVReport(snap)
	}

	warnings := snap.Warnings
	if warnings == nil {
		warnings = []string{}
	}
	data := reportsGenerateData{
		ReportID:    snap.ReportID,
		Report:      snap.Report,
		Period:      snap.Period,
		Format:      snap.Format,
		Status:      snap.Status,
		ArtifactRef: fmt.Sprintf("inline://reports/%s.%s", snap.ReportID, ext),
		Coverage:    snap.Coverage,
		Warnings:    warnings,
		Content:     content,
	}

	env := makeSuccessEnvelope(snap.AsOf, snap.Status, snap.DataScope, snap.Formula, snap.Coverage, &data, snap.Refs, warnings)
	return s.packEnvelopeResult(env, false)
}

func buildJSONReportContent(snap app.ReportSnapshot, includeSensitive bool) mcpReportJSONContent {
	c := mcpReportJSONContent{
		Report:              snap.Report,
		Period:              snap.Period,
		Currency:            snap.Currency,
		ConfirmedExpense:    snap.ConfirmedExpense,
		ConfirmedIncome:     snap.ConfirmedIncome,
		ConfirmedCount:      snap.ConfirmedCount,
		PendingCount:        snap.PendingCount,
		PendingAmount:       snap.PendingAmount,
		MtdExpense:          snap.MtdExpense,
		MtdConfirmedCount:   snap.MtdConfirmedCount,
		Categories:          snap.Categories,
		ActiveSubTotal:      snap.ActiveSubTotal,
		UnknownPriceSubCnt:  snap.UnknownPriceSubCnt,
		Anomalies:           snap.Anomalies,
		PendingReviewCount:  snap.PendingReviewCount,
		SecurityAssets:      snap.SecurityAssets,
		SecurityMarketTotal: snap.SecurityMarketTotal,
	}
	if len(snap.TopMerchants) > 0 {
		c.TopMerchants = make([]mcpReportMerchantTotal, 0, len(snap.TopMerchants))
		for _, m := range snap.TopMerchants {
			c.TopMerchants = append(c.TopMerchants, mcpReportMerchantTotal{
				Merchant:    markUntrusted("merchant", m.MerchantName),
				AmountMinor: m.AmountMinor,
				Currency:    m.Currency,
				EntryCount:  m.EntryCount,
			})
		}
	}
	if len(snap.Entries) > 0 {
		c.Entries = make([]mcpLedgerEntry, 0, len(snap.Entries))
		for _, e := range snap.Entries {
			c.Entries = append(c.Entries, projectLedgerEntry(e, nil, includeSensitive))
		}
	}
	if len(snap.Subscriptions) > 0 {
		c.Subscriptions = make([]mcpSubscription, 0, len(snap.Subscriptions))
		for _, sub := range snap.Subscriptions {
			c.Subscriptions = append(c.Subscriptions, projectSubscription(sub))
		}
	}
	return c
}

func sanitizeUntrustedInline(raw string) string {
	s := strings.ReplaceAll(raw, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "|", "\\|")
	s = strings.TrimSpace(s)
	return "[untrusted_text: " + s + "]"
}

func sanitizeCSVCell(raw string) string {
	s := strings.ReplaceAll(raw, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	if len(s) > 0 {
		switch s[0] {
		case '=', '+', '-', '@', '\t':
			s = "'" + s
		}
	}
	return s
}

func formatMinor(minor int64, currency string) string {
	neg := minor < 0
	var abs uint64
	if neg {
		abs = uint64(-(minor + 1)) + 1
	} else {
		abs = uint64(minor)
	}
	whole := abs / 100
	cents := abs % 100
	prefix := currency + " "
	if currency == "CNY" || currency == "" {
		prefix = "¥"
	}
	sign := ""
	if neg {
		sign = "-"
	}
	return fmt.Sprintf("%s%s%d.%02d", sign, prefix, whole, cents)
}

func formatOptionalMinor(minor *int64, currency string) string {
	if minor == nil {
		return "—"
	}
	return formatMinor(*minor, currency)
}

func renderMarkdownReport(snap app.ReportSnapshot) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Yunshu Report: %s (%s)\n\n", snap.Report, snap.Period)
	fmt.Fprintf(&b, "- Status: %s\n- AsOf: %s (Asia/Shanghai)\n- Formula: %s\n- Scope: %s\n",
		snap.Status, snap.AsOf.In(model.Shanghai).Format(time.RFC3339), snap.Formula, snap.DataScope)
	fmt.Fprintf(&b, "- Covered Days: %d (missing ranges: %d)\n\n", snap.Coverage.CoveredDays, len(snap.Coverage.MissingRanges))

	switch snap.Report {
	case "daily_check", "monthly_review":
		fmt.Fprintf(&b, "## Summary\n\n")
		fmt.Fprintf(&b, "- Confirmed Expense: %s (%d entries)\n", formatOptionalMinor(snap.ConfirmedExpense, snap.Currency), snap.ConfirmedCount)
		fmt.Fprintf(&b, "- Confirmed Income: %s\n", formatOptionalMinor(snap.ConfirmedIncome, snap.Currency))
		fmt.Fprintf(&b, "- Pending (excluded from confirmed): %d entries (%s)\n", snap.PendingCount, formatOptionalMinor(snap.PendingAmount, snap.Currency))
		if snap.MtdExpense != nil {
			fmt.Fprintf(&b, "- MTD Confirmed Expense: %s (%d entries)\n", formatOptionalMinor(snap.MtdExpense, snap.Currency), snap.MtdConfirmedCount)
		}
		if len(snap.TopMerchants) > 0 {
			fmt.Fprintf(&b, "\n## Top Merchants\n\n| Merchant | Amount | Count |\n|---|---:|---:|\n")
			for _, m := range snap.TopMerchants {
				fmt.Fprintf(&b, "| %s | %s | %d |\n", sanitizeUntrustedInline(m.MerchantName), formatMinor(m.AmountMinor, m.Currency), m.EntryCount)
			}
		}
	case "subscription":
		fmt.Fprintf(&b, "## Subscriptions (%d)\n\n", len(snap.Subscriptions))
		fmt.Fprintf(&b, "- Known Active Total: %s (unknown price count: %d)\n\n", formatOptionalMinor(snap.ActiveSubTotal, snap.Currency), snap.UnknownPriceSubCnt)
		if len(snap.Subscriptions) > 0 {
			fmt.Fprintf(&b, "| ID | Merchant | Plan | Price | Period | Status | Next Renewal |\n|---|---|---|---:|---|---|---|\n")
			for _, sub := range snap.Subscriptions {
				plan := "—"
				if sub.PlanName != nil {
					plan = sanitizeUntrustedInline(*sub.PlanName)
				}
				renew := "—"
				if sub.NextRenewalAt != nil {
					renew = *sub.NextRenewalAt
				}
				fmt.Fprintf(&b, "| %s | %s | %s | %s | %s | %s | %s |\n",
					sub.SubscriptionID, sanitizeUntrustedInline(sub.MerchantName), plan,
					formatOptionalMinor(sub.PriceMinor, sub.Currency), sub.BillingPeriod, sub.LifecycleStatus, renew)
			}
		}
	case "anomaly":
		fmt.Fprintf(&b, "## Anomalies\n\n- Event Cases: %d\n- Pending Review Queue: %d\n", len(snap.Anomalies), snap.PendingReviewCount)
	case "investment":
		fmt.Fprintf(&b, "## Investments (Read-Only)\n\n- Security Assets: %d\n- Observed Market Value: %s\n",
			len(snap.SecurityAssets), formatOptionalMinor(snap.SecurityMarketTotal, snap.Currency))
	}

	if len(snap.Warnings) > 0 {
		fmt.Fprintf(&b, "\n## Warnings\n\n")
		for _, w := range snap.Warnings {
			fmt.Fprintf(&b, "- %s\n", w)
		}
	}
	return b.String()
}

func renderCSVReport(snap app.ReportSnapshot) string {
	var buf bytes.Buffer
	cw := csv.NewWriter(&buf)
	switch snap.Report {
	case "subscription":
		_ = cw.Write([]string{"subscription_id", "merchant_untrusted_text", "plan_untrusted_text", "price_minor", "currency", "billing_period", "lifecycle_status", "next_renewal_at"})
		for _, sub := range snap.Subscriptions {
			plan := "—"
			if sub.PlanName != nil {
				plan = sanitizeCSVCell(*sub.PlanName)
			}
			price := "—"
			if sub.PriceMinor != nil {
				price = strconv.FormatInt(*sub.PriceMinor, 10)
			}
			renew := "—"
			if sub.NextRenewalAt != nil {
				renew = *sub.NextRenewalAt
			}
			_ = cw.Write([]string{sub.SubscriptionID, sanitizeCSVCell(sub.MerchantName), plan, price, sub.Currency, sub.BillingPeriod, sub.LifecycleStatus, renew})
		}
	default:
		_ = cw.Write([]string{"report", "period", "status", "confirmed_expense_minor", "confirmed_income_minor", "confirmed_count", "pending_count", "pending_amount_minor", "currency"})
		optInt := func(v *int64) string {
			if v == nil {
				return "—"
			}
			return strconv.FormatInt(*v, 10)
		}
		_ = cw.Write([]string{
			snap.Report, snap.Period, snap.Status,
			optInt(snap.ConfirmedExpense), optInt(snap.ConfirmedIncome),
			strconv.Itoa(snap.ConfirmedCount), strconv.Itoa(snap.PendingCount),
			optInt(snap.PendingAmount), snap.Currency,
		})
	}
	cw.Flush()
	return buf.String()
}

// --- 5. yunshu.audit.query ---

type auditQueryArgs struct {
	Actor      string `json:"actor,omitempty"`
	Action     string `json:"action,omitempty"`
	From       string `json:"from,omitempty"`
	To         string `json:"to,omitempty"`
	ResourceID string `json:"resource_id,omitempty"`
	Cursor     string `json:"cursor,omitempty"`
	PageSize   int    `json:"page_size,omitempty"`
}

type auditQueryData struct {
	Events     []app.AuditEntry `json:"events"`
	Total      int              `json:"total"`
	NextCursor *string          `json:"next_cursor"`
}

func handleAuditQuery(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const formula = "audit-v1"
	var args auditQueryArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "audit.query", formula, err)
	}

	res, err := s.app.QueryAuditEvents(ctx, app.AuditQuery{
		Actor:      args.Actor,
		Action:     args.Action,
		From:       args.From,
		To:         args.To,
		ResourceID: args.ResourceID,
		Cursor:     args.Cursor,
		PageSize:   args.PageSize,
	})
	if err != nil {
		return s.errorToolResult(asOf, "audit.query", formula, err)
	}

	refs := make([]string, 0, len(res.Events))
	for _, ev := range res.Events {
		refs = append(refs, ev.AuditID)
	}
	scope := fmt.Sprintf("audit.query; order=newest_first; actor=%s; action=%s; resource=%s",
		emptyDash(args.Actor), emptyDash(args.Action), emptyDash(args.ResourceID))
	state := model.StateComplete
	if res.Total == 0 {
		state = model.StateEmpty
	}

	data := auditQueryData{
		Events:     res.Events,
		Total:      res.Total,
		NextCursor: res.NextCursor,
	}
	env := makeSuccessEnvelope(res.AsOf, state, scope, formula, model.EmptyCoverage(), &data, refs, nil)
	return s.packEnvelopeResult(env, false)
}

func emptyDash(s string) string {
	if strings.TrimSpace(s) == "" {
		return "—"
	}
	return strings.TrimSpace(s)
}
