package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
)

const (
	tokenSourceNone     = "none"
	tokenSourceSession  = "device_session"
	tokenSourceAgentKey = "env_agent_key"

	maxRemoteRespBytes = 16 << 20
)

// Injectable polling knobs for deterministic tests.
var (
	remoteApprovalPollWaitSeconds = 25
	remoteApprovalPollInterval    = 1 * time.Second
	remoteHTTPTimeout             = 45 * time.Second
)

type remoteHubError struct {
	StatusCode  int
	Code        string
	Message     string
	Retryable   bool
	RetryAfter  int
	ApprovalID  string
	ExpiresAt   string
	PollURL     string
	SummaryHash string
	RawBody     []byte
}

func (e *remoteHubError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message != "" {
		return e.Message
	}
	if e.Code != "" {
		return e.Code
	}
	return fmt.Sprintf("hub HTTP %d", e.StatusCode)
}

func parseRemoteHubError(status int, body []byte, retryAfterHeader string) *remoteHubError {
	he := &remoteHubError{
		StatusCode: status,
		Retryable:  status >= 500 || status == http.StatusTooManyRequests,
		RawBody:    body,
	}
	if sec, err := strconv.Atoi(strings.TrimSpace(retryAfterHeader)); err == nil && sec > 0 {
		he.RetryAfter = sec
	}
	var raw map[string]any
	if err := json.Unmarshal(body, &raw); err == nil && raw != nil {
		if c, ok := raw["code"].(string); ok && strings.TrimSpace(c) != "" {
			he.Code = strings.TrimSpace(c)
		}
		if m, ok := raw["message"].(string); ok && strings.TrimSpace(m) != "" {
			he.Message = strings.TrimSpace(m)
		}
		if r, ok := raw["retryable"].(bool); ok {
			he.Retryable = r
		}
		if v, ok := raw["approval_id"].(string); ok {
			he.ApprovalID = strings.TrimSpace(v)
		}
		if v, ok := raw["expires_at"].(string); ok {
			he.ExpiresAt = strings.TrimSpace(v)
		}
		if v, ok := raw["poll_url"].(string); ok {
			he.PollURL = strings.TrimSpace(v)
		}
		if v, ok := raw["summary_hash"].(string); ok {
			he.SummaryHash = strings.TrimSpace(v)
		}
		switch ev := raw["error"].(type) {
		case string:
			if he.Message == "" {
				he.Message = strings.TrimSpace(ev)
			}
		case map[string]any:
			if he.Code == "" {
				if c, ok := ev["code"].(string); ok {
					he.Code = strings.TrimSpace(c)
				}
			}
			if he.Message == "" {
				if m, ok := ev["message"].(string); ok {
					he.Message = strings.TrimSpace(m)
				}
			}
			if r, ok := ev["retryable"].(bool); ok {
				he.Retryable = r
			}
			if details, ok := ev["details"].(map[string]any); ok {
				if he.ApprovalID == "" {
					if v, ok := details["approval_id"].(string); ok {
						he.ApprovalID = strings.TrimSpace(v)
					}
				}
				if he.ExpiresAt == "" {
					if v, ok := details["expires_at"].(string); ok {
						he.ExpiresAt = strings.TrimSpace(v)
					}
				}
				if he.PollURL == "" {
					if v, ok := details["poll_url"].(string); ok {
						he.PollURL = strings.TrimSpace(v)
					}
				}
			}
		}
		if data, ok := raw["data"].(map[string]any); ok {
			if he.ApprovalID == "" {
				if v, ok := data["approval_id"].(string); ok {
					he.ApprovalID = strings.TrimSpace(v)
				}
			}
			if he.ExpiresAt == "" {
				if v, ok := data["expires_at"].(string); ok {
					he.ExpiresAt = strings.TrimSpace(v)
				}
			}
			if he.PollURL == "" {
				if v, ok := data["poll_url"].(string); ok {
					he.PollURL = strings.TrimSpace(v)
				}
			}
			if he.SummaryHash == "" {
				if v, ok := data["summary_hash"].(string); ok {
					he.SummaryHash = strings.TrimSpace(v)
				}
			}
		}
	}
	if he.Message == "" {
		msg := strings.TrimSpace(string(body))
		if msg == "" {
			msg = http.StatusText(status)
		}
		he.Message = msg
	}
	if he.Code == "" {
		switch status {
		case http.StatusUnauthorized:
			he.Code = synchub.CodeAuthInvalid
		case http.StatusForbidden:
			he.Code = app.CodePermissionDenied
		case http.StatusNotFound:
			he.Code = app.CodeNotFound
		case http.StatusConflict:
			he.Code = app.CodeRevisionConflict
		case http.StatusTooManyRequests:
			he.Code = synchub.CodeRateLimited
		case http.StatusServiceUnavailable:
			he.Code = app.CodeStorageUnavailable
		case http.StatusBadRequest:
			he.Code = app.CodeInvalidArgument
		default:
			he.Code = synchub.CodeInternal
		}
	}
	return he
}

func mapHubErrorToAppError(err error) error {
	if err == nil {
		return nil
	}
	var ae *app.AppError
	if errors.As(err, &ae) {
		return err
	}
	var he *remoteHubError
	if errors.As(err, &he) {
		switch he.Code {
		case synchub.CodeAuthInvalid, synchub.CodeDeviceRevoked, synchub.CodeGuestExpired:
			return app.WrapError(app.CodeAuthInvalidToken, false, fmt.Sprintf("%s (%s)", he.Message, he.Code), err)
		case synchub.CodeScopeDenied, synchub.CodeNetworkPolicyDenied, synchub.CodePasskeyRequired, synchub.CodeApprovalRejected, synchub.CodeWebDisabled:
			return app.WrapError(app.CodePermissionDenied, false, fmt.Sprintf("%s (%s)", he.Message, he.Code), err)
		case synchub.CodeNotFound:
			return app.WrapError(app.CodeNotFound, false, he.Message, err)
		case synchub.CodeConflict:
			return app.WrapError(app.CodeRevisionConflict, false, he.Message, err)
		case synchub.CodeRateLimited, synchub.CodeAuthLocked, synchub.CodeQuotaExceeded, synchub.CodeHostLedgerRequired, synchub.CodeStorageUnavailable:
			return app.WrapError(app.CodeStorageUnavailable, true, fmt.Sprintf("%s (%s)", he.Message, he.Code), err)
		case synchub.CodeInvalidArgument:
			return app.WrapError(app.CodeInvalidArgument, false, he.Message, err)
		default:
			if he.StatusCode == http.StatusUnauthorized {
				return app.WrapError(app.CodeAuthInvalidToken, false, he.Message, err)
			}
			if he.StatusCode == http.StatusForbidden {
				return app.WrapError(app.CodePermissionDenied, false, he.Message, err)
			}
			return app.WrapError(he.Code, he.Retryable, he.Message, err)
		}
	}
	if errors.Is(err, syncclient.ErrCertFingerprintMismatch) {
		return app.WrapError(app.CodePermissionDenied, false, err.Error(), err)
	}
	return app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
}

