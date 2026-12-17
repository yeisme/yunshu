package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/synchub"
)

// workerRoutineExecutor allows tests to override routine execution inside `yunshu agent worker`
// while defaulting to live remote `/v1/cli/exec` execution over the same authenticated agent_key.
var workerRoutineExecutor = defaultExecuteWorkerRoutine

// --- Wire DTOs aligned with spec/remote-auth-agent-v3.md & web/src/lib/remote-auth.ts ---

type remoteAgentNode struct {
	NodeID          string   `json:"node_id"`
	AgentKeyID      string   `json:"agent_key_id"`
	AgentName       string   `json:"agent_name"`
	Hostname        string   `json:"hostname"`
	Platform        string   `json:"platform,omitempty"`
	Version         string   `json:"version,omitempty"`
	Capabilities    []string `json:"capabilities"`
	Status          string   `json:"status"`
	CurrentTask     string   `json:"current_task,omitempty"`
	CurrentRunID    string   `json:"current_run_id,omitempty"`
	ClientIP        string   `json:"client_ip,omitempty"`
	NetworkZone     string   `json:"network_zone,omitempty"`
	LastHeartbeatAt string   `json:"last_heartbeat_at"`
	CreatedAt       string   `json:"created_at,omitempty"`
}

type remoteListAgentNodesResponse struct {
	Nodes []remoteAgentNode `json:"nodes"`
}

type remoteListApprovalsResponse struct {
	Approvals []remoteApprovalVoucher `json:"approvals"`
}

type remoteDecideApprovalRequest struct {
	Decision    string `json:"decision"`
	Reason      string `json:"reason,omitempty"`
	SummaryHash string `json:"summary_hash,omitempty"`
	StepUpToken string `json:"step_up_token,omitempty"`
}

type remoteDecideApprovalResponse struct {
	OK         bool           `json:"ok"`
	ApprovalID string         `json:"approval_id"`
	State      string         `json:"state"`
	AuditID    string         `json:"audit_id,omitempty"`
	Receipt    map[string]any `json:"receipt,omitempty"`
	DecidedAt  string         `json:"decided_at,omitempty"`
}

type remoteAgentRoutine struct {
	RoutineID  string `json:"routine_id"`
	Name       string `json:"name"`
	Template   string `json:"template"`
	Trigger    string `json:"trigger"`
	CronExpr   string `json:"cron_expr,omitempty"`
	EventType  string `json:"event_type,omitempty"`
	Executor   string `json:"executor"`
	AgentKeyID string `json:"agent_key_id,omitempty"`
	Prompt     string `json:"prompt,omitempty"`
	Enabled    bool   `json:"enabled"`
	LastRunAt  string `json:"last_run_at,omitempty"`
	NextRunAt  string `json:"next_run_at,omitempty"`
	LastStatus string `json:"last_status,omitempty"`
	CreatedAt  string `json:"created_at"`
	UpdatedAt  string `json:"updated_at,omitempty"`
}

type remoteListRoutinesResponse struct {
	Routines []remoteAgentRoutine `json:"routines"`
}

type remoteCreateRoutineRequest struct {
	Name       string `json:"name"`
	Template   string `json:"template"`
	Trigger    string `json:"trigger"`
	CronExpr   string `json:"cron_expr,omitempty"`
	EventType  string `json:"event_type,omitempty"`
	Executor   string `json:"executor"`
	AgentKeyID string `json:"agent_key_id,omitempty"`
	Prompt     string `json:"prompt,omitempty"`
	Enabled    *bool  `json:"enabled,omitempty"`
}

type remoteRoutineRun struct {
	RunID       string         `json:"run_id"`
	RoutineID   string         `json:"routine_id"`
	RoutineName string         `json:"routine_name,omitempty"`
	Template    string         `json:"template,omitempty"`
	Prompt      string         `json:"prompt,omitempty"`
	Config      map[string]any `json:"config,omitempty"`
	Executor    string         `json:"executor"`
	AgentKeyID  string         `json:"agent_key_id,omitempty"`
	NodeID      string         `json:"node_id,omitempty"`
	Status      string         `json:"status"`
	Summary     string         `json:"summary,omitempty"`
	SummaryText string         `json:"summary_text,omitempty"`
	Output      map[string]any `json:"output,omitempty"`
	AuditID     string         `json:"audit_id,omitempty"`
	Error       string         `json:"error,omitempty"`
	StartedAt   string         `json:"started_at"`
	FinishedAt  string         `json:"finished_at,omitempty"`
	DurationMS  int64          `json:"duration_ms,omitempty"`
}

type remoteListRoutineRunsResponse struct {
	Runs []remoteRoutineRun `json:"runs"`
}

type remoteRoutinePollResponse struct {
	Run *remoteRoutineRun `json:"run,omitempty"`
	// Flattened fallback compatibility:
	RunID       string         `json:"run_id,omitempty"`
	RoutineID   string         `json:"routine_id,omitempty"`
	RoutineName string         `json:"routine_name,omitempty"`
	Template    string         `json:"template,omitempty"`
	Prompt      string         `json:"prompt,omitempty"`
	Config      map[string]any `json:"config,omitempty"`
	Executor    string         `json:"executor,omitempty"`
	Status      string         `json:"status,omitempty"`
	StartedAt   string         `json:"started_at,omitempty"`
}

func (p remoteRoutinePollResponse) extractRun() *remoteRoutineRun {
	if p.Run != nil && strings.TrimSpace(p.Run.RunID) != "" {
		return p.Run
	}
	if strings.TrimSpace(p.RunID) != "" {
		return &remoteRoutineRun{
			RunID:       p.RunID,
			RoutineID:   p.RoutineID,
			RoutineName: p.RoutineName,
			Template:    p.Template,
			Prompt:      p.Prompt,
			Config:      p.Config,
			Executor:    p.Executor,
			Status:      p.Status,
			StartedAt:   p.StartedAt,
		}
	}
	return nil
}

