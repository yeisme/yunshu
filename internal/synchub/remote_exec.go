package synchub

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/mcpserver"
	"yunshu/internal/model"
)

// CLIExecRequest is accepted by POST /v1/cli/exec.
type CLIExecRequest struct {
	Tool          string          `json:"tool,omitempty"`
	Command       string          `json:"command,omitempty"`
	Arguments     json.RawMessage `json:"arguments,omitempty"`
	Args          []string        `json:"args,omitempty"`
	AsyncApproval bool            `json:"async_approval,omitempty"`
}

// RemoteExecConfig configures RemoteExecHandler.
type RemoteExecConfig struct {
	Store          *HubStore
	Clock          func() time.Time
	Sentinel       *Sentinel
	Approvals      *ApprovalManager
	LedgerProvider LedgerProviderFunc
	AgentVaultDir  string
	ExpectedPubB64 string
	DBPath         string
	BackupDir      string
	ProxyDir       string
}

// RemoteExecHandler serves POST /v1/cli/exec over the shared mcpserver / app layer.
type RemoteExecHandler struct {
	store          *HubStore
	clock          func() time.Time
	sentinel       *Sentinel
	approvals      *ApprovalManager
	ledgerProvider LedgerProviderFunc
	agentVaultDir  string
	expectedPubB64 string
	dbPath         string
	backupDir      string
	proxyDir       string
}

// NewRemoteExecHandler constructs a RemoteExecHandler.
func NewRemoteExecHandler(cfg RemoteExecConfig) *RemoteExecHandler {
	return &RemoteExecHandler{
		store:          cfg.Store,
		clock:          cfg.Clock,
		sentinel:       cfg.Sentinel,
		approvals:      cfg.Approvals,
		ledgerProvider: cfg.LedgerProvider,
		agentVaultDir:  strings.TrimSpace(cfg.AgentVaultDir),
		expectedPubB64: strings.TrimSpace(cfg.ExpectedPubB64),
		dbPath:         cfg.DBPath,
		backupDir:      cfg.BackupDir,
		proxyDir:       cfg.ProxyDir,
	}
}

