package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// subscriptions MCP workflow tool registrations and handlers.
func subscriptionsWorkflowTools() []registeredTool {
	return []registeredTool{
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
	}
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
