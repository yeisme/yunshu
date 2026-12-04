package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/netproxy"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
)

// syncTestKeychainFactory is strictly for unit tests in cmd/yunshu so tests
// never touch the developer's macOS login Keychain.
var syncTestKeychainFactory func() syncclient.KeychainStore

type syncPairResult struct {
	URI        string                  `json:"uri"`
	Configured bool                    `json:"configured"`
	ProfileID  string                  `json:"profile_id"`
	Payload    synchub.PairingPayload  `json:"payload"`
	Probe      *synchub.HubHealthProbe `json:"probe,omitempty"`
}

func (r *completeRunner) syncUsage() {
	r.usage("sync")
	fmt.Fprintln(r.stdout, "      yunshu sync scan [--subnet <cidr>] [--port <port>] [--timeout-ms <ms>] [--json]")
	fmt.Fprintln(r.stdout, "      yunshu sync pair-code --hub <url> --code <6-digits> [--device <name>] [--configure] [--json]")
}

func (r *completeRunner) cmdSync(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args) {
		r.syncUsage()
		return cli.ExitOK
	}
	switch args[0] {
	case "status":
		return r.syncStatus(ctx, args[1:])
	case "push-pull":
		return r.syncPushPull(ctx, args[1:])
	case "pair":
		return r.syncPair(ctx, args[1:])
	case "scan":
		return r.syncScan(ctx, args[1:])
	case "pair-code":
		return r.syncPairCode(ctx, args[1:])
	default:
		r.syncUsage()
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 sync 子命令"))
	}
}

func (r *completeRunner) openSyncStore() (*store.Store, string, func() error, error) {
	p := r.dbPath
	if p == "" {
		var err error
		p, err = cli.DefaultDBPath()
		if err != nil {
			return nil, "", nil, err
		}
	}
	st, err := store.OpenStore(p)
	if err != nil {
		return nil, "", nil, err
	}
	profileID := r.resolveSyncProfileID(st.Path())
	return st, profileID, st.Close, nil
}

func (r *completeRunner) resolveSyncProfileID(dbPath string) string {
	clean := filepath.Clean(strings.TrimSpace(dbPath))
	if clean == "" || clean == "." || clean == ":memory:" {
		return profiles.DefaultID
	}
	if mgr, err := profileManager(r.clock); err == nil && mgr != nil {
		if id, pErr := mgr.ProfileIDForDBPath(clean); pErr == nil && strings.TrimSpace(id) != "" && id != profiles.DefaultID {
			return id
		}
	}
	if filepath.Base(clean) == "yunshu.db" {
		profDir := filepath.Dir(clean)
		profID := filepath.Base(profDir)
		if filepath.Base(filepath.Dir(profDir)) == "profiles" {
			if suffix, ok := strings.CutPrefix(profID, "prf_"); ok && suffix != "" && strings.Trim(suffix, "0123456789abcdefABCDEF") == "" {
				return profID
			}
		}
	}
	return profiles.DefaultID
}

func (r *completeRunner) newSyncClient(st *store.Store, profileID string) (*syncclient.Client, error) {
	cfg := syncclient.Config{
		ProfileID: profileID,
		Clock:     r.clock,
	}
	if syncTestKeychainFactory != nil {
		cfg.Keychain = syncTestKeychainFactory()
	}
	client, err := syncclient.New(st, cfg)
	if err != nil {
		return nil, err
	}
	if proxyStore, pErr := r.openProxyStore(); pErr == nil && proxyStore != nil {
		if proxyCfg, lErr := proxyStore.Load(); lErr == nil {
			_ = client.ApplyProxyConfig(proxyCfg)
		}
	}
	return client, nil
}

func (r *completeRunner) syncStatus(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("sync status", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("sync") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "sync status 不接受位置参数"))
	}
	st, profileID, closeStore, err := r.openSyncStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeStore()

	client, err := r.newSyncClient(st, profileID)
	if err != nil {
		return r.fail(err)
	}
	status, err := client.Status(ctx)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(status, "sync.status")
	}
	lastSynced := "—"
	if status.LastSyncedAt != nil && strings.TrimSpace(*status.LastSyncedAt) != "" {
		lastSynced = *status.LastSyncedAt
	}
	fmt.Fprintf(
		r.stdout,
		"configured=%t\tauthenticated=%t\te2e_unlocked=%t\tserver_url=%s\tcursor_seq=%d\tserver_seq=%d\tpending=%d\tconflicts=%d\tlast_synced_at=%s\n",
		status.Configured,
		status.Authenticated,
		status.E2EUnlocked,
		emptyDashCLI(status.ServerURL),
		status.CursorSeq,
		status.ServerSeq,
		status.PendingChanges,
		status.ConflictCount,
		lastSynced,
	)
	return cli.ExitOK
}

