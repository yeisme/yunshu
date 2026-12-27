package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/importsvc"
	"yunshu/internal/model"
	"yunshu/internal/rpcgateway"
	"yunshu/internal/store"
	"yunshu/internal/synchub"
)

type runConfig struct {
	stdin     io.Reader
	stdout    io.Writer
	stderr    io.Writer
	getenv    func(string) string
	clock     func() time.Time
	storeOpts []synchub.StoreOption
	onReady   func(addr string, mgr *synchub.Manager)
}

func defaultRunConfig() runConfig {
	return runConfig{
		stdin:  os.Stdin,
		stdout: os.Stdout,
		stderr: os.Stderr,
		getenv: os.Getenv,
		clock:  func() time.Time { return time.Now().In(model.Shanghai) },
	}
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	os.Exit(runWithConfig(ctx, os.Args[1:], defaultRunConfig()))
}

func runWithConfig(ctx context.Context, args []string, cfg runConfig) int {
	if cfg.stdout == nil {
		cfg.stdout = io.Discard
	}
	if cfg.stderr == nil {
		cfg.stderr = io.Discard
	}
	if cfg.getenv == nil {
		cfg.getenv = func(string) string { return "" }
	}
	if cfg.clock == nil {
		cfg.clock = func() time.Time { return time.Now().In(model.Shanghai) }
	}
	if len(args) == 0 {
		printUsage(cfg.stderr)
		return 2
	}

	switch args[0] {
	case "init":
		return cmdInit(ctx, args[1:], cfg)
	case "serve":
		return cmdServe(ctx, args[1:], cfg)
	case "qr":
		return cmdQR(ctx, args[1:], cfg)
	case "devices":
		return cmdDevices(ctx, args[1:], cfg)
	case "passwd":
		return cmdPasswd(ctx, args[1:], cfg)
	case "tokens":
		return cmdTokens(ctx, args[1:], cfg)
	case "self-update":
		return cmdSelfUpdate(ctx, args[1:], cfg)
	case "version":
		fmt.Fprintf(cfg.stdout, "yunshud %s\n", synchub.ServiceVersion)
		return 0
	case "-h", "--help", "help":
		printUsage(cfg.stdout)
		return 0
	default:
		fmt.Fprintf(cfg.stderr, "unknown subcommand %q\n", args[0])
		printUsage(cfg.stderr)
		return 2
	}
}

func printUsage(w io.Writer) {
	fmt.Fprintln(w, `yunshud — Yunshu Personal E2EE Sync Hub & Optional Web Gateway

Usage:
  yunshud init    [--data-dir DIR] [--password-file FILE] [--listen :8787] [--public-url URL] [--hub-name NAME] [--enable-web] [--tls-self-signed]
  yunshud serve   [--data-dir DIR] [--listen :8787] [--public-url URL] [--hub-name NAME] [--enable-web] [--ledger-db PATH] [--web-dist DIR] [--allowed-origins CSV] [--allow-legacy-plaintext-login] [--tls-cert FILE --tls-key FILE] [--tls-self-signed] [--print-qr]
  yunshud qr      [--data-dir DIR] [--public-url URL] [--listen :8787]
  yunshud devices list|revoke [--data-dir DIR] [--json] [<device_id>]
  yunshud passwd  [--data-dir DIR] [--password-file FILE]
  yunshud tokens  create|list|revoke [options]
  yunshud self-update [--check] [--channel stable|beta] [--yes] [--mirror URL] [--restart]
  yunshud version`)
}

func envOrDefault(getenv func(string) string, key, def string) string {
	if v := strings.TrimSpace(getenv(key)); v != "" {
		return v
	}
	return def
}

func envBool(getenv func(string) string, key string, def bool) bool {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return def
	}
	return b
}

