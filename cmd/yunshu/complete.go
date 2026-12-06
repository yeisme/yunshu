package main

// The command adapters in this file intentionally stay at the CLI boundary.
// All persistence and validation is delegated to internal/app. The legacy
// ledger commands continue to be served by internal/cli.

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
	"yunshu/internal/store"
)

type completeRunner struct {
	auth     *agentauth.AuthenticateResult
	stdout   io.Writer
	stderr   io.Writer
	clock    func() time.Time
	config   app.Config
	dbPath   string
	proxyDir string
	json     bool
	factory  func(string, func() time.Time) (*app.App, func() error, error)
}

var completeCache = struct {
	sync.Mutex
	previews map[string]app.AmortizationPreviewResult
	reports  map[string]app.ReportSnapshot
}{previews: map[string]app.AmortizationPreviewResult{}, reports: map[string]app.ReportSnapshot{}}

func completePreviewCacheKey(dbPath, previewHash string) string {
	path := filepath.Clean(dbPath)
	if abs, err := filepath.Abs(path); err == nil {
		path = abs
	}
	return path + "\x00" + previewHash
}

func (r *completeRunner) previewCacheKey(previewHash string) string {
	p := r.dbPath
	if p == "" {
		if defaultPath, err := cli.DefaultDBPath(); err == nil {
			p = defaultPath
		}
	}
	return completePreviewCacheKey(p, previewHash)
}

func runYunshu(ctx context.Context, args []string, opts cli.Options) int {
	remaining, dbPath, proxyDir, jsonOut, err := completeGlobals(args)
	if err != nil {
		return cli.Run(ctx, args, opts)
	}
	out := opts.Stdout
	if out == nil {
		out = os.Stdout
	}
	errOut := opts.Stderr
	if errOut == nil {
		errOut = os.Stderr
	}
	if len(remaining) == 0 || remaining[0] == "--help" || remaining[0] == "help" {
		fmt.Fprintln(out, rootUsage)
		return cli.ExitOK
	}
	group := remaining[0]
	if group == "auth" {
		return runAuthCommand(ctx, remaining[1:], out, errOut)
	}
	if group == "serve" {
		return runServeCommand(ctx, remaining[1:], jsonOut, opts.Clock, out, errOut)
	}
	clock := opts.Clock
	if clock == nil {
		clock = func() time.Time { return time.Now().In(model.Shanghai) }
	}
	authCode, authRes := enforceCLIAgentAuth(remaining, jsonOut, out, errOut, clock().UTC())
	if authCode != cli.ExitOK {
		return authCode
	}
	r := &completeRunner{stdout: out, stderr: errOut, clock: clock, config: opts.AppConfig, dbPath: dbPath, proxyDir: proxyDir, json: jsonOut, factory: opts.AppFactory, auth: authRes}
	// Resolve the profile once per invocation so all reads, cached previews and
	// writes within the command use the same ledger, even during a switch.
	if dbPath == "" && strings.TrimSpace(os.Getenv("YUNSHU_DB")) == "" && usesActiveProfile(remaining) {
		r.dbPath, err = activeProfileDB(clock)
		if err != nil {
			return r.fail(err)
		}
	}
	switch group {
	case "account", "invest", "quick", "tags":
		return r.cmdV20(ctx, remaining)
	case "render":
		return r.cmdRender(ctx, remaining[1:], authRes)
	case "backup", "backups", "verify", "restore":
		backupArgs := remaining[1:]
		if group == "backups" {
			backupArgs = append([]string{"list"}, backupArgs...)
		} else if group == "verify" || group == "restore" {
			backupArgs = append([]string{group}, backupArgs...)
		}
		return runBackupCommand(ctx, backupArgs, r.dbPath, jsonOut, out, errOut)
	case "subscription", "anomaly", "amortization", "investment", "report", "conflicts", "fx",
		"settlement", "balance", "goals", "shock", "attachments", "archive", "profile", "budget", "annual", "tasks", "proxy", "sync":
		return r.dispatch(ctx, remaining)
	case "audit":
		// audit list/show/verify/diagnostics are implemented here. Keep unknown/legacy audit
		// forms available through the existing adapter.
		if len(remaining) > 1 && (remaining[1] == "list" || remaining[1] == "show" || remaining[1] == "verify" || remaining[1] == "diagnostics") {
			return r.cmdAudit(ctx, remaining[1:])
		}
	}
	if dbPath == "" && r.dbPath != "" {
		args = append(append([]string{}, args...), "--db", r.dbPath)
	}
	return cli.Run(ctx, args, opts)
}

const rootUsage = `yunshu — 云枢本地财务 CLI

命令树:
  auth init|status|pair|pause|resume|rotate|revoke|policy|scopes|export-config
  import statement <file> --format auto|csv|ofx|pdf --dry-run
  ledger list|add|edit|void|confirm
  subscription list|inspect|change|confirm-change
  anomaly list|show|triage|confirm
  amortization preview|apply
  investment positions|reconcile
  report daily-check|monthly-review|subscriptions|anomalies|export
  profile list|create --name <name> [--icon <icon>]|switch <profile-id>
  budget list|set --scope overall|category [--category <id>] [--month default|YYYY-MM] --limit-minor <int64> [--warn-pct 80]|status [--month YYYY-MM]
  annual review [--year YYYY] [--format json|markdown]
  tasks list|create|update|relink|archive|clear-completed|subtask <add|toggle|archive>
  proxy status|save|delete|enable|disable|use|bypass|test
  render list|<view> [--period YYYY-MM] [--months 6] [--format png|svg] [--theme light|dark] [--width 1080] [--out <path>] [--redact]
  fx list|record
  settlement list|pending|claim|draft|confirm
  balance snapshot|assets|liabilities|health
  goals list|simulate|coordinate|baseline
  shock preview
  attachments list|add|inspect
  archive candidates|export|purge|restore
  audit list|show|verify|diagnostics
  backup create|list|verify|restore
  conflicts list|accept <conflict-id> --confirm <token> --expected-revision <revision>
  serve [--addr 0.0.0.0:8787] [--hub-dir <dir>] [--json]
  sync status|push-pull|pair --uri <yunshu-sync://v1...>
  backups list (alias) | verify (alias) | restore (alias)
  today
  version
  account balances|reconcile|transfer
  invest portfolio|trade|refresh
  quick "<中文句子>" [--dry-run | --yes]
  tags list|add

默认人类可读，--json 输出 Envelope。profile create、profile switch 和 budget set 直接保存。账目写操作默认只预览，提交需显式 --yes，C 级确认使用 --confirm <token>。`