func doHubRaw(
	ctx context.Context,
	httpClient *http.Client,
	method, fullURL, bearer string,
	extraHeaders map[string]string,
	reqBody any,
) (int, []byte, http.Header, error) {
	var bodyReader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return 0, nil, nil, fmt.Errorf("编码请求体失败: %w", err)
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
	if err != nil {
		return 0, nil, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions {
		req.Header.Set(csrfHeaderName, "1")
	}
	if strings.TrimSpace(bearer) != "" {
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(bearer))
	}
	for k, v := range extraHeaders {
		if strings.TrimSpace(k) != "" {
			req.Header.Set(k, v)
		}
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		return 0, nil, nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxRemoteRespBytes+1))
	if err != nil {
		return resp.StatusCode, nil, resp.Header, err
	}
	if int64(len(body)) > maxRemoteRespBytes {
		return resp.StatusCode, nil, resp.Header, fmt.Errorf("响应体超过 %d 字节上限", maxRemoteRespBytes)
	}
	return resp.StatusCode, body, resp.Header, nil
}

func doHubJSON(
	ctx context.Context,
	httpClient *http.Client,
	method, fullURL, bearer string,
	extraHeaders map[string]string,
	reqBody any,
	dst any,
) (int, error) {
	status, body, hdr, err := doHubRaw(ctx, httpClient, method, fullURL, bearer, extraHeaders, reqBody)
	if err != nil {
		return status, err
	}
	if status < 200 || status >= 300 {
		return status, parseRemoteHubError(status, body, hdr.Get("Retry-After"))
	}
	if dst != nil && status != http.StatusNoContent && len(bytes.TrimSpace(body)) > 0 {
		if err := json.Unmarshal(body, dst); err != nil {
			return status, fmt.Errorf("解析中枢响应失败: %w", err)
		}
	}
	return status, nil
}

// --- Remote target resolution & authenticated client ---

