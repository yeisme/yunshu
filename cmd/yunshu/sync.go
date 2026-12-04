package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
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

func (r *completeRunner) cmdSync(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args) {
		r.usage("sync")
		return cli.ExitOK
	}
	switch args[0] {
	case "status":
		return r.syncStatus(ctx, args[1:])
	case "push-pull":
		return r.syncPushPull(ctx, args[1:])
	case "pair":
		return r.syncPair(ctx, args[1:])
	default:
		r.usage("sync")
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

	st, profileID, closeStore, err := r.openSyncStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeStore()

	client, err := r.newSyncClient(st, profileID)
	if err != nil {
		return r.fail(err)
	}
	if err := client.SetServerURL(ctx, payload.HubURL); err != nil {
		return r.fail(err)
	}

	result := syncPairResult{
		URI:        rawURI,
		Configured: true,
		ProfileID:  profileID,
		Payload:    payload,
	}

	if probeFlag {
		var httpCli *http.Client
		if proxyStore, pErr := r.openProxyStore(); pErr == nil && proxyStore != nil {
			if proxyCfg, lErr := proxyStore.Load(); lErr == nil {
				if tr, trErr := netproxy.NewHTTPTransport(proxyCfg, netproxy.TransportOptions{IsLANHub: true}); trErr == nil {
					httpCli = &http.Client{Timeout: 3 * time.Second, Transport: tr}
				}
			}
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
