package app_test

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"

	"yunshu/internal/app"
)

func int64p(v int64) *int64 { return &v }
func intp(v int) *int       { return &v }

// 1. 订阅：新增（含未知价格为 null 不变 0）、编辑、暂停（C03 suspected_stopped）、退订（记录仍在，不物理删除）。
func TestSubscriptionLifecycleAndPreserveAfterCancel(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Create an account first so subscription can bind to a real active account.
	acct, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "sub-test-acct-1",
		Name:           "招商银行借记卡",
		AccountType:    "bank",
		Institution:    strp("招商银行"),
		Currency:       "CNY",
		Last4:          strp("4321"),
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}

	// Create subscription with unknown price_minor (nil must stay NULL, never 0).
	created, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey:  "sub-create-001",
		AccountID:       strp(acct.AccountID),
		MerchantName:    "B站大会员",
		PlanName:        strp("连续包月"),
		PriceMinor:      nil,
		BillingPeriod:   "monthly",
		NextRenewalAt:   strp("2026-12-24"),
		LifecycleStatus: "active",
	})
	if err != nil {
		t.Fatalf("CreateSubscription: %v", err)
	}
	if created.Revision != 1 || created.LifecycleStatus != "active" || created.IdempotentReplay {
		t.Fatalf("unexpected create result: %+v", created)
	}
	if created.Subscription.PriceMinor != nil {
		t.Fatalf("unknown price_minor must stay nil, got %v", *created.Subscription.PriceMinor)
	}
	// Verify SQLite column is literally NULL (not 0).
	var isNull bool
	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT price_minor IS NULL FROM subscriptions WHERE subscription_id = ?`, created.SubscriptionID).Scan(&isNull)
	}); err != nil || !isNull {
		t.Fatalf("price_minor in DB not NULL: isNull=%v err=%v", isNull, err)
	}

	// Edit subscription: set price_minor=2500 and plan_name.
	edited, err := a.EditSubscription(ctx, created.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "sub-edit-001",
		ExpectedRevision: 1,
		PlanName:         strp("连续包月 · 年度优惠"),
		PriceMinor:       int64p(2500),
		Reason:           "核对账单补录价格",
	})
	if err != nil {
		t.Fatalf("EditSubscription: %v", err)
	}
	if edited.Revision != 2 || edited.Subscription.PriceMinor == nil || *edited.Subscription.PriceMinor != 2500 {
		t.Fatalf("unexpected edit result: %+v", edited)
	}
	if edited.BeforeHash == "" || edited.AfterHash == "" || edited.BeforeHash == edited.AfterHash {
		t.Fatalf("missing before/after hashes: %+v", edited)
	}

	// Pause subscription -> transitions to suspected_stopped (obeys C03; row remains).
	paused, err := a.PauseSubscription(ctx, created.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "sub-pause-001",
		ExpectedRevision: 2,
		Reason:           "暂时停用一个月",
	})
	if err != nil {
		t.Fatalf("PauseSubscription: %v", err)
	}
	if paused.Revision != 3 || paused.LifecycleStatus != "suspected_stopped" || paused.Subscription.NextRenewalAt != nil {
		t.Fatalf("unexpected pause result: %+v", paused)
	}

	// Cancel subscription (pending end first -> then ended).
	cancelling, err := a.CancelSubscription(ctx, created.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "sub-cancel-pending-001",
		ExpectedRevision: 3,
		PendingEnd:       true,
		NextRenewalAt:    strp("2026-12-31"),
		Reason:           "已关闭自动续费，本周期仍可用",
	})
	if err != nil {
		t.Fatalf("CancelSubscription pending_end: %v", err)
	}
	if cancelling.Revision != 4 || cancelling.LifecycleStatus != "cancelled_pending_end" {
		t.Fatalf("unexpected pending cancel: %+v", cancelling)
	}

	cancelled, err := a.CancelSubscription(ctx, created.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "sub-cancel-final-001",
		ExpectedRevision: 4,
		Reason:           "退订已生效",
	})
	if err != nil {
		t.Fatalf("CancelSubscription final: %v", err)
	}
	if cancelled.Revision != 5 || cancelled.LifecycleStatus != "ended" || cancelled.Subscription.NextRenewalAt != nil {
		t.Fatalf("unexpected final cancel: %+v", cancelled)
	}

	// Record MUST STILL EXIST in subscriptions table after cancellation (status change, not delete).
	if got := countQuery(t, s, `SELECT count(*) FROM subscriptions WHERE subscription_id = ? AND lifecycle_status = 'ended'`, created.SubscriptionID); got != 1 {
		t.Fatalf("cancelled subscription missing from DB: count=%d", got)
	}
	fetched, err := a.GetSubscription(ctx, created.SubscriptionID)
	if err != nil || fetched.LifecycleStatus != "ended" || fetched.Revision != 5 {
		t.Fatalf("GetSubscription after cancel: %+v err=%v", fetched, err)
	}

	// Ended subscription rejects further edits or duplicate cancellation.
	if _, err := a.EditSubscription(ctx, created.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "sub-edit-after-end",
		ExpectedRevision: 5,
		PriceMinor:       int64p(3000),
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument editing ended sub, got %v", err)
	}
	if _, err := a.CancelSubscription(ctx, created.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "sub-cancel-twice",
		ExpectedRevision: 5,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument cancelling ended sub, got %v", err)
	}

	// Reject non-C03 status 'paused' on EditSubscription.
	sub2, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey: "sub-create-c03-check",
		MerchantName:   "Netflix",
		BillingPeriod:  "monthly",
	})
	if err != nil {
		t.Fatalf("sub2: %v", err)
	}
	if _, err := a.EditSubscription(ctx, sub2.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "sub-c03-invalid-status",
		ExpectedRevision: 1,
		LifecycleStatus:  "paused",
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("C03 violation: expected invalid argument for lifecycle_status=paused, got %v", err)
	}
}

// 2. 目标：新增（含未知金额 null）、编辑、归档（保留记录且释放 active priority_rank）。
func TestGoalLifecyclePrioritySlotAndArchive(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Reject funds_needed_by > target_date without funds_needed_reason.
	if _, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey: "goal-bad-window",
		Name:           "日期倒挂目标",
		TargetDate:     "2027-01-01",
		FundsNeededBy:  "2027-02-01",
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument for funds_needed_by > target_date without reason, got %v", err)
	}

	g1, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "goal-create-001",
		Name:              "应急备用金",
		TargetDate:        "2027-06-01",
		FundsNeededBy:     "2027-05-01",
		TargetAmountMinor: nil, // unknown amount stays NULL
		PriorityRank:      intp(1),
	})
	if err != nil {
		t.Fatalf("CreateGoal g1: %v", err)
	}
	if g1.Revision != 1 || g1.Status != "active" || g1.Goal.TargetAmountMinor != nil || g1.Goal.PriorityRank != 1 {
		t.Fatalf("unexpected g1: %+v", g1)
	}

	// Active priority collision is rejected with YUNSHU_DUPLICATE.
	if _, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey: "goal-dup-priority",
		Name:           "冲突优先级目标",
		TargetDate:     "2027-08-01",
		PriorityRank:   intp(1),
	}); app.ErrorCode(err) != app.CodeDuplicate {
		t.Fatalf("expected YUNSHU_DUPLICATE for priority_rank collision, got %v", err)
	}

	// Edit goal: fill target_amount_minor and rename.
	g1Edited, err := a.EditGoal(ctx, g1.GoalID, app.GoalWriteRequest{
		IdempotencyKey:    "goal-edit-001",
		ExpectedRevision:  1,
		Name:              "6 个月应急备用金",
		TargetAmountMinor: int64p(12000000),
		Reason:            "按最新月支出核定目标金额",
	})
	if err != nil {
		t.Fatalf("EditGoal: %v", err)
	}
	if g1Edited.Revision != 2 || g1Edited.Goal.TargetAmountMinor == nil || *g1Edited.Goal.TargetAmountMinor != 12000000 {
		t.Fatalf("unexpected g1Edited: %+v", g1Edited)
	}

	// Archive goal -> default status='cancelled', record preserved, priority_rank=1 freed!
	archived, err := a.ArchiveGoal(ctx, g1.GoalID, app.GoalWriteRequest{
		IdempotencyKey:   "goal-archive-001",
		ExpectedRevision: 2,
		Reason:           "计划调整归档",
	})
	if err != nil {
		t.Fatalf("ArchiveGoal: %v", err)
	}
	if archived.Revision != 3 || archived.Status != "cancelled" {
		t.Fatalf("unexpected archived goal: %+v", archived)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM goals WHERE goal_id = ? AND status = 'cancelled'`, g1.GoalID); got != 1 {
		t.Fatalf("archived goal missing in DB: count=%d", got)
	}

	// New active goal can now reuse priority_rank=1!
	g2, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey: "goal-reuse-rank-1",
		Name:           "新首优目标",
		TargetDate:     "2028-01-01",
		PriorityRank:   intp(1),
	})
	if err != nil || g2.Goal.PriorityRank != 1 {
		t.Fatalf("expected priority_rank=1 reusable after archive: %+v err=%v", g2, err)
	}
}

