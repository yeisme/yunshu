package app_test

import (
	"context"
	"database/sql"
	"fmt"
	"testing"

	"yunshu/internal/app"
)

func boolp(v bool) *bool { return &v }

func TestClassificationRuleCRUDPreviewApplyAndAuditChain(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Seed 4 entries: 2 pending matching "星巴克", 1 confirmed uncategorized matching "星巴克",
	// 1 confirmed already categorized (should NOT be overwritten by Apply), and 1 voided.
	ePending1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rule-e1",
		OccurredAt:     "2026-11-20",
		AmountMinor:    3200,
		MerchantName:   strp("星巴克(静安店)"),
	})
	if err != nil {
		t.Fatalf("record ePending1: %v", err)
	}
	ePending2, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rule-e2",
		OccurredAt:     "2026-11-21",
		AmountMinor:    4500,
		MerchantName:   strp("星巴克甄选"),
	})
	if err != nil {
		t.Fatalf("record ePending2: %v", err)
	}
	eConfirmedUncat, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rule-e3",
		OccurredAt:     "2026-11-22",
		AmountMinor:    2800,
		MerchantName:   strp("星巴克外送"),
	})
	if err != nil {
		t.Fatalf("record eConfirmedUncat: %v", err)
	}
	eConfirmedCategorized, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rule-e4",
		OccurredAt:     "2026-11-23",
		AmountMinor:    5800,
		CategoryID:     strp("cat_shopping"),
		MerchantName:   strp("星巴克礼盒"),
	})
	if err != nil {
		t.Fatalf("record eConfirmedCategorized: %v", err)
	}
	eVoided, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rule-e5",
		OccurredAt:     "2026-11-24",
		AmountMinor:    1900,
		MerchantName:   strp("星巴克作废"),
	})
	if err != nil {
		t.Fatalf("record eVoided: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{eConfirmedUncat.EntryID, eConfirmedCategorized.EntryID}, app.WriteRequest{IdempotencyKey: "rule-confirm"}); err != nil {
		t.Fatalf("ConfirmEntries: %v", err)
	}
	if _, err := a.VoidEntry(ctx, eVoided.EntryID, app.WriteRequest{IdempotencyKey: "rule-void", ExpectedRevision: 1}); err != nil {
		t.Fatalf("VoidEntry: %v", err)
	}

	// Create rule + idempotent replay.
	createReq := app.ClassificationRuleWriteRequest{
		IdempotencyKey: "rule-create-1",
		MatcherType:    "merchant_contains",
		MatcherValue:   "  星巴克 ",
		CategoryID:     "cat_food",
		Priority:       intp(50),
		Reason:         "星巴克默认归入餐饮",
	}
	created, err := a.CreateClassificationRule(ctx, createReq)
	if err != nil {
		t.Fatalf("CreateClassificationRule failed: %v", err)
	}
	if created.IdempotentReplay || created.Revision != 1 || created.Rule.MatcherValue != "星巴克" || created.Rule.Priority != 50 || !created.Rule.Enabled {
		t.Fatalf("unexpected create result: %+v", created)
	}
	replayCreate, err := a.CreateClassificationRule(ctx, createReq)
	if err != nil || !replayCreate.IdempotentReplay || replayCreate.RuleID != created.RuleID || replayCreate.AuditID != created.AuditID {
		t.Fatalf("create idempotent replay mismatch: %+v err=%v", replayCreate, err)
	}

	// ListClassificationRules.
	list, err := a.ListClassificationRules(ctx, app.ListClassificationRulesQuery{})
	if err != nil || list.Total != 1 || len(list.Items) != 1 || list.Items[0].CategoryName != "餐饮" {
		t.Fatalf("ListClassificationRules mismatch: %+v err=%v", list, err)
	}

	// UpdateClassificationRule.
	updated, err := a.UpdateClassificationRule(ctx, created.RuleID, app.ClassificationRuleWriteRequest{
		IdempotencyKey:   "rule-update-1",
		ExpectedRevision: 1,
		Priority:         intp(30),
		Reason:           "提升优先级",
	})
	if err != nil || updated.Revision != 2 || updated.Rule.Priority != 30 {
		t.Fatalf("UpdateClassificationRule mismatch: %+v err=%v", updated, err)
	}

	// PreviewClassificationRule.
	preview, err := a.PreviewClassificationRule(ctx, app.ClassificationRulePreviewRequest{
		RuleID: created.RuleID,
	})
	if err != nil {
		t.Fatalf("PreviewClassificationRule failed: %v", err)
	}
	// 4 non-voided entries match; 3 eligible (2 pending + 1 confirmed-uncategorized); already-categorized is not rewritten.
	if preview.MatchedTotal != 4 || preview.PendingRewrite != 3 || preview.ConflictEntryCount != 0 || len(preview.Samples) != 4 {
		t.Fatalf("preview mismatch: %+v", preview)
	}

	// ApplyClassificationRule + idempotent replay.
	applyReq := app.ClassificationRuleApplyRequest{
		IdempotencyKey:   "rule-apply-1",
		ExpectedRevision: 2,
		Reason:           "批量归类星巴克",
	}
	applied, err := a.ApplyClassificationRule(ctx, created.RuleID, applyReq)
	if err != nil {
		t.Fatalf("ApplyClassificationRule failed: %v", err)
	}
	if applied.IdempotentReplay || applied.UpdatedCount != 3 || applied.SkippedConflict != 0 || applied.ConfirmedCount != 3 {
		t.Fatalf("apply mismatch: %+v", applied)
	}
	if len(applied.UpdatedEntryIDs) != 3 || len(applied.AuditIDs) != 4 || len(applied.ChangeIDs) != 4 {
		t.Fatalf("expected 3 entry audits/changelogs + 1 rule summary audit/changelog, got %+v", applied)
	}

	// Verify entry states: ePending1, ePending2 (rev 2) & eConfirmedUncat (rev 3) updated to cat_food;
	// eConfirmedCategorized (rev 2) still cat_shopping.
	wantRev := map[string]int{
		ePending1.EntryID:       2,
		ePending2.EntryID:       2,
		eConfirmedUncat.EntryID: 3,
	}
	for id, rev := range wantRev {
		snap, err := a.GetEntry(ctx, id)
		if err != nil || snap.CategoryID == nil || *snap.CategoryID != "cat_food" || snap.Revision != rev {
			t.Fatalf("entry %s not updated cleanly (want rev=%d): %+v err=%v", id, rev, snap, err)
		}
	}
	catSnap, err := a.GetEntry(ctx, eConfirmedCategorized.EntryID)
	if err != nil || catSnap.CategoryID == nil || *catSnap.CategoryID != "cat_shopping" || catSnap.Revision != 2 {
		t.Fatalf("already categorized entry should remain untouched: %+v err=%v", catSnap, err)
	}

	// Idempotent replay of ApplyClassificationRule must NOT re-apply or double confirmed_count.
	appliedReplay, err := a.ApplyClassificationRule(ctx, created.RuleID, applyReq)
	if err != nil || !appliedReplay.IdempotentReplay || appliedReplay.ConfirmedCount != 3 || appliedReplay.UpdatedCount != 3 {
		t.Fatalf("apply replay mismatch: %+v err=%v", appliedReplay, err)
	}

	// Verify full SHA-256 audit hash chain including rule.* events.
	report, err := a.VerifyAuditChain(ctx)
	if err != nil || !report.Valid {
		t.Fatalf("VerifyAuditChain failed: %+v err=%v", report, err)
	}

	// Preview sample limit <= 8 when > 8 entries match.
	for i := 0; i < 10; i++ {
		if _, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: fmt.Sprintf("rule-cap-%d", i),
			OccurredAt:     "2026-11-24",
			AmountMinor:    1500,
			MerchantName:   strp(fmt.Sprintf("星巴克样本%d", i)),
		}); err != nil {
			t.Fatalf("record sample %d: %v", i, err)
		}
	}
	capPreview, err := a.PreviewClassificationRule(ctx, app.ClassificationRulePreviewRequest{RuleID: created.RuleID})
	if err != nil {
		t.Fatalf("PreviewClassificationRule cap check failed: %v", err)
	}
	if capPreview.MatchedTotal != 14 || len(capPreview.Samples) != 8 {
		t.Fatalf("expected matched=14 and samples capped at 8, got matched=%d samples=%d", capPreview.MatchedTotal, len(capPreview.Samples))
	}

	// Verify changelog recorded classification_rule create + update(edit) + update(apply).
	if got := countQuery(t, s, `SELECT count(*) FROM changelog WHERE entity_type = 'classification_rule' AND entity_id = ?`, created.RuleID); got != 3 {
		t.Fatalf("expected 3 classification_rule changelog rows, got %d", got)
	}
}

