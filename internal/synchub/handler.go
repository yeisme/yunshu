package synchub

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"yunshu/internal/kdf"
	"yunshu/internal/model"
)

const (
	SessionCookieName = "yunshu_session"
	RefreshCookieName = "yunshu_refresh"
	CSRFHeaderName    = "X-Yunshu-CSRF"
)

// ShortcutsQuickCaptureFunc handles POST /v1/shortcuts/quick-capture when an active host ledger is attached.
type ShortcutsQuickCaptureFunc func(ctx context.Context, text, idempotencyKey string) (ShortcutsQuickCaptureResponse, error)

// HandlerOptions configures Handler behavior.
type HandlerOptions struct {
	MaxAuthFailures           int
	LockoutBase               time.Duration
	LockoutMax                time.Duration
	KeepAliveInterval         time.Duration
	CertFP                    string
	RequirePairApproval       bool
	PairApprovalTTL           time.Duration
	OnShortcutsQuickCapture   ShortcutsQuickCaptureFunc
	UpdateProxy               *UpdateProxy
	AllowLegacyPlaintextLogin bool
	AllowedOrigins            []string
	WebAuthnRPID              string
	WebAuthnOrigins           []string
}

// PairingApprovalController manages optional 6-digit LAN pairing approval codes.
type PairingApprovalController struct {
	mu        sync.Mutex
	clock     func() time.Time
	required  bool
	ttl       time.Duration
	code      string
	expiresAt time.Time
}

// NewPairingApprovalController constructs a pairing approval controller using the injected clock.
func NewPairingApprovalController(clock func() time.Time, required bool, ttl time.Duration) (*PairingApprovalController, error) {
	if clock == nil {
		return nil, ErrClockRequired
	}
	if ttl <= 0 {
		ttl = 5 * time.Minute
	}
	return &PairingApprovalController{
		clock:    clock,
		required: required,
		ttl:      ttl,
	}, nil
}

// Required reports whether a 6-digit LAN approval code is required to pair.
func (c *PairingApprovalController) Required() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.required
}

// SetRequired toggles whether pairing requires an approval code.
func (c *PairingApprovalController) SetRequired(required bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.required = required
	if !required {
		c.code = ""
		c.expiresAt = time.Time{}
	}
}

// GenerateCode issues a fresh 6-digit numeric approval code valid for ttl.
func (c *PairingApprovalController) GenerateCode() (string, string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return "", "", err
	}
	code := fmt.Sprintf("%06d", n.Int64())
	c.mu.Lock()
	defer c.mu.Unlock()
	exp := c.clock().In(model.Shanghai).Add(c.ttl)
	c.code = code
	c.expiresAt = exp
	return code, exp.Format(time.RFC3339), nil
}

// CurrentCode returns the currently active approval code if unexpired, generating one if needed.
func (c *PairingApprovalController) CurrentCode() (string, string, error) {
	c.mu.Lock()
	now := c.clock().In(model.Shanghai)
	if c.code != "" && now.Before(c.expiresAt) {
		code, exp := c.code, c.expiresAt.Format(time.RFC3339)
		c.mu.Unlock()
		return code, exp, nil
	}
	c.mu.Unlock()
	return c.GenerateCode()
}

// Verify checks whether the supplied code matches the active unexpired approval code.
func (c *PairingApprovalController) Verify(candidate string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.required {
		return true
	}
	now := c.clock().In(model.Shanghai)
	if c.code == "" || !now.Before(c.expiresAt) {
		return false
	}
	cand := strings.TrimSpace(candidate)
	if len(cand) != len(c.code) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(cand), []byte(c.code)) == 1
}

type authBucket struct {
	failures    int
	lockedUntil time.Time
}

type authRateLimiter struct {
	mu          sync.Mutex
	clock       func() time.Time
	maxFailures int
	base        time.Duration
	maxLockout  time.Duration
	byIP        map[string]*authBucket
	global      authBucket
}

func newAuthRateLimiter(clock func() time.Time, maxFailures int, base, maxLockout time.Duration) *authRateLimiter {
	if maxFailures <= 0 {
		maxFailures = 5
	}
	if base <= 0 {
		base = 30 * time.Second
	}
	if maxLockout <= 0 {
		maxLockout = 15 * time.Minute
	}
	return &authRateLimiter{
		clock:       clock,
		maxFailures: maxFailures,
		base:        base,
		maxLockout:  maxLockout,
		byIP:        make(map[string]*authBucket),
	}
}

func (l *authRateLimiter) checkLocked(ip string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.clock()
	if now.Before(l.global.lockedUntil) {
		return true, l.global.lockedUntil.Sub(now)
	}
	if b, ok := l.byIP[ip]; ok && now.Before(b.lockedUntil) {
		return true, b.lockedUntil.Sub(now)
	}
	return false, 0
}

func (l *authRateLimiter) recordFailure(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.clock()
	l.applyFailure(&l.global, now, l.maxFailures*3)
	b := l.byIP[ip]
	if b == nil {
		b = &authBucket{}
		l.byIP[ip] = b
	}
	l.applyFailure(b, now, l.maxFailures)
}

