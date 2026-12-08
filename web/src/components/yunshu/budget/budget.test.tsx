import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { type BudgetProgress, type BudgetStatusReport } from "@/mygo";
import { buildBudgetRequest, type BudgetDraft } from "./BudgetFormDialog";
import { BudgetRolloverDetails, previousMonth } from "./BudgetManagementSection";
import { BudgetProgressStrip, BudgetUsage, budgetStatusStyle } from "./BudgetProgressStrip";

const draft: BudgetDraft = { scope: "overall", category: "", month: "default", amount: "1,200.01", threshold: "80", enabled: true };
const overall: BudgetProgress = { budget_id: "overall", scope: "overall", category_id: "", category_name: "", month: "2026-12", currency: "CNY", rollover_mode: "none", limit_minor: 10000, carryover_minor: 0, effective_limit_minor: 10000, spent_minor: 12501,
  remaining_minor: -2501, daily_remaining_minor: 0, usage_bp: 12501, warn_pct: 80, enabled: true, status: "exceeded" };
const report: BudgetStatusReport = { month: "2026-12", overall, categories: [], exceeded_count: 1, warning_count: 2, days_remaining: 12, days_elapsed: 19, days_in_month: 31, estimated_fx_count: 0 };

describe("budget settings", () => {
  test("previousMonth handles January rollover and rejects invalid months", () => {
    expect(previousMonth("2026-12")).toBe("2026-11");
    expect(previousMonth("2026-01")).toBe("2025-12");
    expect(previousMonth("0100-01")).toBe("0099-12");
    for (const invalid of ["invalid", "2026-00", "2026-13", "2026-2", "0000-01", ""]) {
      expect(previousMonth(invalid)).toBe("");
    }
  });

  test("sends exact integer fen, recurring or specific months, scope and enabled flag", () => {
    expect(buildBudgetRequest(draft)).toEqual({ scope: "overall", category_id: "", month: "default", currency: "CNY", rollover_mode: "none", limit_minor: 120001, warn_pct: 80, enabled: true });
    expect(buildBudgetRequest({ ...draft, scope: "category", category: "food", month: "2026-12", amount: "0.29", threshold: "50", enabled: false }))
      .toEqual({ scope: "category", category_id: "food", month: "2026-12", currency: "CNY", rollover_mode: "none", limit_minor: 29, warn_pct: 50, enabled: false });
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

  test("accepts both rollover strategies and defaults an omitted or empty selection to monthly reset", () => {
    for (const rolloverMode of [undefined, "", "none", "carry_surplus"]) {
      const request = buildBudgetRequest({ ...draft, rolloverMode });
      expect([request.currency, request.rollover_mode]).toEqual(["CNY", rolloverMode || "none"]);
    }
    let message = "";
    try { buildBudgetRequest({ ...draft, rolloverMode: "invalid" }); } catch (error) { message = (error as Error).message; }
    expect(message.includes("结转策略")).toBe(true);
  });

  test("shows the rollover strategy on inactive rows and the reported limits on active rows", () => {
    const item = { ...overall, rollover_mode: "carry_surplus" };
    const progress = { ...item, carryover_minor: 5029, effective_limit_minor: 15029 };
    const render = (row?: BudgetProgress) => renderToStaticMarkup(<BudgetRolloverDetails item={item} progress={row} />).replace(/<[^>]+>/g, "");
    const active = render(progress);
    for (const value of ["结余滚入", "月度限额 ¥100.00", "含上月结转 +¥50.29", "本月有效限额 ¥150.29"]) {
      expect(active.includes(value)).toBe(true);
    }
    for (const row of [undefined, item]) {
      expect(render(row).includes("结余滚入")).toBe(true);
      expect(render(row).includes("含上月结转")).toBe(false);
    }
    expect(renderToStaticMarkup(<BudgetRolloverDetails item={overall} progress={overall} />)).toBe("");
  });

  test("projects backend classifications and preserves unknown status", () => {
    expect(["ok", "warning", "exceeded", "unknown"].map((status) => budgetStatusStyle(status).label)).toEqual(["正常", "接近上限", "已超支", "状态未知"]);
  });

  test("server-rendered strip uses reported amounts, clamping only the bar", () => {
    const html = renderToStaticMarkup(<BudgetProgressStrip report={report} onConfigure={() => {}} />);
    for (const value of ["¥125.01", "¥100.00", "剩余日均", "¥0.00", 'aria-valuenow="100"', 'aria-valuetext="125.01%"']) expect(html.includes(value)).toBe(true);
    const refund = renderToStaticMarkup(<BudgetUsage progress={{ ...overall, spent_minor: -100, usage_bp: -100, status: "ok" }} />);
    expect(refund.includes('aria-valuenow="0"')).toBe(true);
    expect(refund.includes('aria-valuetext="-1%"')).toBe(true);
    const empty = renderToStaticMarkup(<BudgetProgressStrip report={{ ...report, overall: null, warning_count: 0, exceeded_count: 0 }} onConfigure={() => {}} />);
    expect(empty.includes("设置本月预算")).toBe(true);
    expect(empty.includes("progressbar")).toBe(false);
  });

  test("strip header shows nonzero counts alongside the settings action, including category-only reports", () => {
    for (const [exceeded_count, warning_count] of [[1, 2], [1, 0], [0, 2], [0, 0]] as const) {
      const html = renderToStaticMarkup(<BudgetProgressStrip report={{ ...report, exceeded_count, warning_count,
        overall: exceeded_count === 0 && warning_count > 0 ? null : overall }} onConfigure={() => {}} />);
      const header = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)?.[1] ?? "";
      expect(header.includes("设置本月预算")).toBe(true);
      expect(header.includes("超支 1 项")).toBe(exceeded_count > 0);
      expect(header.includes("预警 2 项")).toBe(warning_count > 0);
      expect(header.includes("正常")).toBe(exceeded_count === 0 && warning_count === 0);
      expect(html.includes("0 项")).toBe(false);
    }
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
