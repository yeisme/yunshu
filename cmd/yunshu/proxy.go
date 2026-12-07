package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"yunshu/internal/app"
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
	return r.subDispatch(ctx, "proxy", args, map[string]subHandler{
		"status":  func(_ context.Context, a []string) int { return r.proxyStatus(a) },
		"config":  func(_ context.Context, a []string) int { return r.proxyStatus(a) },
		"save":    func(_ context.Context, a []string) int { return r.proxySave(a) },
		"delete":  func(_ context.Context, a []string) int { return r.proxyDelete(a) },
		"enable":  func(_ context.Context, a []string) int { return r.proxyToggle(a, true, false) },
		"disable": func(_ context.Context, a []string) int { return r.proxyToggle(a, false, false) },
		"use":     func(_ context.Context, a []string) int { return r.proxyToggle(a, true, true) },
		"bypass":  func(_ context.Context, a []string) int { return r.proxyBypass(a) },
		"test":    r.proxyTest,
	})
}

func (r *completeRunner) emitProxyView(cfg netproxy.ProxyConfig, scope string, refs ...string) int {
	v := cfg.View()
	return r.emitOrPrint(v, scope, func() {
		fmt.Fprintf(r.stdout, "enabled=%t\tactive=%s\tbypass_lan=%t\tproxy_lan_hub=%t\tbypass_hosts=%d\n", v.Enabled, emptyDashCLI(v.ActiveProfileID), v.BypassPrivateLAN, v.ProxyForLANHub, len(v.BypassHosts))
		for _, p := range v.Profiles {
			fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s:%d\thas_password=%t\n", p.ID, p.Name, p.Type, p.Host, p.Port, p.HasPassword)
		}
	}, refs...)
}

func (r *completeRunner) proxyErr(err error, profs ...netproxy.ProxyProfile) int {
	if errors.Is(err, netproxy.ErrProfileNotFound) {
		return r.fail(app.NewError(app.CodeNotFound, false, err.Error()))
	}
	return r.fail(app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err, profs...)))
}

func (r *completeRunner) withProxyConfig(fn func(*netproxy.Store, netproxy.ProxyConfig) int) int {
	st, err := r.openProxyStore()
	if err != nil {
		return r.fail(err)
	}
	cfg, err := st.Load()
	if err != nil {
		return r.fail(app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}
	return fn(st, cfg)
}

func (r *completeRunner) proxyStatus(args []string) int {
	return r.runFlags("proxy", "proxy status", args, nil, 0, nil, func(*flag.FlagSet) int {
		return r.withProxyConfig(func(_ *netproxy.Store, cfg netproxy.ProxyConfig) int { return r.emitProxyView(cfg, "proxy.status") })
	})
}

func (r *completeRunner) proxySave(args []string) int {
	var req netproxy.SaveProxyProfileRequest
	var ptype string
	bools := map[string]bool{"clear-password": true, "activate": true}
	return r.runFlags("proxy", "proxy save", normalizeSpaceBoolFlags(args, bools), bools, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&req.ID, "id", "", "id")
		fs.StringVar(&req.Name, "name", "", "name")
		fs.StringVar(&ptype, "type", "", "type")
		fs.StringVar(&req.Host, "host", "", "host")
		fs.IntVar(&req.Port, "port", 0, "port")
		fs.StringVar(&req.Username, "username", "", "user")
		fs.StringVar(&req.Password, "password", "", "pass")
		fs.BoolVar(&req.ClearPassword, "clear-password", false, "clear")
		fs.BoolVar(&req.SetActive, "activate", false, "activate")
	}, func(*flag.FlagSet) int {
		if req.Password != "" && req.ClearPassword {
			return r.invalid("proxy save 参数无效")
		}
		req.Type = netproxy.ProxyType(ptype)
		st, err := r.openProxyStore()
		if err != nil {
			return r.fail(err)
		}
		cfg, saved, err := st.SaveProfile(req)
		if err != nil {
			return r.proxyErr(err)
		}
		return r.emitProxyView(cfg, "proxy.save", saved.ID)
	})
}

func (r *completeRunner) proxyDelete(args []string) int {
	var id string
	return r.runFlags("proxy", "proxy delete", args, nil, -1, func(fs *flag.FlagSet) { fs.StringVar(&id, "id", "", "id") }, func(fs *flag.FlagSet) int {
		targetID, err := resolveIDFlagOrArg(id, "id", fs)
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
		return r.emitProxyView(cfg, "proxy.delete", targetID)
	})
}

func (r *completeRunner) proxyToggle(args []string, enabled, requireID bool) int {
	name := "disable"
	if requireID {
		name = "use"
	} else if enabled {
		name = "enable"
	}
	var id string
	return r.runFlags("proxy", "proxy "+name, args, nil, -1, func(fs *flag.FlagSet) {
		if enabled {
			fs.StringVar(&id, "id", "", "id")
		}
	}, func(fs *flag.FlagSet) int {
		var targetID string
		var err error
		if requireID {
			if targetID, err = resolveIDFlagOrArg(id, "id", fs); err != nil {
				return r.fail(err)
			}
		} else if fs.NArg() != 0 {
			return r.invalid("proxy " + name + " 不接受位置参数")
		}
		return r.withProxyConfig(func(st *netproxy.Store, cfg netproxy.ProxyConfig) int {
			activeID := cfg.ActiveProfileID
			if requireID {
				activeID = targetID
			} else if strings.TrimSpace(id) != "" {
				activeID = strings.TrimSpace(id)
			}
			updated, err := st.UpdateSettings(netproxy.UpdateProxySettingsRequest{Enabled: enabled, ActiveProfileID: activeID, BypassPrivateLAN: cfg.BypassPrivateLAN, BypassHosts: cfg.BypassHosts, ProxyForLANHub: cfg.ProxyForLANHub})
			if err != nil {
				return r.proxyErr(err, cfg.Profiles...)
			}
			if requireID {
				return r.emitProxyView(updated, "proxy.use", targetID)
			}
			return r.emitProxyView(updated, "proxy."+name)
		})
	})
}