func (l *authRateLimiter) applyFailure(b *authBucket, now time.Time, threshold int) {
	b.failures++
	if b.failures >= threshold {
		shift := b.failures - threshold
		if shift > 10 {
			shift = 10
		}
		dur := l.base << shift
		if dur > l.maxLockout || dur <= 0 {
			dur = l.maxLockout
		}
		b.lockedUntil = now.Add(dur)
	}
}

func (l *authRateLimiter) recordSuccess(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.byIP, ip)
	l.global = authBucket{}
}

// Handler implements all HTTP endpoints for the zero-registration sync hub.
type Handler struct {
	store                     *HubStore
	broker                    *EventBroker
	clock                     func() time.Time
	limiter                   *authRateLimiter
	approval                  *PairingApprovalController
	keepAliveInterval         time.Duration
	certFP                    string
	onShortcutsQuickCapture   ShortcutsQuickCaptureFunc
	updateProxy               *UpdateProxy
	quickCaptureStructured    QuickCaptureStructuredFunc
	widgetSnapshotProvider    WidgetSnapshotFunc
	requestLimiter            *RequestRateLimiter
	allowLegacyPlaintextLogin bool
	allowedOrigins            []string
	webAuthnRPID              string
	webAuthnOrigins           []string
	deviceLoginMu             sync.Mutex
	deviceLoginWaiters        map[string]map[chan struct{}]struct{}
}

func normalizeOriginList(raw []string) []string {
	if len(raw) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, entry := range raw {
		norm, ok := normalizeOriginString(entry)
		if !ok {
			continue
		}
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}
		out = append(out, norm)
	}
	return out
}

// NewHandler constructs an HTTP Handler backed by store and broker.
func NewHandler(store *HubStore, broker *EventBroker, clock func() time.Time, opts HandlerOptions) (*Handler, error) {
	if store == nil {
		return nil, fmt.Errorf("%w: store is required", ErrInvalidArgument)
	}
	if clock == nil {
		return nil, ErrClockRequired
	}
	if broker == nil {
		broker = NewEventBroker()
	}
	approval, err := NewPairingApprovalController(clock, opts.RequirePairApproval, opts.PairApprovalTTL)
	if err != nil {
		return nil, err
	}
	keepAlive := opts.KeepAliveInterval
	if keepAlive <= 0 {
		keepAlive = 25 * time.Second
	}
	allowLegacy := opts.AllowLegacyPlaintextLogin || strings.EqualFold(strings.TrimSpace(os.Getenv("YUNSHU_ALLOW_LEGACY_PLAINTEXT_LOGIN")), "true")
	return &Handler{
		store:                     store,
		broker:                    broker,
		clock:                     clock,
		limiter:                   newAuthRateLimiter(clock, opts.MaxAuthFailures, opts.LockoutBase, opts.LockoutMax),
		approval:                  approval,
		keepAliveInterval:         keepAlive,
		certFP:                    opts.CertFP,
		onShortcutsQuickCapture:   opts.OnShortcutsQuickCapture,
		updateProxy:               opts.UpdateProxy,
		requestLimiter:            newRequestRateLimiter(clock),
		allowLegacyPlaintextLogin: allowLegacy,
		allowedOrigins:            normalizeOriginList(opts.AllowedOrigins),
		webAuthnRPID:              strings.ToLower(strings.TrimSpace(opts.WebAuthnRPID)),
		webAuthnOrigins:           normalizeOriginList(opts.WebAuthnOrigins),
		deviceLoginWaiters:        make(map[string]map[chan struct{}]struct{}),
	}, nil
}

// SetQuickCaptureStructured mounts (or clears) the structured quick-capture v2 hook.
func (h *Handler) SetQuickCaptureStructured(fn QuickCaptureStructuredFunc) {
	h.quickCaptureStructured = fn
}

// RequestLimiter returns the shared keyed token-bucket rate limiter.
func (h *Handler) RequestLimiter() *RequestRateLimiter {
	return h.requestLimiter
}

// Approval returns the optional LAN pairing approval controller.
func (h *Handler) Approval() *PairingApprovalController {
	return h.approval
}

// SetCertFingerprint updates the TLS certificate fingerprint reported by /v1/healthz.
func (h *Handler) SetCertFingerprint(fp string) {
	h.certFP = fp
}

// SetShortcutsQuickCapture sets or replaces the quick-capture handler hook.
func (h *Handler) SetShortcutsQuickCapture(fn ShortcutsQuickCaptureFunc) {
	h.onShortcutsQuickCapture = fn
}

// SetUpdateProxy attaches or replaces the authenticated update cache proxy handler.
func (h *Handler) SetUpdateProxy(proxy *UpdateProxy) {
	h.updateProxy = proxy
}

func (h *Handler) handleUpdatesProxy(w http.ResponseWriter, r *http.Request) {
	if h.updateProxy == nil {
		WriteError(w, http.StatusNotFound, CodeNotFound, "update proxy is disabled on this hub")
		return
	}
	if _, err := h.AuthenticateRequest(r); err != nil {
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "paired device authentication required")
		return
	}
	h.updateProxy.ServeHTTP(w, r)
}

func isNonSessionCredentialPrefix(token string) bool {
	return strings.HasPrefix(token, AutomationTokenPrefix) ||
		strings.HasPrefix(token, AgentMCPKeyPrefix) ||
		strings.HasPrefix(token, AgentCLIKeyPrefix) ||
		strings.HasPrefix(token, AgentAnyKeyPrefix) ||
		strings.HasPrefix(token, GuestPassPrefix)
}