type remoteTarget struct {
	IsRemote    bool
	ContextName string
	HubURL      string
	HubID       string
	CertFP      string
	DeviceID    string
	DeviceName  string
	AuthMethod  string
	TokenSource string
	AgentToken  string
	Context     *RemoteContext
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func resolveRemoteTargetFromInputs(dbPath, flagHub, flagCtx string) (remoteTarget, error) {
	// Explicit --db ALWAYS selects local SQLite mode.
	if strings.TrimSpace(dbPath) != "" {
		return remoteTarget{IsRemote: false, ContextName: contextLocalName}, nil
	}

	hubOpt := firstNonEmpty(flagHub, os.Getenv("YUNSHU_HUB_URL"))
	ctxOpt := firstNonEmpty(flagCtx, os.Getenv("YUNSHU_CONTEXT"))

	if strings.EqualFold(ctxOpt, contextLocalName) && hubOpt == "" {
		return remoteTarget{IsRemote: false, ContextName: contextLocalName}, nil
	}

	st, _, stErr := loadContextStore()

	var matchedCtx *RemoteContext
	var hubURL string

	switch {
	case ctxOpt != "":
		if stErr != nil {
			return remoteTarget{}, app.WrapError(app.CodeStorageUnavailable, false, stErr.Error(), stErr)
		}
		rc, ok := st.Contexts[ctxOpt]
		if !ok {
			return remoteTarget{}, app.NewError(app.CodeNotFound, false, fmt.Sprintf("找不到远程上下文 %q（请运行 yunshu context list 查看）", ctxOpt))
		}
		cp := rc
		matchedCtx = &cp
		hubURL = cp.HubURL
		if hubOpt != "" {
			norm, err := syncclient.ValidateHubURL(hubOpt)
			if err != nil {
				return remoteTarget{}, app.WrapError(app.CodeInvalidArgument, false, err.Error(), err)
			}
			hubURL = norm
		}
	case hubOpt != "":
		norm, err := syncclient.ValidateHubURL(hubOpt)
		if err != nil {
			return remoteTarget{}, app.WrapError(app.CodeInvalidArgument, false, err.Error(), err)
		}
		hubURL = norm
		if stErr == nil {
			// Reuse matching saved context metadata & custody slot when available.
			if act, ok := st.Contexts[st.Active]; ok && strings.EqualFold(strings.TrimRight(act.HubURL, "/"), hubURL) {
				cp := act
				matchedCtx = &cp
			} else {
				for _, name := range sortedContextNames(st.Contexts) {
					rc := st.Contexts[name]
					if strings.EqualFold(strings.TrimRight(rc.HubURL, "/"), hubURL) {
						cp := rc
						matchedCtx = &cp
						break
					}
				}
			}
		}
	default:
		if stErr != nil {
			// If contexts.json cannot be read when no remote flags were requested, stay local.
			return remoteTarget{IsRemote: false, ContextName: contextLocalName}, nil
		}
		active := strings.TrimSpace(st.Active)
		if active == "" || strings.EqualFold(active, contextLocalName) {
			return remoteTarget{IsRemote: false, ContextName: contextLocalName}, nil
		}
		rc, ok := st.Contexts[active]
		if !ok {
			return remoteTarget{IsRemote: false, ContextName: contextLocalName}, nil
		}
		cp := rc
		matchedCtx = &cp
		hubURL = cp.HubURL
	}

	target := remoteTarget{
		IsRemote:    true,
		HubURL:      hubURL,
		TokenSource: tokenSourceNone,
		Context:     matchedCtx,
	}
	if matchedCtx != nil {
		target.ContextName = matchedCtx.Name
		target.HubID = matchedCtx.HubID
		target.CertFP = matchedCtx.CertFP
		target.DeviceID = matchedCtx.DeviceID
		target.DeviceName = matchedCtx.DeviceName
		target.AuthMethod = matchedCtx.AuthMethod
	}

	envToken := firstNonEmpty(os.Getenv("YUNSHU_CLI_TOKEN"), os.Getenv("YUNSHU_AGENT_KEY"))
	if envToken != "" {
		target.TokenSource = tokenSourceAgentKey
		target.AgentToken = envToken
	} else if matchedCtx != nil {
		target.TokenSource = tokenSourceSession
	}
	return target, nil
}

func (r *completeRunner) resolveRemoteTarget() (remoteTarget, error) {
	return resolveRemoteTargetFromInputs(r.dbPath, r.remoteHub, r.remoteCtx)
}

type remoteClient struct {
	hubURL     string
	certFP     string
	ctxMeta    *RemoteContext
	custody    syncclient.TokenCustody
	httpClient *http.Client
	tokens     remoteSessionTokens
	agentToken string
	useAgent   bool
}

func newRemoteClientWithConfig(
	target remoteTarget,
	proxyCfg netproxy.ProxyConfig,
	preferSession bool,
	explicitBearer string,
	explicitCertFP string,
) (*remoteClient, error) {
	certFP := firstNonEmpty(explicitCertFP, target.CertFP)
	httpClient, err := syncclient.NewHTTPClient(proxyCfg, certFP, remoteHTTPTimeout)
	if err != nil {
		return nil, app.WrapError(app.CodeInvalidArgument, false, err.Error(), err)
	}
	custody := remoteCustodyFactory()
	rc := &remoteClient{
		hubURL:     strings.TrimRight(target.HubURL, "/"),
		certFP:     certFP,
		ctxMeta:    target.Context,
		custody:    custody,
		httpClient: httpClient,
	}
	if strings.TrimSpace(explicitBearer) != "" {
		rc.agentToken = strings.TrimSpace(explicitBearer)
		rc.useAgent = true
		return rc, nil
	}
	var sessTok remoteSessionTokens
	var hasSession bool
	if target.Context != nil {
		if loaded, lerr := loadRemoteSessionTokens(custody, *target.Context); lerr == nil && (loaded.AccessToken != "" || loaded.RefreshToken != "") {
			sessTok = loaded
			hasSession = true
		}
	}
	if preferSession && hasSession {
		rc.tokens = sessTok
		rc.useAgent = false
		return rc, nil
	}
	if target.AgentToken != "" {
		rc.agentToken = target.AgentToken
		rc.useAgent = true
		return rc, nil
	}
	if hasSession {
		rc.tokens = sessTok
		rc.useAgent = false
	}
	return rc, nil
}

func (r *completeRunner) newRemoteClientFromTarget(target remoteTarget) (*remoteClient, error) {
	return newRemoteClientWithConfig(target, r.loadProxyConfig(), false, "", "")
}

func (r *completeRunner) newOwnerRemoteClientFromTarget(target remoteTarget) (*remoteClient, error) {
	return newRemoteClientWithConfig(target, r.loadProxyConfig(), true, "", "")
}

func (r *completeRunner) newRemoteClientForContext(ctxMeta *RemoteContext, allowEnvAgent bool) (*remoteClient, error) {
	t := remoteTarget{
		IsRemote:    true,
		ContextName: ctxMeta.Name,
		HubURL:      ctxMeta.HubURL,
		HubID:       ctxMeta.HubID,
		CertFP:      ctxMeta.CertFP,
		DeviceID:    ctxMeta.DeviceID,
		DeviceName:  ctxMeta.DeviceName,
		AuthMethod:  ctxMeta.AuthMethod,
		Context:     ctxMeta,
	}
	if allowEnvAgent {
		t.AgentToken = firstNonEmpty(os.Getenv("YUNSHU_CLI_TOKEN"), os.Getenv("YUNSHU_AGENT_KEY"))
	}
	return newRemoteClientWithConfig(t, r.loadProxyConfig(), !allowEnvAgent, "", "")
}

func (c *remoteClient) bearerToken() string {
	if c.useAgent {
		return strings.TrimSpace(c.agentToken)
	}
	return strings.TrimSpace(c.tokens.AccessToken)
}

func (c *remoteClient) refreshSession(ctx context.Context) error {
	if c.useAgent || strings.TrimSpace(c.tokens.RefreshToken) == "" {
		return errors.New("无可用的 refresh_token")
	}
	var refreshed synchub.PairResponse
	_, err := doHubJSON(ctx, c.httpClient, http.MethodPost, c.hubURL+"/v1/vault/refresh", "", nil, synchub.RefreshRequest{
		RefreshToken: strings.TrimSpace(c.tokens.RefreshToken),
	}, &refreshed)
	if err != nil {
		return err
	}
	if strings.TrimSpace(refreshed.AccessToken) == "" {
		return errors.New("中枢刷新会话未返回新 access_token")
	}
	c.tokens.AccessToken = refreshed.AccessToken
	if refreshed.AccessExpiresAt != "" {
		c.tokens.AccessExpiresAt = refreshed.AccessExpiresAt
	}
	if refreshed.RefreshToken != "" {
		c.tokens.RefreshToken = refreshed.RefreshToken
	}
	if refreshed.RefreshExpiresAt != "" {
		c.tokens.RefreshExpiresAt = refreshed.RefreshExpiresAt
	}
	if refreshed.SessionID != "" {
		c.tokens.SessionID = refreshed.SessionID
	}
	if c.ctxMeta != nil && c.custody != nil {
		_ = saveRemoteSessionTokens(c.custody, *c.ctxMeta, c.tokens)
	}
	return nil
}

func (c *remoteClient) doAuthedRaw(
	ctx context.Context,
	method, path string,
	extraHeaders map[string]string,
	reqBody any,
) (int, []byte, http.Header, error) {
	fullURL := c.hubURL + path
	if !c.useAgent && c.bearerToken() == "" && strings.TrimSpace(c.tokens.RefreshToken) != "" {
		_ = c.refreshSession(ctx)
	}
	status, body, hdr, err := doHubRaw(ctx, c.httpClient, method, fullURL, c.bearerToken(), extraHeaders, reqBody)
	if err != nil {
		return status, body, hdr, err
	}
	if status == http.StatusUnauthorized && !c.useAgent && strings.TrimSpace(c.tokens.RefreshToken) != "" {
		// Automatically refresh rotated device session once on 401 and replay the call.
		if rerr := c.refreshSession(ctx); rerr == nil {
			return doHubRaw(ctx, c.httpClient, method, fullURL, c.bearerToken(), extraHeaders, reqBody)
		} else {
			return http.StatusUnauthorized, body, hdr, rerr
		}
	}
	return status, body, hdr, nil
}

func (c *remoteClient) doAuthedJSON(ctx context.Context, method, path string, reqBody any, dst any) (int, error) {
	status, body, hdr, err := c.doAuthedRaw(ctx, method, path, nil, reqBody)
	if err != nil {
		return status, err
	}
	if status < 200 || status >= 300 {
		return status, parseRemoteHubError(status, body, hdr.Get("Retry-After"))
	}
	if dst != nil && status != http.StatusNoContent && len(bytes.TrimSpace(body)) > 0 {
		if err := json.Unmarshal(body, dst); err != nil {
			return status, fmt.Errorf("解析中枢 JSON 响应失败: %w", err)
		}
	}
	return status, nil
}

// --- Remote CLI Execution (/v1/cli/exec + C-Level Approval Wait) ---

func isRemoteDomainCommand(remaining []string) bool {
	if len(remaining) == 0 {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(remaining[0])) {
	case "today",
		"ledger",
		"subscription",
		"anomaly",
		"report",
		"balance",
		"budget",
		"goals",
		"shock",
		"tasks",
		"fx",
		"audit",
		"account",
		"invest",
		"tags",
		"amortization",
		"investment",
		"annual":
		return true
	default:
		return false
	}
}

type cliExecRequest struct {
	Tool          string         `json:"tool,omitempty"`
	Command       string         `json:"command"`
	Arguments     map[string]any `json:"arguments,omitempty"`
	Args          []string       `json:"args,omitempty"`
	AsyncApproval bool           `json:"async_approval,omitempty"`
}

type approvalPendingInfo struct {
	ApprovalID       string `json:"approval_id"`
	State            string `json:"state"`
	Action           string `json:"action"`
	ToolName         string `json:"tool_name"`
	TargetID         string `json:"target_id"`
	ExpectedRevision int    `json:"expected_revision"`
	ExpiresAt        string `json:"expires_at"`
	PollURL          string `json:"poll_url"`
	SummaryHash      string `json:"summary_hash"`
	Instructions     string `json:"instructions"`
}

type remoteApprovalVoucher struct {
	ApprovalID       string         `json:"approval_id"`
	AgentKeyID       string         `json:"agent_key_id,omitempty"`
	AgentName        string         `json:"agent_name,omitempty"`
	Action           string         `json:"action"`
	TargetID         string         `json:"target_id,omitempty"`
	ExpectedRevision int            `json:"expected_revision,omitempty"`
	Summary          map[string]any `json:"summary,omitempty"`
	SummaryHash      string         `json:"summary_hash,omitempty"`
	State            string         `json:"state"`
	ClientIP         string         `json:"client_ip,omitempty"`
	NetworkZone      string         `json:"network_zone,omitempty"`
	CreatedAt        string         `json:"created_at,omitempty"`
	ExpiresAt        string         `json:"expires_at,omitempty"`
	DecidedAt        string         `json:"decided_at,omitempty"`
	DecidedByDevice  string         `json:"decided_by_device_id,omitempty"`
	AuditID          string         `json:"audit_id,omitempty"`
	Receipt          map[string]any `json:"receipt,omitempty"`
	Error            string         `json:"error,omitempty"`
}

func stripRemoteWaitFlags(args []string) (cleaned []string, wait bool, waitTimeout time.Duration, err error) {
	cleaned = make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		a := args[i]
		k, v, hasEq := strings.Cut(a, "=")
		switch k {
		case "--wait":
			if !hasEq {
				wait = true
			} else if b, berr := strconv.ParseBool(v); berr == nil {
				wait = b
			} else if d, derr := time.ParseDuration(v); derr == nil && d > 0 {
				wait = true
				waitTimeout = d
			} else {
				return nil, false, 0, fmt.Errorf("无效的 --wait 参数 %q", v)
			}
		case "--wait-timeout":
			if !hasEq {
				if i+1 >= len(args) {
					return nil, false, 0, errors.New("--wait-timeout 缺少参数")
				}
				i++
				v = args[i]
			}
			d, derr := time.ParseDuration(v)
			if derr != nil || d <= 0 {
				return nil, false, 0, fmt.Errorf("无效的 --wait-timeout 持续时间 %q", v)
			}
			waitTimeout = d
			wait = true
		default:
			cleaned = append(cleaned, a)
		}
	}
	return cleaned, wait, waitTimeout, nil
}