func parseCSVList(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func defaultDataDir(getenv func(string) string) string {
	if v := strings.TrimSpace(getenv("YUNSHU_DATA_DIR")); v != "" {
		return v
	}
	return "./yunshu-hub-data"
}

func readPasswordInput(passwordFile string, stdin io.Reader, prompt string, stderr io.Writer) (string, error) {
	if strings.TrimSpace(passwordFile) != "" {
		raw, err := os.ReadFile(strings.TrimSpace(passwordFile))
		if err != nil {
			return "", fmt.Errorf("read password file: %w", err)
		}
		pw := strings.TrimRight(string(raw), "\r\n")
		if strings.TrimSpace(pw) == "" {
			return "", errors.New("password file is empty")
		}
		return pw, nil
	}
	if stdin == nil {
		return "", errors.New("password required: pass --password-file or YUNSHU_PASSWORD_FILE")
	}
	if stderr != nil {
		fmt.Fprint(stderr, prompt)
	}
	scanner := bufio.NewScanner(stdin)
	if !scanner.Scan() {
		if err := scanner.Err(); err != nil {
			return "", err
		}
		return "", errors.New("no password provided on stdin; pass --password-file or YUNSHU_PASSWORD_FILE")
	}
	pw := strings.TrimRight(scanner.Text(), "\r\n")
	if strings.TrimSpace(pw) == "" {
		return "", errors.New("password cannot be empty")
	}
	return pw, nil
}

func cmdInit(ctx context.Context, args []string, cfg runConfig) int {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	fs.SetOutput(cfg.stderr)
	dataDir := fs.String("data-dir", defaultDataDir(cfg.getenv), "hub data directory")
	passwordFile := fs.String("password-file", envOrDefault(cfg.getenv, "YUNSHU_PASSWORD_FILE", ""), "file containing vault master password")
	listen := fs.String("listen", envOrDefault(cfg.getenv, "YUNSHU_LISTEN", ":8787"), "HTTP listen address")
	publicURL := fs.String("public-url", envOrDefault(cfg.getenv, "YUNSHU_PUBLIC_URL", ""), "public URL advertised in pairing QR")
	hubName := fs.String("hub-name", "Yunshu Personal Hub", "display name for this hub")
	enableWeb := fs.Bool("enable-web", envBool(cfg.getenv, "YUNSHU_ENABLE_WEB", false), "enable authenticated Web/PWA gateway")
	tlsSelfSigned := fs.Bool("tls-self-signed", envBool(cfg.getenv, "YUNSHU_TLS_SELF_SIGNED", false), "generate self-signed TLS certificate")
	separateE2EE := fs.Bool("separate-e2ee", false, "enable separate E2EE passphrase salt")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	pw, err := readPasswordInput(*passwordFile, cfg.stdin, "Enter vault master password: ", cfg.stderr)
	if err != nil {
		fmt.Fprintf(cfg.stderr, "error: %v\n", err)
		return 1
	}

	hostCfg := synchub.HostConfig{
		DataDir:       *dataDir,
		ListenAddr:    *listen,
		PublicURL:     *publicURL,
		HubName:       *hubName,
		WebEnabled:    *enableWeb,
		TLSSelfSigned: *tlsSelfSigned,
	}
	mgr, err := synchub.NewManager(hostCfg, cfg.clock, synchub.WithManagerStoreOptions(cfg.storeOpts...))
	if err != nil {
		fmt.Fprintf(cfg.stderr, "error: %v\n", err)
		return 1
	}
	defer mgr.Stop(context.Background())

	if *tlsSelfSigned {
		if _, _, _, err := synchub.EnsureSelfSignedTLS(filepath.Join(*dataDir, "tls"), nil, nil, cfg.clock); err != nil {
			fmt.Fprintf(cfg.stderr, "error generating TLS cert: %v\n", err)
			return 1
		}
	}

	if _, err := mgr.SetPassword(ctx, pw, *separateE2EE); err != nil {
		fmt.Fprintf(cfg.stderr, "error initializing vault: %v\n", err)
		return 1
	}
	info, err := mgr.PairingInfo(ctx)
	if err != nil {
		fmt.Fprintf(cfg.stderr, "error generating pairing info: %v\n", err)
		return 1
	}
	fmt.Fprintf(cfg.stdout, "Initialized vault %s (%s)\n", info.Payload.HubID, info.Payload.HubName)
	fmt.Fprintf(cfg.stdout, "URLs: %s\n", strings.Join(info.Payload.URLs, ", "))
	fmt.Fprintf(cfg.stdout, "Pairing URI: %s\n\n%s", info.URI, info.QRASCII)
	return 0
}

func cmdServe(ctx context.Context, args []string, cfg runConfig) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(cfg.stderr)
	dataDir := fs.String("data-dir", defaultDataDir(cfg.getenv), "hub data directory")
	passwordFile := fs.String("password-file", envOrDefault(cfg.getenv, "YUNSHU_PASSWORD_FILE", ""), "optional password file to initialize uninitialized vault")
	listen := fs.String("listen", envOrDefault(cfg.getenv, "YUNSHU_LISTEN", ":8787"), "HTTP listen address")
	publicURL := fs.String("public-url", envOrDefault(cfg.getenv, "YUNSHU_PUBLIC_URL", ""), "public URL advertised in pairing QR")
	hubName := fs.String("hub-name", "Yunshu Personal Hub", "display name for this hub")
	enableWeb := fs.Bool("enable-web", envBool(cfg.getenv, "YUNSHU_ENABLE_WEB", false), "enable authenticated Web/PWA gateway (default false)")
	ledgerDB := fs.String("ledger-db", envOrDefault(cfg.getenv, "YUNSHU_LEDGER_DB", ""), "optional SQLite ledger DB path for Web gateway & Shortcuts quick-capture")
	webDist := fs.String("web-dist", envOrDefault(cfg.getenv, "YUNSHU_WEB_DIST", "./web/dist"), "static web/dist directory when --enable-web=true")
	allowedOriginsRaw := fs.String("allowed-origins", envOrDefault(cfg.getenv, "YUNSHU_ALLOWED_ORIGINS", ""), "optional comma-separated list of explicit CORS allowed origins")
	allowLegacyPlaintext := fs.Bool("allow-legacy-plaintext-login", envBool(cfg.getenv, "YUNSHU_ALLOW_LEGACY_PLAINTEXT_LOGIN", false), "allow legacy plaintext password pairing on /v1/vault/pair (default false)")
	tlsCert := fs.String("tls-cert", "", "TLS certificate PEM file")
	tlsKey := fs.String("tls-key", "", "TLS private key PEM file")
	tlsSelfSigned := fs.Bool("tls-self-signed", envBool(cfg.getenv, "YUNSHU_TLS_SELF_SIGNED", false), "generate/use self-signed TLS certificate")
	printQR := fs.Bool("print-qr", false, "print pairing URI and terminal QR on startup")
	updateCacheMaxMB := fs.Int64("update-cache-max-mb", 512, "max disk LRU cache size (MiB) for /v1/updates/* proxy (0 disables)")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	allowedOrigins := parseCSVList(*allowedOriginsRaw)
	hostCfg := synchub.HostConfig{
		DataDir:       *dataDir,
		ListenAddr:    *listen,
		PublicURL:     *publicURL,
		HubName:       *hubName,
		WebEnabled:    *enableWeb,
		TLSSelfSigned: *tlsSelfSigned,
		TLSCertPath:   *tlsCert,
		TLSKeyPath:    *tlsKey,
	}
	handlerOpts := synchub.HandlerOptions{
		AllowLegacyPlaintextLogin: *allowLegacyPlaintext,
		AllowedOrigins:            allowedOrigins,
	}
	if *updateCacheMaxMB > 0 {
		handlerOpts.UpdateProxy = synchub.NewUpdateProxy(synchub.UpdateProxyConfig{
			CacheDir:      filepath.Join(*dataDir, "update-cache"),
			MaxCacheBytes: (*updateCacheMaxMB) << 20,
			Clock:         cfg.clock,
		})
	}
	mgr, err := synchub.NewManager(
		hostCfg,
		cfg.clock,
		synchub.WithManagerStoreOptions(cfg.storeOpts...),
		synchub.WithManagerHandlerOptions(handlerOpts),
	)
	if err == nil && *updateCacheMaxMB <= 0 {
		mgr.HubHandler().SetUpdateProxy(nil)
	}
	if err != nil {
		fmt.Fprintf(cfg.stderr, "error: %v\n", err)
		return 1
	}

	_, metaErr := mgr.Store().GetMeta(ctx)
	if errors.Is(metaErr, synchub.ErrVaultNotInit) {
		if strings.TrimSpace(*passwordFile) != "" {
			pw, perr := readPasswordInput(*passwordFile, nil, "", cfg.stderr)
			if perr != nil {
				_ = mgr.Stop(context.Background())
				fmt.Fprintf(cfg.stderr, "error: %v\n", perr)
				return 1
			}
			if _, serr := mgr.SetPassword(ctx, pw, false); serr != nil {
				_ = mgr.Stop(context.Background())
				fmt.Fprintf(cfg.stderr, "error: %v\n", serr)
				return 1
			}
		} else {
			_ = mgr.Stop(context.Background())
			fmt.Fprintln(cfg.stderr, "error: vault is not initialized; run `yunshud init` first or provide --password-file / YUNSHU_PASSWORD_FILE")
			return 1
		}
	} else if metaErr != nil {
		_ = mgr.Stop(context.Background())
		fmt.Fprintf(cfg.stderr, "error: %v\n", metaErr)
		return 1
	} else {
		if serr := mgr.SetWebEnabled(ctx, *enableWeb); serr != nil {
			_ = mgr.Stop(context.Background())
			fmt.Fprintf(cfg.stderr, "error: %v\n", serr)
			return 1
		}
	}

	var ledgerProv *ledgerHostProvider
	if strings.TrimSpace(*ledgerDB) != "" {
		lp, lerr := newLedgerHostProvider(*ledgerDB, *dataDir, cfg.clock)
		if lerr != nil {
			_ = mgr.Stop(context.Background())
			fmt.Fprintf(cfg.stderr, "error opening ledger DB: %v\n", lerr)
			return 1
		}
		ledgerProv = lp
		defer ledgerProv.Close()

		ledgerProv.desktop.SetSyncHostDataDir(func() (string, error) { return *dataDir, nil })
		ledgerProv.desktop.AttachSyncHostManager(mgr, *dataDir)

		mgr.AttachShortcutsQuickCapture(func(callCtx context.Context, text, idempotencyKey string) (synchub.ShortcutsQuickCaptureResponse, error) {
			curStore, serr := ledgerProv.Store()
			if serr != nil || curStore == nil {
				return synchub.ShortcutsQuickCaptureResponse{}, fmt.Errorf("%w: ledger is not attached", synchub.ErrNotFound)
			}
			qcFn, qerr := rpcgateway.NewShortcutsQuickCaptureHandler(curStore, cfg.clock)
			if qerr != nil {
				return synchub.ShortcutsQuickCaptureResponse{}, qerr
			}
			resp, herr := qcFn(callCtx, text, idempotencyKey)
			if herr == nil {
				ledgerProv.desktop.WidgetsInvalidate("shortcuts")
			}
			return resp, herr
		})
		mgr.HubHandler().SetWidgetSnapshotProvider(ledgerProv.desktop.WidgetsHTTPSnapshot)
		if structured, serr := rpcgateway.NewDynamicQuickCaptureStructuredHandler(ledgerProv.Store, cfg.clock); serr == nil {
			mgr.HubHandler().SetQuickCaptureStructured(func(callCtx context.Context, req synchub.QuickCaptureV2Request, caller synchub.CallerIdentity) (synchub.QuickCaptureV2Response, error) {
				resp, herr := structured(callCtx, req, caller)
				if herr == nil {
					ledgerProv.desktop.WidgetsInvalidate("shortcuts")
				}
				return resp, herr
			})
		}
		if rerr := mgr.AttachRemoteHost(synchub.RemoteHostConfig{
			LedgerProvider: func(ctx context.Context) (*app.App, *store.Store, error) {
				curSt, serr := ledgerProv.Store()
				if serr != nil || curSt == nil {
					return nil, nil, serr
				}
				a := app.New(curSt, app.WithClock(cfg.clock), app.WithConfig(app.Config{
					DefaultCurrency:   "CNY",
					DefaultEntrypoint: "ui",
					DefaultActorType:  "user",
					DefaultActorID:    "yunshud-owner",
				}))
				return a, curSt, nil
			},
			AgentVaultDir:  ledgerProv.AgentVaultDir(),
			DBPath:         ledgerProv.DefaultDBPath(),
			ProxyDir:       *dataDir,
			AllowedOrigins: allowedOrigins,
		}); rerr != nil {
			_ = mgr.Stop(context.Background())
			fmt.Fprintf(cfg.stderr, "error wiring remote host router: %v\n", rerr)
			return 1
		}

		if *enableWeb {
			gw, gerr := rpcgateway.New(ledgerProv, rpcgateway.GatewayOptions{
				DistDir:        *webDist,
				RequireAuth:    true,
				AuthFunc:       mgr.HubHandler().AuthenticateRequest,
				AllowReset:     false,
				AllowedOrigins: allowedOrigins,
				Events:         mgr.Broker(),
			})
			if gerr != nil {
				_ = mgr.Stop(context.Background())
				fmt.Fprintf(cfg.stderr, "error creating rpcgateway: %v\n", gerr)
				return 1
			}
			mgr.AttachGateway(gw)
		}
	} else if *enableWeb {
		// Even without a ledger DB, expose static SPA + auth-protected RPC health stub when --enable-web=true
		gw := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				if _, aerr := mgr.HubHandler().AuthenticateRequest(r); aerr != nil {
					synchub.WriteError(w, http.StatusUnauthorized, synchub.CodeAuthInvalid, "authentication required")
					return
				}
				synchub.WriteError(w, http.StatusNotFound, synchub.CodeNotFound, "ledger DB is not attached on this server")
				return
			}
			synchub.WriteError(w, http.StatusNotFound, synchub.CodeNotFound, "ledger DB is not attached")
		})
		mgr.AttachGateway(gw)
	}

	if err := mgr.Start(ctx); err != nil {
		_ = mgr.Stop(context.Background())
		fmt.Fprintf(cfg.stderr, "error starting server: %v\n", err)
		return 1
	}

	fmt.Fprintf(cfg.stdout, "yunshud listening on %s (web_enabled=%v)\n", mgr.BoundAddr(), *enableWeb)
	if *printQR {
		if info, err := mgr.PairingInfo(ctx); err == nil {
			fmt.Fprintf(cfg.stdout, "Pairing URI: %s\n\n%s", info.URI, info.QRASCII)
		}
	}
	if cfg.onReady != nil {
		cfg.onReady(mgr.BoundAddr(), mgr)
	}

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := mgr.Stop(shutdownCtx); err != nil {
		fmt.Fprintf(cfg.stderr, "shutdown error: %v\n", err)
		return 1
	}
	return 0
}

