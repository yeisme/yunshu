package planning

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func strPtr(s string) *string { return &s }
func i64Ptr(n int64) *int64   { return &n }

type entrySpec struct {
	id        string
	date      string // YYYY-MM-DD
	amount    int64
	currency  string
	direction string // expense|income|refund|transfer
	merchant  string
	status    string // confirmed|pending|excluded
}

func newVentureFixture(t *testing.T, entries []entrySpec) (*store.Store, *VentureService) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "venture.db")
	st, err := store.OpenStore(path)
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	srcID := "src_venture_test"
	acctID := "acct_venture_test"
	batchID := "imp_venture_test"
	at := time.Date(2026, 11, 23, 12, 0, 0, 0, model.Shanghai)

	seed := model.LedgerSeed{
		At: at,
		Sources: []model.Source{{
			SourceID:   srcID,
			Name:       "Venture Fixture",
			SourceType: "manual",
			Status:     "active",
		}},
		Accounts: map[string]model.Account{
			acctID: {
				AccountID:   acctID,
				Name:        "Venture Main Account",
				AccountType: "bank",
				Currency:    "CNY",
				Status:      "active",
				SourceID:    strPtr(srcID),
			},
		},
		Categories: []model.Category{{
			CategoryID: "cat_sub",
			Name:       "订阅",
			Kind:       "expense",
			IsSystem:   true,
			SortOrder:  1,
			Status:     "active",
		}},
	}

	for _, e := range entries {
		cur := e.currency
		if cur == "" {
			cur = "CNY"
		}
		stName := e.status
		if stName == "" {
			stName = "confirmed"
		}
		occurredAt := e.date + "T12:00:00+08:00"
		le := model.LedgerEntry{
			EntryID:       e.id,
			OccurredAt:    occurredAt,
			BusinessDate:  e.date,
			AmountMinor:   e.amount,
			Currency:      cur,
			Direction:     e.direction,
			AccountID:     acctID,
			MerchantName:  strPtr(e.merchant),
			Status:        stName,
			DedupeKey:     "dk_" + e.id,
			ImportBatchID: strPtr(batchID),
			LineageID:     "lin_" + e.id,
			Revision:      1,
			SourceRefs:    []string{srcID},
		}
		switch stName {
		case "confirmed":
			le.ConfirmedAt = strPtr(occurredAt)
		case "pending":
			le.PendingReason = strPtr("missing_evidence")
		case "excluded":
			le.ExcludedReason = strPtr("user_excluded")
		}
		seed.Entries = append(seed.Entries, le)
	}

	if err := st.Seed(seed); err != nil {
		t.Fatalf("Seed: %v", err)
	}
	return st, NewVentureService(st)
}

func containsSubstr(list []string, needle string) bool {
	for _, s := range list {
		if strings.Contains(s, needle) {
			return true
		}
	}
	return false
}

// 1. 100% 归属的基本 P&L
func TestVentureBasicFullAttributionPnL(t *testing.T) {
	st, svc := newVentureFixture(t, []entrySpec{
		{id: "led_inc1", date: "2026-11-10", amount: 98000, direction: "income", merchant: "B站创作激励"},
		{id: "led_inc2", date: "2026-11-18", amount: 26000, direction: "income", merchant: "B站充电"},
		{id: "led_exp1", date: "2026-11-05", amount: 11800, direction: "expense", merchant: "剪辑软件"},
	})
	if err := st.UpsertSubscription(model.Subscription{
		SubscriptionID:  "sub_adobe",
		AccountID:       strPtr("acct_venture_test"),
		SourceID:        "src_venture_test",
		MerchantName:    "Adobe Creative Cloud",
		PriceMinor:      i64Ptr(10000),
		Currency:        "CNY",
		BillingPeriod:   "monthly",
		LifecycleStatus: "active",
	}); err != nil {
		t.Fatalf("UpsertSubscription: %v", err)
	}

	v, err := svc.CreateVenture(CreateVentureInput{
		Name:               "视频创作",
		Kind:               "content",
		StartedOn:          "2026-01-01",
		RevenueTargetMinor: i64Ptr(200000),
		Notes:              strPtr("B站长期视频频道"),
	})
	if err != nil {
		t.Fatalf("CreateVenture: %v", err)
	}
	if !strings.HasPrefix(v.VentureID, "vn_") {
		t.Fatalf("venture_id=%q, want vn_ prefix", v.VentureID)
	}

	for _, lk := range []struct {
		kind, id, role string
	}{
		{"entry", "led_inc1", "revenue"},
		{"entry", "led_inc2", "revenue"},
		{"entry", "led_exp1", "cost"},
		{"subscription", "sub_adobe", "cost"},
	} {
		link, err := svc.LinkSubject(v.VentureID, lk.kind, lk.id, lk.role, 10000)
		if err != nil {
			t.Fatalf("LinkSubject(%s): %v", lk.id, err)
		}
		if !strings.HasPrefix(link.LinkID, "vln_") || link.Attribution != "direct" {
			t.Fatalf("unexpected link=%+v", link)
		}
	}

	pnl, err := svc.VenturePnLOf(v.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatalf("VenturePnLOf: %v", err)
	}
	// Revenue = 98000 + 26000 = 124000
	// Cost = 11800 (entry) + 10000 (monthly sub) = 21800
	// Net = 124000 - 21800 = 102200
	// PaybackBp = floor(124000 * 10000 / 21800) = 56880 (568.80%)
	// TargetProgressBp = floor(124000 * 10000 / 200000) = 6200 (62.00%)
	if pnl.RevenueMinor != 124000 || pnl.CostMinor != 21800 || pnl.EntryCostMinor != 11800 || pnl.SubscriptionCostMinor != 10000 || pnl.NetMinor != 102200 {
		t.Fatalf("unexpected pnl: %+v", pnl)
	}
	if pnl.PaybackBp == nil || *pnl.PaybackBp != 56880 {
		t.Fatalf("payback_bp=%v, want 56880", pnl.PaybackBp)
	}
	if pnl.TargetProgressBp == nil || *pnl.TargetProgressBp != 6200 {
		t.Fatalf("target_progress_bp=%v, want 6200", pnl.TargetProgressBp)
	}

	all, err := svc.VenturePnLAll("2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatalf("VenturePnLAll: %v", err)
	}
	if all.VentureCount != 1 || all.PaidBackCount != 1 || all.TotalNet != 102200 {
		t.Fatalf("unexpected summary: %+v", all)
	}
	t.Logf("BASIC_PNL_OK venture=%s rev=%d cost=%d net=%d payback_bp=%d", v.VentureID, pnl.RevenueMinor, pnl.CostMinor, pnl.NetMinor, *pnl.PaybackBp)
}

