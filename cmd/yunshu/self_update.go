package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"yunshu/internal/cli"
	"yunshu/internal/store"
	"yunshu/internal/updater"
)

type selfUpdateOptions struct {
	pubKeyB64      string
	currentVersion string
	targetExecPath string
	mcpExecPath    string
	skipDBBackup   bool
}

type selfUpdateReport struct {
	CurrentVersion string   `json:"current_version"`
	LatestVersion  string   `json:"latest_version"`
	Channel        string   `json:"channel"`
	Source         string   `json:"source"`
	UpdateNeeded   bool     `json:"update_needed"`
	Applied        bool     `json:"applied"`
	BackupPath     string   `json:"backup_path,omitempty"`
	UpdatedPaths   []string `json:"updated_paths,omitempty"`
	Notes          string   `json:"notes,omitempty"`
	Message        string   `json:"message"`
}

func runSelfUpdateCommand(ctx context.Context, args []string, dbPath string, jsonOut bool, stdout, stderr io.Writer) int {
	return runSelfUpdateWithOptions(ctx, args, dbPath, jsonOut, stdout, stderr, selfUpdateOptions{})
}

func runSelfUpdateWithOptions(
	ctx context.Context,
	args []string,
	dbPath string,
	jsonOut bool,
	stdout, stderr io.Writer,
	opts selfUpdateOptions,
) int {
	fs := flag.NewFlagSet("self-update", flag.ContinueOnError)
	fs.SetOutput(stderr)
	checkOnly := fs.Bool("check", false, "仅检查更新，不下载替换二进制")
	channelRaw := fs.String("channel", "stable", "更新通道：stable | beta")
	yes := fs.Bool("yes", false, "确认下载、验签并原子替换可执行文件")
	withMCP := fs.Bool("with-mcp", false, "同步更新同目录下的 yunshu-mcp 可执行文件")
	mirror := fs.String("mirror", "", "可选自定义静态镜像地址")
	hubURL := fs.String("hub", "", "可选已配对云枢中枢地址（用于加速缓存代理）")
	hubToken := fs.String("hub-token", "", "可选云枢中枢设备 Bearer Token")
	jsonFlag := fs.Bool("json", jsonOut, "以 JSON 输出结果")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return cli.ExitOK
		}
		return cli.ExitInvalidInput
	}
	if *jsonFlag {
		jsonOut = true
	}

	pubKeyB64 := strings.TrimSpace(opts.pubKeyB64)
	if pubKeyB64 == "" {
		pubKeyB64 = updater.DefaultPublicKey
	}
	pub, err := updater.ParsePublicKey(pubKeyB64)
	if err != nil {
		return emitSelfUpdateErr(err, jsonOut, stdout, stderr)
	}
	currentVer := strings.TrimSpace(opts.currentVersion)
	if currentVer == "" {
		currentVer = updater.EngineVersion
	}

	ch := updater.NormalizeChannel(*channelRaw)
	src := updater.NewDualUpdateSource(updater.SourceConfig{
		GitHubRepo:    updater.DefaultGitHubRepo,
		HubBaseURL:    strings.TrimSpace(*hubURL),
		HubAuthToken:  strings.TrimSpace(*hubToken),
		MirrorBaseURL: strings.TrimSpace(*mirror),
	})

	manifest, err := src.FetchCLIManifest(ctx, ch)
	if err != nil {
		return emitSelfUpdateErr(fmt.Errorf("拉取 CLI 更新清单失败: %w", err), jsonOut, stdout, stderr)
	}
	if err := manifest.VerifyManifestSignature(pub); err != nil {
		return emitSelfUpdateErr(fmt.Errorf("CLI 更新清单 Ed25519 验签失败，已中止: %w", err), jsonOut, stdout, stderr)
	}

	cliKey := updater.BinaryTargetKey("yunshu")
	cliAsset, ok := manifest.Targets[cliKey]
	if !ok {
		return emitSelfUpdateErr(fmt.Errorf("更新清单未包含当前平台目标 %s", cliKey), jsonOut, stdout, stderr)
	}

	needUpdate := updater.CompareVersions(manifest.Version, currentVer) > 0
	report := selfUpdateReport{
		CurrentVersion: currentVer,
		LatestVersion:  manifest.Version,
		Channel:        string(ch),
		Source:         src.LastSourceUsed(),
		UpdateNeeded:   needUpdate,
		Notes:          manifest.Notes,
	}

	if !needUpdate {
		report.Message = fmt.Sprintf("yunshu 当前已是最新版本 v%s", currentVer)
		return emitSelfUpdateOK(report, jsonOut, stdout)
	}
	if *checkOnly || !*yes {
		report.Message = fmt.Sprintf("发现新版本 v%s（当前 v%s），追加 --yes 即可自动备份账本并签名升级", manifest.Version, currentVer)
		return emitSelfUpdateOK(report, jsonOut, stdout)
	}

	// Mandatory pre-update SQLite backup if local ledger DB exists.
	if !opts.skipDBBackup {
		resolvedDB := strings.TrimSpace(dbPath)
		if resolvedDB == "" {
			resolvedDB, _ = cli.DefaultDBPath()
		}
		if resolvedDB != "" && resolvedDB != ":memory:" {
			if stInfo, statErr := os.Stat(resolvedDB); statErr == nil && !stInfo.IsDir() {
				st, openErr := store.OpenStore(resolvedDB)
				if openErr != nil {
					return emitSelfUpdateErr(fmt.Errorf("打开账本创建升级前备份失败: %w", openErr), jsonOut, stdout, stderr)
				}
				rec, bakErr := st.Backup(store.DefaultBackupDir(st.Path()))
				_ = st.Close()
				if bakErr != nil {
					return emitSelfUpdateErr(fmt.Errorf("升级前自动备份失败，已中止更新: %w", bakErr), jsonOut, stdout, stderr)
				}
				report.BackupPath = rec.Path
			}
		}
	}

	targetExec := strings.TrimSpace(opts.targetExecPath)
	if targetExec == "" {
		exe, exeErr := os.Executable()
		if exeErr != nil {
			return emitSelfUpdateErr(fmt.Errorf("定位当前可执行文件失败: %w", exeErr), jsonOut, stdout, stderr)
		}
		if resolved, rErr := filepath.EvalSymlinks(exe); rErr == nil {
			exe = resolved
		}
		targetExec = exe
	}

	if _, err := updater.ApplyBinaryUpdate(ctx, src.Open, targetExec, cliAsset, pub); err != nil {
		return emitSelfUpdateErr(fmt.Errorf("升级 yunshu 失败: %w", err), jsonOut, stdout, stderr)
	}
	report.UpdatedPaths = append(report.UpdatedPaths, targetExec)

	if *withMCP {
		mcpKey := updater.BinaryTargetKey("yunshu-mcp")
		mcpAsset, hasMCP := manifest.Targets[mcpKey]
		if !hasMCP {
			return emitSelfUpdateErr(fmt.Errorf("更新清单未包含 %s", mcpKey), jsonOut, stdout, stderr)
		}
		mcpExec := strings.TrimSpace(opts.mcpExecPath)
		if mcpExec == "" {
			mcpName := "yunshu-mcp"
			if runtime.GOOS == "windows" {
				mcpName += ".exe"
			}
			mcpExec = filepath.Join(filepath.Dir(targetExec), mcpName)
		}
		if _, err := updater.ApplyBinaryUpdate(ctx, src.Open, mcpExec, mcpAsset, pub); err != nil {
			return emitSelfUpdateErr(fmt.Errorf("升级 yunshu-mcp 失败: %w", err), jsonOut, stdout, stderr)
		}
		report.UpdatedPaths = append(report.UpdatedPaths, mcpExec)
	}

	report.Applied = true
	report.Message = fmt.Sprintf("已通过 Ed25519 验签并原子更新至 v%s", manifest.Version)
	return emitSelfUpdateOK(report, jsonOut, stdout)
}

func emitSelfUpdateOK(r selfUpdateReport, jsonOut bool, stdout io.Writer) int {
	if jsonOut {
		enc := json.NewEncoder(stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(r)
		return cli.ExitOK
	}
	fmt.Fprintln(stdout, r.Message)
	if r.BackupPath != "" {
		fmt.Fprintf(stdout, "升级前快照: %s\n", r.BackupPath)
	}
	for _, p := range r.UpdatedPaths {
		fmt.Fprintf(stdout, "已更新: %s\n", p)
	}
	return cli.ExitOK
}

func emitSelfUpdateErr(err error, jsonOut bool, stdout, stderr io.Writer) int {
	if jsonOut {
		_ = json.NewEncoder(stdout).Encode(map[string]any{"error": err.Error()})
		return cli.ExitRetryable
	}
	fmt.Fprintf(stderr, "error: %v\n", err)
	return cli.ExitRetryable
}
