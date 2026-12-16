package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"runtime"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/netproxy"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
)

// syncCustodyFactory returns the TokenCustody used by CLI `yunshu sync` commands.
// CLI invocations are short-lived processes, so persistent OS custody is required
// instead of silently falling back to ephemeral in-memory storage that disappears on exit.
// Tests override this to inject an isolated in-memory custody without touching OS keychains.
var syncCustodyFactory = func() syncclient.TokenCustody {
	return syncclient.DefaultCustody()
}

func (r *completeRunner) cmdSync(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "sync", args, map[string]subHandler{
		"status":    r.syncStatus,
		"pair":      r.syncPair,
		"push-pull": r.syncPushPull,
		"devices":   r.syncDevices,
		"conflicts": r.syncConflicts,
	})
}

func (r *completeRunner) newSyncClient(st *store.Store) (*syncclient.Client, error) {
	proxyProvider := func() netproxy.ProxyConfig {
		if ps, err := r.openProxyStore(); err == nil && ps != nil {
			if cfg, lerr := ps.Load(); lerr == nil {
				return cfg
			}
		}
		return netproxy.DefaultConfig()
	}
	return syncclient.New(st, syncclient.Options{
		ProfileID:     syncclient.DefaultProfileID,
		Custody:       syncCustodyFactory(),
		Clock:         r.clock,
		ProxyProvider: proxyProvider,
	})
}

func (r *completeRunner) withSyncClient(fn func(*syncclient.Client) int) int {
	return r.withStore(func(_ *app.App, st *store.Store) int {
		client, err := r.newSyncClient(st)
		if err != nil {
			return r.syncErr(err)
		}
		return fn(client)
	})
}

func (r *completeRunner) syncErr(err error) int {
	if err == nil {
		return 0
	}
	var ae *app.AppError
	if errors.As(err, &ae) {
		return r.fail(err)
	}
	switch {
	case errors.Is(err, syncclient.ErrDeviceRevoked):
		return r.fail(app.WrapError("YUNSHU_DEVICE_REVOKED", false, err.Error(), err))
	case errors.Is(err, syncclient.ErrAuthInvalid):
		return r.fail(app.WrapError(app.CodeAuthInvalidToken, false, err.Error(), err))
	case errors.Is(err, syncclient.ErrAuthLocked):
		return r.fail(app.WrapError("YUNSHU_AUTH_LOCKED", true, err.Error(), err))
	case errors.Is(err, syncclient.ErrInvalidPairingURI),
		errors.Is(err, syncclient.ErrNotPaired),
		errors.Is(err, syncclient.ErrCertFingerprintMismatch):
		return r.fail(app.WrapError(app.CodeInvalidArgument, false, err.Error(), err))
	case errors.Is(err, syncclient.ErrConflictNotFound):
		return r.fail(app.WrapError(app.CodeNotFound, false, err.Error(), err))
	case errors.Is(err, syncclient.ErrCustodyUnavailable):
		return r.fail(app.WrapError(
			app.CodeStorageUnavailable,
			true,
			"系统密钥链不可用（如 macOS 钥匙串已锁定或当前为无界面会话），无法持久化同步凭据；请先解锁系统钥匙串或在「云枢.app」中完成配对",
			err,
		))
	case errors.Is(err, syncclient.ErrDecryptFailed):
		return r.fail(app.WrapError(app.CodePermissionDenied, false, err.Error(), err))
	default:
		var apiErr *syncclient.APIError
		if errors.As(err, &apiErr) && apiErr.Code != "" {
			retryable := apiErr.StatusCode >= 500 || apiErr.StatusCode == 429
			return r.fail(app.WrapError(apiErr.Code, retryable, apiErr.Error(), err))
		}
		return r.fail(app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err))
	}
}

func readSecretFromFileOrEnv(filePath, envName, label string) (string, error) {
	fp := strings.TrimSpace(filePath)
	en := strings.TrimSpace(envName)
	if fp != "" && en != "" {
		return "", fmt.Errorf("%s 不能同时指定文件与环境变量", label)
	}
	if fp != "" {
		raw, err := os.ReadFile(fp)
		if err != nil {
			return "", fmt.Errorf("读取 %s 文件失败: %w", label, err)
		}
		val := strings.TrimRight(string(raw), "\r\n")
		if strings.TrimSpace(val) == "" {
			return "", fmt.Errorf("%s 文件为空", label)
		}
		return val, nil
	}
	if en != "" {
		val := strings.TrimRight(os.Getenv(en), "\r\n")
		if strings.TrimSpace(val) == "" {
			return "", fmt.Errorf("环境变量 %s 为空或未设置", en)
		}
		return val, nil
	}
	return "", nil
}

