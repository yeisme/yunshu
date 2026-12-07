package app_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"reflect"
	"strings"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

func intp(v int) *int { return &v }

func almostEqual(a, b, tol float64) bool {
	return math.Abs(a-b) <= tol
}

func TestListCategoriesSeededAndAggregates(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	list, err := a.ListCategories(ctx, app.ListCategoriesQuery{})
	if err != nil {
		t.Fatalf("ListCategories failed: %v", err)
	}
	if list.Total != 10 || len(list.Items) != 10 {
		t.Fatalf("expected 10 seeded system categories, got total=%d len=%d", list.Total, len(list.Items))
	}
	wantOrder := []string{
		"cat_housing", "cat_food", "cat_transport", "cat_subscription", "cat_cloud",
		"cat_software", "cat_shopping", "cat_health", "cat_family", "cat_other",
	}
	for i, wantID := range wantOrder {
		item := list.Items[i]
		if item.CategoryID != wantID || !item.IsSystem || item.Kind != "expense" || item.Status != "active" || item.Revision != 1 || item.SortOrder != i+1 {
			t.Fatalf("seeded item[%d] mismatch: got %+v, want id=%s sort=%d", i, item, wantID, i+1)
		}
	}

	// Add 1 confirmed expense, 1 confirmed refund, 1 pending expense, and 1 voided expense under cat_food.
	e1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "list-cat-e1",
		OccurredAt:     "2026-11-20",
		AmountMinor:    5000,
		CategoryID:     strp("cat_food"),
		MerchantName:   strp("盒马鲜生"),
	})
	if err != nil {
		t.Fatalf("record e1: %v", err)
	}
	e2, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "list-cat-e2",
		OccurredAt:     "2026-11-21",
		AmountMinor:    1200,
		IsRefund:       true,
		CategoryID:     strp("cat_food"),
		MerchantName:   strp("盒马退款"),
	})
	if err != nil {
		t.Fatalf("record e2: %v", err)
	}
	if _, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "list-cat-e3-pending",
		OccurredAt:     "2026-11-22",
		AmountMinor:    8000,
		CategoryID:     strp("cat_food"),
		MerchantName:   strp("待确认餐费"),
	}); err != nil {
		t.Fatalf("record e3: %v", err)
	}
	e4, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "list-cat-e4-void",
		OccurredAt:     "2026-11-22",
		AmountMinor:    9999,
		CategoryID:     strp("cat_food"),
		MerchantName:   strp("作废餐费"),
	})
	if err != nil {
		t.Fatalf("record e4: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{e1.EntryID, e2.EntryID}, app.WriteRequest{IdempotencyKey: "list-cat-confirm"}); err != nil {
		t.Fatalf("confirm: %v", err)
	}
	if _, err := a.VoidEntry(ctx, e4.EntryID, app.WriteRequest{IdempotencyKey: "list-cat-void", ExpectedRevision: 1}); err != nil {
		t.Fatalf("void: %v", err)
	}

	afterList, err := a.ListCategories(ctx, app.ListCategoriesQuery{Kind: "expense"})
	if err != nil {
		t.Fatalf("ListCategories expense: %v", err)
	}
	var food app.CategorySnapshot
	for _, c := range afterList.Items {
		if c.CategoryID == "cat_food" {
			food = c
		}
	}
	// 3 non-voided (2 confirmed + 1 pending), 2 confirmed, net confirmed = 5000 - 1200 = 3800.
	if food.EntryCount != 3 || food.ConfirmedEntryCount != 2 || food.ConfirmedTotalMinor != 3800 {
		t.Fatalf("cat_food aggregates mismatch: %+v", food)
	}

	// Kind filter returns empty for income before any income category is created, and rejects invalid kind.
	incList, err := a.ListCategories(ctx, app.ListCategoriesQuery{Kind: "income"})
	if err != nil || incList.Total != 0 {
		t.Fatalf("income list mismatch: %+v err=%v", incList, err)
	}
	if _, err := a.ListCategories(ctx, app.ListCategoriesQuery{Kind: "bogus"}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument for invalid kind, got %v", err)
	}
}

func TestCreateCategoryIdempotencyDuplicateAndLedgerCategoriesSync(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	req := app.CategoryWriteRequest{
		IdempotencyKey: "cat-create-coffee-1",
		Name:           "咖啡茶饮",
		Kind:           "expense",
		Reason:         "拆分高频咖啡消费",
	}
	created, err := a.CreateCategory(ctx, req)
	if err != nil {
		t.Fatalf("CreateCategory failed: %v", err)
	}
	if created.IdempotentReplay || created.Revision != 1 || created.Status != "active" || created.Category.IsSystem {
		t.Fatalf("unexpected created receipt: %+v", created)
	}
	if !strings.HasPrefix(created.CategoryID, "cat_usr_") || created.Category.SortOrder != 11 {
		t.Fatalf("unexpected category id/sort_order: %+v", created.Category)
	}
	if created.AuditID == "" || created.AfterHash == "" || created.EventHash == "" || created.ChangeID == "" {
		t.Fatalf("missing audit/changelog metadata: %+v", created)
	}

	// ledger_categories legacy catalogue MUST be kept in sync.
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_categories WHERE category_id = ?`, created.CategoryID); got != 1 {
		t.Fatalf("ledger_categories sync missing for %s: count=%d", created.CategoryID, got)
	}

	// Idempotent replay: returns same receipt without creating extra rows.
	replay, err := a.CreateCategory(ctx, req)
	if err != nil {
		t.Fatalf("replay CreateCategory failed: %v", err)
	}
	if !replay.IdempotentReplay || replay.CategoryID != created.CategoryID || replay.AuditID != created.AuditID || replay.EventHash != created.EventHash {
		t.Fatalf("replay mismatch: created=%+v replay=%+v", created, replay)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action = ?`, app.ActionCategoryCreate); got != 1 {
		t.Fatalf("replay created extra audit row: count=%d", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM changelog WHERE entity_type = 'category'`); got != 1 {
		t.Fatalf("replay created extra changelog row: count=%d", got)
	}

	// Idempotency conflict: same key with different payload.
	conflictReq := req
	conflictReq.Name = "奶茶饮品"
	if _, err := a.CreateCategory(ctx, conflictReq); !errors.Is(err, app.ErrIdempotencyConflict) || app.ErrorCode(err) != app.CodeIdempotencyConflict {
		t.Fatalf("expected CodeIdempotencyConflict, got %v", err)
	}

	// Duplicate name rejected with CodeDuplicate.
	if _, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "cat-create-dup-name",
		Name:           "咖啡茶饮",
	}); !errors.Is(err, app.ErrDuplicate) || app.ErrorCode(err) != app.CodeDuplicate {
		t.Fatalf("expected CodeDuplicate for duplicate name, got %v", err)
	}

	// Custom category_id + explicit sort_order=0 + income kind.
	salary, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "cat-create-salary-1",
		CategoryID:     "cat_salary",
		Name:           "工资薪金",
		Kind:           "income",
		SortOrder:      intp(0),
	})
	if err != nil {
		t.Fatalf("create custom income category: %v", err)
	}
	if salary.CategoryID != "cat_salary" || salary.Category.Kind != "income" || salary.Category.SortOrder != 0 {
		t.Fatalf("unexpected custom salary category: %+v", salary.Category)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_categories WHERE category_id = 'cat_salary'`); got != 1 {
		t.Fatalf("ledger_categories missing cat_salary")
	}

	// Validation rejections: missing key, negative sort_order, invalid custom ID, >64 runes.
	if _, err := a.CreateCategory(ctx, app.CategoryWriteRequest{Name: "无幂等键"}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("missing key should fail: %v", err)
	}
	if _, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "bad-sort", Name: "负排序", SortOrder: intp(-1)}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("negative sort_order should fail: %v", err)
	}
	if _, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "bad-id", CategoryID: "bad_prefix", Name: "非法ID"}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("invalid category_id should fail: %v", err)
	}
	if _, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "long-name", Name: strings.Repeat("超", 65)}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("overlong name should fail: %v", err)
	}
}

