package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/synchub"
)

func runServeCommand(ctx context.Context, args []string, globalJSON bool, clock func() time.Time, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)
	addr := fs.String("addr", synchub.DefaultListenAddr, "LAN listen address (e.g. 0.0.0.0:8787)")
	hubDir := fs.String("hub-dir", "", "directory for sync-hub.db and sync_hub.json (defaults to user config dir)")
	jsonFlag := fs.Bool("json", globalJSON, "emit hub status as JSON")
	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return cli.ExitOK
		}
		return cli.ExitInvalidInput
	}

	dir := strings.TrimSpace(*hubDir)
	if dir == "" {
		if cfgDir, err := os.UserConfigDir(); err == nil && strings.TrimSpace(cfgDir) != "" {
			dir = filepath.Join(cfgDir, "Yunshu")
		} else {
			dir = "."
		}
	}
	if clock == nil {
		clock = func() time.Time { return time.Now().In(model.Shanghai) }
	}

	mgr := synchub.NewManager(dir, clock)
	st, err := mgr.Start(strings.TrimSpace(*addr))
	if err != nil {
		if *jsonFlag {
			_ = json.NewEncoder(stderr).Encode(map[string]any{
				"ok":    false,
				"error": err.Error(),
			})
		} else {
			fmt.Fprintf(stderr, "yunshu serve: %v\n", err)
		}
		return cli.ExitInvalidInput
	}
	primaryURL := ""
	if len(st.ReachableURLs) > 1 {
		primaryURL = st.ReachableURLs[1]
	} else if len(st.ReachableURLs) == 1 {
		primaryURL = st.ReachableURLs[0]
	}
	pairingURI, pairingErr := synchub.EncodePairingURI(synchub.PairingPayload{
		Version: 1,
		HubURL:  primaryURL,
		HubName: "Yunshu LAN Hub",
	})

	if *jsonFlag {
		_ = json.NewEncoder(stdout).Encode(st)
	} else {
		fmt.Fprintf(stdout, "云枢 LAN E2E 同步中枢已启动 (%s)\n", st.BoundAddr)
		fmt.Fprintf(stdout, "中枢密文库: %s\n", st.HubDBPath)
		fmt.Fprintln(stdout, "局域网可访问地址:")
		for _, u := range st.ReachableURLs {
			fmt.Fprintf(stdout, "  - %s\n", u)
		}
		if pairingErr == nil {
			fmt.Fprintf(stdout, "Pairing URI: %s\n", pairingURI)
		}
		fmt.Fprintln(stdout, "按 Ctrl+C 停止服务。")
	}

	sigCtx, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	<-sigCtx.Done()

	if err := mgr.Stop(); err != nil {
		fmt.Fprintf(stderr, "yunshu serve shutdown error: %v\n", err)
		return cli.ExitInvalidInput
	}
	return cli.ExitOK
}
