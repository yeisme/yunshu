package cli

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/obs"
	"yunshu/internal/store"
)

// Version is the yunshu CLI semantic version.
const Version = "1.0.0"

// Fixed process exit codes from spec/agent-api.md §4.
const (
	ExitOK               = 0
	ExitInvalidInput     = 2
	ExitPermissionDenied = 3
	ExitAuditBroken      = 4
	ExitConflict         = 5
	ExitRetryable        = 6
)

// Options configures CLI execution (primarily for testing and clock/IO injection).
type Options struct {
	Stdout             io.Writer
	Stderr             io.Writer
	Clock              func() time.Time
	AppConfig          app.Config
	AgentAuthenticated bool
	// AppFactory optionally overrides how *app.App is opened for a dbPath.
	// When nil, Run opens SQLite via store.OpenStore and wraps it with app.New.
	AppFactory func(dbPath string, clock func() time.Time) (*app.App, func() error, error)
}

// DefaultDBPath honors YUNSHU_DB when set, otherwise falling back to
// ~/Library/Application Support/Yunshu/yunshu.db on macOS (matching the desktop
// app) or <UserConfigDir>/Yunshu/yunshu.db elsewhere.
func DefaultDBPath() (string, error) {
	if env := strings.TrimSpace(os.Getenv("YUNSHU_DB")); env != "" {
		return env, nil
	}
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "Yunshu", "yunshu.db"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "Application Support", "Yunshu", "yunshu.db"), nil
}

// ExitCodeForError maps any error to the fixed spec/agent-api.md §4 exit codes.
func ExitCodeForError(err error) int {
	if err == nil {
		return ExitOK
	}
	ae := app.MapError(err)
	switch ae.Code {
	case app.CodeInvalidArgument, app.CodeInvalidRange, app.CodeNotFound, app.CodeCurrencyMixed, app.CodeFormulaUnsupported:
		return ExitInvalidInput
	case app.CodePermissionDenied, app.CodeConfirmationRequired, app.CodeAuthInvalidToken, app.CodePhysicalDeleteForbidden:
		return ExitPermissionDenied
	case app.CodeAuditChainBroken, app.CodeAuditWriteFailed:
		return ExitAuditBroken
	case app.CodeRevisionConflict, app.CodeIdempotencyConflict, app.CodeDuplicate:
		return ExitConflict
	case app.CodeStorageBusy, app.CodeStorageUnavailable, app.CodeImportRetryable, app.CodeIdempotencyInProgress:
		return ExitRetryable
	default:
		if ae.Retryable {
			return ExitRetryable
		}
		return ExitInvalidInput
	}
}

// NewIdempotencyKey generates a unique CLI idempotency key for a write action.
func NewIdempotencyKey(action string, now time.Time) string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("cli_%s_%d_%s", action, now.UnixMilli(), hex.EncodeToString(b[:]))
}

func tokenLike(s string) bool {
	if len(s) < 8 {
		return false
	}
	for _, r := range s {
		if !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return false
		}
	}
	return true
}

type runner struct {
	stdout             io.Writer
	stderr             io.Writer
	clock              func() time.Time
	appConfig          app.Config
	appFactory         func(dbPath string, clock func() time.Time) (*app.App, func() error, error)
	agentAuthenticated bool
	dbPath             string
	jsonOut            bool
}

func (r *runner) now() time.Time {
	return r.clock().In(model.Shanghai)
}

func (r *runner) openApp() (*app.App, func() error, error) {
	path := strings.TrimSpace(r.dbPath)
	if path == "" {
		var err error
		path, err = DefaultDBPath()
		if err != nil {
			return nil, nil, app.WrapError(app.CodeStorageUnavailable, false, "无法解析默认数据目录", err)
		}
	}
	if r.appFactory != nil {
		return r.appFactory(path, r.clock)
	}
	st, err := store.OpenStore(path)
	if err != nil {
		return nil, nil, app.MapError(err)
	}
	cfg := r.appConfig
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
	return a, st.Close, nil
}

// Run executes the yunshu CLI command tree and returns the spec §4 exit code.
func Run(ctx context.Context, args []string, opts Options) int {
	stdout := opts.Stdout
	if stdout == nil {
		stdout = os.Stdout
	}
	stderr := opts.Stderr
	if stderr == nil {
		stderr = os.Stderr
	}
	clock := opts.Clock
	if clock == nil {
		clock = func() time.Time { return time.Now().In(model.Shanghai) }
	}

	r := &runner{
		stdout:     stdout,
		stderr:     stderr,
		clock:      clock,
		appConfig:  opts.AppConfig,
		appFactory: opts.AppFactory,
	}
	// Agent credentials are checked before opening the database, including dry-runs.
	r.agentAuthenticated = opts.AgentAuthenticated

	// Pre-extract global flags (--db, --json) anywhere in args so users can place
	// them before or after subcommands without fighting Go's flag package.
	remaining, err := r.extractGlobals(args)
	if err != nil {
		return r.fail("cli.parse", err)
	}
	if len(remaining) == 0 || isHelpArg(remaining[0]) {
		r.printUsage()
		return ExitOK
	}

	switch remaining[0] {
	case "version":
		return r.cmdVersion(remaining[1:])
	case "today":
		return r.cmdToday(ctx, remaining[1:])
	case "ledger":
		return r.cmdLedger(ctx, remaining[1:])
	case "audit":
		return r.cmdAudit(ctx, remaining[1:])
	default:
		return r.fail("cli.dispatch", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("未知命令: %q（运行 yunshu --help 查看命令树）", remaining[0])))
	}
}

func isHelpArg(s string) bool {
	return s == "-h" || s == "--help" || s == "help"
}

