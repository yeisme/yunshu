package main

import (
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/mcpserver"
)

// Test-only type aliases and forwarding helpers allowing the full existing
// cmd/yunshu-mcp test suite to exercise internal/mcpserver directly with zero
// duplicated engine code.

type (
	Server            = mcpserver.Server
	Policy            = mcpserver.Policy
	ResourceScope     = mcpserver.ResourceScope
	ServerOptions     = mcpserver.ServerOptions
	ToolAnnotations   = mcpserver.ToolAnnotations
	ToolDefinition    = mcpserver.ToolDefinition
	UntrustedText     = mcpserver.UntrustedText
	rpcRequest        = mcpserver.RPCRequest
	rpcResponse       = mcpserver.RPCResponse
	rpcError          = mcpserver.RPCError
	initializeResult  = mcpserver.InitializeResult
	toolsListResult   = mcpserver.ToolsListResult
	callToolResult    = mcpserver.CallToolResult
	contentBlock      = mcpserver.ContentBlock
	mcpError          = mcpserver.MCPError
	mcpErrorEnvelope  = mcpserver.MCPErrorEnvelope
	confirmReceipt    = mcpserver.ConfirmReceipt
	draftReceipt      = mcpserver.DraftReceipt
	mcpResourceDef    = mcpserver.MCPResourceDef
	resourcesListRes  = mcpserver.ResourcesListResult
	resourcesReadRes  = mcpserver.ResourcesReadResult
	promptsListRes    = mcpserver.PromptsListResult
	promptsGetRes     = mcpserver.PromptsGetResult
	todayResourceData = mcpserver.TodayResourcePayload

	mcpLineage                      = mcpserver.MCPLineage
	mcpLedgerEntry                  = mcpserver.MCPLedgerEntry
	mcpSubscription                 = mcpserver.MCPSubscription
	mcpAnomaly                      = mcpserver.MCPAnomaly
	mcpFXSnapshot                   = mcpserver.MCPFXSnapshot
	mcpAttachmentItem               = mcpserver.MCPAttachmentItem
	ledgerQueryData                 = mcpserver.LedgerQueryData
	subscriptionsListData           = mcpserver.SubscriptionsListData
	anomaliesListData               = mcpserver.AnomaliesListData
	backupListData                  = mcpserver.BackupListData
	fxListData                      = mcpserver.FXListData
	attachmentsListData             = mcpserver.AttachmentsListData
	ledgerDraftData                 = mcpserver.LedgerDraftData
	ledgerConfirmData               = mcpserver.LedgerConfirmData
	ledgerReverseData               = mcpserver.LedgerReverseData
	subscriptionsDraftChangeData    = mcpserver.SubscriptionsDraftChangeData
	mcpSubscriptionLifecycleEvent   = mcpserver.MCPSubscriptionLifecycleEvent
	subscriptionsConfirmChangeData  = mcpserver.SubscriptionsConfirmChangeData
	anomaliesTriageDraftData        = mcpserver.AnomaliesTriageDraftData
	anomaliesConfirmTriageData      = mcpserver.AnomaliesConfirmTriageData
	amortizationPreviewData         = mcpserver.AmortizationPreviewData
	amortizationDraftApplyData      = mcpserver.AmortizationDraftApplyData
	amortizationConfirmApplyData    = mcpserver.AmortizationConfirmApplyData
	investmentsPositionsData        = mcpserver.InvestmentsPositionsData
	investmentsReconcileDraftData   = mcpserver.InvestmentsReconcileDraftData
	investmentsConfirmReconcileData = mcpserver.InvestmentsConfirmReconcileData
	mcpReportJSONContent            = mcpserver.MCPReportJSONContent
	reportsGenerateData             = mcpserver.ReportsGenerateData
	auditQueryData                  = mcpserver.AuditQueryData
	backupVerifyData                = mcpserver.BackupVerifyData
	backupCreateData                = mcpserver.BackupCreateData
	quickCaptureDraftData           = mcpserver.QuickCaptureDraftData
	fxDraftSnapshotData             = mcpserver.FXDraftSnapshotData
	fxConfirmSnapshotData           = mcpserver.FXConfirmSnapshotData
	archiveCandidatesData           = mcpserver.ArchiveCandidatesData
	archiveExportData               = mcpserver.ArchiveExportData
	mcpCashflowForecastData         = mcpserver.MCPCashflowForecastData
	mcpBalanceSnapshotData          = mcpserver.MCPBalanceSnapshotData
	goalsListData                   = mcpserver.GoalsListData
	mcpGoalsSimulateData            = mcpserver.MCPGoalsSimulateData
	mcpGoalsCoordinateData          = mcpserver.MCPGoalsCoordinateData
	budgetProgressData              = mcpserver.BudgetProgressData
	budgetSetData                   = mcpserver.BudgetSetData
	budgetCopyData                  = mcpserver.BudgetCopyData
	rulesListData                   = mcpserver.RulesListData
	rulesCreateData                 = mcpserver.RulesCreateData
	mcpPlanningTask                 = mcpserver.MCPPlanningTask
	tasksListData                   = mcpserver.TasksListData
	mcpProxyConfigView              = mcpserver.MCPProxyConfigView

	resourcesListResult         = mcpserver.ResourcesListResult
	resourcesReadResult         = mcpserver.ResourcesReadResult
	promptsListResult           = mcpserver.PromptsListResult
	promptsGetResult            = mcpserver.PromptsGetResult
	todayResourcePayload        = mcpserver.TodayResourcePayload
	pendingConfirmationsPayload = mcpserver.PendingConfirmationsPayload
)