func cmdQR(ctx context.Context, args []string, cfg runConfig) int {
	fs := flag.NewFlagSet("qr", flag.ContinueOnError)
	fs.SetOutput(cfg.stderr)
	dataDir := fs.String("data-dir", defaultDataDir(cfg.getenv), "hub data directory")
	publicURL := fs.String("public-url", envOrDefault(cfg.getenv, "YUNSHU_PUBLIC_URL", ""), "public URL advertised in pairing QR")
	listen := fs.String("listen", envOrDefault(cfg.getenv, "YUNSHU_LISTEN", ":8787"), "listen address for port discovery")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	mgr, err := synchub.NewManager(synchub.HostConfig{
		DataDir:    *dataDir,
		ListenAddr: *listen,
		PublicURL:  *publicURL,
	}, cfg.clock, synchub.WithManagerStoreOptions(cfg.storeOpts...))
	if err != nil {
		fmt.Fprintf(cfg.stderr, "error: %v\n", err)
		return 1
	}
	defer mgr.Stop(context.Background())

	info, err := mgr.PairingInfo(ctx)
	if err != nil {
		fmt.Fprintf(cfg.stderr, "error: %v\n", err)
		return 1
	}
	fmt.Fprintf(cfg.stdout, "Pairing URI: %s\n\n%s", info.URI, info.QRASCII)
	return 0
}