// AuthenticateRequest verifies Bearer token OR HttpOnly yunshu_session cookie (+ X-Yunshu-CSRF: 1 on mutations).
// Only device_session credentials are accepted here; ingress_token (yst_*),
// agent_key (ys_mcp_*/ys_cli_*/ys_agt_*), and guest_pass (ysg_*) are strictly rejected.
func (h *Handler) AuthenticateRequest(r *http.Request) (*Principal, error) {
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if authHeader != "" {
		if len(authHeader) < 8 || !strings.EqualFold(authHeader[:7], "Bearer ") {
			return nil, ErrAuthInvalid
		}
		token := strings.TrimSpace(authHeader[7:])
		if isNonSessionCredentialPrefix(token) {
			return nil, ErrAuthInvalid
		}
		return h.store.AuthenticateAccessToken(r.Context(), token, ClientIP(r))
	}
	cookie, err := r.Cookie(SessionCookieName)
	if err != nil || strings.TrimSpace(cookie.Value) == "" {
		return nil, ErrAuthInvalid
	}
	if isNonSessionCredentialPrefix(strings.TrimSpace(cookie.Value)) {
		return nil, ErrAuthInvalid
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
		if strings.TrimSpace(r.Header.Get(CSRFHeaderName)) != "1" {
			return nil, ErrCSRFRequired
		}
	}
	p, err := h.store.AuthenticateAccessToken(r.Context(), cookie.Value, ClientIP(r))
	if err != nil {
		return nil, err
	}
	p.ViaCookie = true
	return p, nil
}

func (h *Handler) applyCORS(w http.ResponseWriter, r *http.Request) bool {
	if len(h.allowedOrigins) == 0 {
		return false
	}
	rawOrigin := strings.TrimSpace(r.Header.Get("Origin"))
	if rawOrigin == "" {
		return false
	}
	normOrigin, ok := normalizeOriginString(rawOrigin)
	matched := false
	if ok {
		for _, allowed := range h.allowedOrigins {
			if normOrigin == allowed {
				matched = true
				break
			}
		}
	}
	w.Header().Add("Vary", "Origin")
	if !matched {
		if r.Method == http.MethodOptions {
			WriteError(w, http.StatusForbidden, CodeAuthInvalid, "origin not allowed")
			return true
		}
		return false
	}
	w.Header().Set("Access-Control-Allow-Origin", normOrigin)
	w.Header().Set("Access-Control-Allow-Credentials", "true")
	w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Yunshu-CSRF, X-Yunshu-Poll-Secret")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS")
	w.Header().Set("Access-Control-Max-Age", "600")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return true
	}
	return false
}

// ServeHTTP dispatches /v1/* endpoints directly without path cleaning redirects.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if h.applyCORS(w, r) {
		return
	}
	path := r.URL.Path
	if path == "/v1/sync/events" {
		h.handleSyncEvents(w, r)
		return
	}
	if strings.HasPrefix(path, "/v1/sync/blobs/") {
		// Check raw URL path first for encoded traversal attempts (..%2F etc.)
		if strings.Contains(r.URL.EscapedPath(), "..") || strings.Contains(r.RequestURI, "..") {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid blob path")
			return
		}
		h.handleBlob(w, r)
		return
	}
	if strings.HasPrefix(path, "/v1/updates/") {
		if strings.Contains(r.URL.EscapedPath(), "..") || strings.Contains(r.RequestURI, "..") {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid update path")
			return
		}
		h.handleUpdatesProxy(w, r)
		return
	}

	// Wrap non-SSE JSON endpoints with gzip compression when accepted.
	rw, finish := maybeGzipWriter(w, r)
	defer finish()

	switch {
	case path == "/v1/healthz":
		h.handleHealthz(rw, r)
	case path == "/v1/auth/challenge":
		h.handleAuthChallenge(rw, r)
	case path == "/v1/auth/device-login/start":
		h.handleDeviceLoginStart(rw, r)
	case path == "/v1/auth/device-login/pending":
		h.handleDeviceLoginPending(rw, r)
	case strings.HasPrefix(path, "/v1/auth/device-login/") && strings.HasSuffix(path, "/poll"):
		h.handleDeviceLoginPoll(rw, r)
	case strings.HasPrefix(path, "/v1/auth/device-login/") && strings.HasSuffix(path, "/decide"):
		h.handleDeviceLoginDecide(rw, r)
	case path == "/v1/auth/passkey/register/begin":
		h.handlePasskeyRegisterBegin(rw, r)
	case path == "/v1/auth/passkey/register/finish":
		h.handlePasskeyRegisterFinish(rw, r)
	case path == "/v1/auth/passkey/login/begin":
		h.handlePasskeyLoginBegin(rw, r)
	case path == "/v1/auth/passkey/login/finish":
		h.handlePasskeyLoginFinish(rw, r)
	case path == "/v1/auth/passkey/step-up/begin":
		h.handlePasskeyStepUpBegin(rw, r)
	case path == "/v1/auth/passkey/step-up/finish":
		h.handlePasskeyStepUpFinish(rw, r)
	case path == "/v1/auth/passkeys":
		h.handleListPasskeys(rw, r)
	case strings.HasPrefix(path, "/v1/auth/passkeys/"):
		h.handleDeletePasskey(rw, r)
	case path == "/v1/sessions":
		h.handleListSessions(rw, r)
	case path == "/v1/sessions/revoke-others":
		h.handleRevokeOtherSessions(rw, r)
	case strings.HasPrefix(path, "/v1/sessions/") && strings.HasSuffix(path, "/revoke"):
		h.handleRevokeSession(rw, r)
	case path == "/v1/vault/pair":
		h.handlePair(rw, r)
	case path == "/v1/vault/refresh":
		h.handleRefresh(rw, r)
	case path == "/v1/vault/logout":
		h.handleLogout(rw, r)
	case path == "/v1/devices":
		h.handleListDevices(rw, r)
	case strings.HasPrefix(path, "/v1/devices/") && strings.HasSuffix(path, "/revoke"):
		h.handleRevokeDevice(rw, r)
	case path == "/v1/sync/state":
		h.handleSyncState(rw, r)
	case path == "/v1/sync/key":
		h.handleSyncKey(rw, r)
	case path == "/v1/sync/push":
		h.handleSyncPush(rw, r)
	case path == "/v1/sync/pull":
		h.handleSyncPull(rw, r)
	case path == "/v1/shortcuts/quick-capture":
		h.handleShortcutsQuickCapture(rw, r)
	case path == "/v1/widgets/snapshot":
		h.handleWidgetsSnapshot(rw, r)
	case path == "/v1/automation/tokens":
		h.handleAutomationTokens(rw, r)
	case strings.HasPrefix(path, "/v1/automation/tokens/") && strings.HasSuffix(path, "/revoke"):
		h.handleRevokeAutomationToken(rw, r)
	default:
		WriteError(rw, http.StatusNotFound, CodeNotFound, "unknown endpoint")
	}
}