type remoteAgentHeartbeatRequest struct {
	NodeID       string   `json:"node_id,omitempty"`
	Name         string   `json:"name,omitempty"`
	Hostname     string   `json:"hostname,omitempty"`
	Platform     string   `json:"platform,omitempty"`
	Version      string   `json:"version,omitempty"`
	Capabilities []string `json:"capabilities,omitempty"`
	Status       string   `json:"status,omitempty"`
	CurrentRunID string   `json:"current_run_id,omitempty"`
}

type remoteRoutineCompleteRequest struct {
	Status       string         `json:"status"`
	SummaryText  string         `json:"summary_text,omitempty"`
	ResultJSON   map[string]any `json:"result_json,omitempty"`
	AuditID      string         `json:"audit_id,omitempty"`
	ErrorMessage string         `json:"error_message,omitempty"`
}

type remoteGuestPassRedaction struct {
	MaskMerchant   bool `json:"mask_merchant,omitempty"`
	MaskNotes      bool `json:"mask_notes,omitempty"`
	MaskCardDigits bool `json:"mask_card_digits,omitempty"`
}

type remoteGuestPass struct {
	PassID           string                    `json:"pass_id"`
	Label            string                    `json:"label"`
	ProfileID        string                    `json:"profile_id"`
	AccountIDs       []string                  `json:"account_ids"`
	Redaction        *remoteGuestPassRedaction `json:"redaction,omitempty"`
	RedactMerchants  bool                      `json:"redact_merchants,omitempty"`
	RedactNotes      bool                      `json:"redact_notes,omitempty"`
	RedactCardDigits bool                      `json:"redact_card_digits,omitempty"`
	AllowedZones     []string                  `json:"allowed_zones,omitempty"`
	MaxUses          int                       `json:"max_uses"`
	UsedCount        int                       `json:"used_count,omitempty"`
	UseCount         int                       `json:"use_count,omitempty"`
	Status           string                    `json:"status"`
	CreatedAt        string                    `json:"created_at"`
	ExpiresAt        string                    `json:"expires_at"`
	LastUsedAt       string                    `json:"last_used_at,omitempty"`
	RevokedAt        string                    `json:"revoked_at,omitempty"`
}

type remoteListGuestPassesResponse struct {
	Passes []remoteGuestPass `json:"passes"`
}

type remoteCreateGuestPassRequest struct {
	Label            string                    `json:"label"`
	ProfileID        string                    `json:"profile_id,omitempty"`
	AccountIDs       []string                  `json:"account_ids,omitempty"`
	TTLHours         int                       `json:"ttl_hours,omitempty"`
	ExpiresAt        string                    `json:"expires_at,omitempty"`
	MaxUses          int                       `json:"max_uses,omitempty"`
	Redaction        *remoteGuestPassRedaction `json:"redaction,omitempty"`
	RedactMerchants  bool                      `json:"redact_merchants,omitempty"`
	RedactNotes      bool                      `json:"redact_notes,omitempty"`
	RedactCardDigits bool                      `json:"redact_card_digits,omitempty"`
	AllowedZones     []string                  `json:"allowed_zones,omitempty"`
}

type remoteCreateGuestPassResponse struct {
	remoteGuestPass
	Token    string `json:"token"`
	ShareURL string `json:"share_url,omitempty"`
}

type remoteSecurityStatusResponse struct {
	KillSwitch              bool `json:"kill_switch"`
	RequirePasskeyForCLevel bool `json:"require_passkey_for_c_level"`
	ActiveSessions          int  `json:"active_sessions"`
	OnlineAgents            int  `json:"online_agents"`
	PendingApprovals        int  `json:"pending_approvals"`
	ActiveGuestPasses       int  `json:"active_guest_passes"`
	TrippedKeys             int  `json:"tripped_keys"`
	RecentAlerts24h         int  `json:"recent_alerts_24h"`
}

type remoteEmergencyFreezeRequest struct {
	Reason              string `json:"reason,omitempty"`
	StepUpToken         string `json:"step_up_token,omitempty"`
	RevokeOtherSessions *bool  `json:"revoke_other_sessions,omitempty"`
	PauseGuestPasses    *bool  `json:"pause_guest_passes,omitempty"`
	PauseIngressTokens  *bool  `json:"pause_ingress_tokens,omitempty"`
}

type remoteEmergencyFreezeResponse struct {
	OK                  bool   `json:"ok"`
	KillSwitch          bool   `json:"kill_switch"`
	RevokedSessions     int    `json:"revoked_sessions"`
	PausedGuestPasses   int    `json:"paused_guest_passes"`
	PausedIngressTokens int    `json:"paused_ingress_tokens"`
	FrozenAt            string `json:"frozen_at"`
}

type workerRoutineResult struct {
	SummaryText string
	ResultJSON  map[string]any
	AuditID     string
}

// --- Command Entry Point ---

func (r *completeRunner) cmdAgent(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "agent", args, map[string]subHandler{
		"nodes":      r.cmdAgentNodes,
		"approvals":  r.cmdAgentApprovals,
		"routines":   r.cmdAgentRoutines,
		"guest-pass": r.cmdAgentGuestPass,
		"security":   r.cmdAgentSecurity,
		"worker":     r.cmdAgentWorker,
	})
}

