import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EntryRow, Source } from "@/mygo";
import { SEED_SYSTEM_CATEGORIES } from "@/lib/categories";
import { deriveCategoryAnalyticsSuite } from "@/lib/derive/category-analytics";
import { ThemeProvider } from "@/lib/theme";
import { CategoryParetoChart } from "./ParetoChart";
import { CategoryQuadrantScatter } from "./QuadrantScatter";
import { CategoryStructureChart } from "./StructureChart";
import { CategoryMonthlyTrendChart } from "./TrendChart";
import { CategoryWeekdayHeatmap } from "./WeekdayHeatmap";
import {
  CategoryFloatingTooltip,
  ChartTooltipRow,
  computeFloatingTooltipPosition,
} from "./primitives";

function renderWithTheme(node: ReactNode): string {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevGetComputedStyle = g.getComputedStyle;
  g.window = {
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    clearTimeout,
    setTimeout,
  };
  g.document = {
    documentElement: {
      classList: { toggle: () => false },
      style: { colorScheme: "", setProperty: () => {}, removeProperty: () => {} },
      dataset: {},
    },
  };
  g.getComputedStyle = () => ({ getPropertyValue: () => "" });
  try {
    return renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);
  } finally {
    g.window = prevWin;
    g.document = prevDoc;
    g.getComputedStyle = prevGetComputedStyle;
  }
}

function makeSuite() {
  const sources: Source[] = [
    {
      source_id: "src_cmb",
      name: "招商银行账单",
      source_type: "csv",
      last_success_at: "2026-11-27T10:00:00+08:00",
      coverage_start: "2026-08-01",
      coverage_end: "2026-11-27",
      status: "active",
    },
  ];
  const mk = (
    entry_id: string,
    business_date: string,
    amount_minor: number,
    category_id: string,
    category_name: string,
  ): EntryRow => ({
    entry_id,
    business_date,
    occurred_at: `${business_date}T12:00:00+08:00`,
    merchant_name: `${category_name}商户`,
    category_id,
    category_name,
    account_name: "招商银行储蓄卡",
    currency: "CNY",
    direction: "expense",
    status: "confirmed",
    pending_reason: null,
    source_ref_count: 1,
    revision: 1,
    amount_minor,
  });

  const rows: EntryRow[] = [
    mk("e1", "2026-11-02", 380000, "cat_housing", "居住"),
    mk("e2", "2026-11-05", 18500, "cat_food", "餐饮"),
    mk("e3", "2026-11-08", 12000, "cat_food", "餐饮"),
    mk("e4", "2026-11-11", 46000, "cat_shopping", "购物"),
    mk("e5", "2026-11-14", 9800, "cat_transport", "交通"),
    mk("e6", "2026-11-18", 22000, "cat_entertainment", "娱乐"),
    mk("e7", "2026-10-03", 380000, "cat_housing", "居住"),
    mk("e8", "2026-10-09", 14000, "cat_food", "餐饮"),
    mk("e9", "2026-10-16", 31000, "cat_shopping", "购物"),
    mk("e10", "2026-10-20", 12500, "cat_transport", "交通"),
    mk("e11", "2026-09-05", 380000, "cat_housing", "居住"),
    mk("e12", "2026-09-12", 16000, "cat_food", "餐饮"),
  ];

  return deriveCategoryAnalyticsSuite({
    rows,
    categories: [...SEED_SYSTEM_CATEGORIES],
    sources,
    asOf: "2026-11-27",
    rangeKey: "mtd",
    direction: "expense",
  });
}

