package mcpserver

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// RequestMetadata carries transport-layer attribution for remote MCP requests
// (populated by HTTPHandler and forwarded to ApprovalHandler).
type RequestMetadata struct {
	SessionID   string
	AgentKeyID  string
	AgentName   string
	ClientIP    string
	NetworkZone string
}

type requestMetadataKey struct{}

// WithRequestMetadata attaches transport metadata to ctx.
func WithRequestMetadata(ctx context.Context, meta RequestMetadata) context.Context {
	return context.WithValue(ctx, requestMetadataKey{}, meta)
}

// RequestMetadataFromContext extracts transport metadata from ctx if present.
func RequestMetadataFromContext(ctx context.Context) (RequestMetadata, bool) {
	if ctx == nil {
		return RequestMetadata{}, false
	}
	meta, ok := ctx.Value(requestMetadataKey{}).(RequestMetadata)
	return meta, ok
}

// PendingApprovalInput describes a C-level tool invocation queued for asynchronous
// human Owner approval in remote_scoped transport mode.
type PendingApprovalInput struct {
	ToolName         string          `json:"tool_name"`
	Action           string          `json:"action"`
	TargetID         string          `json:"target_id"`
	ExpectedRevision int             `json:"expected_revision"`
	ArgumentsJSON    json.RawMessage `json:"arguments_json"`
	SummaryJSON      json.RawMessage `json:"summary_json,omitempty"`
	SummaryHash      string          `json:"summary_hash"`
	ActorID          string          `json:"actor_id"`
	AgentKeyID       string          `json:"agent_key_id,omitempty"`
	AgentName        string          `json:"agent_name,omitempty"`
	ClientIP         string          `json:"client_ip,omitempty"`
	NetworkZone      string          `json:"network_zone,omitempty"`
}

// PendingApprovalResult is returned by an injected ApprovalHandler after persisting
// a remote approval request for the Owner to review and stamp.
type PendingApprovalResult struct {
	ApprovalID   string `json:"approval_id"`
	State        string `json:"state,omitempty"`
	ExpiresAt    string `json:"expires_at"`
	PollURL      string `json:"poll_url"`
	SummaryHash  string `json:"summary_hash,omitempty"`
	Instructions string `json:"instructions,omitempty"`
}

// ApprovalPendingData is the structured data payload returned inside a remote MCP
// Envelope when a C-level action enters the async Owner approval queue.
type ApprovalPendingData struct {
	ApprovalID       string `json:"approval_id"`
	State            string `json:"state"`
	Action           string `json:"action"`
	ToolName         string `json:"tool_name"`
	TargetID         string `json:"target_id"`
	ExpectedRevision int    `json:"expected_revision"`
	ExpiresAt        string `json:"expires_at"`
	PollURL          string `json:"poll_url"`
	SummaryHash      string `json:"summary_hash,omitempty"`
	Instructions     string `json:"instructions"`
}

// ApprovalHandler receives C-level tool invocations from remote_scoped MCP sessions
// when no human-issued confirmation_token is present (or async_approval is requested).
// Implementations MUST persist the pending approval for Owner review and MUST NEVER
// self-issue a confirmation_token on behalf of an Agent.
type ApprovalHandler interface {
	CreatePendingApproval(ctx context.Context, input PendingApprovalInput) (PendingApprovalResult, error)
}

// ApprovalHandlerFunc adapts a function into an ApprovalHandler.
type ApprovalHandlerFunc func(ctx context.Context, input PendingApprovalInput) (PendingApprovalResult, error)

func (f ApprovalHandlerFunc) CreatePendingApproval(ctx context.Context, input PendingApprovalInput) (PendingApprovalResult, error) {
	return f(ctx, input)
}

