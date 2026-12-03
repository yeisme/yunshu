import { useState } from "react";
import type { EntryRow } from "@/mygo";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type {
  CategoryAnalyticsSuite,
  WeekdayHeatmapCell,
  WeekdayHeatmapRow,
} from "@/lib/derive/category-analytics";
import { money, moneyCompact, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { ChartEmptyState, ChartHoverTooltip, ChartTooltipRow, ChartUnitBar } from "@/components/yunshu/charts/shared";
import { phoneCellAmount } from "./chart-math";
import { HeatScaleLegend, heatCellStyle } from "./primitives";

type HeatmapNormMode = "row" | "global";

/** 桌面格子写「1,234」（去掉 ¥），手机写紧凑整数，保证 11px 字号放得进窄格。 */
const cellAmount = (minor: number, isMobile: boolean) =>
  isMobile ? phoneCellAmount(minor) : moneyCompact(minor).replace(/^¥/, "");

/** 分类 × 星期消费热力矩阵：默认按行内分布着色，可切到全矩阵金额对比。 */
export function CategoryWeekdayHeatmap({
  suite,
  onSelectCell,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  onSelectCell: (row: WeekdayHeatmapRow, cell: WeekdayHeatmapCell) => void;
  onSelectCategory: (categoryId: string) => void;
}) {
  const { rows, weekdayLabels, weekdayTotals } = suite.weekdayHeatmap;
  const [hovered, setHovered] = useState<{ catId: string; iconKey: string; catName: string; cell: WeekdayHeatmapCell } | null>(null);
  // 默认按行内分布着色，避免房租等单项大类把餐饮/交通的周内规律全压成淡色
  const [normMode, setNormMode] = useState<HeatmapNormMode>("row");
  const isMobile = useIsMobile();

  if (rows.length === 0) {
    return (
      <ChartEmptyState
        variant="zero"
        reason="当前区间暂无星期分布数据"
        detail="确认流水后自动统计各分类在周一至周日的消费密度。"
      />
    );
  }

  // 合计行的周末占比：桌面放在末列，手机并进首列副行
  const totalAll = weekdayTotals.reduce((sum, v) => sum + v, 0);
  const weekendAll = (weekdayTotals[5] ?? 0) + (weekdayTotals[6] ?? 0);
  const weekendAllText = totalAll > 0 ? percent(weekendAll / totalAll, 0) : "—";

  return (
    <div className="flex flex-col gap-2.5" data-testid="category-weekday-heatmap">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartUnitBar
          className="flex-1 max-md:basis-full"
          unit="元 / 格"
          right={
            <span aria-live="polite" className="num inline-flex items-center gap-1.5">
              {hovered ? (
                <>
                  <CategoryIconBadge categoryId={hovered.catId} iconKey={hovered.iconKey} size="xs" />
                  <span>
                    {hovered.catName} · {hovered.cell.weekdayLabel}：{money(hovered.cell.amountMinor, suite.currency)}（{hovered.cell.count} 笔 · 占该类 {percent(hovered.cell.rowRatio, 0)}）
                  </span>
                </>
              ) : normMode === "row" ? (
                "每行按自身峰值着色 · 识别周内习惯"
              ) : (
                "按全矩阵峰值着色 · 对比绝对金额"
              )}
            </span>
          }
        />

        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={normMode}
          onValueChange={(v) => v && setNormMode(v as HeatmapNormMode)}
          aria-label="切换热力色阶归一化方式"
        >
          <ToggleGroupItem value="row" className="px-2 text-xs max-md:h-9" data-testid="heatmap-norm-row">
            行内分布
          </ToggleGroupItem>
          <ToggleGroupItem value="global" className="px-2 text-xs max-md:h-9" data-testid="heatmap-norm-global">
            全局金额
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {/* 窄屏：table-fixed + 首列 3.5rem + 7 个等宽日列（≈32px），「周末占比」并进首列副行 → 360px 内完整放下，无需横滑 */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs max-md:table-fixed">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="py-2 pr-2 text-left font-medium max-md:w-14 max-md:pr-1">
                分类
              </th>
              {weekdayLabels.map((day, idx) => (
                <th key={day} scope="col" className={cn("px-1 py-2 text-center font-medium max-md:px-0", idx >= 5 && "text-foreground")}>
                  {day.replace("周", "")}
                </th>
              ))}
              {!isMobile && (
                <th scope="col" className="py-2 pl-2 text-right font-medium">
                  周末占比
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {rows.map((row) => {
              return (
                <tr key={row.categoryId}>
                  <th scope="row" className="py-1.5 pr-2 text-left font-normal max-md:pr-1">
                    <button
                      type="button"
                      onClick={() => onSelectCategory(row.categoryId)}
                      className="flex h-8 max-w-28 items-center gap-1.5 rounded px-1 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-10 max-md:w-full max-md:max-w-full max-md:flex-col max-md:items-start max-md:justify-center max-md:gap-0 max-md:px-0"
                      aria-label={`查看「${row.name}」分类详情`}
                    >
                      {!isMobile && <CategoryIconBadge categoryId={row.categoryId} iconKey={row.iconKey} size="xs" />}
                      <span className="truncate font-medium text-foreground max-md:max-w-full">{row.name}</span>
                      {isMobile && (
                        <span className="num text-[11px] leading-4 whitespace-nowrap text-muted-foreground">
                          周末 {row.weekendRatio != null ? percent(row.weekendRatio, 0) : "—"}
                        </span>
                      )}
                    </button>
                  </th>
                  {row.cells.map((cell) => {
                    const activeLevel = normMode === "row" ? cell.rowHeatLevel : cell.heatLevel;
                    return (
                      <td key={cell.weekdayIndex} className="p-0.5 text-center max-md:p-px">
                        {cell.amountMinor > 0 ? (
                          <ChartHoverTooltip
                            content={
                              <div className="flex min-w-44 flex-col gap-1">
                                <ChartTooltipRow
                                  categoryId={row.categoryId}
                                  iconKey={row.iconKey}
                                  label={`${row.name} · ${cell.weekdayLabel}`}
                                  value={money(cell.amountMinor, suite.currency)}
                                />
                                <ChartTooltipRow
                                  label="笔数 / 占该类"
                                  value={`${cell.count} 笔 · ${percent(cell.rowRatio, 0)}`}
                                />
                                {cell.count > 0 && (
                                  <ChartTooltipRow
                                    label="单笔均价"
                                    value={money(
                                      Number.isSafeInteger(Math.round(cell.amountMinor / cell.count))
                                        ? Math.round(cell.amountMinor / cell.count)
                                        : null,
                                      suite.currency,
                                    )}
                                  />
                                )}
                              </div>
                            }
                          >
                            <button
                              type="button"
                              onMouseEnter={() => setHovered({ catId: row.categoryId, iconKey: row.iconKey, catName: row.name, cell })}
                              onMouseLeave={() => setHovered(null)}
                              onFocus={() => setHovered({ catId: row.categoryId, iconKey: row.iconKey, catName: row.name, cell })}
                              onBlur={() => setHovered(null)}
                              onClick={() => onSelectCell(row, cell)}
                              style={heatCellStyle(activeLevel)}
                              aria-label={`${row.name} ${cell.weekdayLabel}，${money(cell.amountMinor, suite.currency)}，${cell.count} 笔，点击查看明细`}
                              className={cn(
                                "num flex h-9 w-full items-center justify-center rounded-md px-1 text-[11px] font-medium transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:rounded max-md:px-0",
                                activeLevel >= 4 ? "text-primary-foreground" : "text-foreground",
                              )}
                            >
                              {cellAmount(cell.amountMinor, isMobile)}
                            </button>
                          </ChartHoverTooltip>
                        ) : (
                          <span
                            className="flex h-9 w-full items-center justify-center rounded-md text-[11px] text-muted-foreground/60 max-md:rounded"
                            style={heatCellStyle(0)}
                            aria-label={`${row.name} ${cell.weekdayLabel}，无消费`}
                          >
                            —
                          </span>
                        )}
                      </td>
                    );
                  })}
                  {!isMobile && (
                    <td className="num py-1.5 pl-2 text-right font-medium text-foreground">
                      {row.weekendRatio != null ? percent(row.weekendRatio, 0) : "—"}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-border text-[11px] text-muted-foreground">
              <th scope="row" className="py-2 pr-2 text-left font-medium max-md:pr-1">
                合计
                {isMobile && (
                  <span className="num block text-[11px] leading-4 font-normal whitespace-nowrap">周末 {weekendAllText}</span>
                )}
              </th>
              {weekdayTotals.map((amt, idx) => (
                <td key={idx} className="num px-1 py-2 text-center font-medium text-foreground max-md:px-0">
                  {amt > 0 ? cellAmount(amt, isMobile) : "—"}
                </td>
              ))}
              {!isMobile && <td className="num py-2 pl-2 text-right font-medium text-muted-foreground">{weekendAllText}</td>}
            </tr>
          </tfoot>
        </table>
      </div>

      {/* 4 阶色阶图例 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2 text-[11px] text-muted-foreground">
        <span>点按有数格展开该日流水明细</span>
        <HeatScaleLegend />
      </div>
    </div>
  );
}

/** 单元格下钻流水列表（供热力矩阵点按格使用） */
export function WeekdayCellDrillList({
  row,
  cell,
  currency,
  onSelectEntry,
}: {
  row: WeekdayHeatmapRow;
  cell: WeekdayHeatmapCell;
  currency: string;
  onSelectEntry: (entry: EntryRow) => void;
}) {
  const stats = [
    { key: "amount", label: "金额", value: moneyCompact(cell.amountMinor) },
    { key: "count", label: "笔数", value: `${cell.count} 笔` },
    { key: "share", label: `占「${row.name}」`, value: percent(cell.rowRatio, 1) },
  ];
  return (
    <div className="flex flex-col gap-3">
      {/* 渲染在下钻抽屉里：不铺 bg-card，沿用抽屉浮层表面，只用发丝线分组 */}
      <div className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border">
        {stats.map((s) => (
          <div key={s.key} className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
            <span className="truncate text-[11px] text-muted-foreground">{s.label}</span>
            <span className="num text-base font-semibold text-foreground">{s.value}</span>
          </div>
        ))}
      </div>

      <ul className="divide-y divide-border rounded-lg border border-border">
        {cell.entries.map((entry) => (
          <li key={entry.entry_id}>
            <button
              type="button"
              onClick={() => onSelectEntry(entry)}
              className="flex min-h-11 w-full items-center justify-between gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <BrandIcon merchant={entry.merchant_name} categoryId={entry.category_id} size="sm" decorative />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">{entry.merchant_name ?? "未知商户"}</p>
                <p className="num text-xs text-muted-foreground">
                  {entry.business_date} · {entry.account_name}
                </p>
              </div>
              <span className="num shrink-0 text-sm font-medium text-foreground">{money(entry.amount_minor, currency)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