func (r *completeRunner) requireOwnerRemoteClient() (*remoteClient, remoteTarget, error) {
	target, err := resolveRemoteTargetFromInputs("", r.remoteHub, r.remoteCtx)
	if err != nil {
		return nil, remoteTarget{}, err
	}
	if !target.IsRemote {
		return nil, remoteTarget{}, app.NewError(app.CodeInvalidArgument, false,
			"此命令需要远程中枢上下文，请先运行 `yunshu login --hub <URL>` 或传递 `--hub <URL>`")
	}
	client, err := r.newOwnerRemoteClientFromTarget(target)
	if err != nil {
		return nil, target, err
	}
	if client.bearerToken() == "" && strings.TrimSpace(client.tokens.RefreshToken) == "" {
		return nil, target, app.NewError(app.CodeAuthInvalidToken, false,
			fmt.Sprintf("远程上下文 %s 缺少认证会话，请先运行 `yunshu login --hub %s`",
				emptyDashCLI(target.ContextName), target.HubURL))
	}
	return client, target, nil
}

// --- 1. yunshu agent nodes ---

func (r *completeRunner) cmdAgentNodes(ctx context.Context, args []string) int {
	return r.runFlags("agent", "agent nodes", args, nil, 0, nil, func(*flag.FlagSet) int {
		client, _, err := r.requireOwnerRemoteClient()
		if err != nil {
			return r.fail(err)
		}
		var resp remoteListAgentNodesResponse
		if _, err := client.doAuthedJSON(ctx, http.MethodGet, "/v1/agents/nodes", nil, &resp); err != nil {
			return r.fail(mapHubErrorToAppError(err))
		}
		if resp.Nodes == nil {
			resp.Nodes = []remoteAgentNode{}
		}
		return r.emitOrPrint(resp, "agent.nodes", func() {
			if len(resp.Nodes) == 0 {
				fmt.Fprintln(r.stdout, "暂无已注册远程 Agent 节点")
				return
			}
			for _, n := range resp.Nodes {
				fmt.Fprintf(r.stdout, "%s\t%s\t%s\thost=%s\tzone=%s\tlast_heartbeat=%s\n",
					n.NodeID, n.Status, emptyDashCLI(n.AgentName), emptyDashCLI(n.Hostname),
					emptyDashCLI(n.NetworkZone), emptyDashCLI(n.LastHeartbeatAt))
			}
			fmt.Fprintf(r.stdout, "共 %d 个节点\n", len(resp.Nodes))
		})
	})
}

// --- 2. yunshu agent approvals ---

func (r *completeRunner) cmdAgentApprovals(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "agent", args, map[string]subHandler{
		"list": func(ctx context.Context, a []string) int {
			var state string
			var limit int
			return r.runFlags("agent", "agent approvals list", a, nil, 0, func(fs *flag.FlagSet) {
				fs.StringVar(&state, "state", "pending", "pending|all|executed|rejected|expired")
				fs.IntVar(&limit, "limit", 50, "max items")
			}, func(*flag.FlagSet) int {
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				qs := url.Values{}
				if strings.TrimSpace(state) != "" {
					qs.Set("state", strings.TrimSpace(state))
				}
				if limit > 0 {
					qs.Set("limit", strconv.Itoa(limit))
				}
				path := "/v1/approvals"
				if encoded := qs.Encode(); encoded != "" {
					path += "?" + encoded
				}
				var resp remoteListApprovalsResponse
				if _, err := client.doAuthedJSON(ctx, http.MethodGet, path, nil, &resp); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				if resp.Approvals == nil {
					resp.Approvals = []remoteApprovalVoucher{}
				}
				return r.emitOrPrint(resp, "agent.approvals.list", func() {
					if len(resp.Approvals) == 0 {
						fmt.Fprintln(r.stdout, "暂无审批单")
						return
					}
					for _, ap := range resp.Approvals {
						fmt.Fprintf(r.stdout, "%s\t%s\t%s\ttarget=%s\tagent=%s\texpires=%s\n",
							ap.ApprovalID, ap.State, ap.Action, emptyDashCLI(ap.TargetID),
							emptyDashCLI(ap.AgentName), emptyDashCLI(ap.ExpiresAt))
					}
					fmt.Fprintf(r.stdout, "共 %d 条审批单\n", len(resp.Approvals))
				})
			})
		},
		"approve": func(ctx context.Context, a []string) int {
			var reason, summaryHash, stepUp string
			return r.runFlags("agent", "agent approvals approve", a, nil, 1, func(fs *flag.FlagSet) {
				fs.StringVar(&reason, "reason", "", "optional approval note")
				fs.StringVar(&summaryHash, "summary-hash", "", "optional summary_hash digest verification")
				fs.StringVar(&stepUp, "step-up-token", "", "optional passkey step-up token")
			}, func(fs *flag.FlagSet) int {
				id := strings.TrimSpace(fs.Arg(0))
				if id == "" || strings.Contains(id, "/") {
					return r.invalid("无效的 approval_id")
				}
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				var resp remoteDecideApprovalResponse
				path := "/v1/approvals/" + url.PathEscape(id) + "/decide"
				req := remoteDecideApprovalRequest{
					Decision:    "approve",
					Reason:      strings.TrimSpace(reason),
					SummaryHash: strings.TrimSpace(summaryHash),
					StepUpToken: strings.TrimSpace(stepUp),
				}
				if _, err := client.doAuthedJSON(ctx, http.MethodPost, path, req, &resp); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				return r.emitOrPrint(resp, "agent.approvals.approve", func() {
					fmt.Fprintf(r.stdout, "已批准审批单 %s\tstate=%s\taudit=%s\n",
						firstNonEmpty(resp.ApprovalID, id), resp.State, emptyDashCLI(resp.AuditID))
				}, id, resp.AuditID)
			})
		},
		"reject": func(ctx context.Context, a []string) int {
			var reason string
			return r.runFlags("agent", "agent approvals reject", a, nil, 1, func(fs *flag.FlagSet) {
				fs.StringVar(&reason, "reason", "", "rejection reason")
			}, func(fs *flag.FlagSet) int {
				id := strings.TrimSpace(fs.Arg(0))
				if id == "" || strings.Contains(id, "/") {
					return r.invalid("无效的 approval_id")
				}
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				var resp remoteDecideApprovalResponse
				path := "/v1/approvals/" + url.PathEscape(id) + "/decide"
				req := remoteDecideApprovalRequest{
					Decision: "reject",
					Reason:   strings.TrimSpace(reason),
				}
				if _, err := client.doAuthedJSON(ctx, http.MethodPost, path, req, &resp); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				return r.emitOrPrint(resp, "agent.approvals.reject", func() {
					fmt.Fprintf(r.stdout, "已驳回审批单 %s\tstate=%s\n", firstNonEmpty(resp.ApprovalID, id), resp.State)
				}, id)
			})
		},
	})
}