func (h *Handler) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	caps := []string{"sync.v2", "blobs.v1", "sse.v1"}
	if h.onShortcutsQuickCapture != nil {
		caps = append(caps, "shortcuts.v1")
	}
	if h.updateProxy != nil {
		caps = append(caps, "updates.v1")
	}
	if h.quickCaptureStructured != nil {
		caps = append(caps, "shortcuts.v2")
	}
	if h.widgetSnapshotProvider != nil {
		caps = append(caps, "widgets.v1")
	}
	caps = append(caps, "automation_tokens.v1", "auth.v3", "device_login.v3", "passkey.v2")
	meta, err := h.store.GetMeta(r.Context())
	if errors.Is(err, ErrVaultNotInit) {
		WriteJSON(w, http.StatusOK, HealthResponse{
			OK:           true,
			Service:      ServiceName,
			Version:      ServiceVersion,
			Initialized:  false,
			KDFParams:    h.store.kdfParams,
			CertFP:       h.certFP,
			Capabilities: caps,
		})
		return
	}
	if err != nil {
		WriteError(w, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	resp := HealthResponse{
		OK:                true,
		Service:           ServiceName,
		Version:           ServiceVersion,
		HubID:             meta.HubID,
		HubName:           meta.HubName,
		Initialized:       true,
		WebEnabled:        meta.WebEnabled,
		SeparateE2EE:      meta.SeparateE2EE,
		KDFSalt:           base64.RawURLEncoding.EncodeToString(meta.KDFSalt),
		KDFParams:         meta.KDFParams,
		HasWrappedDataKey: meta.WrappedDataKey != "",
		CertFP:            h.certFP,
		Capabilities:      caps,
	}
	if len(meta.E2EEKDFSalt) > 0 {
		resp.E2EEKDFSalt = base64.RawURLEncoding.EncodeToString(meta.E2EEKDFSalt)
	}
	WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) handlePair(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	ip := ClientIP(r)
	if locked, retryAfter := h.limiter.checkLocked(ip); locked {
		w.Header().Set("Retry-After", strconv.Itoa(max(1, int(retryAfter.Seconds()))))
		WriteError(w, http.StatusTooManyRequests, CodeAuthLocked, "too many authentication failures; please retry later")
		return
	}

	var req PairRequestV3
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}

	meta, err := h.store.GetMeta(r.Context())
	if errors.Is(err, ErrVaultNotInit) {
		WriteError(w, http.StatusServiceUnavailable, CodeInternal, "vault is not initialized")
		return
	}
	if err != nil {
		WriteError(w, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}

	if req.SetCookie && !meta.WebEnabled {
		WriteError(w, http.StatusForbidden, CodeWebDisabled, "web session mode is disabled on this hub")
		return
	}

	var authKey []byte
	authMethod := "proof"
	hasChallengeFields := strings.TrimSpace(req.ChallengeID) != "" || strings.TrimSpace(req.Nonce) != "" || strings.TrimSpace(req.AuthProofHMAC) != ""

	switch {
	case req.Password != "":
		if !h.allowLegacyPlaintextLogin {
			WriteError(w, http.StatusForbidden, CodeWebDisabled, "plaintext password login is disabled; use zero-plaintext challenge-response, trusted device approval, or passkey")
			return
		}
		if !meta.WebEnabled {
			WriteError(w, http.StatusForbidden, CodeWebDisabled, "plaintext password login is disabled when web_enabled=false")
			return
		}
		derivedAuth, derivedKEK, derr := DeriveFromPassword(req.Password, meta.KDFSalt, meta.KDFParams)
		if derr != nil {
			h.limiter.recordFailure(ip)
			WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "invalid credentials")
			return
		}
		kdf.ZeroBytes(derivedKEK)
		authKey = derivedAuth
		authMethod = "legacy"

	case strings.TrimSpace(req.AuthProof) != "":
		rawProof, decErr := base64.RawURLEncoding.DecodeString(strings.TrimSpace(req.AuthProof))
		if decErr != nil || len(rawProof) != 32 {
			h.limiter.recordFailure(ip)
			WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "invalid auth_proof")
			return
		}
		if hasChallengeFields {
			if strings.TrimSpace(req.Nonce) == "" {
				kdf.ZeroBytes(rawProof)
				h.limiter.recordFailure(ip)
				WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "nonce is required for challenge-response pairing")
				return
			}
			chRec, cerr := h.store.ConsumeLoginChallenge(r.Context(), req.ChallengeID, req.Nonce)
			if cerr != nil {
				kdf.ZeroBytes(rawProof)
				h.limiter.recordFailure(ip)
				WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "invalid, expired, or replayed login challenge")
				return
			}
			if strings.TrimSpace(req.AuthProofHMAC) != "" && !VerifyPairV3HMAC(rawProof, meta.HubID, chRec.Nonce, req.AuthProofHMAC) {
				kdf.ZeroBytes(rawProof)
				h.limiter.recordFailure(ip)
				WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "invalid auth_proof_hmac")
				return
			}
		}
		authKey = rawProof

	case hasChallengeFields:
		// Server stores only Argon2id(authKey, server_auth_salt), never raw authKey,
		// so auth_proof is required alongside auth_proof_hmac + challenge nonce.
		if strings.TrimSpace(req.Nonce) != "" {
			_, _ = h.store.ConsumeLoginChallenge(r.Context(), req.ChallengeID, req.Nonce)
		}
		h.limiter.recordFailure(ip)
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "auth_proof is required alongside challenge-response proof")
		return

	default:
		h.limiter.recordFailure(ip)
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "auth_proof is required")
		return
	}
	defer kdf.ZeroBytes(authKey)

	if !VerifyAuthKey(authKey, meta.ServerAuthSalt, meta.ServerAuthHash, meta.KDFParams) {
		h.limiter.recordFailure(ip)
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "invalid credentials")
		return
	}

	if !h.approval.Verify(req.PairCode) {
		h.limiter.recordFailure(ip)
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "invalid or expired pairing approval code")
		return
	}

	h.limiter.recordSuccess(ip)

	resp, isNewDevice, err := h.store.RegisterDeviceAndSessionWithMeta(
		r.Context(),
		RegisterSessionOptions{
			DeviceName:      req.DeviceName,
			Platform:        req.Platform,
			ClientDeviceID:  req.ClientDeviceID,
			ClientIP:        ip,
			UserAgent:       r.UserAgent(),
			AuthMethod:      authMethod,
			WrappedDataKey:  req.WrappedDataKey,
			WrappedKeyNonce: req.WrappedKeyNonce,
		},
	)
	if err != nil {
		writeMappedError(w, err)
		return
	}

	if isNewDevice {
		h.recordAndEmitSecurityEvent(r.Context(), "device_paired", "info", PrincipalDeviceSession, resp.DeviceID, req.DeviceName, ip, map[string]any{
			"auth_method": authMethod,
			"platform":    req.Platform,
			"session_id":  resp.SessionID,
		})
	}

	if req.SetCookie && meta.WebEnabled {
		setSessionCookies(w, r, resp.AccessToken, resp.RefreshToken, h.store.accessTTL, h.store.refreshTTL)
	}
	WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}

	var req RefreshRequest
	bodyBytes, err := readLimitedBody(r.Body, MaxJSONBodyBytes)
	if err != nil {
		if errors.Is(err, ErrPayloadTooLarge) {
			WriteError(w, http.StatusRequestEntityTooLarge, CodePayloadTooLarge, "request body exceeds limit")
			return
		}
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, err.Error())
		return
	}
	if len(bytes.TrimSpace(bodyBytes)) > 0 {
		dec := json.NewDecoder(bytes.NewReader(bodyBytes))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid JSON payload: "+err.Error())
			return
		}
		if dec.More() {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "trailing data in JSON body")
			return
		}
	}

	refreshToken := strings.TrimSpace(req.RefreshToken)
	usedCookie := false
	if refreshToken == "" {
		c, cerr := r.Cookie(RefreshCookieName)
		if cerr == nil && strings.TrimSpace(c.Value) != "" {
			if strings.TrimSpace(r.Header.Get(CSRFHeaderName)) != "1" {
				WriteError(w, http.StatusForbidden, CodeAuthInvalid, "missing CSRF header for cookie refresh")
				return
			}
			refreshToken = strings.TrimSpace(c.Value)
			usedCookie = true
		}
	}
	if refreshToken == "" {
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "refresh_token is required")
		return
	}

	resp, err := h.store.RotateRefreshSession(r.Context(), refreshToken, ClientIP(r))
	if err != nil {
		writeMappedError(w, err)
		return
	}
	if req.SetCookie || usedCookie {
		meta, merr := h.store.GetMeta(r.Context())
		if merr == nil && meta.WebEnabled {
			setSessionCookies(w, r, resp.AccessToken, resp.RefreshToken, h.store.accessTTL, h.store.refreshTTL)
		}
	}
	WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	if err := h.store.RevokeSession(r.Context(), p.SessionID); err != nil {
		writeMappedError(w, err)
		return
	}
	clearSessionCookies(w, r)
	WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *Handler) handleListDevices(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	devices, err := h.store.ListDevices(r.Context(), p.DeviceID)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, DevicesResponse{Devices: devices})
}

