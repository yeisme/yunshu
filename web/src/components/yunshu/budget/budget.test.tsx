import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { type BudgetProgress, type BudgetStatusReport } from "@/mygo";
import { buildBudgetRequest, type BudgetDraft } from "./BudgetFormDialog";
import { BudgetProgressStrip, BudgetUsage, budgetStatusStyle } from "./BudgetProgressStrip";

const draft: BudgetDraft = { scope: "overall", category: "", month: "default", amount: "1,200.01", threshold: "80", enabled: true };
const overall: BudgetProgress = { budget_id: "overall", scope: "overall", category_id: "", category_name: "", month: "2026-12", limit_minor: 10000, spent_minor: 12501,
  remaining_minor: -2501, daily_remaining_minor: 0, usage_bp: 12501, warn_pct: 80, enabled: true, status: "exceeded" };
const report: BudgetStatusReport = { month: "2026-12", overall, categories: [], exceeded_count: 1, warning_count: 2, days_remaining: 12, days_elapsed: 19, days_in_month: 31, estimated_fx_count: 0 };

describe("budget settings", () => {
  test("sends exact integer fen, recurring or specific months, scope and enabled flag", () => {
    expect(buildBudgetRequest(draft)).toEqual({ scope: "overall", category_id: "", month: "default", limit_minor: 120001, warn_pct: 80, enabled: true });
    expect(buildBudgetRequest({ ...draft, scope: "category", category: "food", month: "2026-12", amount: "0.29", threshold: "50", enabled: false }))
      .toEqual({ scope: "category", category_id: "food", month: "2026-12", limit_minor: 29, warn_pct: 50, enabled: false });
    expect(buildBudgetRequest({ ...draft, amount: "90071992547409.91", threshold: "100" }).limit_minor).toBe(Number.MAX_SAFE_INTEGER);
    expect(buildBudgetRequest({ ...draft, category: "food", amount: "1" }).category_id).toBe("");
    expect(buildBudgetRequest({ ...draft, amount: "1" }).limit_minor).toBe(100);
  });

  test("rejects unsafe, incomplete and ambiguous budget settings", () => {
    for (const change of [
      ...["0", "-1", "2.001", "1e2", "90071992547409.92", "1,2", "USD 500", ""].map((amount) => ({ amount })),
      ...["49", "101", "75.5", ""].map((threshold) => ({ threshold })),
      ...["2026-13", "2026-2", ""].map((month) => ({ month })), { scope: "category" }, { scope: "other" },
    ]) {
      let rejected = false;
      try { buildBudgetRequest({ ...draft, ...change }); } catch { rejected = true; }
      expect(rejected).toBe(true);
    }
  });

  test("projects backend classifications and preserves unknown status", () => {
    expect(["ok", "warning", "exceeded", "unknown"].map((status) => budgetStatusStyle(status).label)).toEqual(["正常", "接近上限", "已超支", "状态未知"]);
  });

  test("server-rendered strip uses reported amounts and counts, clamping only the bar", () => {
    const html = renderToStaticMarkup(<BudgetProgressStrip report={report} onConfigure={() => {}} />);
    for (const value of ["¥125.01", "¥100.00", "剩余日均", "¥0.00", "已超支 1 项", "接近上限 2 项", 'aria-valuenow="100"', 'aria-valuetext="125.01%"']) expect(html.includes(value)).toBe(true);
    const refund = renderToStaticMarkup(<BudgetUsage progress={{ ...overall, spent_minor: -100, usage_bp: -100, status: "ok" }} />);
    expect(refund.includes('aria-valuenow="0"')).toBe(true);
    expect(refund.includes('aria-valuetext="-1%"')).toBe(true);
    const empty = renderToStaticMarkup(<BudgetProgressStrip report={{ ...report, overall: null }} onConfigure={() => {}} />);
    expect(empty.includes("设置本月预算")).toBe(true);
    expect(empty.includes("progressbar")).toBe(false);
  });

  test("budget surfaces use token colors, tiered dialogs and static loading states", async () => {
    for (const name of ["BudgetFormDialog", "BudgetManagementSection", "BudgetProgressStrip"]) {
      const src = await (await fetch(new URL(name + ".tsx", import.meta.url))).text();
      expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
      expect(src.includes("animate-" + "spin") || src.includes("Loader" + "2")).toBe(false);
      expect(src.includes("sm:" + "max-w-")).toBe(false);
      if (name === "BudgetFormDialog") expect(src.includes('<DialogContent size="md"')).toBe(true);
    }
  });
});