func TestUpdateCategoryAndRevisionConflict(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	created, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "upd-seed",
		Name:           "原始分类",
	})
	if err != nil {
		t.Fatalf("seed category: %v", err)
	}

	// Update name + sort_order with matching revision=1 -> bumps to 2.
	updated, err := a.UpdateCategory(ctx, created.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "upd-1",
		ExpectedRevision: 1,
		Name:             "更名分类",
		SortOrder:        intp(3),
		Reason:           "调整展示名与顺序",
	})
	if err != nil {
		t.Fatalf("UpdateCategory failed: %v", err)
	}
	if updated.Revision != 2 || updated.Category.Name != "更名分类" || updated.Category.SortOrder != 3 {
		t.Fatalf("unexpected updated result: %+v", updated)
	}
	if updated.BeforeHash == "" || updated.AfterHash == "" || updated.BeforeHash == updated.AfterHash {
		t.Fatalf("expected distinct before/after hashes: before=%q after=%q", updated.BeforeHash, updated.AfterHash)
	}

	// Stale expected_revision=1 must fail with CodeRevisionConflict.
	if _, err := a.UpdateCategory(ctx, created.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "upd-stale",
		ExpectedRevision: 1,
		Name:             "过期修改",
	}); !errors.Is(err, app.ErrRevisionConflict) || app.ErrorCode(err) != app.CodeRevisionConflict {
		t.Fatalf("expected CodeRevisionConflict, got %v", err)
	}

	// Changing kind is rejected with CodeInvalidArgument.
	if _, err := a.UpdateCategory(ctx, created.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "upd-bad-kind",
		ExpectedRevision: 2,
		Kind:             "income",
		Name:             "试图改方向",
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument when changing kind, got %v", err)
	}

	// Duplicate name on update rejected with CodeDuplicate.
	if _, err := a.UpdateCategory(ctx, created.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "upd-dup",
		ExpectedRevision: 2,
		Name:             "餐饮",
	}); !errors.Is(err, app.ErrDuplicate) {
		t.Fatalf("expected CodeDuplicate, got %v", err)
	}

	// Empty mutation rejected.
	if _, err := a.UpdateCategory(ctx, created.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "upd-empty",
		ExpectedRevision: 2,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument on empty mutation, got %v", err)
	}
}

