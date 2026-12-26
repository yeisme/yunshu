import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FlowEquation, formatFlowPeriod } from "./Categories";

describe("资金流向图的区间与对账", () => {
  test("整月仅标一次月份和已确认收支数，独立区间不复用月结笔数", () => {
    expect(formatFlowPeriod("2026-11-01", "2026-11-30", 42)).toBe("11 月 1–30 日 · 已确认收支 42 笔");
    expect(formatFlowPeriod("2026-11-01", "2026-11-01", null)).toBe("11 月 1 日");
    expect(formatFlowPeriod("2026-09-01", "2026-11-30", null)).toBe("9 月 1 日–11 月 30 日");
    expect(formatFlowPeriod("2025-12-01", "2026-01-31", null)).toBe("2025 年 12 月 1 日–2026 年 1 月 31 日");
  });

  test("等式在等号处分组，强调仅用于最终月结余，并与流向图统一使用当期留存", () => {
    const equation = "当期留存 ¥19,325.70 − 缺口 ¥3,054.41 = 月结余 ¥16,271.29";
    const html = renderToStaticMarkup(<FlowEquation equation={equation} />);
    expect(html.includes("当期留存 ¥19,325.70 − 缺口 ¥3,054.41</span>")).toBe(true);
    expect(html.match(/<strong[^>]*>(.*?)<\/strong>/)?.[1]).toBe("月结余 ¥16,271.29");
    expect(html.match(/<strong/g)?.length).toBe(1);
  });
});
