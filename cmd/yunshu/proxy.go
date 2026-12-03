package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/netproxy"
	"yunshu/internal/store"
)

func (r *completeRunner) resolveProxyDir() (string, error) {
	if d := strings.TrimSpace(r.proxyDir); d != "" {
		return d, nil
	}
	if env := strings.TrimSpace(os.Getenv("YUNSHU_SYNC_HUB_DIR")); env != "" {
		return env, nil
	}
	cfgDir, err := os.UserConfigDir()
	if err != nil || strings.TrimSpace(cfgDir) == "" {
		return "", app.WrapError(app.CodeStorageUnavailable, true, "无法解析本机代理配置目录", err)
	}
	return filepath.Join(cfgDir, store.AppName), nil
}

func (r *completeRunner) openProxyStore() (*netproxy.Store, error) {
	dir, err := r.resolveProxyDir()
	if err != nil {
		return nil, err
	}
	return netproxy.NewStore(dir, r.clock), nil
}

func (r *completeRunner) cmdProxy(ctx context.Context, args []string) int {
	if hasCompleteHelp(args) {
		r.usage("proxy")
		return cli.ExitOK
	}
	switch args[0] {
	case "status", "config":
		return r.proxyStatus(args[1:])
	case "save":
		return r.proxySave(args[1:])
	case "delete":
		return r.proxyDelete(args[1:])
	case "enable":
		return r.proxyEnable(args[1:])
	case "disable":
		return r.proxyDisable(args[1:])
	case "use":
		return r.proxyUse(args[1:])
	case "bypass":
		return r.proxyBypass(args[1:])
	case "test":
		return r.proxyTest(ctx, args[1:])
	default:
		r.usage("proxy")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 proxy 子命令"))
	}
}

func resolveProxyIDFlagOrArg(id string, fs *flag.FlagSet) (string, error) {
	v := strings.TrimSpace(id)
	if v != "" {
		if fs.NArg() > 0 {
			return "", app.NewError(app.CodeInvalidArgument, false, "指定 --id 时不能再提供位置参数")
		}
		return v, nil
	}
	if fs.NArg() == 1 {
		arg := strings.TrimSpace(fs.Arg(0))
		if arg != "" {
			return arg, nil
		}
	}
	if fs.NArg() > 1 {
		return "", app.NewError(app.CodeInvalidArgument, false, "最多只接受一个 id 位置参数")
	}
	return "", app.NewError(app.CodeInvalidArgument, false, "--id 必填")
}

func (r *completeRunner) proxyStatus(args []string) int {
	fs := flag.NewFlagSet("proxy status", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("proxy") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "proxy status 不接受位置参数"))
	}
	st, err := r.openProxyStore()
	if err != nil {
		return r.fail(err)
	}
	cfg, err := st.Load()
	if err != nil {
		return r.fail(app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}
	view := cfg.View()
	if r.json {
		return r.emit(view, "proxy.status")
	}
	r.printProxyView(view)
	return cli.ExitOK
}

func (r *completeRunner) proxySave(args []string) int {
	fs := flag.NewFlagSet("proxy save", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var id, name, ptype, host, username, password string
	var port int
	var clearPassword, activate bool
	fs.StringVar(&id, "id", "", "profile id")
	fs.StringVar(&name, "name", "", "profile name")
	fs.StringVar(&ptype, "type", "", "direct|socks5|http|https")
	fs.StringVar(&host, "host", "", "proxy host")
	fs.IntVar(&port, "port", 0, "proxy port")
	fs.StringVar(&username, "username", "", "username")
	fs.StringVar(&password, "password", "", "password")
	fs.BoolVar(&clearPassword, "clear-password", false, "clear saved password")
	fs.BoolVar(&activate, "activate", false, "set as active profile")
	bools := map[string]bool{
		"clear-password": true,
		"activate":       true,
	}
	if handled, code := r.parseCompleteFlags(fs, normalizeSpaceBoolFlags(args, bools), bools, func() { r.usage("proxy") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "proxy save 不接受位置参数"))
	}
	if password != "" && clearPassword {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--password 与 --clear-password 不能同时使用"))
	}

	st, err := r.openProxyStore()
	if err != nil {
		return r.fail(err)
	}
	cfg, saved, err := st.SaveProfile(netproxy.SaveProxyProfileRequest{
		ID:            id,
		Name:          name,
		Type:          netproxy.ProxyType(ptype),
		Host:          host,
		Port:          port,
		Username:      username,
		Password:      password,
		ClearPassword: clearPassword,
		SetActive:     activate,
	})
	if err != nil {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err)))
	}
	view := cfg.View()
	if r.json {
		return r.emit(view, "proxy.save", saved.ID)
	}
	r.printProxyView(view)
	return cli.ExitOK
}

