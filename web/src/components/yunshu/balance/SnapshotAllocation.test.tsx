import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import type { AssetValuation, NetWorthPoint } from "@/mygo";
import { AllocationModeSwitch, annualPair, hasSnapshotHistory, SnapshotAllocation, SnapshotBasis } from "./SnapshotAllocation";

function point(d: string): NetWorthPoint {
  return {
    d, nw_minor: 10000, assets_minor: 10000, liabilities_minor: 0, cash_minor: 7500,
    fixed_minor: 2500, equity_minor: 0, locked_minor: 0, self_use_minor: 0, flags: [],
  };
}

describe("资产构成的时间口径", () => {
  test("首期、同一天、零基准、没有去年同月快照均不可当作年度对比", () => {
    const current = point("2026-11-30");
    expect(annualPair([])).toBe(null);
    expect(annualPair([current])).toBe(null);
    expect(annualPair([current, current])).toBe(null);
    expect(annualPair([point("2026-10-31"), current])).toBe(null);
    expect(annualPair([{ ...point("2025-11-30"), assets_minor: 0 }, current])).toBe(null);
  });

  test("只有不同日期的快照才启用历史双栏，同日补记盘点仍使用净值口径条", () => {
    const current = point("2026-11-30");
    const checkin = { ...current, checkin_ids: ["receipt"] };
    expect(hasSnapshotHistory([])).toBe(false);
    expect(hasSnapshotHistory([checkin])).toBe(false);
    expect(hasSnapshotHistory([current, checkin])).toBe(false);
    expect(hasSnapshotHistory([point("2026-10-31"), current])).toBe(true);
  });

  test("较长历史选去年同月最后一条记录，避免将最早记录误报为一年前", () => {
    const previous = point("2025-11-29");
    const current = point("2026-11-30");
    expect(annualPair([point("2024-12-01"), point("2025-11-02"), previous, point("2026-09-30"), current]))
      .toEqual([previous, current]);
  });

  test("单期净值默认不重复页首金额，仍可排除自用或锁定资产", () => {
    const snapshot = { ...point("2026-11-30"), cash_minor: 4500, self_use_minor: 1000, locked_minor: 2000 };
    const html = renderToStaticMarkup(<ThemeProvider><SnapshotBasis point={snapshot} /></ThemeProvider>);
    expect(html.includes("2026-11-30")).toBe(true);
    expect(html.includes("净值口径")).toBe(true);
    expect(html.includes('dateTime="2026-11-30"')).toBe(true);
    expect(html.includes("暂无历史趋势")).toBe(false);
    expect(html.includes("¥")).toBe(false);
    expect(html.includes("扣除自用资产")).toBe(true);
    expect(html.includes("扣除锁定资产")).toBe(true);
  });

  test("扣除项可分别按 Tab 聚焦，组容器不占焦点也不抹除轮廓", () => {
    const snapshot = { ...point("2026-11-30"), self_use_minor: 1000, locked_minor: 2000 };
    const html = renderToStaticMarkup(<ThemeProvider><SnapshotBasis point={snapshot} /></ThemeProvider>);
    const group = html.match(/<div[^>]*aria-label="净值口径切换"[^>]*>/)?.[0] ?? "";
    expect(group.includes('role="group"')).toBe(true);
    expect(/tabindex=|outline\s*:/i.test(group)).toBe(false);
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons.length).toBe(2);
    expect(buttons.every(button => button.includes('aria-pressed="false"') && !/tabindex="-1"/i.test(button))).toBe(true);
  });

  test("构成维度仍为可用方向键切换的单选组", () => {
    const html = renderToStaticMarkup(<ThemeProvider>
      <SnapshotAllocation snapshot={{ net_worth_series: [point("2026-11-30")], assets: [], liabilities: [], currency_exposure: [] }}
        onAsset={() => {}} />
    </ThemeProvider>);
    expect(html.includes('role="radiogroup"')).toBe(true);
    expect(html.includes('aria-label="资产构成分析维度"')).toBe(true);
    expect(html.match(/role="radio"/g)?.length).toBe(2);
    expect(html.match(/aria-checked="true"/g)?.length).toBe(1);
  });

  test("宽屏标题独立控制币种视图，窄屏内联只保留一个切换器", () => {
    const snapshot = { net_worth_series: [point("2026-11-30")], assets: [], liabilities: [], currency_exposure: [] };
    const body = renderToStaticMarkup(<ThemeProvider>
      <SnapshotAllocation snapshot={snapshot} mode="currency" onAsset={() => {}} />
    </ThemeProvider>);
    expect(body.includes("暂无币种敞口")).toBe(true);
    expect(body.includes("资产构成分析维度")).toBe(false);
    expect(body.includes("现金类")).toBe(false);
    const control = renderToStaticMarkup(<AllocationModeSwitch mode="currency" onChange={() => {}} />);
    expect(control.match(/<button[^>]*aria-checked="true"[^>]*>按币种敞口/gi)?.length).toBe(1);
    const narrow = renderToStaticMarkup(<ThemeProvider>
      <SnapshotAllocation snapshot={snapshot} mode="class" onModeChange={() => {}} onAsset={() => {}} />
    </ThemeProvider>);
    expect(narrow.match(/资产构成分析维度/g)?.length).toBe(1);
    expect(narrow.includes("现金类")).toBe(true);
    expect(narrow.includes("min-h-11")).toBe(true);
  });

  test("资产行保留详情入口，更新估值明确指向对应资产", () => {
    const asset: AssetValuation = {
      asset_id: "deposit", name: "定期存款", asset_class: "fixed_income", asset_type: "deposit",
      liquidity: "T+1", currency: "CNY", market_value_minor: 2500, cost_minor: null,
      valuation_source: "manual", valuation_status: "observed", valuation_at: "2026-11-30",
      stale_days: 0, stale_after_days: null, goal_id: null, auto_inflow_minor: null,
    };
    const html = renderToStaticMarkup(<ThemeProvider>
      <SnapshotAllocation snapshot={{ net_worth_series: [point("2026-11-30")], assets: [asset], liabilities: [], currency_exposure: [] }}
        onAsset={() => {}} onCheckin={() => {}} />
    </ThemeProvider>);
    expect(html.includes(">定期存款</span>")).toBe(true);
    expect(html.includes('aria-label="更新估值 · 定期存款"')).toBe(true);
    expect(html.includes("看估值")).toBe(false);
    expect(html.includes("2026-11-30")).toBe(false);
  });

  test("单期保留类别、占比和币种敞口入口，不报持平或 12 个月前", () => {
    const html = renderToStaticMarkup(<ThemeProvider>
      <SnapshotAllocation snapshot={{ net_worth_series: [point("2026-11-30")], assets: [], liabilities: [], currency_exposure: [] }}
        onAsset={() => {}} />
    </ThemeProvider>);
    expect(html.includes("75.0%")).toBe(true);
    expect(html.includes("25.0%")).toBe(true);
    expect(html.includes("按币种敞口")).toBe(true);
    expect(html.includes("持平")).toBe(false);
    expect(html.includes("12 个月前")).toBe(false);
  });
});