func TestArchiveRestoreCategoryAndRecordEntryGuard(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// System category cannot be archived -> CodePermissionDenied.
	if _, err := a.ArchiveCategory(ctx, "cat_food", app.CategoryWriteRequest{
		IdempotencyKey:   "arch-sys-1",
		ExpectedRevision: 1,
	}); !errors.Is(err, app.ErrPermissionDenied) || app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("expected CodePermissionDenied for system category archive, got %v", err)
	}

	created, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "arch-create-1",
		Name:           "宠物开销",
	})
	if err != nil {
		t.Fatalf("create custom category: %v", err)
	}

	// Archive custom category -> status=archived, row preserved (NOT physically deleted).
	archived, err := a.ArchiveCategory(ctx, created.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "arch-custom-1",
		ExpectedRevision: 1,
		Reason:           "暂不使用",
	})
	if err != nil {
		t.Fatalf("ArchiveCategory failed: %v", err)
	}
	if archived.Status != "archived" || archived.Revision != 2 || archived.BeforeHash == "" || archived.AfterHash == "" {
		t.Fatalf("unexpected archive receipt: %+v", archived)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM category WHERE category_id = ? AND status = 'archived'`, created.CategoryID); got != 1 {
		t.Fatalf("archived category row missing from DB: count=%d", got)
	}

	// Default ListCategories excludes archived; IncludeArchived=true includes it.
	activeOnly, err := a.ListCategories(ctx, app.ListCategoriesQuery{})
	if err != nil || activeOnly.Total != 10 {
		t.Fatalf("active list should exclude archived: total=%d err=%v", activeOnly.Total, err)
	}
	withArchived, err := a.ListCategories(ctx, app.ListCategoriesQuery{IncludeArchived: true})
	if err != nil || withArchived.Total != 11 {
		t.Fatalf("include_archived list should include archived: total=%d err=%v", withArchived.Total, err)
	}

	// RecordEntry with archived category MUST be rejected.
	if _, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rec-archived-cat",
		AmountMinor:    3500,
		CategoryID:     strp(created.CategoryID),
		MerchantName:   strp("宠物店"),
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("RecordEntry should reject archived category, got %v", err)
	}

	// Archiving an already-archived category is rejected.
	if _, err := a.ArchiveCategory(ctx, created.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "arch-twice",
		ExpectedRevision: 2,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument when archiving already archived category, got %v", err)
	}

	// Restore category -> status=active, revision=3, RecordEntry succeeds again.
	restored, err := a.RestoreCategory(ctx, created.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "restore-custom-1",
		ExpectedRevision: 2,
		Reason:           "恢复使用",
	})
	if err != nil {
		t.Fatalf("RestoreCategory failed: %v", err)
	}
	if restored.Status != "active" || restored.Revision != 3 {
		t.Fatalf("unexpected restore receipt: %+v", restored)
	}
	if _, err := a.RestoreCategory(ctx, created.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "restore-twice",
		ExpectedRevision: 3,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument when restoring active category, got %v", err)
	}
	if _, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rec-restored-cat",
		AmountMinor:    3500,
		CategoryID:     strp(created.CategoryID),
		MerchantName:   strp("宠物店"),
	}); err != nil {
		t.Fatalf("RecordEntry after restore should succeed: %v", err)
	}
}

func TestMergeCategoryMigratesEntriesAuditsAndRollsBackOnAuditFailure(t *testing.T) {
	ctx := context.Background()

	t.Run("successful_merge_migrates_confirmed_and_pending_with_audit_chain", func(t *testing.T) {
		a, s := openTestApp(t)

		coffee, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
			IdempotencyKey: "merge-create-coffee",
			Name:           "精品咖啡",
		})
		if err != nil {
			t.Fatalf("create coffee: %v", err)
		}

		// Record 2 confirmed entries, 1 pending entry, and 1 voided entry in coffee.
		c1, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "merge-e1",
			OccurredAt:     "2026-11-10",
			AmountMinor:    3800,
			CategoryID:     strp(coffee.CategoryID),
			MerchantName:   strp("Manner"),
		})
		if err != nil {
			t.Fatalf("record c1: %v", err)
		}
		c2, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "merge-e2",
			OccurredAt:     "2026-11-12",
			AmountMinor:    4200,
			CategoryID:     strp(coffee.CategoryID),
			MerchantName:   strp("星巴克"),
		})
		if err != nil {
			t.Fatalf("record c2: %v", err)
		}
		p1, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "merge-e3-pending",
			OccurredAt:     "2026-11-15",
			AmountMinor:    2900,
			CategoryID:     strp(coffee.CategoryID),
			MerchantName:   strp("瑞幸"),
		})
		if err != nil {
			t.Fatalf("record p1: %v", err)
		}
		v1, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "merge-e4-void",
			OccurredAt:     "2026-11-16",
			AmountMinor:    9900,
			CategoryID:     strp(coffee.CategoryID),
			MerchantName:   strp("误记咖啡"),
		})
		if err != nil {
			t.Fatalf("record v1: %v", err)
		}

		if _, err := a.ConfirmEntries(ctx, []string{c1.EntryID, c2.EntryID}, app.WriteRequest{
			IdempotencyKey: "merge-confirm-two",
		}); err != nil {
			t.Fatalf("confirm two: %v", err)
		}
		if _, err := a.VoidEntry(ctx, v1.EntryID, app.WriteRequest{
			IdempotencyKey:   "merge-void-one",
			ExpectedRevision: 1,
		}); err != nil {
			t.Fatalf("void one: %v", err)
		}

		// Merge coffee -> cat_food.
		merged, err := a.MergeCategory(ctx, coffee.CategoryID, app.CategoryWriteRequest{
			IdempotencyKey:   "merge-exec-1",
			ExpectedRevision: 1,
			TargetCategoryID: "cat_food",
			Reason:           "统一并入餐饮分类",
		})
		if err != nil {
			t.Fatalf("MergeCategory failed: %v", err)
		}
		if merged.Status != "archived" || merged.Revision != 2 || merged.MigratedEntryCount != 3 || merged.MigratedConfirmedCount != 2 || merged.TargetCategoryID != "cat_food" {
			t.Fatalf("unexpected merge result: %+v", merged)
		}

		// Confirmed entries bumped from rev 2 -> 3 and moved to cat_food.
		for _, id := range []string{c1.EntryID, c2.EntryID} {
			snap, err := a.GetEntry(ctx, id)
			if err != nil {
				t.Fatalf("GetEntry %s: %v", id, err)
			}
			if snap.CategoryID == nil || *snap.CategoryID != "cat_food" || snap.Revision != 3 || snap.Status != "confirmed" {
				t.Fatalf("confirmed entry %s not properly migrated: %+v", id, snap)
			}
		}
		// Pending entry bumped from rev 1 -> 2, moved to cat_food, and review_queue revision synced to 2.
		pSnap, err := a.GetEntry(ctx, p1.EntryID)
		if err != nil {
			t.Fatalf("GetEntry pending: %v", err)
		}
		if pSnap.CategoryID == nil || *pSnap.CategoryID != "cat_food" || pSnap.Revision != 2 || pSnap.Status != "pending" {
			t.Fatalf("pending entry not properly migrated: %+v", pSnap)
		}
		var rqRev int
		if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `SELECT revision FROM review_queue WHERE draft_id = ?`, p1.EntryID).Scan(&rqRev)
		}); err != nil || rqRev != 2 {
			t.Fatalf("review_queue revision not synced: rev=%d err=%v", rqRev, err)
		}
		// Voided entry stays untouched in coffee at rev 2.
		vSnap, err := a.GetEntry(ctx, v1.EntryID)
		if err != nil {
			t.Fatalf("GetEntry voided: %v", err)
		}
		if vSnap.CategoryID == nil || *vSnap.CategoryID != coffee.CategoryID || vSnap.Revision != 2 {
			t.Fatalf("voided entry should not be migrated: %+v", vSnap)
		}

		// Verify audit events for migrated confirmed entries (permission_used="C", before/after hashes) and category.merge.
		events, err := a.ListAuditEvents(ctx, 0)
		if err != nil {
			t.Fatalf("ListAuditEvents: %v", err)
		}
		confirmedEditAudits := 0
		pendingEditAudits := 0
		mergeAudits := 0
		for _, ev := range events {
			if ev.Action == app.ActionEntryEdit && len(ev.ResourceRefs) == 3 && ev.ResourceRefs[1] == coffee.CategoryID && ev.ResourceRefs[2] == "cat_food" {
				if ev.BeforeHash == "" || ev.AfterHash == "" || ev.BeforeHash == ev.AfterHash {
					t.Fatalf("migrated entry edit audit missing distinct hashes: %+v", ev)
				}
				if ev.ResourceRefs[0] == c1.EntryID || ev.ResourceRefs[0] == c2.EntryID {
					if ev.PermissionUsed != "C" || ev.ExpectedRevision != 2 {
						t.Fatalf("confirmed entry merge audit must use permission C and expected_revision=2: %+v", ev)
					}
					confirmedEditAudits++
				} else if ev.ResourceRefs[0] == p1.EntryID {
					if ev.PermissionUsed != "D" || ev.ExpectedRevision != 1 {
						t.Fatalf("pending entry merge audit must use permission D and expected_revision=1: %+v", ev)
					}
					pendingEditAudits++
				}
			}
			if ev.Action == app.ActionCategoryMerge {
				if ev.PermissionUsed != "C" || len(ev.ResourceRefs) != 2 || ev.ResourceRefs[0] != coffee.CategoryID || ev.ResourceRefs[1] != "cat_food" {
					t.Fatalf("unexpected category.merge audit: %+v", ev)
				}
				mergeAudits++
			}
		}
		if confirmedEditAudits != 2 || pendingEditAudits != 1 || mergeAudits != 1 {
			t.Fatalf("merge audit counts mismatch: confirmed=%d pending=%d merge=%d", confirmedEditAudits, pendingEditAudits, mergeAudits)
		}

		// Idempotent replay of merge returns identical receipt without writing extra audits.
		beforeCount := len(events)
		replay, err := a.MergeCategory(ctx, coffee.CategoryID, app.CategoryWriteRequest{
			IdempotencyKey:   "merge-exec-1",
			ExpectedRevision: 1,
			TargetCategoryID: "cat_food",
			Reason:           "统一并入餐饮分类",
		})
		if err != nil || !replay.IdempotentReplay || replay.AuditID != merged.AuditID || replay.MigratedEntryCount != 3 {
			t.Fatalf("merge replay failed: %+v err=%v", replay, err)
		}
		if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != beforeCount {
			t.Fatalf("merge replay wrote extra audits: got %d want %d", got, beforeCount)
		}

		// Full audit chain must verify cleanly.
		report, err := a.VerifyAuditChain(ctx)
		if err != nil || !report.Valid {
			t.Fatalf("VerifyAuditChain failed after merge: report=%+v err=%v", report, err)
		}

		// Validation rejections: self-merge, cross-kind merge, archived target, stale revision.
		if _, err := a.MergeCategory(ctx, "cat_food", app.CategoryWriteRequest{
			IdempotencyKey: "merge-self", ExpectedRevision: 1, TargetCategoryID: "cat_food",
		}); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("self-merge should fail: %v", err)
		}
		incCat, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
			IdempotencyKey: "merge-inc-cat", Name: "兼职收入", Kind: "income",
		})
		if err != nil {
			t.Fatalf("create income cat: %v", err)
		}
		if _, err := a.MergeCategory(ctx, "cat_food", app.CategoryWriteRequest{
			IdempotencyKey: "merge-cross-kind", ExpectedRevision: 1, TargetCategoryID: incCat.CategoryID,
		}); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("cross-kind merge should fail: %v", err)
		}
		if _, err := a.MergeCategory(ctx, "cat_food", app.CategoryWriteRequest{
			IdempotencyKey: "merge-archived-target", ExpectedRevision: 1, TargetCategoryID: coffee.CategoryID,
		}); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("merge into archived target should fail: %v", err)
		}
		if _, err := a.MergeCategory(ctx, coffee.CategoryID, app.CategoryWriteRequest{
			IdempotencyKey: "merge-stale-rev", ExpectedRevision: 1, TargetCategoryID: "cat_food",
		}); !errors.Is(err, app.ErrRevisionConflict) {
			t.Fatalf("stale revision merge should fail with conflict: %v", err)
		}
	})

	t.Run("atomic_rollback_when_audit_writer_fails_mid_merge", func(t *testing.T) {
		failOnMergeAudit := false
		realWriter := app.SQLAuditWriter{}
		injectingWriter := app.AuditWriterFunc(func(ctx context.Context, tx *sql.Tx, rec app.AuditRecord) (app.AuditEntry, error) {
			if failOnMergeAudit && rec.Action == app.ActionCategoryMerge {
				return app.AuditEntry{}, app.NewError(app.CodeAuditWriteFailed, false, "injected failure on category.merge audit")
			}
			return realWriter.Append(ctx, tx, rec)
		})
		a, s := openTestApp(t, app.WithAuditWriter(injectingWriter))

		src, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
			IdempotencyKey: "rb-merge-src",
			Name:           "待回滚分类",
		})
		if err != nil {
			t.Fatalf("create src: %v", err)
		}
		e1, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "rb-merge-e1",
			AmountMinor:    5500,
			CategoryID:     strp(src.CategoryID),
			MerchantName:   strp("商户A"),
		})
		if err != nil {
			t.Fatalf("record e1: %v", err)
		}
		if _, err := a.ConfirmEntries(ctx, []string{e1.EntryID}, app.WriteRequest{IdempotencyKey: "rb-merge-conf"}); err != nil {
			t.Fatalf("confirm e1: %v", err)
		}

		auditsBefore := countQuery(t, s, `SELECT count(*) FROM audit_events`)
		changelogsBefore := countQuery(t, s, `SELECT count(*) FROM changelog`)

		// Enable failure on final category.merge audit AFTER the entry has already been migrated and audited inside tx.
		failOnMergeAudit = true
		_, err = a.MergeCategory(ctx, src.CategoryID, app.CategoryWriteRequest{
			IdempotencyKey:   "rb-merge-exec",
			ExpectedRevision: 1,
			TargetCategoryID: "cat_food",
		})
		if !errors.Is(err, app.ErrAuditWriteFailed) {
			t.Fatalf("expected ErrAuditWriteFailed, got %v", err)
		}

		// Verify EVERYTHING rolled back: entry still in src at revision 2, src still active at rev 1, zero new audit/changelog/idempotency rows.
		eSnap, err := a.GetEntry(ctx, e1.EntryID)
		if err != nil {
			t.Fatalf("GetEntry: %v", err)
		}
		if eSnap.CategoryID == nil || *eSnap.CategoryID != src.CategoryID || eSnap.Revision != 2 {
			t.Fatalf("entry leaked after rollback: %+v", eSnap)
		}
		catSnap, err := a.GetCategory(ctx, src.CategoryID)
		if err != nil {
			t.Fatalf("GetCategory: %v", err)
		}
		if catSnap.Status != "active" || catSnap.Revision != 1 {
			t.Fatalf("source category leaked after rollback: %+v", catSnap)
		}
		if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != auditsBefore {
			t.Fatalf("audit_events leaked rows: got %d want %d", got, auditsBefore)
		}
		if got := countQuery(t, s, `SELECT count(*) FROM changelog`); got != changelogsBefore {
			t.Fatalf("changelog leaked rows: got %d want %d", got, changelogsBefore)
		}
		if got := countQuery(t, s, `SELECT count(*) FROM app_idempotency WHERE idempotency_key = 'rb-merge-exec'`); got != 0 {
			t.Fatalf("app_idempotency leaked row after rollback")
		}
	})
}

func TestReorderCategoriesAtomicBatchAndConflictRollback(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Swap sort_order of cat_housing (1) and cat_food (2).
	reordered, err := a.ReorderCategories(ctx, app.CategoryReorderRequest{
		IdempotencyKey: "reorder-swap-1",
		Reason:         "把餐饮放首位",
		Items: []app.CategoryReorderItem{
			{CategoryID: "cat_food", ExpectedRevision: 1, SortOrder: 1},
			{CategoryID: "cat_housing", ExpectedRevision: 1, SortOrder: 2},
		},
	})
	if err != nil {
		t.Fatalf("ReorderCategories failed: %v", err)
	}
	if len(reordered) != 2 || reordered[0].Revision != 2 || reordered[0].Category.SortOrder != 1 || reordered[1].Revision != 2 || reordered[1].Category.SortOrder != 2 {
		t.Fatalf("unexpected reorder results: %+v", reordered)
	}
	if reordered[1].PrevEventHash != reordered[0].EventHash {
		t.Fatalf("reorder hash chain link broken: prev=%q want=%q", reordered[1].PrevEventHash, reordered[0].EventHash)
	}

	// Verify ListCategories now returns cat_food first, cat_housing second.
	list, err := a.ListCategories(ctx, app.ListCategoriesQuery{Kind: "expense"})
	if err != nil {
		t.Fatalf("ListCategories: %v", err)
	}
	if list.Items[0].CategoryID != "cat_food" || list.Items[1].CategoryID != "cat_housing" {
		t.Fatalf("reorder not reflected in list: [0]=%s [1]=%s", list.Items[0].CategoryID, list.Items[1].CategoryID)
	}

	// Idempotent replay returns same results without extra audits.
	auditsBefore := countQuery(t, s, `SELECT count(*) FROM audit_events`)
	replay, err := a.ReorderCategories(ctx, app.CategoryReorderRequest{
		IdempotencyKey: "reorder-swap-1",
		Reason:         "把餐饮放首位",
		Items: []app.CategoryReorderItem{
			{CategoryID: "cat_food", ExpectedRevision: 1, SortOrder: 1},
			{CategoryID: "cat_housing", ExpectedRevision: 1, SortOrder: 2},
		},
	})
	if err != nil || len(replay) != 2 || !replay[0].IdempotentReplay || !replay[1].IdempotentReplay {
		t.Fatalf("reorder replay mismatch: %+v err=%v", replay, err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != auditsBefore {
		t.Fatalf("reorder replay created extra audits: got %d want %d", got, auditsBefore)
	}

	// Conflict on 2nd item MUST roll back 1st item cleanly.
	_, err = a.ReorderCategories(ctx, app.CategoryReorderRequest{
		IdempotencyKey: "reorder-conflict-rb",
		Items: []app.CategoryReorderItem{
			{CategoryID: "cat_transport", ExpectedRevision: 1, SortOrder: 99},
			{CategoryID: "cat_food", ExpectedRevision: 1, SortOrder: 100}, // stale: cat_food is now rev 2
		},
	})
	if !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("expected ErrRevisionConflict, got %v", err)
	}
	transport, err := a.GetCategory(ctx, "cat_transport")
	if err != nil {
		t.Fatalf("GetCategory transport: %v", err)
	}
	if transport.SortOrder != 3 || transport.Revision != 1 {
		t.Fatalf("first item was not rolled back on batch conflict: %+v", transport)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != auditsBefore {
		t.Fatalf("batch conflict leaked audit rows: got %d want %d", got, auditsBefore)
	}
}

func TestCategoryAnalyticsPureInt64CoverageAndMerchants(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Empty ledger: TotalConfirmedMinor=0, CategorizedRatio=nil, Top3Share=nil, all months uncovered (TotalMinor=nil).
	empty, err := a.CategoryAnalytics(ctx, app.CategoryAnalyticsQuery{Months: 6})
	if err != nil {
		t.Fatalf("empty CategoryAnalytics failed: %v", err)
	}
	if empty.TotalConfirmedMinor != 0 || empty.CategorizedRatio != nil || empty.Top3Share != nil || len(empty.MonthlySeries) != 6 {
		t.Fatalf("unexpected empty analytics: %+v", empty)
	}
	for _, mb := range empty.MonthlySeries {
		if mb.Covered || mb.TotalMinor != nil {
			t.Fatalf("empty month %s should be uncovered with nil TotalMinor: %+v", mb.Month, mb)
		}
	}

	// Seed a CSV source covering 2026-09-01..2026-11-30 so:
	//  - 2026-06, 2026-07, 2026-08 are UNCOVERED (Covered=false, TotalMinor=nil)
	//  - 2026-09 is COVERED with 0 spend (Covered=true, TotalMinor=0)
	//  - 2026-10 & 2026-11 are COVERED with observed spend
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_sources(source_id, name, source_type, last_success_at, coverage_start, coverage_end, status)
			VALUES('src_cmb_test', '招行账单', 'csv', '2026-11-24T10:00:00+08:00', '2026-09-01', '2026-11-30', 'active')`)
		return err
	}); err != nil {
		t.Fatalf("seed source: %v", err)
	}

	recordAndConfirm := func(key, date string, minor int64, catID *string, merchant string, isRefund bool) string {
		t.Helper()
		rec, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: key,
			OccurredAt:     date,
			AmountMinor:    minor,
			IsRefund:       isRefund,
			CategoryID:     catID,
			MerchantName:   strp(merchant),
		})
		if err != nil {
			t.Fatalf("record %s: %v", key, err)
		}
		if _, err := a.ConfirmEntries(ctx, []string{rec.EntryID}, app.WriteRequest{IdempotencyKey: key + "-conf"}); err != nil {
			t.Fatalf("confirm %s: %v", key, err)
		}
		return rec.EntryID
	}

	// Current month (2026-11):
	//  - cat_housing: 380000 (自如)
	//  - cat_food: 12000 (盒马鲜生) + 8000 (星巴克) + 6000 (盒马鲜生) - 2000 (星巴克 refund) = 24000, 4 entries, avg=6000, max=12000
	//  - uncategorized: 6000 (路边摊)
	//  Total confirmed = 380000 + 24000 + 6000 = 410000 (6 entries)
	recordAndConfirm("ana-nov-1", "2026-11-02", 380000, strp("cat_housing"), "自如", false)
	recordAndConfirm("ana-nov-2", "2026-11-05", 12000, strp("cat_food"), "盒马鲜生", false)
	recordAndConfirm("ana-nov-3", "2026-11-08", 8000, strp("cat_food"), "星巴克", false)
	recordAndConfirm("ana-nov-4", "2026-11-12", 6000, strp("cat_food"), "盒马鲜生", false)
	recordAndConfirm("ana-nov-5", "2026-11-13", 2000, strp("cat_food"), "星巴克", true)
	recordAndConfirm("ana-nov-6", "2026-11-18", 6000, nil, "路边摊", false)

	// Pending entry in 2026-11 (MUST NOT enter confirmed totals!).
	if _, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "ana-nov-pending",
		OccurredAt:     "2026-11-20",
		AmountMinor:    77700,
		CategoryID:     strp("cat_shopping"),
		MerchantName:   strp("待确认购物"),
	}); err != nil {
		t.Fatalf("record pending: %v", err)
	}

	// Voided entry in 2026-11 (MUST be completely excluded!).
	voidRec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "ana-nov-void",
		OccurredAt:     "2026-11-21",
		AmountMinor:    55500,
		CategoryID:     strp("cat_food"),
		MerchantName:   strp("已作废餐饮"),
	})
	if err != nil {
		t.Fatalf("record void: %v", err)
	}
	if _, err := a.VoidEntry(ctx, voidRec.EntryID, app.WriteRequest{IdempotencyKey: "ana-nov-void-exec", ExpectedRevision: 1}); err != nil {
		t.Fatalf("void: %v", err)
	}

	// Previous month (2026-10) matching span 2026-10-01..2026-10-24:
	//  - cat_housing: 380000
	//  - cat_food: 20000
	recordAndConfirm("ana-oct-1", "2026-10-02", 380000, strp("cat_housing"), "自如", false)
	recordAndConfirm("ana-oct-2", "2026-10-10", 20000, strp("cat_food"), "盒马鲜生", false)

	// Income entry in 2026-11 (MUST NOT enter expense analytics; SHOULD appear in direction=income).
	if _, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "ana-cat-salary",
		CategoryID:     "cat_salary",
		Name:           "工资",
		Kind:           "income",
	}); err != nil {
		t.Fatalf("create income cat: %v", err)
	}
	recordAndConfirm("ana-nov-inc", "2026-11-05", 2400000, strp("cat_salary"), "月薪发放", false)

	res, err := a.CategoryAnalytics(ctx, app.CategoryAnalyticsQuery{
		From:      "2026-11-01",
		To:        "2026-11-24",
		Direction: "expense",
		Months:    6,
	})
	if err != nil {
		t.Fatalf("CategoryAnalytics failed: %v", err)
	}

	if res.TotalConfirmedMinor != 410000 || res.ConfirmedCount != 6 {
		t.Fatalf("confirmed totals mismatch: total=%d count=%d", res.TotalConfirmedMinor, res.ConfirmedCount)
	}
	if res.PendingCount != 1 || res.PendingMinor != 77700 {
		t.Fatalf("pending totals mismatch: count=%d minor=%d", res.PendingCount, res.PendingMinor)
	}
	if res.UncategorizedMinor != 6000 || res.UncategorizedCount != 1 {
		t.Fatalf("uncategorized mismatch: minor=%d count=%d", res.UncategorizedMinor, res.UncategorizedCount)
	}
	wantCatRatio := float64(410000-6000) / float64(410000)
	if res.CategorizedRatio == nil || !almostEqual(*res.CategorizedRatio, wantCatRatio, 1e-9) {
		t.Fatalf("categorized_ratio mismatch: got=%v want=%f", res.CategorizedRatio, wantCatRatio)
	}
	if res.ActiveCategoryCount != 2 {
		t.Fatalf("active_category_count = %d, want 2 (cat_housing + cat_food)", res.ActiveCategoryCount)
	}
	if res.Top3Share == nil || !almostEqual(*res.Top3Share, 1.0, 1e-9) {
		t.Fatalf("top3_share mismatch: %v", res.Top3Share)
	}

	if len(res.Categories) != 3 {
		t.Fatalf("categories len = %d, want 3", len(res.Categories))
	}
	// Sorted descending: cat_housing (380000) > cat_food (24000) > uncategorized (6000).
	if res.Categories[0].CategoryID != "cat_housing" || res.Categories[1].CategoryID != "cat_food" || res.Categories[2].CategoryID != app.UncategorizedCategoryID {
		t.Fatalf("category ordering wrong: %+v", res.Categories)
	}

	food := res.Categories[1]
	if food.AmountMinor != 24000 || food.EntryCount != 4 || food.AvgMinor == nil || *food.AvgMinor != 6000 || food.MaxMinor == nil || *food.MaxMinor != 12000 {
		t.Fatalf("cat_food stats mismatch: %+v", food)
	}
	if food.PrevMinor == nil || *food.PrevMinor != 20000 || food.DeltaMinor == nil || *food.DeltaMinor != 4000 || food.DeltaRatio == nil || !almostEqual(*food.DeltaRatio, 0.2, 1e-9) {
		t.Fatalf("cat_food MoM delta mismatch: %+v", food)
	}
	if len(food.TopMerchants) != 2 || food.TopMerchants[0].MerchantName != "盒马鲜生" || food.TopMerchants[0].AmountMinor != 18000 || food.TopMerchants[1].MerchantName != "星巴克" || food.TopMerchants[1].AmountMinor != 6000 {
		t.Fatalf("cat_food top merchants mismatch: %+v", food.TopMerchants)
	}

	// Verify 6-month MonthlySeries: 2026-06..08 uncovered (nil!), 2026-09 covered 0, 2026-10 400000, 2026-11 410000.
	if len(res.MonthlySeries) != 6 {
		t.Fatalf("monthly series len = %d, want 6", len(res.MonthlySeries))
	}
	for _, idx := range []int{0, 1, 2} {
		b := res.MonthlySeries[idx]
		if b.Covered || b.TotalMinor != nil {
			t.Fatalf("month %s must be uncovered with TotalMinor=nil (not fake 0): %+v", b.Month, b)
		}
	}
	sep := res.MonthlySeries[3]
	if sep.Month != "2026-09" || !sep.Covered || sep.TotalMinor == nil || *sep.TotalMinor != 0 {
		t.Fatalf("2026-09 covered zero month mismatch: %+v", sep)
	}
	oct := res.MonthlySeries[4]
	if oct.Month != "2026-10" || !oct.Covered || oct.TotalMinor == nil || *oct.TotalMinor != 400000 || oct.ByCategory["cat_housing"] != 380000 || oct.ByCategory["cat_food"] != 20000 {
		t.Fatalf("2026-10 bucket mismatch: %+v", oct)
	}
	nov := res.MonthlySeries[5]
	if nov.Month != "2026-11" || !nov.Covered || nov.TotalMinor == nil || *nov.TotalMinor != 410000 || nov.ByCategory[app.UncategorizedCategoryID] != 6000 {
		t.Fatalf("2026-11 bucket mismatch: %+v", nov)
	}

	// Income analytics isolates only income entries.
	incRes, err := a.CategoryAnalytics(ctx, app.CategoryAnalyticsQuery{
		From:      "2026-11-01",
		To:        "2026-11-24",
		Direction: "income",
		Months:    3,
	})
	if err != nil {
		t.Fatalf("income analytics failed: %v", err)
	}
	if incRes.TotalConfirmedMinor != 2400000 || incRes.ConfirmedCount != 1 || len(incRes.Categories) != 1 || incRes.Categories[0].CategoryID != "cat_salary" {
		t.Fatalf("income analytics mismatch: %+v", incRes)
	}
}

