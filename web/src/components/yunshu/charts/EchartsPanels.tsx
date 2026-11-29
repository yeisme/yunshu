import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { EChart } from "./EChart";
import type { Budget, CategoryShare, DailyPoint } from "@/mygo";
import { money, moneyCompact, percent } from "@/lib/format";
import { type ChartTheme } from "@/lib/chart-theme";
import { resolveCategoryColorIndex } from "@/lib/category-palette";
import { useIsMobile } from "@/lib/use-mobile";
import {
  ChartEmptyState,
  ChartSparseSummary,
  ChartUnitBar,
  contrastRatio,
  createGapPatternCanvas,
  ensureMinContrast,
  GapLegendSwatch,
  resolveCssColorHex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

const tip = (t: ChartTheme) => ({
  backgroundColor: t.surface,
  borderColor: t.grid,
  textStyle: { color: t.fg, fontSize: 12 },
  extraCssText: "border-radius:8px;border-width:1px",
});

/** 逐日日历热力（ECharts calendar + heatmap）：无记录灰格、未到虚格、缺口斜线格；颜色只表示有记录的金额。 */
export function CalendarHeatmap({
  points,
  month,
  unit = "元",
  onPointSelect,
}: {
  points: DailyPoint[];
  month: string;
  unit?: string;
  onPointSelect?: ChartPointSelectHandler<DailyPoint>;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);

  const observed = points.filter((p) => p.state === "observed");
  const hasGap = points.some((p) => p.state === "unavailable");

  const buildPayload = (p: DailyPoint): ChartDrilldownPayload<DailyPoint> => {
    const isGap = p.state === "unavailable";
    return {
      chartId: "calendar-heatmap",
      title: `每日热力 · ${p.business_date}`,
      time: p.business_date,
      value: p.state === "observed" ? money(p.amount_minor) : "—",
      rawValue: p.amount_minor,
      unit,
      source: "Ledger.Entries · 已确认",
      status: isGap ? "gap" : p.state === "no_record" ? "no_record" : p.state === "future" ? "future" : "observed",
      statusLabel:
        p.state === "observed"
          ? `${p.entry_count} 笔已确认`
          : p.state === "no_record"
            ? "无记录（来源已覆盖）"
            : p.state === "future"
              ? "未到"
              : "缺口（来源未覆盖）",
      note: isGap ? "来源未覆盖该日，不补 0" : undefined,
      formula: "agg-v1",
      raw: p,
    };
  };

  const drill = useChartDrilldown<DailyPoint>(points.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const p = points[idx];
      return p ? buildPayload(p) : null;
    },
    insideButton,
  });

  const gapCanvas = useMemo(() => createGapPatternCanvas(t.warningSafe, t.dark), [t.warningSafe, t.dark]);

  const option = useMemo<EChartsCoreOption>(() => {
    const max = Math.max(1, ...observed.map((p) => (p.amount_minor ?? 0) / 100));
    const lowColor = ensureMinContrast(t.chartLow, t.surface, t.fg, 3.0);
    const midColor = ensureMinContrast(t.chartMid, t.surface, t.fg, 3.0);
    const highColor = ensureMinContrast(t.chartHigh, t.surface, t.fg, 3.0);
    const zeroColor = ensureMinContrast(t.chartZero, t.surface, t.fg, 2.0);
    const data = points.map((p) => [
      p.business_date,
      p.state === "observed" ? (p.amount_minor ?? 0) / 100 : p.state === "no_record" ? 0 : -1,
      p.state,
      p.entry_count,
    ]);
    return {
      tooltip: {
        ...tip(t),
        formatter: (x: { value: [string, number, string, number] }) => {
          const [d, v, s, n] = x.value;
          const text =
            s === "observed"
              ? `${money(Math.round(v * 100))} · ${n} 笔`
              : s === "no_record"
                ? "无记录（来源已覆盖）"
                : s === "future"
                  ? "未到"
                  : "无数据（来源未覆盖，不补 0）";
          return `${d.slice(5)}<br/>${text}`;
        },
      },
      visualMap: {
        show: false,
        type: "piecewise",
        dimension: 1,
        pieces: [
          {
            lt: 0,
            color: gapCanvas ? { image: gapCanvas, repeat: "repeat" } : t.warningSafe,
          },
          { value: 0, color: zeroColor },
          { gt: 0, lte: max * 0.15, color: lowColor },
          { gt: max * 0.15, lte: max * 0.4, color: midColor },
          { gt: max * 0.4, lte: max * 0.75, color: highColor },
          { gt: max * 0.75, color: t.series3Safe },
        ],
      },
      calendar: {
        range: month,
        orient: "horizontal",
        cellSize: ["auto", 26],
        top: 26,
        left: 30,
        right: 8,
        bottom: 4,
        splitLine: { show: false },
        itemStyle: { borderWidth: 3, borderColor: t.surface, color: "transparent" },
        dayLabel: { firstDay: 1, nameMap: ["日", "一", "二", "三", "四", "五", "六"], color: t.muted, fontSize: 11 },
        monthLabel: { show: false },
        yearLabel: { show: false },
      },
      series: [
        {
          type: "heatmap",
          coordinateSystem: "calendar",
          data,
          itemStyle: { borderRadius: 4 },
          label: { show: true, fontSize: 11, color: t.muted, formatter: (x: { value: [string, number] }) => String(Number(x.value[0].slice(8))) },
        },
      ],
    };
  }, [points, observed, month, t, gapCanvas]);

  if (observed.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant={hasGap ? "gap" : "zero"}
          reason={hasGap ? "本月来源未覆盖" : "本月暂无已确认支出"}
          detail={hasGap ? "存在来源覆盖缺口，缺口日不补 0。" : "来源已覆盖，本月暂无支出。"}
        />
      </div>
    );
  }

  if (observed.length < 3) {
    const summaryItems = observed.map((p) => ({
      key: p.business_date,
      label: p.business_date.slice(5),
      valueText: money(p.amount_minor),
      note: `${p.entry_count} 笔已确认`,
      payload: buildPayload(p),
    }));
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel={`${month} 日历支出稀疏摘要`}
          insideButton={insideButton}
          summaryText={`本月仅 ${observed.length} 天有已确认支出，少于 3 个点暂不绘制日历热力图。`}
          onSelect={(_, pl) => {
            const idx = points.findIndex((x) => x.business_date === pl.raw.business_date);
            drill.triggerAt(idx >= 0 ? idx : 0, pl);
          }}
        />
        {drill.sheetElement}
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="flex flex-col gap-1.5">
      <ChartUnitBar
        unit={unit}
        right={
          hasGap ? (
            <span className="inline-flex items-center gap-1.5">
              <GapLegendSwatch />
              斜线 = 缺口
            </span>
          ) : undefined
        }
      />
      <EChart
        option={option}
        height={210}
        focusable={!insideButton}
        ariaLabel={`${month} 每日支出日历热力图，点击或按回车查看明细`}
        onKeyDown={drill.handleKeyDown}
        onChartClick={(params) => {
          const p = params as { dataIndex?: number; value?: [string] };
          const idx =
            typeof p?.dataIndex === "number"
              ? p.dataIndex
              : p?.value?.[0]
                ? points.findIndex((pt) => pt.business_date === p.value?.[0])
                : -1;
          if (idx >= 0) drill.triggerAt(idx);
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <span>低</span>
          <span className="inline-block size-3 rounded-xs border border-border/50" style={{ backgroundColor: "var(--chart-zero)" }} title="¥0" />
          <span className="inline-block size-3 rounded-xs" style={{ backgroundColor: "var(--chart-low)" }} />
          <span className="inline-block size-3 rounded-xs" style={{ backgroundColor: "var(--chart-mid)" }} />
          <span className="inline-block size-3 rounded-xs" style={{ backgroundColor: "var(--chart-high)" }} />
          <span className="inline-block size-3 rounded-xs" style={{ backgroundColor: "var(--series-3)" }} />
          <span>高</span>
        </div>
        <span className="num">
          ¥0 → {money(Math.max(0, ...observed.map((p) => p.amount_minor ?? 0)), "CNY", { whole: true })}
        </span>
      </div>
      {drill.sheetElement}
    </div>
  );
}

/** 分类树图（ECharts treemap）：面积 = 金额，深浅双态克制灰阶 + 首项系统蓝强调，「未归类」琥珀色提醒处理。 */
export function CategoryTreemap({
  rows,
  unit = "元",
  height = 210,
  onPointSelect,
}: {
  rows: CategoryShare[];
  unit?: string;
  height?: number;
  onPointSelect?: ChartPointSelectHandler<CategoryShare>;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const isMobile = useIsMobile();

  const activeRows = rows.filter((r) => r.amount_minor > 0);

  const buildPayload = (r: CategoryShare): ChartDrilldownPayload<CategoryShare> => ({
    chartId: "category-treemap",
    title: `分类树图 · ${r.name}`,
    time: "当前区间已确认",
    value: money(r.amount_minor),
    rawValue: r.amount_minor,
    unit,
    source: "Ledger.Entries · category",
    status: r.category_id === "uncategorized" ? "partial" : "observed",
    statusLabel: r.category_id === "uncategorized" ? "未归类" : `${r.entry_count} 笔已确认`,
    breakdown: [
      { label: "分类金额", value: money(r.amount_minor) },
      { label: "占比", value: percent(r.share) },
    ],
    formula: "agg-category-v1",
    raw: r,
  });

  const drill = useChartDrilldown<CategoryShare>(activeRows.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const r = activeRows[idx];
      return r ? buildPayload(r) : null;
    },
    insideButton,
  });

  const option = useMemo<EChartsCoreOption>(() => {
    const surfaceHex = resolveCssColorHex(t.surface, t.surface);
    const fgHex = resolveCssColorHex(t.fg, t.fg);

    // 深色态严禁把最大色块填成刺眼亮白（--series-1），改用深蓝首项 + 深灰阶梯面配合高对比浅字；
    // 浅色态首项用系统蓝强调，其余走克制中立灰阶，文字自动按 WCAG 对比度在浅/深间择优。
    const shades = t.dark
      ? [
          resolveCssColorHex(t.chartLow, t.accentSafe),
          resolveCssColorHex(t.chart[4] ?? t.chartZero, t.chartZero),
          resolveCssColorHex(t.chartZero, t.series3),
          resolveCssColorHex(t.chart[3] ?? t.series3, t.series3),
          resolveCssColorHex(t.series3, t.series3),
        ]
      : [
          resolveCssColorHex(t.accentSafe, t.accent),
          resolveCssColorHex(t.series1Safe, t.series1),
          resolveCssColorHex(t.series2Safe, t.series2),
          resolveCssColorHex(t.chart[3] ?? t.series2Safe, t.series2),
          resolveCssColorHex(t.chart[2] ?? t.series3Safe, t.series3),
        ];

    const pickLabelColor = (bg: string) =>
      contrastRatio(bg, fgHex) >= contrastRatio(bg, surfaceHex) ? fgHex : surfaceHex;

    return {
      tooltip: {
        ...tip(t),
        formatter: (x: { name: string; value: number; data: { share: number | null; entryCount?: number } }) =>
          `${x.name}<br/>${money(Math.round(x.value * 100))} · ${percent(x.data.share)}${x.data.entryCount ? ` · ${x.data.entryCount} 笔` : ""}`,
      },
      series: [
        {
          type: "treemap",
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          label: {
            show: true,
            overflow: "truncate",
            formatter: (x: { name: string; value: number; data: { share: number | null } }) => {
              const share = x.data?.share ?? 0;
              const amt = moneyCompact(Math.round(x.value * 100));
              // 窄屏：色块形状由 squarify 随宽度决定，12% 的块也可能被挤成 64px 宽的竖条，金额只会被截成「¥5,…」。
              // 所以只给占比 ≥ 20% 的大块写「金额 · 占比」，其余只写名称（金额在排行 / 环形视图里完整可读，点按色块也能进明细）。
              if (isMobile) return share >= 0.2 ? `${x.name}\n${amt} · ${percent(share, 0)}` : x.name;
              if (share >= 0.09) return `${x.name}\n${amt} · ${percent(share, 0)}`;
              if (share >= 0.04) return `${x.name}\n${amt}`;
              return x.name;
            },
            fontSize: 12,
            lineHeight: 16,
            fontWeight: 500,
          },
          itemStyle: { borderColor: surfaceHex, borderWidth: 2, gapWidth: 2, borderRadius: 6 },
          data: activeRows.map((r, i) => {
            const catIdx = resolveCategoryColorIndex(r.category_id);
            const fallbackBg = shades[i % shades.length] ?? shades[0]!;
            const catBg = resolveCssColorHex(t.categories[catIdx] ?? fallbackBg, fallbackBg);
            const bg =
              r.category_id === "uncategorized"
                ? resolveCssColorHex(t.warningSafe, t.warning)
                : catBg;
            return {
              name: r.name,
              value: r.amount_minor / 100,
              share: r.share,
              entryCount: r.entry_count,
              itemStyle: { color: bg },
              label: { color: pickLabelColor(bg) },
            };
          }),
        },
      ],
    };
  }, [activeRows, t, isMobile]);

  if (activeRows.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState variant="zero" reason="当前区间暂无分类支出" detail="来源已覆盖，这段时间没有已确认分类支出。" />
      </div>
    );
  }

  if (activeRows.length < 3) {
    const summaryItems = activeRows.map((r) => ({
      key: r.category_id,
      label: `${r.name} · ${percent(r.share, 0)}`,
      valueText: money(r.amount_minor),
      note: `${r.entry_count} 笔`,
      payload: buildPayload(r),
    }));
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="当前区间分类树图稀疏摘要"
          insideButton={insideButton}
          summaryText={`仅 ${activeRows.length} 个分类有支出，少于 3 类时收紧为摘要视图。`}
          onSelect={(idx, pl) => drill.triggerAt(idx, pl)}
        />
        {drill.sheetElement}
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="flex flex-col gap-1.5">
      <ChartUnitBar
        unit={unit}
        right={<span>{isMobile ? "面积 = 金额占比 · 点按色块看明细" : "面积 = 金额占比 · 点击色块或按回车查看明细"}</span>}
      />
      <EChart
        option={option}
        height={height}
        focusable={!insideButton}
        ariaLabel="当前区间分类构成树图，点击或按回车查看明细"
        onKeyDown={drill.handleKeyDown}
        onChartClick={(params) => {
          const p = params as { name?: string };
          const idx = p?.name ? activeRows.findIndex((r) => r.name === p.name) : -1;
          if (idx >= 0) drill.triggerAt(idx);
        }}
      />
      {drill.sheetElement}
    </div>
  );
}

