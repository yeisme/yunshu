package main

import (
	"bytes"
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
)

type v11BudgetCopyData struct {
	CopiedCount  int `json:"copied_count"`
	SkippedCount int `json:"skipped_count"`
}

func runV11CLI(t *testing.T, dbPath string, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := runYunshu(context.Background(), append([]string{"--db", dbPath}, args...), cli.Options{
		Stdout: &stdout,
		Stderr: &stderr,
		Clock:  func() time.Time { return time.Date(2026, 11, 25, 12, 0, 0, 0, model.Shanghai) },
		AppConfig: app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "cli",
			DefaultActorType:  "user",
			DefaultActorID:    "cli-v11-test",
		},
	})
	return code, stdout.String(), stderr.String()
}

func decodeV11BudgetCopy(t *testing.T, raw string) v11BudgetCopyData {
	t.Helper()
	var env model.Envelope[v11BudgetCopyData]
	if err := json.Unmarshal([]byte(raw), &env); err != nil {
		t.Fatalf("decode budget copy envelope: %v, raw=%q", err, raw)
	}
	if env.Error != nil || env.Data == nil {
		t.Fatalf("budget copy returned error envelope: %+v, raw=%q", env.Error, raw)
	}
	if env.DataScope != "budget.copy" {
		t.Fatalf("budget copy data_scope = %q, want budget.copy", env.DataScope)
	}
	return *env.Data
}

func TestV11BudgetCopy(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "budget-copy.db")
	if code, _, stderr := runV11CLI(t, dbPath, "budget", "set", "--scope", "overall", "--month", "2026-11", "--limit-minor", "12000"); code != cli.ExitOK {
		t.Fatalf("budget set exit=%d stderr=%q", code, stderr)
	}

	if code, out, stderr := runV11CLI(t, dbPath, "budget", "copy", "--from", "2026-11", "--to", "2026-12", "--json"); code != cli.ExitOK {
		t.Fatalf("first budget copy exit=%d stderr=%q out=%q", code, stderr, out)
	} else if got := decodeV11BudgetCopy(t, out); got.CopiedCount != 1 || got.SkippedCount != 0 {
		t.Fatalf("first budget copy counts = %+v, want copied=1 skipped=0", got)
	}

	if code, out, stderr := runV11CLI(t, dbPath, "budget", "copy", "--from", "2026-11", "--to", "2026-12", "--json"); code != cli.ExitOK {
		t.Fatalf("second budget copy exit=%d stderr=%q out=%q", code, stderr, out)
	} else if got := decodeV11BudgetCopy(t, out); got.CopiedCount != 0 || got.SkippedCount != 1 {
		t.Fatalf("second budget copy counts = %+v, want copied=0 skipped=1", got)
	}

	if code, out, stderr := runV11CLI(t, dbPath, "budget", "copy", "--from", "2026-11", "--to", "2026-12", "--overwrite", "--json"); code != cli.ExitOK {
		t.Fatalf("overwrite budget copy exit=%d stderr=%q out=%q", code, stderr, out)
	} else if got := decodeV11BudgetCopy(t, out); got.CopiedCount != 1 || got.SkippedCount != 0 {
		t.Fatalf("overwrite budget copy counts = %+v, want copied=1 skipped=0", got)
	}
}

func TestV11BudgetCopyRejectsInvalidMonths(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "budget-copy-invalid.db")
	for _, args := range [][]string{
		{"budget", "copy", "--from", "2026-11", "--to", "2026-11"},
		{"budget", "copy", "--from", "2026-1", "--to", "2026-12"},
		{"budget", "copy", "--from", "2026-11", "--to", "December"},
	} {
		if code, _, _ := runV11CLI(t, dbPath, args...); code != cli.ExitInvalidInput {
			t.Fatalf("%v exit=%d, want %d", args, code, cli.ExitInvalidInput)
		}
	}
}