func (h *Handler) handleRevokeDevice(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if _, err := h.AuthenticateRequest(r); err != nil {
		writeAuthError(w, err)
		return
	}
	trimmed := strings.TrimPrefix(r.URL.Path, "/v1/devices/")
	deviceID := strings.TrimSuffix(trimmed, "/revoke")
	if deviceID == "" || strings.Contains(deviceID, "/") {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid device_id")
		return
	}
	if err := h.store.RevokeDevice(r.Context(), deviceID); err != nil {
		writeMappedError(w, err)
		return
	}
	h.broker.Publish(Event{
		Type:     EventDeviceRevoked,
		DeviceID: deviceID,
		Payload:  map[string]any{"device_id": deviceID},
	})
	WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "device_id": deviceID, "status": "revoked"})
}

func (h *Handler) handleSyncState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	state, err := h.store.SyncState(r.Context(), p.DeviceID)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, state)
}

func (h *Handler) handleSyncKey(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if _, err := h.AuthenticateRequest(r); err != nil {
		writeAuthError(w, err)
		return
	}
	var req SyncKeyRequest
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}
	if err := h.store.SetWrappedDataKey(r.Context(), req.WrappedDataKey, req.WrappedKeyNonce, req.ExpectedPrevHash); err != nil {
		writeMappedError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *Handler) handleSyncPush(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	var req PushRequest
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}
	prof, err := ValidateProfileID(req.ProfileID)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	resp, err := h.store.PushEnvelopes(r.Context(), p.DeviceID, prof, req.Envelopes)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	if len(resp.Accepted) > 0 {
		h.broker.Publish(Event{
			Type:      EventSyncHead,
			ProfileID: prof,
			DeviceID:  p.DeviceID,
			Payload: map[string]any{
				"profile_id": prof,
				"head_seq":   resp.HeadSeq,
				"device_id":  p.DeviceID,
			},
		})
	}
	WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleSyncPull(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if _, err := h.AuthenticateRequest(r); err != nil {
		writeAuthError(w, err)
		return
	}
	q := r.URL.Query()
	profileID := q.Get("profile_id")
	var sinceSeq int64
	if rawSince := strings.TrimSpace(q.Get("since_seq")); rawSince != "" {
		v, err := strconv.ParseInt(rawSince, 10, 64)
		if err != nil || v < 0 {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid since_seq")
			return
		}
		sinceSeq = v
	}
	limit := MaxPullLimit
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v <= 0 {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid limit")
			return
		}
		if v > MaxPullLimit {
			v = MaxPullLimit
		}
		limit = v
	}

	resp, err := h.store.PullEnvelopes(r.Context(), profileID, sinceSeq, limit)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleSyncEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	prof, err := ValidateProfileID(r.URL.Query().Get("profile_id"))
	if err != nil {
		writeMappedError(w, err)
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		WriteError(w, http.StatusInternalServerError, CodeInternal, "streaming unsupported")
		return
	}

	ch, unsub := h.broker.Subscribe(prof)
	defer unsub()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, ": connected\n\n")
	flusher.Flush()

	ticker := time.NewTicker(h.keepAliveInterval)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-h.broker.Done():
			return
		case <-ticker.C:
			_, _ = io.WriteString(w, ": keepalive\n\n")
			flusher.Flush()
		case ev, open := <-ch:
			if !open {
				return
			}
			switch ev.Type {
			case EventSyncHead,
				EventDeviceRevoked,
				EventDeviceLoginRequested,
				EventApprovalRequested,
				EventApprovalDecided,
				EventAgentHeartbeat,
				EventRoutineRunUpdated,
				EventSecurityAlert:
			default:
				continue
			}
			// Only deliver device_revoked to the revoked device (and specific session when targeted);
			// other devices and sibling sessions remain connected.
			if ev.Type == EventDeviceRevoked {
				if p == nil || ev.DeviceID != p.DeviceID {
					continue
				}
				if payloadMap, ok := ev.Payload.(map[string]any); ok {
					if targetSID, _ := payloadMap["session_id"].(string); targetSID != "" && targetSID != p.SessionID {
						continue
					}
				}
			}
			data, merr := json.Marshal(ev.Payload)
			if merr != nil {
				continue
			}
			_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, data)
			flusher.Flush()
			if ev.Type == EventDeviceRevoked {
				return
			}
		}
	}
}

