import { describe, expect, test } from "bun:test";
import type { EntryRow } from "@/mygo";
import { buildCashFlowSankey } from "./cashflow-sankey";

function makeEntry(overrides: Partial<EntryRow>): EntryRow {
  return {
    entry_id: "led_test",
    business_date: "2026-11-15",
    occurred_at: "2026-11-15T10:00:00+08:00",
    merchant_name: "测试商户",
    category_id: "cat_food",
    category_name: "餐饮",
    account_name: "招商银行",
    amount_minor: 10000,
    currency: "CNY",
    direction: "expense",
    status: "confirmed",
    pending_reason: null,
    source_ref_count: 1,
    revision: 1,
    ...overrides,
  };
}

describe("buildCashFlowSankey", () => {
  test("builds 3-layer income -> account -> expense DAG and excludes pending entries", () => {
    const entries: EntryRow[] = [
      makeEntry({ entry_id: "1", direction: "income", category_name: "工资薪金", account_name: "招商银行", amount_minor: 2000000 }),
      makeEntry({ entry_id: "2", direction: "expense", category_name: "餐饮", account_name: "招商银行", amount_minor: 35000 }),
      makeEntry({ entry_id: "3", direction: "expense", category_name: "居住", account_name: "招商银行", amount_minor: 500000 }),
      makeEntry({ entry_id: "4", direction: "expense", status: "pending", category_name: "未确认", account_name: "招商银行", amount_minor: 99999 }),
    ];
    const model = buildCashFlowSankey(entries);
    expect(model.mode).toBe("income_to_expense");
    expect(model.totalIncomeMinor).toBe(2000000);
    expect(model.totalExpenseMinor).toBe(535000);
    expect(model.entryCount).toBe(3);

    const surplusLink = model.links.find((l) => l.target === "当期账户留存");
    expect(surplusLink?.valueMinor).toBe(1465000);
  });

  test("honestly falls back to account -> category when no confirmed income exists", () => {
    const entries: EntryRow[] = [
      makeEntry({ entry_id: "1", direction: "expense", category_name: "咖啡", account_name: "微信零钱", amount_minor: 3200 }),
      makeEntry({ entry_id: "2", direction: "expense", category_name: "交通", account_name: "微信零钱", amount_minor: 1500 }),
    ];
    const model = buildCashFlowSankey(entries);
    expect(model.mode).toBe("account_to_category");
    expect(model.totalIncomeMinor).toBe(0);
    expect(model.totalExpenseMinor).toBe(4700);
    expect(model.links.length).toBe(2);
    expect(model.nodes.some((n) => n.layer === "income")).toBe(false);
  });

  test("returns empty mode when no confirmed entries exist", () => {
    const model = buildCashFlowSankey([]);
    expect(model.mode).toBe("empty");
    expect(model.nodes).toEqual([]);
    expect(model.links).toEqual([]);
  });
});