/** 仪表盘（ECharts gauge）：本月已确认支出占可支配额；没有收入口径时显示空态而不是 0%。 */
export function BudgetGauge({
  budget,
  unit = "%",
  onPointSelect,
}: {
  budget: Budget;
  unit?: string;
  onPointSelect?: ChartPointSelectHandler<Budget>;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);

  const buildPayload = (b: Budget): ChartDrilldownPayload<Budget> => ({
    chartId: "budget-gauge",
    title: "本月支出占可支配比例",
    time: "本月至今",
    value: b.state === "observed" ? percent(b.ratio) : "—",
    rawValue: b.ratio,
    unit,
    source: `Ledger.Today.budget · ${b.basis || "收入口径"}`,
    status: b.state === "observed" ? "observed" : "unavailable",
    statusLabel: b.state === "observed" ? "可计算" : b.unavailable_cause || "缺少收入口径",
    breakdown: [
      { label: "已确认支出", value: money(b.spent_minor) },
      { label: "可支配额度", value: money(b.disposable_minor), tone: "muted" },
      { label: "占可支配比例", value: percent(b.ratio) },
    ],
    formula: "budget-ratio-v1",
    raw: b,
  });

  const drill = useChartDrilldown<Budget>(1, {
    onPointSelect,
    buildPayload: () => buildPayload(budget),
    insideButton,
  });

  const option = useMemo<EChartsCoreOption>(() => {
    const v = Math.round((budget.ratio ?? 0) * 1000) / 10;
    const mutedTrack = ensureMinContrast(t.muted, t.surface, t.fg, 2.2);
    return {
      series: [
        {
          type: "gauge",
          startAngle: 210,
          endAngle: -30,
          min: 0,
          max: 100,
          radius: "96%",
          center: ["50%", "58%"],
          progress: {
            show: true,
            width: 12,
            roundCap: true,
            itemStyle: { color: v >= 90 ? t.negativeSafe : v >= 70 ? t.warningSafe : t.accentSafe },
          },
          axisLine: {
            lineStyle: {
              width: 12,
              color: [
                [0.7, mutedTrack],
                [0.9, t.warningSafe],
                [1, t.negativeSafe],
              ],
            },
          },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: {
            distance: -32,
            color: t.muted,
            fontSize: 11,
            formatter: (x: number) => (x % 50 === 0 ? `${x}%` : ""),
          },
          pointer: { show: false },
          anchor: { show: false },
          title: { offsetCenter: [0, "38%"], color: t.muted, fontSize: 11 },
          detail: { offsetCenter: [0, "4%"], valueAnimation: false, formatter: "{value}%", color: t.fg, fontSize: 26, fontWeight: 600 },
          data: [{ value: v, name: "占可支配" }],
        },
      ],
    };
  }, [budget, t]);

  if (budget.state !== "observed") {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="unavailable"
          reason="缺少收入口径，算不出占比"
          detail={budget.unavailable_cause || "请先导入或配置收入来源，云枢不用 0% 代替未知。"}
        />
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="flex flex-col gap-1">
      <ChartUnitBar unit={unit} right={<span>{budget.basis || "支出 ÷ 可支配"}</span>} />
      <EChart
        option={option}
        height={190}
        focusable={!insideButton}
        ariaLabel={`本月支出占可支配 ${percent(budget.ratio)}，点击或按回车查看明细`}
        onKeyDown={drill.handleKeyDown}
        onChartClick={() => drill.triggerAt(0)}
      />
      {drill.sheetElement}
    </div>
  );
}
