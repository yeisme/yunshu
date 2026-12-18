package synchub

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/importsvc"
	"yunshu/internal/model"
)

const (
	MaxIngressEvidenceBytes = 4 << 20 // 4 MiB
	IngressArchiveTimeout   = 5 * time.Second
)

var allowedIngressSources = []string{
	"ios_shortcut",
	"feishu",
	"telegram",
	"webhook",
	"browser_clip",
}

// IngressCaptureRequest is accepted by POST /v1/ingress/capture.
type IngressCaptureRequest struct {
	IdempotencyKey string `json:"idempotency_key"`
	Source         string `json:"source,omitempty"`
	Text           string `json:"text,omitempty"`
	AmountMinor    *int64 `json:"amount_minor,omitempty"`
	Currency       string `json:"currency,omitempty"`
	Direction      string `json:"direction,omitempty"`
	CategoryID     string `json:"category_id,omitempty"`
	AccountID      string `json:"account_id,omitempty"`
	MerchantName   string `json:"merchant_name,omitempty"`
	Note           string `json:"note,omitempty"`
	OccurredAt     string `json:"occurred_at,omitempty"`
	EvidenceURL    string `json:"evidence_url,omitempty"`
	ReceiptURL     string `json:"receipt_url,omitempty"`
	EvidenceMode   string `json:"evidence_mode,omitempty"` // link | archive
	Confirm        bool   `json:"confirm,omitempty"`
}

// IngressCaptureResponse is returned by POST /v1/ingress/capture.
type IngressCaptureResponse struct {
	EntryID          string   `json:"entry_id"`
	BusinessDate     string   `json:"business_date"`
	AmountMinor      int64    `json:"amount_minor"`
	Currency         string   `json:"currency"`
	Direction        string   `json:"direction"`
	MerchantName     string   `json:"merchant_name"`
	Status           string   `json:"status"`
	Confirmed        bool     `json:"confirmed"`
	Source           string   `json:"source"`
	EvidenceRef      string   `json:"evidence_ref,omitempty"`
	Revision         int      `json:"revision"`
	AuditID          string   `json:"audit_id,omitempty"`
	AuditIDs         []string `json:"audit_ids,omitempty"`
	IdempotentReplay bool     `json:"idempotent_replay,omitempty"`
}

// CreateIngressTokenRequest extends CreateAutomationTokenRequest with optional network zones & source hint.
type CreateIngressTokenRequest struct {
	Label        string   `json:"label"`
	Scopes       []string `json:"scopes"`
	ForceMasked  bool     `json:"force_masked"`
	TTLDays      *int     `json:"ttl_days"`
	AllowedZones []string `json:"allowed_zones,omitempty"`
	SourceHint   string   `json:"source_hint,omitempty"`
}

// IngressTokenView enriches AutomationToken with optional Sentinel allowed_zones.
type IngressTokenView struct {
	AutomationToken
	AllowedZones []string `json:"allowed_zones,omitempty"`
	SourceHint   string   `json:"source_hint,omitempty"`
}

// CreateIngressTokenResponse returns the newly issued ingress token plaintext ONCE.
type CreateIngressTokenResponse struct {
	IngressTokenView
	Token string `json:"token"`
}

// IngressConfig configures IngressHandler.
type IngressConfig struct {
	Store          *HubStore
	Broker         *EventBroker
	Clock          func() time.Time
	Sentinel       *Sentinel
	LedgerProvider LedgerProviderFunc
	AgentVaultDir  string
	ExpectedPubB64 string
	HTTPClient     *http.Client // optional override for tests
}

// IngressHandler serves /v1/ingress/capture and /v1/ingress/tokens*.
type IngressHandler struct {
	store          *HubStore
	broker         *EventBroker
	clock          func() time.Time
	sentinel       *Sentinel
	ledgerProvider LedgerProviderFunc
	agentVaultDir  string
	expectedPubB64 string
	httpClient     *http.Client
}

