import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AssetValuation } from "@/mygo";
import { HoldingsTable, summarizeHoldings } from "./HoldingsTable";

const holding: AssetValuation = {
  asset_id: "fund", name: "宽基指数基金", asset_class: "equity", asset_type: "security",
  liquidity: "T+1", currency: "CNY", market_value_minor: 11640000, cost_minor: null,
  valuation_source: "statement", valuation_status: "observed", valuation_at: "2026-11-20",
  stale_days: 10, stale_after_days: null, goal_id: null, auto_inflow_minor: null,
};

function table(rows: AssetValuation[]) {
  const { totalValue, missingValues } = summarizeHoldings(rows);
  return renderToStaticMarkup(
    <HoldingsTable rows={rows} totalValue={totalValue} partial={missingValues > 0}
      onCheckin={() => {}} onEnterCost={() => {}} />,
  );
}

describe("持仓成本录入入口", () => {
  test("只给真正缺成本的持仓显示具名按钮，与更新净值分别聚焦", () => {
    const html = table([holding, { ...holding, name: "国债", asset_id: "bond", cost_minor: 0 }]);
    const trigger = html.match(/<button[^>]*data-testid="holding-enter-cost"[^>]*>/g) ?? [];
    expect(trigger.length).toBe(1);
    expect(trigger[0]?.includes('aria-label="录入成本 · 宽基指数基金"')).toBe(true);
    expect(trigger[0]?.includes("focus-visible:ring-2")).toBe(true);
    expect(trigger[0]?.includes('aria-haspopup="dialog"')).toBe(true);
    expect(html.includes("待录入")).toBe(false);
    expect(html.match(/>更新净值<\/button>/g)?.length).toBe(2);
  });

  test("外币成本已录入含零但暂未折算时没有录入按钮，缺原币成本时可录入", () => {
    for (const original_cost_minor of [0, 1500]) {
      const html = table([{ ...holding, currency: "USD", original_cost_minor }]);
      expect(html.includes("待折算")).toBe(true);
      expect(html.includes("录入成本")).toBe(false);
    }
    expect(table([{ ...holding, currency: "USD" }]).includes("录入成本")).toBe(true);
  });

  test("补齐成本后按原组合市值恢复盈亏，不重复给入口", () => {
    const saved = { ...holding, cost_minor: 11000000 };
    expect(summarizeHoldings([saved]).unrealized).toBe(640000);
    expect(summarizeHoldings([saved]).costNote).toBe(null);
    expect(table([saved]).includes("录入成本")).toBe(false);
    expect(table([saved]).includes("浮盈亏")).toBe(true);
  });
});
