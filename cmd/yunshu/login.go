package main

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/kdf"
	"yunshu/internal/netproxy"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
)

const (
	contextLocalName     = "local"
	contextFileVersion   = 1
	pairV3HMACPrefix     = "yunshu-pair-v3|"
	csrfHeaderName       = "X-Yunshu-CSRF"
	pollSecretHeaderName = "X-Yunshu-Poll-Secret"
)

// Injectable hooks for deterministic unit testing without touching OS keychains or real TTYs.
var (
	remoteCustodyFactory = func() syncclient.TokenCustody {
		return syncCustodyFactory()
	}
	loginPasswordStdin         io.Reader = os.Stdin
	loginDevicePollInterval              = 2 * time.Second
	loginDevicePollWaitSeconds           = 20
	loginHTTPTimeout                     = 30 * time.Second
)

// RemoteContext stores ONLY non-secret connection metadata for a named remote Yunshu Hub.
// Sensitive session tokens (access_token, refresh_token) are stored exclusively in syncclient.TokenCustody.
type RemoteContext struct {
	Name       string `json:"name"`
	HubURL     string `json:"hub_url"`
	HubID      string `json:"hub_id,omitempty"`
	CertFP     string `json:"cert_fp,omitempty"`
	DeviceID   string `json:"device_id,omitempty"`
	DeviceName string `json:"device_name,omitempty"`
	AuthMethod string `json:"auth_method,omitempty"`
	UpdatedAt  string `json:"updated_at"`
}

// ContextStore is the persisted JSON structure in contexts.json (0600, zero secrets).
type ContextStore struct {
	Version  int                      `json:"version"`
	Active   string                   `json:"active"`
	Contexts map[string]RemoteContext `json:"contexts"`
}

type remoteSessionTokens struct {
	AccessToken      string `json:"access_token"`
	AccessExpiresAt  string `json:"access_expires_at,omitempty"`
	RefreshToken     string `json:"refresh_token"`
	RefreshExpiresAt string `json:"refresh_expires_at,omitempty"`
	SessionID        string `json:"session_id,omitempty"`
}

func contextStorePath() (string, error) {
	if p := strings.TrimSpace(os.Getenv("YUNSHU_CONTEXT_FILE")); p != "" {
		return p, nil
	}
	base, err := os.UserConfigDir()
	if err != nil || strings.TrimSpace(base) == "" {
		return "", fmt.Errorf("无法解析配置目录: %w", err)
	}
	return filepath.Join(base, store.AppName, "contexts.json"), nil
}

func loadContextStore() (ContextStore, string, error) {
	path, err := contextStorePath()
	if err != nil {
		return ContextStore{}, "", err
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return ContextStore{
			Version:  contextFileVersion,
			Active:   contextLocalName,
			Contexts: map[string]RemoteContext{},
		}, path, nil
	}
	if err != nil {
		return ContextStore{}, path, fmt.Errorf("读取上下文配置失败: %w", err)
	}
	var st ContextStore
	if err := json.Unmarshal(raw, &st); err != nil {
		return ContextStore{}, path, fmt.Errorf("解析上下文配置失败: %w", err)
	}
	if st.Version == 0 {
		st.Version = contextFileVersion
	}
	if st.Contexts == nil {
		st.Contexts = map[string]RemoteContext{}
	}
	if strings.TrimSpace(st.Active) == "" {
		st.Active = contextLocalName
	}
	return st, path, nil
}

func saveContextStore(path string, st ContextStore) error {
	if st.Version == 0 {
		st.Version = contextFileVersion
	}
	if st.Contexts == nil {
		st.Contexts = map[string]RemoteContext{}
	}
	if strings.TrimSpace(st.Active) == "" {
		st.Active = contextLocalName
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".contexts-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err := tmp.Chmod(0o600); err == nil {
		_, err = tmp.Write(data)
	}
	if err == nil {
		err = tmp.Sync()
	}
	if cErr := tmp.Close(); err == nil {
		err = cErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

func validateContextName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return "", errors.New("context 名称不能为空")
	}
	if strings.EqualFold(name, contextLocalName) {
		return "", errors.New("不能将远程上下文命名为保留名 \"local\"")
	}
	if strings.ContainsAny(name, "/\\:\r\n\x00 \t") {
		return "", fmt.Errorf("context 名称 %q 包含非法字符", name)
	}
	return name, nil
}

func deriveDefaultContextName(hubURL, hubName string) string {
	if u, err := url.Parse(strings.TrimSpace(hubURL)); err == nil && u.Hostname() != "" {
		cand := sanitizeContextToken(u.Hostname())
		if cand != "" && !strings.EqualFold(cand, contextLocalName) {
			return cand
		}
	}
	if cand := sanitizeContextToken(hubName); cand != "" && !strings.EqualFold(cand, contextLocalName) {
		return cand
	}
	return "default"
}

func sanitizeContextToken(raw string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(raw)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	return strings.Trim(b.String(), "-._")
}

func custodySlotForContext(rc RemoteContext) (profileID, hubID string) {
	namePart := sanitizeContextToken(rc.Name)
	if namePart == "" {
		namePart = "default"
	}
	hubPart := sanitizeContextToken(rc.HubID)
	if hubPart == "" {
		hubPart = namePart
	}
	return "cli-ctx-" + namePart, hubPart
}

