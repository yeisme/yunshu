import { useMemo, useState } from "react";
import type { CategoryShare } from "@/mygo";
import { money, percent } from "@/lib/format";
import { resolveCategoryColorIndex } from "@/lib/category-palette";
import {
  ChartEmptyState,
  ChartFloatingTooltip,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

interface TreemapRect {
  readonly row: CategoryShare;
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** 二分面积切分树图布局（保证零 NaN、紧凑纵横比，兼容任意正数序列）。 */
function computeTreemapLayout(
  rows: readonly CategoryShare[],
  width: number,
  height: number,
): TreemapRect[] {
  const indexed = rows
    .map((row, index) => ({ row, index }))
    .filter((item) => item.row.amount_minor > 0)
    .sort((a, b) => b.row.amount_minor - a.row.amount_minor);

  const out: TreemapRect[] = [];

  function partition(
    items: readonly { row: CategoryShare; index: number }[],
    x: number,
    y: number,
    w: number,
    h: number,
  ) {
    if (items.length === 0 || w <= 0 || h <= 0) return;
    if (items.length === 1) {
      const only = items[0]!;
      out.push({ row: only.row, index: only.index, x, y, w, h });
      return;
    }
    const total = items.reduce((s, it) => s + it.row.amount_minor, 0);
    if (total <= 0) return;

    let acc = 0;
    let split = 1;
    const half = total / 2;
    for (let i = 0; i < items.length - 1; i += 1) {
      acc += items[i]!.row.amount_minor;
      split = i + 1;
      if (acc >= half) break;
    }

    const left = items.slice(0, split);
    const right = items.slice(split);
    const leftRatio = Math.max(0.08, Math.min(0.92, acc / total));

    if (w >= h) {
      const lw = w * leftRatio;
      partition(left, x, y, lw, h);
      partition(right, x + lw, y, w - lw, h);
    } else {
      const lh = h * leftRatio;
      partition(left, x, y, w, lh);
      partition(right, x, y + lh, w, h - lh);
    }
  }

  partition(indexed, 0, 0, Math.max(120, width), Math.max(120, height));
  return out;
}

/** 纯原生 SVG 分类面积树图：面积 = 金额，深浅双态克制分类语义色，「未归类」琥珀提醒处理。 */
export function CategoryTreemap({
  rows,
  currency = "CNY",
  unit = currency === "CNY" ? "元" : currency,
  height = 240,
  onPointSelect,
}: {
  rows: CategoryShare[];
  currency?: string;
  unit?: string;
  height?: number;
  onPointSelect?: ChartPointSelectHandler<CategoryShare>;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const activeRows = useMemo(() => rows.filter((r) => r.amount_minor > 0), [rows]);
  const width = measuredW > 80 ? measuredW : 560;

  const rects = useMemo(
    () => computeTreemapLayout(activeRows, width, height),
    [activeRows, width, height],
  );

  const buildPayload = (r: CategoryShare): ChartDrilldownPayload<CategoryShare> => ({
    chartId: "category-treemap",
    title: `分类树图 · ${r.name}`,
    time: "当前区间已确认",
    value: money(r.amount_minor, currency),
    rawValue: r.amount_minor,
    unit,
    source: "Ledger.Entries · category",
    status: r.category_id === "uncategorized" ? "partial" : "observed",
    statusLabel: r.category_id === "uncategorized" ? "未归类" : `${r.entry_count} 笔已确认`,
    breakdown: [
      { label: "分类金额", value: money(r.amount_minor, currency) },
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
    ariaLabel: "分类消费树图",
  });

  if (activeRows.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="zero"
          reason="当前区间暂无可绘制分类"
          detail="导入并确认支出账目后，这里按金额面积展示分类占比树图。"
        />
      </div>
    );
  }

  const hoveredRect = hoverIdx != null ? rects.find((r) => r.index === hoverIdx) ?? null : null;

  const tileFill = (r: CategoryShare, rank: number) => {
    if (r.category_id === "uncategorized") return t.warningSafe;
    if (rank === 0) return t.accentSafe;
    const toneIdx = resolveCategoryColorIndex(r.category_id);
    return t.categories[toneIdx] ?? t.series2Safe;
  };

  return (
    <div ref={wrapRef} className="flex flex-col gap-2" data-testid="category-treemap">
      <ChartUnitBar
        unit={unit}
        right={<span>面积代表已确认金额，点选分类查看明细</span>}
      />

      <div className="relative">
        {hoveredRect ? (
          <ChartFloatingTooltip
            x={hoveredRect.x + hoveredRect.w / 2}
            y={hoveredRect.y + hoveredRect.h / 2}
            containerWidth={width}
            containerHeight={height}
            placement="auto"
            estimatedWidth={210}
            estimatedHeight={96}
            data-testid="category-treemap-floating-tooltip"
          >
            <ChartTooltipCard
              title={hoveredRect.row.name}
              value={money(hoveredRect.row.amount_minor, currency)}
              subtitle={
                hoveredRect.row.category_id === "uncategorized"
                  ? "未归类 · 建议补充分类"
                  : `${hoveredRect.row.entry_count} 笔已确认`
              }
            >
              <ChartTooltipRow label="占区间总额" value={percent(hoveredRect.row.share, 1)} />
            </ChartTooltipCard>
          </ChartFloatingTooltip>
        ) : null}

        <svg
          role="img"
          aria-label="分类消费面积树图，点击分类块查看明细"
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full overflow-hidden rounded-xl"
          onMouseLeave={() => setHoverIdx(null)}
        >
        {rects.map((rect, rank) => {
          const pad = 2;
          const rx = rect.x + pad;
          const ry = rect.y + pad;
          const rw = Math.max(0, rect.w - pad * 2);
          const rh = Math.max(0, rect.h - pad * 2);
          const fill = tileFill(rect.row, rank);
          const isDimmed = hoverIdx != null && hoverIdx !== rect.index;
          const showLabel = rw >= 58 && rh >= 28;
          const showMetric = rw >= 76 && rh >= 48;

          return (
            <g
              key={rect.row.category_id}
              className="cursor-pointer"
              opacity={isDimmed ? 0.55 : 1}
              onMouseEnter={() => setHoverIdx(rect.index)}
              onClick={() => drill.triggerAt(rect.index)}
            >
              <rect
                x={Number(rx.toFixed(1))}
                y={Number(ry.toFixed(1))}
                width={Number(rw.toFixed(1))}
                height={Number(rh.toFixed(1))}
                rx={8}
                fill={fill}
                fillOpacity={t.dark ? 0.28 : 0.16}
                stroke={fill}
                strokeOpacity={t.dark ? 0.65 : 0.45}
                strokeWidth={1.25}
              />
              {showLabel ? (
                <text
                  x={Number((rx + 10).toFixed(1))}
                  y={Number((ry + 20).toFixed(1))}
                  fill="var(--foreground)"
                  fontSize={12}
                  fontWeight={600}
                >
                  {rect.row.name.length > Math.max(2, Math.floor((rw - 20) / 13))
                    ? `${rect.row.name.slice(0, Math.max(2, Math.floor((rw - 20) / 13)) - 1)}…`
                    : rect.row.name}
                </text>
              ) : null}
              {showMetric ? (
                <text
                  x={Number((rx + 10).toFixed(1))}
                  y={Number((ry + 38).toFixed(1))}
                  fill="var(--muted-foreground)"
                  fontSize={11}
                  className="num"
                >
                  {money(rect.row.amount_minor, currency)} · {percent(rect.row.share, 0)}
                </text>
              ) : null}
            </g>
          );
        })}
        </svg>
      </div>

      {drill.sheetElement}
    </div>
  );
}