func (r *completeRunner) syncPushPull(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("sync push-pull", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("sync") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "sync push-pull 不接受位置参数"))
	}
	st, profileID, closeStore, err := r.openSyncStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeStore()

	client, err := r.newSyncClient(st, profileID)
	if err != nil {
		return r.fail(err)
	}
	res, err := client.PushPull(ctx)
	if err != nil {
		if errors.Is(err, syncclient.ErrKeyLocked) {
			return r.fail(app.NewError(app.CodePermissionDenied, false, err.Error()))
		}
		var revErr *syncclient.RevisionConflictError
		if errors.As(err, &revErr) {
			return r.fail(app.NewError(app.CodeRevisionConflict, false, revErr.Error()))
		}
		return r.fail(err)
	}
	if r.json {
		return r.emit(res, "sync.push-pull")
	}
	fmt.Fprintf(
		r.stdout,
		"pushed=%d\tpulled=%d\tconflicts=%d\tcursor_seq=%d\tserver_seq=%d\tsynced_at=%s\n",
		res.PushedCount,
		res.PulledCount,
		res.ConflictCount,
		res.CursorSeq,
		res.ServerSeq,
		emptyDashCLI(res.SyncedAt),
	)
	return cli.ExitOK
}

func (r *completeRunner) syncPair(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("sync pair", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var uriFlag string
	var probeFlag bool
	fs.StringVar(&uriFlag, "uri", "", "yunshu-sync://v1 pairing URI")
	fs.BoolVar(&probeFlag, "probe", false, "probe hub /healthz after decoding URI")
	bools := map[string]bool{"probe": true}
	if handled, code := r.parseCompleteFlags(fs, normalizeSpaceBoolFlags(args, bools), bools, func() { r.usage("sync") }); handled {
		return code
	}

	rawURI := strings.TrimSpace(uriFlag)
	if rawURI != "" && fs.NArg() > 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "指定 --uri 时不能再提供位置参数"))
	}
	if rawURI == "" {
		if fs.NArg() == 1 {
			rawURI = strings.TrimSpace(fs.Arg(0))
		} else if fs.NArg() > 1 {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "sync pair 最多接受一个配对 URI 参数"))
		}
	}
	if rawURI == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "sync pair 需要 --uri <yunshu-sync://v1...>"))
	}

	lower := strings.ToLower(rawURI)
	if strings.HasPrefix(lower, "tg://") || strings.HasPrefix(lower, "yunshu-proxy://") {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "不支持代理协议链接配对（仅支持 yunshu-sync://v1 配对 URI）"))
	}

	payload, err := synchub.DecodePairingURI(rawURI)
	if err != nil {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}

	profileID, err := r.configureSyncHub(ctx, payload.HubURL)
	if err != nil {
		return r.fail(err)
	}

	result := syncPairResult{
		URI:        rawURI,
		Configured: true,
		ProfileID:  profileID,
		Payload:    payload,
	}

	if probeFlag {
		httpCli, _ := r.syncHubHTTPClient()
		if httpCli != nil {
			defer httpCli.CloseIdleConnections()
		}
		probe := synchub.ProbeHubHealthWithClient(ctx, payload.HubURL, httpCli)
		result.Probe = &probe
	}

	if r.json {
		return r.emit(result, "sync.pair", payload.HubURL)
	}
	fmt.Fprintf(
		r.stdout,
		"paired\thub_url=%s\thub_name=%s\tprofile_id=%s\tconfigured=%t\n",
		payload.HubURL,
		emptyDashCLI(payload.HubName),
		profileID,
		result.Configured,
	)
	if result.Probe != nil {
		fmt.Fprintf(
			r.stdout,
			"probe\treachable=%t\tlatency=%dms\tversion=%s\n",
			result.Probe.Reachable,
			result.Probe.LatencyMS,
			emptyDashCLI(result.Probe.Version),
		)
	}
	return cli.ExitOK
}