func cmdDevices(ctx context.Context, args []string, cfg runConfig) int {
	if len(args) == 0 {
		fmt.Fprintln(cfg.stderr, "usage: yunshud devices list|revoke [--data-dir DIR] [--json] [<device_id>]")
		return 2
	}
	sub := args[0]
	fs := flag.NewFlagSet("devices", flag.ContinueOnError)
	fs.SetOutput(cfg.stderr)
	dataDir := fs.String("data-dir", defaultDataDir(cfg.getenv), "hub data directory")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}

	mgr, err := synchub.NewManager(synchub.HostConfig{DataDir: *dataDir}, cfg.clock, synchub.WithManagerStoreOptions(cfg.storeOpts...))
	if err != nil {
		fmt.Fprintf(cfg.stderr, "error: %v\n", err)
		return 1
	}
	defer mgr.Stop(context.Background())

	switch sub {
	case "list":
		devices, err := mgr.ListDevices(ctx)
		if err != nil {
			fmt.Fprintf(cfg.stderr, "error: %v\n", err)
			return 1
		}
		if *asJSON {
			enc := json.NewEncoder(cfg.stdout)
			enc.SetIndent("", "  ")
			_ = enc.Encode(synchub.DevicesResponse{Devices: devices})
			return 0
		}
		if len(devices) == 0 {
			fmt.Fprintln(cfg.stdout, "No paired devices.")
			return 0
		}
		for _, d := range devices {
			fmt.Fprintf(cfg.stdout, "%s\t%s\t%s\t%s\tlast_seen=%s\n", d.DeviceID, d.Status, d.Platform, d.DeviceName, d.LastSeenAt)
		}
		return 0
	case "revoke":
		if fs.NArg() != 1 {
			fmt.Fprintln(cfg.stderr, "usage: yunshud devices revoke [--data-dir DIR] <device_id>")
			return 2
		}
		deviceID := fs.Arg(0)
		if err := mgr.RevokeDevice(ctx, deviceID); err != nil {
			fmt.Fprintf(cfg.stderr, "error: %v\n", err)
			return 1
		}
		if *asJSON {
			_ = json.NewEncoder(cfg.stdout).Encode(map[string]any{"ok": true, "device_id": deviceID, "status": "revoked"})
		} else {
			fmt.Fprintf(cfg.stdout, "Revoked device %s\n", deviceID)
		}
		return 0
	default:
		fmt.Fprintf(cfg.stderr, "unknown devices subcommand %q\n", sub)
		return 2
	}
}

