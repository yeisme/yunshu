package mcpserver

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/store"
)

const (
	HeaderMCPSessionID       = "Mcp-Session-Id"
	HeaderMCPProtocolVersion = "MCP-Protocol-Version"

	DefaultSSEKeepAlive   = 25 * time.Second
	DefaultSessionIdleTTL = 2 * time.Hour
	MaxHTTPSessions       = 1024
)

// AuthEvaluationInput carries dynamic per-request authentication and network context
// to an optional PolicyEvaluator (such as M3 Security Sentinel).
type AuthEvaluationInput struct {
	Request     *http.Request
	AuthResult  agentauth.AuthenticateResult
	Policy      Policy
	Method      string
	SessionID   string
	ClientIP    string
	NetworkZone string
	Now         time.Time
}

// PolicyDecisionError allows a PolicyEvaluator to return a specific HTTP status code
// and stable YUNSHU_* error code (e.g., 429 YUNSHU_QUOTA_EXCEEDED or 403 YUNSHU_NETWORK_POLICY_DENIED).
type PolicyDecisionError struct {
	StatusCode int
	Code       string
	Message    string
	Retryable  bool
}

func (e *PolicyDecisionError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message == "" {
		return e.Code
	}
	return e.Code + ": " + e.Message
}

// PolicyEvaluator inspects every authenticated MCP HTTP request before execution.
type PolicyEvaluator interface {
	EvaluateMCPRequest(ctx context.Context, input AuthEvaluationInput) error
}

// PolicyEvaluatorFunc adapts a function into a PolicyEvaluator.
type PolicyEvaluatorFunc func(ctx context.Context, input AuthEvaluationInput) error

func (f PolicyEvaluatorFunc) EvaluateMCPRequest(ctx context.Context, input AuthEvaluationInput) error {
	return f(ctx, input)
}

// HTTPHandlerConfig configures the MCP Streamable HTTP endpoint (POST/GET/DELETE /v1/mcp).
type HTTPHandlerConfig struct {
	App             *app.App
	Store           *store.Store
	LedgerProvider  func(ctx context.Context) (*app.App, *store.Store, error)
	DBPath          string
	BackupDir       string
	ProxyDir        string
	VaultDir        string
	ExpectedPubB64  string
	Clock           func() time.Time
	BasePolicy      Policy
	ApprovalHandler ApprovalHandler
	PolicyEvaluator PolicyEvaluator
	KeepAlive       time.Duration
	SessionTTL      time.Duration
	MaxSessions     int
	AllowedOrigins  []string
	TrustProxyIP    bool
}

type httpSession struct {
	id              string
	keyID           string
	protocolVersion string
	initialized     bool
	createdAt       time.Time
	lastActiveAt    time.Time
	closed          bool
	closedCh        chan struct{}
	subscribers     map[chan []byte]struct{}
}

// HTTPHandler implements MCP Streamable HTTP transport (POST/GET/DELETE) with
// dynamic per-request agentauth verification and zero caching bypass.
type HTTPHandler struct {
	cfg      HTTPHandlerConfig
	idem     *idempotencyCache
	mu       sync.Mutex
	sessions map[string]*httpSession
}

// NewHTTPHandler constructs an MCP Streamable HTTP handler.
func NewHTTPHandler(cfg HTTPHandlerConfig) (*HTTPHandler, error) {
	if cfg.Clock == nil {
		return nil, ErrClockRequired
	}
	if cfg.App == nil && cfg.LedgerProvider == nil {
		return nil, errors.New("mcpserver: either App or LedgerProvider is required")
	}
	if cfg.BasePolicy.Role == "" {
		cfg.BasePolicy.Role = "agent"
	}
	if cfg.BasePolicy.TransportMode == "" {
		cfg.BasePolicy.TransportMode = TransportModeRemoteScoped
	}
	if cfg.BasePolicy.AllowedLevels == nil {
		cfg.BasePolicy.AllowedLevels = map[string]bool{"R": true, "D": true, "C": true}
	}
	if strings.TrimSpace(cfg.BasePolicy.ActorID) == "" {
		cfg.BasePolicy.ActorID = "mcp-remote"
	}
	if err := cfg.BasePolicy.Validate(); err != nil {
		return nil, err
	}
	if cfg.KeepAlive <= 0 {
		cfg.KeepAlive = DefaultSSEKeepAlive
	}
	if cfg.SessionTTL <= 0 {
		cfg.SessionTTL = DefaultSessionIdleTTL
	}
	if cfg.MaxSessions <= 0 {
		cfg.MaxSessions = MaxHTTPSessions
	}
	return &HTTPHandler{
		cfg:      cfg,
		idem:     newIdempotencyCache(),
		sessions: map[string]*httpSession{},
	}, nil
}