func (r *runner) extractGlobals(args []string) ([]string, error) {
	out := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "--json":
			r.jsonOut = true
		case strings.HasPrefix(arg, "--json="):
			v, err := strconv.ParseBool(strings.TrimPrefix(arg, "--json="))
			if err != nil {
				return nil, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("--json 值无效: %q", arg))
			}
			r.jsonOut = v
		case arg == "--db":
			if i+1 >= len(args) {
				return nil, app.NewError(app.CodeInvalidArgument, false, "--db 缺少路径参数")
			}
			i++
			r.dbPath = args[i]
		case strings.HasPrefix(arg, "--db="):
			r.dbPath = strings.TrimPrefix(arg, "--db=")
		case arg == "--log-level":
			if i+1 >= len(args) {
				return nil, app.NewError(app.CodeInvalidArgument, false, "--log-level 缺少级别参数")
			}
			i++
			lvl, err := obs.ParseLevel(args[i])
			if err != nil {
				return nil, app.NewError(app.CodeInvalidArgument, false, err.Error())
			}
			if mgr, mErr := obs.NewManager(obs.Config{Level: lvl, Stderr: r.stderr, Format: "text"}); mErr == nil {
				obs.SetDefault(mgr)
			}
		case strings.HasPrefix(arg, "--log-level="):
			lvl, err := obs.ParseLevel(strings.TrimPrefix(arg, "--log-level="))
			if err != nil {
				return nil, app.NewError(app.CodeInvalidArgument, false, err.Error())
			}
			if mgr, mErr := obs.NewManager(obs.Config{Level: lvl, Stderr: r.stderr, Format: "text"}); mErr == nil {
				obs.SetDefault(mgr)
			}
		default:
			out = append(out, arg)
		}
	}
	return out, nil
}

// reorderFlags allows flags to appear after positional arguments (e.g. `edit led_1 --merchant X`).
func reorderFlags(args []string, boolFlags map[string]bool) []string {
	var flags, positionals []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			positionals = append(positionals, args[i+1:]...)
			break
		}
		if strings.HasPrefix(a, "-") && a != "-" {
			flags = append(flags, a)
			name := strings.TrimLeft(a, "-")
			isBool := boolFlags[name] || name == "h" || name == "help"
			if !strings.Contains(name, "=") && !isBool && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
			continue
		}
		positionals = append(positionals, a)
	}
	return append(flags, positionals...)
}

func (r *runner) writeEnvelopeJSON(v any) int {
	enc := json.NewEncoder(r.stdout)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		fmt.Fprintf(r.stderr, "error [YUNSHU_INTERNAL]: encode json: %v\n", err)
		return ExitInvalidInput
	}
	return ExitOK
}

func makeEnvelope[T any](asOf time.Time, state, scope, formula string, data *T, refs, warnings []string, prob *model.Error) model.Envelope[T] {
	if refs == nil {
		refs = []string{}
	}
	if warnings == nil {
		warnings = []string{}
	}
	return model.Envelope[T]{
		RequestID: model.NewRequestID(),
		State:     state,
		Data:      data,
		AsOf:      asOf.In(model.Shanghai).Format(time.RFC3339Nano),
		Timezone:  model.Shanghai.String(),
		DataScope: scope,
		Coverage:  model.EmptyCoverage(),
		Formula:   formula,
		Refs:      refs,
		Warnings:  warnings,
		Error:     prob,
	}
}

func (r *runner) fail(scope string, err error) int {
	ae := app.MapError(err)
	code := ExitCodeForError(ae)
	if r.jsonOut {
		env := model.ErrorEnvelope[any](r.now(), scope, "cli-v1", model.Error{
			Code:      ae.Code,
			Message:   ae.Message,
			Retryable: ae.Retryable,
		})
		_ = r.writeEnvelopeJSON(env)
		return code
	}
	fmt.Fprintf(r.stderr, "error [%s]: %s\n", ae.Code, ae.Message)
	return code
}

func (r *runner) printUsage() {
	fmt.Fprintln(r.stdout, `yunshu — 云枢本地财务 CLI（共享 internal/app 用例层）

用法:
  yunshu [--db <path>] [--json] <command> [args]

命令树:
  yunshu ledger list [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--status S] [--limit N] [--json]
  yunshu ledger add  --amount YUAN [--date D] [--merchant M] [--category C] [--account A] [--note N] [--dry-run] [--yes]
  yunshu ledger edit <entry-id> [--amount YUAN] [--date D] [--merchant M] [--category C] [--account A] [--note N] [--revision N] [--dry-run] [--yes]
  yunshu ledger void <entry-id> --reason R [--revision N] [--dry-run] [--yes]
  yunshu ledger confirm <entry-id>... [--revision N] [--reason R] [--dry-run] [--yes]
  yunshu today [--json]
  yunshu audit list [--limit N] [--json]
  yunshu audit verify [--json]
  yunshu version [--json]

约定:
  - 写操作默认 dry-run（只预览不落库）；确认提交请追加 --yes
  - 金额单位为元（如 --amount 88.5），内部精确换算为 int64 分
  - 退出码: 0 成功 | 2 输入/参数错误 | 3 权限/确认拒绝 | 4 审计链断裂 | 5 版本/幂等冲突 | 6 可重试忙/超时`)
}

type versionPayload struct {
	Version  string `json:"version"`
	Go       string `json:"go_version"`
	Timezone string `json:"timezone"`
	Formula  string `json:"formula"`
}

