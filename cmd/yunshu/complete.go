package main

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/obs"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
	"yunshu/internal/widgets"
)

type completeRunner struct {
	auth      *agentauth.AuthenticateResult
	stdout    io.Writer
	stderr    io.Writer
	clock     func() time.Time
	config    app.Config
	dbPath    string
	proxyDir  string
	remoteHub string
	remoteCtx string
	json      bool
	factory   func(string, func() time.Time) (*app.App, func() error, error)
}

type subHandler func(context.Context, []string) int

var completeCache = struct {
	sync.Mutex
	previews map[string]app.AmortizationPreviewResult
	reports  map[string]app.ReportSnapshot
}{previews: map[string]app.AmortizationPreviewResult{}, reports: map[string]app.ReportSnapshot{}}

var groupUsage = map[string]string{
	"profile":      "用法: yunshu profile list | create --name <name> [--icon <icon>] | switch <profile-id>",
	"budget":       "用法: yunshu budget list | set --scope overall|category [--category <id>] [--month default|YYYY-MM] --limit-minor <int64> [--warn-pct 80] | copy --from YYYY-MM --to YYYY-MM [--overwrite] | status [--month YYYY-MM]",
	"annual":       "用法: yunshu annual review [--year YYYY] [--format json|markdown]",
	"subscription": "用法: yunshu subscription list|inspect <id>|change <id> --operation <op> --dry-run|confirm-change <draft-id> --confirm <token>",
	"anomaly":      "用法: yunshu anomaly list|show <id>|triage <id> --disposition <op> --dry-run|confirm <draft-id> --confirm <token>",
	"amortization": "用法: yunshu amortization preview <entry-id> --from <date> --to <date>|apply <preview-hash> --dry-run",
	"investment":   "用法: yunshu investment positions [--as-of]|reconcile <statement> --dry-run",
	"fx":           "用法: yunshu fx list [--base USD] [--quote CNY]|record --base <cur> --quote <cur> --rate-num <n> --rate-den <d> --rate-ref <ref> [--dry-run] [--yes]",
	"balance":      "用法: yunshu balance snapshot|assets|liabilities|health",
	"goals":        "用法: yunshu goals list [--status S]|simulate <goal-id> [--pace-minor N] [--annual-rate F]|coordinate [--income-minor N] [--outflow-minor N]|baseline [get|set --income-minor N --yes|clear --yes]",
	"shock":        "用法: yunshu shock preview [--income-stop-months N] [--one-off-minor N] [--fixed-cost-pct N] [--cut cat]",
	"attachments":  "用法: yunshu attachments list --entity-type <type> --entity-id <id>|add --entity-type <type> --entity-id <id> --role <role> --file <path> [--dry-run] [--yes]|inspect <link-id> [--thumb]",
	"archive":      "用法: yunshu archive candidates [--dir <dir>]|export [--dir <dir>] [--dry-run]|purge [--dir <dir>] [--keep N] [--dry-run] [--yes]|restore --file <archive.ysarchive.zip> --yes",
	"tasks":        "用法: yunshu tasks list|create|update|relink|archive|clear-completed|subtask <add|toggle|archive>",
	"proxy":        "用法: yunshu proxy status|config|save|delete|enable|disable|use|bypass|test",
	"sync":         "用法: yunshu sync status | pair (--url <URL> | --uri <yunshu-sync://v2?...>) (--password-file <FILE> | --password-env <ENV>) [--device-name <NAME>] [--cert-fp <FP>] | push-pull | devices [--revoke <device_id>] | conflicts [--accept <conflict_id>]",
	"login":        "用法: yunshu login --hub <URL|yunshu-sync://v2?...> [--name <ctx>] [--method device|password] [--device-name <NAME>] [--password-file <FILE> | --password-env <ENV>] [--cert-fp <FP>] [--json]",
	"logout":       "用法: yunshu logout [--context <name>] [--all] [--json]",
	"whoami":       "用法: yunshu whoami [--json]",
	"context":      "用法: yunshu context list | use <name|local> | remove <name> [--json]",
	"agent":        "用法: yunshu agent nodes | approvals <list|approve|reject> | routines <list|create|run|pause|resume|runs> | guest-pass <list|create|revoke> | security <status|freeze> | worker --hub <URL> [--node-id <id>] [--name <name>] [--interval 15s] [--once]",
	"report":       "用法: yunshu report daily-check|monthly-review|subscriptions|anomalies|export <report-id> --format markdown|csv|json",
	"audit":        "用法: yunshu audit list|show <audit-id>|verify|diagnostics",
	"ledger":       "用法: yunshu ledger list|add|edit|void|confirm|attach --entry <id> --url <url> [--mode archive|link] [--role receipt]",
	"widgets":      "用法: yunshu widgets refresh [--force] [--timeout 5s] [--json] | status [--check] [--json]",
}

const rootUsage = `yunshu — 云枢本地财务 CLI

命令树:
  auth init|status|pair|pause|resume|rotate|revoke|policy|scopes|export-config
  import statement <file> --format auto|csv|ofx|pdf --dry-run
  ledger list|add|edit|void|confirm|attach
  subscription list|inspect|change|confirm-change
  anomaly list|show|triage|confirm
  amortization preview|apply
  investment positions|reconcile
  report daily-check|monthly-review|subscriptions|anomalies|export
  profile list|create --name <name> [--icon <icon>]|switch <profile-id>
  budget list|set --scope overall|category [--category <id>] [--month default|YYYY-MM] --limit-minor <int64> [--warn-pct 80]|copy|status [--month YYYY-MM]
  annual review [--year YYYY] [--format json|markdown]
  tasks list|create|update|relink|archive|clear-completed|subtask <add|toggle|archive>
  proxy status|save|delete|enable|disable|use|bypass|test
  fx list|record
  balance snapshot|assets|liabilities|health
  goals list|simulate|coordinate|baseline
  shock preview
  attachments list|add|inspect
  archive candidates|export|purge|restore
  self-update [--check] [--channel stable|beta] [--yes] [--with-mcp] [--mirror URL]
  audit list|show|verify|diagnostics
  backup create|list|verify|restore
  backups list (alias) | verify (alias) | restore (alias)
  sync status|pair|push-pull|devices|conflicts
  login --hub <URL|URI> [--name <ctx>] [--method device|password]
  logout [--context <name>] [--all]
  whoami
  context list|use|remove
  agent nodes|approvals|routines|guest-pass|security|worker
  today
  version
  account balances|reconcile|transfer
  invest portfolio|trade|refresh
  tags list|add
  widgets refresh|status

全局选项: --db <path> | --hub <URL> | --context <name> | --json。默认人类可读，--json 输出 Envelope。账目写操作默认只预览，提交需显式 --yes，C 级确认使用 --confirm <token>（远程模式支持 --wait 等待异步审批）。`

func completePreviewCacheKey(dbPath, previewHash string) string {
	p := filepath.Clean(dbPath)
	if abs, err := filepath.Abs(p); err == nil {
		p = abs
	}
	return p + "\x00" + previewHash
}

func (r *completeRunner) previewCacheKey(previewHash string) string {
	p := r.dbPath
	if p == "" {
		p, _ = cli.DefaultDBPath()
	}
	return completePreviewCacheKey(p, previewHash)
}