describe("computeFloatingTooltipPosition", () => {
  test("anchors right and above by default when container has sufficient room", () => {
    const pos = computeFloatingTooltipPosition({
      x: 140,
      y: 180,
      containerWidth: 560,
      containerHeight: 250,
      tooltipWidth: 200,
      tooltipHeight: 110,
      offsetX: 12,
      offsetY: 12,
      padding: 8,
    });
    expect(pos.horizontal).toBe("right");
    expect(pos.vertical).toBe("above");
    expect(pos.left).toBe(152);
    expect(pos.top).toBe(58);
    expect(pos.left + 200 <= 552).toBe(true);
    expect(pos.top + 110 <= 242).toBe(true);
  });

  test("auto-flips right-edge anchor to left without overflowing container", () => {
    const pos = computeFloatingTooltipPosition({
      x: 510,
      y: 180,
      containerWidth: 560,
      containerHeight: 250,
      tooltipWidth: 200,
      tooltipHeight: 110,
      offsetX: 12,
      offsetY: 12,
      padding: 8,
    });
    expect(pos.horizontal).toBe("left");
    expect(pos.vertical).toBe("above");
    expect(pos.left).toBe(298);
    expect(pos.left >= 8).toBe(true);
    expect(pos.left + 200 <= 552).toBe(true);
  });

  test("auto-flips left-edge anchor to right when preferring left", () => {
    const pos = computeFloatingTooltipPosition({
      x: 28,
      y: 180,
      containerWidth: 560,
      containerHeight: 250,
      tooltipWidth: 200,
      tooltipHeight: 110,
      preferHorizontal: "left",
    });
    expect(pos.horizontal).toBe("right");
    expect(pos.left).toBe(40);
  });

  test("auto-flips top-edge anchor below and top-right corner both left and below", () => {
    const topPos = computeFloatingTooltipPosition({
      x: 120,
      y: 22,
      containerWidth: 560,
      containerHeight: 250,
      tooltipWidth: 200,
      tooltipHeight: 110,
    });
    expect(topPos.horizontal).toBe("right");
    expect(topPos.vertical).toBe("below");
    expect(topPos.top).toBe(34);
    expect(topPos.top + 110 <= 242).toBe(true);

    const cornerPos = computeFloatingTooltipPosition({
      x: 530,
      y: 20,
      containerWidth: 560,
      containerHeight: 250,
      tooltipWidth: 200,
      tooltipHeight: 110,
    });
    expect(cornerPos.horizontal).toBe("left");
    expect(cornerPos.vertical).toBe("below");
    expect(cornerPos.left).toBe(318);
    expect(cornerPos.top).toBe(32);
    expect(cornerPos.left + 200 <= 552).toBe(true);
    expect(cornerPos.top + 110 <= 242).toBe(true);
  });

  test("auto-flips bottom-edge anchor above when preferring below", () => {
    const pos = computeFloatingTooltipPosition({
      x: 150,
      y: 230,
      containerWidth: 560,
      containerHeight: 250,
      tooltipWidth: 200,
      tooltipHeight: 110,
      preferVertical: "below",
    });
    expect(pos.vertical).toBe("above");
    expect(pos.top).toBe(108);
    expect(pos.top >= 8).toBe(true);
  });

  test("strictly clamps inside narrow containers and rejects out-of-bounds or non-finite inputs", () => {
    for (const [x, y] of [
      [0, 0],
      [130, 75],
      [260, 150],
      [-50, -30],
      [999, 999],
    ] as const) {
      const pos = computeFloatingTooltipPosition({
        x,
        y,
        containerWidth: 260,
        containerHeight: 150,
        tooltipWidth: 204,
        tooltipHeight: 112,
        padding: 8,
      });
      expect(pos.left >= 8).toBe(true);
      expect(pos.left + 204 <= 252).toBe(true);
      expect(pos.top >= 8).toBe(true);
      expect(pos.top + 112 <= 142).toBe(true);
    }

    const nanPos = computeFloatingTooltipPosition({
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      containerWidth: 0,
      containerHeight: -10,
      tooltipWidth: Number.NaN,
      tooltipHeight: Number.NaN,
    });
    expect(Number.isFinite(nanPos.left)).toBe(true);
    expect(Number.isFinite(nanPos.top)).toBe(true);
    expect(nanPos.left >= 8).toBe(true);
    expect(nanPos.top >= 8).toBe(true);
  });
});

describe("CategoryFloatingTooltip component", () => {
  test("renders absolute pointer-events-none paper tag with edge-clamped inline position", () => {
    const html = renderToStaticMarkup(
      <CategoryFloatingTooltip
        x={520}
        y={24}
        containerWidth={560}
        containerHeight={250}
        title="餐饮"
        value="¥305.00"
        categoryId="cat_food"
        badge="增量最高"
      >
        <ChartTooltipRow label="笔数" value="2 笔" />
        <ChartTooltipRow label="占比" value="6.4%" />
      </CategoryFloatingTooltip>,
    );

    expect(html.includes('data-testid="category-floating-tooltip"')).toBe(true);
    expect(html.includes('data-placement-x="left"')).toBe(true);
    expect(html.includes('data-placement-y="below"')).toBe(true);
    expect(html.includes("pointer-events-none")).toBe(true);
    expect(html.includes("absolute")).toBe(true);
    expect(html.includes("z-30")).toBe(true);
    expect(html.includes("backdrop-blur-md")).toBe(false);
    expect(html.includes("ys-paper-tooltip")).toBe(true);
    const plots = readFileSync(fileURLToPath(new URL("../../../../styles/paper-plots.css", import.meta.url)), "utf8");
    const tag = plots.match(/\.ys-paper-tooltip\s*\{[^}]*\}/)?.[0] ?? "";
    expect(tag.includes("border: 1px solid")).toBe(true);
    expect(tag.includes("box-shadow:")).toBe(true);
    expect(tag.includes("background: var(--folio-paper)")).toBe(true);
    expect(html.includes("left:304px")).toBe(true);
    expect(html.includes("top:36px")).toBe(true);
    expect(html.includes("餐饮")).toBe(true);
    expect(html.includes("¥305.00")).toBe(true);
    expect(html.includes("增量最高")).toBe(true);
    expect(html.includes("NaN")).toBe(false);
    expect(html.includes("undefined")).toBe(false);
  });

  test("renders children-only mode cleanly when title is omitted", () => {
    const html = renderToStaticMarkup(
      <CategoryFloatingTooltip x={120} y={180} containerWidth={560} containerHeight={250}>
        <span>自定义浮层内容</span>
      </CategoryFloatingTooltip>,
    );
    expect(html.includes("pointer-events-none")).toBe(true);
    expect(html.includes("absolute")).toBe(true);
    expect(html.includes('data-placement-x="right"')).toBe(true);
    expect(html.includes('data-placement-y="above"')).toBe(true);
    expect(html.includes("自定义浮层内容")).toBe(true);
  });
});