func completeGlobals(args []string) ([]string, string, string, bool, error) {
	var out []string
	var db, proxyDir string
	jsonOut := false
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--json":
			jsonOut = true
		case strings.HasPrefix(args[i], "--json="):
			v, err := strconvBool(strings.TrimPrefix(args[i], "--json="))
			if err != nil {
				return nil, "", "", false, err
			}
			jsonOut = v
		case args[i] == "--db":
			if i+1 >= len(args) {
				return nil, "", "", false, errors.New("--db 缺少路径参数")
			}
			i++
			db = args[i]
		case strings.HasPrefix(args[i], "--db="):
			db = strings.TrimPrefix(args[i], "--db=")
		case args[i] == "--proxy-dir":
			if i+1 >= len(args) {
				return nil, "", "", false, errors.New("--proxy-dir 缺少路径参数")
			}
			i++
			proxyDir = args[i]
		case strings.HasPrefix(args[i], "--proxy-dir="):
			proxyDir = strings.TrimPrefix(args[i], "--proxy-dir=")
		case args[i] == "--log-level":
			if i+1 >= len(args) {
				return nil, "", "", false, errors.New("--log-level 缺少级别参数")
			}
			i++
			lvl, err := obs.ParseLevel(args[i])
			if err != nil {
				return nil, "", "", false, err
			}
			if mgr, mErr := obs.NewManager(obs.Config{Level: lvl, Stderr: os.Stderr, Format: "text"}); mErr == nil {
				obs.SetDefault(mgr)
			}
		case strings.HasPrefix(args[i], "--log-level="):
			lvl, err := obs.ParseLevel(strings.TrimPrefix(args[i], "--log-level="))
			if err != nil {
				return nil, "", "", false, err
			}
			if mgr, mErr := obs.NewManager(obs.Config{Level: lvl, Stderr: os.Stderr, Format: "text"}); mErr == nil {
				obs.SetDefault(mgr)
			}
		default:
			out = append(out, args[i])
		}
	}
	return out, db, proxyDir, jsonOut, nil
}

func strconvBool(s string) (bool, error) {
	if s == "true" {
		return true, nil
	}
	if s == "false" {
		return false, nil
	}
	return false, fmt.Errorf("无效布尔值 %q", s)
}

func (r *completeRunner) now() time.Time { return r.clock().In(model.Shanghai) }

func (r *completeRunner) open() (*app.App, func() error, error) {
	p := r.dbPath
	if p == "" {
		var err error
		p, err = cli.DefaultDBPath()
		if err != nil {
			return nil, nil, err
		}
	}
	if r.factory != nil {
		return r.factory(p, r.clock)
	}
	st, err := store.OpenStore(p)
	if err != nil {
		return nil, nil, err
	}
	cfg := r.config
	if cfg.DefaultCurrency == "" {
		cfg.DefaultCurrency = "CNY"
	}
	if cfg.DefaultEntrypoint == "" {
		cfg.DefaultEntrypoint = "cli"
	}
	if cfg.DefaultActorType == "" {
		cfg.DefaultActorType = "user"
	}
	if cfg.DefaultActorID == "" {
		cfg.DefaultActorID = "cli-user"
	}
	return app.New(st, app.WithClock(r.clock), app.WithConfig(cfg), app.WithLogger(obs.Default().Logger("cli"))), st.Close, nil
}

func (r *completeRunner) dispatch(ctx context.Context, args []string) int {
	if len(args) < 2 || args[1] == "--help" || args[1] == "help" {
		r.usage(args[0])
		return cli.ExitOK
	}
	switch args[0] {
	case "profile":
		return r.cmdProfile(args[1:])
	case "budget":
		return r.cmdBudget(ctx, args[1:])
	case "annual":
		return r.cmdAnnual(ctx, args[1:])
	case "subscription":
		return r.cmdSubscription(ctx, args[1:])
	case "anomaly":
		return r.cmdAnomaly(ctx, args[1:])
	case "amortization":
		return r.cmdAmortization(ctx, args[1:])
	case "investment":
		return r.cmdInvestment(ctx, args[1:])
	case "report":
		return r.cmdReport(ctx, args[1:])
	case "conflicts":
		return r.cmdConflicts(ctx, args[1:])
	case "fx":
		return r.cmdFX(ctx, args[1:])
	case "settlement":
		return r.cmdSettlement(ctx, args[1:])
	case "balance":
		return r.cmdBalance(ctx, args[1:])
	case "goals":
		return r.cmdGoals(ctx, args[1:])
	case "shock":
		return r.cmdShock(ctx, args[1:])
	case "attachments":
		return r.cmdAttachments(ctx, args[1:])
	case "archive":
		return r.cmdArchive(ctx, args[1:])
	case "tasks":
		return r.cmdTasks(ctx, args[1:])
	case "proxy":
		return r.cmdProxy(ctx, args[1:])
	case "sync":
		return r.cmdSync(ctx, args[1:])
	default:
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知命令"))
	}
}

