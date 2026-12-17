package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/updater"
)

type hubSelfUpdateOptions struct {
	pubKeyB64      string
	currentVersion string
	targetExecPath string
	restartFn      func(ctx context.Context, serviceName string) error
	healthTimeout  time.Duration
	healthInterval time.Duration
}

type hubSelfUpdateReport struct {
	CurrentVersion string `json:"current_version"`
	LatestVersion  string `json:"latest_version"`
	Channel        string `json:"channel"`
	UpdateNeeded   bool   `json:"update_needed"`
	Applied        bool   `json:"applied"`
	RolledBack     bool   `json:"rolled_back,omitempty"`
	BackupPath     string `json:"backup_path,omitempty"`
	HubBackupPath  string `json:"hub_backup_path,omitempty"`
	Message        string `json:"message"`
}

func cmdSelfUpdate(ctx context.Context, args []string, cfg runConfig) int {
	return runHubSelfUpdate(ctx, args, cfg, hubSelfUpdateOptions{})
}

func runHubSelfUpdate(ctx context.Context, args []string, cfg runConfig, opts hubSelfUpdateOptions) int {
	if cfg.getenv == nil {
		cfg.getenv = func(string) string { return "" }
	}
	if cfg.clock == nil {
		cfg.clock = func() time.Time { return time.Time{} }
	}
	fs := flag.NewFlagSet("self-update", flag.ContinueOnError)
	fs.SetOutput(cfg.stderr)
	checkOnly := fs.Bool("check", false, "check for updates without replacing the binary")
	channelRaw := fs.String("channel", "stable", "release channel: stable | beta")
	yes := fs.Bool("yes", false, "download, verify Ed25519 signature, and atomically replace yunshud")
	mirror := fs.String("mirror", "", "optional static update mirror base URL")
	dataDir := fs.String("data-dir", defaultDataDir(cfg.getenv), "hub data directory (backed up before swap if hub.db exists)")
	restart := fs.Bool("restart", false, "restart systemd service after update and auto-rollback if healthz fails")
	serviceName := fs.String("service", "yunshud", "systemd unit name used with --restart")
	healthURL := fs.String("health-url", "http://127.0.0.1:8787/v1/healthz", "healthz probe URL verified after --restart")
	jsonOut := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	pubB64 := strings.TrimSpace(opts.pubKeyB64)
	if pubB64 == "" {
		pubB64 = updater.DefaultPublicKey
	}
	pub, err := updater.ParsePublicKey(pubB64)
	if err != nil {
		return emitHubUpdateErr(err, *jsonOut, cfg)
	}
	currentVer := strings.TrimSpace(opts.currentVersion)
	if currentVer == "" {
		currentVer = updater.EngineVersion
	}

	ch := updater.NormalizeChannel(*channelRaw)
	src := updater.NewDualUpdateSource(updater.SourceConfig{
		GitHubRepo:    updater.DefaultGitHubRepo,
		MirrorBaseURL: strings.TrimSpace(*mirror),
	})

	manifest, err := src.FetchCLIManifest(ctx, ch)
	if err != nil {
		return emitHubUpdateErr(fmt.Errorf("fetch cli-manifest.json: %w", err), *jsonOut, cfg)
	}
	if err := manifest.VerifyManifestSignature(pub); err != nil {
		return emitHubUpdateErr(fmt.Errorf("manifest Ed25519 signature invalid: %w", err), *jsonOut, cfg)
	}

	key := updater.BinaryTargetKey("yunshud")
	asset, ok := manifest.Targets[key]
	if !ok {
		return emitHubUpdateErr(fmt.Errorf("manifest does not contain target %s", key), *jsonOut, cfg)
	}

	needUpdate := updater.CompareVersions(manifest.Version, currentVer) > 0
	rep := hubSelfUpdateReport{
		CurrentVersion: currentVer,
		LatestVersion:  manifest.Version,
		Channel:        string(ch),
		UpdateNeeded:   needUpdate,
	}

	if !needUpdate {
		rep.Message = fmt.Sprintf("yunshud is up to date (v%s)", currentVer)
		return emitHubUpdateOK(rep, *jsonOut, cfg)
	}
	if *checkOnly || !*yes {
		rep.Message = fmt.Sprintf("yunshud v%s available (current v%s); pass --yes to verify and install", manifest.Version, currentVer)
		return emitHubUpdateOK(rep, *jsonOut, cfg)
	}

	// Snapshot hub.db before replacing binary if present.
	if trimmedDir := strings.TrimSpace(*dataDir); trimmedDir != "" {
		hubDB := filepath.Join(trimmedDir, "hub.db")
		if st, statErr := os.Stat(hubDB); statErr == nil && !st.IsDir() {
			ts := cfg.clock().UTC()
			suffix := "latest"
			if !ts.IsZero() {
				suffix = ts.Format("20060102-150405")
			}
			bak := filepath.Join(trimmedDir, fmt.Sprintf("hub.db.pre-update-%s.bak", suffix))
			if err := copyHubFile(hubDB, bak); err != nil {
				return emitHubUpdateErr(fmt.Errorf("snapshot hub.db failed: %w", err), *jsonOut, cfg)
			}
			rep.HubBackupPath = bak
		}
	}

	targetExec := strings.TrimSpace(opts.targetExecPath)
	if targetExec == "" {
		exe, exeErr := os.Executable()
		if exeErr != nil {
			return emitHubUpdateErr(exeErr, *jsonOut, cfg)
		}
		if resolved, rErr := filepath.EvalSymlinks(exe); rErr == nil {
			exe = resolved
		}
		targetExec = exe
	}

	backupBin, err := updater.ApplyBinaryUpdate(ctx, src.Open, targetExec, asset, pub)
	if err != nil {
		return emitHubUpdateErr(fmt.Errorf("apply yunshud update: %w", err), *jsonOut, cfg)
	}
	rep.BackupPath = backupBin
	rep.Applied = true

	if *restart {
		restartFn := opts.restartFn
		if restartFn == nil {
			restartFn = func(rctx context.Context, svc string) error {
				return exec.CommandContext(rctx, "systemctl", "restart", svc).Run()
			}
		}
		if err := restartFn(ctx, *serviceName); err != nil {
			_ = updater.RollbackBinaryUpdate(targetExec, backupBin)
			rep.Applied = false
			rep.RolledBack = true
			return emitHubUpdateErr(fmt.Errorf("systemd restart failed (rolled back): %w", err), *jsonOut, cfg)
		}
		timeout := opts.healthTimeout
		if timeout <= 0 {
			timeout = 15 * time.Second
		}
		interval := opts.healthInterval
		if interval <= 0 {
			interval = 500 * time.Millisecond
		}
		if err := waitHealthzOK(ctx, *healthURL, timeout, interval); err != nil {
			_ = updater.RollbackBinaryUpdate(targetExec, backupBin)
			_ = restartFn(ctx, *serviceName)
			rep.Applied = false
			rep.RolledBack = true
			rep.Message = fmt.Sprintf("healthz check failed after restart; rolled back to v%s: %v", currentVer, err)
			if *jsonOut {
				enc := json.NewEncoder(cfg.stdout)
				enc.SetIndent("", "  ")
				_ = enc.Encode(rep)
			} else {
				fmt.Fprintln(cfg.stderr, rep.Message)
			}
			return 1
		}
	}

	rep.Message = fmt.Sprintf("yunshud verified and updated to v%s", manifest.Version)
	return emitHubUpdateOK(rep, *jsonOut, cfg)
}