func (h *Handler) handleBlob(w http.ResponseWriter, r *http.Request) {
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	sha := strings.TrimPrefix(r.URL.Path, "/v1/sync/blobs/")
	if sha == "" || strings.Contains(sha, "/") || strings.Contains(sha, "\\") || strings.Contains(sha, "..") || !sha256HexPattern.MatchString(sha) {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "blob id must be 64 lowercase hex characters")
		return
	}
	prof := r.URL.Query().Get("profile_id")

	switch r.Method {
	case http.MethodPut:
		data, err := readLimitedBody(r.Body, MaxBlobBytes)
		if err != nil {
			if errors.Is(err, ErrPayloadTooLarge) {
				WriteError(w, http.StatusRequestEntityTooLarge, CodePayloadTooLarge, "blob exceeds 16 MiB limit")
				return
			}
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, err.Error())
			return
		}
		resp, err := h.store.PutBlob(r.Context(), p.DeviceID, prof, sha, data)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, resp)
	case http.MethodGet:
		data, err := h.store.GetBlob(r.Context(), prof, sha)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(data)
	case http.MethodHead:
		size, ok, err := h.store.HasBlob(r.Context(), prof, sha)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
		w.WriteHeader(http.StatusOK)
	default:
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
	}
}

func (h *Handler) handleShortcutsQuickCapture(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	caller, err := h.authenticateCaller(r, ScopeCapturePending)
	if err != nil {
		writeCallerError(w, err)
		return
	}
	var raw QuickCaptureV2Request
	if !decodeStrictJSON(w, r, &raw, MaxJSONBodyBytes) {
		return
	}
	if err := validateQuickCaptureV2(raw); err != nil {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, err.Error())
		return
	}
	if raw.AmountMinor != nil {
		if raw.Confirm && !ScopeSatisfied(caller.Scopes, ScopeCaptureConfirm) {
			WriteError(w, http.StatusForbidden, CodeScopeDenied, "scope denied")
			return
		}
		if h.quickCaptureStructured == nil {
			WriteError(w, http.StatusNotFound, CodeNotFound, "host does not support structured capture")
			return
		}
		resp, e := h.quickCaptureStructured(r.Context(), raw, caller)
		if e != nil {
			writeMappedError(w, e)
			return
		}
		h.broker.Publish(Event{
			Type:      EventWorkspaceChanged,
			ProfileID: DefaultProfileID,
			DeviceID:  caller.DeviceID,
			Payload: map[string]any{
				"source":    "shortcuts",
				"entry_id":  resp.EntryID,
				"confirmed": resp.Confirmed,
				"device_id": caller.DeviceID,
			},
		})
		WriteJSON(w, http.StatusOK, resp)
		return
	}
	req := ShortcutsQuickCaptureRequest{Text: raw.Text, IdempotencyKey: raw.IdempotencyKey}
	if h.onShortcutsQuickCapture == nil {
		WriteError(w, http.StatusNotFound, CodeNotFound, "host ledger is not attached for quick capture")
		return
	}
	resp, err := h.onShortcutsQuickCapture(r.Context(), req.Text, req.IdempotencyKey)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	h.broker.Publish(Event{
		Type:      EventWorkspaceChanged,
		ProfileID: DefaultProfileID,
		DeviceID:  caller.DeviceID,
		Payload: map[string]any{
			"source":   "shortcuts",
			"entry_id": resp.EntryID,
		},
	})
	WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleAutomationTokens(w http.ResponseWriter, r *http.Request) {
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	switch r.Method {
	case http.MethodGet:
		list, e := h.store.ListAutomationTokens(r.Context())
		if e != nil {
			writeMappedError(w, e)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"tokens": list})
	case http.MethodPost:
		var req CreateAutomationTokenRequest
		if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
			return
		}
		out, e := h.store.CreateAutomationToken(r.Context(), req, p.DeviceID)
		if e != nil {
			writeMappedError(w, e)
			return
		}
		WriteJSON(w, http.StatusCreated, out)
	default:
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
	}
}