func (r *completeRunner) openWithStore() (*app.App, *store.Store, func() error, error) {
	p := r.dbPath
	if p == "" {
		var err error
		p, err = cli.DefaultDBPath()
		if err != nil {
			return nil, nil, nil, err
		}
	}
	st, err := store.OpenStore(p)
	if err != nil {
		return nil, nil, nil, err
	}
	cfg := r.config
	if cfg.DefaultCurrency == "" {
		cfg.DefaultCurrency = "CNY"
	}
	if cfg.DefaultEntrypoint == "" {
		cfg.DefaultEntrypoint = "cli"
	}
	if cfg.DefaultActorType == "" {
		cfg.DefaultActorType = "user"
	}
	if cfg.DefaultActorID == "" {
		cfg.DefaultActorID = "cli-user"
	}
	a := app.New(st, app.WithClock(r.clock), app.WithConfig(cfg), app.WithLogger(obs.Default().Logger("cli")))
	return a, st, st.Close, nil
}

func (r *completeRunner) usage(group string) {
	switch group {
	case "profile":
		fmt.Fprintln(r.stdout, "用法: yunshu profile list | create --name <name> [--icon <icon>] | switch <profile-id>")
	case "budget":
		fmt.Fprintln(r.stdout, "用法: yunshu budget list | set --scope overall|category [--category <id>] [--month default|YYYY-MM] --limit-minor <int64> [--warn-pct 80] | status [--month YYYY-MM]")
	case "annual":
		fmt.Fprintln(r.stdout, "用法: yunshu annual review [--year YYYY] [--format json|markdown]")
	case "subscription":
		fmt.Fprintln(r.stdout, "用法: yunshu subscription list|inspect <id>|change <id> --operation <op> --dry-run|confirm-change <draft-id> --confirm <token>")
	case "anomaly":
		fmt.Fprintln(r.stdout, "用法: yunshu anomaly list|show <id>|triage <id> --disposition <op> --dry-run|confirm <draft-id> --confirm <token>")
	case "amortization":
		fmt.Fprintln(r.stdout, "用法: yunshu amortization preview <entry-id> --from <date> --to <date>|apply <preview-hash> --dry-run")
	case "investment":
		fmt.Fprintln(r.stdout, "用法: yunshu investment positions [--as-of]|reconcile <statement> --dry-run")
	case "fx":
		fmt.Fprintln(r.stdout, "用法: yunshu fx list [--base USD] [--quote CNY]|record --base <cur> --quote <cur> --rate-num <n> --rate-den <d> --rate-ref <ref> [--rate-timestamp <rfc3339>] [--stale-after <sec>] [--dry-run] [--yes]")
	case "settlement":
		fmt.Fprintln(r.stdout, "用法: yunshu settlement list|pending|claim [<id> | --title <t> --dry-run --yes]|draft --claim-id <id> --entry-id <id> --settled-minor <minor> [--dry-run] [--yes]|confirm <draft-id> --confirm <token>")
	case "balance":
		fmt.Fprintln(r.stdout, "用法: yunshu balance snapshot|assets|liabilities|health")
	case "goals":
		fmt.Fprintln(r.stdout, "用法: yunshu goals list [--status S]|simulate <goal-id> [--pace-minor N] [--annual-rate F]|coordinate [--income-minor N] [--outflow-minor N]|baseline [get|set --income-minor N --yes|clear --yes]")
	case "shock":
		fmt.Fprintln(r.stdout, "用法: yunshu shock preview [--income-stop-months N] [--one-off-minor N] [--fixed-cost-pct N] [--cut cat]")
	case "attachments":
		fmt.Fprintln(r.stdout, "用法: yunshu attachments list --entity-type <type> --entity-id <id>|add --entity-type <type> --entity-id <id> --role <role> --file <path> [--dry-run] [--yes]|inspect <link-id> [--thumb]")
	case "archive":
		fmt.Fprintln(r.stdout, "用法: yunshu archive candidates [--dir <dir>]|export [--dir <dir>] [--dry-run]|purge [--dir <dir>] [--keep N] [--dry-run] [--yes]|restore --file <archive.ysarchive.zip> --yes")
	case "render":
		fmt.Fprintln(r.stdout, "用法: yunshu render list [--json]|<view> [--period YYYY-MM] [--months 6] [--format png|svg] [--theme light|dark] [--width 1080] [--out <path>] [--redact] [--json]")
	case "tasks":
		fmt.Fprintln(r.stdout, "用法: yunshu tasks list [--subject-kind <kind>] [--subject-id <id>] [--include-done] [--status active|archived|all] | create --title <str> [--subject-kind <kind>] [--subject-id <id>] [--notes <str>] [--due-date YYYY-MM-DD] [--priority high|normal|low] [--starred] [--target-amount-minor <int64>] | update --task-id <id> [--title <str>] [--notes <str>] [--due-date YYYY-MM-DD] [--clear-due-date] [--priority high|normal|low] [--starred <bool>] [--done <bool>] [--target-amount-minor <int64>] [--clear-target] [--subject-kind <kind>] [--subject-id <id>] | relink --task-id <id> --subject-kind <kind> [--subject-id <id>] | archive --task-id <id> | clear-completed [--subject-kind <kind>] [--subject-id <id>] | subtask <add|toggle|archive> ...")
	case "proxy":
		fmt.Fprintln(r.stdout, "用法: yunshu proxy status|config | save [--id <id>] --name <str> --type direct|socks5|http|https [--host <host>] [--port <1..65535>] [--username <user>] [--password <pass>] [--clear-password] [--activate] | delete --id <id> | enable [--id <id>] | disable | use --id <id> | bypass [--bypass-private-lan <bool>] [--bypass-hosts <comma-list>] [--proxy-for-lan-hub <bool>] | test [--id <id>] [--type ... --host ... --port ... --username ... --password ...] [--target-url <url>]")
	case "sync":
		fmt.Fprintln(r.stdout, "用法: yunshu sync status | push-pull | pair --uri <yunshu-sync://v1...> [--probe]")
	default:
		fmt.Fprintln(r.stdout, "用法: yunshu report daily-check|monthly-review|subscriptions|anomalies|export <report-id> --format markdown|csv|json")
	}
}