func (r *runner) cmdVersion(args []string) int {
	if len(args) > 0 && !isHelpArg(args[0]) {
		return r.fail("cli.version", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("version 不接受额外参数: %v", args)))
	}
	data := versionPayload{
		Version:  Version,
		Go:       runtime.Version(),
		Timezone: model.Shanghai.String(),
		Formula:  ledger.Formula,
	}
	if r.jsonOut {
		return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "cli.version", "cli-v1", &data, nil, nil, nil))
	}
	fmt.Fprintf(r.stdout, "yunshu %s (%s, tz=%s, formula=%s)\n", data.Version, data.Go, data.Timezone, data.Formula)
	return ExitOK
}

func (r *runner) cmdToday(ctx context.Context, args []string) int {
	if len(args) > 0 {
		if isHelpArg(args[0]) {
			fmt.Fprintln(r.stdout, "用法: yunshu today [--db <path>] [--json]")
			return ExitOK
		}
		return r.fail("cli.today", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("today 不接受额外参数: %v", args)))
	}
	a, cleanup, err := r.openApp()
	if err != nil {
		return r.fail("cli.today", err)
	}
	defer cleanup()

	env := a.Today(ctx)
	if env.State == model.StateError && env.Error != nil {
		if r.jsonOut {
			_ = r.writeEnvelopeJSON(env)
			return ExitCodeForError(app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
		}
		return r.fail("cli.today", app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
	}
	if r.jsonOut {
		return r.writeEnvelopeJSON(env)
	}

	d := env.Data
	fmt.Fprintf(r.stdout, "云枢今日概览 (%s)\n", d.PeriodLabel)
	fmt.Fprintf(r.stdout, "截至时间: %s (%s)\n", env.AsOf, env.Timezone)
	fmt.Fprintf(r.stdout, "数据状态: %s | 口径: %s\n", env.State, env.DataScope)
	fmt.Fprintf(r.stdout, "本月已确认支出: %s (%d 笔)\n", FormatOptionalMinor(d.Mtd.TotalMinor, d.Mtd.Currency), d.Mtd.EntryCount)
	fmt.Fprintf(r.stdout, "累计已确认: %d 笔 | 待确认: %d 笔 (%s)\n", d.ConfirmedCount, d.Pending.Count, FormatOptionalMinor(d.Pending.AmountMinor, d.Mtd.Currency))
	if len(env.Warnings) > 0 {
		fmt.Fprintln(r.stdout, "提示:")
		for _, w := range env.Warnings {
			fmt.Fprintf(r.stdout, "  - %s\n", w)
		}
	}
	if len(d.RecentEntries) > 0 {
		fmt.Fprintln(r.stdout, "\n最近账目:")
		tw := tabwriter.NewWriter(r.stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(tw, "ID\t日期\t状态\t金额\t商户\t分类")
		for _, row := range d.RecentEntries {
			merchant := "—"
			if row.MerchantName != nil && *row.MerchantName != "" {
				merchant = *row.MerchantName
			}
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n",
				row.EntryID, row.BusinessDate, row.Status,
				FormatMinor(row.AmountMinor, row.Currency), merchant, row.CategoryName,
			)
		}
		_ = tw.Flush()
	}
	return ExitOK
}

func (r *runner) cmdLedger(ctx context.Context, args []string) int {
	if len(args) == 0 || isHelpArg(args[0]) {
		fmt.Fprintln(r.stdout, "用法: yunshu ledger <list|add|edit|void|confirm> [flags]")
		return ExitOK
	}
	switch args[0] {
	case "list":
		return r.cmdLedgerList(ctx, args[1:])
	case "add":
		return r.cmdLedgerAdd(ctx, args[1:])
	case "edit":
		return r.cmdLedgerEdit(ctx, args[1:])
	case "void":
		return r.cmdLedgerVoid(ctx, args[1:])
	case "confirm":
		return r.cmdLedgerConfirm(ctx, args[1:])
	default:
		return r.fail("cli.ledger", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("未知 ledger 子命令: %q（可选 list|add|edit|void|confirm）", args[0])))
	}
}

func (r *runner) cmdLedgerList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("ledger list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var from, to, status string
	var limit int
	fs.StringVar(&from, "from", "", "start business date YYYY-MM-DD")
	fs.StringVar(&to, "to", "", "end business date YYYY-MM-DD")
	fs.StringVar(&status, "status", "all", "status filter: all|pending|confirmed|excluded|voided")
	fs.IntVar(&limit, "limit", app.DefaultListLimit, "max rows")

	if err := fs.Parse(reorderFlags(args, map[string]bool{})); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(r.stdout, "用法: yunshu ledger list [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--status S] [--limit N] [--json]")
			return ExitOK
		}
		return r.fail("ledger.list", app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	if fs.NArg() > 0 {
		return r.fail("ledger.list", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("ledger list 不接受位置参数: %v", fs.Args())))
	}

	a, cleanup, err := r.openApp()
	if err != nil {
		return r.fail("ledger.list", err)
	}
	defer cleanup()

	res, err := a.ListEntries(ctx, app.ListEntriesQuery{
		From:   from,
		To:     to,
		Status: status,
		Limit:  limit,
	})
	if err != nil {
		return r.fail("ledger.list", err)
	}

	scope := fmt.Sprintf("status=%s; from=%s; to=%s; limit=%d", status, emptyDash(from), emptyDash(to), limit)
	state := model.StateComplete
	if res.Total == 0 {
		state = model.StateEmpty
	}
	refs := make([]string, 0, len(res.Items))
	for _, it := range res.Items {
		refs = append(refs, it.EntryID)
	}
	if r.jsonOut {
		return r.writeEnvelopeJSON(makeEnvelope(r.now(), state, scope, ledger.Formula, &res, refs, nil, nil))
	}

	if len(res.Items) == 0 {
		fmt.Fprintln(r.stdout, "暂无匹配账目。")
		return ExitOK
	}
	tw := tabwriter.NewWriter(r.stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\t日期\t状态\t方向\t金额\t商户\t分类\t版本")
	for _, it := range res.Items {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\tv%d\n",
			it.EntryID, it.BusinessDate, it.Status, it.Direction,
			FormatMinor(it.AmountMinor, it.Currency),
			derefDash(it.MerchantName), derefDash(it.CategoryID), it.Revision,
		)
	}
	_ = tw.Flush()
	fmt.Fprintf(r.stdout, "\n共 %d 条（显示 %d 条）\n", res.Total, len(res.Items))
	return ExitOK
}

