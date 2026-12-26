import { useCallback, useRef, useState, type MutableRefObject, type Ref } from "react";
import {
  ratioToHeatLevel,
  type CategoryAnalyticsSuite,
  type CategoryMonthPoint,
} from "@/lib/derive/category-analytics";
import { currencyUnit, money, moneyCompact, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { ChartTooltipRow, ChartUnitBar, GAP_PATTERN, GapLegendSwatch } from "@/components/yunshu/charts/shared";
import { deltaTone, sparklineSegments } from "./chart-math";
import { CategoryFloatingTooltip, DELTA_TEXT_CLASS, heatCellStyle } from "./primitives";

const SPARK_W = 56;
const SPARK_H = 20;
/** 近月偏离月均不足 ±10% 视为正常波动，不着色 */
const DEVIATION_DEADBAND = 0.1;

/** 模式 D：分类 × 月份热力表（行内热力、缺口斜线、迷你趋势线与近月偏离）。 */
export function TrendMatrixView({
  rootRef,
  suite,
  isMobile,
  onSelectMonth,
  onSelectCategory,
}: {
  /** 外层图表的测量容器 ref，保证切换视图前后同一个根节点被观测 */
  rootRef: Ref<HTMLDivElement>;
  suite: CategoryAnalyticsSuite;
  isMobile: boolean;
  onSelectMonth?: (month: CategoryMonthPoint) => void;
  onSelectCategory?: (categoryId: string) => void;
}) {
  const { months, hasGapMonth } = suite.monthlyTrend;
  const matrixRows = suite.stability.items.slice(0, 8);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState<{
    catId: string;
    iconKey: string;
    catName: string;
    month: string;
    covered: boolean;
    amountMinor: number;
    peakRatio: number;
    x: number;
    y: number;
    containerWidth: number;
    containerHeight: number;
  } | null>(null);

  const setMergedRef = useCallback(
    (el: HTMLDivElement | null) => {
      wrapRef.current = el;
      if (typeof rootRef === "function") {
        rootRef(el);
      } else if (rootRef && "current" in rootRef) {
        (rootRef as MutableRefObject<HTMLDivElement | null>).current = el;
      }
    },
    [rootRef],
  );

  const activateMatrixCell = (
    el: HTMLElement,
    info: {
      catId: string;
      iconKey: string;
      catName: string;
      month: string;
      covered: boolean;
      amountMinor: number;
      peakRatio: number;
    },
  ) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const wrapRect = wrap.getBoundingClientRect();
    const cellRect = el.getBoundingClientRect();
    setHovered({
      ...info,
      x: cellRect.left - wrapRect.left + cellRect.width / 2,
      y: cellRect.top - wrapRect.top + cellRect.height / 2,
      containerWidth: wrapRect.width || 560,
      containerHeight: wrapRect.height || 260,
    });
  };

  return (
    <div ref={setMergedRef} className="relative flex flex-col gap-2.5" data-testid="category-month-matrix">
      <ChartUnitBar
        unit={currencyUnit(suite.currency) + " / 月（每行按该类峰值着色）"}
        right={
          <div className="flex flex-wrap items-center gap-3">
            {hasGapMonth && (
              <span className="inline-flex items-center gap-1.5">
                <GapLegendSwatch />
                {GAP_PATTERN.label}
              </span>
            )}
            <span>
              {isMobile ? "点按月份看当月构成、点按分类看深度分析 · 可左右滑动" : "点击月份列头看当月构成，点击分类名看深度分析"}
            </span>
          </div>
        }
      />

      {/* 窄屏：保留分类行和月份列，横向滚动查看 12 个月：
          首列「分类」吸附在左，月份格 / 月均 / 近月较均随手指滑动；表格取内容宽度（w-max）不压缩列 */}
      <div
        className="overflow-x-auto max-md:overscroll-x-contain max-md:[scrollbar-width:none]"
        onScroll={() => setHovered(null)}
        {...(isMobile ? { "data-mobile-scroll": "trend-matrix" } : {})}
      >
        <table className="w-full border-collapse text-xs max-md:w-max max-md:whitespace-nowrap">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th
                scope="col"
                className="py-2 pr-2 text-left font-medium max-md:sticky max-md:left-0 max-md:z-10 max-md:bg-card max-md:pr-3 max-md:shadow-[1px_0_0_var(--border)]"
              >
                分类
              </th>
              {months.map((m) => (
                <th key={m.month} scope="col" className="px-1 py-2 text-center font-medium">
                  <button
                    type="button"
                    onClick={() => onSelectMonth?.(m)}
                    className="h-6 rounded px-1 transition-colors hover:bg-muted hover:text-foreground max-md:h-8 max-md:min-w-8"
                    aria-label={`查看 ${m.month} 分类构成`}
                  >
                    {m.label.replace("月", "")}
                  </button>
                </th>
              ))}
              <th scope="col" className="px-2 py-2 text-right font-medium">
                月均
              </th>
              <th scope="col" className="hidden px-2 py-2 text-center font-medium sm:table-cell">
                趋势
              </th>
              <th scope="col" className="py-2 pl-2 text-right font-medium">
                近月较均
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60" onMouseLeave={() => setHovered(null)}>
            {matrixRows.map((row) => {
              const rowMax = Math.max(100, row.maxMinor ?? 0);
              const devRatio =
                row.latestCovered && row.latestMinor != null && row.avgMinor != null && row.avgMinor > 0
                  ? (row.latestMinor - row.avgMinor) / row.avgMinor
                  : null;
              const devTone = deltaTone(
                devRatio != null && Math.abs(devRatio) > DEVIATION_DEADBAND ? devRatio : 0,
                suite.direction,
              );

              return (
                <tr key={row.categoryId} className="transition-colors hover:bg-muted/25">
                  <th
                    scope="row"
                    className="py-1.5 pr-2 text-left font-normal max-md:sticky max-md:left-0 max-md:z-10 max-md:bg-card max-md:pr-3 max-md:shadow-[1px_0_0_var(--border)]"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectCategory?.(row.categoryId)}
                      className="flex h-8 max-w-28 items-center gap-1.5 rounded px-1 text-left transition-colors hover:bg-muted/50 max-md:h-9"
                    >
                      <CategoryIconBadge categoryId={row.categoryId} iconKey={row.iconKey} size="xs" />
                      <span className="truncate font-medium text-foreground">{row.name}</span>
                    </button>
                  </th>
                  {row.series.map((pt, mIdx) => {
                    const monthObj = months[mIdx];
                    if (!pt.covered) {
                      return (
                        <td key={pt.month} className="p-0.5 text-center">
                          <span
                            className="flex min-h-8 w-full items-center justify-center rounded border border-dashed border-warning/50 text-2xs text-warning"
                            style={GAP_PATTERN.htmlStyle}
                            aria-label={`${row.name} ${pt.month}，来源未覆盖（不补 0）`}
                            onMouseEnter={(e) =>
                              activateMatrixCell(e.currentTarget, {
                                catId: row.categoryId,
                                iconKey: row.iconKey,
                                catName: row.name,
                                month: pt.month,
                                covered: false,
                                amountMinor: 0,
                                peakRatio: 0,
                              })
                            }
                            onMouseLeave={() => setHovered(null)}
                          >
                            —
                          </span>
                        </td>
                      );
                    }
                    const amt = pt.amountMinor ?? 0;
                    const level = ratioToHeatLevel(amt, rowMax);
                    const peakRatio = rowMax > 0 ? amt / rowMax : 0;
                    return (
                      <td key={pt.month} className="p-0.5 text-center">
                        <button
                          type="button"
                          onMouseEnter={(e) =>
                            activateMatrixCell(e.currentTarget, {
                              catId: row.categoryId,
                              iconKey: row.iconKey,
                              catName: row.name,
                              month: pt.month,
                              covered: true,
                              amountMinor: amt,
                              peakRatio,
                            })
                          }
                          onMouseLeave={() => setHovered(null)}
                          onFocus={(e) =>
                            activateMatrixCell(e.currentTarget, {
                              catId: row.categoryId,
                              iconKey: row.iconKey,
                              catName: row.name,
                              month: pt.month,
                              covered: true,
                              amountMinor: amt,
                              peakRatio,
                            })
                          }
                          onBlur={() => setHovered(null)}
                          onClick={() => monthObj && onSelectMonth?.(monthObj)}
                          style={heatCellStyle(level)}
                          aria-label={`${row.name} ${pt.month}，${amt > 0 ? money(amt, suite.currency) : "无消费"}`}
                          className={cn(
                            "num flex h-9 w-full items-center justify-center rounded px-1 text-2xs font-medium transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-w-10",
                            level >= 4 ? "text-primary-foreground" : amt > 0 ? "text-foreground" : "text-muted-foreground/60",
                          )}
                        >
                          {amt > 0 ? moneyCompact(amt, suite.currency).replace(/^(?:¥|[A-Z]{3} )/, "") : "—"}
                        </button>
                      </td>
                    );
                  })}
                  <td className="num px-2 py-1.5 text-right font-medium text-foreground">
                    {row.avgMinor != null ? moneyCompact(row.avgMinor, suite.currency) : "—"}
                  </td>
                  <td className="hidden px-2 py-1.5 text-center sm:table-cell">
                    <svg aria-hidden="true" width={SPARK_W} height={SPARK_H} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} className="mx-auto block">
                      {sparklineSegments(row.series, rowMax, SPARK_W, SPARK_H).map((pts, i) => (
                        <polyline
                          key={i}
                          points={pts}
                          fill="none"
                          stroke="var(--series-accent)"
                          strokeWidth={1.5}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ))}
                    </svg>
                  </td>
                  <td className={cn("num py-1.5 pl-2 text-right font-medium", DELTA_TEXT_CLASS[devTone])}>
                    {devRatio != null ? percent(devRatio, 0, true) : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {hovered && (
        <CategoryFloatingTooltip
          x={hovered.x}
          y={hovered.y}
          containerWidth={hovered.containerWidth}
          containerHeight={hovered.containerHeight}
          offsetX={16}
          offsetY={22}
          estimatedHeight={84}
          categoryId={hovered.catId}
          iconKey={hovered.iconKey}
          title={`${hovered.catName} · ${hovered.month}`}
          value={!hovered.covered ? "缺口（非 0）" : hovered.amountMinor > 0 ? money(hovered.amountMinor, suite.currency) : "无消费"}
          testId="trend-matrix-floating-tooltip"
        >
          {!hovered.covered ? (
            <p className="text-warning">该月无账单来源覆盖，不补 0</p>
          ) : hovered.amountMinor > 0 ? (
            <ChartTooltipRow label="占该类月峰" value={percent(hovered.peakRatio, 0)} />
          ) : null}
        </CategoryFloatingTooltip>
      )}
    </div>
  );
}