func (h *Handler) handleRevokeAutomationToken(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if _, e := h.AuthenticateRequest(r); e != nil {
		writeAuthError(w, e)
		return
	}
	id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/automation/tokens/"), "/revoke")
	if e := h.store.RevokeAutomationToken(r.Context(), id); e != nil {
		writeMappedError(w, e)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "token_id": id, "status": "revoked"})
}

// WriteJSON serializes payload as UTF-8 JSON with the given HTTP status.
func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// WriteError writes a standard CONTRACT.md §2 JSON error envelope.
func WriteError(w http.ResponseWriter, status int, code, msg string) {
	if code == "" {
		code = CodeInternal
	}
	WriteJSON(w, status, ErrorResponse{Error: msg, Code: code})
}

func writeAuthError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrDeviceRevoked):
		WriteError(w, http.StatusUnauthorized, CodeDeviceRevoked, "device or session has been revoked")
	case errors.Is(err, ErrCSRFRequired):
		WriteError(w, http.StatusForbidden, CodeAuthInvalid, "missing X-Yunshu-CSRF header")
	default:
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "authentication required")
	}
}

func writeMappedError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrInvalidArgument):
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, err.Error())
	case errors.Is(err, ErrDeviceRevoked):
		WriteError(w, http.StatusUnauthorized, CodeDeviceRevoked, "device or session has been revoked")
	case errors.Is(err, ErrGuestExpired):
		WriteError(w, http.StatusUnauthorized, CodeGuestExpired, "guest pass is expired or exhausted")
	case errors.Is(err, ErrAuthInvalid):
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "authentication failed")
	case errors.Is(err, ErrAuthLocked):
		WriteError(w, http.StatusTooManyRequests, CodeAuthLocked, "too many authentication attempts")
	case errors.Is(err, ErrRateLimited):
		WriteError(w, http.StatusTooManyRequests, CodeRateLimited, "rate limit exceeded")
	case errors.Is(err, ErrQuotaExceeded):
		WriteError(w, http.StatusTooManyRequests, CodeQuotaExceeded, "quota exceeded")
	case errors.Is(err, ErrApprovalPending):
		WriteError(w, http.StatusAccepted, CodeApprovalPending, "approval pending owner confirmation")
	case errors.Is(err, ErrApprovalRejected):
		WriteError(w, http.StatusForbidden, CodeApprovalRejected, "approval request was rejected")
	case errors.Is(err, ErrScopeDenied):
		WriteError(w, http.StatusForbidden, CodeScopeDenied, "scope denied")
	case errors.Is(err, ErrNetworkPolicyDenied):
		WriteError(w, http.StatusForbidden, CodeNetworkPolicyDenied, "request denied by network zone policy")
	case errors.Is(err, ErrPasskeyRequired):
		WriteError(w, http.StatusForbidden, CodePasskeyRequired, "passkey verification is required for this operation")
	case errors.Is(err, ErrWebDisabled):
		WriteError(w, http.StatusForbidden, CodeWebDisabled, "web mode is disabled")
	case errors.Is(err, ErrNotFound):
		WriteError(w, http.StatusNotFound, CodeNotFound, err.Error())
	case errors.Is(err, ErrConflict):
		WriteError(w, http.StatusConflict, CodeConflict, err.Error())
	case errors.Is(err, ErrPayloadTooLarge):
		WriteError(w, http.StatusRequestEntityTooLarge, CodePayloadTooLarge, err.Error())
	case errors.Is(err, ErrHostLedgerRequired):
		WriteError(w, http.StatusServiceUnavailable, CodeHostLedgerRequired, "host ledger DB is required for this endpoint")
	case errors.Is(err, ErrStorageUnavailable):
		WriteError(w, http.StatusServiceUnavailable, CodeStorageUnavailable, "storage is temporarily unavailable")
	default:
		WriteError(w, http.StatusInternalServerError, CodeInternal, err.Error())
	}
}