type dryRunPayload struct {
	DryRun         bool   `json:"dry_run"`
	Action         string `json:"action"`
	IdempotencyKey string `json:"idempotency_key"`
	Summary        string `json:"summary"`
	Details        any    `json:"details"`
}

func (r *runner) cmdLedgerAdd(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("ledger add", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var amountStr, dateStr, merchant, category, account, note, direction, currency, reason, idemKey string
	var dryRun, yes, confirm bool
	fs.StringVar(&amountStr, "amount", "", "amount in yuan (e.g. 88.5)")
	fs.StringVar(&dateStr, "date", "", "occurred date YYYY-MM-DD or RFC3339")
	fs.StringVar(&merchant, "merchant", "", "merchant name")
	fs.StringVar(&category, "category", "", "category id")
	fs.StringVar(&account, "account", "", "account id")
	fs.StringVar(&note, "note", "", "note")
	fs.StringVar(&direction, "direction", "", "expense|income|refund|transfer")
	fs.StringVar(&currency, "currency", "CNY", "ISO 4217 currency")
	fs.StringVar(&reason, "reason", "", "audit reason")
	fs.StringVar(&idemKey, "idempotency-key", "", "optional caller idempotency key")
	fs.BoolVar(&dryRun, "dry-run", false, "preview without writing (default unless --yes)")
	fs.BoolVar(&yes, "yes", false, "commit write to SQLite")
	fs.BoolVar(&yes, "y", false, "commit write to SQLite (shorthand)")
	fs.BoolVar(&confirm, "confirm", false, "directly confirm entry")

	boolFlags := map[string]bool{"dry-run": true, "yes": true, "y": true, "confirm": true}
	if err := fs.Parse(reorderFlags(args, boolFlags)); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(r.stdout, "用法: yunshu ledger add --amount YUAN [--date D] [--merchant M] [--category C] [--account A] [--note N] [--dry-run] [--yes]")
			return ExitOK
		}
		return r.fail("ledger.add", app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	if fs.NArg() > 0 {
		if len(fs.Args()) == 1 && tokenLike(fs.Arg(0)) {
			return r.fail("ledger.add", app.NewError(app.CodeInvalidArgument, false, "ledger add 的 --confirm 是布尔开关，不需要 token（C 级确认令牌用于 subscription、anomaly 等命令）"))
		}
		return r.fail("ledger.add", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("ledger add 不接受多余位置参数: %v", fs.Args())))
	}
	if confirm && r.agentAuthenticated {
		return r.fail("ledger.add", app.NewError(app.CodePermissionDenied, false, "Agent 凭据推账必须先入待确认队列；请去掉 --confirm"))
	}
	if strings.TrimSpace(amountStr) == "" {
		return r.fail("ledger.add", app.NewError(app.CodeInvalidArgument, false, "必须提供 --amount（单位：元，如 --amount 88.5）").WithDetail("field", "amount"))
	}
	amountMinor, err := ParseYuanToMinor(amountStr)
	if err != nil {
		return r.fail("ledger.add", err)
	}
	if dateStr != "" {
		if _, err := parseCLIDate(dateStr); err != nil {
			return r.fail("ledger.add", err)
		}
	}

	key := strings.TrimSpace(idemKey)
	if key == "" {
		key = NewIdempotencyKey("add", r.now())
	}

	req := app.WriteRequest{
		IdempotencyKey: key,
		Entrypoint:     "cli",
		ActorType:      "user",
		ActorID:        "cli-user",
		OccurredAt:     strings.TrimSpace(dateStr),
		AmountMinor:    amountMinor,
		Currency:       strings.ToUpper(strings.TrimSpace(currency)),
		Direction:      strings.ToLower(strings.TrimSpace(direction)),
		AccountID:      strings.TrimSpace(account),
		CategoryID:     optStringPtr(category),
		MerchantName:   optStringPtr(merchant),
		Note:           optStringPtr(note),
		Reason:         strings.TrimSpace(reason),
	}

	// Default dry-run unless --yes is passed (and --dry-run explicitly overrides --yes).
	if dryRun || !yes {
		preview := dryRunPayload{
			DryRun:         true,
			Action:         app.ActionEntryRecord,
			IdempotencyKey: key,
			Summary:        fmt.Sprintf("将新增 1 笔%s：%s（%d 分），商户 %s，日期 %s", map[bool]string{true: "并直接确认入账", false: "待确认账目"}[confirm], FormatMinor(amountMinor, req.Currency), amountMinor, derefDash(req.MerchantName), emptyOrNow(req.OccurredAt, r.now())),
			Details:        req,
		}
		if r.jsonOut {
			return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "ledger.add; dry_run=true", "cli-v1", &preview, nil, []string{"dry_run: 未落库，追加 --yes 执行写入"}, nil))
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] %s\n", preview.Summary)
		status := "pending"
		if confirm {
			status = "confirmed"
			fmt.Fprintln(r.stdout, "  审计: entry.record + entry.confirm")
		}
		fmt.Fprintf(r.stdout, "  状态: %s | 币种: %s | 幂等键: %s\n", status, req.Currency, key)
		fmt.Fprintln(r.stdout, "未落库。确认提交请追加 --yes。")
		return ExitOK
	}

	a, cleanup, err := r.openApp()
	if err != nil {
		return r.fail("ledger.add", err)
	}
	defer cleanup()

	if confirm {
		cres, err := a.RecordAndConfirmEntry(ctx, req)
		if err != nil {
			return r.fail("ledger.add", err)
		}
		refs := []string{cres.EntryID, cres.Record.AuditID, cres.Confirm.AuditID, cres.Record.ChangeID, cres.Confirm.ChangeID}
		if r.jsonOut {
			return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "ledger.add", "cli-v1", &cres, refs, nil, nil))
		}
		fmt.Fprintf(r.stdout, "已记账并确认: %s\n  金额: %s (%d 分) | 状态: %s | 版本: v%d\n  审计: %s → %s | 变更: %s (#%d), %s (#%d)\n", cres.EntryID, FormatMinor(cres.Entry.AmountMinor, cres.Entry.Currency), cres.Entry.AmountMinor, cres.Status, cres.Revision, cres.Record.AuditID, cres.Confirm.AuditID, cres.Record.ChangeID, cres.Record.ChangeSeq, cres.Confirm.ChangeID, cres.Confirm.ChangeSeq)
		return ExitOK
	}
	res, err := a.RecordEntry(ctx, req)
	if err != nil {
		return r.fail("ledger.add", err)
	}
	if r.jsonOut {
		return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "ledger.add", "cli-v1", &res, []string{res.EntryID, res.AuditID, res.ChangeID}, nil, nil))
	}
	fmt.Fprintf(r.stdout, "已记账: %s\n", res.EntryID)
	fmt.Fprintf(r.stdout, "  金额: %s (%d 分) | 状态: %s | 版本: v%d\n", FormatMinor(res.Entry.AmountMinor, res.Entry.Currency), res.Entry.AmountMinor, res.Status, res.Revision)
	fmt.Fprintf(r.stdout, "  日期: %s | 商户: %s | 审计: %s | 变更: %s (#%d)\n", res.Entry.BusinessDate, derefDash(res.Entry.MerchantName), res.AuditID, res.ChangeID, res.ChangeSeq)
	return ExitOK
}

