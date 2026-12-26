import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import type { Liability } from "@/mygo";
import { BalanceBasisNote, BalanceOverview } from "./BalanceOverview";
import { SnapshotBasis } from "./SnapshotAllocation";

const metric = { value: 0, tier: "green" };
const point = {
  d: "2026-11-30", nw_minor: 10000, assets_minor: 10000, liabilities_minor: 0, cash_minor: 9000,
  fixed_minor: 0, equity_minor: 0, locked_minor: 1000, self_use_minor: 0, flags: [],
};
type Snapshot = ComponentProps<typeof BalanceOverview>["snapshot"];
const snapshot: Snapshot = {
  net_worth_series: [point], assets: [], liabilities: [],
  net_worth_change: { savings_minor: 0, market_minor: 0, depreciation_minor: 0, delta_minor: 0 },
  health: [{ key: "now", label: "现在", d: point.d, metrics: {
    net_worth_minor: 10000, assets_minor: 10000, liquid_minor: 9000, liabilities_minor: 0,
    debt_service_minor: 0, income_minor: 1000, outflow_minor: 800, short_term_minor: 0, worst: "green",
    debt_ratio: metric, dti: metric, emergency_months: metric, liquidity_ratio: metric,
  } }],
};
const overview = (data: Snapshot) => renderToStaticMarkup(<BalanceOverview snapshot={data} onCheckin={() => {}} />);
const basis = (data: Snapshot) => renderToStaticMarkup(<SnapshotBasis point={point} note={<BalanceBasisNote snapshot={data} />} />);

describe("净值首期摘要", () => {
  test("等额关系仅在口径说明中出现，四项共用通栏表面", () => {
    const html = overview(snapshot);
    expect(html.includes("bg-(--ledger-quiet)")).toBe(true);
    expect(html.match(/data-slot="kpi-cell"/g)?.length).toBe(4);
    expect(html.includes("净值 / 总资产")).toBe(false);
    expect(html.includes("首期快照基准")).toBe(false);
    expect(basis(snapshot).includes("首期快照基准 · 与总资产相同")).toBe(true);
  });

  test("负债未接入时不声称净值等于总资产", () => {
    const liability: Liability = {
      name: "车贷", liability_id: "l1", type: "loan", link_status: "unlinked", balance_minor: null,
      billed_minor: null, unbilled_minor: null, unbilled_known: false, short_term_minor: null,
      annual_rate: null, apr: null, installment: null, due_on: null, note: "",
    };
    const data = { ...snapshot, liabilities: [liability] };
    expect(overview(data).includes("已接入负债")).toBe(true);
    expect(overview(data).includes("车贷未接入")).toBe(true);
    expect(basis(data).includes("与总资产相同")).toBe(false);
    expect(basis(data).includes("总资产 ¥100")).toBe(true);
  });

  test("首期摘要确立净值最大字号主次并通过共享文字基线支撑实现四列数字真齐平", () => {
    const html = overview(snapshot);
    expect(html.includes("[&amp;_.text-3xl]:text-2xl")).toBe(true);
    expect(html.includes('<span class="shrink-0"></span>')).toBe(false);
    expect(html.includes("pb-px")).toBe(false);
    expect(html.includes("items-baseline")).toBe(true);
    expect(html.includes("before:text-3xl")).toBe(true);
    expect((html.match(/text-xl/g)?.length ?? 0) >= 2).toBe(true);
    expect(html.includes("text-warning")).toBe(false);
    expect(html.includes("text-negative")).toBe(false);

    // 大额、负数、零值均保持同结构基线对齐且不产生空 badge
    for (const nw of [48425700, -1250000, 0]) {
      const sHtml = overview({
        ...snapshot,
        health: [{ ...snapshot.health[0]!, metrics: { ...snapshot.health[0]!.metrics, net_worth_minor: nw } }],
      });
      expect(sHtml.includes('<span class="shrink-0"></span>')).toBe(false);
      expect(sHtml.includes("before:text-3xl")).toBe(true);
    }

    const yellowSnap: Snapshot = {
      ...snapshot,
      health: [{ ...snapshot.health[0]!, metrics: { ...snapshot.health[0]!.metrics, worst: "yellow" } }],
    };
    const yellowHtml = overview(yellowSnap);
    expect(yellowHtml.includes('class="text-warning">需留意<')).toBe(true);

    const redSnap: Snapshot = {
      ...snapshot,
      health: [{ ...snapshot.health[0]!, metrics: { ...snapshot.health[0]!.metrics, worst: "red" } }],
    };
    const redHtml = overview(redSnap);
    expect(redHtml.includes('class="text-negative">有风险<')).toBe(true);
  });

  test("期初为零与尚无快照的说明均保留", () => {
    const zero = { ...point, d: "2026-10-31", nw_minor: 0 };
    const html = overview({ ...snapshot, net_worth_series: [zero, point] });
    expect(html.includes("期初净值为零，暂无可比涨跌幅")).toBe(true);
    expect(html.includes("多 0.0%")).toBe(false);
    expect(overview({ ...snapshot, net_worth_series: [] }).includes("暂无净值快照")).toBe(true);
  });
});