func readLimitedBody(body io.ReadCloser, limit int64) ([]byte, error) {
	if body == nil {
		return nil, nil
	}
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, ErrPayloadTooLarge
	}
	return data, nil
}

func decodeStrictJSON(w http.ResponseWriter, r *http.Request, dst any, limit int64) bool {
	body := r.Body
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("Content-Encoding")), "gzip") {
		gz, err := gzip.NewReader(io.LimitReader(r.Body, limit+1))
		if err != nil {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid gzip request body: "+err.Error())
			return false
		}
		defer gz.Close()
		body = gz
	}
	data, err := readLimitedBody(body, limit)
	if err != nil {
		if errors.Is(err, ErrPayloadTooLarge) {
			WriteError(w, http.StatusRequestEntityTooLarge, CodePayloadTooLarge, "request body exceeds limit")
			return false
		}
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, err.Error())
		return false
	}
	if len(bytes.TrimSpace(data)) == 0 {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "request body is required")
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid JSON payload: "+err.Error())
		return false
	}
	if dec.More() {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "trailing data in JSON body")
		return false
	}
	return true
}

func setSessionCookies(w http.ResponseWriter, r *http.Request, accessToken, refreshToken string, accessTTL, refreshTTL time.Duration) {
	secure := r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    accessToken,
		Path:     "/",
		MaxAge:   int(accessTTL.Seconds()),
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     RefreshCookieName,
		Value:    refreshToken,
		Path:     "/v1/vault/refresh",
		MaxAge:   int(refreshTTL.Seconds()),
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}

func clearSessionCookies(w http.ResponseWriter, r *http.Request) {
	secure := r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     RefreshCookieName,
		Value:    "",
		Path:     "/v1/vault/refresh",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	wroteHeader bool
	bypass      bool
}

func (g *gzipResponseWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	g.wroteHeader = true
	ct := strings.ToLower(g.Header().Get("Content-Type"))
	if code == http.StatusNoContent || code == http.StatusNotModified ||
		strings.HasPrefix(ct, "text/event-stream") ||
		strings.HasPrefix(ct, "application/octet-stream") {
		g.bypass = true
		g.ResponseWriter.WriteHeader(code)
		return
	}
	g.Header().Del("Content-Length")
	g.Header().Set("Content-Encoding", "gzip")
	g.Header().Add("Vary", "Accept-Encoding")
	g.ResponseWriter.WriteHeader(code)
	g.gz = gzip.NewWriter(g.ResponseWriter)
}

func (g *gzipResponseWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		g.WriteHeader(http.StatusOK)
	}
	if g.bypass || g.gz == nil {
		return g.ResponseWriter.Write(p)
	}
	return g.gz.Write(p)
}

func maybeGzipWriter(w http.ResponseWriter, r *http.Request) (http.ResponseWriter, func()) {
	if r.Method == http.MethodHead || !strings.Contains(strings.ToLower(r.Header.Get("Accept-Encoding")), "gzip") {
		return w, func() {}
	}
	grw := &gzipResponseWriter{ResponseWriter: w}
	return grw, func() {
		if grw.gz != nil {
			_ = grw.gz.Close()
		}
	}
}