func (r *completeRunner) proxyBypass(args []string) int {
	var bypassLAN, proxyLAN bool
	var hostsRaw string
	bools := map[string]bool{"bypass-private-lan": true, "proxy-for-lan-hub": true}
	return r.runFlags("proxy", "proxy bypass", normalizeSpaceBoolFlags(args, bools), bools, 0, func(fs *flag.FlagSet) {
		fs.BoolVar(&bypassLAN, "bypass-private-lan", true, "bypass LAN")
		fs.StringVar(&hostsRaw, "bypass-hosts", "", "hosts")
		fs.BoolVar(&proxyLAN, "proxy-for-lan-hub", false, "proxy LAN")
	}, func(fs *flag.FlagSet) int {
		seen := visitedFlags(fs)
		return r.withProxyConfig(func(st *netproxy.Store, cfg netproxy.ProxyConfig) int {
			req := netproxy.UpdateProxySettingsRequest{Enabled: cfg.Enabled, ActiveProfileID: cfg.ActiveProfileID, BypassPrivateLAN: cfg.BypassPrivateLAN, BypassHosts: cfg.BypassHosts, ProxyForLANHub: cfg.ProxyForLANHub}
			if seen["bypass-private-lan"] {
				req.BypassPrivateLAN = bypassLAN
			}
			if seen["proxy-for-lan-hub"] {
				req.ProxyForLANHub = proxyLAN
			}
			if seen["bypass-hosts"] {
				if req.BypassHosts = splitCSVFlags(hostsRaw); req.BypassHosts == nil {
					req.BypassHosts = []string{}
				}
			}
			updated, err := st.UpdateSettings(req)
			if err != nil {
				return r.proxyErr(err, cfg.Profiles...)
			}
			return r.emitProxyView(updated, "proxy.bypass")
		})
	})
}

func (r *completeRunner) proxyTest(ctx context.Context, args []string) int {
	var id, ptype, host, user, pass, targetURL string
	var port int
	var forLAN bool
	bools := map[string]bool{"for-lan-hub": true}
	return r.runFlags("proxy", "proxy test", normalizeSpaceBoolFlags(args, bools), bools, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&id, "id", "", "id")
		fs.StringVar(&ptype, "type", "", "type")
		fs.StringVar(&host, "host", "", "host")
		fs.IntVar(&port, "port", 0, "port")
		fs.StringVar(&user, "username", "", "user")
		fs.StringVar(&pass, "password", "", "pass")
		fs.StringVar(&targetURL, "target-url", "", "target")
		fs.BoolVar(&forLAN, "for-lan-hub", false, "for lan")
	}, func(fs *flag.FlagSet) int {
		seen := visitedFlags(fs)
		isAdhoc := seen["type"] || seen["host"] || seen["port"] || seen["username"] || seen["password"]
		if isAdhoc && seen["id"] {
			return r.invalid("--id 不能与临时代理参数同时使用")
		}
		runProbe := func(cfg netproxy.ProxyConfig) int {
			res, err := netproxy.ProbeProxy(ctx, cfg, netproxy.TestProxyRequest{ProfileID: strings.TrimSpace(id), TargetURL: targetURL, ForLANHub: forLAN}, r.clock)
			if err != nil {
				return r.proxyErr(err, cfg.Profiles...)
			}
			return r.emitOrPrint(res, "proxy.test", func() {
				fmt.Fprintf(r.stdout, "ok=%t\troute=%s\thost=%s\tproxy=%s\tstatus=%d\tlatency=%dms", res.OK, res.RouteDecision, emptyDashCLI(res.TargetHost), emptyDashCLI(res.ProxySummary), res.StatusCode, res.LatencyMs)
				if res.Error != "" {
					fmt.Fprintf(r.stdout, "\terror=%s", res.Error)
				}
				fmt.Fprintln(r.stdout)
			})
		}
		if isAdhoc {
			prof := netproxy.ProxyProfile{ID: "__adhoc__", Name: "adhoc", Type: netproxy.ProxyType(ptype), Host: host, Port: port, Username: user, Password: pass}
			val, err := netproxy.NormalizeAndValidateProfile(prof)
			if err != nil {
				return r.proxyErr(err, prof)
			}
			cfg := netproxy.DefaultConfig()
			cfg.Enabled, cfg.ActiveProfileID, cfg.Profiles = true, "__adhoc__", []netproxy.ProxyProfile{val}
			return runProbe(cfg)
		}
		return r.withProxyConfig(func(_ *netproxy.Store, cfg netproxy.ProxyConfig) int { return runProbe(cfg) })
	})
}

func emptyDashCLI(s string) string {
	if t := strings.TrimSpace(s); t != "" {
		return t
	}
	return "—"
}