// buildCLIExecRequest maps a CLI domain invocation into the canonical /v1/cli/exec request body,
// populating both structured MCP tool/arguments and command/args for server-side AllowedCommands checks.
func buildCLIExecRequest(remaining []string, now time.Time) (cliExecRequest, error) {
	if len(remaining) == 0 {
		return cliExecRequest{}, errors.New("缺少远程执行命令")
	}
	group := strings.ToLower(strings.TrimSpace(remaining[0]))
	sub := ""
	rest := remaining[1:]
	if len(remaining) > 1 && !strings.HasPrefix(remaining[1], "-") {
		sub = strings.ToLower(strings.TrimSpace(remaining[1]))
		rest = remaining[2:]
	}

	command := group
	if sub != "" {
		command = group + " " + sub
	}
	flags, pos := parseLooseCLIFlags(rest)

	req := cliExecRequest{
		Command:   command,
		Args:      rest,
		Arguments: map[string]any{},
	}

	setStr := func(dstKey string, flagKeys ...string) {
		for _, fk := range flagKeys {
			if v, ok := flags[fk]; ok && strings.TrimSpace(v) != "" {
				req.Arguments[dstKey] = strings.TrimSpace(v)
				return
			}
		}
	}
	setInt := func(dstKey string, flagKeys ...string) {
		for _, fk := range flagKeys {
			if v, ok := flags[fk]; ok && strings.TrimSpace(v) != "" {
				if n, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64); err == nil {
					req.Arguments[dstKey] = n
					return
				}
			}
		}
	}
	setBool := func(dstKey string, flagKeys ...string) {
		for _, fk := range flagKeys {
			if v, ok := flags[fk]; ok {
				if b, err := strconv.ParseBool(v); err == nil {
					req.Arguments[dstKey] = b
					return
				}
			}
		}
	}

	switch group {
	case "today":
		req.Command = "today"
		req.Tool = "yunshu.reports.generate"
		req.Arguments["report"] = "daily_check"
		req.Arguments["period"] = now.In(model.Shanghai).Format("2006-01-02")
		req.Arguments["format"] = "json"
	case "ledger":
		switch sub {
		case "list", "":
			req.Command = "ledger list"
			req.Tool = "yunshu.ledger.query"
			setStr("status", "status")
			setStr("account_id", "account-id", "account")
			setStr("category_id", "category-id", "category")
			setStr("merchant", "merchant")
			setStr("from", "from")
			setStr("to", "to")
			setStr("cursor", "cursor")
			setInt("page_size", "page-size", "limit")
		case "add", "draft":
			req.Command = "ledger " + sub
			req.Tool = "yunshu.ledger.draft"
			setStr("direction", "direction")
			if _, ok := req.Arguments["direction"]; !ok {
				req.Arguments["direction"] = "expense"
			}
			setStr("currency", "currency")
			if _, ok := req.Arguments["currency"]; !ok {
				req.Arguments["currency"] = "CNY"
			}
			setStr("merchant", "merchant")
			setStr("note", "note")
			setStr("account_id", "account-id", "account")
			setStr("category_id", "category-id", "category")
			setStr("occurred_at", "occurred-at", "date")
			setStr("idempotency_key", "idempotency-key")
			if _, ok := req.Arguments["idempotency_key"]; !ok {
				req.Arguments["idempotency_key"] = cli.NewIdempotencyKey("remote-ledger-draft", now)
			}
			if rawMinor, ok := flags["amount-minor"]; ok {
				if n, err := strconv.ParseInt(strings.TrimSpace(rawMinor), 10, 64); err == nil {
					req.Arguments["amount_minor"] = n
				}
			} else if rawYuan, ok := flags["amount"]; ok {
				if minor, err := cli.ParseYuanToMinor(rawYuan); err == nil {
					req.Arguments["amount_minor"] = minor
				}
			}
		case "confirm":
			req.Command = "ledger confirm"
			req.Tool = "yunshu.ledger.confirm"
			if len(pos) > 0 {
				req.Arguments["entry_id"] = pos[0]
			}
			setStr("entry_id", "entry-id", "id")
			setInt("expected_revision", "revision", "expected-revision")
			if _, ok := req.Arguments["expected_revision"]; !ok {
				req.Arguments["expected_revision"] = 1
			}
			setStr("confirmation_token", "confirm", "confirmation-token")
			setStr("reason", "reason")
			if _, hasTok := req.Arguments["confirmation_token"]; !hasTok {
				req.AsyncApproval = true
			}
		case "reverse", "void":
			req.Command = "ledger " + sub
			req.Tool = "yunshu.ledger.reverse"
			if len(pos) > 0 {
				req.Arguments["entry_id"] = pos[0]
			}
			setStr("entry_id", "entry-id", "id")
			setInt("expected_revision", "revision", "expected-revision")
			if _, ok := req.Arguments["expected_revision"]; !ok {
				req.Arguments["expected_revision"] = 1
			}
			setStr("confirmation_token", "confirm", "confirmation-token")
			setStr("reason", "reason")
			setStr("idempotency_key", "idempotency-key")
			if _, hasTok := req.Arguments["confirmation_token"]; !hasTok {
				req.AsyncApproval = true
			}
		}
	case "subscription":
		switch sub {
		case "list", "inspect":
			req.Tool = "yunshu.subscriptions.list"
			setStr("status", "status")
			setStr("renews_before", "renews-before")
			setStr("merchant", "merchant")
			setInt("page_size", "page-size")
		case "change":
			req.Tool = "yunshu.subscriptions.draft_change"
			if len(pos) > 0 {
				req.Arguments["subscription_id"] = pos[0]
			}
			setStr("operation", "operation")
			setStr("effective_at", "effective-at")
			setStr("reason", "reason")
			setStr("plan_name", "plan-name")
			setStr("billing_period", "billing-period")
			setStr("idempotency_key", "idempotency-key")
		case "confirm-change":
			req.Tool = "yunshu.subscriptions.confirm_change"
			if len(pos) > 0 {
				req.Arguments["draft_id"] = pos[0]
			}
			setStr("confirmation_token", "confirm")
			setInt("expected_revision", "revision")
			if _, hasTok := req.Arguments["confirmation_token"]; !hasTok {
				req.AsyncApproval = true
			}
		}
	case "anomaly":
		switch sub {
		case "list", "show":
			req.Tool = "yunshu.anomalies.list"
			setStr("status", "status")
			setStr("severity", "severity")
			setStr("kind", "kind")
			setStr("since", "since")
			setInt("page_size", "page-size")
		case "triage":
			req.Tool = "yunshu.anomalies.triage_draft"
			if len(pos) > 0 {
				req.Arguments["anomaly_id"] = pos[0]
			}
			setStr("disposition", "disposition")
			setStr("note", "note")
			setStr("idempotency_key", "idempotency-key")
		case "confirm":
			req.Tool = "yunshu.anomalies.confirm_triage"
			if len(pos) > 0 {
				req.Arguments["draft_id"] = pos[0]
			}
			setStr("confirmation_token", "confirm")
			setInt("expected_revision", "revision")
			if _, hasTok := req.Arguments["confirmation_token"]; !hasTok {
				req.AsyncApproval = true
			}
		}
	case "report":
		req.Tool = "yunshu.reports.generate"
		reportMap := map[string]string{
			"daily-check":    "daily_check",
			"monthly-review": "monthly_review",
			"subscriptions":  "subscription",
			"anomalies":      "anomaly",
		}
		if rt, ok := reportMap[sub]; ok {
			req.Arguments["report"] = rt
		} else if sub != "" {
			req.Arguments["report"] = sub
		}
		setStr("period", "period")
		setStr("format", "format")
		setStr("reporting_currency", "reporting-currency")
	case "balance":
		req.Tool = "yunshu.balance.snapshot"
		setStr("as_of", "as-of")
	case "budget":
		switch sub {
		case "list":
			req.Tool = "yunshu.budget.list"
		case "status":
			req.Tool = "yunshu.budget.status"
			setStr("month", "month")
		case "set":
			req.Tool = "yunshu.budget.set"
			setStr("scope", "scope")
			setStr("category_id", "category")
			setStr("month", "month")
			setInt("limit_minor", "limit-minor")
			setInt("warn_pct", "warn-pct")
		case "copy":
			req.Tool = "yunshu.budget.copy"
			setStr("from_month", "from")
			setStr("to_month", "to")
			setBool("overwrite", "overwrite")
		}
	case "annual":
		req.Tool = "yunshu.annual.review"
		setInt("year", "year")
		setStr("format", "format")
	case "goals":
		switch sub {
		case "list":
			req.Tool = "yunshu.goals.list"
			setStr("status", "status")
		case "simulate":
			req.Tool = "yunshu.goals.simulate"
			if len(pos) > 0 {
				req.Arguments["goal_id"] = pos[0]
			}
			setInt("pace_minor", "pace-minor")
		case "coordinate":
			req.Tool = "yunshu.goals.coordinate"
			setInt("income_minor", "income-minor")
			setInt("outflow_minor", "outflow-minor")
		}
	case "shock":
		req.Tool = "yunshu.shock.preview"
		setInt("income_stop_months", "income-stop-months")
		setInt("one_off_minor", "one-off-minor")
		setInt("fixed_cost_pct", "fixed-cost-pct")
	case "tasks":
		switch sub {
		case "list":
			req.Tool = "yunshu.tasks.list"
			setStr("status", "status")
		case "create":
			req.Tool = "yunshu.tasks.create"
			setStr("title", "title")
			setStr("due_date", "due-date")
			setStr("note", "note")
		case "update":
			req.Tool = "yunshu.tasks.update"
			if len(pos) > 0 {
				req.Arguments["task_id"] = pos[0]
			}
			setStr("title", "title")
			setStr("status", "status")
		case "archive":
			req.Tool = "yunshu.tasks.archive"
			if len(pos) > 0 {
				req.Arguments["task_id"] = pos[0]
			}
		case "clear-completed":
			req.Tool = "yunshu.tasks.clear_completed"
		}
	case "fx":
		switch sub {
		case "list":
			req.Tool = "yunshu.fx.list"
			setStr("base_currency", "base")
			setStr("quote_currency", "quote")
		case "record":
			req.Tool = "yunshu.fx.draft_snapshot"
			setStr("base_currency", "base")
			setStr("quote_currency", "quote")
			setInt("rate_num", "rate-num")
			setInt("rate_den", "rate-den")
			setStr("rate_ref", "rate-ref")
			setStr("rate_timestamp", "rate-timestamp")
			setInt("stale_after_seconds", "stale-after")
			setStr("idempotency_key", "idempotency-key")
		}
	case "audit":
		req.Tool = "yunshu.audit.query"
		setStr("actor", "actor")
		setStr("action", "action")
		setStr("resource_id", "resource-id")
		setInt("page_size", "page-size")
	case "account":
		switch sub {
		case "balances":
			req.Tool = "yunshu.accounts.balances"
			setStr("as_of", "as-of")
		case "reconcile":
			req.Tool = "yunshu.accounts.reconcile"
			setStr("account_id", "account-id")
			setInt("actual_balance_minor", "actual-balance-minor")
			setStr("as_of_date", "as-of-date")
			setStr("mode", "mode")
			setStr("confirmation_token", "confirm")
			if _, hasTok := req.Arguments["confirmation_token"]; !hasTok {
				req.AsyncApproval = true
			}
		case "transfer":
			req.Tool = "yunshu.accounts.transfer"
			setStr("from_account_id", "from-account-id")
			setStr("to_account_id", "to-account-id")
			setInt("amount_minor", "amount-minor")
			setInt("fee_minor", "fee-minor")
			setStr("currency", "currency")
			setStr("business_date", "business-date")
			setStr("confirmation_token", "confirm")
			if _, hasTok := req.Arguments["confirmation_token"]; !hasTok {
				req.AsyncApproval = true
			}
		}
	case "invest", "investment":
		switch sub {
		case "portfolio":
			req.Tool = "yunshu.investments.portfolio"
			setStr("as_of", "as-of")
		case "positions":
			req.Tool = "yunshu.investments.positions"
			setStr("as_of", "as-of")
			setStr("symbol", "symbol")
			setBool("include_lots", "include-lots")
		case "trade":
			req.Tool = "yunshu.investments.trade"
			setStr("instrument_id", "instrument-id")
			setStr("trade_type", "trade-type")
			setStr("trade_date", "trade-date")
			setStr("quantity_decimal", "quantity-decimal")
			setStr("currency", "currency")
			setInt("amount_minor", "amount-minor")
			setInt("fee_minor", "fee-minor")
			setStr("confirmation_token", "confirm")
			if _, hasTok := req.Arguments["confirmation_token"]; !hasTok {
				req.AsyncApproval = true
			}
		}
	case "amortization":
		if sub == "preview" {
			req.Tool = "yunshu.amortization.preview"
			if len(pos) > 0 {
				req.Arguments["source_entry_id"] = pos[0]
			}
			setStr("start_date", "from")
			setStr("end_date", "to")
			setStr("method", "method")
			setStr("currency", "currency")
		}
	case "tags":
		// Forwarded via command/args + arguments for server-side CLI dispatch.
		setBool("include_archived", "include-archived")
		setStr("name", "name")
		setStr("color_token", "color-token")
	}

	return req, nil
}