func (r *completeRunner) syncStatus(ctx context.Context, args []string) int {
	return r.runFlags("sync", "sync status", args, nil, 0, nil, func(*flag.FlagSet) int {
		return r.withSyncClient(func(client *syncclient.Client) int {
			st, err := client.Status(ctx)
			if err != nil {
				return r.syncErr(err)
			}
			return r.emitOrPrint(st, "sync.status", func() {
				fmt.Fprintf(r.stdout, "mode=%s\tstatus=%s\thub=%s\turl=%s\tdevice=%s\tpending_push=%d\topen_conflicts=%d\tlast_synced=%s\n",
					st.Mode, st.Status, emptyDashCLI(st.HubID), emptyDashCLI(st.HubURL),
					emptyDashCLI(st.DeviceID), st.PendingPushCount, st.OpenConflictsCount, emptyDashCLI(st.LastSyncedAt))
			}, st.HubID)
		})
	})
}

func (r *completeRunner) syncPair(ctx context.Context, args []string) int {
	var hubURL, uri, passwordFile, passwordEnv, e2eeFile, e2eeEnv, deviceName, platform, certFP, pairCode string
	return r.runFlags("sync", "sync pair", args, nil, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&hubURL, "url", "", "sync hub base URL")
		fs.StringVar(&uri, "uri", "", "yunshu-sync://v2 pairing URI")
		fs.StringVar(&passwordFile, "password-file", "", "file containing vault password")
		fs.StringVar(&passwordEnv, "password-env", "", "env var containing vault password")
		fs.StringVar(&e2eeFile, "e2ee-passphrase-file", "", "optional file containing separate E2EE passphrase")
		fs.StringVar(&e2eeEnv, "e2ee-passphrase-env", "", "optional env var containing separate E2EE passphrase")
		fs.StringVar(&deviceName, "device-name", "", "display name for this CLI device")
		fs.StringVar(&platform, "platform", runtime.GOOS, "platform label")
		fs.StringVar(&certFP, "cert-fp", "", "optional sha256:<64-hex> TLS certificate fingerprint")
		fs.StringVar(&pairCode, "pair-code", "", "optional 6-digit LAN pairing approval code")
	}, func(*flag.FlagSet) int {
		if strings.TrimSpace(hubURL) == "" && strings.TrimSpace(uri) == "" {
			return r.invalid("sync pair 需要提供 --url 或 --uri")
		}
		password, err := readSecretFromFileOrEnv(passwordFile, passwordEnv, "密码")
		if err != nil {
			return r.invalid(err.Error())
		}
		if strings.TrimSpace(password) == "" {
			return r.invalid("sync pair 需要通过 --password-file 或 --password-env 提供同步主机密码")
		}
		e2eePass, err := readSecretFromFileOrEnv(e2eeFile, e2eeEnv, "独立 E2EE 口令")
		if err != nil {
			return r.invalid(err.Error())
		}

		cfg := syncclient.PairConfig{
			HubURL:         strings.TrimSpace(hubURL),
			CertFP:         strings.TrimSpace(certFP),
			Password:       password,
			SeparateE2EE:   strings.TrimSpace(e2eePass) != "",
			E2EEPassphrase: e2eePass,
			DeviceName:     strings.TrimSpace(deviceName),
			Platform:       strings.TrimSpace(platform),
			PairCode:       strings.TrimSpace(pairCode),
		}
		if cfg.DeviceName == "" {
			if hn, herr := os.Hostname(); herr == nil && strings.TrimSpace(hn) != "" {
				cfg.DeviceName = hn + " · CLI"
			} else {
				cfg.DeviceName = "Yunshu CLI"
			}
		}
		if strings.TrimSpace(uri) != "" {
			payload, perr := syncclient.ParsePairingURI(uri)
			if perr != nil {
				return r.syncErr(perr)
			}
			cfg.CandidateURLs = append(cfg.CandidateURLs, payload.URLs...)
			if cfg.CertFP == "" {
				cfg.CertFP = payload.CertFP
			}
		}

		return r.withSyncClient(func(client *syncclient.Client) int {
			st, perr := client.Pair(ctx, cfg)
			if perr != nil {
				return r.syncErr(perr)
			}
			return r.emitOrPrint(st, "sync.pair", func() {
				fmt.Fprintf(r.stdout, "paired\thub_id=%s\thub_url=%s\tdevice_id=%s\tstatus=%s\n",
					st.HubID, st.HubURL, st.DeviceID, st.Status)
			}, st.HubID, st.DeviceID)
		})
	})
}