func TestVerifyAuditChainAcrossMixedEntryCategoryAndMergeEvents(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	// 1. Create custom category.
	cat, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "mix-cat-create",
		Name:           "茶歇",
	})
	if err != nil {
		t.Fatalf("create category: %v", err)
	}
	// 2. Rename custom category.
	upd, err := a.UpdateCategory(ctx, cat.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "mix-cat-update",
		ExpectedRevision: 1,
		Name:             "下午茶",
	})
	if err != nil {
		t.Fatalf("update category: %v", err)
	}
	// 3. Record & confirm an entry in custom category.
	rec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "mix-entry-rec",
		AmountMinor:    4500,
		CategoryID:     strp(cat.CategoryID),
		MerchantName:   strp("喜茶"),
	})
	if err != nil {
		t.Fatalf("record entry: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{rec.EntryID}, app.WriteRequest{
		IdempotencyKey: "mix-entry-confirm",
	}); err != nil {
		t.Fatalf("confirm entry: %v", err)
	}
	// 4. Merge custom category into cat_food (produces entry.edit + category.merge).
	merged, err := a.MergeCategory(ctx, cat.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "mix-cat-merge",
		ExpectedRevision: upd.Revision,
		TargetCategoryID: "cat_food",
	})
	if err != nil {
		t.Fatalf("merge category: %v", err)
	}
	// 5. Restore merged category, reorder, then archive again.
	restored, err := a.RestoreCategory(ctx, cat.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "mix-cat-restore",
		ExpectedRevision: merged.Revision,
	})
	if err != nil {
		t.Fatalf("restore category: %v", err)
	}
	reordered, err := a.ReorderCategories(ctx, app.CategoryReorderRequest{
		IdempotencyKey: "mix-cat-reorder",
		Items: []app.CategoryReorderItem{
			{CategoryID: cat.CategoryID, ExpectedRevision: restored.Revision, SortOrder: 20},
			{CategoryID: "cat_food", ExpectedRevision: 1, SortOrder: 1},
		},
	})
	if err != nil {
		t.Fatalf("reorder: %v", err)
	}
	if _, err := a.ArchiveCategory(ctx, cat.CategoryID, app.CategoryWriteRequest{
		IdempotencyKey:   "mix-cat-archive",
		ExpectedRevision: reordered[0].Revision,
	}); err != nil {
		t.Fatalf("archive: %v", err)
	}

	// Expect 10 chained events:
	// create(1) + update(1) + entry.record(1) + entry.confirm(1) + merge.entry.edit(1) + category.merge(1) + restore(1) + reorder(2) + archive(1) = 10.
	report, err := a.VerifyAuditChain(ctx)
	if err != nil || !report.Valid || report.Count != 10 {
		t.Fatalf("VerifyAuditChain failed on mixed events: report=%+v err=%v", report, err)
	}
}

