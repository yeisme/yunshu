import { describe, expect, test } from "bun:test";
import { deriveDemoVenturePortfolioAnalytics } from "@/lib/ventures";
import {
  buildMonthlyTrendRows,
  buildVentureRevenueMatrix,
  formatMomDelta,
  VENTURE_CHART_TOKENS,
} from "./VentureAnalyticsCharts";

async function readLocalText(relFromThisFile: string): Promise<string> {
  const url = new URL(relFromThisFile, import.meta.url);
  const bunRuntime = (globalThis as { Bun?: { file: (u: URL) => { text: () => Promise<string> } } }).Bun;
  if (bunRuntime) {
    return bunRuntime.file(url).text();
  }
  const res = await fetch(url);
  return res.text();
}

describe("VentureAnalyticsCharts & Portfolio Analytics", () => {
  test("deriveDemoVenturePortfolioAnalytics produces consistent monthly totals and lifetime summaries", () => {
    const analytics6 = deriveDemoVenturePortfolioAnalytics(6, "2026-11");
    expect(analytics6.anchor_month).toBe("2026-11");
    expect(analytics6.months).toBe(6);
    expect(analytics6.monthly_series.length).toBe(6);
    expect(analytics6.monthly_series[0]?.month).toBe("2026-06");
    expect(analytics6.monthly_series[5]?.month).toBe("2026-11");

    // 全部事业总收入 = 各事业累计总收入之和
    const sumVentureRev = analytics6.venture_totals.reduce((s, v) => s + v.total_revenue_minor, 0);
    const sumVentureCost = analytics6.venture_totals.reduce((s, v) => s + v.total_cost_minor, 0);
    expect(analytics6.grand_total_revenue_minor).toBe(sumVentureRev);
    expect(analytics6.grand_total_cost_minor).toBe(sumVentureCost);
    expect(analytics6.grand_total_net_minor).toBe(sumVentureRev - sumVentureCost);
    expect(analytics6.grand_total_revenue_minor > 0).toBe(true);

    // 排序：按累计总收入降序
    for (let i = 1; i < analytics6.venture_totals.length; i++) {
      expect(
        analytics6.venture_totals[i - 1]!.total_revenue_minor >=
          analytics6.venture_totals[i]!.total_revenue_minor,
      ).toBe(true);
    }

    // 累计收入曲线单调不减，且末月等于窗口内各月收入之和
    let runningRev = 0;
    for (const pt of analytics6.monthly_series) {
      runningRev += pt.total_revenue_minor;
      expect(pt.cumulative_revenue_minor).toBe(runningRev);
    }

    // 本月收入等于末月总收入
    expect(analytics6.current_month_revenue_minor).toBe(
      analytics6.monthly_series[analytics6.monthly_series.length - 1]!.total_revenue_minor,
    );

    // 支持 12 月与 24 月时间窗口
    const analytics12 = deriveDemoVenturePortfolioAnalytics(12, "2026-11");
    expect(analytics12.monthly_series.length).toBe(12);
    expect(analytics12.monthly_series[0]?.month).toBe("2025-12");

    const analytics24 = deriveDemoVenturePortfolioAnalytics(24, "2026-11");
    expect(analytics24.monthly_series.length).toBe(24);
    expect(analytics24.monthly_series[0]?.month).toBe("2024-12");
  });

  test("handles empty venture portfolio cleanly without NaN or crashes", () => {
    const empty = deriveDemoVenturePortfolioAnalytics(6, "2026-11", { ventures: [], links: [] });
    expect(empty.grand_total_revenue_minor).toBe(0);
    expect(empty.grand_total_cost_minor).toBe(0);
    expect(empty.grand_total_net_minor).toBe(0);
    expect(empty.best_month).toBe("");
    expect(empty.venture_totals.length).toBe(0);
    expect(empty.monthly_series.length).toBe(6);

    const matrix = buildVentureRevenueMatrix(empty);
    expect(matrix.rows.length).toBe(0);
    expect(matrix.grand_total_minor).toBe(0);
    expect(matrix.month_totals.every((v) => v === 0)).toBe(true);
  });

  test("buildMonthlyTrendRows maps per-venture revenue slices accurately", () => {
    const analytics = deriveDemoVenturePortfolioAnalytics(6, "2026-11");
    const rows = buildMonthlyTrendRows(analytics);
    expect(rows.length).toBe(6);

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const src = analytics.monthly_series[i]!;
      expect(row.month).toBe(src.month);
      expect(row.total_revenue_minor).toBe(src.total_revenue_minor);
      const sliceSum = src.by_venture.reduce((s, v) => s + Number(row[`v_${v.venture_id}`] ?? 0), 0);
      expect(sliceSum).toBe(src.total_revenue_minor);
    }
  });

  test("buildVentureRevenueMatrix reconciles row totals, column totals, and grand total", () => {
    const analytics = deriveDemoVenturePortfolioAnalytics(6, "2026-11");
    const matrix = buildVentureRevenueMatrix(analytics);

    expect(matrix.months.length).toBe(6);
    expect(matrix.rows.length).toBe(analytics.venture_totals.length);

    // 每行合计 === 该行所有月单元格之和
    let sumRows = 0;
    for (const row of matrix.rows) {
      const cellSum = row.cells.reduce((s, c) => s + c.revenue_minor, 0);
      expect(row.row_total_minor).toBe(cellSum);
      sumRows += row.row_total_minor;
    }

    // 每列合计 === 该列所有事业单元格之和
    let sumCols = 0;
    for (let col = 0; col < matrix.months.length; col++) {
      const colSum = matrix.rows.reduce((s, r) => s + (r.cells[col]?.revenue_minor ?? 0), 0);
      expect(matrix.month_totals[col]).toBe(colSum);
      sumCols += colSum;
    }

    expect(sumRows).toBe(matrix.grand_total_minor);
    expect(sumCols).toBe(matrix.grand_total_minor);
    expect(matrix.grand_total_minor > 0).toBe(true);
  });

  test("formatMomDelta handles positive, negative, flat, new, and zero cases", () => {
    expect(formatMomDelta(0, 0)).toBe(null);
    expect(formatMomDelta(50000, 0)).toEqual({ text: "新进收入", tone: "positive" });
    expect(formatMomDelta(120000, 100000)).toEqual({ text: "+20%", tone: "positive" });
    expect(formatMomDelta(80000, 100000)).toEqual({ text: "−20%", tone: "negative" });
    expect(formatMomDelta(100000, 100000)).toEqual({ text: "持平", tone: "neutral" });
  });

  test("design-system hygiene: zero hardcoded hex, zero raw dialog widths, zero spinners, mobile-scroll & anchors present", async () => {
    const files = [
      "./VentureAnalyticsCharts.tsx",
      "../venture/VentureQuickRecordDialog.tsx",
      "../venture/VentureFormDialog.tsx",
      "../../../pages/Ventures.tsx",
    ];

    const hexPattern = new RegExp("#[0-9a-fA-F]{3,8}\\b");
    const rawDialogWidthPattern = new RegExp("sm:max-w-");
    const spinClassPattern = new RegExp("animate" + "-spin");
    const spinnerIconPattern = new RegExp("Loader" + "2");

    for (const token of VENTURE_CHART_TOKENS) {
      expect(token.startsWith("var(--")).toBe(true);
      expect(hexPattern.test(token)).toBe(false);
    }

    for (const rel of files) {
      const src = await readLocalText(rel);
      expect(hexPattern.test(src)).toBe(false);
      expect(rawDialogWidthPattern.test(src)).toBe(false);
      expect(spinClassPattern.test(src)).toBe(false);
      expect(spinnerIconPattern.test(src)).toBe(false);
    }

    const chartsSrc = await readLocalText("./VentureAnalyticsCharts.tsx");
    expect(chartsSrc.includes("data-mobile-scroll")).toBe(true);
    expect(chartsSrc.includes('id="ventures-monthly-trend"')).toBe(true);
    expect(chartsSrc.includes('id="ventures-totals"')).toBe(true);
    expect(chartsSrc.includes('id="ventures-matrix"')).toBe(true);

    const pageSrc = await readLocalText("../../../pages/Ventures.tsx");
    expect(pageSrc.includes('id="ventures-kpi"')).toBe(true);
    expect(pageSrc.includes('id="ventures-cards"')).toBe(true);
    expect(pageSrc.includes("usePageAnchors")).toBe(true);
  });
});