// 2. 分摊：同一订阅 60% 归事业A、40% 归事业B，两边各算自己那部分
func TestVentureSharedSubscriptionAllocation(t *testing.T) {
	st, svc := newVentureFixture(t, nil)
	if err := st.UpsertSubscription(model.Subscription{
		SubscriptionID:  "sub_bili",
		AccountID:       strPtr("acct_venture_test"),
		SourceID:        "src_venture_test",
		MerchantName:    "B站大会员",
		PriceMinor:      i64Ptr(10000), // ¥100/月，便于验证 60% = 6000, 40% = 4000
		Currency:        "CNY",
		BillingPeriod:   "monthly",
		LifecycleStatus: "active",
	}); err != nil {
		t.Fatalf("UpsertSubscription: %v", err)
	}
	if err := st.UpsertSubscription(model.Subscription{
		SubscriptionID:  "sub_bili_year",
		AccountID:       strPtr("acct_venture_test"),
		SourceID:        "src_venture_test",
		MerchantName:    "B站大会员年卡",
		PriceMinor:      i64Ptr(14800), // ¥148/年 => 14800/12 * 60% = 740 分/月
		Currency:        "CNY",
		BillingPeriod:   "yearly",
		LifecycleStatus: "active",
	}); err != nil {
		t.Fatalf("UpsertSubscription yearly: %v", err)
	}

	va, err := svc.CreateVenture(CreateVentureInput{Name: "视频创作", Kind: "content", StartedOn: "2026-01-01"})
	if err != nil {
		t.Fatal(err)
	}
	vb, err := svc.CreateVenture(CreateVentureInput{Name: "直播切片", Kind: "content", StartedOn: "2026-01-01"})
	if err != nil {
		t.Fatal(err)
	}

	lkA, err := svc.LinkSubject(va.VentureID, "subscription", "sub_bili", "shared", 6000)
	if err != nil {
		t.Fatalf("LinkSubject A: %v", err)
	}
	if lkA.Attribution != "allocated" {
		t.Fatalf("expected allocated attribution for <10000 bp, got %q", lkA.Attribution)
	}
	if _, err := svc.LinkSubject(vb.VentureID, "subscription", "sub_bili", "shared", 4000); err != nil {
		t.Fatalf("LinkSubject B: %v", err)
	}
	if _, err := svc.LinkSubject(va.VentureID, "subscription", "sub_bili_year", "cost", 6000); err != nil {
		t.Fatalf("LinkSubject yearly A: %v", err)
	}

	pnlA, err := svc.VenturePnLOf(va.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}
	pnlB, err := svc.VenturePnLOf(vb.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}

	// Venture A: 6000 (monthly 60%) + 740 (yearly 14800/12 * 60%) = 6740
	// Venture B: 4000 (monthly 40%)
	if pnlA.SubscriptionCostMinor != 6740 || pnlA.CostMinor != 6740 {
		t.Fatalf("venture A cost=%d, want 6740", pnlA.CostMinor)
	}
	if pnlB.SubscriptionCostMinor != 4000 || pnlB.CostMinor != 4000 {
		t.Fatalf("venture B cost=%d, want 4000", pnlB.CostMinor)
	}
	if !containsSubstr(pnlA.Assumptions, "60.00%") || !containsSubstr(pnlB.Assumptions, "40.00%") {
		t.Fatalf("share percentage must be explicitly disclosed: A=%v B=%v", pnlA.Assumptions, pnlB.Assumptions)
	}
	t.Logf("ALLOCATION_SPLIT_OK ventureA_cost=%d (60%%) ventureB_cost=%d (40%%)", pnlA.CostMinor, pnlB.CostMinor)
}