// --- 3. yunshu agent routines ---

func (r *completeRunner) cmdAgentRoutines(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "agent", args, map[string]subHandler{
		"list": func(ctx context.Context, a []string) int {
			return r.runFlags("agent", "agent routines list", a, nil, 0, nil, func(*flag.FlagSet) int {
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				var resp remoteListRoutinesResponse
				if _, err := client.doAuthedJSON(ctx, http.MethodGet, "/v1/routines", nil, &resp); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				if resp.Routines == nil {
					resp.Routines = []remoteAgentRoutine{}
				}
				return r.emitOrPrint(resp, "agent.routines.list", func() {
					if len(resp.Routines) == 0 {
						fmt.Fprintln(r.stdout, "暂无财务值守例程")
						return
					}
					for _, rt := range resp.Routines {
						fmt.Fprintf(r.stdout, "%s\t%s\ttemplate=%s\ttrigger=%s\texecutor=%s\tenabled=%t\tlast=%s\n",
							rt.RoutineID, rt.Name, rt.Template, rt.Trigger, rt.Executor, rt.Enabled, emptyDashCLI(rt.LastStatus))
					}
					fmt.Fprintf(r.stdout, "共 %d 个例程\n", len(resp.Routines))
				})
			})
		},
		"create": func(ctx context.Context, a []string) int {
			var name, tpl, trigger, cronExpr, eventType, executor, agentKeyID, prompt string
			var enabled bool
			return r.runFlags("agent", "agent routines create", a, map[string]bool{"enabled": true}, 0, func(fs *flag.FlagSet) {
				fs.StringVar(&name, "name", "", "routine name")
				fs.StringVar(&tpl, "template", "daily_brief", "template key")
				fs.StringVar(&trigger, "trigger", "manual", "manual|cron|event")
				fs.StringVar(&cronExpr, "cron", "", "5-field cron expression (Asia/Shanghai)")
				fs.StringVar(&eventType, "event", "", "event hook name")
				fs.StringVar(&executor, "executor", "builtin", "builtin|remote_agent")
				fs.StringVar(&agentKeyID, "agent-key-id", "", "target agent_key_id for remote_agent")
				fs.StringVar(&prompt, "prompt", "", "optional custom prompt")
				fs.BoolVar(&enabled, "enabled", true, "enable routine immediately")
			}, func(*flag.FlagSet) int {
				if strings.TrimSpace(name) == "" {
					return r.invalid("agent routines create 需要 --name")
				}
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				en := enabled
				req := remoteCreateRoutineRequest{
					Name:       strings.TrimSpace(name),
					Template:   strings.TrimSpace(tpl),
					Trigger:    strings.TrimSpace(trigger),
					CronExpr:   strings.TrimSpace(cronExpr),
					EventType:  strings.TrimSpace(eventType),
					Executor:   strings.TrimSpace(executor),
					AgentKeyID: strings.TrimSpace(agentKeyID),
					Prompt:     strings.TrimSpace(prompt),
					Enabled:    &en,
				}
				var created remoteAgentRoutine
				if _, err := client.doAuthedJSON(ctx, http.MethodPost, "/v1/routines", req, &created); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				return r.emitOrPrint(created, "agent.routines.create", func() {
					fmt.Fprintf(r.stdout, "已创建例程 %s\t%s\ttemplate=%s\texecutor=%s\n",
						created.RoutineID, created.Name, created.Template, created.Executor)
				}, created.RoutineID)
			})
		},
		"run": func(ctx context.Context, a []string) int {
			return r.runFlags("agent", "agent routines run", a, nil, 1, nil, func(fs *flag.FlagSet) int {
				id := strings.TrimSpace(fs.Arg(0))
				if id == "" || strings.Contains(id, "/") {
					return r.invalid("无效的 routine_id")
				}
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				var run remoteRoutineRun
				if _, err := client.doAuthedJSON(ctx, http.MethodPost, "/v1/routines/"+url.PathEscape(id)+"/run", map[string]any{}, &run); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				return r.emitOrPrint(run, "agent.routines.run", func() {
					fmt.Fprintf(r.stdout, "已触发例程 %s\trun_id=%s\tstatus=%s\t%s\n",
						id, run.RunID, run.Status, firstNonEmpty(run.Summary, run.SummaryText))
				}, id, run.RunID)
			})
		},
		"pause": func(ctx context.Context, a []string) int {
			return r.routineToggle(ctx, a, "pause")
		},
		"resume": func(ctx context.Context, a []string) int {
			return r.routineToggle(ctx, a, "resume")
		},
		"runs": func(ctx context.Context, a []string) int {
			var limit int
			return r.runFlags("agent", "agent routines runs", a, nil, -1, func(fs *flag.FlagSet) {
				fs.IntVar(&limit, "limit", 50, "max runs")
			}, func(fs *flag.FlagSet) int {
				if fs.NArg() > 1 {
					return r.invalid("agent routines runs 最多接受一个 routine_id 参数")
				}
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				qs := url.Values{}
				if fs.NArg() == 1 && strings.TrimSpace(fs.Arg(0)) != "" {
					qs.Set("routine_id", strings.TrimSpace(fs.Arg(0)))
				}
				if limit > 0 {
					qs.Set("limit", strconv.Itoa(limit))
				}
				path := "/v1/routines/runs"
				if encoded := qs.Encode(); encoded != "" {
					path += "?" + encoded
				}
				var resp remoteListRoutineRunsResponse
				if _, err := client.doAuthedJSON(ctx, http.MethodGet, path, nil, &resp); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				if resp.Runs == nil {
					resp.Runs = []remoteRoutineRun{}
				}
				return r.emitOrPrint(resp, "agent.routines.runs", func() {
					if len(resp.Runs) == 0 {
						fmt.Fprintln(r.stdout, "暂无例程执行记录")
						return
					}
					for _, run := range resp.Runs {
						fmt.Fprintf(r.stdout, "%s\t%s\t%s\texecutor=%s\tstarted=%s\t%s\n",
							run.RunID, run.RoutineID, run.Status, run.Executor, emptyDashCLI(run.StartedAt),
							emptyDashCLI(firstNonEmpty(run.Summary, run.SummaryText)))
					}
					fmt.Fprintf(r.stdout, "共 %d 条执行记录\n", len(resp.Runs))
				})
			})
		},
	})
}