func (r *completeRunner) syncPushPull(ctx context.Context, args []string) int {
	return r.runFlags("sync", "sync push-pull", args, nil, 0, nil, func(*flag.FlagSet) int {
		return r.withSyncClient(func(client *syncclient.Client) int {
			res, err := client.PushPull(ctx)
			if err != nil {
				return r.syncErr(err)
			}
			return r.emitOrPrint(res, "sync.push_pull", func() {
				fmt.Fprintf(r.stdout, "pushed=%d\tpulled=%d\tapplied=%d\tdeferred=%d\treplayed=%d\tconflicts=%d\thead_seq=%d\tsynced_at=%s\n",
					res.PushedCount, res.PulledCount, res.AppliedCount, res.DeferredCount,
					res.ReplayedCount, res.ConflictCount, res.HeadSeq, emptyDashCLI(res.SyncedAt))
			})
		})
	})
}

func (r *completeRunner) syncDevices(ctx context.Context, args []string) int {
	var revokeID string
	return r.runFlags("sync", "sync devices", args, nil, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&revokeID, "revoke", "", "revoke a paired device by device_id")
	}, func(*flag.FlagSet) int {
		return r.withSyncClient(func(client *syncclient.Client) int {
			if id := strings.TrimSpace(revokeID); id != "" {
				if err := client.RevokeDevice(ctx, id); err != nil {
					return r.syncErr(err)
				}
				payload := map[string]any{
					"ok":        true,
					"device_id": id,
					"status":    "revoked",
				}
				return r.emitOrPrint(payload, "sync.devices.revoke", func() {
					fmt.Fprintf(r.stdout, "revoked\tdevice_id=%s\n", id)
				}, id)
			}
			devices, err := client.ListDevices(ctx)
			if err != nil {
				return r.syncErr(err)
			}
			payload := map[string]any{
				"devices": devices,
				"total":   len(devices),
			}
			return r.emitOrPrint(payload, "sync.devices", func() {
				if len(devices) == 0 {
					fmt.Fprintln(r.stdout, "暂无已配对设备")
					return
				}
				for _, d := range devices {
					fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\tcurrent=%t\tlast_seen=%s\n",
						d.DeviceID, d.Status, d.Platform, d.DeviceName, d.Current, emptyDashCLI(d.LastSeenAt))
				}
			})
		})
	})
}

func (r *completeRunner) syncConflicts(ctx context.Context, args []string) int {
	var acceptID string
	return r.runFlags("sync", "sync conflicts", args, nil, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&acceptID, "accept", "", "accept an open conflict by conflict_id")
	}, func(*flag.FlagSet) int {
		return r.withSyncClient(func(client *syncclient.Client) int {
			if id := strings.TrimSpace(acceptID); id != "" {
				updated, err := client.AcceptConflict(ctx, id)
				if err != nil {
					return r.syncErr(err)
				}
				return r.emitOrPrint(updated, "sync.conflicts.accept", func() {
					fmt.Fprintf(r.stdout, "accepted\tconflict_id=%s\tentity=%s/%s\tstatus=%s\n",
						updated.ConflictID, updated.EntityType, updated.EntityID, updated.Status)
				}, updated.ConflictID)
			}
			conflicts, err := client.ListConflicts(ctx)
			if err != nil {
				return r.syncErr(err)
			}
			payload := map[string]any{
				"items": conflicts,
				"total": len(conflicts),
			}
			return r.emitOrPrint(payload, "sync.conflicts", func() {
				if len(conflicts) == 0 {
					fmt.Fprintln(r.stdout, "暂无同步冲突")
					return
				}
				for _, c := range conflicts {
					fmt.Fprintf(r.stdout, "%s\t%s\t%s/%s\tfields=%s\tcreated_at=%s\n",
						c.ConflictID, c.Status, c.EntityType, c.EntityID,
						strings.Join(c.ConflictFields, ","), c.CreatedAt)
				}
			})
		})
	})
}