func (r *completeRunner) fail(err error) int {
	ae := app.MapError(err)
	code := cli.ExitCodeForError(ae)
	if r.json {
		env := model.ErrorEnvelope[any](r.now(), "cli", "cli-v1", model.Error{Code: ae.Code, Message: ae.Message, Retryable: ae.Retryable})
		_ = json.NewEncoder(r.stdout).Encode(env)
	} else {
		fmt.Fprintf(r.stderr, "error [%s]: %s\n", ae.Code, ae.Message)
	}
	return code
}

func (r *completeRunner) emit(data any, scope string, refs ...string) int {
	if r.json {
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
	return cli.ExitOK
}

func reorderComplete(args []string, bools map[string]bool) []string {
	var flags, pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if strings.HasPrefix(a, "-") && a != "-" {
			flags = append(flags, a)
			n := strings.TrimLeft(a, "-")
			name := n
			if cut := strings.IndexByte(name, '='); cut >= 0 {
				name = name[:cut]
			}
			isBool := bools[name] || name == "help" || name == "h" || name == "json"
			if !strings.Contains(n, "=") && !isBool && i+1 < len(args) {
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
	for _, arg := range args {
		if arg == "-h" || arg == "--help" {
			return true
		}
	}
	return false
}

func (r *completeRunner) parseCompleteFlags(fs *flag.FlagSet, args []string, bools map[string]bool, usage func()) (bool, int) {
	if hasCompleteHelp(args) {
		usage()
		return true, cli.ExitOK
	}
	if err := fs.Parse(reorderComplete(args, bools)); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			usage()
			return true, cli.ExitOK
		}
		return true, r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	return false, 0
}

func (r *completeRunner) cmdSubscription(ctx context.Context, args []string) int {
	if hasCompleteHelp(args) {
		r.usage("subscription")
		return cli.ExitOK
	}
	switch args[0] {
	case "list":
		return r.subscriptionList(ctx, args[1:])
	case "inspect":
		return r.subscriptionInspect(ctx, args[1:])
	case "change":
		return r.subscriptionChange(ctx, args[1:])
	case "confirm-change":
		return r.subscriptionConfirm(ctx, args[1:])
	default:
		r.usage("subscription")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 subscription 子命令"))
	}
}

func (r *completeRunner) subscriptionList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("subscription list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var status, before, merchant, cursor string
	var size int
	fs.StringVar(&status, "status", "", "status")
	fs.StringVar(&before, "renews-before", "", "timestamp")
	fs.StringVar(&merchant, "merchant", "", "merchant")
	fs.StringVar(&cursor, "cursor", "", "cursor")
	fs.IntVar(&size, "page-size", 50, "page size")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("subscription") }); handled {
		return code
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	res, err := a.QuerySubscriptions(ctx, app.SubscriptionQuery{Status: status, RenewsBefore: before, Merchant: merchant, Cursor: cursor, PageSize: size})
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(res, "subscription.list")
	}
	for _, s := range res.Items {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\tv%d\n", s.SubscriptionID, s.MerchantName, derefString(s.PlanName), cli.FormatOptionalMinor(s.PriceMinor, s.Currency), s.LifecycleStatus, s.Revision)
	}
	fmt.Fprintf(r.stdout, "共 %d 条\n", res.Total)
	return cli.ExitOK
}

func (r *completeRunner) subscriptionInspect(ctx context.Context, args []string) int {
	if len(args) != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "inspect 需要 subscription id"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	s, err := a.GetSubscription(ctx, args[0])
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(s, "subscription.inspect", s.SubscriptionID)
	}
	fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\tv%d\n", s.SubscriptionID, s.MerchantName, derefString(s.PlanName), cli.FormatOptionalMinor(s.PriceMinor, s.Currency), s.LifecycleStatus, s.Revision)
	return cli.ExitOK
}