// ServeHTTP dispatches MCP Streamable HTTP POST, GET (SSE), and DELETE requests.
func (h *HTTPHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")

	switch r.Method {
	case http.MethodPost, http.MethodGet, http.MethodDelete:
	default:
		w.Header().Set("Allow", "POST, GET, DELETE")
		writeHTTPError(w, http.StatusMethodNotAllowed, app.CodeInvalidArgument, "method not allowed; use POST, GET, or DELETE", false)
		return
	}

	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" && len(h.cfg.AllowedOrigins) > 0 {
		if !originAllowed(origin, h.cfg.AllowedOrigins) {
			writeHTTPError(w, http.StatusForbidden, app.CodePermissionDenied, "origin is not allowed", false)
			return
		}
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Vary", "Origin")
	}

	rawToken, ok := extractBearerToken(r.Header.Get("Authorization"))
	if !ok {
		w.Header().Set("WWW-Authenticate", `Bearer realm="yunshu-mcp"`)
		writeHTTPError(w, http.StatusUnauthorized, app.CodeAuthInvalidToken, "missing or malformed Authorization Bearer token", false)
		return
	}

	now := h.cfg.Clock().UTC()
	authRes, policy, status, code, msg := h.authenticateRequest(r, rawToken, now)
	if status != 0 {
		if status == http.StatusUnauthorized {
			w.Header().Set("WWW-Authenticate", `Bearer realm="yunshu-mcp"`)
		}
		writeHTTPError(w, status, code, msg, false)
		return
	}

	clientIP := extractClientIP(r, h.cfg.TrustProxyIP)
	networkZone := ClassifyNetworkZone(clientIP)
	sessionID := strings.TrimSpace(r.Header.Get(HeaderMCPSessionID))

	if h.cfg.PolicyEvaluator != nil {
		evalErr := h.cfg.PolicyEvaluator.EvaluateMCPRequest(r.Context(), AuthEvaluationInput{
			Request:     r,
			AuthResult:  authRes,
			Policy:      policy,
			Method:      r.Method,
			SessionID:   sessionID,
			ClientIP:    clientIP,
			NetworkZone: networkZone,
			Now:         now,
		})
		if evalErr != nil {
			var decErr *PolicyDecisionError
			if errors.As(evalErr, &decErr) {
				st := decErr.StatusCode
				if st <= 0 {
					st = http.StatusForbidden
				}
				c := strings.TrimSpace(decErr.Code)
				if c == "" {
					c = app.CodePermissionDenied
				}
				writeHTTPError(w, st, c, decErr.Message, decErr.Retryable)
				return
			}
			ae := app.MapError(evalErr)
			writeHTTPError(w, http.StatusForbidden, ae.Code, ae.Message, ae.Retryable)
			return
		}
	}

	keyID := ""
	agentName := policy.ActorID
	if authRes.Key != nil {
		keyID = strings.TrimSpace(authRes.Key.KeyID)
		if name := strings.TrimSpace(authRes.Key.Name); name != "" {
			agentName = name
		}
	}

	switch r.Method {
	case http.MethodPost:
		h.handlePost(w, r, policy, keyID, agentName, sessionID, clientIP, networkZone, now)
	case http.MethodGet:
		h.handleGetSSE(w, r, rawToken, keyID, sessionID, now)
	case http.MethodDelete:
		h.handleDelete(w, keyID, sessionID, now)
	}
}