func saveRemoteSessionTokens(custody syncclient.TokenCustody, rc RemoteContext, tok remoteSessionTokens) error {
	if custody == nil {
		return errors.New("token custody is not configured")
	}
	profileID, hubID := custodySlotForContext(rc)
	raw, err := json.Marshal(tok)
	if err != nil {
		return err
	}
	defer kdf.ZeroBytes(raw)
	bundle := syncclient.CustodyBundle{
		RefreshToken:  strings.TrimSpace(tok.RefreshToken),
		DataKeyBase64: base64.RawURLEncoding.EncodeToString(raw),
	}
	return custody.Save(profileID, hubID, bundle)
}

func loadRemoteSessionTokens(custody syncclient.TokenCustody, rc RemoteContext) (remoteSessionTokens, error) {
	if custody == nil {
		return remoteSessionTokens{}, syncclient.ErrCustodyUnavailable
	}
	profileID, hubID := custodySlotForContext(rc)
	bundle, err := custody.Load(profileID, hubID)
	if err != nil {
		return remoteSessionTokens{}, err
	}
	var tok remoteSessionTokens
	if strings.TrimSpace(bundle.DataKeyBase64) != "" {
		raw, derr := base64.RawURLEncoding.DecodeString(strings.TrimSpace(bundle.DataKeyBase64))
		if derr == nil {
			defer kdf.ZeroBytes(raw)
			_ = json.Unmarshal(raw, &tok)
		}
	}
	if strings.TrimSpace(tok.RefreshToken) == "" {
		tok.RefreshToken = strings.TrimSpace(bundle.RefreshToken)
	}
	return tok, nil
}

func deleteRemoteSessionTokens(custody syncclient.TokenCustody, rc RemoteContext) error {
	if custody == nil {
		return nil
	}
	profileID, hubID := custodySlotForContext(rc)
	err := custody.Delete(profileID, hubID)
	if errors.Is(err, syncclient.ErrCustodyNotFound) || errors.Is(err, syncclient.ErrCustodyUnavailable) {
		return nil
	}
	return err
}

func defaultCLIDeviceName() string {
	if hn, err := os.Hostname(); err == nil && strings.TrimSpace(hn) != "" {
		return strings.TrimSpace(hn) + " · CLI"
	}
	return "Yunshu CLI"
}

func computePairV3HMAC(authKey []byte, hubID, nonce string) []byte {
	mac := hmac.New(sha256.New, authKey)
	_, _ = mac.Write([]byte(pairV3HMACPrefix + strings.TrimSpace(hubID) + "|" + strings.TrimSpace(nonce)))
	return mac.Sum(nil)
}

func decodeBase64URLFlexible(raw string) ([]byte, error) {
	clean := strings.TrimSpace(raw)
	if clean == "" {
		return nil, errors.New("empty base64url value")
	}
	if b, err := base64.RawURLEncoding.DecodeString(clean); err == nil {
		return b, nil
	}
	return base64.URLEncoding.DecodeString(clean)
}

func readLoginPassword(passwordFile, passwordEnv string, stdin io.Reader, stderr io.Writer) ([]byte, error) {
	if strings.TrimSpace(passwordFile) != "" || strings.TrimSpace(passwordEnv) != "" {
		val, err := readSecretFromFileOrEnv(passwordFile, passwordEnv, "保险库口令")
		if err != nil {
			return nil, err
		}
		return []byte(val), nil
	}
	if stdin == nil {
		stdin = loginPasswordStdin
	}
	if stdin == nil {
		return nil, errors.New("请通过 --password-file、--password-env 或标准输入提供保险库口令")
	}
	if stderr != nil {
		fmt.Fprint(stderr, "请输入保险库口令（零明文派生，不上传原文）: ")
	}
	restoreEcho := disableTerminalEchoIfTTY(stdin)
	defer func() {
		if restoreEcho != nil {
			restoreEcho()
			if stderr != nil {
				fmt.Fprintln(stderr)
			}
		}
	}()
	scanner := bufio.NewScanner(stdin)
	if !scanner.Scan() {
		if err := scanner.Err(); err != nil {
			return nil, fmt.Errorf("读取口令失败: %w", err)
		}
		return nil, errors.New("未读取到口令；请使用 --password-file 或 --password-env")
	}
	pw := strings.TrimRight(scanner.Text(), "\r\n")
	if strings.TrimSpace(pw) == "" {
		return nil, errors.New("保险库口令不能为空")
	}
	return []byte(pw), nil
}

func disableTerminalEchoIfTTY(r io.Reader) func() {
	f, ok := r.(*os.File)
	if !ok || runtime.GOOS == "windows" {
		return nil
	}
	fi, err := f.Stat()
	if err != nil || (fi.Mode()&os.ModeCharDevice) == 0 {
		return nil
	}
	cmd := exec.Command("stty", "-echo")
	cmd.Stdin = f
	if err := cmd.Run(); err != nil {
		return nil
	}
	return func() {
		restore := exec.Command("stty", "echo")
		restore.Stdin = f
		_ = restore.Run()
	}
}

// --- Wire structs for Remote Login v3 ---