func (r *completeRunner) proxyDelete(args []string) int {
	fs := flag.NewFlagSet("proxy delete", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var id string
	fs.StringVar(&id, "id", "", "profile id")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("proxy") }); handled {
		return code
	}
	targetID, err := resolveProxyIDFlagOrArg(id, fs)
	if err != nil {
		return r.fail(err)
	}
	st, err := r.openProxyStore()
	if err != nil {
		return r.fail(err)
	}
	cfg, err := st.DeleteProfile(targetID)
	if err != nil {
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			return r.fail(app.NewError(app.CodeNotFound, false, err.Error()))
		}
		return r.fail(app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}
	view := cfg.View()
	if r.json {
		return r.emit(view, "proxy.delete", targetID)
	}
	r.printProxyView(view)
	return cli.ExitOK
}

func (r *completeRunner) proxyEnable(args []string) int {
	fs := flag.NewFlagSet("proxy enable", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var id string
	fs.StringVar(&id, "id", "", "profile id")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("proxy") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "proxy enable 不接受位置参数"))
	}
	st, err := r.openProxyStore()
	if err != nil {
		return r.fail(err)
	}
	cfg, err := st.Load()
	if err != nil {
		return r.fail(app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}
	activeID := cfg.ActiveProfileID
	if strings.TrimSpace(id) != "" {
		activeID = strings.TrimSpace(id)
	}
	updated, err := st.UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  activeID,
		BypassPrivateLAN: cfg.BypassPrivateLAN,
		BypassHosts:      cfg.BypassHosts,
		ProxyForLANHub:   cfg.ProxyForLANHub,
	})
	if err != nil {
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			return r.fail(app.NewError(app.CodeNotFound, false, err.Error()))
		}
		return r.fail(app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err, cfg.Profiles...)))
	}
	view := updated.View()
	if r.json {
		return r.emit(view, "proxy.enable")
	}
	r.printProxyView(view)
	return cli.ExitOK
}

func (r *completeRunner) proxyDisable(args []string) int {
	fs := flag.NewFlagSet("proxy disable", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("proxy") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "proxy disable 不接受位置参数"))
	}
	st, err := r.openProxyStore()
	if err != nil {
		return r.fail(err)
	}
	cfg, err := st.Load()
	if err != nil {
		return r.fail(app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}
	updated, err := st.UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          false,
		ActiveProfileID:  cfg.ActiveProfileID,
		BypassPrivateLAN: cfg.BypassPrivateLAN,
		BypassHosts:      cfg.BypassHosts,
		ProxyForLANHub:   cfg.ProxyForLANHub,
	})
	if err != nil {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err, cfg.Profiles...)))
	}
	view := updated.View()
	if r.json {
		return r.emit(view, "proxy.disable")
	}
	r.printProxyView(view)
	return cli.ExitOK
}

func (r *completeRunner) proxyUse(args []string) int {
	fs := flag.NewFlagSet("proxy use", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var id string
	fs.StringVar(&id, "id", "", "profile id")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("proxy") }); handled {
		return code
	}
	targetID, err := resolveProxyIDFlagOrArg(id, fs)
	if err != nil {
		return r.fail(err)
	}
	st, err := r.openProxyStore()
	if err != nil {
		return r.fail(err)
	}
	cfg, err := st.Load()
	if err != nil {
		return r.fail(app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}
	updated, err := st.UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          true,
		ActiveProfileID:  targetID,
		BypassPrivateLAN: cfg.BypassPrivateLAN,
		BypassHosts:      cfg.BypassHosts,
		ProxyForLANHub:   cfg.ProxyForLANHub,
	})
	if err != nil {
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			return r.fail(app.NewError(app.CodeNotFound, false, err.Error()))
		}
		return r.fail(app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err, cfg.Profiles...)))
	}
	view := updated.View()
	if r.json {
		return r.emit(view, "proxy.use", targetID)
	}
	r.printProxyView(view)
	return cli.ExitOK
}

func (r *completeRunner) proxyBypass(args []string) int {
	fs := flag.NewFlagSet("proxy bypass", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var bypassPrivateLAN, proxyForLANHub bool
	var bypassHostsRaw string
	fs.BoolVar(&bypassPrivateLAN, "bypass-private-lan", true, "bypass private LAN")
	fs.StringVar(&bypassHostsRaw, "bypass-hosts", "", "comma-separated bypass host rules")
	fs.BoolVar(&proxyForLANHub, "proxy-for-lan-hub", false, "proxy LAN hub requests")
	bools := map[string]bool{
		"bypass-private-lan": true,
		"proxy-for-lan-hub":  true,
	}
	if handled, code := r.parseCompleteFlags(fs, normalizeSpaceBoolFlags(args, bools), bools, func() { r.usage("proxy") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "proxy bypass 不接受位置参数"))
	}
	seen := map[string]bool{}
	fs.Visit(func(f *flag.Flag) {
		seen[f.Name] = true
	})

	st, err := r.openProxyStore()
	if err != nil {
		return r.fail(err)
	}
	cfg, err := st.Load()
	if err != nil {
		return r.fail(app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}

	nextBypassLAN := cfg.BypassPrivateLAN
	if seen["bypass-private-lan"] {
		nextBypassLAN = bypassPrivateLAN
	}
	nextProxyForLANHub := cfg.ProxyForLANHub
	if seen["proxy-for-lan-hub"] {
		nextProxyForLANHub = proxyForLANHub
	}
	nextBypassHosts := cfg.BypassHosts
	if seen["bypass-hosts"] {
		nextBypassHosts = []string{}
		for _, part := range strings.Split(bypassHostsRaw, ",") {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				nextBypassHosts = append(nextBypassHosts, trimmed)
			}
		}
	}

	updated, err := st.UpdateSettings(netproxy.UpdateProxySettingsRequest{
		Enabled:          cfg.Enabled,
		ActiveProfileID:  cfg.ActiveProfileID,
		BypassPrivateLAN: nextBypassLAN,
		BypassHosts:      nextBypassHosts,
		ProxyForLANHub:   nextProxyForLANHub,
	})
	if err != nil {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err, cfg.Profiles...)))
	}
	view := updated.View()
	if r.json {
		return r.emit(view, "proxy.bypass")
	}
	r.printProxyView(view)
	return cli.ExitOK
}