// NewIngressHandler constructs an IngressHandler.
func NewIngressHandler(cfg IngressConfig) *IngressHandler {
	return &IngressHandler{
		store:          cfg.Store,
		broker:         cfg.Broker,
		clock:          cfg.Clock,
		sentinel:       cfg.Sentinel,
		ledgerProvider: cfg.LedgerProvider,
		agentVaultDir:  strings.TrimSpace(cfg.AgentVaultDir),
		expectedPubB64: strings.TrimSpace(cfg.ExpectedPubB64),
		httpClient:     cfg.HTTPClient,
	}
}

func (ih *IngressHandler) nowShanghai() time.Time {
	return ih.clock().In(model.Shanghai)
}

// ServeHTTP dispatches /v1/ingress/* requests.
func (ih *IngressHandler) ServeHTTP(w http.ResponseWriter, r *http.Request, h *Handler) {
	path := r.URL.Path
	switch {
	case path == "/v1/ingress/capture":
		ih.handleCapture(w, r, h)
	case path == "/v1/ingress/tokens":
		ih.handleTokens(w, r, h)
	case strings.HasPrefix(path, "/v1/ingress/tokens/") && strings.HasSuffix(path, "/revoke"):
		ih.handleRevokeToken(w, r, h)
	default:
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown ingress endpoint")
	}
}

func (ih *IngressHandler) handleTokens(w http.ResponseWriter, r *http.Request, h *Handler) {
	p, ok := authenticateOwnerSession(h, w, r)
	if !ok {
		return
	}
	switch r.Method {
	case http.MethodGet:
		list, err := ih.store.ListAutomationTokens(r.Context())
		if err != nil {
			writeMappedError(w, err)
			return
		}
		views := make([]IngressTokenView, 0, len(list))
		for _, tok := range list {
			v := IngressTokenView{AutomationToken: tok}
			if ih.sentinel != nil {
				if pol, perr := ih.sentinel.getPolicyBySubject(r.Context(), string(PrincipalIngressToken), tok.TokenID); perr == nil {
					v.AllowedZones = pol.AllowedZones
				}
			}
			views = append(views, v)
		}
		WriteJSON(w, http.StatusOK, map[string]any{"tokens": views})

	case http.MethodPost:
		var req CreateIngressTokenRequest
		if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
			return
		}
		var normalizedZones []string
		if len(req.AllowedZones) > 0 {
			var zerr error
			normalizedZones, zerr = normalizeNetworkZones(req.AllowedZones)
			if zerr != nil {
				writeMappedError(w, zerr)
				return
			}
		}
		out, err := ih.store.CreateAutomationToken(r.Context(), CreateAutomationTokenRequest{
			Label:       req.Label,
			Scopes:      req.Scopes,
			ForceMasked: req.ForceMasked,
			TTLDays:     req.TTLDays,
		}, p.DeviceID)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		if len(normalizedZones) > 0 && ih.sentinel != nil {
			_, _ = ih.sentinel.UpsertPolicy(r.Context(), out.TokenID, UpdateSecurityPolicyRequest{
				SubjectKind:  string(PrincipalIngressToken),
				AllowedZones: normalizedZones,
			})
		}
		WriteJSON(w, http.StatusCreated, CreateIngressTokenResponse{
			IngressTokenView: IngressTokenView{
				AutomationToken: out.AutomationToken,
				AllowedZones:    normalizedZones,
				SourceHint:      strings.TrimSpace(req.SourceHint),
			},
			Token: out.Token,
		})

	default:
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
	}
}

func (ih *IngressHandler) handleRevokeToken(w http.ResponseWriter, r *http.Request, h *Handler) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if _, ok := authenticateOwnerSession(h, w, r); !ok {
		return
	}
	id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/ingress/tokens/"), "/revoke")
	if id == "" || strings.Contains(id, "/") {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid token_id")
		return
	}
	if err := ih.store.RevokeAutomationToken(r.Context(), id); err != nil {
		writeMappedError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "token_id": id, "status": "revoked"})
}