func cmdPasswd(ctx context.Context, args []string, cfg runConfig) int {
	fs := flag.NewFlagSet("passwd", flag.ContinueOnError)
	fs.SetOutput(cfg.stderr)
	dataDir := fs.String("data-dir", defaultDataDir(cfg.getenv), "hub data directory")
	passwordFile := fs.String("password-file", envOrDefault(cfg.getenv, "YUNSHU_PASSWORD_FILE", ""), "file containing new vault password")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	pw, err := readPasswordInput(*passwordFile, cfg.stdin, "Enter new vault password: ", cfg.stderr)
	if err != nil {
		fmt.Fprintf(cfg.stderr, "error: %v\n", err)
		return 1
	}

	mgr, err := synchub.NewManager(synchub.HostConfig{DataDir: *dataDir}, cfg.clock, synchub.WithManagerStoreOptions(cfg.storeOpts...))
	if err != nil {
		fmt.Fprintf(cfg.stderr, "error: %v\n", err)
		return 1
	}
	defer mgr.Stop(context.Background())

	if err := mgr.Store().RotatePassword(ctx, pw); err != nil {
		fmt.Fprintf(cfg.stderr, "error rotating password: %v\n", err)
		return 1
	}
	fmt.Fprintln(cfg.stdout, "Vault password updated and active sessions revoked.")
	return 0
}