type authChallengeResponse struct {
	ChallengeID      string            `json:"challenge_id"`
	Nonce            string            `json:"nonce"`
	HubID            string            `json:"hub_id"`
	KDFSalt          string            `json:"kdf_salt"`
	E2EEKDFSalt      string            `json:"e2ee_kdf_salt,omitempty"`
	KDFParams        synchub.KDFParams `json:"kdf_params"`
	SeparateE2EE     bool              `json:"separate_e2ee"`
	AllowPasskey     bool              `json:"allow_passkey"`
	AllowDeviceLogin bool              `json:"allow_device_login"`
	ExpiresIn        int               `json:"expires_in,omitempty"`
	ExpiresAt        string            `json:"expires_at,omitempty"`
	CertFP           string            `json:"cert_fp,omitempty"`
}

// pairV3Request intentionally omits any plaintext password field so password can never be sent over HTTP.
type pairV3Request struct {
	AuthProof      string `json:"auth_proof"`
	AuthProofHMAC  string `json:"auth_proof_hmac"`
	ChallengeID    string `json:"challenge_id"`
	Nonce          string `json:"nonce"`
	DeviceName     string `json:"device_name"`
	Platform       string `json:"platform"`
	ClientDeviceID string `json:"client_device_id,omitempty"`
	PairCode       string `json:"pair_code,omitempty"`
}

type deviceLoginStartRequest struct {
	DeviceName     string `json:"device_name"`
	Platform       string `json:"platform"`
	RequestedScope string `json:"requested_scope,omitempty"`
	ClientDeviceID string `json:"client_device_id,omitempty"`
}

type deviceLoginStartResponse struct {
	RequestID       string `json:"request_id"`
	ChallengeID     string `json:"challenge_id,omitempty"`
	UserCode        string `json:"user_code"`
	PollSecret      string `json:"poll_secret"`
	QRURI           string `json:"qr_uri,omitempty"`
	ExpiresIn       int    `json:"expires_in"`
	ExpiresAt       string `json:"expires_at"`
	PollIntervalSec int    `json:"poll_interval_sec,omitempty"`
}

type deviceLoginPollResponse struct {
	RequestID       string                `json:"request_id,omitempty"`
	Status          string                `json:"status,omitempty"`
	State           string                `json:"state,omitempty"`
	ExpiresAt       string                `json:"expires_at,omitempty"`
	PollIntervalSec int                   `json:"poll_interval_sec,omitempty"`
	Session         *synchub.PairResponse `json:"session,omitempty"`
	// Flattened PairResponse compatibility:
	HubID            string `json:"hub_id,omitempty"`
	DeviceID         string `json:"device_id,omitempty"`
	SessionID        string `json:"session_id,omitempty"`
	AccessToken      string `json:"access_token,omitempty"`
	AccessExpiresAt  string `json:"access_expires_at,omitempty"`
	RefreshToken     string `json:"refresh_token,omitempty"`
	RefreshExpiresAt string `json:"refresh_expires_at,omitempty"`
	WrappedDataKey   string `json:"wrapped_data_key,omitempty"`
	WrappedKeyNonce  string `json:"wrapped_key_nonce,omitempty"`
	HeadSeq          int64  `json:"head_seq,omitempty"`
}

func (p deviceLoginPollResponse) effectiveStatus() string {
	if s := strings.ToLower(strings.TrimSpace(p.Status)); s != "" {
		return s
	}
	return strings.ToLower(strings.TrimSpace(p.State))
}

func (p deviceLoginPollResponse) extractSession() *synchub.PairResponse {
	if p.Session != nil && strings.TrimSpace(p.Session.AccessToken) != "" {
		return p.Session
	}
	if strings.TrimSpace(p.AccessToken) != "" {
		return &synchub.PairResponse{
			HubID:            p.HubID,
			DeviceID:         p.DeviceID,
			SessionID:        p.SessionID,
			AccessToken:      p.AccessToken,
			AccessExpiresAt:  p.AccessExpiresAt,
			RefreshToken:     p.RefreshToken,
			RefreshExpiresAt: p.RefreshExpiresAt,
			WrappedDataKey:   p.WrappedDataKey,
			WrappedKeyNonce:  p.WrappedKeyNonce,
			HeadSeq:          p.HeadSeq,
		}
	}
	return nil
}

type remoteSessionRecord struct {
	SessionID        string `json:"session_id"`
	DeviceID         string `json:"device_id"`
	DeviceName       string `json:"device_name"`
	Platform         string `json:"platform"`
	AuthMethod       string `json:"auth_method"`
	NetworkZone      string `json:"network_zone"`
	ClientIP         string `json:"client_ip"`
	UserAgent        string `json:"user_agent,omitempty"`
	PasskeyUsed      bool   `json:"passkey_used,omitempty"`
	CreatedAt        string `json:"created_at"`
	LastUsedAt       string `json:"last_used_at,omitempty"`
	LastSeenAt       string `json:"last_seen_at,omitempty"`
	AccessExpiresAt  string `json:"access_expires_at,omitempty"`
	RefreshExpiresAt string `json:"refresh_expires_at,omitempty"`
	ExpiresAt        string `json:"expires_at,omitempty"`
	Status           string `json:"status,omitempty"`
	Current          bool   `json:"current"`
}

type remoteListSessionsResponse struct {
	Sessions []remoteSessionRecord `json:"sessions"`
}

// --- Command Handlers: login / logout / whoami / context ---

