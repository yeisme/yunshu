import { describe, expect, test } from "bun:test";
import type { EntryRow, Source } from "@/mygo";
import {


  createCategory,
  getManagedCategories,


  SEED_SYSTEM_CATEGORIES
} from "@/lib/categories";
import {
  categoryCurrencyScope,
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

  test("omits synthetic steady filler signal for sparse single-entry categories", () => {
    const sparseRows: EntryRow[] = [
      mkRow({
        entry_id: "led_cloud_1",
        business_date: "2026-11-12",
        amount_minor: 33200,
        category_id: "cat_subscription",
        category_name: "订阅服务",
        merchant_name: "Cloudflare",
      }),
    ];
    const suite = deriveCategoryAnalyticsSuite({
      rows: sparseRows,
      categories: [...SEED_SYSTEM_CATEGORIES],
      sources: SOURCES,
      asOf: "2026-11-27",
      rangeKey: "3m",
      direction: "expense",
    });
    const drill = deriveCategoryDrilldownAnalytics({
      categoryId: "cat_subscription",
      suite,
      rows: sparseRows,
      categories: [...SEED_SYSTEM_CATEGORIES],
      sources: SOURCES,
      asOf: "2026-11-27",
    });

    expect(drill.entryCount).toBe(1);
    expect(drill.signals).toEqual([]);
    expect(drill.signals.some((s) => s.id === "steady" || s.title.includes("平稳"))).toBe(false);
  });

  test("emits factual merchant concentration signal only with at least 3 confirmed entries", () => {
    const twoRows: EntryRow[] = [
      mkRow({ entry_id: "m1", business_date: "2026-11-05", amount_minor: 5000, category_id: "cat_food", merchant_name: "星巴克" }),
      mkRow({ entry_id: "m2", business_date: "2026-11-12", amount_minor: 5000, category_id: "cat_food", merchant_name: "星巴克" }),
    ];
    const twoSuite = deriveCategoryAnalyticsSuite({
      rows: twoRows,
      categories: [...SEED_SYSTEM_CATEGORIES],
      sources: SOURCES,
      asOf: "2026-11-27",
      rangeKey: "3m",
      direction: "expense",
    });
    const twoDrill = deriveCategoryDrilldownAnalytics({
      categoryId: "cat_food",
      suite: twoSuite,
      rows: twoRows,
      categories: [...SEED_SYSTEM_CATEGORIES],
      sources: SOURCES,
      asOf: "2026-11-27",
    });
    expect(twoDrill.signals.some((s) => s.id === "merchant-concentration")).toBe(false);

    const threeRows: EntryRow[] = [
      ...twoRows,
      mkRow({ entry_id: "m3", business_date: "2026-11-19", amount_minor: 5000, category_id: "cat_food", merchant_name: "星巴克" }),
    ];
    const threeSuite = deriveCategoryAnalyticsSuite({
      rows: threeRows,
      categories: [...SEED_SYSTEM_CATEGORIES],
      sources: SOURCES,
      asOf: "2026-11-27",
      rangeKey: "3m",
      direction: "expense",
    });
    const threeDrill = deriveCategoryDrilldownAnalytics({
      categoryId: "cat_food",
      suite: threeSuite,
      rows: threeRows,
      categories: [...SEED_SYSTEM_CATEGORIES],
      sources: SOURCES,
      asOf: "2026-11-27",
    });
    expect(threeDrill.signals.some((s) => s.id === "merchant-concentration")).toBe(true);
  });
});

describe("category store CRUD, optimistic locking & merge projection", () => {
  test("a category write cannot succeed without a SQLite binding", async () => {
    const before = getManagedCategories();
    let failed = false;
    try {
      await createCategory({ idempotency_key: "missing-store", name: "测试分类" }, {});
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(getManagedCategories()).toEqual(before);
  });
});

test("currency selection partitions income, spending, comparisons and CNY budget references", () => {
  const rows = [
    mkRow({ entry_id: "c", business_date: "2026-11-02", amount_minor: 3980 }),
    mkRow({ entry_id: "jp", business_date: "2026-11-03", currency: "JPY", amount_minor: 8200 }),
    mkRow({ entry_id: "prev", business_date: "2026-10-03", currency: "JPY", amount_minor: 4900 }),
    mkRow({ entry_id: "pending", business_date: "2026-11-02", currency: "JPY", amount_minor: 980, status: "pending" }),
    mkRow({ entry_id: "pay", business_date: "2026-11-01", currency: "USD", amount_minor: 5600, direction: "income" }),
  ];
  const categories = SEED_SYSTEM_CATEGORIES.map(c => ({ ...c, monthly_budget_minor: 7000 }));
  const select = (code: string) => categoryCurrencyScope(rows, categories, "mtd", "2026-11-27", code);
  expect(select("EUR").currency).toBe("CNY");
  expect(select("CNY").rows.map(r => r.entry_id)).toEqual(["c"]);
  expect(select("CNY").categories[0]?.monthly_budget_minor).toBe(7000);
  const scope = select("JPY");
  expect(scope.inRange.map(r => r.entry_id)).toEqual(["c", "jp", "pending", "pay"]);
  expect(scope.rows.map(r => r.entry_id)).toEqual(["jp", "prev", "pending"]);
  expect(scope.categories.every(c => c.monthly_budget_minor === null)).toBe(true);
  const suite = deriveCategoryAnalyticsSuite({ ...scope, asOf: "2026-11-27", sources: SOURCES, rangeKey: "mtd", direction: "expense" });
  expect(suite.currency).toBe("JPY");
  expect(suite.totalConfirmedMinor).toBe(8200);
  expect(suite.totalDeltaMinor).toBe(3300);
  expect(suite.pendingMinor).toBe(980);
  expect(select("USD").rows.length).toBe(1);
});