func cmdTokens(ctx context.Context, args []string, cfg runConfig) int {
	if len(args) == 0 {
		fmt.Fprintln(cfg.stderr, "usage: yunshud tokens create|list|revoke")
		return 2
	}
	fs := flag.NewFlagSet("tokens", flag.ContinueOnError)
	fs.SetOutput(cfg.stderr)
	dataDir := fs.String("data-dir", defaultDataDir(cfg.getenv), "hub data directory")
	switch args[0] {
	case "create":
		label := fs.String("label", "", "token label")
		scopes := fs.String("scope", "", "comma-separated scopes")
		force := fs.Bool("force-masked", false, "force masking")
		ttl := fs.Int("ttl-days", 180, "TTL days")
		if err := fs.Parse(args[1:]); err != nil {
			return 2
		}
		if strings.TrimSpace(*label) == "" {
			fmt.Fprintln(cfg.stderr, "error: --label is required")
			return 2
		}
		mgr, err := synchub.NewManager(synchub.HostConfig{DataDir: *dataDir}, cfg.clock, synchub.WithManagerStoreOptions(cfg.storeOpts...))
		if err != nil {
			fmt.Fprintf(cfg.stderr, "error: %v\n", err)
			return 1
		}
		defer mgr.Stop(context.Background())
		var requestedScopes []string
		if strings.TrimSpace(*scopes) != "" {
			requestedScopes = strings.Split(*scopes, ",")
			for i, scope := range requestedScopes {
				if strings.TrimSpace(scope) == "quick-capture:write" {
					requestedScopes[i] = synchub.ScopeCaptureConfirm
				}
			}
		}
		out, err := mgr.Store().CreateAutomationToken(ctx, synchub.CreateAutomationTokenRequest{Label: *label, Scopes: requestedScopes, ForceMasked: *force, TTLDays: func() *int { v := *ttl; return &v }()}, "")
		if err != nil {
			fmt.Fprintf(cfg.stderr, "error: %v\n", err)
			return 1
		}
		fmt.Fprintln(cfg.stdout, out.Token)
		fmt.Fprintln(cfg.stderr, "请立即保存令牌（明文只显示一次）")
		return 0
	case "list":
		if err := fs.Parse(args[1:]); err != nil {
			return 2
		}
		mgr, err := synchub.NewManager(synchub.HostConfig{DataDir: *dataDir}, cfg.clock, synchub.WithManagerStoreOptions(cfg.storeOpts...))
		if err != nil {
			return 1
		}
		defer mgr.Stop(context.Background())
		list, err := mgr.Store().ListAutomationTokens(ctx)
		if err != nil {
			return 1
		}
		if err := json.NewEncoder(cfg.stdout).Encode(list); err != nil {
			return 1
		}
		return 0
	case "revoke":
		if err := fs.Parse(args[1:]); err != nil {
			return 2
		}
		tokenID := strings.TrimSpace(fs.Arg(0))
		if tokenID == "" {
			return 2
		}
		mgr, err := synchub.NewManager(synchub.HostConfig{DataDir: *dataDir}, cfg.clock, synchub.WithManagerStoreOptions(cfg.storeOpts...))
		if err != nil {
			return 1
		}
		defer mgr.Stop(context.Background())
		if err := mgr.Store().RevokeAutomationToken(ctx, tokenID); err != nil {
			fmt.Fprintf(cfg.stderr, "error: %v\n", err)
			return 1
		}
		return 0
	default:
		return 2
	}
}