func (r *completeRunner) resolveHubInput(ctx context.Context, rawHub, certFP string) (hubURL, resolvedCertFP, hubID, hubName string, err error) {
	trimmed := strings.TrimSpace(rawHub)
	resolvedCertFP = strings.TrimSpace(certFP)
	if trimmed == "" {
		return "", "", "", "", app.NewError(app.CodeInvalidArgument, false, "login 需要提供 --hub <URL|yunshu-sync://v2?...>")
	}
	if strings.HasPrefix(trimmed, "yunshu-sync://") {
		payload, perr := syncclient.ParsePairingURI(trimmed)
		if perr != nil {
			return "", "", "", "", app.WrapError(app.CodeInvalidArgument, false, perr.Error(), perr)
		}
		hubID = payload.HubID
		hubName = payload.HubName
		if resolvedCertFP == "" {
			resolvedCertFP = payload.CertFP
		}
		if len(payload.URLs) == 1 {
			hubURL = payload.URLs[0]
		} else {
			proxyCfg := r.loadProxyConfig()
			probe, probeErr := syncclient.ProbeBestURL(ctx, payload.URLs, resolvedCertFP, proxyCfg, r.clock)
			if probeErr != nil {
				return "", "", "", "", app.WrapError(app.CodeStorageUnavailable, true, fmt.Sprintf("探测配对地址失败: %v", probeErr), probeErr)
			}
			hubURL = probe.URL
		}
	} else {
		norm, verr := syncclient.ValidateHubURL(trimmed)
		if verr != nil {
			return "", "", "", "", app.WrapError(app.CodeInvalidArgument, false, verr.Error(), verr)
		}
		hubURL = norm
	}
	if resolvedCertFP != "" {
		if _, ferr := syncclient.ValidateCertFingerprint(resolvedCertFP); ferr != nil {
			return "", "", "", "", app.WrapError(app.CodeInvalidArgument, false, ferr.Error(), ferr)
		}
	}
	return hubURL, resolvedCertFP, hubID, hubName, nil
}

func (r *completeRunner) loadProxyConfig() netproxy.ProxyConfig {
	if ps, err := r.openProxyStore(); err == nil && ps != nil {
		if cfg, lerr := ps.Load(); lerr == nil {
			return cfg
		}
	}
	return netproxy.DefaultConfig()
}

func (r *completeRunner) cmdLogin(ctx context.Context, args []string) int {
	var hubRaw, ctxName, method, deviceName, platform, passwordFile, passwordEnv, certFP, pairCode string
	var timeout time.Duration
	return r.runFlags("login", "login", args, nil, -1, func(fs *flag.FlagSet) {
		fs.StringVar(&hubRaw, "hub", r.remoteHub, "Hub URL or yunshu-sync://v2?... pairing URI")
		fs.StringVar(&ctxName, "name", "", "Context alias name")
		fs.StringVar(&method, "method", "device", "Login method: device|password")
		fs.StringVar(&deviceName, "device-name", "", "Display name for this CLI device")
		fs.StringVar(&platform, "platform", runtime.GOOS, "Platform identifier")
		fs.StringVar(&passwordFile, "password-file", "", "File containing vault password (--method password)")
		fs.StringVar(&passwordEnv, "password-env", "", "Env var containing vault password (--method password)")
		fs.StringVar(&certFP, "cert-fp", "", "Optional sha256:<64-hex> TLS certificate fingerprint")
		fs.StringVar(&pairCode, "pair-code", "", "Optional 6-digit LAN pairing code")
		fs.DurationVar(&timeout, "timeout", 0, "Optional timeout waiting for device login approval")
	}, func(fs *flag.FlagSet) int {
		if strings.TrimSpace(hubRaw) == "" && fs.NArg() == 1 {
			hubRaw = fs.Arg(0)
		} else if fs.NArg() > 1 {
			return r.invalid("login 存在多余位置参数")
		}
		hubURL, resolvedCertFP, uriHubID, uriHubName, err := r.resolveHubInput(ctx, hubRaw, certFP)
		if err != nil {
			return r.fail(err)
		}
		method = strings.ToLower(strings.TrimSpace(method))
		if method == "" {
			method = "device"
		}
		if method != "device" && method != "password" {
			return r.invalid(fmt.Sprintf("不支持的登录方式 %q（仅支持 device 或 password）", method))
		}
		if strings.TrimSpace(deviceName) == "" {
			deviceName = defaultCLIDeviceName()
		}
		if strings.TrimSpace(platform) == "" {
			platform = runtime.GOOS
		}
		if strings.TrimSpace(ctxName) == "" {
			ctxName = deriveDefaultContextName(hubURL, uriHubName)
		}
		validName, err := validateContextName(ctxName)
		if err != nil {
			return r.invalid(err.Error())
		}

		httpClient, err := syncclient.NewHTTPClient(r.loadProxyConfig(), resolvedCertFP, loginHTTPTimeout)
		if err != nil {
			return r.fail(app.WrapError(app.CodeInvalidArgument, false, err.Error(), err))
		}

		var pairResp *synchub.PairResponse
		var authMethod string

		switch method {
		case "device":
			pairResp, err = r.runDeviceLoginFlow(ctx, httpClient, hubURL, deviceName, platform, timeout)
			authMethod = "device_approve"
		case "password":
			pairResp, err = r.runPasswordLoginFlow(ctx, httpClient, hubURL, deviceName, platform, passwordFile, passwordEnv, pairCode)
			authMethod = "proof"
		}
		if err != nil {
			return r.fail(err)
		}

		hubID := strings.TrimSpace(pairResp.HubID)
		if hubID == "" {
			hubID = uriHubID
		}
		rc := RemoteContext{
			Name:       validName,
			HubURL:     hubURL,
			HubID:      hubID,
			CertFP:     resolvedCertFP,
			DeviceID:   strings.TrimSpace(pairResp.DeviceID),
			DeviceName: strings.TrimSpace(deviceName),
			AuthMethod: authMethod,
			UpdatedAt:  r.now().UTC().Format(time.RFC3339),
		}

		custody := remoteCustodyFactory()
		if err := saveRemoteSessionTokens(custody, rc, remoteSessionTokens{
			AccessToken:      pairResp.AccessToken,
			AccessExpiresAt:  pairResp.AccessExpiresAt,
			RefreshToken:     pairResp.RefreshToken,
			RefreshExpiresAt: pairResp.RefreshExpiresAt,
			SessionID:        pairResp.SessionID,
		}); err != nil {
			return r.fail(app.WrapError(app.CodeStorageUnavailable, true, fmt.Sprintf("保存登录凭据到密钥链失败: %v", err), err))
		}

		st, stPath, err := loadContextStore()
		if err != nil {
			return r.fail(app.WrapError(app.CodeStorageUnavailable, false, err.Error(), err))
		}
		st.Contexts[validName] = rc
		st.Active = validName
		if err := saveContextStore(stPath, st); err != nil {
			return r.fail(app.WrapError(app.CodeStorageUnavailable, true, fmt.Sprintf("保存上下文配置失败: %v", err), err))
		}

		result := map[string]any{
			"ok":          true,
			"context":     rc.Name,
			"active":      true,
			"hub_url":     rc.HubURL,
			"hub_id":      rc.HubID,
			"device_id":   rc.DeviceID,
			"device_name": rc.DeviceName,
			"session_id":  pairResp.SessionID,
			"auth_method": rc.AuthMethod,
			"custody":     custody.Mode(),
		}
		return r.emitOrPrint(result, "login."+method, func() {
			fmt.Fprintf(r.stdout, "登录成功！已激活远程上下文 %s\n  中枢地址: %s\n  中枢标识: %s\n  设备标识: %s (%s)\n  认证方式: %s\n",
				rc.Name, rc.HubURL, emptyDashCLI(rc.HubID), emptyDashCLI(rc.DeviceID), rc.DeviceName, rc.AuthMethod)
		}, rc.Name, rc.DeviceID)
	})
}

