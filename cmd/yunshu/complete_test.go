package main

import (
	"bytes"
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func completeTestRun(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	db := filepath.Join(t.TempDir(), "yunshu.db")
	return completeTestRunDB(t, db, args...)
}

func completeTestRunDB(t *testing.T, db string, args ...string) (int, string, string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code := runYunshu(context.Background(), append([]string{"--db", db}, args...), cli.Options{
		Stdout: &out, Stderr: &errOut,
		Clock:     func() time.Time { return time.Date(2026, 11, 25, 12, 0, 0, 0, model.Shanghai) },
		AppConfig: app.Config{DefaultCurrency: "CNY", DefaultEntrypoint: "cli", DefaultActorType: "user", DefaultActorID: "test"},
	})
	return code, out.String(), errOut.String()
}

func TestCompleteSubscriptionList(t *testing.T) {
	if code, _, _ := completeTestRun(t, "subscription", "list"); code != 0 {
		t.Fatal(code)
	}
}
func TestCompleteSubscriptionInspectMissing(t *testing.T) {
	if code, _, _ := completeTestRun(t, "subscription", "inspect", "sub_missing"); code != cli.ExitInvalidInput {
		t.Fatal(code)
	}
}
func TestCompleteAnomalyList(t *testing.T) {
	if code, _, _ := completeTestRun(t, "anomaly", "list"); code != 0 {
		t.Fatal(code)
	}
}
func TestCompleteAnomalyShowMissing(t *testing.T) {
	if code, _, _ := completeTestRun(t, "anomaly", "show", "case_missing"); code != cli.ExitInvalidInput {
		t.Fatal(code)
	}
}
func TestCompleteAmortizationPreviewMissing(t *testing.T) {
	if code, _, _ := completeTestRun(t, "amortization", "preview", "entry_missing", "--from", "2026-01-01", "--to", "2026-02-01"); code != cli.ExitInvalidInput {
		t.Fatal(code)
	}
}
func TestCompleteAmortizationApplyMissing(t *testing.T) {
	if code, out, _ := completeTestRun(t, "amortization", "apply", "hash_missing", "--dry-run"); code != cli.ExitOK || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("code=%d out=%s", code, out)
	}
}
func TestCompleteInvestmentPositions(t *testing.T) {
	if code, _, _ := completeTestRun(t, "investment", "positions", "--as-of", "2026-11-25"); code != 0 {
		t.Fatal(code)
	}
}
func TestCompleteInvestmentReconcileDryRun(t *testing.T) {
	if code, out, _ := completeTestRun(t, "investment", "reconcile", "statement.csv", "--dry-run"); code != 0 || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("%d %s", code, out)
	}
}
func TestCompleteDailyReport(t *testing.T) {
	if code, _, _ := completeTestRun(t, "report", "daily-check"); code != 0 {
		t.Fatal(code)
	}
}
func TestCompleteReportExportMissing(t *testing.T) {
	if code, _, _ := completeTestRun(t, "report", "export", "rpt_missing", "--format", "json"); code != cli.ExitInvalidInput {
		t.Fatal(code)
	}
}
func TestCompleteAuditList(t *testing.T) {
	if code, _, _ := completeTestRun(t, "audit", "list"); code != 0 {
		t.Fatal(code)
	}
}
func TestCompleteAuditVerify(t *testing.T) {
	if code, out, _ := completeTestRun(t, "audit", "verify"); code != 0 || !strings.Contains(out, "AUDIT CHAIN OK") {
		t.Fatalf("%d %s", code, out)
	}
}

func TestCompleteSubscriptionChangeDryRunAndConfirmToken(t *testing.T) {
	db := filepath.Join(t.TempDir(), "yunshu.db")
	st, err := store.OpenStore(db)
	if err != nil {
		t.Fatal(err)
	}
	a := app.New(st, app.WithClock(func() time.Time { return time.Date(2026, 11, 25, 12, 0, 0, 0, model.Shanghai) }))
	acct, err := a.CreateAccount(context.Background(), app.AccountWriteRequest{IdempotencyKey: "cli-test-acct", Name: "测试账户", AccountType: "bank", Currency: "CNY"})
	if err != nil {
		t.Fatal(err)
	}
	sub, err := a.CreateSubscription(context.Background(), app.SubscriptionWriteRequest{IdempotencyKey: "cli-test-sub", AccountID: &acct.AccountID, MerchantName: "测试订阅", PlanName: strPtrForCLI("月付"), BillingPeriod: "monthly", LifecycleStatus: "active"})
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	code, out, _ := completeTestRunDB(t, db, "subscription", "change", sub.SubscriptionID, "--operation", "pause", "--dry-run")
	if code != 0 || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("dry-run code=%d out=%s", code, out)
	}
	code, out, _ = completeTestRunDB(t, db, "subscription", "change", sub.SubscriptionID, "--operation", "pause", "--yes", "--json")
	if code != 0 {
		t.Fatalf("draft code=%d out=%s", code, out)
	}
	var env struct {
		Data app.SubscriptionChangeDraftResult `json:"data"`
	}
	if err := json.Unmarshal([]byte(out), &env); err != nil || env.Data.ChangeDraftID == "" {
		t.Fatalf("draft envelope: %v %s", err, out)
	}
	st, err = store.OpenStore(db)
	if err != nil {
		t.Fatal(err)
	}
	a = app.New(st, app.WithClock(func() time.Time { return time.Date(2026, 11, 25, 12, 0, 0, 0, model.Shanghai) }))
	tok, err := a.IssueConfirmationToken(context.Background(), app.ConfirmationTokenRequest{Action: app.ActionConfirmSubscriptionChange, TargetID: env.Data.ChangeDraftID, ExpectedRevision: env.Data.ExpectedRevision, ActorType: "user", ActorID: "owner", Entrypoint: "cli"})
	_ = st.Close()
	if err != nil {
		t.Fatal(err)
	}
	if code, _, _ := completeTestRunDB(t, db, "subscription", "confirm-change", env.Data.ChangeDraftID, "--confirm", "wrong"); code != cli.ExitPermissionDenied {
		t.Fatalf("wrong token code=%d", code)
	}
	if code, _, _ := completeTestRunDB(t, db, "subscription", "confirm-change", env.Data.ChangeDraftID, "--confirm", tok.Token); code != cli.ExitOK {
		t.Fatalf("confirm code=%d", code)
	}
}

func TestCompleteReportExportFormats(t *testing.T) {
	db := filepath.Join(t.TempDir(), "yunshu.db")
	code, out, _ := completeTestRunDB(t, db, "report", "daily-check", "--json")
	if code != 0 {
		t.Fatal(code)
	}
	var env struct {
		Data app.ReportSnapshot `json:"data"`
	}
	if err := json.Unmarshal([]byte(out), &env); err != nil || env.Data.ReportID == "" {
		t.Fatalf("report envelope: %v", err)
	}
	for _, format := range []string{"json", "markdown", "csv"} {
		code, output, _ := completeTestRunDB(t, db, "report", "export", env.Data.ReportID, "--format", format)
		if code != 0 || output == "" {
			t.Fatalf("format %s code=%d output=%q", format, code, output)
		}
	}
}

func strPtrForCLI(s string) *string { return &s }
