package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/profiles"
)

// Use a private config directory as well as a private DB: switching is a
// cross-process setting and test calls must exercise the real CLI routing.
func v10CLI(t *testing.T) func(int, ...string) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("AppData", dir)
	t.Setenv("YUNSHU_AGENT_VAULT_DIR", filepath.Join(dir, "vault"))
	t.Setenv("YUNSHU_DB", "")
	t.Setenv("YUNSHU_CLI_TOKEN", "")
	t.Setenv("YUNSHU_AGENT_KEY", "")
	return func(want int, args ...string) string {
		t.Helper()
		var out, stderr bytes.Buffer
		code := runYunshu(context.Background(), args, cli.Options{Stdout: &out, Stderr: &stderr, Clock: func() time.Time { return time.Date(2025, 12, 31, 17, 0, 0, 0, time.UTC) }})
		if code != want {
			t.Fatalf("%v: exit %d, want %d; out=%s stderr=%s", args, code, want, out.String(), stderr.String())
		}
		return out.String()
	}
}

func cliV10Data[T any](t *testing.T, out string) T {
	t.Helper()
	var env model.Envelope[T]
	if err := json.Unmarshal([]byte(out), &env); err != nil || env.Error != nil || env.Data == nil {
		t.Fatalf("invalid success envelope: %v %s", err, out)
	}
	return *env.Data
}

func TestV10ProfileSwitchAndDatabaseOverrides(t *testing.T) {
	run := v10CLI(t)
	list := func() profiles.ProfilesState {
		return cliV10Data[profiles.ProfilesState](t, run(0, "profile", "list", "--json"))
	}
	state := list()
	if len(state.Profiles) != 1 || state.ActiveProfileID != profiles.DefaultID {
		t.Fatal(state)
	}
	p := cliV10Data[profiles.ProfileRecord](t, run(0, "profile", "create", "--name", "旅行", "--icon", "☀", "--json"))
	if p.ProfileID == "" || p.Icon != "☀" || p.Name != "旅行" || list().ActiveProfileID != profiles.DefaultID {
		t.Fatal(p)
	}
	run(2, "profile", "create", "--name", "旅行")
	run(2, "profile", "create")
	run(2, "profile", "switch", "missing")
	run(2, "profile", "list", "unexpected")
	run(0, "profile", "switch", p.ProfileID)
	if list().ActiveProfileID != p.ProfileID {
		t.Fatal(list())
	}
	run(0, "budget", "set", "--scope", "overall", "--limit-minor", "5400")
	total := func(args ...string) int {
		return cliV10Data[struct{ Total int }](t, run(0, append(args, "budget", "list", "--json")...)).Total
	}
	if total() != 1 || total("--db", state.Profiles[0].DBPath) != 0 {
		t.Fatal("explicit DB or selected ledger was ignored")
	}
	t.Setenv("YUNSHU_DB", state.Profiles[0].DBPath)
	if total() != 0 || total("--db", p.DBPath) != 1 {
		t.Fatal("database override precedence")
	}
	t.Setenv("YUNSHU_DB", "")
	// Legacy ledger commands and new reports must see the same active store.
	rec := cliV10Data[app.WriteResult](t, run(0, "ledger", "add", "--amount", "4.50", "--date", "2026-01-01", "--yes", "--json"))
	run(0, "ledger", "confirm", rec.EntryID, "--yes")
	review := cliV10Data[app.AnnualReviewReport](t, run(0, "annual", "review", "--json"))
	if review.TotalExpenseMinor != 450 {
		t.Fatal(review)
	}
	run(0, "profile", "switch", profiles.DefaultID)
	if total() != 0 {
		t.Fatal("budget leaked into default ledger")
	}
	if err := os.Rename(p.DBPath, p.DBPath+".moved"); err != nil {
		t.Fatal(err)
	}
	run(cli.ExitRetryable, "profile", "switch", p.ProfileID)
	if list().ActiveProfileID != profiles.DefaultID {
		t.Fatal("missing ledger changed selection")
	}
}

func TestV10BudgetAndAnnualFormats(t *testing.T) {
	run := v10CLI(t)
	const largeLimitMinor int64 = 9007199254740993
	set := cliV10Data[app.BudgetItem](t, run(0, "budget", "set", "--scope", "overall", "--limit-minor", "9007199254740993", "--json"))
	if set.LimitMinor != largeLimitMinor || set.Month != "default" || set.WarnPct != 80 || !set.Enabled {
		t.Fatal(set)
	}
	for _, args := range [][]string{
		{"budget", "set", "--scope", "category", "--limit-minor", "1"},
		{"budget", "set", "--scope", "overall", "--category", "x", "--limit-minor", "1"},
		{"budget", "set", "--scope", "category", "--category", "absent", "--limit-minor", "10"},
		{"budget", "set", "--scope", "overall", "--limit-minor", "2.50"},
		{"budget", "set", "--scope", "overall", "--limit-minor", "9223372036854775808"},
		{"budget", "set", "--scope", "overall", "--limit-minor", "0"},
		{"budget", "set", "--scope", "overall", "--limit-minor", "1", "--warn-pct", "0"},
		{"budget", "status", "--month", "default"},
		{"annual", "review", "--format", "csv"},
		{"annual", "review", "--year", "0"},
		{"annual", "review", "--year", "10000"},
	} {
		run(cli.ExitInvalidInput, args...)
	}
	report := cliV10Data[app.BudgetStatusReport](t, run(0, "budget", "status", "--json"))
	if report.Month != "2026-01" || report.Overall == nil || report.Overall.RemainingMinor != largeLimitMinor {
		t.Fatal(report)
	}
	run(0, "budget", "set", "--scope", "overall", "--month", "2026-02", "--limit-minor", "80", "--warn-pct", "100")
	report = cliV10Data[app.BudgetStatusReport](t, run(0, "budget", "status", "--month", "2026-02", "--json"))
	if report.Overall == nil || report.Overall.LimitMinor != 80 || report.Overall.WarnPct != 100 {
		t.Fatal(report)
	}
	year := cliV10Data[app.AnnualReviewReport](t, run(0, "annual", "review", "--format", "json"))
	if year.Year != 2026 || len(year.MonthlySeries) != 12 {
		t.Fatal(year)
	}
	md := run(0, "annual", "review", "--format", "markdown", "--year", "2024")
	if !strings.HasPrefix(md, "# 2024 年度财务年鉴") {
		t.Fatal(md)
	}
	for view, period := range map[string]string{"annual_review": "2024", "budget_health": "2026-01"} {
		path := filepath.Join(t.TempDir(), view+".svg")
		run(0, "render", view, "--period", period, "--format", "svg", "--out", path)
		data, err := os.ReadFile(path)
		if err != nil || !bytes.Contains(data, []byte("<svg")) {
			t.Fatalf("%s: %v", view, err)
		}
	}
	t.Setenv("YUNSHU_CLI_TOKEN", "invalid")
	run(cli.ExitPermissionDenied, "budget", "set", "--scope", "overall", "--limit-minor", "1")
	t.Setenv("YUNSHU_CLI_TOKEN", "")
	report = cliV10Data[app.BudgetStatusReport](t, run(0, "budget", "status", "--json"))
	if report.Overall.LimitMinor != largeLimitMinor {
		t.Fatal("denied command changed budget")
	}
}