func (r *completeRunner) runDeviceLoginFlow(
	ctx context.Context,
	httpClient *http.Client,
	hubURL, deviceName, platform string,
	timeout time.Duration,
) (*synchub.PairResponse, error) {
	var startResp deviceLoginStartResponse
	if _, err := doHubJSON(ctx, httpClient, http.MethodPost, hubURL+"/v1/auth/device-login/start", "", nil, deviceLoginStartRequest{
		DeviceName:     strings.TrimSpace(deviceName),
		Platform:       strings.TrimSpace(platform),
		RequestedScope: "full",
	}, &startResp); err != nil {
		return nil, mapHubErrorToAppError(err)
	}
	if strings.TrimSpace(startResp.RequestID) == "" || strings.TrimSpace(startResp.PollSecret) == "" {
		return nil, app.NewError(app.CodeStorageUnavailable, true, "中枢未返回有效的设备登录请求信息")
	}

	promptOut := r.stdout
	if r.json {
		promptOut = r.stderr
	}
	qrTarget := strings.TrimSpace(startResp.QRURI)
	if qrTarget == "" {
		qrTarget = fmt.Sprintf("yunshu-approve://v3?request_id=%s&code=%s",
			url.QueryEscape(startResp.RequestID), url.QueryEscape(startResp.UserCode))
	}
	fmt.Fprintf(promptOut, "请在已信任的云枢桌面端或 Web 端核对并批准此设备登录：\n  确认码: %s\n  请求 ID: %s\n  有效期至: %s\n",
		startResp.UserCode, startResp.RequestID, emptyDashCLI(startResp.ExpiresAt))
	if asciiQR, qerr := synchub.RenderQRASCII(qrTarget); qerr == nil && asciiQR != "" {
		fmt.Fprintf(promptOut, "\n%s\n", asciiQR)
	}

	var deadline time.Time
	if timeout > 0 {
		deadline = time.Now().Add(timeout)
	} else if startResp.ExpiresAt != "" {
		if parsed, perr := time.Parse(time.RFC3339, startResp.ExpiresAt); perr == nil {
			deadline = parsed
		}
	}
	if deadline.IsZero() {
		ttlSec := startResp.ExpiresIn
		if ttlSec <= 0 {
			ttlSec = 120
		}
		deadline = time.Now().Add(time.Duration(ttlSec) * time.Second)
	}

	interval := loginDevicePollInterval
	if startResp.PollIntervalSec > 0 && time.Duration(startResp.PollIntervalSec)*time.Second < interval {
		interval = time.Duration(startResp.PollIntervalSec) * time.Second
	}
	if interval <= 0 {
		interval = 10 * time.Millisecond
	}

	pollPath := "/v1/auth/device-login/" + url.PathEscape(startResp.RequestID) + "/poll"
	if loginDevicePollWaitSeconds > 0 {
		pollPath += fmt.Sprintf("?wait=%ds", loginDevicePollWaitSeconds)
	}
	headers := map[string]string{
		pollSecretHeaderName: strings.TrimSpace(startResp.PollSecret),
	}

	for {
		if err := ctx.Err(); err != nil {
			return nil, app.WrapError(app.CodeInvalidArgument, false, "登录已取消", err)
		}
		if time.Now().After(deadline) {
			return nil, app.NewError(app.CodeAuthInvalidToken, false, fmt.Sprintf("设备登录审批已超时过期，请重新执行 yunshu login (%s)", synchub.CodeAuthInvalid))
		}

		var pollResp deviceLoginPollResponse
		_, err := doHubJSON(ctx, httpClient, http.MethodGet, hubURL+pollPath, "", headers, nil, &pollResp)
		if err != nil {
			var hubErr *remoteHubError
			if errors.As(err, &hubErr) && !hubErr.Retryable {
				return nil, mapHubErrorToAppError(err)
			}
			if err := sleepWithContext(ctx, interval); err != nil {
				return nil, app.WrapError(app.CodeInvalidArgument, false, "登录已取消", err)
			}
			continue
		}

		status := pollResp.effectiveStatus()
		sess := pollResp.extractSession()
		switch status {
		case "approved", "consumed":
			if sess != nil {
				return sess, nil
			}
			return nil, app.NewError(app.CodeStorageUnavailable, false, "设备已获批准，但中枢未返回会话凭据")
		case "rejected":
			return nil, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("设备登录请求已被已信任设备拒绝 (%s)", synchub.CodeApprovalRejected))
		case "expired":
			return nil, app.NewError(app.CodeAuthInvalidToken, false, fmt.Sprintf("设备登录请求已过期，请重新执行 yunshu login (%s)", synchub.CodeAuthInvalid))
		default:
			if sess != nil {
				return sess, nil
			}
		}

		if err := sleepWithContext(ctx, interval); err != nil {
			return nil, app.WrapError(app.CodeInvalidArgument, false, "登录已取消", err)
		}
	}
}