// 3. 跨事业 share_bp 之和 > 10000 → 拒绝（应用层 + SQLite 触发器双防线）
func TestVentureCrossVentureShareCapRejected(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cap.db")
	st, err := store.OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	svc := NewVentureService(st)

	va, err := svc.CreateVenture(CreateVentureInput{Name: "事业A", Kind: "content", StartedOn: "2026-01-01"})
	if err != nil {
		t.Fatal(err)
	}
	vb, err := svc.CreateVenture(CreateVentureInput{Name: "事业B", Kind: "service", StartedOn: "2026-01-01"})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := svc.LinkSubject(va.VentureID, "subscription", "sub_shared_1", "cost", 6000); err != nil {
		t.Fatalf("initial link A: %v", err)
	}
	// 6000 + 4001 = 10001 > 10000 -> MUST REJECT
	if _, err := svc.LinkSubject(vb.VentureID, "subscription", "sub_shared_1", "cost", 4001); !errors.Is(err, ErrVentureShareExceeded) {
		t.Fatalf("expected ErrVentureShareExceeded for 6000+4001, got %v", err)
	}
	// 6000 + 4000 = 10000 -> OK
	if _, err := svc.LinkSubject(vb.VentureID, "subscription", "sub_shared_1", "cost", 4000); err != nil {
		t.Fatalf("expected 6000+4000 to succeed, got %v", err)
	}
	// Updating A from 6000 to 6500 while B holds 4000 -> 10500 > 10000 -> MUST REJECT
	if _, err := svc.LinkSubject(va.VentureID, "subscription", "sub_shared_1", "cost", 6500); !errors.Is(err, ErrVentureShareExceeded) {
		t.Fatalf("expected ErrVentureShareExceeded on update 6500+4000, got %v", err)
	}
	// Updating A down to 3000 -> 3000+4000=7000 -> OK, then B up to 7000 -> OK
	if _, err := svc.LinkSubject(va.VentureID, "subscription", "sub_shared_1", "cost", 3000); err != nil {
		t.Fatalf("lowering A to 3000 failed: %v", err)
	}
	if _, err := svc.LinkSubject(vb.VentureID, "subscription", "sub_shared_1", "cost", 7000); err != nil {
		t.Fatalf("raising B to 7000 failed: %v", err)
	}

	// Verify SQLite trigger independently blocks raw SQL violation even outside Go service.
	rawDB, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer rawDB.Close()
	if _, err := rawDB.Exec(`UPDATE venture_link SET share_bp=8000 WHERE venture_id=?`, vb.VentureID); err == nil || !strings.Contains(err.Error(), "YUNSHU_VENTURE_SHARE_EXCEEDED") {
		t.Fatalf("expected SQLite trigger YUNSHU_VENTURE_SHARE_EXCEEDED, got %v", err)
	}
	t.Log("SHARE_CAP_REJECTED app_guard=true trigger_guard=true boundary_10000=ok")
}