func (h *HTTPHandler) authenticateRequest(_ *http.Request, rawToken string, now time.Time) (agentauth.AuthenticateResult, Policy, int, string, string) {
	res, err := agentauth.AuthenticateWithRequest(h.cfg.VaultDir, agentauth.AuthenticateRequest{
		RawToken:       rawToken,
		Channel:        agentauth.ChannelMCP,
		Now:            now,
		ExpectedPubB64: h.cfg.ExpectedPubB64,
	})
	if err != nil {
		switch {
		case errors.Is(err, agentauth.ErrKillSwitchActive):
			return agentauth.AuthenticateResult{}, Policy{}, http.StatusForbidden, app.CodePermissionDenied, "global agent kill switch is active"
		case errors.Is(err, agentauth.ErrChannelMismatch):
			return agentauth.AuthenticateResult{}, Policy{}, http.StatusForbidden, app.CodePermissionDenied, "agent key channel is not authorized for mcp"
		case errors.Is(err, agentauth.ErrVaultTampered):
			return agentauth.AuthenticateResult{}, Policy{}, http.StatusForbidden, app.CodePermissionDenied, "agent vault verification failed"
		default:
			return agentauth.AuthenticateResult{}, Policy{}, http.StatusUnauthorized, app.CodeAuthInvalidToken, "invalid, paused, expired, or revoked agent key"
		}
	}
	if !res.Authenticated || res.Key == nil {
		return agentauth.AuthenticateResult{}, Policy{}, http.StatusUnauthorized, app.CodeAuthInvalidToken, "agent key authentication required"
	}
	policy, err := ApplyAgentAuthToPolicy(h.cfg.BasePolicy, res)
	if err != nil {
		return agentauth.AuthenticateResult{}, Policy{}, http.StatusForbidden, app.CodePermissionDenied, err.Error()
	}
	if err := policy.Validate(); err != nil {
		return agentauth.AuthenticateResult{}, Policy{}, http.StatusForbidden, app.CodePermissionDenied, err.Error()
	}
	return res, policy, 0, "", ""
}

func (h *HTTPHandler) resolveLedger(ctx context.Context) (*app.App, *store.Store, error) {
	if h.cfg.LedgerProvider != nil {
		a, st, err := h.cfg.LedgerProvider(ctx)
		if err != nil {
			return nil, nil, err
		}
		if a == nil {
			return nil, nil, app.NewError(CodeHostLedgerRequired, false, "当前中枢未挂载宿主账本，无法执行远程 MCP 操作")
		}
		return a, st, nil
	}
	if h.cfg.App == nil {
		return nil, nil, app.NewError(CodeHostLedgerRequired, false, "当前中枢未挂载宿主账本，无法执行远程 MCP 操作")
	}
	return h.cfg.App, h.cfg.Store, nil
}

// ServerForApproval constructs a Server bound to the active ledger so M2 host
// approval handlers can invoke ExecuteApprovedTool after the Owner approves.
func (h *HTTPHandler) ServerForApproval(ctx context.Context) (*Server, error) {
	a, st, err := h.resolveLedger(ctx)
	if err != nil {
		return nil, err
	}
	srv, err := NewServerWithOptions(a, h.cfg.BasePolicy, h.cfg.Clock, ServerOptions{
		Store:           st,
		DBPath:          h.cfg.DBPath,
		BackupDir:       h.cfg.BackupDir,
		ProxyDir:        h.cfg.ProxyDir,
		ApprovalHandler: nil,
	})
	if err != nil {
		return nil, err
	}
	srv.idem = h.idem
	return srv, nil
}