func (r *completeRunner) configureSyncHub(ctx context.Context, hubURL string) (string, error) {
	st, profileID, closeStore, err := r.openSyncStore()
	if err != nil {
		return "", err
	}
	defer closeStore()
	client, err := r.newSyncClient(st, profileID)
	if err != nil {
		return "", err
	}
	return profileID, client.SetServerURL(ctx, hubURL)
}

func (r *completeRunner) syncHubHTTPClient() (*http.Client, error) {
	proxyStore, err := r.openProxyStore()
	if err != nil {
		return nil, err
	}
	cfg, err := proxyStore.Load()
	if err != nil {
		return nil, err
	}
	tr, err := netproxy.NewHTTPTransport(cfg, netproxy.TransportOptions{IsLANHub: true})
	if err != nil {
		return nil, err
	}
	return &http.Client{Timeout: 3 * time.Second, Transport: tr}, nil
}

func (r *completeRunner) syncScan(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("sync scan", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var req synchub.ScanLANRequest
	fs.IntVar(&req.TimeoutMS, "timeout-ms", 300, "每次探测的超时毫秒数")
	fs.Func("subnet", "IPv4 地址或 CIDR，可重复或用逗号分隔", func(raw string) error {
		for _, subnet := range strings.Split(raw, ",") {
			req.Subnets = append(req.Subnets, strings.TrimSpace(subnet))
		}
		return nil
	})
	fs.Func("port", "端口，可重复或用逗号分隔", func(raw string) error {
		for _, value := range strings.Split(raw, ",") {
			port, err := strconv.Atoi(strings.TrimSpace(value))
			if err != nil || port < 1 || port > 65535 {
				return errors.New("端口须为 1 至 65535 的整数")
			}
			req.Ports = append(req.Ports, port)
		}
		return nil
	})
	if handled, code := r.parseCompleteFlags(fs, args, nil, r.syncUsage); handled {
		return code
	}
	if fs.NArg() != 0 || req.TimeoutMS < 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "sync scan 不接受位置参数，超时须大于或等于 0"))
	}
	result, err := synchub.ScanLANHubs(ctx, req, r.clock)
	// A scan with only rejected CIDRs still has a complete, empty result.
	if err != nil && !(len(result.RejectedCIDRs) > 0 && len(result.Subnets) == 0) {
		if ctx.Err() != nil {
			return r.fail(ctx.Err())
		}
		return r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	if r.json {
		return r.emit(result, "sync.scan")
	}
	fmt.Fprintln(r.stdout, "host_name\thub_url\tlatency_ms\tfingerprint\tnetwork_kind")
	for _, hub := range result.Hubs {
		fmt.Fprintf(r.stdout, "%s\t%s\t%d\t%s\t%s\n", emptyDashCLI(hub.HostName), hub.HubURL, hub.LatencyMS, emptyDashCLI(hub.Fingerprint), hub.NetworkKind)
	}
	if len(result.RejectedCIDRs) > 0 {
		fmt.Fprintf(r.stdout, "rejected_cidrs: %s\n", strings.Join(result.RejectedCIDRs, ", "))
	}
	return cli.ExitOK
}

type pairingProbe struct {
	synchub.HubHealthProbe
	Service     string `json:"service"`
	Fingerprint string `json:"fingerprint"`
}

type syncPairCodeResult struct {
	Code       string                         `json:"code"`
	Probe      pairingProbe                   `json:"probe"`
	Submitted  bool                           `json:"submitted"`
	Pending    *synchub.PendingPairingRequest `json:"pending,omitempty"`
	Configured bool                           `json:"configured"`
}

type pairingTransportFunc func(*http.Request) (*http.Response, error)