// ExecuteApprovedTool atomically executes a C-level tool after the human Owner has
// stamped approval and minted a single-use confirmation_token on the host ledger.
// It re-checks policy authorization, injects confirmationToken into rawArgs, and
// disables async approval interception so execution hits the ledger directly.
func (s *Server) ExecuteApprovedTool(
	ctx context.Context,
	toolName string,
	rawArgs json.RawMessage,
	confirmationToken string,
	policy Policy,
) (CallToolResult, error) {
	now := s.now()
	name := strings.TrimSpace(toolName)
	scope := "mcp.approved_exec; tool=" + name
	const formula = "approval-exec-v1"

	tok := strings.TrimSpace(confirmationToken)
	if tok == "" {
		err := app.NewError(app.CodeConfirmationRequired, false, "执行已审批 C 级工具必须提供 confirmation_token")
		return s.errorToolResult(now, scope, formula, err), err
	}
	rt, ok := lookupTool(name)
	if !ok {
		err := app.NewError(app.CodeNotFound, false, fmt.Sprintf("未知工具: %s", name))
		return s.errorToolResult(now, scope, formula, err), err
	}
	if rt.def.Annotations.PermissionLevel != "C" {
		err := app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("ExecuteApprovedTool 仅允许执行 C 级工具，收到 %s (%s)", name, rt.def.Annotations.PermissionLevel))
		return s.errorToolResult(now, scope, formula, err), err
	}

	if policy.Role == "" && policy.AllowedLevels == nil && policy.ActorID == "" {
		policy = s.policy
	}
	if policy.TransportMode == "" {
		policy.TransportMode = TransportModeRemoteScoped
	}
	if err := policy.Validate(); err != nil {
		ae := app.NewError(app.CodeInvalidArgument, false, err.Error())
		return s.errorToolResult(now, scope, formula, ae), ae
	}
	if allowed, reason := policy.authorizeTool(rt); !allowed {
		ae := app.NewError(app.CodePermissionDenied, false, reason)
		return s.errorToolResult(now, scope, formula, ae), ae
	}

	mergedArgs, err := injectConfirmationToken(name, rawArgs, tok)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err), err
	}

	execSrv := s.cloneForRequest(policy, LatestProtocolVersion, nil)
	res := rt.handler(ctx, execSrv, mergedArgs)
	if res.IsError {
		return res, extractToolResultError(res)
	}
	return res, nil
}

func injectConfirmationToken(toolName string, rawArgs json.RawMessage, token string) (json.RawMessage, error) {
	trimmed := bytes.TrimSpace(rawArgs)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		trimmed = []byte("{}")
	}
	if trimmed[0] != '{' {
		return nil, app.NewError(app.CodeInvalidArgument, false, "arguments 必须是 JSON 对象")
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return nil, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("参数解析失败: %v", err))
	}
	if obj == nil {
		obj = map[string]json.RawMessage{}
	}
	delete(obj, "async_approval")
	tokJSON, err := json.Marshal(token)
	if err != nil {
		return nil, err
	}
	obj["confirmation_token"] = tokJSON
	if FinanceTool(toolName) {
		if rawRev, exists := obj["expected_revision"]; !exists || len(bytes.TrimSpace(rawRev)) == 0 || bytes.Equal(bytes.TrimSpace(rawRev), []byte("null")) || bytes.Equal(bytes.TrimSpace(rawRev), []byte("0")) {
			obj["expected_revision"] = json.RawMessage("1")
		}
	}
	out, err := json.Marshal(obj)
	if err != nil {
		return nil, err
	}
	return out, nil
}

func extractToolResultError(res CallToolResult) error {
	if len(res.Content) > 0 {
		var env MCPErrorEnvelope
		if err := json.Unmarshal([]byte(res.Content[0].Text), &env); err == nil && env.Error != nil && env.Error.Code != "" {
			ae := app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message)
			for k, v := range env.Error.Details {
				ae.WithDetail(k, v)
			}
			return ae
		}
	}
	return app.NewError(app.CodeStorageUnavailable, false, "C 级工具执行失败")
}