func (h *HTTPHandler) handlePost(
	w http.ResponseWriter,
	r *http.Request,
	policy Policy,
	keyID, agentName, sessionID, clientIP, networkZone string,
	now time.Time,
) {
	if r.ContentLength > MaxMessageBytes {
		writeHTTPError(w, http.StatusRequestEntityTooLarge, app.CodeInvalidArgument, "request body exceeds 4 MiB limit", false)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, MaxMessageBytes+1))
	if err != nil {
		writeHTTPError(w, http.StatusBadRequest, app.CodeInvalidArgument, "failed to read request body", false)
		return
	}
	if len(raw) > MaxMessageBytes {
		writeHTTPError(w, http.StatusRequestEntityTooLarge, app.CodeInvalidArgument, "request body exceeds 4 MiB limit", false)
		return
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		writeJSONRPC(w, http.StatusBadRequest, rpcErrResp(json.RawMessage("null"), rpcErrParse, "Parse error: empty request body"))
		return
	}

	var peek struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id,omitempty"`
		Method  string          `json:"method"`
	}
	if err := json.Unmarshal(trimmed, &peek); err != nil {
		writeJSONRPC(w, http.StatusBadRequest, rpcErrResp(json.RawMessage("null"), rpcErrParse, "Parse error: invalid JSON"))
		return
	}

	negotiatedVersion := strings.TrimSpace(r.Header.Get(HeaderMCPProtocolVersion))
	if !supportedProtocolVersions[negotiatedVersion] {
		negotiatedVersion = LatestProtocolVersion
	}

	var activeSess *httpSession
	if peek.Method != "initialize" && sessionID != "" {
		sess, status, code, msg := h.lookupSessionLocked(sessionID, keyID, now)
		if status != 0 {
			writeHTTPError(w, status, code, msg, false)
			return
		}
		activeSess = sess
		if sess.protocolVersion != "" {
			negotiatedVersion = sess.protocolVersion
		}
	}

	a, st, err := h.resolveLedger(r.Context())
	if err != nil {
		ae := app.MapError(err)
		status := http.StatusServiceUnavailable
		if ae.Code == app.CodePermissionDenied {
			status = http.StatusForbidden
		}
		writeHTTPError(w, status, ae.Code, ae.Message, ae.Retryable)
		return
	}

	srv, err := NewServerWithOptions(a, policy, h.cfg.Clock, ServerOptions{
		Store:           st,
		DBPath:          h.cfg.DBPath,
		BackupDir:       h.cfg.BackupDir,
		ProxyDir:        h.cfg.ProxyDir,
		ApprovalHandler: h.cfg.ApprovalHandler,
	})
	if err != nil {
		writeHTTPError(w, http.StatusInternalServerError, app.CodeStorageUnavailable, err.Error(), false)
		return
	}
	srv.idem = h.idem
	srv.negotiatedVersion = negotiatedVersion

	ctx := WithRequestMetadata(r.Context(), RequestMetadata{
		SessionID:   sessionID,
		AgentKeyID:  keyID,
		AgentName:   agentName,
		ClientIP:    clientIP,
		NetworkZone: networkZone,
	})

	resp := srv.HandleRawMessage(ctx, trimmed)
	if resp == nil {
		if activeSess != nil && peek.Method == "notifications/initialized" {
			h.mu.Lock()
			if cur, ok := h.sessions[activeSess.id]; ok && !cur.closed {
				cur.initialized = true
				cur.lastActiveAt = now
			}
			h.mu.Unlock()
		}
		if sessionID != "" {
			w.Header().Set(HeaderMCPSessionID, sessionID)
		}
		w.WriteHeader(http.StatusAccepted)
		return
	}

	if peek.Method == "initialize" && resp.Error == nil {
		ver := srv.negotiatedProtocolVersion()
		newSess, err := h.createSession(keyID, ver, now)
		if err != nil {
			writeHTTPError(w, http.StatusServiceUnavailable, app.CodeStorageBusy, err.Error(), true)
			return
		}
		w.Header().Set(HeaderMCPSessionID, newSess.id)
		w.Header().Set(HeaderMCPProtocolVersion, ver)
	} else if activeSess != nil {
		w.Header().Set(HeaderMCPSessionID, activeSess.id)
		w.Header().Set(HeaderMCPProtocolVersion, negotiatedVersion)
	}

	status := http.StatusOK
	if resp.Error != nil && resp.Error.Code == rpcErrParse {
		status = http.StatusBadRequest
	}
	writeJSONRPC(w, status, resp)
}

