import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { TopbarSubnavProvider, TopbarSubnavSlot } from "@/lib/topbar-slot";
import { DesktopScrollTopButton } from "@/components/yunshu/DesktopScrollTopButton";
import { LedgerCalendarView } from "@/components/yunshu/ledger/LedgerCalendarView";
import { CategoryTreemap } from "./CategoryTreemap";
import { ChartFloatingTooltip, ChartTooltipCard } from "./shared";
import { Sparkline } from "./Sparkline";
import {
  NativeAreaLineChart,
  IsometricBar3D,
  NativeBarChart,
  NativeCalendarHeatmap,
  NativeDonutChart,
  NativeDumbbellChart,
  NativeSparkline,
  NativeStackedBar,
  NativeWaterfallChart,
  buildSvgPolylinePath,
  computeIntegerBarScale,
} from "./NativeSvgCharts";

function assertSafeSvgMarkup(html: string) {
  expect(html.includes("<svg")).toBe(true);
  expect(html.includes("NaN")).toBe(false);
  expect(html.includes("Infinity")).toBe(false);
  expect(html.includes("undefined")).toBe(false);
}

describe("Zero-Dependency Native SVG Chart Primitives", () => {
  test("IsometricBar3D adds bevel faces for normal bars and safely falls back when tiny", () => {
    const normal = renderToStaticMarkup(<svg><IsometricBar3D x={4} y={8} width={20} height={40} fill="var(--chart-1)" /></svg>);
    expect(normal.includes("color-mix(in oklab, var(--chart-1) 78%, var(--card))")).toBe(true);
    expect(normal.includes("color-mix(in oklab, var(--chart-1) 68%, var(--foreground))")).toBe(true);
    expect(normal.includes('filter="url(#ys-handdrawn-ink)"')).toBe(true);
    expect(/#[\da-f]{3,8}\b/i.test(normal)).toBe(false);
    const tiny = renderToStaticMarkup(<svg><IsometricBar3D x={4} y={8} width={4} height={3} fill="var(--chart-1)" /></svg>);
    expect(tiny.includes("<rect")).toBe(true);
    expect(tiny.includes("color-mix")).toBe(false);
  });
  test("source has zero legacy chart library imports, zero hardcoded hex colors, and zero bare outline suppression", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./NativeSvgCharts.tsx", import.meta.url)),
      "utf8",
    );
    const legacyChartA = ["ech", "arts"].join("");
    const legacyChartB = ["rech", "arts"].join("");
    expect(src.includes(legacyChartA)).toBe(false);
    expect(src.includes(legacyChartB)).toBe(false);
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    const bareOutlineLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes("outline-none") && !line.includes("focus-visible:"));
    expect(bareOutlineLines).toEqual([]);
  });

  test("NativeAreaLineChart renders smooth & linear paths, axis labels, and empty fallback safely", () => {
    const smoothHtml = renderToStaticMarkup(
      <NativeAreaLineChart
        ariaLabel="净资产月度趋势"
        data={[
          { label: "09月", value: 120000, secondaryValue: 100000 },
          { label: "10月", value: 135000, secondaryValue: 112000 },
          { label: "11月", value: null, secondaryValue: 118000 },
          { label: "12月", value: 148000, secondaryValue: 125000 },
        ]}
        showZeroLine
      />,
    );
    assertSafeSvgMarkup(smoothHtml);
    expect(smoothHtml.includes('role="img"')).toBe(true);
    expect(smoothHtml.includes('aria-label="净资产月度趋势"')).toBe(true);
    expect(smoothHtml.includes("09月")).toBe(true);
    expect(smoothHtml.includes("12月")).toBe(true);
    expect(smoothHtml.includes("var(--primary)")).toBe(true);

    const linearPath = buildSvgPolylinePath(
      [
        { x: 0, y: 10 },
        { x: 50, y: 20 },
        { x: 100, y: 5 },
      ],
      false,
    );
    expect(linearPath).toBe("M 0 10 L 50 20 L 100 5");

    const emptyHtml = renderToStaticMarkup(<NativeAreaLineChart data={[]} emptyLabel="暂无趋势" />);
    expect(emptyHtml.includes("暂无趋势")).toBe(true);
  });

  test("NativeBarChart supports vertical & horizontal orientations and detects break-axis peak outliers", () => {
    const outlierData = [
      { id: "food", label: "餐饮", value: 1800 },
      { id: "transit", label: "交通", value: 420 },
      { id: "rent", label: "房租", value: 12500 },
      { id: "sub", label: "订阅", value: 360 },
    ];
    const verticalHtml = renderToStaticMarkup(
      <NativeBarChart data={outlierData} orientation="vertical" ariaLabel="月度分类支出" />,
    );
    assertSafeSvgMarkup(verticalHtml);
    expect(verticalHtml.includes("bar-peak-badge")).toBe(true);
    expect(verticalHtml.includes("峰值 房租")).toBe(true);
    expect(verticalHtml.includes("断轴压缩")).toBe(true);

    const horizontalHtml = renderToStaticMarkup(
      <NativeBarChart data={outlierData} orientation="horizontal" ariaLabel="横向分类支出" />,
    );
    assertSafeSvgMarkup(horizontalHtml);
    expect(horizontalHtml.includes("餐饮")).toBe(true);
    expect(horizontalHtml.includes("房租")).toBe(true);
    expect(horizontalHtml.includes('data-testid="native-bar-tooltip"')).toBe(false);

    const hoveredVerticalHtml = renderToStaticMarkup(
      <NativeBarChart
        data={outlierData}
        orientation="vertical"
        ariaLabel="月度分类支出"
        initialHoverIndex={1}
      />,
    );
    assertSafeSvgMarkup(hoveredVerticalHtml);
    expect(hoveredVerticalHtml.includes('data-testid="native-bar-tooltip"')).toBe(true);
    expect(hoveredVerticalHtml.includes("pointer-events-none")).toBe(true);
    expect(hoveredVerticalHtml.includes("absolute")).toBe(true);
    expect(hoveredVerticalHtml.includes("z-30")).toBe(true);
    expect(hoveredVerticalHtml.includes("交通")).toBe(true);

    const hoveredHorizHtml = renderToStaticMarkup(
      <NativeBarChart
        data={outlierData}
        orientation="horizontal"
        ariaLabel="横向分类支出"
        initialHoverIndex={2}
      />,
    );
    assertSafeSvgMarkup(hoveredHorizHtml);
    expect(hoveredHorizHtml.includes('data-testid="native-bar-tooltip"')).toBe(true);
    expect(hoveredHorizHtml.includes("pointer-events-none")).toBe(true);
  });

  test("ChartFloatingTooltip renders pointer-events-none frosted overlay with edge-flipped sides", () => {
    const rightSideHtml = renderToStaticMarkup(
      <ChartFloatingTooltip x={90} y={120} containerWidth={600} containerHeight={240} placement="auto">
        <ChartTooltipCard title="2026-02" value="¥540,000" />
      </ChartFloatingTooltip>,
    );
    expect(rightSideHtml.includes('data-tooltip-side="right"')).toBe(true);
    expect(rightSideHtml.includes("pointer-events-none")).toBe(true);
    expect(rightSideHtml.includes("absolute")).toBe(true);
    expect(rightSideHtml.includes("z-30")).toBe(true);
    expect(rightSideHtml.includes("backdrop-blur-md")).toBe(true);
    expect(rightSideHtml.includes("NaN")).toBe(false);

    const leftSideHtml = renderToStaticMarkup(
      <ChartFloatingTooltip x={560} y={120} containerWidth={600} containerHeight={240} placement="auto">
        <ChartTooltipCard title="2026-12" value="¥620,000" />
      </ChartFloatingTooltip>,
    );
    expect(leftSideHtml.includes('data-tooltip-side="left"')).toBe(true);
    expect(leftSideHtml.includes("pointer-events-none")).toBe(true);
    expect(leftSideHtml.includes("NaN")).toBe(false);

    const flippedBottomHtml = renderToStaticMarkup(
      <ChartFloatingTooltip x={300} y={12} containerWidth={600} containerHeight={240} placement="top">
        <ChartTooltipCard title="峰值日" value="12 次" />
      </ChartFloatingTooltip>,
    );
    expect(flippedBottomHtml.includes('data-tooltip-side="bottom"')).toBe(true);
  });

  test("NativeBarChart integerTicks produces whole-number Y-axis ticks without fractional labels", () => {
    expect(computeIntegerBarScale(0, 0)).toEqual({ domainBottom: 0, domainTop: 1, ticks: [0, 1] });
    expect(computeIntegerBarScale(0, 1)).toEqual({ domainBottom: 0, domainTop: 1, ticks: [0, 1] });
    expect(computeIntegerBarScale(0, 3)).toEqual({ domainBottom: 0, domainTop: 3, ticks: [0, 1, 2, 3] });
    expect(computeIntegerBarScale(0, 5)).toEqual({ domainBottom: 0, domainTop: 6, ticks: [0, 2, 4, 6] });
    expect(computeIntegerBarScale(0, 12)).toEqual({ domainBottom: 0, domainTop: 15, ticks: [0, 5, 10, 15] });
    expect(computeIntegerBarScale(-3, 5)).toEqual({ domainBottom: -5, domainTop: 5, ticks: [-5, 0, 5] });

    const extractYTicks = (markup: string): string[] =>
      [...markup.matchAll(/data-axis="y-tick"[^>]*>([^<]+)</g)].map((m) => m[1]!);

    const singleMaxHtml = renderToStaticMarkup(
      <NativeBarChart
        integerTicks
        orientation="vertical"
        ariaLabel="近14日写入"
        data={[
          { label: "11-29", value: 0 },
          { label: "11-30", value: 1 },
        ]}
      />,
    );
    assertSafeSvgMarkup(singleMaxHtml);
    expect(extractYTicks(singleMaxHtml)).toEqual(["0", "1"]);
    expect(singleMaxHtml.includes(">0.5<")).toBe(false);

    const fiveMaxHtml = renderToStaticMarkup(
      <NativeBarChart
        integerTicks
        orientation="vertical"
        ariaLabel="近14日调用"
        data={[
          { label: "11-29", value: 2 },
          { label: "11-30", value: 5 },
        ]}
      />,
    );
    assertSafeSvgMarkup(fiveMaxHtml);
    expect(extractYTicks(fiveMaxHtml)).toEqual(["0", "2", "4", "6"]);
    expect(fiveMaxHtml.includes(">2.5<")).toBe(false);

    const allZeroHtml = renderToStaticMarkup(
      <NativeBarChart
        integerTicks
        orientation="vertical"
        ariaLabel="全零计数"
        data={[
          { label: "11-29", value: 0 },
          { label: "11-30", value: 0 },
        ]}
      />,
    );
    assertSafeSvgMarkup(allZeroHtml);
    expect(extractYTicks(allZeroHtml)).toEqual(["0", "1"]);
  });

  test("NativeStackedBar renders proportional segments with accessible interactive legend controls", () => {
    const html = renderToStaticMarkup(
      <NativeStackedBar
        ariaLabel="资产结构占比"
        segments={[
          { id: "cash", label: "现金", value: 30000 },
          { id: "fund", label: "基金", value: 50000 },
          { id: "stock", label: "股票", value: 20000 },
        ]}
      />,
    );
    assertSafeSvgMarkup(html);
    expect(html.includes('aria-label="资产结构占比"')).toBe(true);
    expect(html.includes("现金")).toBe(true);
    expect(html.includes("30.0%")).toBe(true);
    expect(html.includes("50.0%")).toBe(true);
    expect(html.includes('aria-pressed="true"')).toBe(true);
  });

  test("NativeWaterfallChart renders income -> category outflows -> net surplus cashflow steps", () => {
    const html = renderToStaticMarkup(
      <NativeWaterfallChart
        ariaLabel="12月现金流瀑布"
        steps={[
          { id: "inc", label: "薪资收入", amount: 28000, kind: "income" },
          { id: "housing", label: "住房", amount: 6500, kind: "outflow" },
          { id: "food", label: "餐饮", amount: 3200, kind: "outflow" },
          { id: "other", label: "日常", amount: 2800, kind: "outflow" },
          { id: "net", label: "净结余", amount: 0, kind: "net" },
        ]}
      />,
    );
    assertSafeSvgMarkup(html);
    expect(html.includes("薪资收入")).toBe(true);
    expect(html.includes("净结余")).toBe(true);
    expect(html.includes("1.6万")).toBe(true);
  });

  test("NativeDonutChart renders viewBox-rotated arcs and center metric cleanly", () => {
    const html = renderToStaticMarkup(
      <NativeDonutChart
        ariaLabel="预算使用环"
        centerLabel="已用预算"
        centerValue="68%"
        centerSublabel="本月可控"
        segments={[
          { id: "used", label: "已支出", value: 6800, color: "var(--primary)" },
          { id: "left", label: "剩余", value: 3200, color: "var(--chart-2)" },
        ]}
      />,
    );
    assertSafeSvgMarkup(html);
    expect(html.includes("已用预算")).toBe(true);
    expect(html.includes("68%")).toBe(true);
    expect(html.includes("rotate(-90 84 84)")).toBe(true);
  });

  test("NativeDumbbellChart compares goal deadline vs projected date with early/late indicators", () => {
    const html = renderToStaticMarkup(
      <NativeDumbbellChart
        ariaLabel="目标达成预测对比"
        items={[
          { id: "g1", label: "应急金", deadlineDate: "2026-12-31", projectedDate: "2026-12-10" },
          { id: "g2", label: "买车首付", deadlineDate: "2027-03-01", projectedDate: "2027-04-15" },
          { id: "g3", label: "退休储备", deadlineDate: "2027-06-01", projectedDate: null },
        ]}
      />,
    );
    assertSafeSvgMarkup(html);
    expect(html.includes("应急金")).toBe(true);
    expect(html.includes("提前21天")).toBe(true);
    expect(html.includes("延45天")).toBe(true);
    expect(html.includes("未预测")).toBe(true);
  });

  test("NativeSparkline handles positive values, nulls, single-point, and decorative mode safely", () => {
    const html = renderToStaticMarkup(
      <NativeSparkline
        values={[120, 145, null, 130, 180]}
        labels={["周一", "周二", "周三", "周四", "周五"]}
        showZeroLine
        ariaLabel="近5日消费曲线"
      />,
    );
    assertSafeSvgMarkup(html);
    expect(html.includes('aria-label="近5日消费曲线"')).toBe(true);

    const emptyHtml = renderToStaticMarkup(<NativeSparkline values={[null, null]} />);
    expect(emptyHtml.includes("—")).toBe(true);
  });

  test("NativeCalendarHeatmap renders Chinese Monday-first monthly calendar grid with daily intensity", () => {
    const html = renderToStaticMarkup(
      <NativeCalendarHeatmap
        year={2026}
        month={12}
        today="2026-12-07"
        selectedDate="2026-12-05"
        days={[
          { date: "2026-12-01", expenseMinor: 12800, incomeMinor: 0, count: 2 },
          { date: "2026-12-05", expenseMinor: 56000, incomeMinor: 200000, count: 4 },
          { date: "2026-12-07", expenseMinor: 8800, incomeMinor: 0, count: 1 },
        ]}
      />,
    );
    assertSafeSvgMarkup(html);
    expect(html.includes("2026年12月收支热力")).toBe(true);
    expect(html.includes('data-date="2026-12-01"')).toBe(true);
    expect(html.includes('data-date="2026-12-31"')).toBe(true);
    for (const wd of ["一", "二", "三", "四", "五", "六", "日"]) {
      expect(html.includes(`>${wd}<`)).toBe(true);
    }
  });

  test("Wave 2A migrated charts and standalone primitives render cleanly with zero NaN", () => {
    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document;
    const prevGetComputedStyle = g.getComputedStyle;
    g.document = {
      documentElement: {
        classList: { toggle: () => false },
        style: { colorScheme: "", setProperty: () => {}, removeProperty: () => {} },
        dataset: {},
      },
    };
    g.getComputedStyle = () => ({ getPropertyValue: () => "" });
    try {
      const treemapHtml = renderToStaticMarkup(
        <ThemeProvider>
          <CategoryTreemap
            rows={[
              { category_id: "food", name: "餐饮", amount_minor: 320000, share: 0.64, delta_minor: null, direction: "expense", entry_count: 18 },
              { category_id: "housing", name: "住房", amount_minor: 180000, share: 0.36, delta_minor: null, direction: "expense", entry_count: 2 },
            ]}
          />
        </ThemeProvider>,
      );
      assertSafeSvgMarkup(treemapHtml);
      expect(treemapHtml.includes('data-testid="category-treemap"')).toBe(true);
      expect(treemapHtml.includes("餐饮")).toBe(true);

      const sparkHtml = renderToStaticMarkup(
        <ThemeProvider>
          <Sparkline values={[100, 220, null, 180, 310]} showAxis ariaLabel="月度支出迷你走势" />
        </ThemeProvider>,
      );
      assertSafeSvgMarkup(sparkHtml);

      const calHtml = renderToStaticMarkup(
        <LedgerCalendarView
          month="2026-12"
          today="2026-12-07"
          days={[
            { date: "2026-12-01", expense_minor: 12800, income_minor: 0, count: 2, pending_count: 1 },
            { date: "2026-12-07", expense_minor: 8800, income_minor: 500000, count: 3, pending_count: 0 },
          ]}
          onSelectDate={() => {}}
        />,
      );
      assertSafeSvgMarkup(calHtml);
      expect(calHtml.includes('data-testid="ledger-calendar-view"')).toBe(true);
      expect(calHtml.includes("待确认 1 笔")).toBe(true);

      const scrollBtnHtml = renderToStaticMarkup(<DesktopScrollTopButton />);
      expect(scrollBtnHtml.includes('data-testid="desktop-scroll-top-btn"')).toBe(true);
      expect(scrollBtnHtml.includes("回到顶部")).toBe(true);
      expect(scrollBtnHtml.includes('data-occluded="false"')).toBe(true);

      const topbarEmptyHtml = renderToStaticMarkup(
        <TopbarSubnavProvider>
          <TopbarSubnavSlot />
        </TopbarSubnavProvider>,
      );
      expect(topbarEmptyHtml).toBe("");
    } finally {
      g.document = prevDoc;
      g.getComputedStyle = prevGetComputedStyle;
    }
  });
});