func (ih *IngressHandler) handleCapture(w http.ResponseWriter, r *http.Request, h *Handler) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if ih.ledgerProvider == nil {
		WriteError(w, http.StatusServiceUnavailable, CodeHostLedgerRequired, "host ledger DB is required for ingress capture")
		return
	}
	ledgerApp, ledgerStore, err := ih.ledgerProvider(r.Context())
	if err != nil {
		writeMappedError(w, err)
		return
	}
	if ledgerApp == nil || ledgerStore == nil {
		WriteError(w, http.StatusServiceUnavailable, CodeHostLedgerRequired, "host ledger DB is required for ingress capture")
		return
	}

	// Authenticate ingress_token (yst_*), agent_key (with D scope), or Owner device_session.
	principal, actorType, actorID, canConfirm, ok := ih.authenticateCaptureCaller(w, r, h)
	if !ok {
		return
	}

	if ih.sentinel != nil && principal.Kind != PrincipalDeviceSession {
		if err := ih.sentinel.Evaluate(r.Context(), principal, "ingress:capture", principal.ClientIP); err != nil {
			writeSentinelError(w, err)
			return
		}
	}

	var req IngressCaptureRequest
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}
	if err := validateIngressCaptureRequest(req); err != nil {
		writeMappedError(w, err)
		return
	}
	if req.Confirm && !canConfirm {
		WriteError(w, http.StatusForbidden, CodeScopeDenied, "direct confirmation requires capture:confirm scope or owner device_session")
		return
	}

	source := strings.ToLower(strings.TrimSpace(req.Source))
	if source == "" {
		source = "webhook"
	}

	evidenceURL := strings.TrimSpace(req.EvidenceURL)
	if evidenceURL == "" {
		evidenceURL = strings.TrimSpace(req.ReceiptURL)
	}
	evidenceMode := strings.ToLower(strings.TrimSpace(req.EvidenceMode))
	if evidenceMode == "" {
		evidenceMode = "link"
	}

	evidenceRefs := []string{"source_channel:" + source}
	var evidenceRefOut string
	if evidenceURL != "" {
		ref, evErr := ih.processEvidenceURL(r.Context(), evidenceURL, evidenceMode)
		if evErr != nil {
			writeMappedError(w, evErr)
			return
		}
		evidenceRefOut = ref
		evidenceRefs = append(evidenceRefs, ref)
	}

	nowStr := ih.nowShanghai().Format(time.RFC3339)
	writeReq := app.WriteRequest{
		IdempotencyKey: strings.TrimSpace(req.IdempotencyKey),
		ActorType:      actorType,
		ActorID:        actorID,
		Entrypoint:     "import",
		Status:         "pending",
		PendingReason:  "missing_evidence",
		Reason:         "ingress:" + source,
		EvidenceRefs:   evidenceRefs,
	}

	if strings.TrimSpace(req.Text) != "" {
		imp := importsvc.NewImporter(ledgerStore)
		draft, perr := imp.ParseQuickCapture(req.Text, nowStr)
		if perr != nil {
			writeMappedError(w, mapLedgerErrToSyncHub(perr))
			return
		}
		writeReq.OccurredAt = draft.OccurredAt
		writeReq.AmountMinor = draft.AmountMinor
		writeReq.Currency = draft.Currency
		writeReq.Direction = draft.Direction
		if draft.MerchantName != nil && strings.TrimSpace(*draft.MerchantName) != "" {
			v := strings.TrimSpace(*draft.MerchantName)
			writeReq.MerchantName = &v
		}
		if draft.CategoryID != nil && strings.TrimSpace(*draft.CategoryID) != "" {
			v := strings.TrimSpace(*draft.CategoryID)
			writeReq.CategoryID = &v
		}
		if strings.TrimSpace(draft.Note) != "" {
			v := strings.TrimSpace(draft.Note)
			writeReq.Note = &v
		}
		if strings.TrimSpace(req.AccountID) != "" {
			writeReq.AccountID = strings.TrimSpace(req.AccountID)
		}
	} else {
		writeReq.AmountMinor = *req.AmountMinor
		writeReq.Currency = strings.ToUpper(strings.TrimSpace(req.Currency))
		if writeReq.Currency == "" {
			writeReq.Currency = "CNY"
		}
		writeReq.Direction = strings.ToLower(strings.TrimSpace(req.Direction))
		if writeReq.Direction == "" {
			writeReq.Direction = "expense"
		}
		writeReq.OccurredAt = strings.TrimSpace(req.OccurredAt)
		if writeReq.OccurredAt == "" {
			writeReq.OccurredAt = nowStr
		}
		if strings.TrimSpace(req.AccountID) != "" {
			writeReq.AccountID = strings.TrimSpace(req.AccountID)
		}
		if strings.TrimSpace(req.CategoryID) != "" {
			v := strings.TrimSpace(req.CategoryID)
			writeReq.CategoryID = &v
		}
		if strings.TrimSpace(req.MerchantName) != "" {
			v := strings.TrimSpace(req.MerchantName)
			writeReq.MerchantName = &v
		}
		if strings.TrimSpace(req.Note) != "" {
			v := strings.TrimSpace(req.Note)
			writeReq.Note = &v
		}
	}

	res, rerr := ledgerApp.RecordEntry(r.Context(), writeReq)
	if rerr != nil {
		writeMappedError(w, mapLedgerErrToSyncHub(rerr))
		return
	}

	auditIDs := []string{res.AuditID}
	finalRes := res
	if req.Confirm && res.Status == "pending" {
		confRes, cerr := ledgerApp.ConfirmEntries(r.Context(), []string{res.EntryID}, app.WriteRequest{
			IdempotencyKey:   strings.TrimSpace(req.IdempotencyKey) + ":confirm",
			ExpectedRevision: res.Revision,
			ActorType:        actorType,
			ActorID:          actorID,
			Entrypoint:       "import",
			Reason:           "ingress_confirm:" + source,
			EvidenceRefs:     evidenceRefs,
		})
		if cerr != nil {
			writeMappedError(w, mapLedgerErrToSyncHub(cerr))
			return
		}
		if len(confRes) > 0 {
			finalRes = confRes[0]
			if finalRes.AuditID != "" && finalRes.AuditID != res.AuditID {
				auditIDs = append(auditIDs, finalRes.AuditID)
			}
		}
	}

	merchantOut := ""
	if finalRes.Entry.MerchantName != nil {
		merchantOut = *finalRes.Entry.MerchantName
	}
	confirmed := finalRes.Status == "confirmed"

	if ih.broker != nil {
		ih.broker.Publish(Event{
			Type:      EventWorkspaceChanged,
			ProfileID: DefaultProfileID,
			DeviceID:  principal.DeviceID,
			Payload: map[string]any{
				"source":    source,
				"entry_id":  finalRes.EntryID,
				"confirmed": confirmed,
				"device_id": principal.DeviceID,
			},
		})
	}

	statusCode := http.StatusCreated
	if res.IdempotentReplay {
		statusCode = http.StatusOK
	}
	WriteJSON(w, statusCode, IngressCaptureResponse{
		EntryID:          finalRes.EntryID,
		BusinessDate:     finalRes.Entry.BusinessDate,
		AmountMinor:      finalRes.Entry.AmountMinor,
		Currency:         finalRes.Entry.Currency,
		Direction:        finalRes.Entry.Direction,
		MerchantName:     merchantOut,
		Status:           finalRes.Status,
		Confirmed:        confirmed,
		Source:           source,
		EvidenceRef:      evidenceRefOut,
		Revision:         finalRes.Revision,
		AuditID:          finalRes.AuditID,
		AuditIDs:         auditIDs,
		IdempotentReplay: res.IdempotentReplay,
	})
}

