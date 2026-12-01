import { describe, expect, test } from "bun:test";
import type { EntryRow } from "@/mygo";
import type { ManagedCategory } from "@/lib/categories";
import type { CategoryMonthPoint } from "@/lib/derive/category-analytics";
import {
  clampInspectorWidth,
  INSPECTOR_MAX_WIDTH,
  INSPECTOR_MIN_WIDTH,
  readInspectorPrefs,
  writeInspectorMode,
  writeInspectorWidth,
} from "./ChartDetailSheet";
import { deriveMonthCategoryDetail } from "./sidebar/MonthCategoryDetailPanel";

function makeMockStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function makeRow(partial: Partial<EntryRow> & Pick<EntryRow, "entry_id" | "business_date" | "amount_minor">): EntryRow {
  return {
    entry_id: partial.entry_id,
    business_date: partial.business_date,
    occurred_at: partial.occurred_at ?? `${partial.business_date}T12:00:00+08:00`,
    merchant_name: partial.merchant_name === undefined ? "测试商户" : partial.merchant_name,
    category_id: partial.category_id === undefined ? "cat_food" : partial.category_id,
    category_name: partial.category_name ?? "餐饮美食",
    account_name: partial.account_name ?? "招商银行",
    amount_minor: partial.amount_minor,
    currency: partial.currency ?? "CNY",
    direction: partial.direction ?? "expense",
    status: partial.status ?? "confirmed",
    pending_reason: partial.pending_reason ?? null,
    source_ref_count: partial.source_ref_count ?? 0,
    revision: partial.revision ?? 1,
  };
}

describe("ChartDetailSheet inspector preferences", () => {
  test("clampInspectorWidth clamps to [400, 920] and handles non-finite inputs", () => {
    expect(clampInspectorWidth(200)).toBe(INSPECTOR_MIN_WIDTH);
    expect(clampInspectorWidth(400)).toBe(400);
    expect(clampInspectorWidth(679.6)).toBe(680);
    expect(clampInspectorWidth(920)).toBe(920);
    expect(clampInspectorWidth(1280)).toBe(INSPECTOR_MAX_WIDTH);
    expect(clampInspectorWidth(Number.NaN)).toBe(INSPECTOR_MIN_WIDTH);
    expect(clampInspectorWidth(Number.POSITIVE_INFINITY)).toBe(INSPECTOR_MIN_WIDTH);
  });

  test("readInspectorPrefs defaults to { mode: 'docked', widthPx: null } on empty or corrupt storage", () => {
    expect(readInspectorPrefs(null)).toEqual({ mode: "docked", widthPx: null });
    expect(readInspectorPrefs(makeMockStorage())).toEqual({ mode: "docked", widthPx: null });
    expect(
      readInspectorPrefs(
        makeMockStorage({
          "yunshu.inspector.mode": "unknown",
          "yunshu.inspector.widthPx": "not-a-number",
        }),
      ),
    ).toEqual({ mode: "docked", widthPx: null });
  });

  test("writeInspectorWidth and writeInspectorMode persist, clamp, and reset cleanly", () => {
    const storage = makeMockStorage();

    expect(writeInspectorWidth(680, storage)).toBe(680);
    expect(writeInspectorMode("floating", storage)).toBe("floating");
    expect(readInspectorPrefs(storage)).toEqual({ mode: "floating", widthPx: 680 });

    expect(writeInspectorWidth(1500, storage)).toBe(920);
    expect(readInspectorPrefs(storage)).toEqual({ mode: "floating", widthPx: 920 });

    expect(writeInspectorWidth(null, storage)).toBe(null);
    expect(writeInspectorMode("docked", storage)).toBe("docked");
    expect(readInspectorPrefs(storage)).toEqual({ mode: "docked", widthPx: null });
  });
});

