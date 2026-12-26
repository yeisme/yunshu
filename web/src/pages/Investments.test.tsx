import { describe, expect, test } from "bun:test";
import type { AssetValuation } from "@/mygo";
import { summarizeHoldings } from "@/components/yunshu/investment/HoldingsTable";
import { buildHoldingFilterOptions, resolveActiveHoldingFilter } from "./Investments";

function makeHolding(id: string, assetClass: string, marketValueMinor: number, valuationStatus = "fresh"): AssetValuation {
  return {
    asset_id: id,
    name: id,
    asset_class: assetClass,
    asset_type: "security",
    liquidity: "T+1",
    market_value_minor: marketValueMinor,
    cost_minor: null,
    valuation_source: "quote",
    valuation_at: "2026-11-30",
    stale_after_days: 7,
    stale_days: 0,
    valuation_status: valuationStatus,
    goal_id: null,
    auto_inflow_minor: null,
  };
}

describe("投资页持仓筛选顺序与动态回退", () => {
  test("按配置图例降序生成实际存在的类别，不显示无持仓类别", () => {
    const holdings = [
      makeHolding("h1", "equity", 390000),
      makeHolding("h2", "fixed_income", 610000),
    ];
    const summary = summarizeHoldings(holdings);
    const options = buildHoldingFilterOptions(holdings, summary.alloc);
    expect(options).toEqual([
      { value: "all", label: "全部" },
      { value: "fixed_income", label: "固收" },
      { value: "equity", label: "权益" },
    ]);
    expect(options.some((o) => o.value === "mixed")).toBe(false);
  });

  test("未估值类别仍保留在筛选项尾部，且当前筛选消失时自动退回全部", () => {
    const holdings = [
      makeHolding("h1", "equity", 390000),
      makeHolding("h2", "fixed_income", 610000),
      makeHolding("h3", "mixed", 0, "unavailable"),
    ];
    const summary = summarizeHoldings(holdings);
    const options = buildHoldingFilterOptions(holdings, summary.alloc);
    expect(options.map((o) => o.value)).toEqual(["all", "fixed_income", "equity", "mixed"]);

    expect(resolveActiveHoldingFilter("fixed_income", options)).toBe("fixed_income");
    expect(resolveActiveHoldingFilter("mixed", options)).toBe("mixed");
    const afterRemoveMixed = buildHoldingFilterOptions(holdings.slice(0, 2), summary.alloc);
    expect(resolveActiveHoldingFilter("mixed", afterRemoveMixed)).toBe("all");
  });
});