func (r *completeRunner) routineToggle(ctx context.Context, a []string, action string) int {
	return r.runFlags("agent", "agent routines "+action, a, nil, 1, nil, func(fs *flag.FlagSet) int {
		id := strings.TrimSpace(fs.Arg(0))
		if id == "" || strings.Contains(id, "/") {
			return r.invalid("无效的 routine_id")
		}
		client, _, err := r.requireOwnerRemoteClient()
		if err != nil {
			return r.fail(err)
		}
		var updated remoteAgentRoutine
		if _, err := client.doAuthedJSON(ctx, http.MethodPost, "/v1/routines/"+url.PathEscape(id)+"/"+action, map[string]any{}, &updated); err != nil {
			return r.fail(mapHubErrorToAppError(err))
		}
		return r.emitOrPrint(updated, "agent.routines."+action, func() {
			fmt.Fprintf(r.stdout, "例程 %s 已%s（enabled=%t）\n", firstNonEmpty(updated.RoutineID, id), action, updated.Enabled)
		}, id)
	})
}

// --- 4. yunshu agent guest-pass ---

func parseFlexibleTTL(raw string) (time.Duration, error) {
	s := strings.TrimSpace(strings.ToLower(raw))
	if s == "" {
		return 24 * time.Hour, nil
	}
	if strings.HasSuffix(s, "d") {
		daysStr := strings.TrimSuffix(s, "d")
		days, err := strconv.Atoi(daysStr)
		if err != nil || days <= 0 {
			return 0, fmt.Errorf("无效的 --ttl %q", raw)
		}
		return time.Duration(days) * 24 * time.Hour, nil
	}
	d, err := time.ParseDuration(s)
	if err != nil || d <= 0 {
		return 0, fmt.Errorf("无效的 --ttl %q", raw)
	}
	return d, nil
}

func (r *completeRunner) cmdAgentGuestPass(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "agent", args, map[string]subHandler{
		"list": func(ctx context.Context, a []string) int {
			return r.runFlags("agent", "agent guest-pass list", a, nil, 0, nil, func(*flag.FlagSet) int {
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				var resp remoteListGuestPassesResponse
				if _, err := client.doAuthedJSON(ctx, http.MethodGet, "/v1/guest-passes", nil, &resp); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				if resp.Passes == nil {
					resp.Passes = []remoteGuestPass{}
				}
				return r.emitOrPrint(resp, "agent.guest_pass.list", func() {
					if len(resp.Passes) == 0 {
						fmt.Fprintln(r.stdout, "暂无限时访客通行证")
						return
					}
					for _, gp := range resp.Passes {
						used := gp.UseCount
						if gp.UsedCount > used {
							used = gp.UsedCount
						}
						fmt.Fprintf(r.stdout, "%s\t%s\t%s\tuses=%d/%d\texpires=%s\n",
							gp.PassID, gp.Status, gp.Label, used, gp.MaxUses, emptyDashCLI(gp.ExpiresAt))
					}
					fmt.Fprintf(r.stdout, "共 %d 张访客通行证\n", len(resp.Passes))
				})
			})
		},
		"create": func(ctx context.Context, a []string) int {
			var label, ttlRaw, profileID, accountsCSV, zonesCSV string
			var maxUses int
			var redactMerchants, redactNotes, redactCardDigits bool
			return r.runFlags("agent", "agent guest-pass create", a, map[string]bool{
				"redact-merchants":   true,
				"redact-notes":       true,
				"redact-card-digits": true,
			}, 0, func(fs *flag.FlagSet) {
				fs.StringVar(&label, "label", "", "guest pass label (required)")
				fs.StringVar(&ttlRaw, "ttl", "24h", "validity duration, e.g. 24h or 7d")
				fs.IntVar(&maxUses, "max-uses", 10, "maximum read uses (0 = unlimited)")
				fs.StringVar(&profileID, "profile", "default", "target profile_id")
				fs.StringVar(&accountsCSV, "accounts", "", "comma-separated account_ids allowlist")
				fs.StringVar(&zonesCSV, "zones", "", "comma-separated allowed network zones")
				fs.BoolVar(&redactMerchants, "redact-merchants", false, "redact merchant names")
				fs.BoolVar(&redactNotes, "redact-notes", false, "redact entry notes")
				fs.BoolVar(&redactCardDigits, "redact-card-digits", false, "redact card digits")
			}, func(*flag.FlagSet) int {
				if strings.TrimSpace(label) == "" {
					return r.invalid("agent guest-pass create 需要 --label")
				}
				ttl, err := parseFlexibleTTL(ttlRaw)
				if err != nil {
					return r.invalid(err.Error())
				}
				if maxUses < 0 {
					return r.invalid("--max-uses 不能为负数")
				}
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				ttlHours := int((ttl + time.Hour - 1) / time.Hour)
				if ttlHours < 1 {
					ttlHours = 1
				}
				expiresAt := r.now().Add(ttl).UTC().Format(time.RFC3339)
				req := remoteCreateGuestPassRequest{
					Label:            strings.TrimSpace(label),
					ProfileID:        strings.TrimSpace(profileID),
					AccountIDs:       splitCSVFlags(accountsCSV),
					TTLHours:         ttlHours,
					ExpiresAt:        expiresAt,
					MaxUses:          maxUses,
					RedactMerchants:  redactMerchants,
					RedactNotes:      redactNotes,
					RedactCardDigits: redactCardDigits,
					Redaction: &remoteGuestPassRedaction{
						MaskMerchant:   redactMerchants,
						MaskNotes:      redactNotes,
						MaskCardDigits: redactCardDigits,
					},
					AllowedZones: splitCSVFlags(zonesCSV),
				}
				var created remoteCreateGuestPassResponse
				if _, err := client.doAuthedJSON(ctx, http.MethodPost, "/v1/guest-passes", req, &created); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				return r.emitOrPrint(created, "agent.guest_pass.create", func() {
					fmt.Fprintf(r.stdout, "已签发限时只读访客通行证（明文口令仅展示一次，请妥善转发）：\n  通行证 ID: %s\n  标签: %s\n  有效期至: %s\n  次数上限: %d\n  Token: %s\n",
						created.PassID, created.Label, emptyDashCLI(created.ExpiresAt), created.MaxUses, created.Token)
				}, created.PassID)
			})
		},
		"revoke": func(ctx context.Context, a []string) int {
			return r.runFlags("agent", "agent guest-pass revoke", a, nil, 1, nil, func(fs *flag.FlagSet) int {
				id := strings.TrimSpace(fs.Arg(0))
				if id == "" || strings.Contains(id, "/") {
					return r.invalid("无效的 pass_id")
				}
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				var resp map[string]any
				if _, err := client.doAuthedJSON(ctx, http.MethodPost, "/v1/guest-passes/"+url.PathEscape(id)+"/revoke", map[string]any{}, &resp); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				return r.emitOrPrint(resp, "agent.guest_pass.revoke", func() {
					fmt.Fprintf(r.stdout, "已吊销访客通行证 %s\n", id)
				}, id)
			})
		},
	})
}