func runYunshu(ctx context.Context, args []string, opts cli.Options) (code int) {
	remaining, dbPath, proxyDir, remoteHub, remoteCtx, jsonOut, err := completeGlobals(args)
	if err != nil {
		return cli.Run(ctx, args, opts)
	}
	out, errOut := opts.Stdout, opts.Stderr
	if out == nil {
		out = os.Stdout
	}
	if errOut == nil {
		errOut = os.Stderr
	}
	if len(remaining) == 0 || remaining[0] == "--help" || remaining[0] == "help" {
		fmt.Fprintln(out, rootUsage)
		return cli.ExitOK
	}
	group := remaining[0]
	if group == "auth" {
		return runAuthCommandWithRemote(ctx, remaining[1:], out, errOut, remoteHub, remoteCtx, dbPath != "")
	}
	if group == "self-update" {
		return runSelfUpdateCommand(ctx, remaining[1:], dbPath, jsonOut, out, errOut)
	}
	clock := opts.Clock
	if clock == nil {
		clock = func() time.Time { return time.Now().In(model.Shanghai) }
	}
	r := &completeRunner{
		stdout:    out,
		stderr:    errOut,
		clock:     clock,
		config:    opts.AppConfig,
		dbPath:    dbPath,
		proxyDir:  proxyDir,
		remoteHub: remoteHub,
		remoteCtx: remoteCtx,
		json:      jsonOut,
		factory:   opts.AppFactory,
	}
	switch group {
	case "login":
		return r.cmdLogin(ctx, remaining[1:])
	case "logout":
		return r.cmdLogout(ctx, remaining[1:])
	case "whoami":
		return r.cmdWhoami(ctx, remaining[1:])
	case "context":
		if len(remaining) < 2 || remaining[1] == "--help" || remaining[1] == "help" {
			r.usage("context")
			return cli.ExitOK
		}
		return r.cmdContext(ctx, remaining[1:])
	case "agent":
		if len(remaining) < 2 || remaining[1] == "--help" || remaining[1] == "help" {
			r.usage("agent")
			return cli.ExitOK
		}
		return r.cmdAgent(ctx, remaining[1:])
	}

	// Route supported domain commands to the remote Hub without opening any local SQLite file.
	if isRemoteDomainCommand(remaining) {
		target, rErr := r.resolveRemoteTarget()
		if rErr != nil {
			return r.fail(rErr)
		}
		if target.IsRemote {
			if len(remaining) > 1 && (remaining[1] == "--help" || remaining[1] == "help") {
				r.usage(group)
				return cli.ExitOK
			}
			return r.execRemoteDomainCommand(ctx, target, remaining)
		}
	}

	authCode, authRes := enforceCLIAgentAuth(remaining, jsonOut, out, errOut, clock().UTC())
	if authCode != cli.ExitOK {
		return authCode
	}
	r.auth = authRes
	opts.AgentAuthenticated = authRes != nil && authRes.Authenticated
	defer func() {
		if code == cli.ExitOK && isMutatingCLIGroup(remaining[0]) {
			maybeRefreshWidgets(ctx, r, remaining)
		}
	}()
	if dbPath == "" && strings.TrimSpace(os.Getenv("YUNSHU_DB")) == "" && usesActiveProfile(remaining) {
		if r.dbPath, err = activeProfileDB(clock); err != nil {
			return r.fail(err)
		}
	}
	switch group {
	case "account", "invest", "tags":
		return r.cmdV20(ctx, remaining)
	case "backup", "backups", "verify", "restore":
		bArgs := remaining[1:]
		if group == "backups" {
			bArgs = append([]string{"list"}, bArgs...)
		} else if group == "verify" || group == "restore" {
			bArgs = append([]string{group}, bArgs...)
		}
		return runBackupCommand(ctx, bArgs, r.dbPath, jsonOut, out, errOut)
	case "ledger":
		if len(remaining) > 1 && remaining[1] == "attach" {
			return r.cmdLedgerAttach(ctx, remaining[2:])
		}
	case "audit":
		if len(remaining) > 1 && (remaining[1] == "list" || remaining[1] == "show" || remaining[1] == "verify" || remaining[1] == "diagnostics") {
			return r.cmdAudit(ctx, remaining[1:])
		}
	default:
		if fn, ok := r.groupTable()[group]; ok {
			if len(remaining) < 2 || remaining[1] == "--help" || remaining[1] == "help" {
				r.usage(group)
				return cli.ExitOK
			}
			return fn(ctx, remaining[1:])
		}
	}
	if dbPath == "" && r.dbPath != "" {
		args = append(append([]string{}, args...), "--db", r.dbPath)
	}
	return cli.Run(ctx, args, opts)
}

func (r *completeRunner) groupTable() map[string]subHandler {
	return map[string]subHandler{
		"profile":      func(_ context.Context, a []string) int { return r.cmdProfile(a) },
		"budget":       r.cmdBudget,
		"annual":       r.cmdAnnual,
		"subscription": r.cmdSubscription,
		"anomaly":      r.cmdAnomaly,
		"amortization": r.cmdAmortization,
		"investment":   r.cmdInvestment,
		"report":       r.cmdReport,
		"fx":           r.cmdFX,
		"balance":      r.cmdBalance,
		"goals":        r.cmdGoals,
		"shock":        r.cmdShock,
		"attachments":  r.cmdAttachments,
		"archive":      r.cmdArchive,
		"tasks":        r.cmdTasks,
		"proxy":        r.cmdProxy,
		"sync":         r.cmdSync,
		"widgets":      r.cmdWidgets,
	}
}

func isMutatingCLIGroup(group string) bool {
	switch group {
	case "version", "today", "audit", "report", "balance", "shock", "annual", "help", "auth", "proxy", "widgets", "whoami", "context", "login", "logout":
		return false
	default:
		return true
	}
}

func maybeRefreshWidgets(ctx context.Context, r *completeRunner, args []string) {
	if len(args) > 1 {
		switch args[1] {
		case "list", "show", "inspect", "status", "preview", "verify", "diagnostics", "candidates", "export", "balances", "portfolio", "snapshot", "assets", "liabilities", "health", "baseline":
			return
		}
	}
	for _, a := range args[1:] {
		if a == "--dry-run" || strings.HasPrefix(a, "--dry-run=") {
			return
		}
	}
	mode := strings.ToLower(strings.TrimSpace(os.Getenv("YUNSHU_WIDGETS_REFRESH")))
	if mode == "off" || args[0] == "widgets" {
		return
	}
	p, err := r.resolveDBPath()
	if err != nil {
		return
	}
	if mode == "defer" {
		dirtyPath := filepath.Join(filepath.Dir(p), "widgets", widgets.DirtyFileName)
		if err := os.MkdirAll(filepath.Dir(dirtyPath), 0o700); err == nil {
			_ = os.WriteFile(dirtyPath, []byte("dirty\n"), 0o600)
		}
		return
	}
	st, err := store.OpenStore(p)
	if err != nil {
		return
	}
	defer st.Close()
	m, err := widgets.NewManager(st, widgets.ManagerOptions{Clock: r.clock, Producer: widgets.ProducerCLI})
	if err != nil {
		return
	}
	timeout := 3 * time.Second
	if raw := os.Getenv("YUNSHU_WIDGETS_REFRESH_TIMEOUT"); raw != "" {
		if d, e := time.ParseDuration(raw); e == nil && d > 0 {
			if d > 30*time.Second {
				d = 30 * time.Second
			}
			timeout = d
		}
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if _, err = m.RefreshIfChanged(ctx, widgets.RefreshOptions{Trigger: "cli:" + args[0] + func() string {
		if len(args) > 1 {
			return " " + args[1]
		}
		return ""
	}()}); err != nil {
		fmt.Fprintf(r.stderr, "warning: widgets refresh skipped: %v\n", err)
	}
}

func completeGlobals(args []string) ([]string, string, string, string, string, bool, error) {
	var out []string
	var db, proxyDir, hub, ctxName string
	jsonOut := false
	setLog := func(v string) error {
		lvl, err := obs.ParseLevel(v)
		if err != nil {
			return err
		}
		if mgr, mErr := obs.NewManager(obs.Config{Level: lvl, Stderr: os.Stderr, Format: "text"}); mErr == nil {
			obs.SetDefault(mgr)
		}
		return nil
	}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		k, v, hasEq := strings.Cut(arg, "=")
		switch k {
		case "--json":
			if !hasEq {
				jsonOut = true
			} else if v == "true" || v == "false" {
				jsonOut = v == "true"
			} else {
				return nil, "", "", "", "", false, fmt.Errorf("无效布尔值 %q", v)
			}
		case "--db", "--proxy-dir", "--log-level", "--hub", "--context":
			if !hasEq {
				if i+1 >= len(args) {
					return nil, "", "", "", "", false, fmt.Errorf("%s 缺少参数", k)
				}
				i++
				v = args[i]
			}
			switch k {
			case "--db":
				db = v
			case "--proxy-dir":
				proxyDir = v
			case "--hub":
				hub = v
			case "--context":
				ctxName = v
			case "--log-level":
				if err := setLog(v); err != nil {
					return nil, "", "", "", "", false, err
				}
			}
		default:
			out = append(out, arg)
		}
	}
	return out, db, proxyDir, hub, ctxName, jsonOut, nil
}