describe("deriveMonthCategoryDetail", () => {
  const categories: Pick<ManagedCategory, "category_id" | "name" | "icon_key">[] = [
    { category_id: "cat_housing", name: "居住房租", icon_key: "housing" },
    { category_id: "cat_food", name: "餐饮美食", icon_key: "food" },
    { category_id: "cat_transport", name: "交通出行", icon_key: "transport" },
  ];

  const months: CategoryMonthPoint[] = [
    {
      month: "2026-07",
      label: "7月",
      covered: true,
      totalMinor: 300000,
      byCategory: { cat_housing: 200000, cat_food: 100000 },
      entryCount: 4,
    },
    {
      month: "2026-08",
      label: "8月",
      covered: false,
      totalMinor: null,
      byCategory: {},
      entryCount: 0,
    },
    {
      month: "2026-09",
      label: "9月",
      covered: true,
      totalMinor: 450000,
      byCategory: { cat_housing: 250000, cat_food: 150000, uncategorized: 50000 },
      entryCount: 5,
    },
  ];

  test("derives MoM delta against nearest previous covered month, ranking with uncategorized, and top 3 merchants", () => {
    const rows: EntryRow[] = [
      makeRow({
        entry_id: "e1",
        business_date: "2026-09-01",
        amount_minor: 250000,
        category_id: "cat_housing",
        category_name: "居住房租",
        merchant_name: "自如租房",
      }),
      makeRow({
        entry_id: "e2",
        business_date: "2026-09-05",
        amount_minor: 90000,
        category_id: "cat_food",
        category_name: "餐饮美食",
        merchant_name: "盒马鲜生",
      }),
      makeRow({
        entry_id: "e3",
        business_date: "2026-09-12",
        amount_minor: 60000,
        category_id: "cat_food",
        category_name: "餐饮美食",
        merchant_name: "星巴克",
      }),
      makeRow({
        entry_id: "e4",
        business_date: "2026-09-18",
        amount_minor: 50000,
        category_id: null,
        category_name: "",
        merchant_name: "杂项门店",
      }),
      makeRow({
        entry_id: "e5",
        business_date: "2026-09-20",
        amount_minor: 15000,
        category_id: "cat_transport",
        category_name: "交通出行",
        merchant_name: "滴滴出行",
      }),
      // Pending / voided / other month / opposite direction must be excluded
      makeRow({
        entry_id: "e_pending",
        business_date: "2026-09-21",
        amount_minor: 999900,
        status: "pending",
        merchant_name: "不应计入商户",
      }),
      makeRow({
        entry_id: "e_income",
        business_date: "2026-09-22",
        amount_minor: 888800,
        direction: "income",
        merchant_name: "工资入账",
      }),
    ];

    const detail = deriveMonthCategoryDetail({
      month: months[2]!,
      months,
      allRows: rows,
      categories,
      direction: "expense",
    });

    expect(detail.covered).toBe(true);
    expect(detail.totalMinor).toBe(465000);
    expect(detail.entryCount).toBe(5);
    expect(detail.avgTicketMinor).toBe(93000);

    // Skips uncovered 2026-08 and compares against 2026-07 (300000)
    expect(detail.prevMonth).toBe("2026-07");
    expect(detail.prevTotalMinor).toBe(300000);
    expect(detail.momDeltaMinor).toBe(165000);
    expect(Math.abs((detail.momDeltaRatio ?? 0) - 0.55) < 1e-6).toBe(true);

    // Categories sorted descending including uncategorized
    expect(detail.topCategory?.categoryId).toBe("cat_housing");
    expect(detail.categories.map((c) => c.categoryId)).toEqual([
      "cat_housing",
      "cat_food",
      "uncategorized",
      "cat_transport",
    ]);
    const uncat = detail.categories.find((c) => c.categoryId === "uncategorized");
    expect(uncat?.name).toBe("未归类");
    expect(uncat?.amountMinor).toBe(50000);

    const food = detail.categories.find((c) => c.categoryId === "cat_food");
    expect(food?.count).toBe(2);
    expect(food?.deltaMinor).toBe(50000);
    expect(Math.abs((food?.deltaRatio ?? 0) - 0.5) < 1e-6).toBe(true);

    // Top 3 merchants
    expect(detail.topMerchants.map((m) => m.merchant)).toEqual(["自如租房", "盒马鲜生", "星巴克"]);
    expect(detail.topMerchants[0]?.primaryCategoryName).toBe("居住房租");
    expect(detail.recentMonths.length).toBe(3);
    expect(detail.recentMonths[2]?.isCurrent).toBe(true);
  });

  test("returns honest uncovered state without fabricating zero totals", () => {
    const detail = deriveMonthCategoryDetail({
      month: months[1]!,
      months,
      allRows: [],
      categories,
      direction: "expense",
    });

    expect(detail.covered).toBe(false);
    expect(detail.categories).toEqual([]);
    expect(detail.topMerchants).toEqual([]);
    expect(detail.momDeltaMinor).toBe(null);
    expect(detail.prevMonth).toBe("2026-07");
  });
});
