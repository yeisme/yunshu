package cli_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"
	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

var fixedTime = time.Date(2026, 11, 24, 14, 30, 0, 0, model.Shanghai)

type cliEnv struct {
	dbPath string
	clock  func() time.Time
}

func newCLIEnv(t *testing.T) *cliEnv {
	t.Helper()
	return &cliEnv{
		dbPath: filepath.Join(t.TempDir(), "yunshu.db"),
		clock:  func() time.Time { return fixedTime },
	}
}

func (e *cliEnv) run(args ...string) (int, string, string) {
	var out, errBuf bytes.Buffer
	full := append([]string{"--db", e.dbPath}, args...)
	code := cli.Run(context.Background(), full, cli.Options{
		Stdout: &out,
		Stderr: &errBuf,
		Clock:  e.clock,
	})
	return code, out.String(), errBuf.String()
}

func (e *cliEnv) openApp(t *testing.T) (*app.App, func()) {
	t.Helper()
	st, err := store.OpenStore(e.dbPath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	a := app.New(st, app.WithClock(e.clock), app.WithConfig(app.Config{DefaultEntrypoint: "cli"}))
	return a, func() { _ = st.Close() }
}

// Required Test #1: ledger add --amount 88.5 -> DB has ¥88.50 (8850分), status pending.
func TestLedgerAddAmount88_5Stores8850Pending(t *testing.T) {
	env := newCLIEnv(t)

	code, stdout, stderr := env.run("ledger", "add", "--amount", "88.5", "--date", "2026-11-24", "--merchant", "瑞幸咖啡", "--note", "拿铁", "--yes")
	if code != cli.ExitOK {
		t.Fatalf("expected exit 0, got %d (stderr=%s)", code, stderr)
	}
	if !strings.Contains(stdout, "¥88.50") || !strings.Contains(stdout, "8850") || !strings.Contains(stdout, "pending") {
		t.Fatalf("unexpected stdout: %s", stdout)
	}

	a, closeDB := env.openApp(t)
	defer closeDB()
	list, err := a.ListEntries(context.Background(), app.ListEntriesQuery{})
	if err != nil || list.Total != 1 {
		t.Fatalf("expected 1 entry in DB, got %+v err=%v", list, err)
	}
	got := list.Items[0]
	if got.AmountMinor != 8850 || got.Status != "pending" || got.BusinessDate != "2026-11-24" {
		t.Fatalf("unexpected persisted entry: %+v", got)
	}
	if got.MerchantName == nil || *got.MerchantName != "瑞幸咖啡" {
		t.Fatalf("merchant mismatch: %+v", got.MerchantName)
	}
}

// Required Test #2: --amount 0 -> exit code 2, nothing persisted.
func TestLedgerAddZeroAmountExits2NoWrite(t *testing.T) {
	env := newCLIEnv(t)

	for _, bad := range []string{"0", "0.00", "-12.5"} {
		code, _, stderr := env.run("ledger", "add", "--amount", bad, "--date", "2026-11-24", "--merchant", "测试", "--yes")
		if code != cli.ExitInvalidInput {
			t.Fatalf("--amount %q expected exit 2, got %d (stderr=%s)", bad, code, stderr)
		}
	}

	a, closeDB := env.openApp(t)
	defer closeDB()
	list, err := a.ListEntries(context.Background(), app.ListEntriesQuery{})
	if err != nil || list.Total != 0 {
		t.Fatalf("expected 0 entries persisted on invalid amounts, got %d (err=%v)", list.Total, err)
	}
}

// Required Test #3: --amount abc -> exit code 2 (+ structured JSON error when --json).
func TestLedgerAddInvalidAmountExits2(t *testing.T) {
	env := newCLIEnv(t)

	// Human mode: error goes to stderr.
	code, stdout, stderr := env.run("ledger", "add", "--amount", "abc", "--yes")
	if code != cli.ExitInvalidInput {
		t.Fatalf("expected exit 2, got %d", code)
	}
	if stdout != "" || !strings.Contains(stderr, app.CodeInvalidArgument) {
		t.Fatalf("human error should go to stderr only: stdout=%q stderr=%q", stdout, stderr)
	}

	// JSON mode: structured error Envelope goes to stdout.
	code2, stdout2, stderr2 := env.run("ledger", "add", "--amount", "abc", "--yes", "--json")
	if code2 != cli.ExitInvalidInput {
		t.Fatalf("expected exit 2 in --json mode, got %d", code2)
	}
	if stderr2 != "" {
		t.Fatalf("--json error should write to stdout, got stderr=%q", stderr2)
	}
	var errEnv model.Envelope[any]
	if err := json.Unmarshal([]byte(stdout2), &errEnv); err != nil {
		t.Fatalf("invalid json error envelope: %v (raw=%s)", err, stdout2)
	}
	if errEnv.State != model.StateError || errEnv.Error == nil || errEnv.Error.Code != app.CodeInvalidArgument {
		t.Fatalf("unexpected error envelope: %+v", errEnv)
	}
}

// Required Test #4: ledger add without --yes -> dry-run, DB unchanged.
func TestLedgerAddWithoutYesIsDryRun(t *testing.T) {
	env := newCLIEnv(t)

	code, stdout, stderr := env.run("ledger", "add", "--amount", "88.5", "--date", "2026-11-24", "--merchant", "星巴克")
	if code != cli.ExitOK {
		t.Fatalf("dry-run expected exit 0, got %d (stderr=%s)", code, stderr)
	}
	if !strings.Contains(stdout, "DRY-RUN") || !strings.Contains(stdout, "¥88.50") {
		t.Fatalf("expected DRY-RUN preview in stdout, got: %s", stdout)
	}

	// Explicit --dry-run overrides --yes for safety.
	code2, stdout2, _ := env.run("ledger", "add", "--amount", "88.5", "--date", "2026-11-24", "--merchant", "星巴克", "--yes", "--dry-run")
	if code2 != cli.ExitOK || !strings.Contains(stdout2, "DRY-RUN") {
		t.Fatalf("--dry-run must override --yes: code=%d stdout=%s", code2, stdout2)
	}

	a, closeDB := env.openApp(t)
	defer closeDB()
	list, err := a.ListEntries(context.Background(), app.ListEntriesQuery{})
	if err != nil || list.Total != 0 {
		t.Fatalf("dry-run must not write to DB, got %d entries (err=%v)", list.Total, err)
	}
}

// Required Test #5: ledger list --json -> valid Envelope JSON with required fields.
func TestLedgerListJSONValidEnvelope(t *testing.T) {
	env := newCLIEnv(t)

	if code, _, stderr := env.run("ledger", "add", "--amount", "32.8", "--date", "2026-11-24", "--merchant", "喜茶", "--yes"); code != 0 {
		t.Fatalf("seed add failed: %s", stderr)
	}

	code, stdout, stderr := env.run("ledger", "list", "--status", "pending", "--limit", "10", "--json")
	if code != cli.ExitOK {
		t.Fatalf("ledger list --json failed (%d): %s", code, stderr)
	}

	var envOut model.Envelope[app.ListEntriesPayload]
	if err := json.Unmarshal([]byte(stdout), &envOut); err != nil {
		t.Fatalf("json.Unmarshal failed: %v\nraw:\n%s", err, stdout)
	}
	if envOut.RequestID == "" || envOut.State != model.StateComplete || envOut.AsOf == "" || envOut.Timezone != "Asia/Shanghai" {
		t.Fatalf("envelope metadata incomplete: %+v", envOut)
	}
	if envOut.Data == nil || envOut.Data.Total != 1 || len(envOut.Data.Items) != 1 {
		t.Fatalf("unexpected data payload: %+v", envOut.Data)
	}
	if envOut.Data.Items[0].AmountMinor != 3280 {
		t.Fatalf("expected 3280 minor, got %d", envOut.Data.Items[0].AmountMinor)
	}
}

// Required Test #6: ledger void -> status voided, record preserved in DB.
func TestLedgerVoidSetsVoidedPreservesRecord(t *testing.T) {
	env := newCLIEnv(t)

	code, addOut, stderr := env.run("ledger", "add", "--amount", "120", "--date", "2026-11-24", "--merchant", "重复账单", "--yes", "--json")
	if code != 0 {
		t.Fatalf("add failed (%d): %s", code, stderr)
	}
	var addEnv model.Envelope[app.WriteResult]
	_ = json.Unmarshal([]byte(addOut), &addEnv)
	entryID := addEnv.Data.EntryID

	// Missing --reason -> exit 2.
	if badCode, _, _ := env.run("ledger", "void", entryID, "--yes"); badCode != cli.ExitInvalidInput {
		t.Fatalf("void without --reason expected exit 2, got %d", badCode)
	}

	code, voidOut, stderr := env.run("ledger", "void", entryID, "--reason", "重复记账", "--yes")
	if code != cli.ExitOK {
		t.Fatalf("void failed (%d): %s", code, stderr)
	}
	if !strings.Contains(voidOut, "voided") {
		t.Fatalf("expected voided confirmation, got: %s", voidOut)
	}

	// Verify record still exists with status=voided and voided_at set.
	a, closeDB := env.openApp(t)
	defer closeDB()
	snap, err := a.GetEntry(context.Background(), entryID)
	if err != nil {
		t.Fatalf("voided entry must remain in DB: %v", err)
	}
	if snap.Status != "voided" || snap.VoidedAt == nil || snap.VoidReason == nil || *snap.VoidReason != "重复记账" {
		t.Fatalf("unexpected voided snapshot: %+v", snap)
	}
}

// Required Test #7: ledger confirm batch -> multiple entries confirmed atomically.
func TestLedgerConfirmBatchMultipleEntries(t *testing.T) {
	env := newCLIEnv(t)

	var ids []string
	for _, amt := range []string{"15.5", "28.00", "45.25"} {
		code, out, stderr := env.run("ledger", "add", "--amount", amt, "--date", "2026-11-24", "--merchant", "批量商户", "--yes", "--json")
		if code != 0 {
			t.Fatalf("add %s failed: %s", amt, stderr)
		}
		var e model.Envelope[app.WriteResult]
		_ = json.Unmarshal([]byte(out), &e)
		ids = append(ids, e.Data.EntryID)
	}

	// Dry-run confirm first: must NOT confirm.
	if code, out, _ := env.run(append([]string{"ledger", "confirm"}, ids...)...); code != 0 || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("dry-run confirm unexpected: code=%d out=%s", code, out)
	}

	// Actual batch confirm with --yes.
	confirmArgs := append([]string{"ledger", "confirm"}, ids...)
	confirmArgs = append(confirmArgs, "--yes")
	code, out, stderr := env.run(confirmArgs...)
	if code != cli.ExitOK {
		t.Fatalf("batch confirm failed (%d): %s", code, stderr)
	}
	if !strings.Contains(out, "3 笔") {
		t.Fatalf("expected 3 confirmed in output, got: %s", out)
	}

	a, closeDB := env.openApp(t)
	defer closeDB()
	for _, id := range ids {
		snap, err := a.GetEntry(context.Background(), id)
		if err != nil || snap.Status != "confirmed" || snap.Revision != 2 {
			t.Fatalf("entry %s expected confirmed v2, got %+v err=%v", id, snap, err)
		}
	}
}