// 3. 事业：新增 / 编辑 / 归档 / 挂载 / 取消挂载 + share_bp 跨事业之和 <= 100% (10000 bp) 校验。
func TestVentureLifecycleLinkUnlinkAndShareBpCap(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	v1, err := a.CreateVenture(ctx, app.VentureWriteRequest{
		IdempotencyKey:     "vn-create-1",
		Name:               "视频创作",
		Kind:               "content",
		StartedOn:          "2026-06-01",
		RevenueTargetMinor: int64p(500000),
		Notes:              strp("B站数码频道"),
	})
	if err != nil {
		t.Fatalf("CreateVenture v1: %v", err)
	}
	v2, err := a.CreateVenture(ctx, app.VentureWriteRequest{
		IdempotencyKey: "vn-create-2",
		Name:           "技术专栏",
		Kind:           "content",
		StartedOn:      "2026-07-01",
	})
	if err != nil {
		t.Fatalf("CreateVenture v2: %v", err)
	}

	// Edit v1 (rev 1 -> 2).
	v1Edit, err := a.EditVenture(ctx, v1.VentureID, app.VentureWriteRequest{
		IdempotencyKey:   "vn-edit-1",
		ExpectedRevision: 1,
		Name:             "视频创作与测评",
		Reason:           "扩充栏目方向",
	})
	if err != nil || v1Edit.Revision != 2 || v1Edit.Venture.Name != "视频创作与测评" {
		t.Fatalf("EditVenture: %+v err=%v", v1Edit, err)
	}

	// Missing explicit share_bp must be rejected (no silent 100%).
	if _, err := a.LinkVentureSubject(ctx, v1.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "vn-link-no-share",
		ExpectedRevision: 2,
		SubjectKind:      "subscription",
		SubjectID:        "sub_bili",
		Role:             "cost",
		ShareBp:          nil,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument when share_bp omitted, got %v", err)
	}

	// Link sub_bili to v1 at 6000 bp (60%) -> v1 rev 2 -> 3.
	link1, err := a.LinkVentureSubject(ctx, v1.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "vn-link-v1-6000",
		ExpectedRevision: 2,
		SubjectKind:      "subscription",
		SubjectID:        "sub_bili",
		Role:             "cost",
		ShareBp:          intp(6000),
		Note:             strp("60% 用于投稿与参考"),
	})
	if err != nil {
		t.Fatalf("LinkVentureSubject v1: %v", err)
	}
	if link1.Revision != 3 || link1.Link == nil || link1.Link.ShareBp != 6000 || link1.Link.Attribution != "allocated" {
		t.Fatalf("unexpected link1: %+v", link1)
	}

	// Attempt to link same sub_bili to v2 at 5000 bp (6000 + 5000 = 11000 > 10000) -> MUST BE REJECTED!
	auditsBefore := countQuery(t, s, `SELECT count(*) FROM audit_events`)
	_, err = a.LinkVentureSubject(ctx, v2.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "vn-link-v2-exceed",
		ExpectedRevision: 1,
		SubjectKind:      "subscription",
		SubjectID:        "sub_bili",
		Role:             "cost",
		ShareBp:          intp(5000),
	})
	if !errors.Is(err, app.ErrVentureShareExceeded) || app.ErrorCode(err) != app.CodeVentureShareExceeded {
		t.Fatalf("expected YUNSHU_VENTURE_SHARE_EXCEEDED, got %v", err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != auditsBefore {
		t.Fatalf("rejected share_bp breach leaked audit rows: got=%d want=%d", got, auditsBefore)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM venture_link WHERE venture_id = ?`, v2.VentureID); got != 0 {
		t.Fatalf("rejected share_bp breach leaked venture_link rows: %d", got)
	}

	// Exact boundary 4000 bp on v2 (6000 + 4000 = 10000) MUST SUCCEED!
	link2, err := a.LinkVentureSubject(ctx, v2.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "vn-link-v2-4000",
		ExpectedRevision: 1,
		SubjectKind:      "subscription",
		SubjectID:        "sub_bili",
		Role:             "cost",
		ShareBp:          intp(4000),
	})
	if err != nil || link2.Revision != 2 || link2.Link.ShareBp != 4000 {
		t.Fatalf("exact 10000 bp boundary failed: %+v err=%v", link2, err)
	}

	// Updating v1's existing link to 7000 bp (7000 + 4000 = 11000 > 10000) MUST BE REJECTED!
	if _, err := a.LinkVentureSubject(ctx, v1.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "vn-link-v1-bump-exceed",
		ExpectedRevision: 3,
		SubjectKind:      "subscription",
		SubjectID:        "sub_bili",
		Role:             "cost",
		ShareBp:          intp(7000),
	}); !errors.Is(err, app.ErrVentureShareExceeded) {
		t.Fatalf("expected YUNSHU_VENTURE_SHARE_EXCEEDED on link update, got %v", err)
	}

	// Unlink from v2 (rev 2 -> 3) frees 4000 bp budget, then bumping v1 to 8000 bp succeeds!
	unlinked, err := a.UnlinkVentureSubject(ctx, v2.VentureID, "subscription", "sub_bili", app.VentureUnlinkRequest{
		IdempotencyKey:   "vn-unlink-v2",
		ExpectedRevision: 2,
		Reason:           "专栏暂停，释放分摊额度",
	})
	if err != nil || unlinked.Revision != 3 || unlinked.Link != nil {
		t.Fatalf("UnlinkVentureSubject: %+v err=%v", unlinked, err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM venture_link WHERE venture_id = ?`, v2.VentureID); got != 0 {
		t.Fatalf("link still present after unlink: %d", got)
	}
	// v2 itself is STILL present!
	if got := countQuery(t, s, `SELECT count(*) FROM venture WHERE venture_id = ?`, v2.VentureID); got != 1 {
		t.Fatalf("venture deleted on unlink: %d", got)
	}

	v1Bumped, err := a.LinkVentureSubject(ctx, v1.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "vn-link-v1-8000",
		ExpectedRevision: 3,
		SubjectKind:      "subscription",
		SubjectID:        "sub_bili",
		Role:             "cost",
		ShareBp:          intp(8000),
	})
	if err != nil || v1Bumped.Revision != 4 || v1Bumped.Link.ShareBp != 8000 {
		t.Fatalf("bump after unlink failed: %+v err=%v", v1Bumped, err)
	}

	// Archive v2 (status -> ended, ended_on populated, row preserved).
	archived, err := a.ArchiveVenture(ctx, v2.VentureID, app.VentureWriteRequest{
		IdempotencyKey:   "vn-archive-v2",
		ExpectedRevision: 3,
		Reason:           "项目收尾归档",
	})
	if err != nil || archived.Revision != 4 || archived.Status != "ended" || archived.Venture.EndedOn == nil {
		t.Fatalf("ArchiveVenture: %+v err=%v", archived, err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM venture WHERE venture_id = ? AND status = 'ended'`, v2.VentureID); got != 1 {
		t.Fatalf("archived venture missing in DB: %d", got)
	}
}

// 4. 账户：新增 / 编辑 / 停用（状态变 archived + closed_on，双表同步，不删除，且停用后拒绝新记账）。
func TestAccountLifecycleDualSyncAndDisableBlocksEntries(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	created, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "acct-create-001",
		Name:           "中信信用卡",
		AccountType:    "card",
		Institution:    strp("中信银行"),
		Currency:       "CNY",
		Last4:          strp("8899"),
		OpenedOn:       strp("2025-01-10"),
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	if created.Revision != 1 || created.Status != "active" || created.Account.Last4 == nil || *created.Account.Last4 != "8899" {
		t.Fatalf("unexpected account create: %+v", created)
	}
	// Verify dual sync into ledger_accounts so subscriptions/assets/liabilities FKs succeed.
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_accounts WHERE account_id = ? AND status = 'active'`, created.AccountID); got != 1 {
		t.Fatalf("ledger_accounts not synced on create: %d", got)
	}

	// Record a ledger entry against this newly created account to verify FK & currency compatibility.
	if _, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "acct-entry-001",
		AmountMinor:    4500,
		AccountID:      created.AccountID,
		MerchantName:   strp("测试商户"),
	}); err != nil {
		t.Fatalf("RecordEntry on new account failed: %v", err)
	}

	// Attempting to change currency on an account with existing entries must be rejected.
	if _, err := a.EditAccount(ctx, created.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "acct-edit-bad-currency",
		ExpectedRevision: 1,
		Currency:         "USD",
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument changing currency with entries, got %v", err)
	}

	// Edit account name & last4 (rev 1 -> 2).
	edited, err := a.EditAccount(ctx, created.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "acct-edit-001",
		ExpectedRevision: 1,
		Name:             "中信悦卡信用卡",
		Last4:            strp("6677"),
		Reason:           "换卡更新尾号",
	})
	if err != nil || edited.Revision != 2 || edited.Account.Name != "中信悦卡信用卡" || *edited.Account.Last4 != "6677" {
		t.Fatalf("EditAccount: %+v err=%v", edited, err)
	}

	// Disable account (status -> archived, closed_on set, record stays in both tables).
	disabled, err := a.DisableAccount(ctx, created.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "acct-disable-001",
		ExpectedRevision: 2,
		Reason:           "销卡停用",
	})
	if err != nil || disabled.Revision != 3 || disabled.Status != "archived" || disabled.Account.ClosedOn == nil {
		t.Fatalf("DisableAccount: %+v err=%v", disabled, err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM account WHERE account_id = ? AND status = 'archived'`, created.AccountID); got != 1 {
		t.Fatalf("disabled account missing in account table: %d", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_accounts WHERE account_id = ? AND status = 'archived'`, created.AccountID); got != 1 {
		t.Fatalf("disabled account not synced to ledger_accounts: %d", got)
	}

	// Subsequent RecordEntry targeting disabled account is rejected!
	if _, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "acct-entry-after-disable",
		AmountMinor:    1000,
		AccountID:      created.AccountID,
		MerchantName:   strp("停用后记账"),
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument recording entry on disabled account, got %v", err)
	}
}