func (r *completeRunner) runPasswordLoginFlow(
	ctx context.Context,
	httpClient *http.Client,
	hubURL, deviceName, platform, passwordFile, passwordEnv, pairCode string,
) (*synchub.PairResponse, error) {
	pwBytes, err := readLoginPassword(passwordFile, passwordEnv, loginPasswordStdin, r.stderr)
	if err != nil {
		return nil, app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	defer kdf.ZeroBytes(pwBytes)

	var ch authChallengeResponse
	if _, err := doHubJSON(ctx, httpClient, http.MethodPost, hubURL+"/v1/auth/challenge", "", nil, map[string]any{}, &ch); err != nil {
		return nil, mapHubErrorToAppError(err)
	}
	if strings.TrimSpace(ch.ChallengeID) == "" || strings.TrimSpace(ch.Nonce) == "" || strings.TrimSpace(ch.HubID) == "" {
		return nil, app.NewError(app.CodeStorageUnavailable, false, "中枢返回的登录挑战缺少 challenge_id / nonce / hub_id")
	}
	if err := ch.KDFParams.Validate(); err != nil {
		return nil, app.WrapError(app.CodeInvalidArgument, false, fmt.Sprintf("中枢返回的 KDF 参数无效: %v", err), err)
	}
	saltBytes, err := decodeBase64URLFlexible(ch.KDFSalt)
	if err != nil || len(saltBytes) == 0 {
		return nil, app.NewError(app.CodeInvalidArgument, false, "中枢返回的 kdf_salt 无效")
	}
	defer kdf.ZeroBytes(saltBytes)

	authKey, kek, err := synchub.DeriveFromPassword(string(pwBytes), saltBytes, ch.KDFParams)
	if err != nil {
		return nil, app.WrapError(app.CodeInvalidArgument, false, fmt.Sprintf("本地派生认证密钥失败: %v", err), err)
	}
	defer kdf.ZeroBytes(authKey)
	defer kdf.ZeroBytes(kek)

	hmacBytes := computePairV3HMAC(authKey, ch.HubID, ch.Nonce)
	defer kdf.ZeroBytes(hmacBytes)

	pairReq := pairV3Request{
		AuthProof:     base64.RawURLEncoding.EncodeToString(authKey),
		AuthProofHMAC: base64.RawURLEncoding.EncodeToString(hmacBytes),
		ChallengeID:   strings.TrimSpace(ch.ChallengeID),
		Nonce:         strings.TrimSpace(ch.Nonce),
		DeviceName:    strings.TrimSpace(deviceName),
		Platform:      strings.TrimSpace(platform),
		PairCode:      strings.TrimSpace(pairCode),
	}

	var pairResp synchub.PairResponse
	if _, err := doHubJSON(ctx, httpClient, http.MethodPost, hubURL+"/v1/vault/pair", "", nil, pairReq, &pairResp); err != nil {
		return nil, mapHubErrorToAppError(err)
	}
	if strings.TrimSpace(pairResp.AccessToken) == "" {
		return nil, app.NewError(app.CodeStorageUnavailable, false, "中枢配对成功但未返回访问令牌")
	}
	return &pairResp, nil
}

func (r *completeRunner) cmdLogout(ctx context.Context, args []string) int {
	var ctxName string
	var revokeAll bool
	return r.runFlags("logout", "logout", args, map[string]bool{"all": true}, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&ctxName, "context", r.remoteCtx, "Context name to log out")
		fs.BoolVar(&revokeAll, "all", false, "Revoke other remote sessions and clear local credentials")
	}, func(*flag.FlagSet) int {
		st, stPath, err := loadContextStore()
		if err != nil {
			return r.fail(app.WrapError(app.CodeStorageUnavailable, false, err.Error(), err))
		}
		targetName := strings.TrimSpace(ctxName)
		if targetName == "" {
			targetName = strings.TrimSpace(st.Active)
		}
		if targetName == "" || strings.EqualFold(targetName, contextLocalName) {
			if !revokeAll {
				payload := map[string]any{"ok": true, "mode": contextLocalName, "logged_out": false, "message": "当前处于本地模式，无需登出"}
				return r.emitOrPrint(payload, "logout", func() {
					fmt.Fprintln(r.stdout, "当前处于本地模式，无需登出。")
				})
			}
		}

		custody := remoteCustodyFactory()
		var remoteRevoked bool
		var revokedOthers int
		var warnings []string

		revokeOne := func(rc RemoteContext) {
			rcClient, cerr := r.newRemoteClientForContext(&rc, false)
			if cerr == nil && rcClient.bearerToken() != "" {
				if revokeAll {
					var res struct {
						OK           bool `json:"ok"`
						RevokedCount int  `json:"revoked_count"`
					}
					if _, rerr := rcClient.doAuthedJSON(ctx, http.MethodPost, "/v1/sessions/revoke-others", map[string]any{}, &res); rerr != nil {
						warnings = append(warnings, fmt.Sprintf("远程吊销其他会话失败 (%s): %v", rc.Name, rerr))
					} else {
						remoteRevoked = true
						revokedOthers += res.RevokedCount
					}
				}
				if _, lerr := rcClient.doAuthedJSON(ctx, http.MethodPost, "/v1/vault/logout", map[string]any{}, nil); lerr != nil {
					warnings = append(warnings, fmt.Sprintf("远程登出失败 (%s): %v", rc.Name, lerr))
				} else {
					remoteRevoked = true
				}
			}
			_ = deleteRemoteSessionTokens(custody, rc)
		}

		var cleared []string
		if revokeAll && strings.TrimSpace(ctxName) == "" {
			names := sortedContextNames(st.Contexts)
			for _, name := range names {
				revokeOne(st.Contexts[name])
				delete(st.Contexts, name)
				cleared = append(cleared, name)
			}
			st.Active = contextLocalName
		} else {
			rc, exists := st.Contexts[targetName]
			if !exists {
				return r.fail(app.NewError(app.CodeNotFound, false, fmt.Sprintf("找不到远程上下文 %q", targetName)))
			}
			revokeOne(rc)
			delete(st.Contexts, targetName)
			cleared = append(cleared, targetName)
			if st.Active == targetName {
				st.Active = contextLocalName
			}
		}

		if err := saveContextStore(stPath, st); err != nil {
			return r.fail(app.WrapError(app.CodeStorageUnavailable, true, fmt.Sprintf("更新上下文配置失败: %v", err), err))
		}

		payload := map[string]any{
			"ok":             true,
			"cleared":        cleared,
			"active":         st.Active,
			"all":            revokeAll,
			"remote_revoked": remoteRevoked,
			"revoked_others": revokedOthers,
			"warnings":       warnings,
		}
		return r.emitOrPrint(payload, "logout", func() {
			fmt.Fprintf(r.stdout, "已登出上下文 %s，当前切换至 %s 模式。\n", strings.Join(cleared, ", "), st.Active)
			if revokeAll {
				fmt.Fprintf(r.stdout, "已请求吊销其他远程会话（count=%d）。\n", revokedOthers)
			}
			for _, w := range warnings {
				fmt.Fprintf(r.stderr, "警告: %s\n", w)
			}
		})
	})
}