// Required Test #8: ledger edit revision mismatch -> exit code 5.
func TestLedgerEditRevisionMismatchExits5(t *testing.T) {
	env := newCLIEnv(t)

	code, out, stderr := env.run("ledger", "add", "--amount", "50", "--date", "2026-11-24", "--merchant", "旧商户", "--yes", "--json")
	if code != 0 {
		t.Fatalf("add failed: %s", stderr)
	}
	var addEnv model.Envelope[app.WriteResult]
	_ = json.Unmarshal([]byte(out), &addEnv)
	id := addEnv.Data.EntryID

	// Stale revision 99 -> exit code 5 (conflict).
	code, _, stderr = env.run("ledger", "edit", id, "--merchant", "新商户", "--revision", "99", "--yes")
	if code != cli.ExitConflict {
		t.Fatalf("revision mismatch expected exit 5, got %d (stderr=%s)", code, stderr)
	}
	if !strings.Contains(stderr, app.CodeRevisionConflict) {
		t.Fatalf("expected YUNSHU_REVISION_CONFLICT in stderr, got: %s", stderr)
	}

	// Matching revision 1 -> succeeds (exit 0) and bumps revision to 2.
	code, editOut, stderr := env.run("ledger", "edit", id, "--amount", "66.6", "--merchant", "新商户", "--revision", "1", "--yes")
	if code != cli.ExitOK {
		t.Fatalf("valid edit expected exit 0, got %d (stderr=%s)", code, stderr)
	}
	if !strings.Contains(editOut, "v2") || !strings.Contains(editOut, "¥66.60") {
		t.Fatalf("unexpected edit output: %s", editOut)
	}
}

