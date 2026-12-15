package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"yunshu/internal/cli"
	"yunshu/internal/widgets"
)

func TestWidgetsStatusMissingCheck(t *testing.T) {
	db := t.TempDir() + "/yunshu.db"
	code, _, errOut := completeTestRunDB(t, db, "widgets", "status", "--check")
	if code != cli.ExitRetryable {
		t.Fatalf("code=%d err=%s", code, errOut)
	}
}

func TestCLIWriteAutoRefreshesWidgetSnapshot(t *testing.T) {
	db := t.TempDir() + "/yunshu.db"
	code, _, errOut := completeTestRunDB(t, db, "ledger", "add", "--amount", "12", "--confirm", "--yes")
	if code != cli.ExitOK {
		t.Fatalf("write code=%d err=%s", code, errOut)
	}
	code, out, errOut := completeTestRunDB(t, db, "widgets", "status", "--check", "--json")
	if code != cli.ExitOK {
		t.Fatalf("status code=%d out=%s err=%s", code, out, errOut)
	}
	var env struct {
		Data struct {
			InSync bool `json:"in_sync"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(out), &env); err != nil || !env.Data.InSync {
		t.Fatalf("status parse/in_sync: err=%v out=%s", err, out)
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(db), "widgets", "widget_snapshot.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"month_expense_minor": 1200`) && !strings.Contains(string(raw), `"month_expense_minor":1200`) {
		t.Fatalf("snapshot missing month expense: %s", raw)
	}
}

func TestCLIWriteWidgetsRefreshOffAndDefer(t *testing.T) {
	db := t.TempDir() + "/yunshu.db"
	t.Setenv("YUNSHU_WIDGETS_REFRESH", "off")
	if code, _, _ := completeTestRunDB(t, db, "ledger", "add", "--amount", "1", "--confirm", "--yes"); code != cli.ExitOK {
		t.Fatal(code)
	}
	if code, _, _ := completeTestRunDB(t, db, "widgets", "status", "--check"); code != cli.ExitRetryable {
		t.Fatalf("off status code=%d", code)
	}
	t.Setenv("YUNSHU_WIDGETS_REFRESH", "defer")
	if code, _, _ := completeTestRunDB(t, db, "ledger", "add", "--amount", "2", "--confirm", "--yes"); code != cli.ExitOK {
		t.Fatal(code)
	}
	dirty := filepath.Join(filepath.Dir(db), "widgets", widgets.DirtyFileName)
	if _, err := os.Stat(dirty); err != nil {
		t.Fatalf("dirty: %v", err)
	}
	t.Setenv("YUNSHU_WIDGETS_REFRESH", "auto")
	if code, _, errOut := completeTestRunDB(t, db, "widgets", "refresh", "--force", "--json"); code != cli.ExitOK {
		t.Fatalf("refresh code=%d err=%s", code, errOut)
	}
	if code, _, _ := completeTestRunDB(t, db, "widgets", "status", "--check"); code != cli.ExitOK {
		t.Fatalf("post-refresh status code=%d", code)
	}
}

func TestWidgetsUsageAdvertised(t *testing.T) {
	code, out, _ := completeTestRun(t, "widgets")
	if code != cli.ExitOK || !strings.Contains(out, "widgets refresh") {
		t.Fatalf("code=%d out=%s", code, out)
	}
}