func (r *completeRunner) cmdWhoami(ctx context.Context, args []string) int {
	return r.runFlags("whoami", "whoami", args, nil, 0, nil, func(*flag.FlagSet) int {
		target, err := r.resolveRemoteTarget()
		if err != nil {
			return r.fail(err)
		}
		if !target.IsRemote {
			dbPath := r.dbPath
			if dbPath == "" {
				dbPath, _ = cli.DefaultDBPath()
			}
			data := map[string]any{
				"mode":    contextLocalName,
				"context": contextLocalName,
				"db_path": dbPath,
			}
			return r.emitOrPrint(data, "whoami", func() {
				fmt.Fprintf(r.stdout, "mode=local\tcontext=local\tdb=%s\n", emptyDashCLI(dbPath))
			})
		}

		info := map[string]any{
			"mode":         "remote",
			"context":      target.ContextName,
			"hub_url":      target.HubURL,
			"hub_id":       target.HubID,
			"device_id":    target.DeviceID,
			"device_name":  target.DeviceName,
			"auth_method":  target.AuthMethod,
			"token_source": target.TokenSource,
			"online":       false,
			"network_zone": "",
			"client_ip":    "",
			"session_id":   "",
		}

		client, cerr := r.newRemoteClientFromTarget(target)
		if cerr == nil {
			if target.TokenSource == tokenSourceSession && client.bearerToken() != "" {
				var sessResp remoteListSessionsResponse
				if _, serr := client.doAuthedJSON(ctx, http.MethodGet, "/v1/sessions", nil, &sessResp); serr == nil {
					info["online"] = true
					for _, s := range sessResp.Sessions {
						if s.Current {
							info["session_id"] = s.SessionID
							info["network_zone"] = s.NetworkZone
							info["client_ip"] = s.ClientIP
							if s.DeviceID != "" {
								info["device_id"] = s.DeviceID
							}
							if s.DeviceName != "" {
								info["device_name"] = s.DeviceName
							}
							if s.AuthMethod != "" {
								info["auth_method"] = s.AuthMethod
							}
							break
						}
					}
				} else {
					info["probe_error"] = serr.Error()
				}
			} else {
				var health synchub.HealthResponse
				if _, herr := doHubJSON(ctx, client.httpClient, http.MethodGet, target.HubURL+"/v1/healthz", "", nil, nil, &health); herr == nil && health.OK {
					info["online"] = true
					if health.HubID != "" {
						info["hub_id"] = health.HubID
					}
				} else if herr != nil {
					info["probe_error"] = herr.Error()
				}
			}
		} else {
			info["probe_error"] = cerr.Error()
		}

		return r.emitOrPrint(info, "whoami", func() {
			status := "offline"
			if online, _ := info["online"].(bool); online {
				status = "online"
			}
			fmt.Fprintf(r.stdout, "mode=remote\tcontext=%s\thub_url=%s\thub_id=%s\tdevice_id=%s\tzone=%s\tstatus=%s\n",
				emptyDashCLI(fmt.Sprint(info["context"])),
				emptyDashCLI(fmt.Sprint(info["hub_url"])),
				emptyDashCLI(fmt.Sprint(info["hub_id"])),
				emptyDashCLI(fmt.Sprint(info["device_id"])),
				emptyDashCLI(fmt.Sprint(info["network_zone"])),
				status,
			)
		})
	})
}