func (r *completeRunner) now() time.Time { return r.clock().In(model.Shanghai) }

func (r *completeRunner) effectiveConfig() app.Config {
	c := r.config
	if c.DefaultCurrency == "" {
		c.DefaultCurrency = "CNY"
	}
	if c.DefaultEntrypoint == "" {
		c.DefaultEntrypoint = "cli"
	}
	if c.DefaultActorType == "" {
		c.DefaultActorType = "user"
	}
	if c.DefaultActorID == "" {
		c.DefaultActorID = "cli-user"
	}
	return c
}

func (r *completeRunner) open() (*app.App, func() error, error) {
	p, err := r.resolveDBPath()
	if err != nil {
		return nil, nil, err
	}
	if r.factory != nil {
		return r.factory(p, r.clock)
	}
	st, err := store.OpenStore(p)
	if err != nil {
		return nil, nil, err
	}
	return app.New(st, app.WithClock(r.clock), app.WithConfig(r.effectiveConfig()), app.WithLogger(obs.Default().Logger("cli"))), st.Close, nil
}

func (r *completeRunner) withApp(fn func(*app.App) int) int {
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	return fn(a)
}

func (r *completeRunner) withStore(fn func(*app.App, *store.Store) int) int {
	p, err := r.resolveDBPath()
	if err != nil {
		return r.fail(err)
	}
	st, err := store.OpenStore(p)
	if err != nil {
		return r.fail(err)
	}
	defer st.Close()
	a := app.New(st, app.WithClock(r.clock), app.WithConfig(r.effectiveConfig()), app.WithLogger(obs.Default().Logger("cli")))
	return fn(a, st)
}

func (r *completeRunner) subDispatch(ctx context.Context, group string, args []string, subs map[string]subHandler) int {
	if len(args) == 0 || hasCompleteHelp(args[:1]) {
		r.usage(group)
		return cli.ExitOK
	}
	if fn, ok := subs[args[0]]; ok {
		return fn(ctx, args[1:])
	}
	r.usage(group)
	return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 "+group+" 子命令"))
}

func (r *completeRunner) usage(group string) {
	if u, ok := groupUsage[group]; ok {
		fmt.Fprintln(r.stdout, u)
		return
	}
	fmt.Fprintln(r.stdout, groupUsage["report"])
}

func (r *completeRunner) fail(err error) int {
	ae := app.MapError(err)
	if r.json {
		_ = json.NewEncoder(r.stdout).Encode(model.ErrorEnvelope[any](r.now(), "cli", "cli-v1", model.Error{Code: ae.Code, Message: ae.Message, Retryable: ae.Retryable}))
	} else {
		fmt.Fprintf(r.stderr, "error [%s]: %s\n", ae.Code, ae.Message)
	}
	return cli.ExitCodeForError(ae)
}

func (r *completeRunner) emit(data any, scope string, refs ...string) int {
	if !r.json {
		return cli.ExitOK
	}
	if refs == nil {
		refs = []string{}
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return r.fail(err)
	}
	payload := json.RawMessage(raw)
	env := model.Envelope[json.RawMessage]{RequestID: model.NewRequestID(), State: model.StateComplete, Data: &payload, AsOf: r.now().Format(time.RFC3339Nano), Timezone: model.Shanghai.String(), DataScope: scope, Coverage: model.EmptyCoverage(), Formula: "cli-v1", Refs: refs, Warnings: []string{}}
	if err := json.NewEncoder(r.stdout).Encode(env); err != nil {
		return r.fail(err)
	}
	return cli.ExitOK
}

func (r *completeRunner) emitOrPrint(data any, scope string, human func(), refs ...string) int {
	if r.json {
		return r.emit(data, scope, refs...)
	}
	human()
	return cli.ExitOK
}

func (r *completeRunner) reply(data any, err error, scope string, human func(), refs ...string) int {
	if err != nil {
		return r.fail(err)
	}
	return r.emitOrPrint(data, scope, human, refs...)
}

func reorderComplete(args []string, bools map[string]bool) []string {
	var flags, pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if strings.HasPrefix(a, "-") && a != "-" {
			flags = append(flags, a)
			name, _, hasEq := strings.Cut(strings.TrimLeft(a, "-"), "=")
			if !hasEq && !bools[name] && name != "help" && name != "h" && name != "json" && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
		} else {
			pos = append(pos, a)
		}
	}
	return append(flags, pos...)
}

func hasCompleteHelp(args []string) bool {
	for _, a := range args {
		if a == "-h" || a == "--help" {
			return true
		}
	}
	return false
}

func (r *completeRunner) invalid(msg string) int {
	return r.fail(app.NewError(app.CodeInvalidArgument, false, msg))
}

func (r *completeRunner) runFlags(group, name string, args []string, bools map[string]bool, exactArgs int, bind func(*flag.FlagSet), fn func(*flag.FlagSet) int) int {
	fs, done, code := r.parse(group, name, args, bools, bind)
	if done {
		return code
	}
	if exactArgs >= 0 && fs.NArg() != exactArgs {
		return r.invalid(name + " 参数无效")
	}
	return fn(fs)
}

func (r *completeRunner) confirmDraft(ctx context.Context, group, sub string, args []string, kind string, getRev func(*app.App, string) (int, error), apply func(*app.App, string, string, int) int) int {
	var token string
	var rev int
	return r.runFlags(group, group+" "+sub, args, nil, -1, func(fs *flag.FlagSet) {
		fs.StringVar(&token, "confirm", "", "token")
		fs.IntVar(&rev, "revision", 0, "rev")
	}, func(fs *flag.FlagSet) int {
		if fs.NArg() != 1 || token == "" {
			return r.fail(app.NewError(app.CodePermissionDenied, false, sub+" 需要 --confirm <token>"))
		}
		return r.withApp(func(ap *app.App) int {
			target, err := ap.GetWorkflowDraftTarget(ctx, fs.Arg(0), kind)
			if err != nil {
				return r.fail(err)
			}
			if rev <= 0 {
				if rev, err = getRev(ap, target); err != nil {
					return r.fail(err)
				}
			}
			return apply(ap, fs.Arg(0), token, rev)
		})
	})
}

func (r *completeRunner) parse(group, name string, args []string, bools map[string]bool, bind func(*flag.FlagSet)) (*flag.FlagSet, bool, int) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	if bind != nil {
		bind(fs)
	}
	if hasCompleteHelp(args) {
		r.usage(group)
		return fs, true, cli.ExitOK
	}
	if err := fs.Parse(reorderComplete(args, bools)); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			r.usage(group)
			return fs, true, cli.ExitOK
		}
		return fs, true, r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	return fs, false, 0
}

// --- profile ---

