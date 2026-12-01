import type { Ref } from "react";
import {
  ratioToHeatLevel,
  type CategoryAnalyticsSuite,
  type CategoryMonthPoint,
} from "@/lib/derive/category-analytics";
import { money, moneyCompact, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { ChartHoverTooltip, ChartTooltipRow, ChartUnitBar, GAP_PATTERN, GapLegendSwatch } from "@/components/yunshu/charts/shared";
import { deltaTone, sparklineSegments } from "./chart-math";
import { DELTA_TEXT_CLASS, heatCellStyle } from "./primitives";

const SPARK_W = 56;
const SPARK_H = 20;
/** 近月偏离月均不足 ±10% 视为正常波动，不着色 */
const DEVIATION_DEADBAND = 0.1;

/** 模式 D：分类 × 月份演变矩阵（行内热力、缺口斜线、迷你趋势线与近月偏离）。 */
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

  return (
    <div ref={rootRef} className="flex flex-col gap-2.5" data-testid="category-month-matrix">
      <ChartUnitBar
        unit="元 / 月（每行按该类峰值着色）"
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

      {/* 窄屏：分类 × 月份是真二维热力（12 个月放不进 360px，转成列表就丢了矩阵语义）→ 设计过的横滑条：
          首列「分类」吸附在左，月份格 / 月均 / 近月较均随手指滑动；表格取内容宽度（w-max）不压缩列 */}
      <div
        className="overflow-x-auto max-md:overscroll-x-contain max-md:[scrollbar-width:none]"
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
          <tbody className="divide-y divide-border/60">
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
                            className="flex min-h-8 w-full items-center justify-center rounded border border-dashed border-warning/50 text-[11px] text-warning"
                            style={GAP_PATTERN.htmlStyle}
                            title={`${pt.month} 来源未覆盖（不补 0）`}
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
                        <ChartHoverTooltip
                          content={
                            <div className="flex min-w-40 flex-col gap-1">
                              <ChartTooltipRow
                                categoryId={row.categoryId}
                                iconKey={row.iconKey}
                                label={`${row.name} · ${pt.month}`}
                                value={amt > 0 ? money(amt, suite.currency) : "无消费"}
                              />
                              {amt > 0 && (
                                <ChartTooltipRow
                                  label="占该类月峰"
                                  value={percent(peakRatio, 0)}
                                />
                              )}
                            </div>
                          }
                        >
                          <button
                            type="button"
                            onClick={() => monthObj && onSelectMonth?.(monthObj)}
                            style={heatCellStyle(level)}
                            aria-label={`${row.name} ${pt.month}，${amt > 0 ? money(amt, suite.currency) : "无消费"}`}
                            className={cn(
                              "num flex h-9 w-full items-center justify-center rounded px-1 text-[11px] font-medium transition-opacity hover:opacity-85 max-md:min-w-10",
                              level >= 4 ? "text-primary-foreground" : amt > 0 ? "text-foreground" : "text-muted-foreground/60",
                            )}
                          >
                            {amt > 0 ? moneyCompact(amt).replace(/^¥/, "") : "—"}
                          </button>
                        </ChartHoverTooltip>
                      </td>
                    );
                  })}
                  <td className="num px-2 py-1.5 text-right font-medium text-foreground">
                    {row.avgMinor != null ? moneyCompact(row.avgMinor) : "—"}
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
    </div>
  );
}