// maybeHandleRemoteCLevelApproval inspects a C-level tool call in remote_scoped mode.
// It returns (true, result) when it either rejected invalid input, created a pending
// approval via ApprovalHandler, or enforced confirmation_required; it returns (false, _)
// only when a non-empty confirmation_token was supplied (and async_approval is not true)
// or when ApprovalHandler is nil and the normal C-level handler should enforce confirmation_required.
func (s *Server) maybeHandleRemoteCLevelApproval(ctx context.Context, rt registeredTool, rawArgs json.RawMessage, asOf time.Time) (bool, CallToolResult) {
	toolName := rt.def.Name
	scope := "mcp.remote_approval; tool=" + toolName
	const formula = "approval-v3"

	cleanedArgs, asyncRequested, hasToken, err := inspectRemoteApprovalControlFields(rawArgs)
	if err != nil {
		return true, s.errorToolResult(asOf, scope, formula, err)
	}
	if hasToken && !asyncRequested {
		return false, CallToolResult{}
	}
	if s.approvalHandler == nil {
		if asyncRequested && hasToken {
			// Caller explicitly asked for async approval without a configured ApprovalHandler;
			// strip confirmation_token so normal handler rejects with YUNSHU_CONFIRMATION_REQUIRED.
			cleanedArgs = stripJSONKeys(cleanedArgs, "confirmation_token")
		}
		return true, rt.handler(ctx, s, cleanedArgs)
	}

	input, err := s.preparePendingApprovalInput(ctx, toolName, cleanedArgs)
	if err != nil {
		return true, s.errorToolResult(asOf, scope, formula, err)
	}

	res, err := s.approvalHandler.CreatePendingApproval(ctx, input)
	if err != nil {
		return true, s.errorToolResult(asOf, scope, formula, err)
	}
	approvalID := strings.TrimSpace(res.ApprovalID)
	if approvalID == "" {
		return true, s.errorToolResult(asOf, scope, formula, app.NewError(app.CodeStorageUnavailable, true, "审批处理器未返回有效的 approval_id"))
	}

	state := strings.TrimSpace(res.State)
	if state == "" {
		state = StateAwaitingApproval
	}
	summaryHash := strings.TrimSpace(res.SummaryHash)
	if summaryHash == "" {
		summaryHash = input.SummaryHash
	}
	instructions := strings.TrimSpace(res.Instructions)
	if instructions == "" {
		instructions = fmt.Sprintf("操作 %s（目标 %s）已提交远程异步审批单 %s，请由主人在已信任设备核对差异并落印批准", input.Action, input.TargetID, approvalID)
	}

	data := ApprovalPendingData{
		ApprovalID:       approvalID,
		State:            state,
		Action:           input.Action,
		ToolName:         input.ToolName,
		TargetID:         input.TargetID,
		ExpectedRevision: input.ExpectedRevision,
		ExpiresAt:        strings.TrimSpace(res.ExpiresAt),
		PollURL:          strings.TrimSpace(res.PollURL),
		SummaryHash:      summaryHash,
		Instructions:     instructions,
	}
	refs := []string{approvalID}
	if input.TargetID != "" && !strings.HasPrefix(input.TargetID, "{") {
		refs = append(refs, input.TargetID)
	}
	env := MCPErrorEnvelope{
		RequestID: model.NewRequestID(),
		State:     state,
		Data:      data,
		AsOf:      asOf.In(model.Shanghai).Format(time.RFC3339Nano),
		Timezone:  model.Shanghai.String(),
		DataScope: scope,
		Coverage:  model.EmptyCoverage(),
		Formula:   formula,
		Refs:      refs,
		Warnings:  []string{"远程 C 级操作已进入人工异步审批队列，账本尚未发生变更"},
		Error: &MCPError{
			Code:      CodeApprovalPending,
			Message:   instructions,
			Retryable: true,
			Details: map[string]string{
				"approval_id":  approvalID,
				"expires_at":   data.ExpiresAt,
				"poll_url":     data.PollURL,
				"action":       input.Action,
				"target_id":    input.TargetID,
				"summary_hash": summaryHash,
				"instructions": instructions,
			},
		},
	}
	return true, s.packEnvelopeResult(env, false)
}

func inspectRemoteApprovalControlFields(raw json.RawMessage) (cleaned json.RawMessage, asyncRequested bool, hasToken bool, err error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return []byte("{}"), false, false, nil
	}
	if trimmed[0] != '{' {
		return nil, false, false, app.NewError(app.CodeInvalidArgument, false, "arguments 必须是 JSON 对象")
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return nil, false, false, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("参数校验失败: %v", err))
	}
	if rawAsync, exists := obj["async_approval"]; exists {
		var flag bool
		if err := json.Unmarshal(rawAsync, &flag); err != nil {
			return nil, false, false, app.NewError(app.CodeInvalidArgument, false, "async_approval 必须为布尔值")
		}
		asyncRequested = flag
		delete(obj, "async_approval")
	}
	if rawTok, exists := obj["confirmation_token"]; exists {
		var tok string
		if err := json.Unmarshal(rawTok, &tok); err == nil && strings.TrimSpace(tok) != "" {
			hasToken = true
		}
	}
	cleaned, err = json.Marshal(obj)
	if err != nil {
		return nil, false, false, err
	}
	return cleaned, asyncRequested, hasToken, nil
}