// Required Test #9: audit verify -> exit 0; tampered audit chain -> exit 4.
func TestAuditVerifyOKAndTamperedExits4(t *testing.T) {
	env := newCLIEnv(t)

	// Write two operations to create a 2-link audit chain.
	code, out, stderr := env.run("ledger", "add", "--amount", "20", "--date", "2026-11-24", "--merchant", "审计测试", "--yes", "--json")
	if code != 0 {
		t.Fatalf("add failed: %s", stderr)
	}
	var addEnv model.Envelope[app.WriteResult]
	_ = json.Unmarshal([]byte(out), &addEnv)
	if code, _, stderr := env.run("ledger", "confirm", addEnv.Data.EntryID, "--yes"); code != 0 {
		t.Fatalf("confirm failed: %s", stderr)
	}

	// Intact chain -> exit 0.
	code, stdout, stderr := env.run("audit", "verify")
	if code != cli.ExitOK {
		t.Fatalf("intact audit verify expected exit 0, got %d (stderr=%s)", code, stderr)
	}
	if !strings.Contains(stdout, "AUDIT CHAIN OK") {
		t.Fatalf("unexpected verify stdout: %s", stdout)
	}

	// Tamper with audit_events directly in SQLite (simulating external DB tampering).
	rawDB, err := sql.Open("sqlite", env.dbPath)
	if err != nil {
		t.Fatalf("open raw sqlite: %v", err)
	}
	defer rawDB.Close()
	if _, err := rawDB.Exec(`DROP TRIGGER IF EXISTS audit_events_no_update`); err != nil {
		t.Fatalf("drop trigger: %v", err)
	}
	if _, err := rawDB.Exec(`UPDATE audit_events SET event_hash = 'sha256:tampered00000000000000000000000000000000000000000000000000000000' WHERE rowid = 1`); err != nil {
		t.Fatalf("tamper audit_events: %v", err)
	}
	_ = rawDB.Close()

	// Tampered chain -> exit 4 (human mode).
	code, _, stderr = env.run("audit", "verify")
	if code != cli.ExitAuditBroken {
		t.Fatalf("tampered audit verify expected exit 4, got %d (stderr=%s)", code, stderr)
	}
	if !strings.Contains(stderr, app.CodeAuditChainBroken) {
		t.Fatalf("expected YUNSHU_AUDIT_CHAIN_BROKEN, got: %s", stderr)
	}

	// Tampered chain -> exit 4 (--json mode outputs structured error Envelope).
	codeJSON, outJSON, _ := env.run("audit", "verify", "--json")
	if codeJSON != cli.ExitAuditBroken {
		t.Fatalf("tampered audit verify --json expected exit 4, got %d", codeJSON)
	}
	var brokenEnv model.Envelope[app.AuditChainReport]
	if err := json.Unmarshal([]byte(outJSON), &brokenEnv); err != nil {
		t.Fatalf("invalid json from broken audit verify: %v", err)
	}
	if brokenEnv.State != model.StateError || brokenEnv.Error == nil || brokenEnv.Error.Code != app.CodeAuditChainBroken {
		t.Fatalf("unexpected broken audit envelope: %+v", brokenEnv)
	}
}

