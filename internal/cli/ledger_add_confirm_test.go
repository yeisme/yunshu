package cli_test

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"yunshu/internal/cli"
)

func TestLedgerAddConfirmDryRunAndJSON(t *testing.T) {
	var out, errOut bytes.Buffer
	code := cli.Run(context.Background(), []string{"--db", t.TempDir() + "/x.db", "ledger", "add", "--amount", "18.5", "--confirm", "--json"}, cli.Options{Stdout: &out, Stderr: &errOut})
	if code != cli.ExitOK || !strings.Contains(out.String(), "直接确认") {
		t.Fatalf("code=%d out=%s err=%s", code, out.String(), errOut.String())
	}
}

func TestLedgerAddConfirmJSONRefs(t *testing.T) {
	var out, errOut bytes.Buffer
	code := cli.Run(context.Background(), []string{"--db", t.TempDir() + "/x.db", "ledger", "add", "--amount", "18.5", "--confirm", "--yes", "--json"}, cli.Options{Stdout: &out, Stderr: &errOut})
	var env struct {
		Data struct {
			Status   string `json:"status"`
			Revision int    `json:"revision"`
		} `json:"data"`
		Refs []string `json:"refs"`
	}
	if err := json.Unmarshal(out.Bytes(), &env); err != nil {
		t.Fatalf("unmarshal: %v\nout=%s", err, out.String())
	}
	if code != cli.ExitOK || len(env.Refs) != 5 || env.Data.Status != "confirmed" || env.Data.Revision != 2 {
		t.Fatalf("code=%d refs=%v status=%s revision=%d err=%s", code, env.Refs, env.Data.Status, env.Data.Revision, errOut.String())
	}
}

func TestLedgerAddConfirmFalseStaysPending(t *testing.T) {
	for _, args := range [][]string{{"--confirm=false"}, {}} {
		var out, errOut bytes.Buffer
		argv := []string{"--db", t.TempDir() + "/x.db", "ledger", "add", "--amount", "2"}
		argv = append(argv, args...)
		argv = append(argv, "--yes", "--json")
		code := cli.Run(context.Background(), argv, cli.Options{Stdout: &out, Stderr: &errOut})
		var env struct {
			Data struct {
				Status string `json:"status"`
			} `json:"data"`
		}
		if err := json.Unmarshal(out.Bytes(), &env); err != nil || code != cli.ExitOK || env.Data.Status != "pending" {
			t.Fatalf("args=%v code=%d status=%s err=%v stderr=%s", args, code, env.Data.Status, err, errOut.String())
		}
	}
}

func TestLedgerAddConfirmAgentDeniedBeforeOpen(t *testing.T) {
	var out, errOut bytes.Buffer
	code := cli.Run(context.Background(), []string{"--db", t.TempDir() + "/x.db", "ledger", "add", "--amount", "1", "--confirm", "--dry-run"}, cli.Options{Stdout: &out, Stderr: &errOut, AgentAuthenticated: true})
	if code != cli.ExitPermissionDenied || !strings.Contains(errOut.String(), "去掉 --confirm") {
		t.Fatalf("code=%d err=%s", code, errOut.String())
	}
}

func TestLedgerAddConfirmTokenHint(t *testing.T) {
	var out, errOut bytes.Buffer
	code := cli.Run(context.Background(), []string{"ledger", "add", "--amount", "1", "--confirm", "abc123def"}, cli.Options{Stdout: &out, Stderr: &errOut})
	if code != cli.ExitInvalidInput || !strings.Contains(errOut.String(), "布尔开关") {
		t.Fatalf("code=%d err=%s", code, errOut.String())
	}
}