func stripJSONKeys(raw json.RawMessage, keys ...string) json.RawMessage {
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &obj); err != nil {
		return raw
	}
	for _, k := range keys {
		delete(obj, k)
	}
	out, err := json.Marshal(obj)
	if err != nil {
		return raw
	}
	return out
}

func (s *Server) preparePendingApprovalInput(ctx context.Context, toolName string, cleanedArgs json.RawMessage) (PendingApprovalInput, error) {
	// Strip any confirmation_token from stored approval arguments; the Owner's approval
	// flow will atomically mint and burn a fresh human-issued confirmation_token later.
	sanitizedArgs := stripJSONKeys(cleanedArgs, "confirmation_token")

	var action, targetID string
	var expectedRev int
	summaryMap := map[string]any{
		"tool_name": toolName,
	}

	switch toolName {
	case ToolLedgerConfirm:
		var a confirmDraftArgs
		if err := decodeStrictArgs(cleanedArgs, &a); err != nil {
			return PendingApprovalInput{}, err
		}
		if strings.TrimSpace(a.DraftID) == "" || a.ExpectedRevision <= 0 {
			return PendingApprovalInput{}, app.NewError(app.CodeInvalidArgument, false, "draft_id 与正整数 expected_revision 必填")
		}
		if err := s.checkEntryAccountScope(ctx, a.DraftID); err != nil {
			return PendingApprovalInput{}, err
		}
		action, targetID, expectedRev = app.ActionConfirmLedger, strings.TrimSpace(a.DraftID), a.ExpectedRevision
		summaryMap["reason"] = a.Reason
		if s.app != nil {
			if snap, err := s.app.GetEntry(ctx, targetID); err == nil {
				summaryMap["entry_preview"] = map[string]any{
					"entry_id":      snap.EntryID,
					"account_id":    snap.AccountID,
					"amount_minor":  snap.AmountMinor,
					"currency":      snap.Currency,
					"direction":     snap.Direction,
					"status":        snap.Status,
					"business_date": snap.BusinessDate,
					"revision":      snap.Revision,
					"merchant":      markUntrustedPtr("merchant", snap.MerchantName),
				}
			}
		}

	case ToolLedgerReverse:
		var a struct {
			EntryID           string `json:"entry_id"`
			IdempotencyKey    string `json:"idempotency_key"`
			Reason            string `json:"reason"`
			ExpectedRevision  int    `json:"expected_revision"`
			ConfirmationToken string `json:"confirmation_token"`
		}
		if err := decodeStrictArgs(cleanedArgs, &a); err != nil {
			return PendingApprovalInput{}, err
		}
		if strings.TrimSpace(a.EntryID) == "" || strings.TrimSpace(a.IdempotencyKey) == "" || strings.TrimSpace(a.Reason) == "" || a.ExpectedRevision <= 0 {
			return PendingApprovalInput{}, app.NewError(app.CodeInvalidArgument, false, "entry_id、idempotency_key、reason 与正整数 expected_revision 必填")
		}
		if err := s.checkEntryAccountScope(ctx, a.EntryID); err != nil {
			return PendingApprovalInput{}, err
		}
		action, targetID, expectedRev = app.ActionReverseLedger, strings.TrimSpace(a.EntryID), a.ExpectedRevision
		summaryMap["reason"] = a.Reason
		if s.app != nil {
			if snap, err := s.app.GetEntry(ctx, targetID); err == nil {
				summaryMap["entry_preview"] = map[string]any{
					"entry_id":      snap.EntryID,
					"account_id":    snap.AccountID,
					"amount_minor":  snap.AmountMinor,
					"currency":      snap.Currency,
					"direction":     snap.Direction,
					"status":        snap.Status,
					"business_date": snap.BusinessDate,
					"revision":      snap.Revision,
					"merchant":      markUntrustedPtr("merchant", snap.MerchantName),
				}
			}
		}

	case ToolSubscriptionsConfirmChange:
		var a struct {
			ChangeDraftID     string `json:"change_draft_id"`
			ConfirmationToken string `json:"confirmation_token"`
			ExpectedRevision  int    `json:"expected_revision"`
		}
		if err := decodeStrictArgs(cleanedArgs, &a); err != nil {
			return PendingApprovalInput{}, err
		}
		if strings.TrimSpace(a.ChangeDraftID) == "" || a.ExpectedRevision <= 0 {
			return PendingApprovalInput{}, app.NewError(app.CodeInvalidArgument, false, "change_draft_id 与正整数 expected_revision 必填")
		}
		if (len(s.policy.ResourceScope.SubscriptionIDs) > 0 || len(s.policy.ResourceScope.AccountIDs) > 0) && s.app != nil {
			if subID, err := s.app.GetWorkflowDraftTarget(ctx, a.ChangeDraftID, "subscription_change"); err == nil {
				if err := s.checkSubscriptionScope(ctx, subID); err != nil {
					return PendingApprovalInput{}, err
				}
			}
		}
		action, targetID, expectedRev = app.ActionConfirmSubscriptionChange, strings.TrimSpace(a.ChangeDraftID), a.ExpectedRevision

	case ToolAnomaliesConfirmTriage:
		var a struct {
			TriageDraftID     string `json:"triage_draft_id"`
			ConfirmationToken string `json:"confirmation_token"`
			ExpectedRevision  int    `json:"expected_revision"`
		}
		if err := decodeStrictArgs(cleanedArgs, &a); err != nil {
			return PendingApprovalInput{}, err
		}
		if strings.TrimSpace(a.TriageDraftID) == "" || a.ExpectedRevision <= 0 {
			return PendingApprovalInput{}, app.NewError(app.CodeInvalidArgument, false, "triage_draft_id 与正整数 expected_revision 必填")
		}
		if len(s.policy.ResourceScope.AnomalyIDs) > 0 && s.app != nil {
			if anomID, err := s.app.GetWorkflowDraftTarget(ctx, a.TriageDraftID, "anomaly_triage"); err == nil && !s.policy.ResourceScope.AllowsAnomaly(anomID) {
				return PendingApprovalInput{}, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含异常 %s", anomID))
			}
		}
		action, targetID, expectedRev = app.ActionConfirmAnomalyTriage, strings.TrimSpace(a.TriageDraftID), a.ExpectedRevision

	case ToolAmortizationConfirmApply:
		if err := validateStrictInt64Keys(cleanedArgs, "expected_revision"); err != nil {
			return PendingApprovalInput{}, err
		}
		var a confirmDraftArgs
		if err := decodeStrictArgs(cleanedArgs, &a); err != nil {
			return PendingApprovalInput{}, err
		}
		if strings.TrimSpace(a.DraftID) == "" || a.ExpectedRevision <= 0 {
			return PendingApprovalInput{}, app.NewError(app.CodeInvalidArgument, false, "draft_id 与正整数 expected_revision 必填")
		}
		if len(s.policy.ResourceScope.AccountIDs) > 0 && s.app != nil {
			if entryID, err := s.app.GetWorkflowDraftTarget(ctx, a.DraftID, "amortization_apply"); err == nil {
				if err := s.checkEntryAccountScope(ctx, entryID); err != nil {
					return PendingApprovalInput{}, err
				}
			}
		}
		action, targetID, expectedRev = app.ActionConfirmAmortizationApply, strings.TrimSpace(a.DraftID), a.ExpectedRevision
		summaryMap["reason"] = a.Reason

	case ToolInvestmentsConfirmReconcile:
		if err := validateStrictInt64Keys(cleanedArgs, "expected_revision"); err != nil {
			return PendingApprovalInput{}, err
		}
		var a confirmDraftArgs
		if err := decodeStrictArgs(cleanedArgs, &a); err != nil {
			return PendingApprovalInput{}, err
		}
		if strings.TrimSpace(a.DraftID) == "" || a.ExpectedRevision <= 0 {
			return PendingApprovalInput{}, app.NewError(app.CodeInvalidArgument, false, "draft_id 与正整数 expected_revision 必填")
		}
		if len(s.policy.ResourceScope.AccountIDs) > 0 && s.app != nil {
			if acctID, err := s.app.GetWorkflowDraftTarget(ctx, a.DraftID, "investment_reconcile"); err == nil && !s.policy.ResourceScope.AllowsAccount(acctID) {
				return PendingApprovalInput{}, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", acctID))
			}
		}
		action, targetID, expectedRev = app.ActionConfirmInvestmentReconcile, strings.TrimSpace(a.DraftID), a.ExpectedRevision
		summaryMap["reason"] = a.Reason

	case ToolFXConfirmSnapshot:
		if err := validateStrictInt64Keys(cleanedArgs, "expected_revision"); err != nil {
			return PendingApprovalInput{}, err
		}
		var a struct {
			FXDraftID         string `json:"fx_draft_id"`
			ConfirmationToken string `json:"confirmation_token"`
			ExpectedRevision  int    `json:"expected_revision"`
			Reason            string `json:"reason,omitempty"`
		}
		if err := decodeStrictArgs(cleanedArgs, &a); err != nil {
			return PendingApprovalInput{}, err
		}
		if strings.TrimSpace(a.FXDraftID) == "" || a.ExpectedRevision <= 0 {
			return PendingApprovalInput{}, app.NewError(app.CodeInvalidArgument, false, "fx_draft_id 与正整数 expected_revision 必填")
		}
		action, targetID, expectedRev = app.ActionConfirmFXSnapshot, strings.TrimSpace(a.FXDraftID), a.ExpectedRevision
		summaryMap["reason"] = a.Reason

	case ToolAccountsReconcile, ToolAccountsTransfer, ToolInvestmentsTrade:
		var q v20Finance
		if err := decodeStrictArgs(cleanedArgs, &q); err != nil {
			return PendingApprovalInput{}, err
		}
		if len(bytes.TrimSpace(q.Request)) == 0 || bytes.Equal(bytes.TrimSpace(q.Request), []byte("null")) {
			return PendingApprovalInput{}, app.NewError(app.CodeInvalidArgument, false, "缺少 request")
		}
		reqObj, err := FinanceRequest(toolName, q.Request)
		if err != nil {
			return PendingApprovalInput{}, err
		}
		if err := checkV20FinanceScope(ctx, s, reqObj); err != nil {
			return PendingApprovalInput{}, err
		}
		canonicalReq, err := json.Marshal(reqObj)
		if err != nil {
			return PendingApprovalInput{}, err
		}
		action = toolName
		targetID = string(canonicalReq)
		expectedRev = q.ExpectedRevision
		if expectedRev <= 0 {
			expectedRev = 1
		}
		summaryMap["finance_request"] = reqObj

	default:
		return PendingApprovalInput{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("不支持的远程审批 C 级工具: %s", toolName))
	}

	summaryMap["action"] = action
	summaryMap["target_id"] = targetID
	summaryMap["expected_revision"] = expectedRev
	summaryJSON, err := json.Marshal(summaryMap)
	if err != nil {
		return PendingApprovalInput{}, err
	}

	hashPayload, _ := json.Marshal(map[string]any{
		"tool_name":         toolName,
		"action":            action,
		"target_id":         targetID,
		"expected_revision": expectedRev,
		"arguments_json":    json.RawMessage(sanitizedArgs),
	})
	digest := sha256.Sum256(hashPayload)
	summaryHash := "sha256:" + hex.EncodeToString(digest[:])

	meta, _ := RequestMetadataFromContext(ctx)
	keyID := strings.TrimSpace(s.policy.KeyID)
	if keyID == "" {
		keyID = strings.TrimSpace(meta.AgentKeyID)
	}
	agentName := strings.TrimSpace(meta.AgentName)
	if agentName == "" {
		agentName = strings.TrimSpace(s.policy.ActorID)
	}

	return PendingApprovalInput{
		ToolName:         toolName,
		Action:           action,
		TargetID:         targetID,
		ExpectedRevision: expectedRev,
		ArgumentsJSON:    sanitizedArgs,
		SummaryJSON:      summaryJSON,
		SummaryHash:      summaryHash,
		ActorID:          s.policy.ActorID,
		AgentKeyID:       keyID,
		AgentName:        agentName,
		ClientIP:         meta.ClientIP,
		NetworkZone:      meta.NetworkZone,
	}, nil
}
