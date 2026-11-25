import { describe, expect, test } from "bun:test";
import type { EntryRow, Source } from "@/mygo";
import {
  applyCategoryProjections,
  archiveCategory,
  createCategory,
  getManagedCategories,
  mergeCategory,
  resetCategoryStoreForTest,
  restoreCategory,
  SEED_SYSTEM_CATEGORIES,
  updateCategory,
} from "@/lib/categories";
import {
  deriveCategoryAnalyticsSuite,
  deriveCategoryDrilldownAnalytics,
} from "./category-analytics";

const SOURCES: Source[] = [
  {
    source_id: "src_cmb",
    name: "招商银行账单",
    source_type: "csv",
    last_success_at: "2026-11-27T10:00:00+08:00",
    coverage_start: "2026-09-01",
    coverage_end: "2026-11-27",
    status: "active",
  },
];

function mkRow(partial: Partial<EntryRow> & { entry_id: string; business_date: string; amount_minor: number }): EntryRow {
  return {
    occurred_at: `${partial.business_date}T12:00:00+08:00`,
    merchant_name: "默认商户",
    category_id: "cat_food",
    category_name: "餐饮",
    account_name: "招商银行储蓄卡",
    currency: "CNY",
    direction: "expense",
    status: "confirmed",
    pending_reason: null,
    source_ref_count: 1,
    revision: 1,
    ...partial,
  };
}

describe("deriveCategoryAnalyticsSuite", () => {
  const sampleRows: EntryRow[] = [
    mkRow({ entry_id: "led_1", business_date: "2026-11-02", amount_minor: 380000, category_id: "cat_housing", category_name: "居住", merchant_name: "自如" }),
    mkRow({ entry_id: "led_2", business_date: "2026-11-08", amount_minor: 12000, category_id: "cat_food", category_name: "餐饮", merchant_name: "盒马鲜生" }),
    mkRow({ entry_id: "led_3", business_date: "2026-11-15", amount_minor: 8000, category_id: "cat_food", category_name: "餐饮", merchant_name: "星巴克" }),
    mkRow({ entry_id: "led_4", business_date: "2026-11-20", amount_minor: 5000, category_id: null, category_name: "未归类", merchant_name: "路边摊" }),
    // 待确认不计入已确认总额
    mkRow({ entry_id: "led_5", business_date: "2026-11-21", amount_minor: 99900, category_id: "cat_shopping", category_name: "购物", status: "pending", pending_reason: "missing_evidence" }),
    // 已作废完全忽略
    mkRow({ entry_id: "led_6", business_date: "2026-11-22", amount_minor: 50000, category_id: "cat_food", category_name: "餐饮", status: "voided" }),
    // 上月同期数据（用于环比）
    mkRow({ entry_id: "led_7", business_date: "2026-10-02", amount_minor: 380000, category_id: "cat_housing", category_name: "居住", merchant_name: "自如" }),
    mkRow({ entry_id: "led_8", business_date: "2026-10-10", amount_minor: 10000, category_id: "cat_food", category_name: "餐饮", merchant_name: "盒马鲜生" }),
  ];

  test("pure int64 confirmed totals, pending exclusion, Pareto, and gap months = null", () => {
    const suite = deriveCategoryAnalyticsSuite({
      rows: sampleRows,
      categories: [...SEED_SYSTEM_CATEGORIES],
      sources: SOURCES,
      asOf: "2026-11-27",
      rangeKey: "mtd",
      direction: "expense",
    });

    // 380000 + 12000 + 8000 + 5000 = 405000 (pending 99900 & voided 50000 excluded)
    expect(suite.totalConfirmedMinor).toBe(405000);
    expect(suite.pendingCount).toBe(1);
    expect(suite.pendingMinor).toBe(99900);
    expect(suite.uncategorizedMinor).toBe(5000);
    expect(suite.uncategorizedCount).toBe(1);
    expect(suite.prevComparable).toBe(true);
    expect(suite.prevTotalMinor).toBe(390000);
    expect(suite.totalDeltaMinor).toBe(15000);

    // 居住 380000 / 405000 = 93.8% -> pareto80Count = 1
    expect(suite.pareto80Count).toBe(1);
    expect(suite.breakdown[0]?.categoryId).toBe("cat_housing");
    expect(suite.breakdown[1]?.categoryId).toBe("cat_food");
    expect(suite.breakdown[1]?.deltaMinor).toBe(10000); // 20000 vs 10000

    // 来源覆盖从 2026-09-01 开始，2026-06/07/08 必须是缺口 null 而非 0
    const june = suite.monthlyTrend.months.find((m) => m.month === "2026-06");
    expect(june?.covered).toBe(false);
    expect(june?.totalMinor).toBe(null);
    expect(suite.monthlyTrend.hasGapMonth).toBe(true);

    // 周日消费（2026-11-08 和 2026-11-15 均为周日）
    const foodHeat = suite.weekdayHeatmap.rows.find((r) => r.categoryId === "cat_food");
    expect(foodHeat?.weekendMinor).toBe(20000);
    expect(foodHeat?.weekendRatio).toBe(1);

    // 单类下钻
    const drill = deriveCategoryDrilldownAnalytics({
      categoryId: "cat_food",
      suite,
      rows: sampleRows,
      categories: [...SEED_SYSTEM_CATEGORIES],
      sources: SOURCES,
      asOf: "2026-11-27",
    });
    expect(drill.rank).toBe(2);
    expect(drill.avgTicketMinor).toBe(10000);
    expect(drill.topMerchants[0]?.merchant).toBe("盒马鲜生");
  });
});