var cliCommandToolAliases = map[string]string{
	"today":                       "yunshu.today",
	"yunshu.today":                "yunshu.today",
	"ledger":                      mcpserver.ToolLedgerQuery,
	"ledger list":                 mcpserver.ToolLedgerQuery,
	"ledger query":                mcpserver.ToolLedgerQuery,
	"ledger.list":                 mcpserver.ToolLedgerQuery,
	"ledger add":                  mcpserver.ToolLedgerDraft,
	"ledger draft":                mcpserver.ToolLedgerDraft,
	"ledger.draft":                mcpserver.ToolLedgerDraft,
	"ledger confirm":              mcpserver.ToolLedgerConfirm,
	"ledger.confirm":              mcpserver.ToolLedgerConfirm,
	"ledger reverse":              mcpserver.ToolLedgerReverse,
	"ledger.reverse":              mcpserver.ToolLedgerReverse,
	"quick-capture":               mcpserver.ToolQuickCaptureDraft,
	"subscription":                mcpserver.ToolSubscriptionsList,
	"subscription list":           mcpserver.ToolSubscriptionsList,
	"subscriptions":               mcpserver.ToolSubscriptionsList,
	"subscriptions list":          mcpserver.ToolSubscriptionsList,
	"subscription draft-change":   mcpserver.ToolSubscriptionsDraftChange,
	"subscription confirm-change": mcpserver.ToolSubscriptionsConfirmChange,
	"anomaly":                     mcpserver.ToolAnomaliesList,
	"anomaly list":                mcpserver.ToolAnomaliesList,
	"anomalies":                   mcpserver.ToolAnomaliesList,
	"anomalies list":              mcpserver.ToolAnomaliesList,
	"anomaly triage":              mcpserver.ToolAnomaliesTriageDraft,
	"anomaly confirm":             mcpserver.ToolAnomaliesConfirmTriage,
	"report":                      mcpserver.ToolReportsGenerate,
	"reports":                     mcpserver.ToolReportsGenerate,
	"balance":                     mcpserver.ToolBalanceSnapshot,
	"balance snapshot":            mcpserver.ToolBalanceSnapshot,
	"budget":                      mcpserver.ToolBudgetStatus,
	"budget list":                 mcpserver.ToolBudgetList,
	"budget status":               mcpserver.ToolBudgetStatus,
	"budget set":                  mcpserver.ToolBudgetSet,
	"goals":                       mcpserver.ToolGoalsList,
	"goals list":                  mcpserver.ToolGoalsList,
	"goals simulate":              mcpserver.ToolGoalsSimulate,
	"shock":                       mcpserver.ToolShockPreview,
	"shock preview":               mcpserver.ToolShockPreview,
	"tasks":                       mcpserver.ToolTasksList,
	"tasks list":                  mcpserver.ToolTasksList,
	"tasks create":                mcpserver.ToolTasksCreate,
	"fx":                          mcpserver.ToolFXList,
	"fx list":                     mcpserver.ToolFXList,
	"fx draft":                    mcpserver.ToolFXDraftSnapshot,
	"fx confirm":                  mcpserver.ToolFXConfirmSnapshot,
	"audit":                       mcpserver.ToolAuditQuery,
	"audit list":                  mcpserver.ToolAuditQuery,
	"account":                     mcpserver.ToolAccountsBalances,
	"account balances":            mcpserver.ToolAccountsBalances,
	"accounts":                    mcpserver.ToolAccountsBalances,
	"accounts balances":           mcpserver.ToolAccountsBalances,
	"account reconcile":           mcpserver.ToolAccountsReconcile,
	"account transfer":            mcpserver.ToolAccountsTransfer,
	"invest":                      mcpserver.ToolInvestmentsPortfolio,
	"invest portfolio":            mcpserver.ToolInvestmentsPortfolio,
	"invest positions":            mcpserver.ToolInvestmentsPositions,
	"invest trades":               mcpserver.ToolInvestmentsTrades,
	"invest trade":                mcpserver.ToolInvestmentsTrade,
	"tags":                        mcpserver.ToolTagsList,
	"tags list":                   mcpserver.ToolTagsList,
	"tags upsert":                 mcpserver.ToolTagsUpsert,
	"rules":                       mcpserver.ToolRulesList,
	"rules list":                  mcpserver.ToolRulesList,
	"annual-review":               mcpserver.ToolAnnualReview,
	"cashflow":                    mcpserver.ToolCashflowForecast,
	"cashflow forecast":           mcpserver.ToolCashflowForecast,
	"backup list":                 mcpserver.ToolBackupList,
}

func resolveCLIToolName(req CLIExecRequest) string {
	if t := strings.TrimSpace(req.Tool); t != "" {
		if mapped, ok := cliCommandToolAliases[strings.ToLower(t)]; ok {
			return mapped
		}
		return t
	}
	cmd := strings.ToLower(strings.TrimSpace(strings.Join(strings.Fields(req.Command), " ")))
	if cmd == "" {
		return ""
	}
	if mapped, ok := cliCommandToolAliases[cmd]; ok {
		return mapped
	}
	if strings.HasPrefix(cmd, "yunshu.") {
		return cmd
	}
	return cmd
}

func commandAllowedByKey(allowedCommands []string, command, toolName string) bool {
	if len(allowedCommands) == 0 {
		return true
	}
	normCmd := strings.ToLower(strings.TrimSpace(strings.Join(strings.Fields(command), " ")))
	normTool := strings.ToLower(strings.TrimSpace(toolName))
	topCmd := ""
	if normCmd != "" {
		topCmd = strings.Fields(normCmd)[0]
	}
	for _, raw := range allowedCommands {
		pat := strings.ToLower(strings.TrimSpace(strings.Join(strings.Fields(raw), " ")))
		if pat == "" {
			continue
		}
		if pat == "*" || pat == normCmd || pat == normTool {
			return true
		}
		if topCmd != "" && pat == topCmd {
			return true
		}
		if mapped, ok := cliCommandToolAliases[pat]; ok && strings.EqualFold(mapped, normTool) {
			return true
		}
	}
	return false
}