func TestClassificationRuleCounterExamplesAndConflicts(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// 1. Reject invalid matcher_type.
	if _, err := a.CreateClassificationRule(ctx, app.ClassificationRuleWriteRequest{
		IdempotencyKey: "bad-mt-1",
		MatcherType:    "wildcard_regex",
		MatcherValue:   "星巴克",
		CategoryID:     "cat_food",
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected YUNSHU_INVALID_ARGUMENT for bad matcher_type, got %v", err)
	}

	// 2. Reject empty/whitespace matcher_value.
	if _, err := a.CreateClassificationRule(ctx, app.ClassificationRuleWriteRequest{
		IdempotencyKey: "bad-mv-1",
		MatcherType:    "merchant_exact",
		MatcherValue:   "   \t\n ",
		CategoryID:     "cat_food",
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected YUNSHU_INVALID_ARGUMENT for blank matcher_value, got %v", err)
	}

	// 3. Reject non-existent or archived category_id.
	if _, err := a.CreateClassificationRule(ctx, app.ClassificationRuleWriteRequest{
		IdempotencyKey: "bad-cat-missing",
		MatcherType:    "merchant_exact",
		MatcherValue:   "瑞幸",
		CategoryID:     "cat_nonexistent",
	}); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("expected YUNSHU_NOT_FOUND for missing category, got %v", err)
	}
	customCat, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "rule-custom-cat",
		Name:           "临时分类",
		Kind:           "expense",
	})
	if err != nil {
		t.Fatalf("CreateCategory failed: %v", err)
	}
	if _, err := a.ArchiveCategory(ctx, customCat.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "rule-arch-cat",
		ExpectedRevision: 1,
	}); err != nil {
		t.Fatalf("ArchiveCategory failed: %v", err)
	}
	if _, err := a.CreateClassificationRule(ctx, app.ClassificationRuleWriteRequest{
		IdempotencyKey: "bad-cat-archived",
		MatcherType:    "merchant_exact",
		MatcherValue:   "瑞幸",
		CategoryID:     customCat.CategoryID,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected YUNSHU_INVALID_ARGUMENT for archived category, got %v", err)
	}

	// 4. Reject stale expected_revision on UpdateClassificationRule.
	r1, err := a.CreateClassificationRule(ctx, app.ClassificationRuleWriteRequest{
		IdempotencyKey: "conflict-r1",
		MatcherType:    "merchant_contains",
		MatcherValue:   "苹果",
		CategoryID:     "cat_food",
		Priority:       intp(100),
	})
	if err != nil {
		t.Fatalf("create r1: %v", err)
	}
	if _, err := a.UpdateClassificationRule(ctx, r1.RuleID, app.ClassificationRuleWriteRequest{
		IdempotencyKey:   "conflict-r1-stale",
		ExpectedRevision: 99,
		Priority:         intp(90),
	}); app.ErrorCode(err) != app.CodeRevisionConflict {
		t.Fatalf("expected YUNSHU_REVISION_CONFLICT for stale revision, got %v", err)
	}

	// 5. Conflicting enabled rules (same priority, same specificity, different category):
	// Preview reports conflict, and Apply skips conflicted entries without guessing!
	r2, err := a.CreateClassificationRule(ctx, app.ClassificationRuleWriteRequest{
		IdempotencyKey: "conflict-r2",
		MatcherType:    "merchant_contains",
		MatcherValue:   "商店",
		CategoryID:     "cat_software",
		Priority:       intp(100),
	})
	if err != nil {
		t.Fatalf("create r2: %v", err)
	}
	entryConflict, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "conflict-entry-1",
		OccurredAt:     "2026-11-24",
		AmountMinor:    6800,
		MerchantName:   strp("苹果应用商店"),
	})
	if err != nil {
		t.Fatalf("record conflict entry: %v", err)
	}

	prev, err := a.PreviewClassificationRule(ctx, app.ClassificationRulePreviewRequest{RuleID: r1.RuleID})
	if err != nil {
		t.Fatalf("preview conflicted rule failed: %v", err)
	}
	if prev.MatchedTotal != 1 || prev.PendingRewrite != 0 || prev.ConflictEntryCount != 1 || len(prev.ConflictRules) != 1 || prev.ConflictRules[0].RuleID != r2.RuleID {
		t.Fatalf("expected conflict detection in PreviewClassificationRule, got %+v", prev)
	}

	applyConflict, err := a.ApplyClassificationRule(ctx, r1.RuleID, app.ClassificationRuleApplyRequest{
		IdempotencyKey: "apply-conflict-r1",
	})
	if err != nil {
		t.Fatalf("ApplyClassificationRule should return explicit skipped conflict, got err=%v", err)
	}
	if applyConflict.UpdatedCount != 0 || applyConflict.SkippedConflict != 1 || len(applyConflict.ConflictEntryIDs) != 1 || applyConflict.ConflictEntryIDs[0] != entryConflict.EntryID {
		t.Fatalf("expected conflicted entry to be skipped without guessing, got %+v", applyConflict)
	}
	afterEntry, err := a.GetEntry(ctx, entryConflict.EntryID)
	if err != nil || afterEntry.CategoryID != nil {
		t.Fatalf("conflicted entry must remain uncategorized, got %+v err=%v", afterEntry, err)
	}
	if got := countQuery(t, s, `SELECT confirmed_count FROM classification_rule WHERE rule_id = ?`, r1.RuleID); got != 0 {
		t.Fatalf("confirmed_count should remain 0 when skipped due to conflict, got %d", got)
	}

	// 6. Disabled rule rejected by ApplyClassificationRule.
	if _, err := a.UpdateClassificationRule(ctx, r2.RuleID, app.ClassificationRuleWriteRequest{
		IdempotencyKey:   "disable-r2",
		ExpectedRevision: 1,
		Enabled:          boolp(false),
	}); err != nil {
		t.Fatalf("disable r2: %v", err)
	}
	if _, err := a.ApplyClassificationRule(ctx, r2.RuleID, app.ClassificationRuleApplyRequest{
		IdempotencyKey: "apply-disabled-r2",
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected YUNSHU_INVALID_ARGUMENT applying disabled rule, got %v", err)
	}

	// Verify DB FK & audit integrity after counter-example rejections.
	var fkCount int
	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT count(*) FROM pragma_foreign_key_check`).Scan(&fkCount)
	}); err != nil || fkCount != 0 {
		t.Fatalf("fkCount=%d err=%v", fkCount, err)
	}
	if report, err := a.VerifyAuditChain(ctx); err != nil || !report.Valid {
		t.Fatalf("VerifyAuditChain failed: %+v err=%v", report, err)
	}
}