type ledgerHostProvider struct {
	mu            sync.RWMutex
	st            *store.Store
	importer      *importsvc.Importer
	desktop       *desktop.Service
	clock         func() time.Time
	defaultDBPath string
	profilesDir   string
	agentVaultDir string
}

func newLedgerHostProvider(dbPath, dataDir string, clock func() time.Time) (*ledgerHostProvider, error) {
	absDB, err := filepath.Abs(strings.TrimSpace(dbPath))
	if err != nil {
		return nil, err
	}
	st, err := store.OpenStore(absDB)
	if err != nil {
		return nil, err
	}
	p := &ledgerHostProvider{
		st:            st,
		importer:      importsvc.NewImporter(st),
		clock:         clock,
		defaultDBPath: absDB,
		profilesDir:   filepath.Join(dataDir, "profiles"),
		agentVaultDir: filepath.Join(dataDir, "agent-vault"),
	}
	p.desktop = desktop.New(p, desktop.WithAgentVaultDir(func() (string, error) {
		return p.agentVaultDir, nil
	}))
	return p, nil
}

func (p *ledgerHostProvider) Close() {
	if p.desktop != nil {
		_ = p.desktop.Close()
	}
	p.mu.Lock()
	st := p.st
	p.st = nil
	p.mu.Unlock()
	if st != nil {
		_ = st.Close()
	}
}