func (r *runner) cmdLedgerEdit(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("ledger edit", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var amountStr, dateStr, merchant, category, account, note, direction, currency, reason, idemKey string
	var revision int
	var dryRun, yes bool
	fs.StringVar(&amountStr, "amount", "", "new amount in yuan")
	fs.StringVar(&dateStr, "date", "", "new occurred date")
	fs.StringVar(&merchant, "merchant", "", "new merchant name")
	fs.StringVar(&category, "category", "", "new category id")
	fs.StringVar(&account, "account", "", "new account id")
	fs.StringVar(&note, "note", "", "new note")
	fs.StringVar(&direction, "direction", "", "new direction")
	fs.StringVar(&currency, "currency", "", "new currency")
	fs.StringVar(&reason, "reason", "", "audit reason")
	fs.IntVar(&revision, "revision", 0, "expected revision for optimistic locking")
	fs.StringVar(&idemKey, "idempotency-key", "", "optional caller idempotency key")
	fs.BoolVar(&dryRun, "dry-run", false, "preview without writing (default unless --yes)")
	fs.BoolVar(&yes, "yes", false, "commit write to SQLite")
	fs.BoolVar(&yes, "y", false, "commit write to SQLite (shorthand)")

	boolFlags := map[string]bool{"dry-run": true, "yes": true, "y": true}
	if err := fs.Parse(reorderFlags(args, boolFlags)); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(r.stdout, "用法: yunshu ledger edit <entry-id> [--amount YUAN] [--merchant M] [--date D] [--category C] [--account A] [--note N] [--revision N] [--dry-run] [--yes]")
			return ExitOK
		}
		return r.fail("ledger.edit", app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	if fs.NArg() != 1 {
		return r.fail("ledger.edit", app.NewError(app.CodeInvalidArgument, false, "ledger edit 需要且仅需要 1 个 <entry-id>"))
	}
	entryID := strings.TrimSpace(fs.Arg(0))

	visited := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { visited[f.Name] = true })

	var amountMinor int64
	if visited["amount"] {
		var err error
		amountMinor, err = ParseYuanToMinor(amountStr)
		if err != nil {
			return r.fail("ledger.edit", err)
		}
	}
	if visited["date"] {
		if _, err := parseCLIDate(dateStr); err != nil {
			return r.fail("ledger.edit", err)
		}
	}
	if visited["revision"] && revision <= 0 {
		return r.fail("ledger.edit", app.NewError(app.CodeInvalidArgument, false, "--revision 必须为正整数").WithDetail("field", "revision"))
	}

	req := app.WriteRequest{
		Entrypoint:       "cli",
		ActorType:        "user",
		ActorID:          "cli-user",
		ExpectedRevision: revision,
		OccurredAt:       strings.TrimSpace(dateStr),
		AmountMinor:      amountMinor,
		Currency:         strings.ToUpper(strings.TrimSpace(currency)),
		Direction:        strings.ToLower(strings.TrimSpace(direction)),
		AccountID:        strings.TrimSpace(account),
		Reason:           strings.TrimSpace(reason),
	}
	if visited["category"] {
		v := category
		req.CategoryID = &v
	}
	if visited["merchant"] {
		v := merchant
		req.MerchantName = &v
	}
	if visited["note"] {
		v := note
		req.Note = &v
	}

	hasChange := visited["amount"] || visited["date"] || visited["merchant"] || visited["category"] ||
		visited["account"] || visited["note"] || visited["direction"] || visited["currency"]
	if !hasChange {
		return r.fail("ledger.edit", app.NewError(app.CodeInvalidArgument, false, "ledger edit 至少需要一个待修改字段（如 --amount / --merchant / --note）"))
	}

	a, cleanup, err := r.openApp()
	if err != nil {
		return r.fail("ledger.edit", err)
	}
	defer cleanup()

	current, err := a.GetEntry(ctx, entryID)
	if err != nil {
		return r.fail("ledger.edit", err)
	}
	if !visited["revision"] {
		req.ExpectedRevision = current.Revision
	} else if current.Revision != revision {
		return r.fail("ledger.edit", app.NewError(app.CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", revision, current.Revision)).WithDetail("entry_id", entryID))
	}

	key := strings.TrimSpace(idemKey)
	if key == "" {
		key = NewIdempotencyKey("edit", r.now())
	}
	req.IdempotencyKey = key

	if dryRun || !yes {
		preview := dryRunPayload{
			DryRun:         true,
			Action:         app.ActionEntryEdit,
			IdempotencyKey: key,
			Summary:        fmt.Sprintf("将编辑账目 %s (当前 v%d -> v%d)", entryID, current.Revision, current.Revision+1),
			Details: map[string]any{
				"before":  current,
				"request": req,
			},
		}
		if r.jsonOut {
			return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "ledger.edit; dry_run=true", "cli-v1", &preview, []string{entryID}, []string{"dry_run: 未落库，追加 --yes 执行写入"}, nil))
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] %s\n", preview.Summary)
		fmt.Fprintf(r.stdout, "  原金额: %s | 原商户: %s | 幂等键: %s\n", FormatMinor(current.AmountMinor, current.Currency), derefDash(current.MerchantName), key)
		fmt.Fprintln(r.stdout, "未落库。确认提交请追加 --yes。")
		return ExitOK
	}

	res, err := a.EditEntry(ctx, entryID, req)
	if err != nil {
		return r.fail("ledger.edit", err)
	}
	if r.jsonOut {
		return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "ledger.edit", "cli-v1", &res, []string{res.EntryID, res.AuditID, res.ChangeID}, nil, nil))
	}
	fmt.Fprintf(r.stdout, "已更新: %s (v%d)\n", res.EntryID, res.Revision)
	fmt.Fprintf(r.stdout, "  金额: %s | 商户: %s | 状态: %s | 审计: %s\n", FormatMinor(res.Entry.AmountMinor, res.Entry.Currency), derefDash(res.Entry.MerchantName), res.Status, res.AuditID)
	return ExitOK
}

