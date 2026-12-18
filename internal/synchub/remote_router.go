package synchub

import (
	"context"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/mcpserver"
)

// RemoteHostConfig configures RemoteRouter (M2.2 + M3.1 unified remote agent,
// MCP Streamable HTTP, async C-level approvals, remote CLI exec, routines,
// unified ingress, security sentinel, and scoped guest passes).
// Leaving LedgerProvider nil runs in Blind Relay mode (returning 503
// YUNSHU_HOST_LEDGER_REQUIRED on ledger-dependent endpoints while preserving
// hub metadata, policies, agent nodes, remote_agent queues, and token management).
type RemoteHostConfig struct {
	LedgerProvider        LedgerProviderFunc
	AgentVaultDir         string
	ExpectedPubB64        string
	DBPath                string
	BackupDir             string
	ProxyDir              string
	AllowedOrigins        []string
	TrustProxyIP          bool
	StepUpVerifier        StepUpVerifier
	ApprovalTTL           time.Duration
	SchedulerTickInterval time.Duration
}

// RemoteRouter intercepts all M2.2 + M3.1 /v1/* endpoints on Manager.Handler()
// before falling through to Handler.ServeHTTP.
type RemoteRouter struct {
	store          *HubStore
	broker         *EventBroker
	handler        *Handler
	clock          func() time.Time
	ledgerProvider LedgerProviderFunc

	Sentinel    *Sentinel
	Approvals   *ApprovalManager
	Dispatch    *AgentDispatchManager
	Ingress     *IngressHandler
	GuestPasses *GuestPassManager
	RemoteExec  *RemoteExecHandler
	MCP         *mcpserver.HTTPHandler
}

// NewRemoteRouter constructs a RemoteRouter wired to store, broker, handler, and clock.
func NewRemoteRouter(store *HubStore, broker *EventBroker, handler *Handler, clock func() time.Time, cfg RemoteHostConfig) (*RemoteRouter, error) {
	if store == nil {
		return nil, ErrInvalidArgument
	}
	if clock == nil {
		return nil, ErrClockRequired
	}
	vaultDir := strings.TrimSpace(cfg.AgentVaultDir)
	if vaultDir == "" {
		vaultDir = filepath.Join(store.DataDir(), "agent-vault")
	}

	effectiveOrigins := cfg.AllowedOrigins
	if len(effectiveOrigins) == 0 && handler != nil && len(handler.allowedOrigins) > 0 {
		effectiveOrigins = handler.allowedOrigins
	}
	stepUpVerifier := cfg.StepUpVerifier
	if stepUpVerifier == nil {
		webAuthnOrigins := normalizeOriginList(effectiveOrigins)
		if handler != nil {
			webAuthnOrigins = handler.effectiveWebAuthnOrigins()
		}
		stepUpVerifier = defaultStepUpVerifier(store, webAuthnOrigins)
	}

	sentinel := NewSentinel(store, broker, clock, vaultDir, stepUpVerifier)

	approvals := NewApprovalManager(ApprovalManagerConfig{
		Store:          store,
		Broker:         broker,
		Clock:          clock,
		Sentinel:       sentinel,
		LedgerProvider: cfg.LedgerProvider,
		AgentVaultDir:  vaultDir,
		ExpectedPubB64: cfg.ExpectedPubB64,
		StepUpVerifier: stepUpVerifier,
		ApprovalTTL:    cfg.ApprovalTTL,
	})

	var mcpHandler *mcpserver.HTTPHandler
	if cfg.LedgerProvider != nil {
		var err error
		mcpHandler, err = mcpserver.NewHTTPHandler(mcpserver.HTTPHandlerConfig{
			LedgerProvider:  cfg.LedgerProvider,
			DBPath:          cfg.DBPath,
			BackupDir:       cfg.BackupDir,
			ProxyDir:        cfg.ProxyDir,
			VaultDir:        vaultDir,
			ExpectedPubB64:  cfg.ExpectedPubB64,
			Clock:           clock,
			ApprovalHandler: approvals,
			PolicyEvaluator: sentinel,
			AllowedOrigins:  effectiveOrigins,
			TrustProxyIP:    cfg.TrustProxyIP,
		})
		if err != nil {
			return nil, err
		}
		approvals.mcpServerFunc = mcpHandler.ServerForApproval
	}

	dispatch := NewAgentDispatchManager(AgentDispatchConfig{
		Store:          store,
		Broker:         broker,
		Clock:          clock,
		Sentinel:       sentinel,
		LedgerProvider: cfg.LedgerProvider,
		AgentVaultDir:  vaultDir,
		ExpectedPubB64: cfg.ExpectedPubB64,
		TickInterval:   cfg.SchedulerTickInterval,
	})

	ingress := NewIngressHandler(IngressConfig{
		Store:          store,
		Broker:         broker,
		Clock:          clock,
		Sentinel:       sentinel,
		LedgerProvider: cfg.LedgerProvider,
		AgentVaultDir:  vaultDir,
		ExpectedPubB64: cfg.ExpectedPubB64,
	})

	guestPasses := NewGuestPassManager(GuestPassConfig{
		Store:          store,
		Broker:         broker,
		Clock:          clock,
		Sentinel:       sentinel,
		LedgerProvider: cfg.LedgerProvider,
	})

	remoteExec := NewRemoteExecHandler(RemoteExecConfig{
		Store:          store,
		Clock:          clock,
		Sentinel:       sentinel,
		Approvals:      approvals,
		LedgerProvider: cfg.LedgerProvider,
		AgentVaultDir:  vaultDir,
		ExpectedPubB64: cfg.ExpectedPubB64,
		DBPath:         cfg.DBPath,
		BackupDir:      cfg.BackupDir,
		ProxyDir:       cfg.ProxyDir,
	})

	return &RemoteRouter{
		store:          store,
		broker:         broker,
		handler:        handler,
		clock:          clock,
		ledgerProvider: cfg.LedgerProvider,
		Sentinel:       sentinel,
		Approvals:      approvals,
		Dispatch:       dispatch,
		Ingress:        ingress,
		GuestPasses:    guestPasses,
		RemoteExec:     remoteExec,
		MCP:            mcpHandler,
	}, nil
}