func parseLooseCLIFlags(args []string) (map[string]string, []string) {
	flags := map[string]string{}
	var pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if !strings.HasPrefix(a, "-") || a == "-" {
			pos = append(pos, a)
			continue
		}
		trimmed := strings.TrimLeft(a, "-")
		if k, v, hasEq := strings.Cut(trimmed, "="); hasEq {
			flags[k] = v
			continue
		}
		if i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
			flags[trimmed] = args[i+1]
			i++
		} else {
			flags[trimmed] = "true"
		}
	}
	return flags, pos
}

func extractApprovalPending(status int, body []byte) (*approvalPendingInfo, bool) {
	var raw map[string]any
	if err := json.Unmarshal(body, &raw); err != nil || raw == nil {
		return nil, false
	}
	isPending := status == http.StatusAccepted
	if st, ok := raw["state"].(string); ok && strings.EqualFold(strings.TrimSpace(st), "awaiting_approval") {
		isPending = true
	}
	if code, ok := raw["code"].(string); ok && strings.TrimSpace(code) == synchub.CodeApprovalPending {
		isPending = true
	}
	if errObj, ok := raw["error"].(map[string]any); ok {
		if c, ok := errObj["code"].(string); ok && strings.TrimSpace(c) == synchub.CodeApprovalPending {
			isPending = true
		}
	}
	if !isPending {
		return nil, false
	}

	info := &approvalPendingInfo{State: "awaiting_approval"}
	fillFromMap := func(m map[string]any) {
		if m == nil {
			return
		}
		if v, ok := m["approval_id"].(string); ok && info.ApprovalID == "" {
			info.ApprovalID = strings.TrimSpace(v)
		}
		if v, ok := m["state"].(string); ok && strings.TrimSpace(v) != "" {
			info.State = strings.TrimSpace(v)
		}
		if v, ok := m["action"].(string); ok && info.Action == "" {
			info.Action = strings.TrimSpace(v)
		}
		if v, ok := m["tool_name"].(string); ok && info.ToolName == "" {
			info.ToolName = strings.TrimSpace(v)
		}
		if v, ok := m["target_id"].(string); ok && info.TargetID == "" {
			info.TargetID = strings.TrimSpace(v)
		}
		if v, ok := m["expected_revision"].(float64); ok && info.ExpectedRevision == 0 {
			info.ExpectedRevision = int(v)
		}
		if v, ok := m["expires_at"].(string); ok && info.ExpiresAt == "" {
			info.ExpiresAt = strings.TrimSpace(v)
		}
		if v, ok := m["poll_url"].(string); ok && info.PollURL == "" {
			info.PollURL = strings.TrimSpace(v)
		}
		if v, ok := m["summary_hash"].(string); ok && info.SummaryHash == "" {
			info.SummaryHash = strings.TrimSpace(v)
		}
		if v, ok := m["instructions"].(string); ok && info.Instructions == "" {
			info.Instructions = strings.TrimSpace(v)
		}
	}
	if dataMap, ok := raw["data"].(map[string]any); ok {
		fillFromMap(dataMap)
	}
	fillFromMap(raw)
	if errObj, ok := raw["error"].(map[string]any); ok {
		if details, ok := errObj["details"].(map[string]any); ok {
			fillFromMap(details)
		}
		if info.Instructions == "" {
			if msg, ok := errObj["message"].(string); ok {
				info.Instructions = strings.TrimSpace(msg)
			}
		}
	}
	if info.ApprovalID == "" {
		return nil, false
	}
	return info, true
}