func usesActiveProfile(command []string) bool {
	switch command[0] {
	case "profile", "proxy", "version", "-h", "backups", "verify", "restore", "login", "logout", "whoami", "context", "agent":
		return false
	case "backup":
		return len(command) > 1 && command[1] == "create"
	default:
		return true
	}
}

func profileManager(clock func() time.Time) (*profiles.Manager, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	dir = filepath.Join(dir, store.AppName)
	return profiles.NewManager(dir, filepath.Join(dir, "yunshu.db"), clock), nil
}

func activeProfileDB(clock func() time.Time) (string, error) {
	mgr, err := profileManager(clock)
	if err != nil {
		return "", err
	}
	state, err := mgr.List()
	if err != nil {
		return "", err
	}
	for _, p := range state.Profiles {
		if p.ProfileID == state.ActiveProfileID {
			return p.DBPath, checkProfileDB(p)
		}
	}
	return "", fmt.Errorf("找不到当前账本 %q", state.ActiveProfileID)
}

func checkProfileDB(p profiles.ProfileRecord) error {
	if p.IsDefault {
		return nil
	}
	info, err := os.Stat(p.DBPath)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("账本数据库不是普通文件: %s", p.DBPath)
	}
	return nil
}

func (r *completeRunner) cmdProfile(args []string) int {
	sub := args[0]
	var name, icon string
	if sub != "create" && sub != "switch" && sub != "list" {
		return r.invalid("未知 profile 子命令")
	}
	wantArgs := 0
	if sub == "switch" {
		wantArgs = 1
	}
	return r.runFlags("profile", "profile "+sub, args[1:], nil, wantArgs, func(fs *flag.FlagSet) {
		if sub == "create" {
			fs.StringVar(&name, "name", "", "账本名称")
			fs.StringVar(&icon, "icon", "", "账本图标")
		}
	}, func(fs *flag.FlagSet) int {
		mgr, err := profileManager(r.clock)
		if err != nil {
			return r.fail(err)
		}
		if sub == "list" {
			state, err := mgr.List()
			return r.reply(state, err, "profile.list", func() {
				for _, p := range state.Profiles {
					st := ""
					if p.ProfileID == state.ActiveProfileID {
						st = "当前"
					} else if p.ArchivedAt != "" {
						st = "已归档"
					}
					fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\n", p.ProfileID, p.Name, p.Icon, st)
				}
			})
		}
		var p profiles.ProfileRecord
		if sub == "create" {
			p, err = mgr.Create(name, icon)
		} else {
			p, err = mgr.SetActiveWith(fs.Arg(0), checkProfileDB)
		}
		if err != nil {
			if m := err.Error(); strings.HasPrefix(m, "profile name ") || strings.HasPrefix(m, "unknown profile ") || strings.HasSuffix(m, " is archived") {
				return r.invalid(m)
			}
			return r.fail(err)
		}
		return r.emitOrPrint(p, "profile."+sub, func() { fmt.Fprintf(r.stdout, "%s\t%s\t%s\n", p.ProfileID, p.Name, p.Icon) }, p.ProfileID)
	})
}

// --- budget / annual / fx ---

func (r *completeRunner) cmdBudget(ctx context.Context, args []string) int {
	sub := args[0]
	var req app.BudgetUpsertRequest
	var month, fromMonth, toMonth string
	var overwrite bool
	if sub != "list" && sub != "status" && sub != "set" && sub != "copy" {
		return r.invalid("未知 budget 子命令")
	}
	return r.runFlags("budget", "budget "+sub, args[1:], map[string]bool{"overwrite": true}, 0, func(fs *flag.FlagSet) {
		switch sub {
		case "status":
			fs.StringVar(&month, "month", r.now().Format("2006-01"), "YYYY-MM")
		case "set":
			fs.StringVar(&req.Scope, "scope", "", "scope")
			fs.StringVar(&req.CategoryID, "category", "", "cat")
			fs.StringVar(&req.Month, "month", "default", "month")
			fs.Int64Var(&req.LimitMinor, "limit-minor", 0, "limit")
			fs.IntVar(&req.WarnPct, "warn-pct", 80, "warn")
		case "copy":
			fs.StringVar(&fromMonth, "from", "", "from")
			fs.StringVar(&toMonth, "to", "", "to")
			fs.BoolVar(&overwrite, "overwrite", false, "overwrite")
		}
	}, func(*flag.FlagSet) int {
		if sub == "set" && req.WarnPct == 0 {
			return r.invalid("budget 参数无效")
		}
		if r.auth != nil && len(r.auth.AccountIDs) > 0 {
			return r.fail(app.NewError(app.CodePermissionDenied, false, "预算需要完整账本的访问权限"))
		}
		printB := func(b app.BudgetItem) {
			fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\t预警 %d%%\t启用=%t\n", b.BudgetID, b.Month, b.Scope, b.CategoryID, cli.FormatMinor(b.LimitMinor, "CNY"), b.WarnPct, b.Enabled)
		}
		return r.withApp(func(a *app.App) int {
			switch sub {
			case "list":
				items, err := a.ListBudgets(ctx)
				return r.reply(map[string]any{"items": items, "total": len(items)}, err, "budget.list", func() {
					for _, b := range items {
						printB(b)
					}
					fmt.Fprintf(r.stdout, "共 %d 项预算\n", len(items))
				})
			case "set":
				saved, err := a.UpsertBudget(ctx, req)
				return r.reply(saved, err, "budget.set", func() { printB(saved) }, saved.BudgetID)
			case "copy":
				res, err := a.CopyMonthBudgets(ctx, app.CopyMonthBudgetsRequest{FromMonth: fromMonth, ToMonth: toMonth, Overwrite: overwrite})
				return r.reply(res, err, "budget.copy", func() {
					fmt.Fprintf(r.stdout, "已从 %s 复制 %d 项预算至 %s（跳过 %d 项）\n", res.FromMonth, res.CopiedCount, res.ToMonth, res.SkippedCount)
				})
			default:
				rep, err := a.BudgetStatus(ctx, month)
				return r.reply(rep, err, "budget.status", func() {
					fmt.Fprintf(r.stdout, "%s 预算：%d 项预警，%d 项超支\n", rep.Month, rep.WarningCount, rep.ExceededCount)
					pp := func(label string, p app.BudgetProgress) {
						fmt.Fprintf(r.stdout, "%s\t已用 %s / %s\t剩余 %s\t%s\n", label, cli.FormatMinor(p.SpentMinor, "CNY"), cli.FormatMinor(p.LimitMinor, "CNY"), cli.FormatMinor(p.RemainingMinor, "CNY"), p.Status)
					}
					if rep.Overall != nil {
						pp("总预算", *rep.Overall)
					}
					for _, p := range rep.Categories {
						pp(p.CategoryName, p)
					}
				})
			}
		})
	})
}

func (r *completeRunner) cmdAnnual(ctx context.Context, args []string) int {
	if args[0] != "review" {
		return r.invalid("未知 annual 子命令")
	}
	var year int
	var format string
	defFmt := "markdown"
	if r.json {
		defFmt = "json"
	}
	return r.runFlags("annual", "annual review", args[1:], nil, 0, func(fs *flag.FlagSet) {
		fs.IntVar(&year, "year", r.now().Year(), "YYYY")
		fs.StringVar(&format, "format", defFmt, "json|markdown")
	}, func(*flag.FlagSet) int {
		if format != "json" && format != "markdown" {
			return r.invalid("annual review 接受 --year YYYY 和 --format json|markdown")
		}
		if format == "json" {
			r.json = true
		}
		if r.auth != nil && len(r.auth.AccountIDs) > 0 {
			return r.fail(app.NewError(app.CodePermissionDenied, false, "年鉴需要完整账本的访问权限"))
		}
		return r.withApp(func(a *app.App) int {
			rep, err := a.BuildAnnualReview(ctx, year)
			if err != nil {
				return r.fail(err)
			}
			if format == "markdown" {
				return r.emitOrPrint(map[string]string{"markdown": rep.Markdown}, "annual.review", func() { _, _ = io.WriteString(r.stdout, rep.Markdown) })
			}
			if r.auth != nil && r.auth.Authenticated && !r.auth.AllowSensitive {
				for i := range rep.TopMerchants {
					rep.TopMerchants[i].Merchant = "[redacted]"
				}
			}
			return r.emit(rep, "annual.review")
		})
	})
}