func waitHealthzOK(ctx context.Context, rawURL string, timeout, interval time.Duration) error {
	probeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	client := &http.Client{Timeout: 2 * time.Second}
	var lastErr error
	for {
		req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, rawURL, nil)
		if err != nil {
			return err
		}
		resp, err := client.Do(req)
		if err == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
			lastErr = fmt.Errorf("HTTP %d", resp.StatusCode)
		} else {
			lastErr = err
		}
		select {
		case <-probeCtx.Done():
			if lastErr != nil {
				return lastErr
			}
			return probeCtx.Err()
		case <-time.After(interval):
		}
	}
}

func copyHubFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return err
	}
	return out.Close()
}

func emitHubUpdateOK(r hubSelfUpdateReport, jsonOut bool, cfg runConfig) int {
	if jsonOut {
		enc := json.NewEncoder(cfg.stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(r)
		return 0
	}
	fmt.Fprintln(cfg.stdout, r.Message)
	if r.HubBackupPath != "" {
		fmt.Fprintf(cfg.stdout, "hub backup: %s\n", r.HubBackupPath)
	}
	return 0
}

func emitHubUpdateErr(err error, jsonOut bool, cfg runConfig) int {
	if jsonOut {
		_ = json.NewEncoder(cfg.stdout).Encode(map[string]any{"error": err.Error()})
		return 1
	}
	fmt.Fprintf(cfg.stderr, "error: %v\n", err)
	return 1
}