// legacyCategoryTotals are the three correlated subqueries per category that
// schema v7 replaced, verbatim; they are the oracle for the GROUP BY rewrite.
const legacyCategoryTotals = `
	COALESCE((SELECT COUNT(*) FROM ledger_entries e WHERE e.category_id = c.category_id AND e.status != 'voided'), 0),
	COALESCE((SELECT COUNT(*) FROM ledger_entries e WHERE e.category_id = c.category_id AND e.status = 'confirmed'), 0),
	COALESCE((SELECT SUM(CASE WHEN e.direction = 'refund' THEN -e.amount_minor ELSE e.amount_minor END) FROM ledger_entries e WHERE e.category_id = c.category_id AND e.status = 'confirmed'), 0)`

// legacyListCategoriesSQL is the pre-v7 ListCategories statement for where.
func legacyListCategoriesSQL(where string) string {
	return `SELECT c.category_id, c.name, c.kind, c.is_system, c.sort_order, c.status,
		COALESCE((SELECT MAX(ch.revision) FROM changelog ch WHERE ch.entity_type = 'category' AND ch.entity_id = c.category_id), 1),` + legacyCategoryTotals + `
		FROM category c` + where + ` ORDER BY c.kind ASC, c.sort_order ASC, c.name ASC`
}

func legacyCategoryRows(t *testing.T, s *store.Store, query string, args ...any) []app.CategorySnapshot {
	t.Helper()
	out := []app.CategorySnapshot{}
	err := s.WithReadTx(context.Background(), func(tx *sql.Tx) error {
		rows, err := tx.Query(query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c app.CategorySnapshot
			var isSystem int
			if err := rows.Scan(&c.CategoryID, &c.Name, &c.Kind, &isSystem, &c.SortOrder, &c.Status, &c.Revision, &c.EntryCount, &c.ConfirmedEntryCount, &c.ConfirmedTotalMinor); err != nil {
				return err
			}
			c.IsSystem = isSystem != 0
			out = append(out, c)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// seedCategoryLedger writes entries straight into the ledger so aggregates
// cover every status and direction, NULL categories and negative totals.
func seedCategoryLedger(t *testing.T, s *store.Store, categories []string) {
	t.Helper()
	// Periods 11, 6 and len(categories)+1 = 7 are co-prime, so every category
	// sees every status and direction. Unequal status counts keep each status
	// filter observable; cat_other holds refunds only.
	statuses := []string{"confirmed", "pending", "voided", "confirmed", "excluded", "voided", "confirmed", "pending", "voided", "confirmed", "excluded"}
	directions := []string{"expense", "refund", "income", "transfer", "expense", "refund"}
	err := s.WithTx(context.Background(), func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO source(source_id,name,source_type,status) VALUES('src_cat_eq','fixture','csv','active');
			INSERT INTO account(account_id,name,account_type,currency,status,source_id) VALUES('acct_cat_eq','分类夹具','bank','CNY','active','src_cat_eq')`); err != nil {
			return err
		}
		for i := range 420 {
			id := fmt.Sprintf("led_cateq_%03d", i)
			status := statuses[i%len(statuses)]
			var category, pending, confirmed, excluded, voided any
			direction := directions[i%len(directions)]
			if c := i % (len(categories) + 1); c < len(categories) {
				category = categories[c]
				if category == "cat_other" {
					direction = "refund"
				}
			}
			switch status {
			case "pending":
				pending = "missing_evidence"
			case "confirmed":
				confirmed = "2026-11-20T10:00:00+08:00"
			case "excluded":
				excluded = "duplicate"
			case "voided":
				voided = "2026-11-21T10:00:00+08:00"
			}
			if _, err := tx.Exec(`INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,raw_label,imported_at,raw_row) VALUES(?,'src_cat_eq',?,?,NULL,'2026-11-20T00:00:00Z','[]')`, "lin_"+id, "h_"+id, id); err != nil {
				return err
			}
			if _, err := tx.Exec(`INSERT INTO ledger_entries(entry_id,occurred_at,business_date,amount_minor,currency,direction,account_id,category_id,merchant_name,note,status,pending_reason,confirmed_at,excluded_reason,dedupe_key,import_batch_id,lineage_id,external_ref,source_id,match_fingerprint,occurred_at_epoch_ms)
				VALUES(?,'2026-11-20T10:00:00+08:00','2026-11-20',?,'CNY',?,'acct_cat_eq',?,NULL,NULL,?,?,?,?,?,NULL,?,NULL,'src_cat_eq',?,?)`,
				id, int64(100+i*37%1000), direction, category, status, pending, confirmed, excluded, "k_"+id, "lin_"+id, "fp_"+id, 1763604000000+int64(i)); err != nil {
				return err
			}
			if _, err := tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id,revision,source_refs,voided_at) VALUES(?,1,'["src_cat_eq"]',?)`, id, voided); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestCategoryAggregatesMatchLegacyCorrelatedSubqueries(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()
	income, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "eq-income", Name: "等价收入", Kind: "income"})
	if err != nil {
		t.Fatal(err)
	}
	transfer, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "eq-transfer", Name: "等价转账", Kind: "transfer"})
	if err != nil {
		t.Fatal(err)
	}
	archived, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "eq-archived", Name: "等价归档"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.UpdateCategory(ctx, income.CategoryID, app.CategoryWriteRequest{IdempotencyKey: "eq-rename", ExpectedRevision: 1, Name: "等价收入二"}); err != nil {
		t.Fatal(err)
	}
	if _, err = a.ArchiveCategory(ctx, archived.CategoryID, app.CategoryWriteRequest{IdempotencyKey: "eq-archive", ExpectedRevision: 1, Reason: "等价校验"}); err != nil {
		t.Fatal(err)
	}
	if _, err = a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "eq-empty", Name: "等价空分类"}); err != nil {
		t.Fatal(err)
	}
	// cat_cloud stays empty; the rest share 420 entries with a NULL slot.
	seedCategoryLedger(t, s, []string{"cat_food", "cat_housing", income.CategoryID, transfer.CategoryID, archived.CategoryID, "cat_other"})

	listed := 0
	for _, kind := range []string{"", "all", "expense", "income", "transfer"} {
		for _, includeArchived := range []bool{false, true} {
			got, err := a.ListCategories(ctx, app.ListCategoriesQuery{Kind: kind, IncludeArchived: includeArchived})
			if err != nil {
				t.Fatal(err)
			}
			var conds []string
			var args []any
			if kind != "" && kind != "all" {
				conds = append(conds, "c.kind = ?")
				args = append(args, kind)
			}
			if !includeArchived {
				conds = append(conds, "c.status = 'active'")
			}
			where := ""
			if len(conds) > 0 {
				where = " WHERE " + strings.Join(conds, " AND ")
			}
			want := legacyCategoryRows(t, s, legacyListCategoriesSQL(where), args...)
			if !reflect.DeepEqual(got.Items, want) || got.Total != len(want) {
				t.Fatalf("kind=%q archived=%v:\n got %+v\nwant %+v", kind, includeArchived, got.Items, want)
			}
			listed++
		}
	}

	all := legacyCategoryRows(t, s, `SELECT c.category_id, c.name, c.kind, c.is_system, c.sort_order, c.status,
		(SELECT COALESCE(MAX(revision), 1) FROM changelog WHERE entity_type = 'category' AND entity_id = c.category_id),`+legacyCategoryTotals+`
		FROM category c ORDER BY c.category_id`)
	negative, empty := 0, 0
	for _, want := range all {
		got, err := a.GetCategory(ctx, want.CategoryID)
		if err != nil || got != want {
			t.Fatalf("GetCategory(%s) = %+v, %v; want %+v", want.CategoryID, got, err, want)
		}
		if want.ConfirmedTotalMinor < 0 {
			negative++
		}
		if want.EntryCount == 0 {
			empty++
		}
	}
	if negative == 0 || empty == 0 {
		t.Fatalf("fixture lacks negative (%d) or empty (%d) categories", negative, empty)
	}
	if _, err := a.GetCategory(ctx, "cat_missing"); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("missing category err = %v", err)
	}
	t.Logf("CATEGORY_GROUPBY_IDENTICAL list_variants=%d snapshots=%d negative_totals=%d empty=%d entries=420", listed, len(all), negative, empty)
}