func (ih *IngressHandler) authenticateCaptureCaller(w http.ResponseWriter, r *http.Request, h *Handler) (*Principal, string, string, bool, bool) {
	ip := ClientIP(r)
	zone := ClassifyNetworkZone(ip)

	if rawTok, hasBearer := extractBearerRaw(r); hasBearer {
		switch {
		case strings.HasPrefix(rawTok, GuestPassPrefix):
			WriteError(w, http.StatusForbidden, CodeScopeDenied, "guest pass cannot write to ingress capture")
			return nil, "", "", false, false

		case strings.HasPrefix(rawTok, AutomationTokenPrefix):
			caller, err := h.authenticateCaller(r, ScopeCapturePending)
			if err != nil {
				writeCallerError(w, err)
				return nil, "", "", false, false
			}
			p := caller.ToPrincipal()
			return p, "user", "ingress:" + caller.TokenID, ScopeSatisfied(caller.Scopes, ScopeCaptureConfirm), true

		case isAgentKeyPrefix(rawTok):
			authRes, status, code, msg := authenticateAgentKey(ih.agentVaultDir, ih.expectedPubB64, ih.clock().UTC(), rawTok, "")
			if status != 0 {
				WriteError(w, status, code, msg)
				return nil, "", "", false, false
			}
			if !slices.Contains(authRes.EffectiveScopes, "D") {
				WriteError(w, http.StatusForbidden, CodeScopeDenied, "agent key requires D scope for ingress capture")
				return nil, "", "", false, false
			}
			p := &Principal{
				Kind:        PrincipalAgentKey,
				SubjectID:   authRes.Key.KeyID,
				ActorLabel:  authRes.Key.Name,
				Scopes:      authRes.EffectiveScopes,
				NetworkZone: zone,
				ClientIP:    ip,
			}
			// Agents NEVER directly confirm C-level entries through ingress.
			return p, "agent", authRes.Key.KeyID, false, true
		}
	}

	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return nil, "", "", false, false
	}
	return p, "user", "owner:" + p.DeviceID, true, true
}