func (r *completeRunner) execRemoteDomainCommand(ctx context.Context, target remoteTarget, remaining []string) int {
	cleaned, waitApproval, waitTimeout, err := stripRemoteWaitFlags(remaining)
	if err != nil {
		return r.invalid(err.Error())
	}
	if len(cleaned) == 0 {
		return r.invalid("缺少远程执行命令")
	}

	client, err := r.newRemoteClientFromTarget(target)
	if err != nil {
		return r.fail(err)
	}
	if client.bearerToken() == "" && strings.TrimSpace(client.tokens.RefreshToken) == "" {
		return r.fail(app.NewError(app.CodeAuthInvalidToken, false,
			fmt.Sprintf("远程上下文 %s 缺少认证凭据，请先运行 `yunshu login --hub %s` 或设置 YUNSHU_CLI_TOKEN",
				emptyDashCLI(target.ContextName), target.HubURL)))
	}

	execReq, err := buildCLIExecRequest(cleaned, r.now())
	if err != nil {
		return r.invalid(err.Error())
	}

	status, body, hdr, err := client.doAuthedRaw(ctx, http.MethodPost, "/v1/cli/exec", nil, execReq)
	if err != nil {
		return r.fail(mapHubErrorToAppError(err))
	}

	if pending, ok := extractApprovalPending(status, body); ok {
		return r.handleRemoteApprovalPending(ctx, client, pending, body, waitApproval, waitTimeout)
	}

	if status < 200 || status >= 300 {
		return r.fail(mapHubErrorToAppError(parseRemoteHubError(status, body, hdr.Get("Retry-After"))))
	}

	if r.json {
		trimmed := bytes.TrimSpace(body)
		if len(trimmed) > 0 {
			_, _ = r.stdout.Write(trimmed)
			_, _ = r.stdout.Write([]byte("\n"))
			return cli.ExitOK
		}
		return r.emit(map[string]any{"ok": true}, "remote.exec")
	}

	var env struct {
		State    string          `json:"state"`
		Data     json.RawMessage `json:"data"`
		Warnings []string        `json:"warnings"`
	}
	if err := json.Unmarshal(body, &env); err == nil && len(bytes.TrimSpace(env.Data)) > 0 {
		var pretty bytes.Buffer
		if err := json.Indent(&pretty, env.Data, "", "  "); err == nil {
			_, _ = r.stdout.Write(pretty.Bytes())
			_, _ = r.stdout.Write([]byte("\n"))
		} else {
			_, _ = r.stdout.Write(env.Data)
			_, _ = r.stdout.Write([]byte("\n"))
		}
		for _, w := range env.Warnings {
			fmt.Fprintf(r.stderr, "警告: %s\n", w)
		}
		return cli.ExitOK
	}
	_, _ = r.stdout.Write(bytes.TrimSpace(body))
	_, _ = r.stdout.Write([]byte("\n"))
	return cli.ExitOK
}