func (p *ledgerHostProvider) Clock() func() time.Time { return p.clock }
func (p *ledgerHostProvider) Store() (*store.Store, error) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.st, nil
}
func (p *ledgerHostProvider) Importer() *importsvc.Importer {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.importer
}
func (p *ledgerHostProvider) Desktop() *desktop.Service    { return p.desktop }
func (p *ledgerHostProvider) Dataset() string              { return desktop.DatasetReal }
func (p *ledgerHostProvider) ProfilesDir() string          { return p.profilesDir }
func (p *ledgerHostProvider) DefaultDBPath() string        { return p.defaultDBPath }
func (p *ledgerHostProvider) AgentVaultDir() string        { return p.agentVaultDir }
func (p *ledgerHostProvider) WorkspaceDescription() string { return "云枢个人云端账本" }
func (p *ledgerHostProvider) IsolatedDB() bool             { return false }
func (p *ledgerHostProvider) ValidateDBPath(string) error  { return nil }
func (p *ledgerHostProvider) SwitchStore(dbPath string) error {
	next, err := store.OpenStore(dbPath)
	if err != nil {
		return err
	}
	p.mu.Lock()
	old := p.st
	p.st = next
	p.importer = importsvc.NewImporter(next)
	p.mu.Unlock()
	if old != nil && old != next {
		_ = old.Close()
	}
	return nil
}
func (p *ledgerHostProvider) Workspace() (desktop.WorkspaceStatus, error) {
	st, _ := p.Store()
	n := 0
	if st != nil {
		n, _ = st.CountEntries()
	}
	return desktop.WorkspaceStatus{
		Dataset: desktop.DatasetReal,
		AsOf:    p.clock().In(model.Shanghai).Format(time.RFC3339),
		Datasets: []model.DatasetInfo{{
			Key:         desktop.DatasetReal,
			Label:       "本地账本",
			Description: p.WorkspaceDescription(),
			EntryCount:  n,
		}},
	}, nil
}