func (r *completeRunner) subscriptionChange(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("subscription change", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var op, effective, reason, plan, amount, period, idem string
	var pending, dry, yes bool
	fs.StringVar(&op, "operation", "", "operation")
	fs.StringVar(&effective, "effective-at", "", "effective timestamp")
	fs.StringVar(&reason, "reason", "", "reason")
	fs.StringVar(&plan, "plan-name", "", "plan")
	fs.StringVar(&amount, "amount", "", "yuan")
	fs.StringVar(&period, "billing-period", "", "period")
	fs.StringVar(&idem, "idempotency-key", "", "idempotency key")
	fs.BoolVar(&pending, "pending-end", false, "pending end")
	fs.BoolVar(&dry, "dry-run", false, "dry run")
	fs.BoolVar(&yes, "yes", false, "write")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true, "pending-end": true}, func() { r.usage("subscription") }); handled {
		return code
	}
	if fs.NArg() != 1 || strings.TrimSpace(op) == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "change 需要 id 和 --operation"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	current, err := a.GetSubscription(ctx, fs.Arg(0))
	if err != nil {
		return r.fail(err)
	}
	price, err := parseOptionalAmount(amount)
	if err != nil {
		return r.fail(err)
	}
	key := idem
	if key == "" {
		key = cli.NewIdempotencyKey("subscription-change", r.now())
	}
	if strings.TrimSpace(effective) == "" {
		effective = r.now().Format(time.RFC3339)
	}
	if strings.TrimSpace(reason) == "" {
		reason = "CLI subscription change"
	}
	if dry || !yes {
		p := map[string]any{"dry_run": true, "action": app.ActionSubscriptionDraftChange, "subscription_id": fs.Arg(0), "operation": op, "expected_revision": current.Revision, "before": current, "price_minor": price, "plan_name": plan, "billing_period": period, "pending_end": pending, "idempotency_key": key}
		if r.json {
			return r.emit(p, "subscription.change; dry_run=true", fs.Arg(0))
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] 将对订阅 %s 执行 %s，当前 v%d。未落库。\n", fs.Arg(0), op, current.Revision)
		return cli.ExitOK
	}
	var planPtr *string
	if strings.TrimSpace(plan) != "" {
		planPtr = &plan
	}
	pendingPtr := &pending
	res, err := a.DraftSubscriptionChange(ctx, app.SubscriptionChangeDraftRequest{SubscriptionID: fs.Arg(0), Operation: op, EffectiveAt: effective, Reason: reason, IdempotencyKey: key, PlanName: planPtr, PriceMinor: price, BillingPeriod: period, PendingEnd: pendingPtr, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(res, "subscription.change", res.ChangeDraftID, res.AuditID)
	}
	fmt.Fprintf(r.stdout, "草稿 %s 已创建，revision=%d。请使用 --confirm <token> 确认。\n", res.ChangeDraftID, res.ExpectedRevision)
	return cli.ExitOK
}