func (f pairingTransportFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func probePairingHub(ctx context.Context, client *http.Client, hubURL string) (pairingProbe, error) {
	// The shared probe reads a bounded health document but only exposes its version.
	// Capture that same response to verify the service before sending a single-use code.
	var body bytes.Buffer
	probeClient := *client
	probeClient.Transport = pairingTransportFunc(func(req *http.Request) (*http.Response, error) {
		resp, err := client.Transport.RoundTrip(req)
		if err == nil {
			resp.Body = struct {
				io.Reader
				io.Closer
			}{io.TeeReader(resp.Body, &body), resp.Body}
		}
		return resp, err
	})
	probe := synchub.ProbeHubHealthWithClient(ctx, hubURL, &probeClient)
	if !probe.Reachable {
		return pairingProbe{}, app.NewError(app.CodeStorageUnavailable, true, "同步中心健康检查失败："+probe.Error)
	}
	var identity struct {
		Service     string `json:"service"`
		Fingerprint string `json:"fingerprint"`
	}
	if json.Unmarshal(body.Bytes(), &identity) != nil || (identity.Service != synchub.HubServiceName && identity.Service != "yunshu-synchub") {
		return pairingProbe{}, app.NewError(app.CodeInvalidArgument, false, "目标服务未标识为云枢同步中心")
	}
	return pairingProbe{HubHealthProbe: probe, Service: identity.Service, Fingerprint: identity.Fingerprint}, nil
}

func submitPairingCode(ctx context.Context, client *http.Client, hub *url.URL, code, device string) (*synchub.PendingPairingRequest, error) {
	payload, err := json.Marshal(map[string]string{"code": code, "device_name": device})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, hub.JoinPath("v1/pairing/submit").String(), bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, app.WrapError(app.CodeStorageUnavailable, false, "配对请求提交结果未知，请在同步中心查看", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil, nil // Older hubs do not have the submission route.
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, app.NewError(app.CodeInvalidArgument, false, "配对请求提交失败："+resp.Status)
	}
	var pending synchub.PendingPairingRequest
	const maxBody = 64 << 10
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil || len(body) > maxBody || json.Unmarshal(body, &pending) != nil || pending.RequestID == "" {
		return nil, app.NewError(app.CodeInvalidArgument, false, "同步中心未返回有效的配对请求记录")
	}
	return &pending, nil
}

func (r *completeRunner) syncPairCode(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("sync pair-code", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	rawHub := fs.String("hub", "", "同步中心 URL")
	rawCode := fs.String("code", "", "六位配对码")
	device := fs.String("device", "", "设备名称")
	configure := fs.Bool("configure", false, "保存此同步中心地址")
	bools := map[string]bool{"configure": true}
	if handled, code := r.parseCompleteFlags(fs, normalizeSpaceBoolFlags(args, bools), bools, r.syncUsage); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "sync pair-code 不接受位置参数"))
	}
	hub, err := url.Parse(strings.TrimSpace(*rawHub))
	if err != nil || (hub.Scheme != "http" && hub.Scheme != "https") || hub.Hostname() == "" || hub.User != nil || hub.RawQuery != "" || hub.ForceQuery || hub.Fragment != "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--hub 需要不含凭据、查询参数或片段的 HTTP(S) 地址"))
	}
	code := strings.NewReplacer("-", "", " ", "").Replace(*rawCode)
	if len(code) != 6 || strings.Trim(code, "0123456789") != "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--code 需要六位数字（0–9）"))
	}
	client, err := r.syncHubHTTPClient()
	if err != nil {
		return r.fail(err)
	}
	defer client.CloseIdleConnections()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	probe, err := probePairingHub(ctx, client, hub.String())
	if err != nil {
		return r.fail(err)
	}
	pending, err := submitPairingCode(ctx, client, hub, code, strings.TrimSpace(*device))
	if err != nil {
		return r.fail(err)
	}
	result := syncPairCodeResult{Code: code[:3] + "-" + code[3:], Probe: probe, Submitted: pending != nil, Pending: pending}
	if *configure {
		if _, err := r.configureSyncHub(ctx, probe.HubURL); err != nil {
			return r.fail(app.WrapError(app.CodeStorageUnavailable, false, fmt.Sprintf("保存同步中心地址失败（submitted=%t）", result.Submitted), err))
		}
		result.Configured = true
	}
	if r.json {
		return r.emit(result, "sync.pair-code", probe.HubURL)
	}
	fmt.Fprintf(r.stdout, "hub_url=%s\tversion=%s\tfingerprint=%s\tcode=%s\tsubmitted=%t\tconfigured=%t\n", probe.HubURL, emptyDashCLI(probe.Version), emptyDashCLI(probe.Fingerprint), result.Code, result.Submitted, result.Configured)
	if pending != nil {
		fmt.Fprintf(r.stdout, "request_id=%s\tstate=%s\n", pending.RequestID, pending.State)
	} else {
		fmt.Fprintln(r.stdout, "同步中心未提供配对码提交接口（HTTP 404）")
	}
	return cli.ExitOK
}