func (r *completeRunner) cmdFX(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "fx", args, map[string]subHandler{
		"list": func(ctx context.Context, a []string) int {
			var base, quote string
			return r.runFlags("fx", "fx list", a, nil, 0, func(fs *flag.FlagSet) {
				fs.StringVar(&base, "base", "", "base")
				fs.StringVar(&quote, "quote", "", "quote")
			}, func(*flag.FlagSet) int {
				return r.withApp(func(ap *app.App) int {
					snaps, err := ap.ListFXSnapshots(ctx, base, quote)
					return r.reply(snaps, err, "fx.list", func() {
						for _, s := range snaps {
							fmt.Fprintf(r.stdout, "%s\t%s/%s\t%d/%d\t%s\t%s\n", s.SnapshotID, s.BaseCurrency, s.QuoteCurrency, s.RateNum, s.RateDen, s.RateRef, s.RateTimestamp)
						}
						fmt.Fprintf(r.stdout, "共 %d 条\n", len(snaps))
					})
				})
			})
		},
		"record": func(ctx context.Context, a []string) int {
			var req app.FXSnapshotWriteRequest
			var dry, yes bool
			return r.runFlags("fx", "fx record", a, map[string]bool{"dry-run": true, "yes": true}, 0, func(fs *flag.FlagSet) {
				fs.StringVar(&req.BaseCurrency, "base", "", "base")
				fs.StringVar(&req.QuoteCurrency, "quote", "", "quote")
				fs.Int64Var(&req.RateNum, "rate-num", 0, "num")
				fs.Int64Var(&req.RateDen, "rate-den", 0, "den")
				fs.StringVar(&req.RateRef, "rate-ref", "", "ref")
				fs.StringVar(&req.RateTimestamp, "rate-timestamp", "", "ts")
				fs.Int64Var(&req.StaleAfterSeconds, "stale-after", 86400, "stale")
				fs.StringVar(&req.IdempotencyKey, "idempotency-key", "", "key")
				fs.StringVar(&req.Reason, "reason", "", "reason")
				fs.BoolVar(&dry, "dry-run", false, "dry")
				fs.BoolVar(&yes, "yes", false, "yes")
			}, func(*flag.FlagSet) int {
				if strings.TrimSpace(req.BaseCurrency) == "" || strings.TrimSpace(req.QuoteCurrency) == "" || req.RateNum <= 0 || req.RateDen <= 0 || strings.TrimSpace(req.RateRef) == "" || req.StaleAfterSeconds <= 0 {
					return r.invalid("fx record 参数无效")
				}
				if strings.TrimSpace(req.RateTimestamp) == "" {
					req.RateTimestamp = r.now().UTC().Format(time.RFC3339)
				}
				if strings.TrimSpace(req.IdempotencyKey) == "" {
					req.IdempotencyKey = cli.NewIdempotencyKey("fx-record", r.now())
				}
				if dry || !yes {
					prev := map[string]any{"dry_run": true, "action": app.ActionFXSnapshotRecord, "base_currency": req.BaseCurrency, "quote_currency": req.QuoteCurrency, "rate_num": req.RateNum, "rate_den": req.RateDen, "rate_ref": req.RateRef, "rate_timestamp": req.RateTimestamp, "stale_after_seconds": req.StaleAfterSeconds, "idempotency_key": req.IdempotencyKey}
					return r.emitOrPrint(prev, "fx.record; dry_run=true", func() {
						fmt.Fprintf(r.stdout, "[DRY-RUN] 将记录 %s/%s 汇率 %d/%d（%s）。未落库。\n", req.BaseCurrency, req.QuoteCurrency, req.RateNum, req.RateDen, req.RateRef)
					})
				}
				return r.withApp(func(ap *app.App) int {
					req.ActorType, req.ActorID, req.Entrypoint = "user", "cli-user", "cli"
					res, err := ap.RecordFXSnapshot(ctx, req)
					return r.reply(res, err, "fx.record", func() { fmt.Fprintf(r.stdout, "汇率快照 %s 已记录，审计 %s\n", res.SnapshotID, res.AuditID) }, res.SnapshotID, res.AuditID)
				})
			})
		},
	})
}

// --- subscription / anomaly / amortization / investment / report / audit ---