func validateIngressCaptureRequest(req IngressCaptureRequest) error {
	if !hasVisibleASCII(strings.TrimSpace(req.IdempotencyKey), 200) {
		return fmt.Errorf("%w: idempotency_key must be 1-200 visible ASCII characters", ErrInvalidArgument)
	}
	src := strings.ToLower(strings.TrimSpace(req.Source))
	if src != "" && !slices.Contains(allowedIngressSources, src) {
		return fmt.Errorf("%w: unsupported ingress source %q", ErrInvalidArgument, req.Source)
	}
	hasText := strings.TrimSpace(req.Text) != ""
	hasAmount := req.AmountMinor != nil
	if hasText == hasAmount {
		return fmt.Errorf("%w: text and amount_minor are mutually exclusive", ErrInvalidArgument)
	}
	if hasAmount && *req.AmountMinor <= 0 {
		return fmt.Errorf("%w: amount_minor must be a positive integer", ErrInvalidArgument)
	}
	if req.Confirm && !hasAmount {
		return fmt.Errorf("%w: direct confirmation requires a structured amount_minor", ErrInvalidArgument)
	}
	mode := strings.ToLower(strings.TrimSpace(req.EvidenceMode))
	if mode != "" && mode != "link" && mode != "archive" {
		return fmt.Errorf("%w: evidence_mode must be link or archive", ErrInvalidArgument)
	}
	return nil
}