func (r *completeRunner) cmdContext(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "context", args, map[string]subHandler{
		"list": func(_ context.Context, a []string) int {
			return r.runFlags("context", "context list", a, nil, 0, nil, func(*flag.FlagSet) int {
				st, _, err := loadContextStore()
				if err != nil {
					return r.fail(app.WrapError(app.CodeStorageUnavailable, false, err.Error(), err))
				}
				names := sortedContextNames(st.Contexts)
				items := make([]RemoteContext, 0, len(names))
				for _, n := range names {
					items = append(items, st.Contexts[n])
				}
				payload := map[string]any{
					"active":   st.Active,
					"contexts": items,
					"total":    len(items),
				}
				return r.emitOrPrint(payload, "context.list", func() {
					localMark := " "
					if st.Active == "" || st.Active == contextLocalName {
						localMark = "*"
					}
					fmt.Fprintf(r.stdout, "%s %s\t(local sqlite)\n", localMark, contextLocalName)
					for _, rc := range items {
						mark := " "
						if st.Active == rc.Name {
							mark = "*"
						}
						fmt.Fprintf(r.stdout, "%s %s\t%s\tdevice=%s\tmethod=%s\n",
							mark, rc.Name, rc.HubURL, emptyDashCLI(rc.DeviceID), emptyDashCLI(rc.AuthMethod))
					}
				})
			})
		},
		"use": func(_ context.Context, a []string) int {
			return r.runFlags("context", "context use", a, nil, 1, nil, func(fs *flag.FlagSet) int {
				name := strings.TrimSpace(fs.Arg(0))
				st, stPath, err := loadContextStore()
				if err != nil {
					return r.fail(app.WrapError(app.CodeStorageUnavailable, false, err.Error(), err))
				}
				if strings.EqualFold(name, contextLocalName) {
					st.Active = contextLocalName
				} else {
					if _, ok := st.Contexts[name]; !ok {
						return r.fail(app.NewError(app.CodeNotFound, false, fmt.Sprintf("找不到上下文 %q", name)))
					}
					st.Active = name
				}
				if err := saveContextStore(stPath, st); err != nil {
					return r.fail(app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err))
				}
				return r.emitOrPrint(map[string]any{"ok": true, "active": st.Active}, "context.use", func() {
					fmt.Fprintf(r.stdout, "已切换活动上下文至 %s\n", st.Active)
				}, st.Active)
			})
		},
		"remove": func(_ context.Context, a []string) int {
			return r.runFlags("context", "context remove", a, nil, 1, nil, func(fs *flag.FlagSet) int {
				name := strings.TrimSpace(fs.Arg(0))
				if strings.EqualFold(name, contextLocalName) {
					return r.invalid("不能移除内置的 local 上下文")
				}
				st, stPath, err := loadContextStore()
				if err != nil {
					return r.fail(app.WrapError(app.CodeStorageUnavailable, false, err.Error(), err))
				}
				rc, ok := st.Contexts[name]
				if !ok {
					return r.fail(app.NewError(app.CodeNotFound, false, fmt.Sprintf("找不到上下文 %q", name)))
				}
				_ = deleteRemoteSessionTokens(remoteCustodyFactory(), rc)
				delete(st.Contexts, name)
				if st.Active == name {
					st.Active = contextLocalName
				}
				if err := saveContextStore(stPath, st); err != nil {
					return r.fail(app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err))
				}
				return r.emitOrPrint(map[string]any{"ok": true, "removed": name, "active": st.Active}, "context.remove", func() {
					fmt.Fprintf(r.stdout, "已移除上下文 %s（当前活动: %s）\n", name, st.Active)
				}, name)
			})
		},
	})
}

func sortedContextNames(m map[string]RemoteContext) []string {
	names := make([]string, 0, len(m))
	for k := range m {
		names = append(names, k)
	}
	sort.Strings(names)
	return names
}

func sleepWithContext(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