func (r *completeRunner) subscriptionConfirm(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("subscription confirm-change", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var token string
	var rev int
	fs.StringVar(&token, "confirm", "", "token")
	fs.IntVar(&rev, "revision", 0, "expected revision")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{}, func() { r.usage("subscription") }); handled {
		return code
	}
	if fs.NArg() != 1 || token == "" {
		return r.fail(app.NewError(app.CodePermissionDenied, false, "confirm-change 需要 --confirm <token>"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	target, err := a.GetWorkflowDraftTarget(ctx, fs.Arg(0), "subscription_change")
	if err != nil {
		return r.fail(err)
	}
	if rev <= 0 {
		snap, e := a.GetSubscription(ctx, target)
		if e != nil {
			return r.fail(e)
		}
		rev = snap.Revision
	}
	res, err := a.ConfirmSubscriptionChange(ctx, app.ConfirmSubscriptionChangeRequest{ChangeDraftID: fs.Arg(0), ConfirmationToken: token, ExpectedRevision: rev, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(res, "subscription.confirm-change", res.SubscriptionID, res.AuditID)
	}
	fmt.Fprintf(r.stdout, "已确认订阅变更 %s，状态 %s，审计 %s\n", res.SubscriptionID, res.LifecycleEvent.After.LifecycleStatus, res.AuditID)
	return cli.ExitOK
}

func (r *completeRunner) cmdAnomaly(ctx context.Context, args []string) int {
	if hasCompleteHelp(args) {
		r.usage("anomaly")
		return cli.ExitOK
	}
	switch args[0] {
	case "list":
		return r.anomalyList(ctx, args[1:])
	case "show":
		return r.anomalyShow(ctx, args[1:])
	case "triage":
		return r.anomalyTriage(ctx, args[1:])
	case "confirm":
		return r.anomalyConfirm(ctx, args[1:])
	default:
		r.usage("anomaly")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 anomaly 子命令"))
	}
}

func (r *completeRunner) anomalyList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("anomaly list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var status, severity, kind, since, cursor string
	var size int
	fs.StringVar(&status, "status", "", "status")
	fs.StringVar(&severity, "severity", "", "severity")
	fs.StringVar(&kind, "kind", "", "kind")
	fs.StringVar(&since, "since", "", "since")
	fs.StringVar(&cursor, "cursor", "", "cursor")
	fs.IntVar(&size, "page-size", 50, "size")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("anomaly") }); handled {
		return code
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	res, e := a.QueryAnomalies(ctx, app.AnomalyQuery{Status: status, Severity: severity, Kind: kind, Since: since, Cursor: cursor, PageSize: size})
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(res, "anomaly.list")
	}
	for _, v := range res.Items {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\tv%d\n", v.CaseID, v.Kind, v.Severity, v.Status, v.Revision)
	}
	fmt.Fprintf(r.stdout, "共 %d 条\n", res.Total)
	return cli.ExitOK
}

func (r *completeRunner) findAnomaly(ctx context.Context, a *app.App, id string) (model.EventCase, error) {
	var cursor string
	for {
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
			break
		}
		cursor = *res.NextCursor
	}
	return model.EventCase{}, app.NewError(app.CodeNotFound, false, "找不到异常 "+id)
}
func (r *completeRunner) anomalyShow(ctx context.Context, args []string) int {
	if len(args) != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "show 需要 anomaly id"))
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	v, e := r.findAnomaly(ctx, a, args[0])
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(v, "anomaly.show", v.CaseID)
	}
	b, _ := json.MarshalIndent(v, "", "  ")
	fmt.Fprintln(r.stdout, string(b))
	return cli.ExitOK
}
func (r *completeRunner) anomalyTriage(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("anomaly triage", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var disp, note, idem string
	var dry, yes bool
	fs.StringVar(&disp, "disposition", "", "disposition")
	fs.StringVar(&note, "note", "", "note")
	fs.StringVar(&idem, "idempotency-key", "", "key")
	fs.BoolVar(&dry, "dry-run", false, "dry")
	fs.BoolVar(&yes, "yes", false, "write")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("anomaly") }); handled {
		return code
	}
	if fs.NArg() != 1 || disp == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "triage 需要 id 和 --disposition"))
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	v, e := r.findAnomaly(ctx, a, fs.Arg(0))
	if e != nil {
		return r.fail(e)
	}
	key := idem
	if key == "" {
		key = cli.NewIdempotencyKey("anomaly-triage", r.now())
	}
	if dry || !yes {
		p := map[string]any{"dry_run": true, "action": app.ActionAnomalyTriageDraft, "anomaly_id": v.CaseID, "disposition": disp, "expected_revision": v.Revision, "idempotency_key": key}
		if r.json {
			return r.emit(p, "anomaly.triage; dry_run=true", v.CaseID)
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] 将对异常 %s 执行 %s，当前 v%d。未落库。\n", v.CaseID, disp, v.Revision)
		return cli.ExitOK
	}
	res, e := a.DraftAnomalyTriage(ctx, app.AnomalyTriageDraftRequest{AnomalyID: v.CaseID, Disposition: disp, Note: note, IdempotencyKey: key, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(res, "anomaly.triage", res.TriageDraftID, res.AuditID)
	}
	fmt.Fprintf(r.stdout, "草稿 %s 已创建，revision=%d。请使用 --confirm <token> 确认。\n", res.TriageDraftID, res.ExpectedRevision)
	return cli.ExitOK
}
func (r *completeRunner) anomalyConfirm(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("anomaly confirm", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var token string
	var rev int
	fs.StringVar(&token, "confirm", "", "token")
	fs.IntVar(&rev, "revision", 0, "revision")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{}, func() { r.usage("anomaly") }); handled {
		return code
	}
	if fs.NArg() != 1 || token == "" {
		return r.fail(app.NewError(app.CodePermissionDenied, false, "confirm 需要 --confirm <token>"))
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	target, e := a.GetWorkflowDraftTarget(ctx, fs.Arg(0), "anomaly_triage")
	if e != nil {
		return r.fail(e)
	}
	v, e := r.findAnomaly(ctx, a, target)
	if e != nil {
		return r.fail(e)
	}
	if rev <= 0 {
		rev = v.Revision
	}
	res, e := a.ConfirmAnomalyTriage(ctx, app.ConfirmAnomalyTriageRequest{TriageDraftID: fs.Arg(0), ConfirmationToken: token, ExpectedRevision: rev, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(res, "anomaly.confirm", res.AnomalyID, res.AuditID)
	}
	fmt.Fprintf(r.stdout, "已确认异常处置 %s，状态 %s，审计 %s\n", res.AnomalyID, res.Status, res.AuditID)
	return cli.ExitOK
}

func (r *completeRunner) cmdAmortization(ctx context.Context, args []string) int {
	if hasCompleteHelp(args) {
		r.usage("amortization")
		return cli.ExitOK
	}
	switch args[0] {
	case "preview":
		return r.amortizationPreview(ctx, args[1:])
	case "apply":
		return r.amortizationApply(ctx, args[1:])
	default:
		r.usage("amortization")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 amortization 子命令"))
	}
}
func (r *completeRunner) amortizationPreview(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("amortization preview", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var from, to, method, currency string
	fs.StringVar(&from, "from", "", "from")
	fs.StringVar(&to, "to", "", "to")
	fs.StringVar(&method, "method", "straight_line", "method")
	fs.StringVar(&currency, "currency", "CNY", "currency")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("amortization") }); handled {
		return code
	}
	if fs.NArg() != 1 || from == "" || to == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "preview 需要 entry-id、--from、--to"))
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	res, e := a.PreviewAmortization(ctx, app.AmortizationPreviewRequest{SourceEntryID: fs.Arg(0), Method: method, StartDate: from, EndDate: to, Currency: currency})
	if e != nil {
		return r.fail(e)
	}
	completeCache.Lock()
	completeCache.previews[r.previewCacheKey(res.PreviewHash)] = res
	completeCache.Unlock()
	if r.json {
		return r.emit(res, "amortization.preview", res.SourceEntryID, res.PreviewHash)
	}
	fmt.Fprintf(r.stdout, "预览 %s：%d 个切片，总额 %d 分，rounding_remainder=%d\n", res.PreviewHash, len(res.Schedule), res.TotalAmountMinor, res.RoundingRemainder)
	for _, s := range res.Schedule {
		fmt.Fprintf(r.stdout, "  %s..%s %d 分 remainder=%d\n", s.PeriodStart, s.PeriodEnd, s.AmountMinor, s.RemainderMinor)
	}
	return cli.ExitOK
}
func (r *completeRunner) amortizationApply(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("amortization apply", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var dry, yes bool
	fs.BoolVar(&dry, "dry-run", false, "dry")
	fs.BoolVar(&yes, "yes", false, "write")
	var key string
	fs.StringVar(&key, "idempotency-key", "", "key")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("amortization") }); handled {
		return code
	}
	if fs.NArg() != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "apply 需要 preview-hash"))
	}
	if dry || !yes {
		completeCache.Lock()
		preview, ok := completeCache.previews[r.previewCacheKey(fs.Arg(0))]
		completeCache.Unlock()
		p := map[string]any{"dry_run": true, "action": app.ActionAmortizationDraftApply, "preview_hash": fs.Arg(0)}
		if ok {
			p["source_entry_id"] = preview.SourceEntryID
			p["schedule"] = preview.Schedule
		}
		if r.json {
			return r.emit(p, "amortization.apply; dry_run=true", fs.Arg(0))
		}
		if ok {
			fmt.Fprintf(r.stdout, "[DRY-RUN] 将应用摊销预览 %s，%d 个切片。未落库。\n", fs.Arg(0), len(preview.Schedule))
		} else {
			fmt.Fprintf(r.stdout, "[DRY-RUN] 将应用摊销预览 %s。未落库。\n", fs.Arg(0))
		}
		return cli.ExitOK
	}
	completeCache.Lock()
	preview, ok := completeCache.previews[r.previewCacheKey(fs.Arg(0))]
	completeCache.Unlock()
	if !ok {
		return r.fail(app.NewError(app.CodeNotFound, false, "找不到本进程中的预览，请先运行 amortization preview"))
	}
	if key == "" {
		key = cli.NewIdempotencyKey("amortization-apply", r.now())
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	res, e := a.DraftApplyAmortization(ctx, app.AmortizationDraftApplyRequest{PreviewHash: preview.PreviewHash, SourceEntryID: preview.SourceEntryID, Schedule: preview.Schedule, Method: preview.Method, IdempotencyKey: key, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(res, "amortization.apply", res.DraftID, res.AuditID)
	}
	fmt.Fprintf(r.stdout, "摊销草稿 %s 已创建，%d 个切片。\n", res.DraftID, len(res.CreatedSlices))
	return cli.ExitOK
}

func (r *completeRunner) cmdInvestment(ctx context.Context, args []string) int {
	if hasCompleteHelp(args) {
		r.usage("investment")
		return cli.ExitOK
	}
	switch args[0] {
	case "positions":
		return r.investmentPositions(ctx, args[1:])
	case "reconcile":
		return r.investmentReconcile(ctx, args[1:])
	default:
		r.usage("investment")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 investment 子命令"))
	}
}
func (r *completeRunner) investmentPositions(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("investment positions", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var asof, symbol string
	var lots bool
	fs.StringVar(&asof, "as-of", "", "as of")
	fs.StringVar(&symbol, "symbol", "", "symbol")
	fs.BoolVar(&lots, "include-lots", false, "lots")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"include-lots": true}, func() { r.usage("investment") }); handled {
		return code
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	res, e := a.QueryInvestmentPositions(ctx, app.InvestmentPositionsQuery{AsOf: asof, Symbol: symbol, IncludeLots: lots})
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(res, "investment.positions")
	}
	for _, p := range res.Positions {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\t%s\n", p.AssetID, p.AccountID, p.Symbol, cli.FormatOptionalMinor(p.MarketValueMinor, p.Currency), p.ValuationStatus)
	}
	fmt.Fprintf(r.stdout, "共 %d 个持仓，stale=%d\n", len(res.Positions), res.StaleCount)
	return cli.ExitOK
}
func (r *completeRunner) investmentReconcile(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("investment reconcile", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var account, ref, file, key string
	var dry, yes bool
	fs.StringVar(&account, "account-id", "", "account")
	fs.StringVar(&file, "observed-file", "", "json file")
	fs.StringVar(&key, "idempotency-key", "", "key")
	fs.BoolVar(&dry, "dry-run", false, "dry")
	fs.BoolVar(&yes, "yes", false, "write")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("investment") }); handled {
		return code
	}
	if fs.NArg() != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "reconcile 需要 statement"))
	}
	ref = fs.Arg(0)
	var obs []app.ObservedPosition
	if file != "" {
		raw, e := os.ReadFile(filepath.Clean(file))
		if e != nil {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, e.Error()))
		}
		if e = json.Unmarshal(raw, &obs); e != nil {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "observed-file JSON 无效"))
		}
	}
	if dry || !yes {
		p := map[string]any{"dry_run": true, "action": app.ActionInvestmentReconcileDraft, "statement_ref": ref, "account_id": account, "observed_positions": obs}
		if r.json {
			return r.emit(p, "investment.reconcile; dry_run=true", ref)
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] 将对账单 %s 生成差异草稿。未落库。\n", ref)
		return cli.ExitOK
	}
	if account == "" || len(obs) == 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--yes 需要 --account-id 与 --observed-file"))
	}
	if key == "" {
		key = cli.NewIdempotencyKey("investment-reconcile", r.now())
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	res, e := a.DraftInvestmentReconcile(ctx, app.InvestmentReconcileDraftRequest{AccountID: account, StatementRef: ref, ObservedPositions: obs, IdempotencyKey: key, ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(res, "investment.reconcile", res.DraftID, res.AuditID)
	}
	fmt.Fprintf(r.stdout, "对账草稿 %s 已创建，差异 %d 条。\n", res.DraftID, len(res.Differences))
	return cli.ExitOK
}

func (r *completeRunner) cmdReport(ctx context.Context, args []string) int {
	if hasCompleteHelp(args) {
		r.usage("report")
		return cli.ExitOK
	}
	switch args[0] {
	case "daily-check":
		return r.generateReport(ctx, "daily_check", args[1:])
	case "monthly-review":
		return r.generateReport(ctx, "monthly_review", args[1:])
	case "subscriptions":
		return r.generateReport(ctx, "subscription", args[1:])
	case "anomalies":
		return r.generateReport(ctx, "anomaly", args[1:])
	case "export":
		return r.exportReport(ctx, args[1:])
	default:
		r.usage("report")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 report 子命令"))
	}
}
func (r *completeRunner) generateReport(ctx context.Context, typ string, args []string) int {
	fs := flag.NewFlagSet("report", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var period, format, reportingCurrency string
	fs.StringVar(&period, "period", "", "period")
	fs.StringVar(&format, "format", "json", "format")
	fs.StringVar(&reportingCurrency, "reporting-currency", "", "reporting currency")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("report") }); handled {
		return code
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	snap, e := a.GenerateReport(ctx, app.ReportQuery{Report: typ, Period: period, Format: format, ReportingCurrency: reportingCurrency})
	if e != nil {
		return r.fail(e)
	}
	completeCache.Lock()
	completeCache.reports[snap.ReportID] = snap
	completeCache.Unlock()
	if r.json {
		return r.emit(snap, "report."+typ, snap.ReportID)
	}
	formatted, _ := formatReport(snap, "markdown")
	fmt.Fprint(r.stdout, formatted)
	return cli.ExitOK
}
func (r *completeRunner) exportReport(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("report export", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var format string
	fs.StringVar(&format, "format", "json", "format")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("report") }); handled {
		return code
	}
	if fs.NArg() != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "export 需要 report-id"))
	}
	id := fs.Arg(0)
	completeCache.Lock()
	snap, ok := completeCache.reports[id]
	completeCache.Unlock()
	if !ok {
		// Report IDs carry the report kind and period. Rebuild the same read
		// snapshot when export is invoked from a fresh CLI process.
		var typ, period string
		for _, candidate := range []string{"daily_check", "monthly_review", "subscription", "anomaly", "investment"} {
			prefix := "rpt_" + candidate + "_"
			if strings.HasPrefix(id, prefix) {
				rest := strings.TrimPrefix(id, prefix)
				if cut := strings.LastIndex(rest, "_req_"); cut > 0 {
					typ, period = candidate, rest[:cut]
					if candidate == "daily_check" && len(period) == 8 {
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
	raw, e := formatReport(snap, format)
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(map[string]any{"report_id": id, "format": format, "artifact": raw}, "report.export", id)
	}
	fmt.Fprint(r.stdout, raw)
	if format != "json" {
		fmt.Fprintln(r.stdout)
	}
	return cli.ExitOK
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

func (r *completeRunner) cmdAudit(ctx context.Context, args []string) int {
	if hasCompleteHelp(args) {
		fmt.Fprintln(r.stdout, "用法: yunshu audit list|show <audit-id>|verify|diagnostics")
		return cli.ExitOK
	}
	switch args[0] {
	case "list":
		return r.auditList(ctx, args[1:])
	case "show":
		return r.auditShow(ctx, args[1:])
	case "verify":
		return r.auditVerify(ctx, args[1:])
	case "diagnostics":
		return r.auditDiagnostics(ctx, args[1:])
	default:
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 audit 子命令"))
	}
}
func (r *completeRunner) auditList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("audit list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var actor, action, resource string
	var size int
	fs.StringVar(&actor, "actor", "", "actor")
	fs.StringVar(&action, "action", "", "action")
	fs.StringVar(&resource, "resource-id", "", "resource")
	fs.IntVar(&size, "page-size", 50, "size")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() {
		fmt.Fprintln(r.stdout, "用法: yunshu audit list [--actor] [--action] [--resource-id] [--page-size]")
	}); handled {
		return code
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	res, e := a.QueryAuditEvents(ctx, app.AuditQuery{Actor: actor, Action: action, ResourceID: resource, PageSize: size})
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(res, "audit.list")
	}
	for _, v := range res.Events {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\n", v.AuditID, v.Action, v.ActorID, v.OccurredAt)
	}
	fmt.Fprintf(r.stdout, "共 %d 条\n", res.Total)
	return cli.ExitOK
}
func (r *completeRunner) auditShow(ctx context.Context, args []string) int {
	if len(args) != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "show 需要 audit-id"))
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	all, e := a.ListAuditEvents(ctx, 0)
	if e != nil {
		return r.fail(e)
	}
	for _, v := range all {
		if v.AuditID == args[0] {
			if r.json {
				return r.emit(v, "audit.show", v.AuditID)
			}
			b, _ := json.MarshalIndent(v, "", "  ")
			fmt.Fprintln(r.stdout, string(b))
			return cli.ExitOK
		}
	}
	return r.fail(app.NewError(app.CodeNotFound, false, "找不到审计 "+args[0]))
}
func (r *completeRunner) auditVerify(ctx context.Context, args []string) int {
	if len(args) > 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "verify 不接受位置参数"))
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	rep, e := a.VerifyAuditChain(ctx)
	if e != nil {
		return r.fail(e)
	}
	if r.json {
		return r.emit(rep, "audit.verify")
	}
	fmt.Fprintf(r.stdout, "AUDIT CHAIN OK (%d events)\n", rep.Count)
	return cli.ExitOK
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