// HasLedger reports whether a host ledger provider is attached (Host Ledger Mode vs Blind Relay Mode).
func (rr *RemoteRouter) HasLedger() bool {
	return rr != nil && rr.ledgerProvider != nil
}

// Start launches the background Financial Routines cron scheduler.
func (rr *RemoteRouter) Start(ctx context.Context) {
	if rr != nil && rr.Dispatch != nil {
		rr.Dispatch.Start(ctx)
	}
}

// Stop cleanly shuts down the background Financial Routines cron scheduler.
func (rr *RemoteRouter) Stop() {
	if rr != nil && rr.Dispatch != nil {
		rr.Dispatch.Stop()
	}
}

// HandlesPath reports whether path belongs to the M2.2 + M3.1 remote agent,
// MCP, approval, routine, ingress, security sentinel, or guest pass route families.
func (rr *RemoteRouter) HandlesPath(path string) bool {
	switch {
	case path == "/v1/mcp":
		return true
	case path == "/v1/cli/exec":
		return true
	case path == "/v1/approvals" || strings.HasPrefix(path, "/v1/approvals/"):
		return true
	case strings.HasPrefix(path, "/v1/agents/"):
		return true
	case path == "/v1/routines" || strings.HasPrefix(path, "/v1/routines/"):
		return true
	case strings.HasPrefix(path, "/v1/ingress/"):
		return true
	case strings.HasPrefix(path, "/v1/security/"):
		return true
	case path == "/v1/guest-passes" || strings.HasPrefix(path, "/v1/guest-passes/"):
		return true
	case strings.HasPrefix(path, "/v1/guest/"):
		return true
	default:
		return false
	}
}

// ServeHTTP dispatches intercepted /v1/* routes.
func (rr *RemoteRouter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	if rr.handler != nil && path != "/v1/mcp" {
		if rr.handler.applyCORS(w, r) {
			return
		}
	}

	switch {
	case path == "/v1/mcp":
		if rr.MCP == nil {
			WriteError(w, http.StatusServiceUnavailable, CodeHostLedgerRequired, "host ledger DB is required for remote MCP endpoint")
			return
		}
		rr.MCP.ServeHTTP(w, r)

	case path == "/v1/cli/exec":
		rr.RemoteExec.ServeHTTP(w, r, rr.handler)

	case path == "/v1/approvals" || strings.HasPrefix(path, "/v1/approvals/"):
		rr.Approvals.ServeHTTP(w, r, rr.handler)

	case strings.HasPrefix(path, "/v1/agents/"):
		rr.Dispatch.ServeAgentsHTTP(w, r, rr.handler)

	case path == "/v1/routines" || strings.HasPrefix(path, "/v1/routines/"):
		rr.Dispatch.ServeRoutinesHTTP(w, r, rr.handler)

	case strings.HasPrefix(path, "/v1/ingress/"):
		rr.Ingress.ServeHTTP(w, r, rr.handler)

	case strings.HasPrefix(path, "/v1/security/"):
		rr.Sentinel.ServeHTTP(w, r, rr.handler)

	case path == "/v1/guest-passes" || strings.HasPrefix(path, "/v1/guest-passes/"):
		rr.GuestPasses.ServeOwnerHTTP(w, r, rr.handler)

	case strings.HasPrefix(path, "/v1/guest/"):
		rr.GuestPasses.ServeGuestHTTP(w, r)

	default:
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown remote endpoint")
	}
}