// ServeHTTP serves POST /v1/cli/exec.
func (re *RemoteExecHandler) ServeHTTP(w http.ResponseWriter, r *http.Request, h *Handler) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if re.ledgerProvider == nil {
		WriteError(w, http.StatusServiceUnavailable, CodeHostLedgerRequired, "host ledger DB is required for remote CLI execution")
		return
	}
	ledgerApp, ledgerStore, err := re.ledgerProvider(r.Context())
	if err != nil {
		writeMappedError(w, err)
		return
	}
	if ledgerApp == nil || ledgerStore == nil {
		WriteError(w, http.StatusServiceUnavailable, CodeHostLedgerRequired, "host ledger DB is required for remote CLI execution")
		return
	}

	var req CLIExecRequest
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}
	toolName := resolveCLIToolName(req)
	if toolName == "" {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "tool or command is required")
		return
	}

	ip := ClientIP(r)
	zone := ClassifyNetworkZone(ip)
	now := re.clock().UTC()

	var (
		policy      mcpserver.Policy
		agentAuth   *agentauth.AuthenticateResult
		agentKeyID  string
		agentName   string
		sentinelSub *Principal
	)

	if rawTok, hasBearer := extractBearerRaw(r); hasBearer && isNonSessionCredentialPrefix(rawTok) {
		if strings.HasPrefix(rawTok, AgentMCPKeyPrefix) {
			WriteError(w, http.StatusForbidden, CodeScopeDenied, "mcp-only key is not authorized for /v1/cli/exec")
			return
		}
		if !strings.HasPrefix(rawTok, AgentCLIKeyPrefix) && !strings.HasPrefix(rawTok, AgentAnyKeyPrefix) {
			WriteError(w, http.StatusForbidden, CodeScopeDenied, "credential is not authorized for /v1/cli/exec")
			return
		}
		authRes, status, code, msg := authenticateAgentKey(re.agentVaultDir, re.expectedPubB64, now, rawTok, agentauth.ChannelCLI)
		if status != 0 {
			WriteError(w, status, code, msg)
			return
		}
		agentAuth = &authRes
		agentKeyID = strings.TrimSpace(authRes.Key.KeyID)
		agentName = strings.TrimSpace(authRes.Key.Name)
		if agentName == "" {
			agentName = agentKeyID
		}
		sentinelSub = &Principal{
			Kind:        PrincipalAgentKey,
			SubjectID:   agentKeyID,
			ActorLabel:  agentName,
			Scopes:      authRes.EffectiveScopes,
			NetworkZone: zone,
			ClientIP:    ip,
		}
		if re.sentinel != nil {
			if err := re.sentinel.Evaluate(r.Context(), sentinelSub, "cli:"+toolName, ip); err != nil {
				writeSentinelError(w, err)
				return
			}
		}
		if !commandAllowedByKey(authRes.AllowedCommands, req.Command, toolName) {
			if re.sentinel != nil {
				re.sentinel.RecordFailure(r.Context(), sentinelSub, "command_denied:"+toolName, ip)
			}
			WriteError(w, http.StatusForbidden, CodeScopeDenied, "command is not permitted by key allowed_commands")
			return
		}
		basePol := mcpserver.Policy{
			Role:          "agent",
			AllowedLevels: map[string]bool{"R": true, "D": true, "C": true},
			TransportMode: mcpserver.TransportModeRemoteScoped,
			ActorID:       agentName,
		}
		var perr error
		policy, perr = mcpserver.ApplyAgentAuthToPolicy(basePol, authRes)
		if perr != nil {
			WriteError(w, http.StatusForbidden, CodeScopeDenied, perr.Error())
			return
		}
	} else {
		owner, err := h.AuthenticateRequest(r)
		if err != nil {
			writeAuthError(w, err)
			return
		}
		agentKeyID = owner.DeviceID
		agentName = "owner:" + owner.DeviceID
		policy = mcpserver.Policy{
			Role:           "owner",
			AllowedLevels:  map[string]bool{"R": true, "D": true, "C": true},
			TransportMode:  mcpserver.TransportModeRemoteScoped,
			AllowSensitive: true,
			ActorID:        agentName,
			KeyID:          owner.DeviceID,
		}
	}

	// Direct handler for "today" (shares exact model.Envelope[model.LedgerTodayPayload]).
	if toolName == "yunshu.today" {
		if !policy.AllowedLevels["R"] {
			WriteError(w, http.StatusForbidden, CodeScopeDenied, "R scope is required for today summary")
			return
		}
		if agentAuth != nil && len(agentAuth.AccountIDs) > 0 {
			WriteError(w, http.StatusForbidden, CodeScopeDenied, "today summary requires whole-ledger access")
			return
		}
		env := ledgerApp.Today(r.Context())
		if re.sentinel != nil && sentinelSub != nil {
			re.sentinel.RecordSuccess(sentinelSub.SubjectID)
		}
		WriteJSON(w, http.StatusOK, env)
		return
	}

	argsJSON := bytes.TrimSpace(req.Arguments)
	if len(argsJSON) == 0 || bytes.Equal(argsJSON, []byte("null")) {
		argsJSON = []byte("{}")
	}
	if req.AsyncApproval {
		var obj map[string]json.RawMessage
		if json.Unmarshal(argsJSON, &obj) == nil {
			if obj == nil {
				obj = map[string]json.RawMessage{}
			}
			if _, exists := obj["async_approval"]; !exists {
				obj["async_approval"] = json.RawMessage("true")
				if merged, merr := json.Marshal(obj); merr == nil {
					argsJSON = merged
				}
			}
		}
	}

	srv, err := mcpserver.NewServerWithOptions(ledgerApp, policy, re.clock, mcpserver.ServerOptions{
		Store:           ledgerStore,
		DBPath:          re.dbPath,
		BackupDir:       re.backupDir,
		ProxyDir:        re.proxyDir,
		ApprovalHandler: re.approvals,
	})
	if err != nil {
		WriteError(w, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}

	callCtx := WithApprovalChannel(r.Context(), "cli")
	callCtx = mcpserver.WithRequestMetadata(callCtx, mcpserver.RequestMetadata{
		AgentKeyID:  agentKeyID,
		AgentName:   agentName,
		ClientIP:    ip,
		NetworkZone: zone,
	})

	rpcBody, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      toolName,
			"arguments": json.RawMessage(argsJSON),
		},
	})
	if err != nil {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, err.Error())
		return
	}

	rpcResp := srv.HandleRawMessage(callCtx, rpcBody)
	if rpcResp == nil {
		WriteError(w, http.StatusInternalServerError, CodeInternal, "empty response from tool execution")
		return
	}
	if rpcResp.Error != nil {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, rpcResp.Error.Message)
		return
	}

	toolRes, ok := rpcResp.Result.(mcpserver.CallToolResult)
	if !ok || len(toolRes.Content) == 0 {
		WriteError(w, http.StatusInternalServerError, CodeInternal, "malformed tool execution result")
		return
	}

	rawEnvelope := []byte(toolRes.Content[0].Text)
	var peek struct {
		State string              `json:"state"`
		Error *mcpserver.MCPError `json:"error"`
	}
	_ = json.Unmarshal(rawEnvelope, &peek)

	statusCode := http.StatusOK
	if peek.State == mcpserver.StateAwaitingApproval || (peek.Error != nil && peek.Error.Code == CodeApprovalPending) {
		statusCode = http.StatusAccepted
	} else if toolRes.IsError && peek.Error != nil {
		statusCode = mapToolErrorCodeToHTTP(peek.Error.Code)
		if re.sentinel != nil && sentinelSub != nil && (statusCode == http.StatusForbidden || statusCode == http.StatusUnauthorized) {
			re.sentinel.RecordFailure(r.Context(), sentinelSub, "tool_denied:"+peek.Error.Code, ip)
		}
	} else if re.sentinel != nil && sentinelSub != nil {
		re.sentinel.RecordSuccess(sentinelSub.SubjectID)
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(statusCode)
	_, _ = w.Write(rawEnvelope)
}

func mapToolErrorCodeToHTTP(code string) int {
	switch strings.TrimSpace(code) {
	case app.CodeInvalidArgument, app.CodeInvalidRange:
		return http.StatusBadRequest
	case app.CodePermissionDenied, app.CodeConfirmationRequired, CodeScopeDenied, CodeApprovalRejected:
		return http.StatusForbidden
	case app.CodeAuthInvalidToken:
		return http.StatusUnauthorized
	case app.CodeNotFound:
		return http.StatusNotFound
	case app.CodeDuplicate, app.CodeIdempotencyConflict, app.CodeIdempotencyInProgress, app.CodeRevisionConflict, CodeConflict:
		return http.StatusConflict
	case model.CodeStorageUnavailable, app.CodeStorageBusy:
		return http.StatusServiceUnavailable
	default:
		return http.StatusInternalServerError
	}
}