func (r *completeRunner) handleRemoteApprovalPending(
	ctx context.Context,
	client *remoteClient,
	pending *approvalPendingInfo,
	rawBody []byte,
	waitApproval bool,
	waitTimeout time.Duration,
) int {
	if !waitApproval {
		if r.json {
			trimmed := bytes.TrimSpace(rawBody)
			if len(trimmed) > 0 && json.Valid(trimmed) {
				_, _ = r.stdout.Write(trimmed)
				_, _ = r.stdout.Write([]byte("\n"))
				return cli.ExitOK
			}
			return r.emit(pending, "remote.approval_pending", pending.ApprovalID)
		}
		fmt.Fprintf(r.stdout, "该 C 级操作已进入主人异步审批队列（%s）\n  审批单 ID: %s\n  操作动作: %s\n  目标对象: %s\n  有效期至: %s\n",
			synchub.CodeApprovalPending,
			pending.ApprovalID,
			emptyDashCLI(pending.Action),
			emptyDashCLI(pending.TargetID),
			emptyDashCLI(pending.ExpiresAt),
		)
		if pending.Instructions != "" {
			fmt.Fprintf(r.stdout, "  说明: %s\n", pending.Instructions)
		}
		fmt.Fprintf(r.stdout, "请在已信任设备上核对并落印批准（或运行 `yunshu agent approvals approve %s`），也可追加 `--wait` 等待最终执行回执。\n", pending.ApprovalID)
		return cli.ExitOK
	}

	fmt.Fprintf(r.stderr, "等待远程审批单 %s 落印结果...\n", pending.ApprovalID)

	var deadline time.Time
	if waitTimeout > 0 {
		deadline = time.Now().Add(waitTimeout)
	} else if pending.ExpiresAt != "" {
		if parsed, perr := time.Parse(time.RFC3339, pending.ExpiresAt); perr == nil {
			deadline = parsed.Add(5 * time.Second)
		}
	}
	if deadline.IsZero() {
		deadline = time.Now().Add(15 * time.Minute)
	}

	pollPath := "/v1/approvals/" + url.PathEscape(pending.ApprovalID)
	if strings.HasPrefix(pending.PollURL, "/v1/approvals/") {
		pollPath = pending.PollURL
	}
	sep := "?"
	if strings.Contains(pollPath, "?") {
		sep = "&"
	}
	if remoteApprovalPollWaitSeconds > 0 && !strings.Contains(pollPath, "wait=") {
		pollPath = fmt.Sprintf("%s%swait=%ds", pollPath, sep, remoteApprovalPollWaitSeconds)
	}

	for {
		if err := ctx.Err(); err != nil {
			return r.fail(app.WrapError(app.CodeInvalidArgument, false, "等待审批已取消", err))
		}
		if time.Now().After(deadline) {
			return r.fail(app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("等待审批单 %s 超时（%s）", pending.ApprovalID, synchub.CodeApprovalRejected)))
		}

		var voucher remoteApprovalVoucher
		_, err := client.doAuthedJSON(ctx, http.MethodGet, pollPath, nil, &voucher)
		if err != nil {
			var he *remoteHubError
			if errors.As(err, &he) && !he.Retryable {
				return r.fail(mapHubErrorToAppError(err))
			}
			if serr := sleepWithContext(ctx, remoteApprovalPollInterval); serr != nil {
				return r.fail(app.WrapError(app.CodeInvalidArgument, false, "等待审批已取消", serr))
			}
			continue
		}

		switch strings.ToLower(strings.TrimSpace(voucher.State)) {
		case "executed":
			return r.emitOrPrint(voucher, "remote.approval_executed", func() {
				fmt.Fprintf(r.stdout, "审批单 %s 已批准并执行完成\n  状态: %s\n  审计 ID: %s\n  决策时间: %s\n",
					voucher.ApprovalID, voucher.State, emptyDashCLI(voucher.AuditID), emptyDashCLI(voucher.DecidedAt))
				if len(voucher.Receipt) > 0 {
					if raw, merr := json.MarshalIndent(voucher.Receipt, "  ", "  "); merr == nil {
						fmt.Fprintf(r.stdout, "  回执:\n  %s\n", string(raw))
					}
				}
			}, voucher.ApprovalID, voucher.AuditID)
		case "rejected":
			msg := fmt.Sprintf("审批单 %s 已被驳回（%s）", voucher.ApprovalID, synchub.CodeApprovalRejected)
			if voucher.Error != "" {
				msg += ": " + voucher.Error
			}
			return r.fail(app.NewError(app.CodePermissionDenied, false, msg))
		case "expired":
			return r.fail(app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("审批单 %s 已过期（%s）", voucher.ApprovalID, synchub.CodeApprovalRejected)))
		case "failed":
			msg := fmt.Sprintf("审批单 %s 已批准但执行失败", voucher.ApprovalID)
			if voucher.Error != "" {
				msg += ": " + voucher.Error
			}
			return r.fail(app.NewError(app.CodeStorageUnavailable, false, msg))
		}

		if serr := sleepWithContext(ctx, remoteApprovalPollInterval); serr != nil {
			return r.fail(app.WrapError(app.CodeInvalidArgument, false, "等待审批已取消", serr))
		}
	}
}