// Required Test #10: today --json -> state/data/as_of complete.
func TestTodayJSONEnvelopeComplete(t *testing.T) {
	env := newCLIEnv(t)

	// Empty DB: human output shows "—" (never 0) and --json returns state=empty.
	code0, humanEmpty, _ := env.run("today")
	if code0 != cli.ExitOK || !strings.Contains(humanEmpty, "—") {
		t.Fatalf("empty today human output should show '—': code=%d out=%s", code0, humanEmpty)
	}

	// Add & confirm 1 entry in 2026-11.
	code, out, stderr := env.run("ledger", "add", "--amount", "199.95", "--date", "2026-11-24", "--merchant", "山姆会员店", "--yes", "--json")
	if code != 0 {
		t.Fatalf("add failed: %s", stderr)
	}
	var addEnv model.Envelope[app.WriteResult]
	_ = json.Unmarshal([]byte(out), &addEnv)
	if code, _, stderr := env.run("ledger", "confirm", addEnv.Data.EntryID, "--yes"); code != 0 {
		t.Fatalf("confirm failed: %s", stderr)
	}

	code, todayJSON, stderr := env.run("today", "--json")
	if code != cli.ExitOK {
		t.Fatalf("today --json failed (%d): %s", code, stderr)
	}
	var todayEnv model.Envelope[model.LedgerTodayPayload]
	if err := json.Unmarshal([]byte(todayJSON), &todayEnv); err != nil {
		t.Fatalf("unmarshal today envelope: %v\nraw:\n%s", err, todayJSON)
	}
	if todayEnv.State == "" || todayEnv.Data == nil || todayEnv.AsOf == "" || todayEnv.Timezone != "Asia/Shanghai" {
		t.Fatalf("today envelope missing required fields: %+v", todayEnv)
	}
	if todayEnv.Data.Mtd.TotalMinor == nil || *todayEnv.Data.Mtd.TotalMinor != 19995 || todayEnv.Data.ConfirmedCount != 1 {
		t.Fatalf("today MTD mismatch: %+v", todayEnv.Data)
	}
}