func (r *completeRunner) proxyTest(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("proxy test", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var id, ptype, host, username, password, targetURL string
	var port int
	var forLANHub bool
	fs.StringVar(&id, "id", "", "profile id")
	fs.StringVar(&ptype, "type", "", "adhoc proxy type: direct|socks5|http|https")
	fs.StringVar(&host, "host", "", "adhoc proxy host")
	fs.IntVar(&port, "port", 0, "adhoc proxy port")
	fs.StringVar(&username, "username", "", "adhoc proxy username")
	fs.StringVar(&password, "password", "", "adhoc proxy password")
	fs.StringVar(&targetURL, "target-url", "", "target URL to probe")
	fs.BoolVar(&forLANHub, "for-lan-hub", false, "simulate LAN hub route classification")
	bools := map[string]bool{"for-lan-hub": true}
	if handled, code := r.parseCompleteFlags(fs, normalizeSpaceBoolFlags(args, bools), bools, func() { r.usage("proxy") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "proxy test 不接受位置参数"))
	}

	seen := map[string]bool{}
	fs.Visit(func(f *flag.Flag) {
		seen[f.Name] = true
	})

	isAdhoc := seen["type"] || seen["host"] || seen["port"] || seen["username"] || seen["password"]
	if isAdhoc && seen["id"] {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--id 不能与临时代理参数同时使用"))
	}

	var cfg netproxy.ProxyConfig
	if isAdhoc {
		prof := netproxy.ProxyProfile{
			ID:       "__adhoc__",
			Name:     "adhoc",
			Type:     netproxy.ProxyType(ptype),
			Host:     host,
			Port:     port,
			Username: username,
			Password: password,
		}
		validated, err := netproxy.NormalizeAndValidateProfile(prof)
		if err != nil {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err, prof)))
		}
		cfg = netproxy.DefaultConfig()
		cfg.Enabled = true
		cfg.ActiveProfileID = "__adhoc__"
		cfg.Profiles = []netproxy.ProxyProfile{validated}
	} else {
		st, err := r.openProxyStore()
		if err != nil {
			return r.fail(err)
		}
		cfg, err = st.Load()
		if err != nil {
			return r.fail(app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
		}
	}

	res, err := netproxy.ProbeProxy(ctx, cfg, netproxy.TestProxyRequest{
		ProfileID: strings.TrimSpace(id),
		TargetURL: targetURL,
		ForLANHub: forLANHub,
	}, r.clock)
	if err != nil {
		code := app.CodeInvalidArgument
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			code = app.CodeNotFound
		}
		return r.fail(app.NewError(code, false, netproxy.SanitizeError(err, cfg.Profiles...)))
	}
	if r.json {
		return r.emit(res, "proxy.test")
	}
	fmt.Fprintf(r.stdout, "ok=%t\troute=%s\thost=%s\tproxy=%s\tstatus=%d\tlatency=%dms",
		res.OK, res.RouteDecision, emptyDashCLI(res.TargetHost), emptyDashCLI(res.ProxySummary), res.StatusCode, res.LatencyMs)
	if res.Error != "" {
		fmt.Fprintf(r.stdout, "\terror=%s", res.Error)
	}
	fmt.Fprintln(r.stdout)
	return cli.ExitOK
}

func (r *completeRunner) printProxyView(v netproxy.ProxyConfigView) {
	fmt.Fprintf(r.stdout, "enabled=%t\tactive=%s\tbypass_lan=%t\tproxy_lan_hub=%t\tbypass_hosts=%d\n",
		v.Enabled, emptyDashCLI(v.ActiveProfileID), v.BypassPrivateLAN, v.ProxyForLANHub, len(v.BypassHosts))
	for _, p := range v.Profiles {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s:%d\thas_password=%t\n", p.ID, p.Name, p.Type, p.Host, p.Port, p.HasPassword)
	}
}

func emptyDashCLI(s string) string {
	if strings.TrimSpace(s) == "" {
		return "—"
	}
	return strings.TrimSpace(s)
}