func (r *runner) cmdLedgerVoid(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("ledger void", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var reason, idemKey string
	var revision int
	var dryRun, yes bool
	fs.StringVar(&reason, "reason", "", "void reason (required)")
	fs.IntVar(&revision, "revision", 0, "expected revision")
	fs.StringVar(&idemKey, "idempotency-key", "", "optional caller idempotency key")
	fs.BoolVar(&dryRun, "dry-run", false, "preview without writing (default unless --yes)")
	fs.BoolVar(&yes, "yes", false, "commit write to SQLite")
	fs.BoolVar(&yes, "y", false, "commit write to SQLite (shorthand)")

	boolFlags := map[string]bool{"dry-run": true, "yes": true, "y": true}
	if err := fs.Parse(reorderFlags(args, boolFlags)); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(r.stdout, "用法: yunshu ledger void <entry-id> --reason R [--revision N] [--dry-run] [--yes]")
			return ExitOK
		}
		return r.fail("ledger.void", app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	if fs.NArg() != 1 {
		return r.fail("ledger.void", app.NewError(app.CodeInvalidArgument, false, "ledger void 需要且仅需要 1 个 <entry-id>"))
	}
	entryID := strings.TrimSpace(fs.Arg(0))
	if strings.TrimSpace(reason) == "" {
		return r.fail("ledger.void", app.NewError(app.CodeInvalidArgument, false, "作废账目必须提供 --reason").WithDetail("field", "reason"))
	}

	visited := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { visited[f.Name] = true })
	if visited["revision"] && revision <= 0 {
		return r.fail("ledger.void", app.NewError(app.CodeInvalidArgument, false, "--revision 必须为正整数").WithDetail("field", "revision"))
	}

	a, cleanup, err := r.openApp()
	if err != nil {
		return r.fail("ledger.void", err)
	}
	defer cleanup()

	current, err := a.GetEntry(ctx, entryID)
	if err != nil {
		return r.fail("ledger.void", err)
	}
	if !visited["revision"] {
		revision = current.Revision
	} else if current.Revision != revision {
		return r.fail("ledger.void", app.NewError(app.CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", revision, current.Revision)).WithDetail("entry_id", entryID))
	}

	key := strings.TrimSpace(idemKey)
	if key == "" {
		key = NewIdempotencyKey("void", r.now())
	}
	req := app.WriteRequest{
		IdempotencyKey:   key,
		ExpectedRevision: revision,
		Entrypoint:       "cli",
		ActorType:        "user",
		ActorID:          "cli-user",
		Reason:           strings.TrimSpace(reason),
	}

	if dryRun || !yes {
		preview := dryRunPayload{
			DryRun:         true,
			Action:         app.ActionEntryVoid,
			IdempotencyKey: key,
			Summary:        fmt.Sprintf("将作废账目 %s（保留记录，状态 %s -> voided，原因：%s）", entryID, current.Status, req.Reason),
			Details: map[string]any{
				"entry":   current,
				"request": req,
			},
		}
		if r.jsonOut {
			return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "ledger.void; dry_run=true", "cli-v1", &preview, []string{entryID}, []string{"dry_run: 未落库，追加 --yes 执行写入"}, nil))
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] %s\n", preview.Summary)
		fmt.Fprintf(r.stdout, "  金额: %s | 商户: %s | 版本: v%d | 幂等键: %s\n", FormatMinor(current.AmountMinor, current.Currency), derefDash(current.MerchantName), current.Revision, key)
		fmt.Fprintln(r.stdout, "未落库。确认提交请追加 --yes。")
		return ExitOK
	}

	res, err := a.VoidEntry(ctx, entryID, req)
	if err != nil {
		return r.fail("ledger.void", err)
	}
	if r.jsonOut {
		return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "ledger.void", "cli-v1", &res, []string{res.EntryID, res.AuditID, res.ChangeID}, nil, nil))
	}
	fmt.Fprintf(r.stdout, "已作废: %s (status=%s, v%d)\n", res.EntryID, res.Status, res.Revision)
	fmt.Fprintf(r.stdout, "  原因: %s | 审计: %s | 变更: %s (#%d)\n", derefDash(res.Entry.VoidReason), res.AuditID, res.ChangeID, res.ChangeSeq)
	return ExitOK
}