// 5. 幂等重放只写一次 + 同 key 不同输入报 YUNSHU_IDEMPOTENCY_CONFLICT（覆盖 4 域）。
func TestS3IdempotentReplayWritesOnceAcrossAllFourDomains(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Subscription
	subReq := app.SubscriptionWriteRequest{
		IdempotencyKey: "idem-sub-1",
		MerchantName:   "Spotify",
		PriceMinor:     int64p(1800),
		BillingPeriod:  "monthly",
	}
	sub1, err := a.CreateSubscription(ctx, subReq)
	if err != nil {
		t.Fatalf("sub1: %v", err)
	}
	sub2, err := a.CreateSubscription(ctx, subReq)
	if err != nil || !sub2.IdempotentReplay || sub2.SubscriptionID != sub1.SubscriptionID || sub2.AuditID != sub1.AuditID || sub2.ChangeID != sub1.ChangeID {
		t.Fatalf("sub replay mismatch: first=%+v second=%+v err=%v", sub1, sub2, err)
	}
	badSubReq := subReq
	badSubReq.PriceMinor = int64p(2800)
	if _, err := a.CreateSubscription(ctx, badSubReq); !errors.Is(err, app.ErrIdempotencyConflict) {
		t.Fatalf("sub idempotency conflict expected, got %v", err)
	}

	// Goal
	goalReq := app.GoalWriteRequest{
		IdempotencyKey:    "idem-goal-1",
		Name:              "买车基金",
		TargetDate:        "2028-05-01",
		TargetAmountMinor: int64p(20000000),
	}
	g1, err := a.CreateGoal(ctx, goalReq)
	if err != nil {
		t.Fatalf("g1: %v", err)
	}
	g2, err := a.CreateGoal(ctx, goalReq)
	if err != nil || !g2.IdempotentReplay || g2.GoalID != g1.GoalID || g2.AuditID != g1.AuditID || g2.ChangeID != g1.ChangeID {
		t.Fatalf("goal replay mismatch: first=%+v second=%+v err=%v", g1, g2, err)
	}
	badGoalReq := goalReq
	badGoalReq.Name = "换个名字"
	if _, err := a.CreateGoal(ctx, badGoalReq); !errors.Is(err, app.ErrIdempotencyConflict) {
		t.Fatalf("goal idempotency conflict expected, got %v", err)
	}

	// Venture + Link
	vnReq := app.VentureWriteRequest{
		IdempotencyKey: "idem-vn-1",
		Name:           "独立应用",
		Kind:           "product",
		StartedOn:      "2026-08-01",
	}
	v1, err := a.CreateVenture(ctx, vnReq)
	if err != nil {
		t.Fatalf("v1: %v", err)
	}
	v2, err := a.CreateVenture(ctx, vnReq)
	if err != nil || !v2.IdempotentReplay || v2.VentureID != v1.VentureID || v2.AuditID != v1.AuditID {
		t.Fatalf("venture replay mismatch: first=%+v second=%+v err=%v", v1, v2, err)
	}
	linkReq := app.VentureLinkRequest{
		IdempotencyKey:   "idem-vn-link-1",
		ExpectedRevision: 1,
		SubjectKind:      "subscription",
		SubjectID:        sub1.SubscriptionID,
		Role:             "cost",
		ShareBp:          intp(5000),
	}
	l1, err := a.LinkVentureSubject(ctx, v1.VentureID, linkReq)
	if err != nil {
		t.Fatalf("l1: %v", err)
	}
	l2, err := a.LinkVentureSubject(ctx, v1.VentureID, linkReq)
	if err != nil || !l2.IdempotentReplay || l2.LinkID != l1.LinkID || l2.Revision != l1.Revision || l2.AuditID != l1.AuditID {
		t.Fatalf("venture link replay mismatch: first=%+v second=%+v err=%v", l1, l2, err)
	}

	// Account
	acctReq := app.AccountWriteRequest{
		IdempotencyKey: "idem-acct-1",
		Name:           "零钱钱包",
		AccountType:    "wallet",
	}
	a1, err := a.CreateAccount(ctx, acctReq)
	if err != nil {
		t.Fatalf("a1: %v", err)
	}
	a2, err := a.CreateAccount(ctx, acctReq)
	if err != nil || !a2.IdempotentReplay || a2.AccountID != a1.AccountID || a2.AuditID != a1.AuditID {
		t.Fatalf("account replay mismatch: first=%+v second=%+v err=%v", a1, a2, err)
	}

	// Exactly 5 writes total across all 4 domains + link -> 5 audits, 5 changelogs!
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != 5 {
		t.Fatalf("audit_events count = %d, want 5", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM changelog`); got != 5 {
		t.Fatalf("changelog count = %d, want 5", got)
	}
}

// 6. Revision 冲突全部返回 YUNSHU_REVISION_CONFLICT（覆盖 4 域的编辑/状态变更/挂载/取消挂载）。
func TestS3RevisionConflictAcrossAllFourDomains(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	sub, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey: "rev-sub-create",
		MerchantName:   "iCloud+",
		BillingPeriod:  "monthly",
	})
	if err != nil {
		t.Fatalf("sub: %v", err)
	}
	if _, err := a.EditSubscription(ctx, sub.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "rev-sub-edit-stale",
		ExpectedRevision: 9,
		PriceMinor:       int64p(2100),
	}); !errors.Is(err, app.ErrRevisionConflict) || app.ErrorCode(err) != app.CodeRevisionConflict {
		t.Fatalf("sub edit expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}
	if _, err := a.PauseSubscription(ctx, sub.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "rev-sub-pause-stale",
		ExpectedRevision: 2,
	}); !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("sub pause expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}
	if _, err := a.CancelSubscription(ctx, sub.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "rev-sub-cancel-stale",
		ExpectedRevision: 2,
	}); !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("sub cancel expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}

	goal, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey: "rev-goal-create",
		Name:           "换笔记本",
		TargetDate:     "2027-03-01",
	})
	if err != nil {
		t.Fatalf("goal: %v", err)
	}
	if _, err := a.EditGoal(ctx, goal.GoalID, app.GoalWriteRequest{
		IdempotencyKey:   "rev-goal-edit-1",
		ExpectedRevision: 1,
		Name:             "换 MacBook Pro",
	}); err != nil {
		t.Fatalf("goal edit 1: %v", err)
	}
	// Stale rev=1 must fail on both EditGoal and ArchiveGoal!
	if _, err := a.EditGoal(ctx, goal.GoalID, app.GoalWriteRequest{
		IdempotencyKey:   "rev-goal-edit-stale",
		ExpectedRevision: 1,
		Name:             "旧版本覆盖",
	}); !errors.Is(err, app.ErrRevisionConflict) || app.ErrorCode(err) != app.CodeRevisionConflict {
		t.Fatalf("goal edit expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}
	if _, err := a.ArchiveGoal(ctx, goal.GoalID, app.GoalWriteRequest{
		IdempotencyKey:   "rev-goal-archive-stale",
		ExpectedRevision: 1,
	}); !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("goal archive expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}

	vn, err := a.CreateVenture(ctx, app.VentureWriteRequest{
		IdempotencyKey: "rev-vn-create",
		Name:           "播客节目",
		Kind:           "content",
		StartedOn:      "2026-09-01",
	})
	if err != nil {
		t.Fatalf("vn: %v", err)
	}
	if _, err := a.LinkVentureSubject(ctx, vn.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "rev-vn-link-1",
		ExpectedRevision: 1,
		SubjectKind:      "subscription",
		SubjectID:        sub.SubscriptionID,
		Role:             "cost",
		ShareBp:          intp(10000),
	}); err != nil {
		t.Fatalf("vn link 1: %v", err)
	}
	// Venture is now at revision=2; stale revision=1 must conflict on edit/archive/link/unlink!
	if _, err := a.EditVenture(ctx, vn.VentureID, app.VentureWriteRequest{
		IdempotencyKey:   "rev-vn-edit-stale",
		ExpectedRevision: 1,
		Name:             "过期修改",
	}); !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("venture edit expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}
	if _, err := a.ArchiveVenture(ctx, vn.VentureID, app.VentureWriteRequest{
		IdempotencyKey:   "rev-vn-archive-stale",
		ExpectedRevision: 1,
	}); !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("venture archive expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}
	if _, err := a.LinkVentureSubject(ctx, vn.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "rev-vn-link-stale",
		ExpectedRevision: 1,
		SubjectKind:      "subscription",
		SubjectID:        sub.SubscriptionID,
		Role:             "cost",
		ShareBp:          intp(5000),
	}); !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("venture link expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}
	if _, err := a.UnlinkVentureSubject(ctx, vn.VentureID, "subscription", sub.SubscriptionID, app.VentureUnlinkRequest{
		IdempotencyKey:   "rev-vn-unlink-stale",
		ExpectedRevision: 1,
	}); !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("venture unlink expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}

	acct, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "rev-acct-create",
		Name:           "支付宝余额",
		AccountType:    "wallet",
	})
	if err != nil {
		t.Fatalf("acct: %v", err)
	}
	if _, err := a.EditAccount(ctx, acct.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "rev-acct-edit-1",
		ExpectedRevision: 1,
		Institution:      strp("蚂蚁集团"),
	}); err != nil {
		t.Fatalf("acct edit 1: %v", err)
	}
	if _, err := a.EditAccount(ctx, acct.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "rev-acct-edit-stale",
		ExpectedRevision: 1,
		Name:             "冲突改名",
	}); !errors.Is(err, app.ErrRevisionConflict) || app.ErrorCode(err) != app.CodeRevisionConflict {
		t.Fatalf("account edit expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}
	if _, err := a.DisableAccount(ctx, acct.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "rev-acct-disable-stale",
		ExpectedRevision: 1,
	}); !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("account disable expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}
}

// 7. 审计写失败时业务回滚（覆盖订阅/目标/事业/账户 + SQLite 触发器真实回滚与重试恢复）。
func TestS3AuditWriteFailureRollsBackBusinessTables(t *testing.T) {
	ctx := context.Background()

	t.Run("go_audit_writer_failure_across_all_four_domains", func(t *testing.T) {
		var sawRows []string
		failingWriter := app.AuditWriterFunc(func(ctx context.Context, tx *sql.Tx, rec app.AuditRecord) (app.AuditEntry, error) {
			// Verify business row is already present inside tx before aborting audit write.
			var table, col string
			switch {
			case strings.HasPrefix(rec.Action, "subscription."):
				table, col = "subscriptions", "subscription_id"
			case strings.HasPrefix(rec.Action, "goal."):
				table, col = "goals", "goal_id"
			case strings.HasPrefix(rec.Action, "venture."):
				table, col = "venture", "venture_id"
			case strings.HasPrefix(rec.Action, "account."):
				table, col = "account", "account_id"
			}
			var n int
			if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM `+table+` WHERE `+col+` = ?`, rec.ResourceRefs[0]).Scan(&n); err != nil {
				return app.AuditEntry{}, err
			}
			if n == 1 {
				sawRows = append(sawRows, rec.Action)
			}
			return app.AuditEntry{}, app.NewError(app.CodeAuditWriteFailed, false, "injected audit failure")
		})
		a, s := openTestApp(t, app.WithAuditWriter(failingWriter))

		if _, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
			IdempotencyKey: "rb-sub-1",
			MerchantName:   "应回滚订阅",
			BillingPeriod:  "monthly",
		}); !errors.Is(err, app.ErrAuditWriteFailed) {
			t.Fatalf("CreateSubscription expected ErrAuditWriteFailed, got %v", err)
		}
		if _, err := a.CreateGoal(ctx, app.GoalWriteRequest{
			IdempotencyKey: "rb-goal-1",
			Name:           "应回滚目标",
			TargetDate:     "2027-12-01",
		}); !errors.Is(err, app.ErrAuditWriteFailed) {
			t.Fatalf("CreateGoal expected ErrAuditWriteFailed, got %v", err)
		}
		if _, err := a.CreateVenture(ctx, app.VentureWriteRequest{
			IdempotencyKey: "rb-vn-1",
			Name:           "应回滚事业",
			Kind:           "product",
			StartedOn:      "2026-11-01",
		}); !errors.Is(err, app.ErrAuditWriteFailed) {
			t.Fatalf("CreateVenture expected ErrAuditWriteFailed, got %v", err)
		}
		if _, err := a.CreateAccount(ctx, app.AccountWriteRequest{
			IdempotencyKey: "rb-acct-1",
			Name:           "应回滚账户",
			AccountType:    "bank",
		}); !errors.Is(err, app.ErrAuditWriteFailed) {
			t.Fatalf("CreateAccount expected ErrAuditWriteFailed, got %v", err)
		}

		if len(sawRows) != 4 {
			t.Fatalf("expected all 4 domains to have written business row in tx before audit hook aborted, got %v", sawRows)
		}
		for _, table := range []string{"subscriptions", "goals", "venture", "venture_link", "account", "ledger_accounts", "audit_events", "changelog", "app_idempotency"} {
			if got := countQuery(t, s, `SELECT count(*) FROM `+table); got != 0 {
				t.Fatalf("table %s leaked %d rows after audit failure rollback", table, got)
			}
		}
	})

	t.Run("sqlite_trigger_audit_failure_rolls_back_status_change_and_allows_retry", func(t *testing.T) {
		a, s := openTestApp(t)
		sub, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
			IdempotencyKey: "trig-sub-seed",
			MerchantName:   "Adobe",
			PriceMinor:     int64p(8800),
			BillingPeriod:  "monthly",
		})
		if err != nil {
			t.Fatalf("seed sub: %v", err)
		}

		if err := s.WithTx(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `
				CREATE TRIGGER fail_sub_cancel_audit BEFORE INSERT ON audit_events
				WHEN NEW.action = 'subscription.cancel'
				BEGIN
					SELECT CASE
						WHEN EXISTS(SELECT 1 FROM subscriptions WHERE subscription_id = json_extract(NEW.resource_refs, '$[0]') AND lifecycle_status = 'ended')
						THEN RAISE(ABORT, 'injected sqlite audit failure after subscription cancel update')
						ELSE RAISE(ABORT, 'test setup: subscription update missing in tx')
					END;
				END;`)
			return err
		}); err != nil {
			t.Fatalf("create trigger: %v", err)
		}

		_, err = a.CancelSubscription(ctx, sub.SubscriptionID, app.SubscriptionWriteRequest{
			IdempotencyKey:   "trig-sub-cancel-1",
			ExpectedRevision: 1,
		})
		if app.ErrorCode(err) != app.CodeAuditWriteFailed {
			t.Fatalf("expected CodeAuditWriteFailed, got %v", err)
		}
		// Subscription must still be active at revision 1!
		snap, err := a.GetSubscription(ctx, sub.SubscriptionID)
		if err != nil || snap.LifecycleStatus != "active" || snap.Revision != 1 {
			t.Fatalf("subscription did not roll back cleanly: %+v err=%v", snap, err)
		}
		if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != 1 {
			t.Fatalf("audit count after rollback = %d, want 1", got)
		}
		if got := countQuery(t, s, `SELECT count(*) FROM app_idempotency WHERE idempotency_key = 'trig-sub-cancel-1'`); got != 0 {
			t.Fatalf("idempotency leaked after rollback: %d", got)
		}

		// Drop trigger -> retry with exact same idempotency_key succeeds cleanly!
		if err := s.WithTx(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `DROP TRIGGER fail_sub_cancel_audit`)
			return err
		}); err != nil {
			t.Fatalf("drop trigger: %v", err)
		}
		cancelled, err := a.CancelSubscription(ctx, sub.SubscriptionID, app.SubscriptionWriteRequest{
			IdempotencyKey:   "trig-sub-cancel-1",
			ExpectedRevision: 1,
		})
		if err != nil || cancelled.LifecycleStatus != "ended" || cancelled.Revision != 2 {
			t.Fatalf("retry after rollback failed: %+v err=%v", cancelled, err)
		}
	})
}