func TestParseYuanToMinorExactIntegerNoFloat(t *testing.T) {
	valid := []struct {
		in   string
		want int64
	}{
		{"0.01", 1},
		{"0.1", 10},
		{"0.29", 29},
		{"19.99", 1999},
		{"88.5", 8850},
		{"88.50", 8850},
		{"100", 10000},
		{"+42.05", 4205},
		{"1000000.01", 100000001},
	}
	for _, tc := range valid {
		got, err := cli.ParseYuanToMinor(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("ParseYuanToMinor(%q) = (%d, %v), want (%d, nil)", tc.in, got, err, tc.want)
		}
	}

	invalid := []string{"", "0", "0.00", "-1", "-0.01", "abc", "12.345", "1.2.3", ".", "1e3", "NaN", "99999999999999999999"}
	for _, bad := range invalid {
		if got, err := cli.ParseYuanToMinor(bad); err == nil {
			t.Fatalf("ParseYuanToMinor(%q) expected error, got %d", bad, got)
		}
	}
}

func TestAuditListAndVersionCommands(t *testing.T) {
	env := newCLIEnv(t)

	code, verOut, _ := env.run("version")
	if code != cli.ExitOK || !strings.Contains(verOut, "yunshu "+cli.Version) {
		t.Fatalf("unexpected version output: code=%d out=%s", code, verOut)
	}

	if code, _, stderr := env.run("ledger", "add", "--amount", "12.34", "--date", "2026-11-24", "--merchant", "审计列表测试", "--yes"); code != 0 {
		t.Fatalf("add failed: %s", stderr)
	}

	code, listJSON, stderr := env.run("audit", "list", "--limit", "5", "--json")
	if code != cli.ExitOK {
		t.Fatalf("audit list --json failed (%d): %s", code, stderr)
	}
	var envOut model.Envelope[struct {
		Items []app.AuditEntry `json:"items"`
		Total int              `json:"total"`
	}]
	if err := json.Unmarshal([]byte(listJSON), &envOut); err != nil {
		t.Fatalf("unmarshal audit list: %v", err)
	}
	if envOut.Data == nil || envOut.Data.Total != 1 || envOut.Data.Items[0].Entrypoint != "cli" {
		t.Fatalf("unexpected audit list payload: %+v", envOut.Data)
	}
}