describe("category store CRUD, optimistic locking & merge projection", () => {
  test("create, replay, conflict, rename, archive/restore, merge with projections", async () => {
    resetCategoryStoreForTest();
    const ctx = { dataset: "demo" };

    const created = await createCategory(
      { idempotency_key: "test_cat_create_1", name: "咖啡茶饮", kind: "expense", icon_key: "coffee" },
      ctx,
    );
    expect(created.revision).toBe(1);
    expect(created.idempotent_replay).toBe(false);

    // 幂等重放
    const replayed = await createCategory(
      { idempotency_key: "test_cat_create_1", name: "咖啡茶饮", kind: "expense", icon_key: "coffee" },
      ctx,
    );
    expect(replayed.idempotent_replay).toBe(true);
    expect(replayed.category_id).toBe(created.category_id);

    const expectRejectCode = async (p: Promise<unknown>, code: string) => {
      let caught = "";
      try {
        await p;
      } catch (e) {
        caught = e instanceof Error ? e.message : String(e);
      }
      expect(caught.includes(code)).toBe(true);
    };

    // 幂等键冲突
    await expectRejectCode(
      createCategory({ idempotency_key: "test_cat_create_1", name: "宠物", kind: "expense" }, ctx),
      "YUNSHU_IDEMPOTENCY_CONFLICT",
    );

    // 重命名 + 乐观锁校验
    const updated = await updateCategory(
      created.category_id,
      { idempotency_key: "test_cat_upd_1", expected_revision: 1, name: "手冲咖啡" },
      ctx,
    );
    expect(updated.revision).toBe(2);

    await expectRejectCode(
      updateCategory(created.category_id, { idempotency_key: "test_cat_upd_stale", expected_revision: 1, name: "冲突名" }, ctx),
      "YUNSHU_REVISION_CONFLICT",
    );

    // 系统分类不可归档
    await expectRejectCode(
      archiveCategory("cat_food", { idempotency_key: "test_sys_arch", expected_revision: 1 }, ctx),
      "YUNSHU_PERMISSION_DENIED",
    );

    // 归档 & 恢复自定义分类
    const archived = await archiveCategory(
      created.category_id,
      { idempotency_key: "test_usr_arch", expected_revision: 2 },
      ctx,
    );
    expect(archived.status).toBe("archived");
    expect(archived.revision).toBe(3);

    const restored = await restoreCategory(
      created.category_id,
      { idempotency_key: "test_usr_rest", expected_revision: 3 },
      ctx,
    );
    expect(restored.status).toBe("active");
    expect(restored.revision).toBe(4);

    // 合并迁移账目并投影
    const rows: EntryRow[] = [
      mkRow({ entry_id: "led_m1", business_date: "2026-11-10", amount_minor: 3600, category_id: created.category_id, category_name: "手冲咖啡" }),
    ];
    const merged = await mergeCategory(
      created.category_id,
      { idempotency_key: "test_usr_merge", expected_revision: 4, target_category_id: "cat_food" },
      { dataset: "demo", allRows: rows },
    );
    expect(merged.migrated_entry_count).toBe(1);
    expect(merged.migrated_confirmed_count).toBe(1);
    expect(merged.status).toBe("archived");

    const projected = applyCategoryProjections(rows, "demo");
    expect(projected[0]?.category_id).toBe("cat_food");
    expect(projected[0]?.category_name).toBe("餐饮");
    expect(getManagedCategories("demo").find((c) => c.category_id === created.category_id)?.status).toBe("archived");
  });
});