func (r *completeRunner) auditDiagnostics(ctx context.Context, args []string) int {
	if len(args) > 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "diagnostics 不接受位置参数"))
	}
	a, c, e := r.open()
	if e != nil {
		return r.fail(e)
	}
	defer c()
	rep, e := a.VerifyAuditChain(ctx)
	if e != nil {
		return r.fail(e)
	}
	logs, _ := obs.Default().QueryLogs(obs.LogFilter{Limit: 20})
	summary := cliDiagnosticsSummary{
		Version:    cli.Version,
		GoVersion:  runtime.Version(),
		Platform:   runtime.GOOS + "/" + runtime.GOARCH,
		LogLevel:   obs.Default().Level(),
		LogDir:     obs.DefaultLogDir("Yunshu"),
		RingCount:  obs.Default().RingCount(),
		AuditChain: rep,
		RecentLogs: logs,
	}
	if r.json {
		return r.emit(summary, "audit.diagnostics")
	}
	fmt.Fprintf(r.stdout, "云枢诊断摘要 (%s · %s)\n", summary.Version, summary.Platform)
	fmt.Fprintf(r.stdout, "  日志级别: %s | 日志目录: %s | 内存缓冲: %d 条\n", summary.LogLevel, summary.LogDir, summary.RingCount)
	fmt.Fprintf(r.stdout, "  审计链: valid=%v (%d 条, head=%s)\n", summary.AuditChain.Valid, summary.AuditChain.Count, summary.AuditChain.HeadHash)
	return cli.ExitOK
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