describe("Category charts floating tooltip overhaul & static contracts", () => {
  test("all category chart TSX files obey hex, focus-visible ring, and zero in-flow tooltip contracts", () => {
    const dir = fileURLToPath(new URL(".", import.meta.url));
    const tsxFiles = readdirSync(dir).filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"));
    const outlineSuppression = ["outline", "none"].join("-");

    for (const file of tsxFiles) {
      const src = readFileSync(`${dir}/${file}`, "utf8");
      expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
      const bareLines = src
        .split(/\r?\n/)
        .filter((line) => line.includes(outlineSuppression) && !line.includes("focus-visible:"));
      expect(bareLines).toEqual([]);
    }

    for (const chartFile of [
      "ParetoChart.tsx",
      "TrendChart.tsx",
      "QuadrantScatter.tsx",
      "StructureDonutView.tsx",
      "WeekdayHeatmap.tsx",
      "StructureBarsView.tsx",
      "StructureDeltaView.tsx",
      "TrendMatrixView.tsx",
    ]) {
      const src = readFileSync(`${dir}/${chartFile}`, "utf8");
      expect(src.includes("CategoryFloatingTooltip")).toBe(true);
      expect(src.includes("<ChartTooltipCard")).toBe(false);
    }

    const heatmapSrc = readFileSync(`${dir}/WeekdayHeatmap.tsx`, "utf8");
    expect(heatmapSrc.includes("<ChartHoverTooltip")).toBe(false);
    expect(heatmapSrc.includes("hovered.cell.weekdayLabel}：")).toBe(false);
  });

  test("all category chart components render cleanly with relative plot wrappers and zero NaN", () => {
    const suite = makeSuite();
    const noop = () => {};

    const views: Array<{ name: string; node: ReactNode }> = [
      { name: "pareto", node: <CategoryParetoChart suite={suite} onSelectCategory={noop} /> },
      { name: "trend-stacked", node: <CategoryMonthlyTrendChart suite={suite} mode="stacked" onSelectCategory={noop} /> },
      { name: "trend-share", node: <CategoryMonthlyTrendChart suite={suite} mode="share" onSelectCategory={noop} /> },
      { name: "trend-compare", node: <CategoryMonthlyTrendChart suite={suite} mode="compare" onSelectCategory={noop} /> },
      { name: "trend-matrix", node: <CategoryMonthlyTrendChart suite={suite} mode="matrix" onSelectCategory={noop} /> },
      { name: "scatter", node: <CategoryQuadrantScatter suite={suite} onSelectCategory={noop} /> },
      { name: "heatmap", node: <CategoryWeekdayHeatmap suite={suite} onSelectCell={noop} onSelectCategory={noop} /> },
      { name: "structure-bars", node: <CategoryStructureChart suite={suite} mode="bars" onSelectCategory={noop} /> },
      { name: "structure-delta", node: <CategoryStructureChart suite={suite} mode="delta" onSelectCategory={noop} /> },
      { name: "structure-donut", node: <CategoryStructureChart suite={suite} mode="donut" onSelectCategory={noop} /> },
    ];

    for (const v of views) {
      const html = renderWithTheme(v.node);
      expect(html.includes("NaN")).toBe(false);
      expect(html.includes("Infinity")).toBe(false);
      expect(html.includes("undefined")).toBe(false);
      expect(html.includes("relative")).toBe(true);
    }
  });
});