// 4. 成本为 0 → PaybackBp 返回 null（不是 999999）
func TestVentureZeroCostPaybackNull(t *testing.T) {
	_, svc := newVentureFixture(t, []entrySpec{
		{id: "led_pure_rev", date: "2026-11-12", amount: 50000, direction: "income", merchant: "赞赏收入"},
	})
	v, err := svc.CreateVenture(CreateVentureInput{Name: "零成本专栏", Kind: "content", StartedOn: "2026-11-01"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.LinkSubject(v.VentureID, "entry", "led_pure_rev", "revenue", 10000); err != nil {
		t.Fatal(err)
	}

	pnl, err := svc.VenturePnLOf(v.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}
	if pnl.CostMinor != 0 || pnl.RevenueMinor != 50000 || pnl.NetMinor != 50000 {
		t.Fatalf("unexpected pnl: %+v", pnl)
	}
	if pnl.PaybackBp != nil {
		t.Fatalf("expected PaybackBp == nil when cost is 0, got %d", *pnl.PaybackBp)
	}
	raw, err := json.Marshal(pnl)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"payback_bp":null`) {
		t.Fatalf("expected JSON payback_bp:null, got %s", string(raw))
	}
	t.Log("ZERO_COST_PAYBACK_NULL payback_bp=null revenue=50000 cost=0")
}

// 5. 亏损事业 → 净收益为负，不吞成 0
func TestVentureLossMakingNegativeNet(t *testing.T) {
	_, svc := newVentureFixture(t, []entrySpec{
		{id: "led_small_rev", date: "2026-11-10", amount: 3700, direction: "income", merchant: "创作激励"},
		{id: "led_big_cost", date: "2026-11-03", amount: 10000, direction: "expense", merchant: "素材库会员"},
	})
	v, err := svc.CreateVenture(CreateVentureInput{Name: "新开播客", Kind: "content", StartedOn: "2026-11-01"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.LinkSubject(v.VentureID, "entry", "led_small_rev", "revenue", 10000); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.LinkSubject(v.VentureID, "entry", "led_big_cost", "cost", 10000); err != nil {
		t.Fatal(err)
	}

	pnl, err := svc.VenturePnLOf(v.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}
	if pnl.NetMinor != -6300 {
		t.Fatalf("NetMinor=%d, want -6300 (must not clamp loss to 0)", pnl.NetMinor)
	}
	if pnl.PaybackBp == nil || *pnl.PaybackBp != 3700 {
		t.Fatalf("PaybackBp=%v, want 3700 (37.00%%)", pnl.PaybackBp)
	}
	if !containsSubstr(pnl.Assumptions, "还在投入期") {
		t.Fatalf("expected honest investment-phase note in Assumptions, got %v", pnl.Assumptions)
	}
	all, err := svc.VenturePnLAll("2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}
	if all.TotalNet != -6300 || all.PaidBackCount != 0 {
		t.Fatalf("portfolio summary=%+v, want total_net=-6300 paid_back=0", all)
	}
	t.Logf("LOSS_HONEST_OK net=%d payback_bp=%d paid_back_count=%d", pnl.NetMinor, *pnl.PaybackBp, all.PaidBackCount)
}

// 6. 产出数为 0 → 不算单位成本，Assumptions 写明「未记录产出数」
func TestVentureZeroOutputNoUnitCost(t *testing.T) {
	_, svc := newVentureFixture(t, []entrySpec{
		{id: "led_rev_u", date: "2026-11-15", amount: 80000, direction: "income", merchant: "商单"},
		{id: "led_cost_u", date: "2026-11-05", amount: 20000, direction: "expense", merchant: "配乐版权"},
	})
	v, err := svc.CreateVenture(CreateVentureInput{Name: "短片制作", Kind: "content", StartedOn: "2026-11-01"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.LinkSubject(v.VentureID, "entry", "led_rev_u", "revenue", 10000); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.LinkSubject(v.VentureID, "entry", "led_cost_u", "cost", 10000); err != nil {
		t.Fatal(err)
	}

	// Default VenturePnLOf has outputCount = 0 -> unit cost/revenue MUST be nil.
	pnlZero, err := svc.VenturePnLOf(v.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}
	if pnlZero.OutputCount != 0 || pnlZero.UnitCostMinor != nil || pnlZero.UnitRevenueMinor != nil {
		t.Fatalf("expected nil unit metrics when output=0, got output=%d unit_cost=%v unit_rev=%v",
			pnlZero.OutputCount, pnlZero.UnitCostMinor, pnlZero.UnitRevenueMinor)
	}
	if !containsSubstr(pnlZero.Assumptions, "未记录产出数") {
		t.Fatalf("Assumptions must mention 未记录产出数, got %v", pnlZero.Assumptions)
	}

	// Explicit manual outputCount = 4 -> computes unit cost & unit revenue.
	pnlFour, err := svc.VenturePnLOfWithOutput(v.VentureID, "2026-11-01", "2026-11-30", 4)
	if err != nil {
		t.Fatal(err)
	}
	if pnlFour.OutputCount != 4 || pnlFour.UnitCostMinor == nil || *pnlFour.UnitCostMinor != 5000 || pnlFour.UnitRevenueMinor == nil || *pnlFour.UnitRevenueMinor != 20000 {
		t.Fatalf("unexpected unit metrics for output=4: %+v", pnlFour)
	}
	t.Logf("ZERO_OUTPUT_HONEST_OK zero_unit_cost=null explicit_4_unit_cost=%d explicit_4_unit_rev=%d", *pnlFour.UnitCostMinor, *pnlFour.UnitRevenueMinor)
}

// 7. 迁移幂等（反复 Migrate + 重开数据库保留数据且结构完整）
func TestVentureMigrationV6Idempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "migrate_v6.db")
	st, err := store.OpenStore(path)
	if err != nil {
		t.Fatalf("OpenStore initial: %v", err)
	}
	svc := NewVentureService(st)
	v, err := svc.CreateVenture(CreateVentureInput{
		Name:      "迁移验证事业",
		Kind:      "product",
		StartedOn: "2026-10-01",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.LinkSubject(v.VentureID, "subscription", "sub_m1", "cost", 5000); err != nil {
		t.Fatal(err)
	}

	// Repeated Migrate calls must be no-op & error-free.
	for i := 0; i < 3; i++ {
		if err := st.Migrate(context.Background()); err != nil {
			t.Fatalf("Migrate #%d: %v", i+1, err)
		}
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen existing v6 database and verify schema_version + rows preserved.
	reopened, err := store.OpenStore(path)
	if err != nil {
		t.Fatalf("OpenStore reopen: %v", err)
	}
	defer reopened.Close()
	if err := reopened.Migrate(context.Background()); err != nil {
		t.Fatalf("Migrate after reopen: %v", err)
	}
	svc2 := NewVentureService(reopened)
	list, err := svc2.ListVentures()
	if err != nil || len(list) != 1 || list[0].VentureID != v.VentureID {
		t.Fatalf("ventures after reopen=%+v err=%v", list, err)
	}
	links, err := svc2.ListVentureLinks(v.VentureID)
	if err != nil || len(links) != 1 || links[0].ShareBp != 5000 {
		t.Fatalf("links after reopen=%+v err=%v", links, err)
	}

	rawDB, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer rawDB.Close()
	var version int
	if err := rawDB.QueryRow(`SELECT MAX(version) FROM schema_version`).Scan(&version); err != nil || version < 6 {
		t.Fatalf("schema_version=%d err=%v, want >= 6", version, err)
	}
	t.Logf("MIGRATION_V6_IDEMPOTENT_OK schema_version=%d ventures=%d links=%d", version, len(list), len(links))
}

// 8. 时间范围过滤（跨月）
func TestVentureDateRangeCrossMonthFilter(t *testing.T) {
	st, svc := newVentureFixture(t, []entrySpec{
		{id: "led_oct_rev", date: "2026-10-15", amount: 30000, direction: "income", merchant: "10月激励"},
		{id: "led_oct_cost", date: "2026-10-20", amount: 5000, direction: "expense", merchant: "10月推广"},
		{id: "led_nov_rev", date: "2026-11-10", amount: 70000, direction: "income", merchant: "11月激励"},
		{id: "led_nov_cost", date: "2026-11-12", amount: 15000, direction: "expense", merchant: "11月外包"},
		{id: "led_nov_pending", date: "2026-11-14", amount: 99999, direction: "expense", merchant: "待确认项", status: "pending"},
		{id: "led_dec_rev", date: "2026-12-01", amount: 40000, direction: "income", merchant: "12月激励"},
	})
	if err := st.UpsertSubscription(model.Subscription{
		SubscriptionID:  "sub_tool",
		AccountID:       strPtr("acct_venture_test"),
		SourceID:        "src_venture_test",
		MerchantName:    "剪映专业版",
		PriceMinor:      i64Ptr(6000), // ¥60/月
		Currency:        "CNY",
		BillingPeriod:   "monthly",
		LifecycleStatus: "active",
	}); err != nil {
		t.Fatal(err)
	}

	v, err := svc.CreateVenture(CreateVentureInput{Name: "跨月频道", Kind: "content", StartedOn: "2026-09-01"})
	if err != nil {
		t.Fatal(err)
	}
	for _, lk := range []struct {
		kind, id, role string
	}{
		{"entry", "led_oct_rev", "revenue"},
		{"entry", "led_oct_cost", "cost"},
		{"entry", "led_nov_rev", "revenue"},
		{"entry", "led_nov_cost", "cost"},
		{"entry", "led_nov_pending", "cost"},
		{"entry", "led_dec_rev", "revenue"},
		{"subscription", "sub_tool", "cost"},
	} {
		if _, err := svc.LinkSubject(v.VentureID, lk.kind, lk.id, lk.role, 10000); err != nil {
			t.Fatal(err)
		}
	}

	// October only: rev=30000, cost=5000 (entry) + 6000 (1 month sub) = 11000
	oct, err := svc.VenturePnLOf(v.VentureID, "2026-10-01", "2026-10-31")
	if err != nil {
		t.Fatal(err)
	}
	if oct.RevenueMinor != 30000 || oct.EntryCostMinor != 5000 || oct.SubscriptionCostMinor != 6000 || oct.CostMinor != 11000 {
		t.Fatalf("oct pnl=%+v", oct)
	}

	// November only: rev=70000, cost=15000 (entry; pending excluded!) + 6000 (1 month sub) = 21000
	nov, err := svc.VenturePnLOf(v.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}
	if nov.RevenueMinor != 70000 || nov.EntryCostMinor != 15000 || nov.SubscriptionCostMinor != 6000 || nov.CostMinor != 21000 {
		t.Fatalf("nov pnl=%+v", nov)
	}
	if !containsSubstr(nov.Assumptions, "pending") {
		t.Fatalf("expected pending entry warning in Assumptions, got %v", nov.Assumptions)
	}

	// Cross-month Oct..Nov: rev=100000, cost=20000 (entries) + 12000 (2 months sub) = 32000; Dec excluded!
	both, err := svc.VenturePnLOf(v.VentureID, "2026-10-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}
	if both.RevenueMinor != 100000 || both.EntryCostMinor != 20000 || both.SubscriptionCostMinor != 12000 || both.CostMinor != 32000 || both.NetMinor != 68000 {
		t.Fatalf("cross-month pnl=%+v", both)
	}
	// Invalid reversed range rejected.
	if _, err := svc.VenturePnLOf(v.VentureID, "2026-11-30", "2026-10-01"); !errors.Is(err, ErrVentureInvalidRange) {
		t.Fatalf("expected ErrVentureInvalidRange, got %v", err)
	}
	t.Logf("CROSS_MONTH_FILTER_OK oct_net=%d nov_net=%d oct_nov_net=%d", oct.NetMinor, nov.NetMinor, both.NetMinor)
}

// 9. 设备资产摊销（36个月直线摊销）+ 跨事业分摊
func TestVentureAssetAmortizationAndMultiVentureSplit(t *testing.T) {
	st, svc := newVentureFixture(t, nil)
	if err := st.UpsertAsset(model.Asset{
		AssetID:          "ast_mic",
		AssetType:        "other",
		AccountID:        "acct_venture_test",
		AssetClass:       strPtr("self_use"),
		MarketValueMinor: i64Ptr(360000), // ¥3600 => 36个月摊销 = ¥100/月 (10000 分/月)
		Currency:         "CNY",
		ValuationStatus:  "observed",
	}); err != nil {
		t.Fatalf("UpsertAsset: %v", err)
	}

	va, err := svc.CreateVenture(CreateVentureInput{Name: "视频录制", Kind: "content", StartedOn: "2026-01-01"})
	if err != nil {
		t.Fatal(err)
	}
	vb, err := svc.CreateVenture(CreateVentureInput{Name: "播客录制", Kind: "content", StartedOn: "2026-01-01"})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := svc.LinkSubject(va.VentureID, "asset", "ast_mic", "shared", 6000); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.LinkSubject(vb.VentureID, "asset", "ast_mic", "shared", 4000); err != nil {
		t.Fatal(err)
	}

	// 1 month: A = 6000, B = 4000
	pnlA, err := svc.VenturePnLOf(va.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}
	pnlB, err := svc.VenturePnLOf(vb.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatal(err)
	}
	if pnlA.AssetAmortMinor != 6000 || pnlB.AssetAmortMinor != 4000 {
		t.Fatalf("asset amort A=%d B=%d, want 6000 and 4000", pnlA.AssetAmortMinor, pnlB.AssetAmortMinor)
	}
	// Past 36 months (started 2026-01-01 => ends 2028-12-31): 2029-01 amort = 0
	expired, err := svc.VenturePnLOf(va.VentureID, "2029-01-01", "2029-01-31")
	if err != nil {
		t.Fatal(err)
	}
	if expired.AssetAmortMinor != 0 {
		t.Fatalf("expired asset amort=%d, want 0", expired.AssetAmortMinor)
	}
	t.Logf("ASSET_AMORT_OK A=%d B=%d post_36m=%d", pnlA.AssetAmortMinor, pnlB.AssetAmortMinor, expired.AssetAmortMinor)
}

// 10. CRUD（Create/List/Update/Archive/Unlink）+ 外币默认固定汇率折算 + 无汇率多币种诚实拒算
func TestVentureCRUDAndMixedCurrencyHonesty(t *testing.T) {
	_, svc := newVentureFixture(t, []entrySpec{
		{id: "led_cny", date: "2026-11-05", amount: 10000, currency: "CNY", direction: "expense", merchant: "国内云服务"},
		{id: "led_usd", date: "2026-11-06", amount: 2000, currency: "USD", direction: "expense", merchant: "Overseas SaaS"},
		{id: "led_chf", date: "2026-11-07", amount: 1500, currency: "CHF", direction: "expense", merchant: "Swiss Tool"},
	})

	v, err := svc.CreateVenture(CreateVentureInput{
		Name:      "独立产品",
		Kind:      "product",
		StartedOn: "2026-10-01",
	})
	if err != nil {
		t.Fatal(err)
	}
	updated, err := svc.UpdateVenture(UpdateVentureInput{
		VentureID:          v.VentureID,
		Name:               "独立产品 Pro",
		Kind:               "product",
		StartedOn:          "2026-10-01",
		Status:             "paused",
		RevenueTargetMinor: i64Ptr(500000),
		Notes:              strPtr("暂停观察留存"),
	})
	if err != nil || updated.Name != "独立产品 Pro" || updated.Status != "paused" {
		t.Fatalf("UpdateVenture=%+v err=%v", updated, err)
	}

	if _, err := svc.LinkSubject(v.VentureID, "entry", "led_cny", "cost", 10000); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.LinkSubject(v.VentureID, "entry", "led_usd", "cost", 10000); err != nil {
		t.Fatal(err)
	}
	// USD automatically converts via seeded default 720/100 rate: 2000 * 720 / 100 = 14400.
	pnlWithUSD, err := svc.VenturePnLOf(v.VentureID, "2026-11-01", "2026-11-30")
	if err != nil {
		t.Fatalf("VenturePnLOf with default USD FX failed: %v", err)
	}
	if pnlWithUSD.Currency != "CNY" || pnlWithUSD.CostMinor != 24400 || pnlWithUSD.EstimatedFXCount != 1 {
		t.Fatalf("unexpected USD-converted pnl: %+v", pnlWithUSD)
	}

	// CHF has no settlement, no confirmed snapshot, and no default rate -> mixed currency rejected honestly.
	if _, err := svc.LinkSubject(v.VentureID, "entry", "led_chf", "cost", 10000); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.VenturePnLOf(v.VentureID, "2026-11-01", "2026-11-30"); !errors.Is(err, ErrVentureCurrencyMixed) {
		t.Fatalf("expected ErrVentureCurrencyMixed for CHF, got %v", err)
	}

	if err := svc.UnlinkSubject(v.VentureID, "entry", "led_chf"); err != nil {
		t.Fatalf("UnlinkSubject chf: %v", err)
	}
	if err := svc.UnlinkSubject(v.VentureID, "entry", "led_usd"); err != nil {
		t.Fatalf("UnlinkSubject usd: %v", err)
	}
	pnl, err := svc.VenturePnLOf(v.VentureID, "2026-11-01", "2026-11-30")
	if err != nil || pnl.CostMinor != 10000 || pnl.EstimatedFXCount != 0 {
		t.Fatalf("after unlink pnl=%+v err=%v", pnl, err)
	}

	archived, err := svc.ArchiveVenture(v.VentureID)
	if err != nil || archived.Status != "ended" || archived.EndedOn == nil {
		t.Fatalf("ArchiveVenture=%+v err=%v", archived, err)
	}
	list, err := svc.ListVentures()
	if err != nil || len(list) != 1 || list[0].Status != "ended" {
		t.Fatalf("ListVentures=%+v err=%v", list, err)
	}
	t.Logf("CRUD_AND_CURRENCY_OK archived_status=%s ended_on=%s", archived.Status, *archived.EndedOn)
}

func TestVentureMonthlyPnLAndOutputPersistence(t *testing.T) {
	_, svc := newVentureFixture(t, []entrySpec{
		{id: "led_m1_cost", date: "2026-10-12", amount: 12000, currency: "CNY", direction: "expense", merchant: "腾讯云", status: "confirmed"},
		{id: "led_m2_rev", date: "2026-11-18", amount: 45000, currency: "CNY", direction: "income", merchant: "赞助", status: "confirmed"},
		{id: "led_m2_cost", date: "2026-11-20", amount: 15000, currency: "CNY", direction: "expense", merchant: "云存储", status: "confirmed"},
	})
	v, err := svc.CreateVenture(CreateVentureInput{Name: "专栏", Kind: "content", StartedOn: "2026-10-01"})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"led_m1_cost", "led_m2_rev", "led_m2_cost"} {
		role := "cost"
		if id == "led_m2_rev" {
			role = "revenue"
		}
		if _, err := svc.LinkSubject(v.VentureID, "entry", id, role, 10000); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := svc.SetMonthlyOutput(v.VentureID, "2026-11", 3, "篇专栏", "11月正常更新"); err != nil {
		t.Fatalf("SetMonthlyOutput: %v", err)
	}
	series, err := svc.VentureMonthlyPnL(v.VentureID, 3, "2026-11")
	if err != nil {
		t.Fatalf("VentureMonthlyPnL: %v", err)
	}
	if len(series) != 3 {
		t.Fatalf("expected 3 months, got %d", len(series))
	}
	if series[1].Month != "2026-10" || series[1].CostMinor != 12000 || series[1].NetMinor != -12000 {
		t.Fatalf("unexpected Oct point: %+v", series[1])
	}
	if series[2].Month != "2026-11" || series[2].RevenueMinor != 45000 || series[2].CostMinor != 15000 || series[2].CumulativeNetMinor != 18000 {
		t.Fatalf("unexpected Nov point: %+v", series[2])
	}
	if series[2].OutputCount != 3 || series[2].CostPerOutputMinor == nil || *series[2].CostPerOutputMinor != 5000 {
		t.Fatalf("unexpected Nov unit cost: %+v", series[2])
	}
}

func TestVenturePortfolioAnalytics(t *testing.T) {
	// 1. Empty DB returns non-nil slices and zero totals.
	_, emptySvc := newVentureFixture(t, nil)
	emptyAnalytics, err := emptySvc.VenturePortfolioAnalytics(3, "2026-11")
	if err != nil {
		t.Fatalf("empty VenturePortfolioAnalytics: %v", err)
	}
	if emptyAnalytics.AnchorMonth != "2026-11" || emptyAnalytics.Months != 3 ||
		len(emptyAnalytics.MonthlySeries) != 3 || emptyAnalytics.VentureTotals == nil || len(emptyAnalytics.VentureTotals) != 0 ||
		emptyAnalytics.BestMonth != "" || emptyAnalytics.GrandTotalRevenueMinor != 0 {
		t.Fatalf("unexpected empty analytics: %+v", emptyAnalytics)
	}
	for _, m := range emptyAnalytics.MonthlySeries {
		if m.ByVenture == nil || len(m.ByVenture) != 0 {
			t.Fatalf("expected non-nil empty ByVenture for month %s", m.Month)
		}
	}
	if _, err := emptySvc.VenturePortfolioAnalytics(3, "bad-month"); !errors.Is(err, ErrVentureInvalid) {
		t.Fatalf("expected ErrVentureInvalid for bad anchor_month, got %v", err)
	}

	// 2. Multi-venture analytics with USD income auto-converted via default 720/100 rate,
	//    pre-window lifetime revenue, stacked monthly sums, best month, and revenue share_bp.
	_, svc := newVentureFixture(t, []entrySpec{
		// Pre-window entry (2026-08) for Venture A: 50000 CNY revenue (tests lifetime > trailing 3 months!)
		{id: "led_a_aug", date: "2026-08-15", amount: 50000, currency: "CNY", direction: "income", merchant: "早期赞助"},
		// 2026-09: Venture A cost 10000
		{id: "led_a_sep_c", date: "2026-09-10", amount: 10000, currency: "CNY", direction: "expense", merchant: "剪辑外包"},
		// 2026-10: Venture A rev 80000, Venture B USD rev $100 (= 10000 cents * 720/100 = 72000 CNY minor)
		{id: "led_a_oct_r", date: "2026-10-12", amount: 80000, currency: "CNY", direction: "income", merchant: "商单10月"},
		{id: "led_b_oct_usd", date: "2026-10-20", amount: 10000, currency: "USD", direction: "income", merchant: "Stripe SaaS"},
		{id: "led_b_oct_c", date: "2026-10-22", amount: 22000, currency: "CNY", direction: "expense", merchant: "服务器"},
		// 2026-11: Venture A rev 70000, cost 20000; Venture B rev 28000
		{id: "led_a_nov_r", date: "2026-11-08", amount: 70000, currency: "CNY", direction: "income", merchant: "商单11月"},
		{id: "led_a_nov_c", date: "2026-11-12", amount: 20000, currency: "CNY", direction: "expense", merchant: "素材版权"},
		{id: "led_b_nov_r", date: "2026-11-18", amount: 28000, currency: "CNY", direction: "income", merchant: "国内订阅"},
	})

	va, err := svc.CreateVenture(CreateVentureInput{
		Name:               "视频频道",
		Kind:               "content",
		StartedOn:          "2026-09-01", // led_a_aug is earlier -> lifetime must start from 2026-08-15!
		RevenueTargetMinor: i64Ptr(400000),
	})
	if err != nil {
		t.Fatal(err)
	}
	vb, err := svc.CreateVenture(CreateVentureInput{
		Name:      "独立SaaS",
		Kind:      "product",
		StartedOn: "2026-10-01",
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, lk := range []struct{ vid, id, role string }{
		{va.VentureID, "led_a_aug", "revenue"},
		{va.VentureID, "led_a_sep_c", "cost"},
		{va.VentureID, "led_a_oct_r", "revenue"},
		{va.VentureID, "led_a_nov_r", "revenue"},
		{va.VentureID, "led_a_nov_c", "cost"},
		{vb.VentureID, "led_b_oct_usd", "revenue"},
		{vb.VentureID, "led_b_oct_c", "cost"},
		{vb.VentureID, "led_b_nov_r", "revenue"},
	} {
		if _, err := svc.LinkSubject(lk.vid, "entry", lk.id, lk.role, 10000); err != nil {
			t.Fatalf("LinkSubject(%s): %v", lk.id, err)
		}
	}

	got, err := svc.VenturePortfolioAnalytics(3, "2026-11")
	if err != nil {
		t.Fatalf("VenturePortfolioAnalytics: %v", err)
	}

	// Lifetime Venture A: rev = 50000 + 80000 + 70000 = 200000; cost = 10000 + 20000 = 30000; net = 170000
	// Lifetime Venture B: rev = 72000 (USD) + 28000 = 100000; cost = 22000; net = 78000
	// Grand totals: rev = 300000, cost = 52000, net = 248000
	if got.GrandTotalRevenueMinor != 300000 || got.GrandTotalCostMinor != 52000 || got.GrandTotalNetMinor != 248000 {
		t.Fatalf("unexpected grand totals: %+v", got)
	}
	if got.EstimatedFXCount != 1 {
		t.Fatalf("EstimatedFXCount=%d, want 1", got.EstimatedFXCount)
	}
	// Monthly stacked sums (2026-09, 2026-10, 2026-11):
	// 2026-09: rev=0, cost=10000, net=-10000, cumRev=0, cumNet=-10000
	// 2026-10: rev=80000+72000=152000, cost=22000, net=130000, cumRev=152000, cumNet=120000
	// 2026-11: rev=70000+28000=98000, cost=20000, net=78000, cumRev=250000, cumNet=198000
	if got.CurrentMonthRevenueMinor != 98000 || got.PrevMonthRevenueMinor != 152000 {
		t.Fatalf("cur/prev month rev = %d / %d, want 98000 / 152000", got.CurrentMonthRevenueMinor, got.PrevMonthRevenueMinor)
	}
	if got.BestMonth != "2026-10" || got.BestMonthRevenueMinor != 152000 {
		t.Fatalf("best month = %s (%d), want 2026-10 (152000)", got.BestMonth, got.BestMonthRevenueMinor)
	}
	if len(got.MonthlySeries) != 3 {
		t.Fatalf("MonthlySeries len=%d, want 3", len(got.MonthlySeries))
	}
	mOct := got.MonthlySeries[1]
	if mOct.Month != "2026-10" || mOct.TotalRevenueMinor != 152000 || mOct.TotalCostMinor != 22000 || mOct.TotalNetMinor != 130000 || mOct.CumulativeRevenueMinor != 152000 || mOct.CumulativeNetMinor != 120000 {
		t.Fatalf("unexpected Oct portfolio month: %+v", mOct)
	}
	mNov := got.MonthlySeries[2]
	if mNov.Month != "2026-11" || mNov.TotalRevenueMinor != 98000 || mNov.CumulativeRevenueMinor != 250000 || mNov.CumulativeNetMinor != 198000 {
		t.Fatalf("unexpected Nov portfolio month: %+v", mNov)
	}

	// VentureTotals sorted by TotalRevenueMinor desc: Venture A (200000, 6666 bp) then Venture B (100000, 3333 bp)
	if len(got.VentureTotals) != 2 {
		t.Fatalf("VentureTotals len=%d, want 2", len(got.VentureTotals))
	}
	ta, tb := got.VentureTotals[0], got.VentureTotals[1]
	if ta.VentureID != va.VentureID || ta.TotalRevenueMinor != 200000 || ta.ShareBp != 6666 || ta.MarginBp != 8500 || ta.TargetProgressBp != 5000 || !ta.PaidBack || ta.BestMonth != "2026-10" || ta.BestMonthRevenueMinor != 80000 {
		t.Fatalf("unexpected Venture A lifetime summary: %+v", ta)
	}
	if tb.VentureID != vb.VentureID || tb.TotalRevenueMinor != 100000 || tb.ShareBp != 3333 || tb.MarginBp != 7800 || !tb.PaidBack || tb.BestMonth != "2026-10" || tb.BestMonthRevenueMinor != 72000 {
		t.Fatalf("unexpected Venture B lifetime summary: %+v", tb)
	}
	// Active months for Venture A: Aug..Nov = 4 months -> 200000 / 4 = 50000.
	// Active months for Venture B: Oct..Nov = 2 months -> 100000 / 2 = 50000.
	if ta.AvgMonthlyRevenueMinor != 50000 || tb.AvgMonthlyRevenueMinor != 50000 {
		t.Fatalf("unexpected avg monthly rev: A=%d B=%d", ta.AvgMonthlyRevenueMinor, tb.AvgMonthlyRevenueMinor)
	}
}