func TestCategoryAggregateQueryPlansUseIdxLedgerCategory(t *testing.T) {
	_, s := openTestApp(t)
	explain := func(q string, args ...any) []string {
		var plan []string
		err := s.WithReadTx(context.Background(), func(tx *sql.Tx) error {
			rows, err := tx.Query("EXPLAIN QUERY PLAN "+q, args...)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var id, parent, unused int
				var detail string
				if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
					return err
				}
				plan = append(plan, detail)
			}
			return rows.Err()
		})
		if err != nil {
			t.Fatal(err)
		}
		return plan
	}
	check := func(name string, plan []string, want string) {
		t.Helper()
		joined := strings.Join(plan, " | ")
		if !strings.Contains(joined, want) || strings.Contains(joined, "TEMP B-TREE FOR GROUP BY") || strings.Contains(joined, "SCAN ledger_entries") {
			t.Fatalf("%s plan = %s, want %q and no ledger scan or GROUP BY sort", name, joined, want)
		}
		t.Logf("PLAN %s: %s", name, joined)
	}
	for _, v := range []struct {
		kind            string
		includeArchived bool
	}{{"", false}, {"all", true}, {"income", false}} {
		q, args := app.ListCategoriesSQLForTest(v.kind, v.includeArchived)
		check(fmt.Sprintf("ListCategories(kind=%q,archived=%v)", v.kind, v.includeArchived), explain(q, args...), "SEARCH ledger_entries USING INDEX idx_ledger_category (category_id>?)")
	}
	check("category snapshot", explain(app.CategorySnapshotSQLForTest, "cat_food", "cat_food"), "SEARCH ledger_entries USING INDEX idx_ledger_category (category_id=?)")

	// Without the v7/v22 indexes the replaced statement rescans the ledger once per
	// category (the O(categories x entries) shape); the rewrite scans it once.
	if err := s.WithTx(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`
			DROP INDEX IF EXISTS idx_ledger_category;
			DROP INDEX IF EXISTS idx_ledger_cat_status_date;
			DROP INDEX IF EXISTS idx_ledger_status_date_amt;
			DROP INDEX IF EXISTS idx_ledger_status_occurred;
			DROP INDEX IF EXISTS idx_ledger_occurred_amt;
			DROP INDEX IF EXISTS idx_ledger_amt_status;
			DROP INDEX IF EXISTS idx_ledger_dir_status_date;
			DROP INDEX IF EXISTS idx_ledger_date_status_dir_amt`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	legacy := strings.Join(explain(legacyListCategoriesSQL(" WHERE c.status = 'active'")), " | ")
	// Subquery 1 is the changelog revision; 2 rescans the whole ledger.
	if !strings.Contains(legacy, "CORRELATED SCALAR SUBQUERY 2 | SCAN e |") {
		t.Fatalf("legacy plan without index = %s, want a per-category ledger scan", legacy)
	}
	q, args := app.ListCategoriesSQLForTest("", false)
	t.Logf("PLAN v6 legacy ListCategories: %s", legacy)
	t.Logf("PLAN v6 index set, rewritten ListCategories: %s", strings.Join(explain(q, args...), " | "))
}