func (r *runner) cmdLedgerConfirm(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("ledger confirm", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var reason, idemKey string
	var revision int
	var dryRun, yes bool
	fs.StringVar(&reason, "reason", "", "confirmation reason")
	fs.IntVar(&revision, "revision", 0, "optional uniform expected revision")
	fs.StringVar(&idemKey, "idempotency-key", "", "optional caller idempotency key")
	fs.BoolVar(&dryRun, "dry-run", false, "preview without writing (default unless --yes)")
	fs.BoolVar(&yes, "yes", false, "commit write to SQLite")
	fs.BoolVar(&yes, "y", false, "commit write to SQLite (shorthand)")

	boolFlags := map[string]bool{"dry-run": true, "yes": true, "y": true}
	if err := fs.Parse(reorderFlags(args, boolFlags)); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(r.stdout, "用法: yunshu ledger confirm <entry-id>... [--revision N] [--reason R] [--dry-run] [--yes]")
			return ExitOK
		}
		return r.fail("ledger.confirm", app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	entryIDs := fs.Args()
	if len(entryIDs) == 0 {
		return r.fail("ledger.confirm", app.NewError(app.CodeInvalidArgument, false, "ledger confirm 至少需要 1 个 <entry-id>"))
	}

	visited := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { visited[f.Name] = true })
	if visited["revision"] && revision <= 0 {
		return r.fail("ledger.confirm", app.NewError(app.CodeInvalidArgument, false, "--revision 必须为正整数").WithDetail("field", "revision"))
	}

	a, cleanup, err := r.openApp()
	if err != nil {
		return r.fail("ledger.confirm", err)
	}
	defer cleanup()

	key := strings.TrimSpace(idemKey)
	if key == "" {
		key = NewIdempotencyKey("confirm", r.now())
	}
	req := app.WriteRequest{
		IdempotencyKey:   key,
		ExpectedRevision: revision,
		Entrypoint:       "cli",
		ActorType:        "user",
		ActorID:          "cli-user",
		Reason:           strings.TrimSpace(reason),
	}

	if dryRun || !yes {
		snaps := make([]app.EntrySnapshot, 0, len(entryIDs))
		for _, id := range entryIDs {
			s, err := a.GetEntry(ctx, id)
			if err != nil {
				return r.fail("ledger.confirm", err)
			}
			snaps = append(snaps, s)
		}
		preview := dryRunPayload{
			DryRun:         true,
			Action:         app.ActionEntryConfirm,
			IdempotencyKey: key,
			Summary:        fmt.Sprintf("将批量确认 %d 笔待确认账目（单事务原子提交）", len(snaps)),
			Details:        snaps,
		}
		if r.jsonOut {
			return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "ledger.confirm; dry_run=true", "cli-v1", &preview, entryIDs, []string{"dry_run: 未落库，追加 --yes 执行写入"}, nil))
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] %s\n", preview.Summary)
		for _, s := range snaps {
			fmt.Fprintf(r.stdout, "  - %s  %s  %s  (%s, v%d)\n", s.EntryID, s.BusinessDate, FormatMinor(s.AmountMinor, s.Currency), s.Status, s.Revision)
		}
		fmt.Fprintf(r.stdout, "  幂等键: %s\n未落库。确认提交请追加 --yes。\n", key)
		return ExitOK
	}

	results, err := a.ConfirmEntries(ctx, entryIDs, req)
	if err != nil {
		return r.fail("ledger.confirm", err)
	}
	if r.jsonOut {
		payload := struct {
			Confirmed int               `json:"confirmed"`
			Results   []app.WriteResult `json:"results"`
		}{Confirmed: len(results), Results: results}
		refs := make([]string, 0, len(results)*2)
		for _, res := range results {
			refs = append(refs, res.EntryID, res.AuditID)
		}
		return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "ledger.confirm", "cli-v1", &payload, refs, nil, nil))
	}
	fmt.Fprintf(r.stdout, "已批量确认 %d 笔账目:\n", len(results))
	for _, res := range results {
		fmt.Fprintf(r.stdout, "  - %s  %s  v%d  audit=%s  change=%s (#%d)\n",
			res.EntryID, FormatMinor(res.Entry.AmountMinor, res.Entry.Currency), res.Revision, res.AuditID, res.ChangeID, res.ChangeSeq,
		)
	}
	return ExitOK
}