// callRemoteAgentAuthRPC invokes POST /api/rpc/AgentAuth/<method> over an authenticated Owner remote session.
func callRemoteAgentAuthRPC(
	ctx context.Context,
	hubFlag, ctxFlag, method string,
	args []any,
	dst any,
) error {
	target, err := resolveRemoteTargetFromInputs("", hubFlag, ctxFlag)
	if err != nil {
		return err
	}
	if !target.IsRemote {
		return app.NewError(app.CodeInvalidArgument, false, "未指定远程中枢（请提供 --hub 或登录远程上下文）")
	}
	client, err := newRemoteClientWithConfig(target, netproxy.DefaultConfig(), true, "", "")
	if err != nil {
		return err
	}
	if client.bearerToken() == "" && strings.TrimSpace(client.tokens.RefreshToken) == "" {
		return app.NewError(app.CodeAuthInvalidToken, false,
			fmt.Sprintf("远程管理 Agent 密钥需要已登录的主人会话，请先运行 `yunshu login --hub %s`", target.HubURL))
	}
	if args == nil {
		args = []any{}
	}
	var wrapper struct {
		Result json.RawMessage `json:"result"`
	}
	if _, err := client.doAuthedJSON(ctx, http.MethodPost, "/api/rpc/AgentAuth/"+method, args, &wrapper); err != nil {
		return mapHubErrorToAppError(err)
	}
	if dst != nil && len(bytes.TrimSpace(wrapper.Result)) > 0 {
		if err := json.Unmarshal(wrapper.Result, dst); err != nil {
			return fmt.Errorf("解析远程 AgentAuth.%s 结果失败: %w", method, err)
		}
	}
	return nil
}
