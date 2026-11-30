package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// anomalies MCP workflow tool registrations and handlers.
func anomaliesWorkflowTools() []registeredTool {
	return []registeredTool{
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
	}
}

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