func (h *HTTPHandler) handleGetSSE(w http.ResponseWriter, r *http.Request, rawToken, keyID, sessionID string, now time.Time) {
	if accept := strings.TrimSpace(r.Header.Get("Accept")); accept != "" &&
		!strings.Contains(accept, "text/event-stream") && !strings.Contains(accept, "*/*") {
		writeHTTPError(w, http.StatusNotAcceptable, app.CodeInvalidArgument, "Accept header must include text/event-stream", false)
		return
	}
	if sessionID == "" {
		writeHTTPError(w, http.StatusBadRequest, app.CodeInvalidArgument, "GET SSE requires Mcp-Session-Id header", false)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeHTTPError(w, http.StatusInternalServerError, app.CodeStorageUnavailable, "streaming is not supported by HTTP server", false)
		return
	}

	subCh := make(chan []byte, 32)
	closedCh, status, code, msg := h.attachSubscriber(sessionID, keyID, subCh, now)
	if status != 0 {
		writeHTTPError(w, status, code, msg, false)
		return
	}
	defer h.detachSubscriber(sessionID, subCh)

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set(HeaderMCPSessionID, sessionID)
	w.WriteHeader(http.StatusOK)

	if _, err := io.WriteString(w, ": connected\n\n"); err != nil {
		return
	}
	flusher.Flush()

	ticker := time.NewTicker(h.cfg.KeepAlive)
	defer ticker.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-closedCh:
			return
		case payload := <-subCh:
			if _, err := fmt.Fprintf(w, "event: message\ndata: %s\n\n", payload); err != nil {
				return
			}
			flusher.Flush()
		case <-ticker.C:
			tickNow := h.cfg.Clock().UTC()
			if _, _, authStatus, _, _ := h.authenticateRequest(r, rawToken, tickNow); authStatus != 0 {
				return
			}
			if !h.touchSession(sessionID, keyID, tickNow) {
				return
			}
			if _, err := io.WriteString(w, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (h *HTTPHandler) handleDelete(w http.ResponseWriter, keyID, sessionID string, now time.Time) {
	if sessionID == "" {
		writeHTTPError(w, http.StatusBadRequest, app.CodeInvalidArgument, "DELETE requires Mcp-Session-Id header", false)
		return
	}
	status, code, msg := h.deleteSession(sessionID, keyID, now)
	if status != 0 {
		writeHTTPError(w, status, code, msg, false)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// PublishSessionNotification sends a JSON-RPC notification payload to any open
// GET SSE streams attached to sessionID. Returns true if delivered to >=1 stream.
func (h *HTTPHandler) PublishSessionNotification(sessionID string, payload any) bool {
	raw, err := json.Marshal(payload)
	if err != nil {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	sess, ok := h.sessions[sessionID]
	if !ok || sess.closed {
		return false
	}
	delivered := false
	for ch := range sess.subscribers {
		select {
		case ch <- raw:
			delivered = true
		default:
		}
	}
	return delivered
}

// ActiveSessionCount returns the number of currently live MCP HTTP sessions.
func (h *HTTPHandler) ActiveSessionCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.evictExpiredLocked(h.cfg.Clock().UTC())
	return len(h.sessions)
}

func (h *HTTPHandler) createSession(keyID, protocolVersion string, now time.Time) (*httpSession, error) {
	var raw [24]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return nil, fmt.Errorf("generate mcp session id: %w", err)
	}
	id := "ymcp_" + hex.EncodeToString(raw[:])

	h.mu.Lock()
	defer h.mu.Unlock()
	h.evictExpiredLocked(now)
	if len(h.sessions) >= h.cfg.MaxSessions {
		h.evictOldestLocked()
	}
	sess := &httpSession{
		id:              id,
		keyID:           keyID,
		protocolVersion: protocolVersion,
		createdAt:       now,
		lastActiveAt:    now,
		closedCh:        make(chan struct{}),
		subscribers:     map[chan []byte]struct{}{},
	}
	h.sessions[id] = sess
	return sess, nil
}

func (h *HTTPHandler) lookupSessionLocked(sessionID, keyID string, now time.Time) (*httpSession, int, string, string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.evictExpiredLocked(now)
	sess, ok := h.sessions[sessionID]
	if !ok || sess.closed {
		return nil, http.StatusNotFound, app.CodeNotFound, "MCP session not found or expired"
	}
	if sess.keyID != keyID {
		return nil, http.StatusForbidden, app.CodePermissionDenied, "MCP session does not belong to authenticated agent key"
	}
	sess.lastActiveAt = now
	return sess, 0, "", ""
}

func (h *HTTPHandler) attachSubscriber(sessionID, keyID string, ch chan []byte, now time.Time) (<-chan struct{}, int, string, string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.evictExpiredLocked(now)
	sess, ok := h.sessions[sessionID]
	if !ok || sess.closed {
		return nil, http.StatusNotFound, app.CodeNotFound, "MCP session not found or expired"
	}
	if sess.keyID != keyID {
		return nil, http.StatusForbidden, app.CodePermissionDenied, "MCP session does not belong to authenticated agent key"
	}
	sess.lastActiveAt = now
	sess.subscribers[ch] = struct{}{}
	return sess.closedCh, 0, "", ""
}

func (h *HTTPHandler) detachSubscriber(sessionID string, ch chan []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if sess, ok := h.sessions[sessionID]; ok {
		delete(sess.subscribers, ch)
	}
}

func (h *HTTPHandler) touchSession(sessionID, keyID string, now time.Time) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.evictExpiredLocked(now)
	sess, ok := h.sessions[sessionID]
	if !ok || sess.closed || sess.keyID != keyID {
		return false
	}
	sess.lastActiveAt = now
	return true
}

func (h *HTTPHandler) deleteSession(sessionID, keyID string, now time.Time) (int, string, string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.evictExpiredLocked(now)
	sess, ok := h.sessions[sessionID]
	if !ok || sess.closed {
		return http.StatusNotFound, app.CodeNotFound, "MCP session not found or already terminated"
	}
	if sess.keyID != keyID {
		return http.StatusForbidden, app.CodePermissionDenied, "MCP session does not belong to authenticated agent key"
	}
	h.closeSessionLocked(sess)
	delete(h.sessions, sessionID)
	return 0, "", ""
}

func (h *HTTPHandler) evictExpiredLocked(now time.Time) {
	for id, sess := range h.sessions {
		if now.Sub(sess.lastActiveAt) > h.cfg.SessionTTL {
			h.closeSessionLocked(sess)
			delete(h.sessions, id)
		}
	}
}

func (h *HTTPHandler) evictOldestLocked() {
	var oldestID string
	var oldestTime time.Time
	for id, sess := range h.sessions {
		if oldestID == "" || sess.lastActiveAt.Before(oldestTime) {
			oldestID = id
			oldestTime = sess.lastActiveAt
		}
	}
	if oldestID != "" {
		h.closeSessionLocked(h.sessions[oldestID])
		delete(h.sessions, oldestID)
	}
}

func (h *HTTPHandler) closeSessionLocked(sess *httpSession) {
	if sess == nil || sess.closed {
		return
	}
	sess.closed = true
	close(sess.closedCh)
}

func extractBearerToken(header string) (string, bool) {
	trimmed := strings.TrimSpace(header)
	if len(trimmed) < 8 || !strings.EqualFold(trimmed[:7], "Bearer ") {
		return "", false
	}
	tok := strings.TrimSpace(trimmed[7:])
	if tok == "" || strings.ContainsAny(tok, " \t\r\n") {
		return "", false
	}
	return tok, true
}

func originAllowed(origin string, allowed []string) bool {
	for _, a := range allowed {
		if strings.EqualFold(strings.TrimSpace(a), origin) {
			return true
		}
	}
	return false
}

func extractClientIP(r *http.Request, trustProxy bool) string {
	if trustProxy {
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			if first, _, _ := strings.Cut(xff, ","); strings.TrimSpace(first) != "" {
				return strings.TrimSpace(first)
			}
		}
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			return xri
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

var (
	tailscaleV4Prefix = netip.MustParsePrefix("100.64.0.0/10")
	tailscaleV6Prefix = netip.MustParsePrefix("fd7a:115c:a1e0::/48")
)

// ClassifyNetworkZone classifies a client IP string into loopback, tailscale, lan, or public.
func ClassifyNetworkZone(rawIP string) string {
	addr, err := netip.ParseAddr(strings.TrimSpace(rawIP))
	if err != nil {
		return "public"
	}
	addr = addr.Unmap()
	if addr.IsLoopback() {
		return "loopback"
	}
	if tailscaleV4Prefix.Contains(addr) || tailscaleV6Prefix.Contains(addr) {
		return "tailscale"
	}
	if addr.IsPrivate() || addr.IsLinkLocalUnicast() {
		return "lan"
	}
	return "public"
}

type httpErrorPayload struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

func writeHTTPError(w http.ResponseWriter, status int, code, message string, retryable bool) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(map[string]any{
		"error": httpErrorPayload{
			Code:      code,
			Message:   message,
			Retryable: retryable,
		},
	})
}

func writeJSONRPC(w http.ResponseWriter, status int, resp *RPCResponse) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(resp)
}
