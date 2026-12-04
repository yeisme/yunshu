package main

import (
	"fmt"
	"strings"

	"yunshu/internal/app"
)

const (
	toolLedgerConfirm               = "yunshu.ledger.confirm"
	toolLedgerReverse               = "yunshu.ledger.reverse"
	toolSubscriptionsDraftChange    = "yunshu.subscriptions.draft_change"
	toolSubscriptionsConfirmChange  = "yunshu.subscriptions.confirm_change"
	toolAnomaliesList               = "yunshu.anomalies.list"
	toolAnomaliesTriageDraft        = "yunshu.anomalies.triage_draft"
	toolAnomaliesConfirmTriage      = "yunshu.anomalies.confirm_triage"
	toolAmortizationPreview         = "yunshu.amortization.preview"
	toolAmortizationDraftApply      = "yunshu.amortization.draft_apply"
	toolAmortizationConfirmApply    = "yunshu.amortization.confirm_apply"
	toolInvestmentsPositions        = "yunshu.investments.positions"
	toolInvestmentsReconcileDraft   = "yunshu.investments.reconcile_draft"
	toolInvestmentsConfirmReconcile = "yunshu.investments.confirm_reconcile"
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

type amortizationSliceArg struct {
	Index          int          `json:"index,omitempty"`
	PeriodStart    string       `json:"period_start"`
	PeriodEnd      string       `json:"period_end"`
	AmountMinor    strictInt64  `json:"amount_minor"`
	RemainderMinor *strictInt64 `json:"remainder_minor,omitempty"`
	Currency       string       `json:"currency,omitempty"`
	Status         string       `json:"status,omitempty"`
}

type observedPositionArg struct {
	AssetID          string       `json:"asset_id,omitempty"`
	Symbol           string       `json:"symbol"`
	QuantityDecimal  string       `json:"quantity_decimal"`
	MarketValueMinor *strictInt64 `json:"market_value_minor,omitempty"`
	Currency         string       `json:"currency"`
}

func workflowTools() []registeredTool {
	tools := make([]registeredTool, 0, 11)
	tools = append(tools, ledgerWorkflowTools()...)
	tools = append(tools, subscriptionsWorkflowTools()...)
	tools = append(tools, anomaliesWorkflowTools()...)
	tools = append(tools, amortizationWorkflowTools()...)
	tools = append(tools, investmentsWorkflowTools()...)
	return tools
}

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