const (
	serverName            = mcpserver.ServerName
	serverVersion         = mcpserver.ServerVersion
	latestProtocolVersion = mcpserver.LatestProtocolVersion
	maxMessageBytes       = mcpserver.MaxMessageBytes
	jsonSchemaDraft202012 = mcpserver.JSONSchemaDraft202012

	uriToday                = mcpserver.URIToday
	uriBudgetsCurrent       = mcpserver.URIBudgetsCurrent
	uriPendingConfirmations = mcpserver.URIPendingConfirmations
	promptMonthlyReview     = mcpserver.PromptMonthlyReview
	promptBudgetTriage      = mcpserver.PromptBudgetTriage
	rpcErrParse             = mcpserver.RPCErrParse
	rpcErrInvalidRequest    = mcpserver.RPCErrInvalidRequest
	rpcErrMethodNotFound    = mcpserver.RPCErrMethodNotFound
	rpcErrInvalidParams     = mcpserver.RPCErrInvalidParams
	rpcErrInternal          = mcpserver.RPCErrInternal
	rpcErrResourceNotFound  = mcpserver.RPCErrResourceNotFound

	toolLedgerQuery                 = mcpserver.ToolLedgerQuery
	toolLedgerDraft                 = mcpserver.ToolLedgerDraft
	toolLedgerConfirm               = mcpserver.ToolLedgerConfirm
	toolLedgerReverse               = mcpserver.ToolLedgerReverse
	toolSubscriptionsList           = mcpserver.ToolSubscriptionsList
	toolSubscriptionsDraftChange    = mcpserver.ToolSubscriptionsDraftChange
	toolSubscriptionsConfirmChange  = mcpserver.ToolSubscriptionsConfirmChange
	toolAnomaliesList               = mcpserver.ToolAnomaliesList
	toolAnomaliesTriageDraft        = mcpserver.ToolAnomaliesTriageDraft
	toolAnomaliesConfirmTriage      = mcpserver.ToolAnomaliesConfirmTriage
	toolAmortizationPreview         = mcpserver.ToolAmortizationPreview
	toolAmortizationDraftApply      = mcpserver.ToolAmortizationDraftApply
	toolAmortizationConfirmApply    = mcpserver.ToolAmortizationConfirmApply
	toolInvestmentsPositions        = mcpserver.ToolInvestmentsPositions
	toolInvestmentsReconcileDraft   = mcpserver.ToolInvestmentsReconcileDraft
	toolInvestmentsConfirmReconcile = mcpserver.ToolInvestmentsConfirmReconcile
	toolReportsGenerate             = mcpserver.ToolReportsGenerate
	toolAuditQuery                  = mcpserver.ToolAuditQuery
	toolBackupList                  = mcpserver.ToolBackupList
	toolBackupVerify                = mcpserver.ToolBackupVerify
	toolBackupCreate                = mcpserver.ToolBackupCreate
	toolQuickCaptureDraft           = mcpserver.ToolQuickCaptureDraft
	toolFXList                      = mcpserver.ToolFXList
	toolFXDraftSnapshot             = mcpserver.ToolFXDraftSnapshot
	toolFXConfirmSnapshot           = mcpserver.ToolFXConfirmSnapshot
	toolAttachmentsList             = mcpserver.ToolAttachmentsList
	toolAttachEvidenceURL           = mcpserver.ToolAttachEvidenceURL
	toolArchiveCandidates           = mcpserver.ToolArchiveCandidates
	toolArchiveExport               = mcpserver.ToolArchiveExport

	toolCashflowForecast    = mcpserver.ToolCashflowForecast
	toolBalanceSnapshot     = mcpserver.ToolBalanceSnapshot
	toolGoalsList           = mcpserver.ToolGoalsList
	toolGoalsSimulate       = mcpserver.ToolGoalsSimulate
	toolGoalsCoordinate     = mcpserver.ToolGoalsCoordinate
	toolShockPreview        = mcpserver.ToolShockPreview
	toolBudgetList          = mcpserver.ToolBudgetList
	toolBudgetStatus        = mcpserver.ToolBudgetStatus
	toolBudgetSet           = mcpserver.ToolBudgetSet
	toolBudgetCopy          = mcpserver.ToolBudgetCopy
	toolAnnualReview        = mcpserver.ToolAnnualReview
	toolRulesList           = mcpserver.ToolRulesList
	toolRulesCreate         = mcpserver.ToolRulesCreate
	toolTasksList           = mcpserver.ToolTasksList
	toolTasksCreate         = mcpserver.ToolTasksCreate
	toolTasksUpdate         = mcpserver.ToolTasksUpdate
	toolTasksRelink         = mcpserver.ToolTasksRelink
	toolTasksArchive        = mcpserver.ToolTasksArchive
	toolTasksClearCompleted = mcpserver.ToolTasksClearCompleted
	toolTasksSubtaskAdd     = mcpserver.ToolTasksSubtaskAdd
	toolTasksSubtaskToggle  = mcpserver.ToolTasksSubtaskToggle
	toolTasksSubtaskArchive = mcpserver.ToolTasksSubtaskArchive
	toolProxyStatus         = mcpserver.ToolProxyStatus
	toolProxySave           = mcpserver.ToolProxySave
	toolProxyDelete         = mcpserver.ToolProxyDelete
	toolProxySettings       = mcpserver.ToolProxySettings
	toolProxyTest           = mcpserver.ToolProxyTest

	v20Balances   = mcpserver.ToolAccountsBalances
	v20Reconcile  = mcpserver.ToolAccountsReconcile
	v20Transfer   = mcpserver.ToolAccountsTransfer
	v20Portfolio  = mcpserver.ToolInvestmentsPortfolio
	v20Trade      = mcpserver.ToolInvestmentsTrade
	v20Trades     = mcpserver.ToolInvestmentsTrades
	v20Refresh    = mcpserver.ToolInvestmentsRefresh
	v20Tags       = mcpserver.ToolTagsList
	v20TagUpsert  = mcpserver.ToolTagsUpsert
	v20SetTags    = mcpserver.ToolTagsSetEntry
	v20Splits     = mcpserver.ToolSplitsList
	v20SaveSplits = mcpserver.ToolSplitsSave
)

func DefaultLocalPolicy() Policy { return mcpserver.DefaultLocalPolicy() }

func markUntrusted(source, value string) UntrustedText {
	return mcpserver.MarkUntrusted(source, value)
}

func resolveMCPPolicy(vaultDir string, base Policy, rawToken string, requireAuth bool, now time.Time) (Policy, *agentauth.AuthenticateResult, error) {
	return mcpserver.ResolveMCPPolicy(vaultDir, base, rawToken, requireAuth, now)
}

func applyAgentAuthToPolicy(base Policy, res agentauth.AuthenticateResult) (Policy, error) {
	return mcpserver.ApplyAgentAuthToPolicy(base, res)
}

func lookupTool(name string) (ToolDefinition, bool) {
	return mcpserver.LookupToolDefinition(name)
}
