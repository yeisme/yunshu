package main

import (
	"encoding/json"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func buildTestBinary(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "yunshu")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	cmd := exec.Command("go", "build", "-o", bin, ".")
	cmd.Env = append(cmd.Environ(), "CGO_ENABLED=0")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("go build cmd/yunshu failed: %v\n%s", err, string(out))
	}
	return bin
}

func TestBinaryEndToEndFlow(t *testing.T) {
	bin := buildTestBinary(t)
	dbPath := filepath.Join(t.TempDir(), "e2e.db")

	run := func(args ...string) (int, []byte) {
		t.Helper()
		full := append([]string{"--db", dbPath}, args...)
		cmd := exec.Command(bin, full...)
		out, err := cmd.CombinedOutput()
		if err == nil {
			return 0, out
		}
		if ee, ok := err.(*exec.ExitError); ok {
			return ee.ExitCode(), out
		}
		t.Fatalf("exec failed: %v", err)
		return -1, out
	}

	// 1. version
	if code, out := run("version"); code != 0 || !strings.Contains(string(out), "yunshu") {
		t.Fatalf("version failed: code=%d out=%s", code, out)
	}

	// 2. add with --yes --json
	code, out := run("ledger", "add", "--amount", "88.5", "--date", "2026-11-24", "--merchant", "瑞幸咖啡", "--yes", "--json")
	if code != 0 {
		t.Fatalf("add failed: code=%d out=%s", code, out)
	}
	var addEnv model.Envelope[app.WriteResult]
	if err := json.Unmarshal(out, &addEnv); err != nil || addEnv.Data == nil || addEnv.Data.Entry.AmountMinor != 8850 {
		t.Fatalf("unexpected add envelope: err=%v out=%s", err, out)
	}
	id := addEnv.Data.EntryID

	// 3. confirm + today --json
	if code, out := run("ledger", "confirm", id, "--yes"); code != 0 {
		t.Fatalf("confirm failed: code=%d out=%s", code, out)
	}
	if code, out := run("today", "--json"); code != 0 {
		t.Fatalf("today failed: code=%d out=%s", code, out)
	} else {
		var todayEnv model.Envelope[model.LedgerTodayPayload]
		if err := json.Unmarshal(out, &todayEnv); err != nil || todayEnv.Data == nil || todayEnv.AsOf == "" {
			t.Fatalf("invalid today envelope: err=%v out=%s", err, out)
		}
	}

	// 4. stale edit -> exit 5
	if code, _ := run("ledger", "edit", id, "--merchant", "冲突测试", "--revision", "99", "--yes"); code != 5 {
		t.Fatalf("expected exit 5 on revision mismatch, got %d", code)
	}

	// 5. void + audit verify -> exit 0
	if code, out := run("ledger", "void", id, "--reason", "端到端验证作废", "--yes"); code != 0 {
		t.Fatalf("void failed: code=%d out=%s", code, out)
	}
	if code, out := run("audit", "verify"); code != 0 || !strings.Contains(string(out), "AUDIT CHAIN OK") {
		t.Fatalf("audit verify failed: code=%d out=%s", code, out)
	}
}

func TestBinaryBadAmountReturnsExitCode2(t *testing.T) {
	bin := buildTestBinary(t)
	dbPath := filepath.Join(t.TempDir(), "bad.db")

	for _, amt := range []string{"0", "abc"} {
		cmd := exec.Command(bin, "--db", dbPath, "ledger", "add", "--amount", amt, "--yes")
		err := cmd.Run()
		ee, ok := err.(*exec.ExitError)
		if !ok || ee.ExitCode() != 2 {
			t.Fatalf("--amount %q expected real OS exit code 2, got err=%v", amt, err)
		}
	}
}

func TestBinaryCompleteHelpAndUnknownFlag(t *testing.T) {
	bin := buildTestBinary(t)
	dbPath := filepath.Join(t.TempDir(), "complete.db")
	run := func(args ...string) (int, string) {
		cmd := exec.Command(bin, append([]string{"--db", dbPath}, args...)...)
		out, err := cmd.CombinedOutput()
		if err == nil {
			return 0, string(out)
		}
		if exitErr, ok := err.(*exec.ExitError); ok {
			return exitErr.ExitCode(), string(out)
		}
		t.Fatalf("run %v: %v", args, err)
		return -1, string(out)
	}
	if code, out := run("report", "monthly-review", "--help"); code != 0 || !strings.Contains(out, "monthly-review") {
		t.Fatalf("help code=%d out=%q", code, out)
	}
	if code, out := run("report", "monthly-review", "--as-of", "2026-11-25"); code != 2 || !strings.Contains(out, "YUNSHU_INVALID_ARGUMENT") {
		t.Fatalf("unknown flag code=%d out=%q", code, out)
	}
}