func (r *completeRunner) cmdSubscription(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "subscription", args, map[string]subHandler{
		"list": func(ctx context.Context, a []string) int {
			var q app.SubscriptionQuery
			return r.runFlags("subscription", "subscription list", a, nil, -1, func(fs *flag.FlagSet) {
				fs.StringVar(&q.Status, "status", "", "status")
				fs.StringVar(&q.RenewsBefore, "renews-before", "", "ts")
				fs.StringVar(&q.Merchant, "merchant", "", "merchant")
				fs.StringVar(&q.Cursor, "cursor", "", "cursor")
				fs.IntVar(&q.PageSize, "page-size", 50, "size")
			}, func(*flag.FlagSet) int {
				return r.withApp(func(ap *app.App) int {
					res, err := ap.QuerySubscriptions(ctx, q)
					return r.reply(res, err, "subscription.list", func() {
						for _, s := range res.Items {
							fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\tv%d\n", s.SubscriptionID, s.MerchantName, derefString(s.PlanName), cli.FormatOptionalMinor(s.PriceMinor, s.Currency), s.LifecycleStatus, s.Revision)
						}
						fmt.Fprintf(r.stdout, "共 %d 条\n", res.Total)
					})
				})
			})
		},
		"inspect": func(ctx context.Context, a []string) int {
			if len(a) != 1 {
				return r.invalid("inspect 需要 subscription id")
			}
			return r.withApp(func(ap *app.App) int {
				s, err := ap.GetSubscription(ctx, a[0])
				return r.reply(s, err, "subscription.inspect", func() {
					fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\tv%d\n", s.SubscriptionID, s.MerchantName, derefString(s.PlanName), cli.FormatOptionalMinor(s.PriceMinor, s.Currency), s.LifecycleStatus, s.Revision)
				}, s.SubscriptionID)
			})
		},
		"change": func(ctx context.Context, a []string) int {
			var op, eff, reason, plan, amount, period, idem string
			var pending, dry, yes bool
			return r.runFlags("subscription", "subscription change", a, map[string]bool{"dry-run": true, "yes": true, "pending-end": true}, 1, func(fs *flag.FlagSet) {
				fs.StringVar(&op, "operation", "", "op")
				fs.StringVar(&eff, "effective-at", "", "eff")
				fs.StringVar(&reason, "reason", "", "reason")
				fs.StringVar(&plan, "plan-name", "", "plan")
				fs.StringVar(&amount, "amount", "", "amount")
				fs.StringVar(&period, "billing-period", "", "period")
				fs.StringVar(&idem, "idempotency-key", "", "key")
				fs.BoolVar(&pending, "pending-end", false, "pending")
				fs.BoolVar(&dry, "dry-run", false, "dry")
				fs.BoolVar(&yes, "yes", false, "yes")
			}, func(fs *flag.FlagSet) int {
				if strings.TrimSpace(op) == "" {
					return r.invalid("change 需要 id 和 --operation")
				}
				return r.withApp(func(ap *app.App) int {
					cur, err := ap.GetSubscription(ctx, fs.Arg(0))
					if err != nil {
						return r.fail(err)
					}
					price, err := parseOptionalAmount(amount)
					if err != nil {
						return r.fail(err)
					}
					if idem == "" {
						idem = cli.NewIdempotencyKey("subscription-change", r.now())
					}
					if strings.TrimSpace(eff) == "" {
						eff = r.now().Format(time.RFC3339)
					}
					if strings.TrimSpace(reason) == "" {
						reason = "CLI subscription change"
					}
					if dry || !yes {
						p := map[string]any{"dry_run": true, "action": app.ActionSubscriptionDraftChange, "subscription_id": fs.Arg(0), "operation": op, "expected_revision": cur.Revision, "before": cur, "price_minor": price, "plan_name": plan, "billing_period": period, "pending_end": pending, "idempotency_key": idem}
						return r.emitOrPrint(p, "subscription.change; dry_run=true", func() {
							fmt.Fprintf(r.stdout, "[DRY-RUN] 将对订阅 %s 执行 %s，当前 v%d。未落库。\n", fs.Arg(0), op, cur.Revision)
						}, fs.Arg(0))
					}
					var planPtr *string
					if strings.TrimSpace(plan) != "" {
						planPtr = &plan
					}
					res, err := ap.DraftSubscriptionChange(ctx, app.SubscriptionChangeDraftRequest{SubscriptionID: fs.Arg(0), Operation: op, EffectiveAt: eff, Reason: reason, IdempotencyKey: idem, PlanName: planPtr, PriceMinor: price, BillingPeriod: period, PendingEnd: &pending, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
					return r.reply(res, err, "subscription.change", func() {
						fmt.Fprintf(r.stdout, "草稿 %s 已创建，revision=%d。请使用 --confirm <token> 确认。\n", res.ChangeDraftID, res.ExpectedRevision)
					}, res.ChangeDraftID, res.AuditID)
				})
			})
		},
		"confirm-change": func(ctx context.Context, a []string) int {
			return r.confirmDraft(ctx, "subscription", "confirm-change", a, "subscription_change",
				func(ap *app.App, target string) (int, error) {
					s, err := ap.GetSubscription(ctx, target)
					return s.Revision, err
				},
				func(ap *app.App, id, tok string, rev int) int {
					res, err := ap.ConfirmSubscriptionChange(ctx, app.ConfirmSubscriptionChangeRequest{ChangeDraftID: id, ConfirmationToken: tok, ExpectedRevision: rev, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
					return r.reply(res, err, "subscription.confirm-change", func() {
						fmt.Fprintf(r.stdout, "已确认订阅变更 %s，状态 %s，审计 %s\n", res.SubscriptionID, res.LifecycleEvent.After.LifecycleStatus, res.AuditID)
					}, res.SubscriptionID, res.AuditID)
				})
		},
	})
}

func (r *completeRunner) findAnomaly(ctx context.Context, a *app.App, id string) (model.EventCase, error) {
	for cursor := ""; ; {
		res, e := a.QueryAnomalies(ctx, app.AnomalyQuery{Status: "all", Cursor: cursor, PageSize: 500})
		if e != nil {
			return model.EventCase{}, e
		}
		for _, v := range res.Items {
			if v.CaseID == id {
				return v, nil
			}
		}
		if res.NextCursor == nil || *res.NextCursor == "" {
			return model.EventCase{}, app.NewError(app.CodeNotFound, false, "找不到异常 "+id)
		}
		cursor = *res.NextCursor
	}
}

func (r *completeRunner) cmdAnomaly(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "anomaly", args, map[string]subHandler{
		"list": func(ctx context.Context, a []string) int {
			var q app.AnomalyQuery
			return r.runFlags("anomaly", "anomaly list", a, nil, -1, func(fs *flag.FlagSet) {
				fs.StringVar(&q.Status, "status", "", "status")
				fs.StringVar(&q.Severity, "severity", "", "severity")
				fs.StringVar(&q.Kind, "kind", "", "kind")
				fs.StringVar(&q.Since, "since", "", "since")
				fs.StringVar(&q.Cursor, "cursor", "", "cursor")
				fs.IntVar(&q.PageSize, "page-size", 50, "size")
			}, func(*flag.FlagSet) int {
				return r.withApp(func(ap *app.App) int {
					res, err := ap.QueryAnomalies(ctx, q)
					return r.reply(res, err, "anomaly.list", func() {
						for _, v := range res.Items {
							fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\tv%d\n", v.CaseID, v.Kind, v.Severity, v.Status, v.Revision)
						}
						fmt.Fprintf(r.stdout, "共 %d 条\n", res.Total)
					})
				})
			})
		},
		"show": func(ctx context.Context, a []string) int {
			if len(a) != 1 {
				return r.invalid("show 需要 anomaly id")
			}
			return r.withApp(func(ap *app.App) int {
				v, err := r.findAnomaly(ctx, ap, a[0])
				return r.reply(v, err, "anomaly.show", func() { b, _ := json.MarshalIndent(v, "", "  "); fmt.Fprintln(r.stdout, string(b)) }, v.CaseID)
			})
		},
		"triage": func(ctx context.Context, a []string) int {
			var disp, note, idem string
			var dry, yes bool
			return r.runFlags("anomaly", "anomaly triage", a, map[string]bool{"dry-run": true, "yes": true}, 1, func(fs *flag.FlagSet) {
				fs.StringVar(&disp, "disposition", "", "disp")
				fs.StringVar(&note, "note", "", "note")
				fs.StringVar(&idem, "idempotency-key", "", "key")
				fs.BoolVar(&dry, "dry-run", false, "dry")
				fs.BoolVar(&yes, "yes", false, "yes")
			}, func(fs *flag.FlagSet) int {
				if disp == "" {
					return r.invalid("triage 需要 id 和 --disposition")
				}
				return r.withApp(func(ap *app.App) int {
					v, err := r.findAnomaly(ctx, ap, fs.Arg(0))
					if err != nil {
						return r.fail(err)
					}
					if idem == "" {
						idem = cli.NewIdempotencyKey("anomaly-triage", r.now())
					}
					if dry || !yes {
						p := map[string]any{"dry_run": true, "action": app.ActionAnomalyTriageDraft, "anomaly_id": v.CaseID, "disposition": disp, "expected_revision": v.Revision, "idempotency_key": idem}
						return r.emitOrPrint(p, "anomaly.triage; dry_run=true", func() {
							fmt.Fprintf(r.stdout, "[DRY-RUN] 将对异常 %s 执行 %s，当前 v%d。未落库。\n", v.CaseID, disp, v.Revision)
						}, v.CaseID)
					}
					res, err := ap.DraftAnomalyTriage(ctx, app.AnomalyTriageDraftRequest{AnomalyID: v.CaseID, Disposition: disp, Note: note, IdempotencyKey: idem, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
					return r.reply(res, err, "anomaly.triage", func() {
						fmt.Fprintf(r.stdout, "草稿 %s 已创建，revision=%d。请使用 --confirm <token> 确认。\n", res.TriageDraftID, res.ExpectedRevision)
					}, res.TriageDraftID, res.AuditID)
				})
			})
		},
		"confirm": func(ctx context.Context, a []string) int {
			return r.confirmDraft(ctx, "anomaly", "confirm", a, "anomaly_triage",
				func(ap *app.App, target string) (int, error) {
					v, err := r.findAnomaly(ctx, ap, target)
					return v.Revision, err
				},
				func(ap *app.App, id, tok string, rev int) int {
					res, err := ap.ConfirmAnomalyTriage(ctx, app.ConfirmAnomalyTriageRequest{TriageDraftID: id, ConfirmationToken: tok, ExpectedRevision: rev, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
					return r.reply(res, err, "anomaly.confirm", func() {
						fmt.Fprintf(r.stdout, "已确认异常处置 %s，状态 %s，审计 %s\n", res.AnomalyID, res.Status, res.AuditID)
					}, res.AnomalyID, res.AuditID)
				})
		},
	})
}

func (r *completeRunner) cmdAmortization(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "amortization", args, map[string]subHandler{
		"preview": func(ctx context.Context, a []string) int {
			var from, to, method, currency string
			return r.runFlags("amortization", "amortization preview", a, nil, 1, func(fs *flag.FlagSet) {
				fs.StringVar(&from, "from", "", "from")
				fs.StringVar(&to, "to", "", "to")
				fs.StringVar(&method, "method", "straight_line", "method")
				fs.StringVar(&currency, "currency", "CNY", "currency")
			}, func(fs *flag.FlagSet) int {
				if from == "" || to == "" {
					return r.invalid("preview 需要 entry-id、--from、--to")
				}
				return r.withApp(func(ap *app.App) int {
					res, err := ap.PreviewAmortization(ctx, app.AmortizationPreviewRequest{SourceEntryID: fs.Arg(0), Method: method, StartDate: from, EndDate: to, Currency: currency})
					if err == nil {
						completeCache.Lock()
						completeCache.previews[r.previewCacheKey(res.PreviewHash)] = res
						completeCache.Unlock()
					}
					return r.reply(res, err, "amortization.preview", func() {
						fmt.Fprintf(r.stdout, "预览 %s：%d 个切片，总额 %d 分，rounding_remainder=%d\n", res.PreviewHash, len(res.Schedule), res.TotalAmountMinor, res.RoundingRemainder)
						for _, s := range res.Schedule {
							fmt.Fprintf(r.stdout, "  %s..%s %d 分 remainder=%d\n", s.PeriodStart, s.PeriodEnd, s.AmountMinor, s.RemainderMinor)
						}
					}, res.SourceEntryID, res.PreviewHash)
				})
			})
		},
		"apply": func(ctx context.Context, a []string) int {
			var dry, yes bool
			var key string
			return r.runFlags("amortization", "amortization apply", a, map[string]bool{"dry-run": true, "yes": true}, 1, func(fs *flag.FlagSet) {
				fs.BoolVar(&dry, "dry-run", false, "dry")
				fs.BoolVar(&yes, "yes", false, "yes")
				fs.StringVar(&key, "idempotency-key", "", "key")
			}, func(fs *flag.FlagSet) int {
				completeCache.Lock()
				preview, ok := completeCache.previews[r.previewCacheKey(fs.Arg(0))]
				completeCache.Unlock()
				if dry || !yes {
					p := map[string]any{"dry_run": true, "action": app.ActionAmortizationDraftApply, "preview_hash": fs.Arg(0)}
					if ok {
						p["source_entry_id"], p["schedule"] = preview.SourceEntryID, preview.Schedule
					}
					return r.emitOrPrint(p, "amortization.apply; dry_run=true", func() { fmt.Fprintf(r.stdout, "[DRY-RUN] 将应用摊销预览 %s。未落库。\n", fs.Arg(0)) }, fs.Arg(0))
				}
				if !ok {
					return r.fail(app.NewError(app.CodeNotFound, false, "找不到本进程中的预览，请先运行 amortization preview"))
				}
				if key == "" {
					key = cli.NewIdempotencyKey("amortization-apply", r.now())
				}
				return r.withApp(func(ap *app.App) int {
					res, err := ap.DraftApplyAmortization(ctx, app.AmortizationDraftApplyRequest{PreviewHash: preview.PreviewHash, SourceEntryID: preview.SourceEntryID, Schedule: preview.Schedule, Method: preview.Method, IdempotencyKey: key, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
					return r.reply(res, err, "amortization.apply", func() {
						fmt.Fprintf(r.stdout, "摊销草稿 %s 已创建，%d 个切片。\n", res.DraftID, len(res.CreatedSlices))
					}, res.DraftID, res.AuditID)
				})
			})
		},
	})
}

func (r *completeRunner) cmdInvestment(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "investment", args, map[string]subHandler{
		"positions": func(ctx context.Context, a []string) int {
			var q app.InvestmentPositionsQuery
			return r.runFlags("investment", "investment positions", a, map[string]bool{"include-lots": true}, -1, func(fs *flag.FlagSet) {
				fs.StringVar(&q.AsOf, "as-of", "", "as-of")
				fs.StringVar(&q.Symbol, "symbol", "", "symbol")
				fs.BoolVar(&q.IncludeLots, "include-lots", false, "lots")
			}, func(*flag.FlagSet) int {
				return r.withApp(func(ap *app.App) int {
					res, err := ap.QueryInvestmentPositions(ctx, q)
					return r.reply(res, err, "investment.positions", func() {
						for _, p := range res.Positions {
							fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\n", p.AssetID, p.AccountID, p.Symbol, cli.FormatOptionalMinor(p.MarketValueMinor, p.Currency), p.ValuationStatus)
						}
						fmt.Fprintf(r.stdout, "共 %d 个持仓，stale=%d\n", len(res.Positions), res.StaleCount)
					})
				})
			})
		},
		"reconcile": func(ctx context.Context, a []string) int {
			var account, file, key string
			var dry, yes bool
			return r.runFlags("investment", "investment reconcile", a, map[string]bool{"dry-run": true, "yes": true}, 1, func(fs *flag.FlagSet) {
				fs.StringVar(&account, "account-id", "", "account")
				fs.StringVar(&file, "observed-file", "", "file")
				fs.StringVar(&key, "idempotency-key", "", "key")
				fs.BoolVar(&dry, "dry-run", false, "dry")
				fs.BoolVar(&yes, "yes", false, "yes")
			}, func(fs *flag.FlagSet) int {
				ref := fs.Arg(0)
				var obs []app.ObservedPosition
				if file != "" {
					if raw, e := os.ReadFile(filepath.Clean(file)); e != nil || json.Unmarshal(raw, &obs) != nil {
						return r.invalid("observed-file 无效")
					}
				}
				if dry || !yes {
					return r.emitOrPrint(map[string]any{"dry_run": true, "action": app.ActionInvestmentReconcileDraft, "statement_ref": ref, "account_id": account, "observed_positions": obs}, "investment.reconcile; dry_run=true", func() { fmt.Fprintf(r.stdout, "[DRY-RUN] 将对账单 %s 生成差异草稿。未落库。\n", ref) }, ref)
				}
				if account == "" || len(obs) == 0 {
					return r.invalid("--yes 需要 --account-id 与 --observed-file")
				}
				if key == "" {
					key = cli.NewIdempotencyKey("investment-reconcile", r.now())
				}
				return r.withApp(func(ap *app.App) int {
					res, err := ap.DraftInvestmentReconcile(ctx, app.InvestmentReconcileDraftRequest{AccountID: account, StatementRef: ref, ObservedPositions: obs, IdempotencyKey: key, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
					return r.reply(res, err, "investment.reconcile", func() {
						fmt.Fprintf(r.stdout, "对账草稿 %s 已创建，差异 %d 条。\n", res.DraftID, len(res.Differences))
					}, res.DraftID, res.AuditID)
				})
			})
		},
	})
}

func (r *completeRunner) cmdReport(ctx context.Context, args []string) int {
	gen := func(typ string) subHandler {
		return func(ctx context.Context, a []string) int {
			q := app.ReportQuery{Report: typ}
			if _, done, c := r.parse("report", "report", a, nil, func(fs *flag.FlagSet) {
				fs.StringVar(&q.Period, "period", "", "period")
				fs.StringVar(&q.Format, "format", "json", "format")
				fs.StringVar(&q.ReportingCurrency, "reporting-currency", "", "currency")
			}); done {
				return c
			}
			return r.withApp(func(ap *app.App) int {
				snap, err := ap.GenerateReport(ctx, q)
				if err == nil {
					completeCache.Lock()
					completeCache.reports[snap.ReportID] = snap
					completeCache.Unlock()
				}
				return r.reply(snap, err, "report."+typ, func() { md, _ := formatReport(snap, "markdown"); fmt.Fprint(r.stdout, md) }, snap.ReportID)
			})
		}
	}
	return r.subDispatch(ctx, "report", args, map[string]subHandler{
		"daily-check": gen("daily_check"), "monthly-review": gen("monthly_review"), "subscriptions": gen("subscription"), "anomalies": gen("anomaly"), "export": r.exportReport,
	})
}

func (r *completeRunner) exportReport(ctx context.Context, args []string) int {
	var format string
	fs, done, c := r.parse("report", "report export", args, nil, func(fs *flag.FlagSet) { fs.StringVar(&format, "format", "json", "format") })
	if done {
		return c
	}
	if fs.NArg() != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "export 需要 report-id"))
	}
	id := fs.Arg(0)
	completeCache.Lock()
	snap, ok := completeCache.reports[id]
	completeCache.Unlock()
	if !ok {
		var typ, period string
		for _, cand := range []string{"daily_check", "monthly_review", "subscription", "anomaly", "investment"} {
			if rest, hit := strings.CutPrefix(id, "rpt_"+cand+"_"); hit {
				if cut := strings.LastIndex(rest, "_req_"); cut > 0 {
					typ, period = cand, rest[:cut]
					if cand == "daily_check" && len(period) == 8 {
						period = period[:4] + "-" + period[4:6] + "-" + period[6:]
					} else if len(period) == 6 {
						period = period[:4] + "-" + period[4:]
					}
				}
				break
			}
		}
		if typ == "" {
			return r.fail(app.NewError(app.CodeNotFound, false, "找不到报告 "+id))
		}
		a, closeFn, err := r.open()
		if err != nil {
			return r.fail(err)
		}
		snap, err = a.GenerateReport(ctx, app.ReportQuery{Report: typ, Period: period, Format: format})
		_ = closeFn()
		if err != nil {
			return r.fail(err)
		}
		snap.ReportID = id
	}
	raw, err := formatReport(snap, format)
	return r.reply(map[string]any{"report_id": id, "format": format, "artifact": raw}, err, "report.export", func() {
		fmt.Fprint(r.stdout, raw)
		if format != "json" {
			fmt.Fprintln(r.stdout)
		}
	}, id)
}

func formatReport(s app.ReportSnapshot, format string) (string, error) {
	switch strings.ToLower(format) {
	case "json":
		b, e := json.MarshalIndent(s, "", "  ")
		return string(b), e
	case "markdown":
		return fmt.Sprintf("# 云枢报告\n\n- report_id: %s\n- report: %s\n- period: %s\n- status: %s\n- currency: %s\n- confirmed_expense_minor: %s\n", s.ReportID, s.Report, s.Period, s.Status, s.Currency, formatMinorPointer(s.ConfirmedExpense)), nil
	case "csv":
		var b strings.Builder
		w := csv.NewWriter(&b)
		_ = w.Write([]string{"report_id", "report", "period", "status", "currency", "confirmed_expense_minor", "confirmed_income_minor"})
		_ = w.Write([]string{s.ReportID, s.Report, s.Period, s.Status, s.Currency, formatMinorPointer(s.ConfirmedExpense), formatMinorPointer(s.ConfirmedIncome)})
		w.Flush()
		return b.String(), w.Error()
	default:
		return "", app.NewError(app.CodeInvalidArgument, false, "format 仅支持 markdown|csv|json")
	}
}

type cliDiagnosticsSummary struct {
	Version    string               `json:"version"`
	GoVersion  string               `json:"go_version"`
	Platform   string               `json:"platform"`
	LogLevel   string               `json:"log_level"`
	LogDir     string               `json:"log_dir"`
	RingCount  int                  `json:"ring_count"`
	AuditChain app.AuditChainReport `json:"audit_chain"`
	RecentLogs []obs.LogEntry       `json:"recent_logs"`
}

func (r *completeRunner) cmdAudit(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "audit", args, map[string]subHandler{
		"list": func(ctx context.Context, a []string) int {
			var q app.AuditQuery
			if _, done, c := r.parse("audit", "audit list", a, nil, func(fs *flag.FlagSet) {
				fs.StringVar(&q.Actor, "actor", "", "actor")
				fs.StringVar(&q.Action, "action", "", "action")
				fs.StringVar(&q.ResourceID, "resource-id", "", "resource")
				fs.IntVar(&q.PageSize, "page-size", 50, "size")
			}); done {
				return c
			}
			return r.withApp(func(ap *app.App) int {
				res, err := ap.QueryAuditEvents(ctx, q)
				return r.reply(res, err, "audit.list", func() {
					for _, v := range res.Events {
						fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\n", v.AuditID, v.Action, v.ActorID, v.OccurredAt)
					}
					fmt.Fprintf(r.stdout, "共 %d 条\n", res.Total)
				})
			})
		},
		"show": func(ctx context.Context, a []string) int {
			if len(a) != 1 {
				return r.fail(app.NewError(app.CodeInvalidArgument, false, "show 需要 audit-id"))
			}
			return r.withApp(func(ap *app.App) int {
				all, err := ap.ListAuditEvents(ctx, 0)
				if err != nil {
					return r.fail(err)
				}
				for _, v := range all {
					if v.AuditID == a[0] {
						return r.emitOrPrint(v, "audit.show", func() { b, _ := json.MarshalIndent(v, "", "  "); fmt.Fprintln(r.stdout, string(b)) }, v.AuditID)
					}
				}
				return r.fail(app.NewError(app.CodeNotFound, false, "找不到审计 "+a[0]))
			})
		},
		"verify": func(ctx context.Context, a []string) int {
			if len(a) > 0 {
				return r.fail(app.NewError(app.CodeInvalidArgument, false, "verify 不接受位置参数"))
			}
			return r.withApp(func(ap *app.App) int {
				rep, err := ap.VerifyAuditChain(ctx)
				return r.reply(rep, err, "audit.verify", func() { fmt.Fprintf(r.stdout, "AUDIT CHAIN OK (%d events)\n", rep.Count) })
			})
		},
		"diagnostics": func(ctx context.Context, a []string) int {
			if len(a) > 0 {
				return r.fail(app.NewError(app.CodeInvalidArgument, false, "diagnostics 不接受位置参数"))
			}
			return r.withApp(func(ap *app.App) int {
				rep, err := ap.VerifyAuditChain(ctx)
				if err != nil {
					return r.fail(err)
				}
				logs, _ := obs.Default().QueryLogs(obs.LogFilter{Limit: 20})
				s := cliDiagnosticsSummary{Version: cli.Version, GoVersion: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH, LogLevel: obs.Default().Level(), LogDir: obs.DefaultLogDir("Yunshu"), RingCount: obs.Default().RingCount(), AuditChain: rep, RecentLogs: logs}
				return r.emitOrPrint(s, "audit.diagnostics", func() {
					fmt.Fprintf(r.stdout, "云枢诊断摘要 (%s · %s)\n  日志级别: %s | 日志目录: %s | 内存缓冲: %d 条\n  审计链: valid=%v (%d 条, head=%s)\n", s.Version, s.Platform, s.LogLevel, s.LogDir, s.RingCount, s.AuditChain.Valid, s.AuditChain.Count, s.AuditChain.HeadHash)
				})
			})
		},
	})
}

func parseOptionalAmount(raw string) (*int64, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	v, e := cli.ParseYuanToMinor(raw)
	if e != nil {
		return nil, e
	}
	return &v, nil
}
func derefString(v *string) string {
	if v == nil || *v == "" {
		return "—"
	}
	return *v
}
func formatMinorPointer(v *int64) string {
	if v == nil {
		return "—"
	}
	return fmt.Sprintf("%d", *v)
}