// --- 5. yunshu agent security ---

func (r *completeRunner) cmdAgentSecurity(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "agent", args, map[string]subHandler{
		"status": func(ctx context.Context, a []string) int {
			return r.runFlags("agent", "agent security status", a, nil, 0, nil, func(*flag.FlagSet) int {
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				var st remoteSecurityStatusResponse
				if _, err := client.doAuthedJSON(ctx, http.MethodGet, "/v1/security/status", nil, &st); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				return r.emitOrPrint(st, "agent.security.status", func() {
					fmt.Fprintf(r.stdout, "kill_switch=%t\tpasskey_c_level=%t\tsessions=%d\tonline_agents=%d\tpending_approvals=%d\tguest_passes=%d\ttripped_keys=%d\talerts_24h=%d\n",
						st.KillSwitch, st.RequirePasskeyForCLevel, st.ActiveSessions, st.OnlineAgents,
						st.PendingApprovals, st.ActiveGuestPasses, st.TrippedKeys, st.RecentAlerts24h)
				})
			})
		},
		"freeze": func(ctx context.Context, a []string) int {
			var reason, stepUp string
			return r.runFlags("agent", "agent security freeze", a, nil, 0, func(fs *flag.FlagSet) {
				fs.StringVar(&reason, "reason", "", "emergency freeze reason")
				fs.StringVar(&stepUp, "step-up-token", "", "optional passkey step-up token")
			}, func(*flag.FlagSet) int {
				client, _, err := r.requireOwnerRemoteClient()
				if err != nil {
					return r.fail(err)
				}
				t := true
				req := remoteEmergencyFreezeRequest{
					Reason:              strings.TrimSpace(reason),
					StepUpToken:         strings.TrimSpace(stepUp),
					RevokeOtherSessions: &t,
					PauseGuestPasses:    &t,
					PauseIngressTokens:  &t,
				}
				var resp remoteEmergencyFreezeResponse
				if _, err := client.doAuthedJSON(ctx, http.MethodPost, "/v1/security/emergency-freeze", req, &resp); err != nil {
					return r.fail(mapHubErrorToAppError(err))
				}
				return r.emitOrPrint(resp, "agent.security.freeze", func() {
					fmt.Fprintf(r.stdout, "紧急冻结总闸已触发\tkill_switch=%t\trevoked_sessions=%d\tpaused_guest_passes=%d\tpaused_ingress_tokens=%d\tfrozen_at=%s\n",
						resp.KillSwitch, resp.RevokedSessions, resp.PausedGuestPasses, resp.PausedIngressTokens, emptyDashCLI(resp.FrozenAt))
				})
			})
		},
	})
}

// --- 6. yunshu agent worker ---