func TestExitCodeMappingSpecSection4(t *testing.T) {
	cases := []struct {
		err  error
		want int
	}{
		{nil, cli.ExitOK},
		{app.NewError(app.CodeInvalidArgument, false, "bad arg"), cli.ExitInvalidInput},
		{app.NewError(app.CodePermissionDenied, false, "denied"), cli.ExitPermissionDenied},
		{app.NewError(app.CodeConfirmationRequired, false, "confirm"), cli.ExitPermissionDenied},
		{app.NewError(app.CodeAuditChainBroken, false, "broken"), cli.ExitAuditBroken},
		{app.NewError(app.CodeRevisionConflict, false, "conflict"), cli.ExitConflict},
		{app.NewError(app.CodeIdempotencyConflict, false, "idem conflict"), cli.ExitConflict},
		{app.NewError(app.CodeStorageBusy, true, "busy"), cli.ExitRetryable},
	}
	for _, tc := range cases {
		if got := cli.ExitCodeForError(tc.err); got != tc.want {
			t.Fatalf("ExitCodeForError(%v) = %d, want %d", tc.err, got, tc.want)
		}
	}
}

func TestVersionAlignedAndYUNSHUDBEnvPrecedence(t *testing.T) {
	if cli.Version != "0.8.0" {
		t.Fatalf("cli.Version = %q, want 0.8.0", cli.Version)
	}

	// DefaultDBPath honors YUNSHU_DB when set, and falls back when unset/blank.
	t.Setenv("YUNSHU_DB", "")
	fallbackPath, err := cli.DefaultDBPath()
	if err != nil || !strings.HasSuffix(fallbackPath, filepath.Join("Yunshu", "yunshu.db")) {
		t.Fatalf("DefaultDBPath() fallback = %q, err=%v", fallbackPath, err)
	}

	envDB := filepath.Join(t.TempDir(), "env-yunshu.db")
	flagDB := filepath.Join(t.TempDir(), "flag-yunshu.db")
	t.Setenv("YUNSHU_DB", envDB)

	gotDefault, err := cli.DefaultDBPath()
	if err != nil || gotDefault != envDB {
		t.Fatalf("DefaultDBPath() with YUNSHU_DB = %q, want %q (err=%v)", gotDefault, envDB, err)
	}

	// 1. Without --db, Run uses YUNSHU_DB.
	var out, errBuf bytes.Buffer
	code := cli.Run(context.Background(), []string{"ledger", "add", "--amount", "10.00", "--date", "2026-11-24", "--merchant", "EnvDB", "--yes"}, cli.Options{
		Stdout: &out,
		Stderr: &errBuf,
		Clock:  func() time.Time { return fixedTime },
	})
	if code != cli.ExitOK {
		t.Fatalf("cli.Run with YUNSHU_DB failed (%d): %s", code, errBuf.String())
	}
	if _, err := os.Stat(envDB); err != nil {
		t.Fatalf("expected YUNSHU_DB file created at %s: %v", envDB, err)
	}

	// 2. Explicit --db overrides YUNSHU_DB.
	out.Reset()
	errBuf.Reset()
	code = cli.Run(context.Background(), []string{"--db", flagDB, "ledger", "add", "--amount", "20.00", "--date", "2026-11-24", "--merchant", "FlagDB", "--yes"}, cli.Options{
		Stdout: &out,
		Stderr: &errBuf,
		Clock:  func() time.Time { return fixedTime },
	})
	if code != cli.ExitOK {
		t.Fatalf("cli.Run with --db failed (%d): %s", code, errBuf.String())
	}
	if _, err := os.Stat(flagDB); err != nil {
		t.Fatalf("expected --db file created at %s: %v", flagDB, err)
	}

	// 3. Version JSON reports 0.8.0.
	out.Reset()
	errBuf.Reset()
	code = cli.Run(context.Background(), []string{"version", "--json"}, cli.Options{
		Stdout: &out,
		Stderr: &errBuf,
		Clock:  func() time.Time { return fixedTime },
	})
	if code != cli.ExitOK || !strings.Contains(out.String(), `"version": "0.8.0"`) {
		t.Fatalf("version --json = code=%d out=%s err=%s", code, out.String(), errBuf.String())
	}
}