func validatePublicEvidenceURL(rawURL string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, fmt.Errorf("%w: invalid evidence_url", ErrInvalidArgument)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("%w: evidence_url must use http or https", ErrInvalidArgument)
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" {
		return nil, fmt.Errorf("%w: evidence_url host is required", ErrInvalidArgument)
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") ||
		host == "metadata.google.internal" || host == "metadata" {
		return nil, fmt.Errorf("%w: evidence_url host %q is blocked by SSRF policy", ErrInvalidArgument, host)
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		if !isPublicUnicastAddr(addr) {
			return nil, fmt.Errorf("%w: evidence_url IP %q is blocked by SSRF policy", ErrInvalidArgument, host)
		}
	}
	return u, nil
}

func isPublicUnicastAddr(addr netip.Addr) bool {
	a := addr.Unmap()
	if !a.IsValid() || a.IsLoopback() || a.IsPrivate() || a.IsLinkLocalUnicast() || a.IsLinkLocalMulticast() || a.IsMulticast() || a.IsUnspecified() {
		return false
	}
	// Block RFC 6598 CGNAT (100.64.0.0/10) and Tailscale IPv6 ULA.
	cgnat := netip.MustParsePrefix("100.64.0.0/10")
	if cgnat.Contains(a) {
		return false
	}
	ts6 := netip.MustParsePrefix("fd7a:115c:a1e0::/48")
	if ts6.Contains(a) {
		return false
	}
	return true
}

func (ih *IngressHandler) processEvidenceURL(ctx context.Context, rawURL, mode string) (string, error) {
	u, err := validatePublicEvidenceURL(rawURL)
	if err != nil {
		return "", err
	}
	if mode != "archive" {
		return "evidence_link:" + u.String(), nil
	}

	client := ih.httpClient
	if client == nil {
		dialer := &net.Dialer{Timeout: IngressArchiveTimeout}
		transport := &http.Transport{
			DialContext: func(dctx context.Context, network, address string) (net.Conn, error) {
				host, port, err := net.SplitHostPort(address)
				if err != nil {
					return nil, err
				}
				ips, err := net.DefaultResolver.LookupNetIP(dctx, "ip", host)
				if err != nil || len(ips) == 0 {
					return nil, fmt.Errorf("resolve evidence host: %w", err)
				}
				for _, ip := range ips {
					if !isPublicUnicastAddr(ip) {
						return nil, fmt.Errorf("%w: resolved IP %s is blocked by SSRF policy", ErrInvalidArgument, ip.String())
					}
				}
				return dialer.DialContext(dctx, network, net.JoinHostPort(ips[0].String(), port))
			},
		}
		client = &http.Client{
			Timeout:   IngressArchiveTimeout,
			Transport: transport,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				if len(via) >= 3 {
					return errors.New("too many redirects")
				}
				_, verr := validatePublicEvidenceURL(req.URL.String())
				return verr
			},
		}
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return "", fmt.Errorf("%w: archive evidence fetch failed: %v", ErrInvalidArgument, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("%w: archive evidence returned HTTP %d", ErrInvalidArgument, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, MaxIngressEvidenceBytes+1))
	if err != nil {
		return "", fmt.Errorf("%w: read evidence body: %v", ErrInvalidArgument, err)
	}
	if len(body) > MaxIngressEvidenceBytes {
		return "", ErrPayloadTooLarge
	}
	sum := sha256.Sum256(body)
	return "evidence_archive:sha256:" + hex.EncodeToString(sum[:]), nil
}

func mapLedgerErrToSyncHub(err error) error {
	switch app.ErrorCode(err) {
	case app.CodeInvalidArgument, app.CodeInvalidRange:
		return fmt.Errorf("%w: %s", ErrInvalidArgument, err.Error())
	case app.CodeDuplicate, app.CodeIdempotencyConflict, app.CodeIdempotencyInProgress, app.CodeRevisionConflict:
		return fmt.Errorf("%w: %s", ErrConflict, err.Error())
	case app.CodeNotFound:
		return fmt.Errorf("%w: %s", ErrNotFound, err.Error())
	case app.CodePermissionDenied:
		return fmt.Errorf("%w: %s", ErrScopeDenied, err.Error())
	default:
		return err
	}
}