func (r *completeRunner) cmdAgentWorker(ctx context.Context, args []string) int {
	var hubFlag, nodeID, name, tokenFlag, tokenEnv, certFP string
	var interval time.Duration
	var once bool
	return r.runFlags("agent", "agent worker", args, map[string]bool{"once": true}, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&hubFlag, "hub", r.remoteHub, "remote hub base URL")
		fs.StringVar(&nodeID, "node-id", "", "stable worker node_id")
		fs.StringVar(&name, "name", "", "worker display name")
		fs.DurationVar(&interval, "interval", 15*time.Second, "heartbeat & poll loop interval")
		fs.StringVar(&tokenFlag, "token", "", "agent_key bearer token (prefer --token-env or YUNSHU_AGENT_KEY)")
		fs.StringVar(&tokenEnv, "token-env", "", "env var containing agent_key bearer token")
		fs.StringVar(&certFP, "cert-fp", "", "optional sha256:<64-hex> TLS certificate fingerprint")
		fs.BoolVar(&once, "once", false, "run exactly one heartbeat + poll/complete iteration and exit")
	}, func(*flag.FlagSet) int {
		if interval <= 0 {
			return r.invalid("--interval 必须大于 0")
		}
		target, err := resolveRemoteTargetFromInputs("", hubFlag, r.remoteCtx)
		if err != nil {
			return r.fail(err)
		}
		if !target.IsRemote || strings.TrimSpace(target.HubURL) == "" {
			return r.invalid("agent worker 需要提供 --hub <URL>（或配置活动远程上下文）")
		}

		agentBearer := strings.TrimSpace(tokenFlag)
		if agentBearer == "" && strings.TrimSpace(tokenEnv) != "" {
			agentBearer = strings.TrimSpace(os.Getenv(strings.TrimSpace(tokenEnv)))
		}
		if agentBearer == "" {
			agentBearer = firstNonEmpty(
				os.Getenv("YUNSHU_AGENT_KEY"),
				os.Getenv("YUNSHU_CLI_TOKEN"),
				os.Getenv("YUNSHU_MCP_TOKEN"),
			)
		}
		if agentBearer == "" {
			return r.fail(app.NewError(app.CodeAuthInvalidToken, false,
				"agent worker 需要 agent_key 凭据（请设置 YUNSHU_AGENT_KEY / YUNSHU_CLI_TOKEN 或传 --token-env）"))
		}

		client, err := newRemoteClientWithConfig(target, r.loadProxyConfig(), false, agentBearer, certFP)
		if err != nil {
			return r.fail(err)
		}

		hostname, _ := os.Hostname()
		hostname = strings.TrimSpace(hostname)
		if hostname == "" {
			hostname = "yunshu-worker"
		}
		nodeID = strings.TrimSpace(nodeID)
		if nodeID == "" {
			nodeID = "nod_" + firstNonEmpty(sanitizeContextToken(hostname), "worker")
		}
		name = strings.TrimSpace(name)
		if name == "" {
			name = hostname + " · Worker"
		}

		summary := map[string]any{
			"node_id":        nodeID,
			"name":           name,
			"hub_url":        target.HubURL,
			"once":           once,
			"heartbeats":     0,
			"claimed_runs":   0,
			"completed_runs": 0,
			"failed_runs":    0,
		}
		var lastRun *remoteRoutineRun

		runOneCycle := func() error {
			hbReq := remoteAgentHeartbeatRequest{
				NodeID:       nodeID,
				Name:         name,
				Hostname:     hostname,
				Platform:     runtime.GOOS + "/" + runtime.GOARCH,
				Version:      cli.Version,
				Capabilities: []string{"cli", "mcp", "routine_worker"},
				Status:       "online",
			}
			var hbNode remoteAgentNode
			if _, err := client.doAuthedJSON(ctx, http.MethodPost, "/v1/agents/heartbeat", hbReq, &hbNode); err != nil {
				return err
			}
			summary["heartbeats"] = summary["heartbeats"].(int) + 1
			if hbNode.NodeID != "" {
				nodeID = hbNode.NodeID
				summary["node_id"] = nodeID
			}

			pollQS := url.Values{}
			pollQS.Set("node_id", nodeID)
			if !once {
				waitSec := int(interval / time.Second)
				if waitSec > 25 {
					waitSec = 25
				}
				if waitSec > 0 {
					pollQS.Set("wait", fmt.Sprintf("%ds", waitSec))
				}
			}

			status, body, hdr, err := client.doAuthedRaw(ctx, http.MethodGet, "/v1/routines/poll?"+pollQS.Encode(), nil, nil)
			if err != nil {
				return err
			}
			if status == http.StatusNoContent || len(bytes.TrimSpace(body)) == 0 {
				return nil
			}
			if status < 200 || status >= 300 {
				return parseRemoteHubError(status, body, hdr.Get("Retry-After"))
			}

			var pollResp remoteRoutinePollResponse
			if err := json.Unmarshal(body, &pollResp); err != nil {
				return fmt.Errorf("解析例程轮询响应失败: %w", err)
			}
			claimed := pollResp.extractRun()
			if claimed == nil || strings.TrimSpace(claimed.RunID) == "" {
				return nil
			}
			summary["claimed_runs"] = summary["claimed_runs"].(int) + 1

			// Report busy state best-effort before executing the claimed routine.
			hbReq.Status = "busy"
			hbReq.CurrentRunID = claimed.RunID
			_, _ = client.doAuthedJSON(ctx, http.MethodPost, "/v1/agents/heartbeat", hbReq, nil)

			execRes, execErr := workerRoutineExecutor(ctx, client, *claimed)
			completeReq := remoteRoutineCompleteRequest{
				Status:      "succeeded",
				SummaryText: execRes.SummaryText,
				ResultJSON:  execRes.ResultJSON,
				AuditID:     execRes.AuditID,
			}
			if execErr != nil {
				completeReq.Status = "failed"
				completeReq.ErrorMessage = execErr.Error()
				summary["failed_runs"] = summary["failed_runs"].(int) + 1
			} else {
				summary["completed_runs"] = summary["completed_runs"].(int) + 1
			}

			var finished remoteRoutineRun
			completePath := "/v1/routines/runs/" + url.PathEscape(claimed.RunID) + "/complete"
			if _, cerr := client.doAuthedJSON(ctx, http.MethodPost, completePath, completeReq, &finished); cerr != nil {
				return cerr
			}
			if finished.RunID == "" {
				finished = *claimed
				finished.Status = completeReq.Status
				finished.Summary = completeReq.SummaryText
				finished.Error = completeReq.ErrorMessage
			}
			lastRun = &finished

			// Return to online status best-effort.
			hbReq.Status = "online"
			hbReq.CurrentRunID = ""
			_, _ = client.doAuthedJSON(ctx, http.MethodPost, "/v1/agents/heartbeat", hbReq, nil)
			return nil
		}

		if once {
			if err := runOneCycle(); err != nil {
				return r.fail(mapHubErrorToAppError(err))
			}
			if lastRun != nil {
				summary["last_run"] = lastRun
			}
			return r.emitOrPrint(summary, "agent.worker", func() {
				fmt.Fprintf(r.stdout, "worker=%s\theartbeats=%d\tclaimed=%d\tcompleted=%d\tfailed=%d\n",
					nodeID, summary["heartbeats"], summary["claimed_runs"], summary["completed_runs"], summary["failed_runs"])
			}, nodeID)
		}

		if !r.json {
			fmt.Fprintf(r.stdout, "云枢远程 Agent Worker 已启动（node_id=%s hub=%s interval=%s）\n", nodeID, target.HubURL, interval)
		}

		// Run first tick immediately, then loop until ctx.Done().
		if err := runOneCycle(); err != nil && ctx.Err() == nil {
			fmt.Fprintf(r.stderr, "worker cycle error: %v\n", err)
		}
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				if lastRun != nil {
					summary["last_run"] = lastRun
				}
				return r.emitOrPrint(summary, "agent.worker", func() {
					fmt.Fprintf(r.stdout, "worker=%s 已停止（heartbeats=%d claimed=%d completed=%d failed=%d）\n",
						nodeID, summary["heartbeats"], summary["claimed_runs"], summary["completed_runs"], summary["failed_runs"])
				}, nodeID)
			case <-ticker.C:
				if err := runOneCycle(); err != nil && ctx.Err() == nil {
					fmt.Fprintf(r.stderr, "worker cycle error: %v\n", err)
				}
			}
		}
	})
}