// 8. 跨五域（账户/订阅/目标/事业/挂载/退订/归档/停用）连续写入后校验完整审计哈希链。
func TestCrossDomainContinuousAuditHashChainAndQueries(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	acct, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "chain-acct-1",
		Name:           "主储蓄卡",
		AccountType:    "bank",
	})
	if err != nil {
		t.Fatalf("acct: %v", err)
	}
	sub, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey: "chain-sub-1",
		AccountID:      strp(acct.AccountID),
		MerchantName:   "JetBrains",
		PriceMinor:     int64p(8900),
		BillingPeriod:  "monthly",
	})
	if err != nil {
		t.Fatalf("sub: %v", err)
	}
	goal, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "chain-goal-1",
		Name:              "旅行基金",
		TargetDate:        "2027-10-01",
		TargetAmountMinor: int64p(2000000),
	})
	if err != nil {
		t.Fatalf("goal: %v", err)
	}
	vn, err := a.CreateVenture(ctx, app.VentureWriteRequest{
		IdempotencyKey: "chain-vn-1",
		Name:           "独立开发",
		Kind:           "product",
		StartedOn:      "2026-08-01",
	})
	if err != nil {
		t.Fatalf("vn: %v", err)
	}
	if _, err := a.LinkVentureSubject(ctx, vn.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "chain-vn-link-1",
		ExpectedRevision: 1,
		SubjectKind:      "subscription",
		SubjectID:        sub.SubscriptionID,
		Role:             "cost",
		ShareBp:          intp(8000),
	}); err != nil {
		t.Fatalf("link: %v", err)
	}
	if _, err := a.CancelSubscription(ctx, sub.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "chain-sub-cancel-1",
		ExpectedRevision: 1,
	}); err != nil {
		t.Fatalf("cancel sub: %v", err)
	}
	if _, err := a.ArchiveGoal(ctx, goal.GoalID, app.GoalWriteRequest{
		IdempotencyKey:   "chain-goal-archive-1",
		ExpectedRevision: 1,
		Status:           "achieved",
	}); err != nil {
		t.Fatalf("archive goal: %v", err)
	}
	if _, err := a.ArchiveVenture(ctx, vn.VentureID, app.VentureWriteRequest{
		IdempotencyKey:   "chain-vn-archive-1",
		ExpectedRevision: 2,
	}); err != nil {
		t.Fatalf("archive vn: %v", err)
	}
	if _, err := a.DisableAccount(ctx, acct.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "chain-acct-disable-1",
		ExpectedRevision: 1,
	}); err != nil {
		t.Fatalf("disable acct: %v", err)
	}

	report, err := a.VerifyAuditChain(ctx)
	if err != nil || !report.Valid || report.Count != 9 {
		t.Fatalf("VerifyAuditChain failed: report=%+v err=%v", report, err)
	}

	// Verify List* queries see all persisted rows with accurate final statuses & revisions.
	subs, err := a.ListSubscriptions(ctx, app.ListSubscriptionsQuery{LifecycleStatus: "all"})
	if err != nil || subs.Total != 1 || subs.Items[0].LifecycleStatus != "ended" || subs.Items[0].Revision != 2 {
		t.Fatalf("ListSubscriptions: %+v err=%v", subs, err)
	}
	goals, err := a.ListGoals(ctx, app.ListGoalsQuery{Status: "all"})
	if err != nil || goals.Total != 1 || goals.Items[0].Status != "achieved" || goals.Items[0].Revision != 2 {
		t.Fatalf("ListGoals: %+v err=%v", goals, err)
	}
	vns, err := a.ListVentures(ctx, app.ListVenturesQuery{Status: "all"})
	if err != nil || vns.Total != 1 || vns.Items[0].Status != "ended" || vns.Items[0].Revision != 3 {
		t.Fatalf("ListVentures: %+v err=%v", vns, err)
	}
	links, err := a.ListVentureLinks(ctx, vn.VentureID)
	if err != nil || len(links) != 1 || links[0].ShareBp != 8000 {
		t.Fatalf("ListVentureLinks: %+v err=%v", links, err)
	}
	accts, err := a.ListAccounts(ctx, app.ListAccountsQuery{Status: "all"})
	if err != nil || accts.Total != 1 || accts.Items[0].Status != "archived" || accts.Items[0].Revision != 2 {
		t.Fatalf("ListAccounts: %+v err=%v", accts, err)
	}

	t.Logf("S3_AUDIT_CHAIN_OK count=%d head=%s", report.Count, report.HeadHash)
}