func (r *runner) cmdAudit(ctx context.Context, args []string) int {
	if len(args) == 0 || isHelpArg(args[0]) {
		fmt.Fprintln(r.stdout, "用法: yunshu audit <list|verify> [flags]")
		return ExitOK
	}
	switch args[0] {
	case "list":
		return r.cmdAuditList(ctx, args[1:])
	case "verify":
		return r.cmdAuditVerify(ctx, args[1:])
	default:
		return r.fail("cli.audit", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("未知 audit 子命令: %q（可选 list|verify）", args[0])))
	}
}

type auditListPayload struct {
	Items []app.AuditEntry `json:"items"`
	Total int              `json:"total"`
}

func (r *runner) cmdAuditList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("audit list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var limit int
	fs.IntVar(&limit, "limit", 50, "max audit events")
	if err := fs.Parse(reorderFlags(args, map[string]bool{})); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(r.stdout, "用法: yunshu audit list [--limit N] [--json]")
			return ExitOK
		}
		return r.fail("audit.list", app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	if limit < 0 {
		return r.fail("audit.list", app.NewError(app.CodeInvalidArgument, false, "--limit 必须为非负整数").WithDetail("field", "limit"))
	}

	a, cleanup, err := r.openApp()
	if err != nil {
		return r.fail("audit.list", err)
	}
	defer cleanup()

	events, err := a.ListAuditEvents(ctx, limit)
	if err != nil {
		return r.fail("audit.list", err)
	}
	payload := auditListPayload{Items: events, Total: len(events)}
	state := model.StateComplete
	if len(events) == 0 {
		state = model.StateEmpty
	}
	refs := make([]string, 0, len(events))
	for _, ev := range events {
		refs = append(refs, ev.AuditID)
	}
	if r.jsonOut {
		return r.writeEnvelopeJSON(makeEnvelope(r.now(), state, fmt.Sprintf("audit.list; limit=%d", limit), "cli-v1", &payload, refs, nil, nil))
	}
	if len(events) == 0 {
		fmt.Fprintln(r.stdout, "暂无审计事件。")
		return ExitOK
	}
	tw := tabwriter.NewWriter(r.stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "AUDIT_ID\t时间\t入口\t权限\t动作\t资源\tHASH")
	for _, ev := range events {
		shortHash := ev.EventHash
		if len(shortHash) > 20 {
			shortHash = shortHash[:20] + "…"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\n",
			ev.AuditID, ev.OccurredAt, ev.Entrypoint, ev.PermissionUsed,
			ev.Action, strings.Join(ev.ResourceRefs, ","), shortHash,
		)
	}
	_ = tw.Flush()
	return ExitOK
}

func (r *runner) cmdAuditVerify(ctx context.Context, args []string) int {
	if len(args) > 0 {
		if isHelpArg(args[0]) {
			fmt.Fprintln(r.stdout, "用法: yunshu audit verify [--db <path>] [--json]")
			return ExitOK
		}
		return r.fail("audit.verify", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("audit verify 不接受额外参数: %v", args)))
	}
	a, cleanup, err := r.openApp()
	if err != nil {
		return r.fail("audit.verify", err)
	}
	defer cleanup()

	report, err := a.VerifyAuditChain(ctx)
	if err != nil {
		ae := app.MapError(err)
		code := ExitCodeForError(ae)
		if r.jsonOut {
			env := makeEnvelope(r.now(), model.StateError, "audit.verify", "cli-v1", &report, []string{report.BrokenAtAuditID}, nil, &model.Error{
				Code:      ae.Code,
				Message:   ae.Message,
				Retryable: ae.Retryable,
			})
			_ = r.writeEnvelopeJSON(env)
			return code
		}
		fmt.Fprintf(r.stderr, "error [%s]: 审计链断裂 at %s (%s)\n", ae.Code, emptyDash(report.BrokenAtAuditID), report.BrokenReason)
		return code
	}

	if r.jsonOut {
		return r.writeEnvelopeJSON(makeEnvelope(r.now(), model.StateComplete, "audit.verify", "cli-v1", &report, nil, nil, nil))
	}
	fmt.Fprintf(r.stdout, "AUDIT CHAIN OK: %d 条审计事件校验通过\n", report.Count)
	if report.HeadHash != "" {
		fmt.Fprintf(r.stdout, "  head_hash: %s\n", report.HeadHash)
	}
	return ExitOK
}

func parseCLIDate(raw string) (time.Time, error) {
	s := strings.TrimSpace(raw)
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.In(model.Shanghai), nil
	}
	for _, layout := range []string{"2006-01-02", "2006-01-02 15:04:05", "2006-01-02 15:04"} {
		if t, err := time.ParseInLocation(layout, s, model.Shanghai); err == nil {
			return t, nil
		}
	}
	return time.Time{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("日期格式无效（支持 YYYY-MM-DD 或 RFC3339）: %q", raw)).WithDetail("field", "date")
}

func optStringPtr(s string) *string {
	t := strings.TrimSpace(s)
	if t == "" {
		return nil
	}
	return &t
}

func derefDash(p *string) string {
	if p == nil || strings.TrimSpace(*p) == "" {
		return "—"
	}
	return *p
}

func emptyDash(s string) string {
	if strings.TrimSpace(s) == "" {
		return "—"
	}
	return s
}

func emptyOrNow(s string, now time.Time) string {
	if strings.TrimSpace(s) == "" {
		return now.Format(time.DateOnly)
	}
	return s
}