func defaultExecuteWorkerRoutine(ctx context.Context, client *remoteClient, run remoteRoutineRun) (workerRoutineResult, error) {
	tpl := strings.ToLower(strings.TrimSpace(run.Template))
	var execReq *cliExecRequest

	switch tpl {
	case "daily_brief", "daily_spend_brief":
		execReq = &cliExecRequest{
			Tool:      "yunshu.reports.generate",
			Command:   "report daily-check",
			Arguments: map[string]any{"report": "daily_check", "format": "json"},
		}
	case "weekly_subscriptions", "weekly_subscription_alert":
		execReq = &cliExecRequest{
			Tool:      "yunshu.subscriptions.list",
			Command:   "subscription list",
			Arguments: map[string]any{"page_size": 50},
		}
	case "anomaly_patrol":
		execReq = &cliExecRequest{
			Tool:      "yunshu.anomalies.list",
			Command:   "anomaly list",
			Arguments: map[string]any{"page_size": 50},
		}
	case "auto_classify_draft", "import_auto_draft_categorize", "import_auto_classify":
		execReq = &cliExecRequest{
			Tool:      "yunshu.ledger.query",
			Command:   "ledger list",
			Arguments: map[string]any{"status": "pending", "page_size": 50},
		}
	default:
		if run.Config != nil {
			if toolName, ok := run.Config["tool"].(string); ok && strings.TrimSpace(toolName) != "" {
				argsMap, _ := run.Config["arguments"].(map[string]any)
				cmdStr, _ := run.Config["command"].(string)
				if cmdStr == "" {
					cmdStr = toolName
				}
				execReq = &cliExecRequest{
					Tool:      strings.TrimSpace(toolName),
					Command:   cmdStr,
					Arguments: argsMap,
				}
			}
		}
	}

	if execReq == nil {
		return workerRoutineResult{
			SummaryText: fmt.Sprintf("已由远程节点执行例程 %s (%s)", firstNonEmpty(run.RoutineName, run.RoutineID), firstNonEmpty(run.Template, "custom")),
			ResultJSON: map[string]any{
				"routine_id": run.RoutineID,
				"template":   run.Template,
				"prompt":     run.Prompt,
			},
		}, nil
	}

	status, body, hdr, err := client.doAuthedRaw(ctx, http.MethodPost, "/v1/cli/exec", nil, execReq)
	if err != nil {
		return workerRoutineResult{}, err
	}
	if status < 200 || status >= 300 {
		return workerRoutineResult{}, parseRemoteHubError(status, body, hdr.Get("Retry-After"))
	}

	var parsed map[string]any
	if err := json.Unmarshal(body, &parsed); err != nil {
		return workerRoutineResult{
			SummaryText: fmt.Sprintf("例程 %s 执行完成", firstNonEmpty(run.RoutineName, run.RoutineID)),
			ResultJSON:  map[string]any{"raw": strings.TrimSpace(string(body))},
		}, nil
	}

	auditID := ""
	if dataMap, ok := parsed["data"].(map[string]any); ok {
		if a, ok := dataMap["audit_id"].(string); ok {
			auditID = strings.TrimSpace(a)
		}
	}
	return workerRoutineResult{
		SummaryText: fmt.Sprintf("例程 %s（%s）执行完成", firstNonEmpty(run.RoutineName, run.RoutineID), execReq.Tool),
		ResultJSON:  parsed,
		AuditID:     auditID,
	}, nil
}

// Compile-time check that synchub error codes are referenced accurately.
var _ = synchub.CodeApprovalPending
