package main

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func createTestPNGFile(t *testing.T, dir, name string) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	img.Set(1, 1, color.RGBA{R: 120, G: 200, B: 80, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, buf.Bytes(), 0600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	return p
}

func TestCLIV06SettlementBalanceGoalsShockAttachmentsArchive(t *testing.T) {
	ctx := context.Background()
	fixed := time.Date(2026, 11, 25, 12, 0, 0, 0, model.Shanghai)
	dir := t.TempDir()
	db := filepath.Join(dir, "yunshu.db")

	st, err := store.OpenStore(db)
	if err != nil {
		t.Fatal(err)
	}
	a := app.New(st, app.WithClock(func() time.Time { return fixed }))

	// Seed confirmed expense + confirmed income, reimbursement claim (submitted), asset, liability, goal.
	expRec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "v06-cli-exp",
		OccurredAt:     "2026-11-10T10:00:00+08:00",
		AmountMinor:    120000,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   strPtrForCLI("全季酒店"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{expRec.EntryID}, app.WriteRequest{
		IdempotencyKey:    "v06-cli-exp-c",
		ExpectedRevisions: map[string]int{expRec.EntryID: expRec.Revision},
	}); err != nil {
		t.Fatal(err)
	}
	incRec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "v06-cli-inc",
		OccurredAt:     "2026-11-20T10:00:00+08:00",
		AmountMinor:    120000,
		Currency:       "CNY",
		Direction:      "income",
		MerchantName:   strPtrForCLI("公司报销打款"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{incRec.EntryID}, app.WriteRequest{
		IdempotencyKey:    "v06-cli-inc-c",
		ExpectedRevisions: map[string]int{incRec.EntryID: incRec.Revision},
	}); err != nil {
		t.Fatal(err)
	}
	claimCreated, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{
		IdempotencyKey: "v06-cli-claim",
		Title:          "上海差旅",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	added, err := a.AddReimbursementItem(ctx, claimCreated.ClaimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "v06-cli-item",
		ExpectedRevision: claimCreated.Revision,
		EntryID:          expRec.EntryID,
		ClaimedMinor:     120000,
	})
	if err != nil {
		t.Fatal(err)
	}
	submitted, err := a.TransitionReimbursementClaim(ctx, claimCreated.ClaimID, app.ReimbursementTransitionRequest{
		IdempotencyKey:   "v06-cli-submit",
		ExpectedRevision: added.Revision,
		TargetStatus:     "submitted",
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "v06-cli-ast",
		Name:             "活期存款",
		AssetClass:       "cash",
		Liquidity:        "liquid",
		MarketValueMinor: 500000,
		Currency:         "CNY",
	}); err != nil {
		t.Fatal(err)
	}
	bal := int64(50000)
	if _, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{
		IdempotencyKey: "v06-cli-liab",
		Name:           "信用卡账单",
		Type:           "credit_card",
		LinkStatus:     "manual",
		BalanceMinor:   &bal,
		Currency:       "CNY",
	}); err != nil {
		t.Fatal(err)
	}
	targetAmt := int64(300000)
	prio := 1
	goalRes, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "v06-cli-goal",
		Name:              "应急备用金",
		Currency:          "CNY",
		TargetDate:        "2027-06-01",
		FundsNeededBy:     "2027-05-01",
		TargetAmountMinor: &targetAmt,
		PriorityRank:      &prio,
		Status:            "active",
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Close()

	// 1. settlement: list, pending, claim (--dry-run + --yes + inspect), draft (--dry-run + --yes), confirm (missing/wrong/valid token)
	if code, out, _ := completeTestRunDB(t, db, "settlement", "list", "--json"); code != cli.ExitOK || !strings.Contains(out, claimCreated.ClaimID) {
		t.Fatalf("settlement list failed: code=%d out=%s", code, out)
	}
	if code, out, _ := completeTestRunDB(t, db, "settlement", "pending", "--json"); code != cli.ExitOK || !strings.Contains(out, claimCreated.ClaimID) {
		t.Fatalf("settlement pending failed: code=%d out=%s", code, out)
	}
	if code, out, _ := completeTestRunDB(t, db, "settlement", "claim", "--title", "干跑报销单", "--dry-run"); code != cli.ExitOK || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("settlement claim dry-run failed: code=%d out=%s", code, out)
	}
	if code, out, _ := completeTestRunDB(t, db, "settlement", "claim", claimCreated.ClaimID, "--json"); code != cli.ExitOK || !strings.Contains(out, "上海差旅") {
		t.Fatalf("settlement claim inspect failed: code=%d out=%s", code, out)
	}
	if code, out, _ := completeTestRunDB(t, db, "settlement", "draft", "--claim-id", claimCreated.ClaimID, "--entry-id", incRec.EntryID, "--settled-minor", "120000", "--dry-run"); code != cli.ExitOK || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("settlement draft dry-run failed: code=%d out=%s", code, out)
	}
	code, draftOut, errOut := completeTestRunDB(t, db, "settlement", "draft", "--claim-id", claimCreated.ClaimID, "--entry-id", incRec.EntryID, "--settled-minor", "120000", "--yes", "--json")
	if code != cli.ExitOK || errOut != "" {
		t.Fatalf("settlement draft --yes failed: code=%d out=%s err=%s", code, draftOut, errOut)
	}
	var draftEnv struct {
		Data cliSettlementDraftResult `json:"data"`
	}
	if err := json.Unmarshal([]byte(draftOut), &draftEnv); err != nil || draftEnv.Data.SettlementDraftID == "" {
		t.Fatalf("decode settlement draft envelope: %v (%s)", err, draftOut)
	}
	// Missing --confirm -> ExitPermissionDenied (3)
	if code, _, _ := completeTestRunDB(t, db, "settlement", "confirm", draftEnv.Data.SettlementDraftID); code != cli.ExitPermissionDenied {
		t.Fatalf("missing --confirm expected exit 3, got %d", code)
	}
	// Wrong --confirm -> ExitPermissionDenied (3)
	if code, _, _ := completeTestRunDB(t, db, "settlement", "confirm", draftEnv.Data.SettlementDraftID, "--confirm", "wrong_token"); code != cli.ExitPermissionDenied {
		t.Fatalf("wrong --confirm expected exit 3, got %d", code)
	}
	// Issue valid single-use token and confirm.
	st, err = store.OpenStore(db)
	if err != nil {
		t.Fatal(err)
	}
	tok, err := issueSettlementConfirmToken(ctx, st, fixed, draftEnv.Data.SettlementDraftID, submitted.Revision, "owner")
	_ = st.Close()
	if err != nil {
		t.Fatal(err)
	}
	if code, out, _ := completeTestRunDB(t, db, "settlement", "confirm", draftEnv.Data.SettlementDraftID, "--confirm", tok.Token, "--json"); code != cli.ExitOK || !strings.Contains(out, `"settled"`) {
		t.Fatalf("settlement confirm failed: code=%d out=%s", code, out)
	}

	// 2. balance: snapshot, assets, liabilities, health
	for _, sub := range []string{"snapshot", "assets", "liabilities", "health"} {
		if code, out, _ := completeTestRunDB(t, db, "balance", sub, "--json"); code != cli.ExitOK || out == "" {
			t.Fatalf("balance %s failed: code=%d out=%s", sub, code, out)
		}
	}

	// 3. goals: list, simulate, coordinate, baseline
	if code, out, _ := completeTestRunDB(t, db, "goals", "list", "--json"); code != cli.ExitOK || !strings.Contains(out, goalRes.GoalID) {
		t.Fatalf("goals list failed: code=%d out=%s", code, out)
	}
	if code, _, _ := completeTestRunDB(t, db, "goals", "simulate"); code != cli.ExitInvalidInput {
		t.Fatalf("goals simulate missing id expected exit 2, got %d", code)
	}
	if code, out, _ := completeTestRunDB(t, db, "goals", "simulate", goalRes.GoalID, "--pace-minor", "20000", "--annual-rate", "0.03", "--json"); code != cli.ExitOK || !strings.Contains(out, goalRes.GoalID) {
		t.Fatalf("goals simulate failed: code=%d out=%s", code, out)
	}
	if code, out, _ := completeTestRunDB(t, db, "goals", "baseline", "set", "--income-minor", "1500000", "--expense-minor", "600000", "--dry-run"); code != cli.ExitOK || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("goals baseline dry-run failed: code=%d out=%s", code, out)
	}
	if code, out, _ := completeTestRunDB(t, db, "goals", "baseline", "set", "--income-minor", "1500000", "--expense-minor", "600000", "--yes", "--json"); code != cli.ExitOK || !strings.Contains(out, "1500000") {
		t.Fatalf("goals baseline set failed: code=%d out=%s", code, out)
	}
	if code, out, _ := completeTestRunDB(t, db, "goals", "coordinate", "--json"); code != cli.ExitOK || !strings.Contains(out, goalRes.GoalID) {
		t.Fatalf("goals coordinate failed: code=%d out=%s", code, out)
	}

	// 4. shock: preview + negative validation
	if code, out, _ := completeTestRunDB(t, db, "shock", "preview", "--income-stop-months", "3", "--one-off-minor", "50000", "--fixed-cost-pct", "10", "--cut", "cat_shopping", "--json"); code != cli.ExitOK || !strings.Contains(out, "runway_months") {
		t.Fatalf("shock preview failed: code=%d out=%s", code, out)
	}
	if code, _, _ := completeTestRunDB(t, db, "shock", "preview", "--income-stop-months", "99"); code != cli.ExitInvalidInput {
		t.Fatalf("shock preview invalid months expected exit 2, got %d", code)
	}

	// 5. attachments: add (--dry-run + --yes), list, inspect
	pngPath := createTestPNGFile(t, dir, "receipt.png")
	if code, out, _ := completeTestRunDB(t, db, "attachments", "add", "--entity-type", "entry", "--entity-id", expRec.EntryID, "--role", "receipt", "--file", pngPath, "--dry-run"); code != cli.ExitOK || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("attachments add dry-run failed: code=%d out=%s", code, out)
	}
	code, attAddOut, _ := completeTestRunDB(t, db, "attachments", "add", "--entity-type", "entry", "--entity-id", expRec.EntryID, "--role", "receipt", "--file", pngPath, "--caption", "酒店发票", "--yes", "--json")
	if code != cli.ExitOK {
		t.Fatalf("attachments add --yes failed: code=%d out=%s", code, attAddOut)
	}
	var attEnv struct {
		Data app.AttachmentItem `json:"data"`
	}
	if err := json.Unmarshal([]byte(attAddOut), &attEnv); err != nil || attEnv.Data.LinkID == "" {
		t.Fatalf("decode attachment envelope: %v (%s)", err, attAddOut)
	}
	if code, out, _ := completeTestRunDB(t, db, "attachments", "list", "--entity-type", "entry", "--entity-id", expRec.EntryID, "--json"); code != cli.ExitOK || !strings.Contains(out, attEnv.Data.LinkID) {
		t.Fatalf("attachments list failed: code=%d out=%s", code, out)
	}
	if code, out, _ := completeTestRunDB(t, db, "attachments", "inspect", attEnv.Data.LinkID, "--json"); code != cli.ExitOK || !strings.Contains(out, "data:image/png;base64,") {
		t.Fatalf("attachments inspect failed: code=%d out=%s", code, out)
	}

	// 6. archive: candidates, export (--dry-run + real), purge (--dry-run + --yes), restore (missing --yes -> non-zero + clean DB; with --yes -> restores)
	archDir := filepath.Join(dir, "arch")
	if code, out, _ := completeTestRunDB(t, db, "archive", "export", "--dir", archDir, "--dry-run"); code != cli.ExitOK || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("archive export dry-run failed: code=%d out=%s", code, out)
	}
	if matches, _ := filepath.Glob(filepath.Join(archDir, "*.ysarchive.zip")); len(matches) != 0 {
		t.Fatalf("archive export --dry-run must not write files, found %v", matches)
	}
	code, expOut, _ := completeTestRunDB(t, db, "archive", "export", "--dir", archDir, "--json")
	if code != cli.ExitOK {
		t.Fatalf("archive export failed: code=%d out=%s", code, expOut)
	}
	var archEnv struct {
		Data struct {
			ArchivePath string `json:"archive_path"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(expOut), &archEnv); err != nil || archEnv.Data.ArchivePath == "" {
		t.Fatalf("decode archive export envelope: %v (%s)", err, expOut)
	}
	if code, out, _ := completeTestRunDB(t, db, "archive", "candidates", "--dir", archDir, "--json"); code != cli.ExitOK || !strings.Contains(out, `"bundle_count":1`) {
		t.Fatalf("archive candidates failed: code=%d out=%s", code, out)
	}

	// Mutate DB after export so we can verify restore without --yes keeps DB intact, and with --yes restores cleanly.
	if code, _, _ := completeTestRunDB(t, db, "ledger", "add", "--amount", "99.00", "--date", "2026-11-25", "--merchant", "新增变更", "--yes"); code != cli.ExitOK {
		t.Fatal("ledger add mutation failed")
	}
	st, err = store.OpenStore(db)
	if err != nil {
		t.Fatal(err)
	}
	beforeRestoreCount, err := st.CountEntries()
	_ = st.Close()
	if err != nil || beforeRestoreCount != 3 {
		t.Fatalf("expected 3 entries before restore, got %d (err=%v)", beforeRestoreCount, err)
	}

	// Missing --yes on archive restore MUST return non-zero (ExitPermissionDenied = 3) and leave DB untouched.
	if code, _, errOut := completeTestRunDB(t, db, "archive", "restore", "--file", archEnv.Data.ArchivePath); code != cli.ExitPermissionDenied || !strings.Contains(errOut, "--yes") {
		t.Fatalf("archive restore without --yes expected exit 3, got code=%d err=%s", code, errOut)
	}
	st, err = store.OpenStore(db)
	if err != nil {
		t.Fatal(err)
	}
	unchangedCount, err := st.CountEntries()
	_ = st.Close()
	if err != nil || unchangedCount != beforeRestoreCount {
		t.Fatalf("archive restore without --yes mutated DB (%d -> %d)", beforeRestoreCount, unchangedCount)
	}

	// Restore WITH --yes restores to the 2 entries in the archive!
	if code, out, _ := completeTestRunDB(t, db, "archive", "restore", "--file", archEnv.Data.ArchivePath, "--yes", "--json"); code != cli.ExitOK || !strings.Contains(out, `"attachment_count":2`) {
		t.Fatalf("archive restore --yes failed: code=%d out=%s", code, out)
	}
	st, err = store.OpenStore(db)
	if err != nil {
		t.Fatal(err)
	}
	restoredCount, err := st.CountEntries()
	_ = st.Close()
	if err != nil || restoredCount != 2 {
		t.Fatalf("expected 2 entries after restore, got %d (err=%v)", restoredCount, err)
	}

	// Create second archive bundle (slightly later mtime) and test purge --dry-run + --yes.
	time.Sleep(15 * time.Millisecond)
	if code, _, _ := completeTestRunDB(t, db, "archive", "export", "--dir", archDir); code != cli.ExitOK {
		t.Fatal("second archive export failed")
	}
	if code, out, _ := completeTestRunDB(t, db, "archive", "purge", "--dir", archDir, "--keep", "1", "--dry-run"); code != cli.ExitOK || !strings.Contains(out, "DRY-RUN") {
		t.Fatalf("archive purge dry-run failed: code=%d out=%s", code, out)
	}
	if bundles, _ := store.ListArchiveBundles(archDir); len(bundles) != 2 {
		t.Fatalf("purge --dry-run must keep 2 bundles, got %d", len(bundles))
	}
	if code, out, _ := completeTestRunDB(t, db, "archive", "purge", "--dir", archDir, "--keep", "1", "--yes", "--json"); code != cli.ExitOK || !strings.Contains(out, `"purged_count":1`) {
		t.Fatalf("archive purge --yes failed: code=%d out=%s", code, out)
	}
	if bundles, _ := store.ListArchiveBundles(archDir); len(bundles) != 1 {
		t.Fatalf("expected 1 bundle after purge, got %d", len(bundles))
	}

	// Audit chain must remain 100% valid across all operations.
	if code, out, _ := completeTestRunDB(t, db, "audit", "verify"); code != cli.ExitOK || !strings.Contains(out, "AUDIT CHAIN OK") {
		t.Fatalf("audit verify failed: code=%d out=%s", code, out)
	}
}
