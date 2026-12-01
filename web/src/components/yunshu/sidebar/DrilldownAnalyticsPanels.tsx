import { useMemo } from "react";
import {
  CalendarDays,
  ChevronRight,
  ClockAlert,
  PieChart,
  ReceiptText,
  Repeat,
  Scale,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import type { EntryRow } from "@/mygo";
import type { WeekdayHeatmapCell, WeekdayHeatmapRow } from "@/lib/derive/category-analytics";
import { mmdd, money, moneyCompact, percent, timeHM } from "@/lib/format";
import { deriveDayAnalytics, deriveMerchantDrillAnalytics } from "@/lib/derive/entry-analytics";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { YunshuIcon } from "@/components/yunshu/YunshuIcon";
import {
  DayCategoryDistribution,
  MerchantTrendChart,
  SidebarMetricStrip,
  type SidebarMetricItem,
} from "./SidebarAnalyticsWidgets";

export interface DayDetailPanelProps {
  date: string;
  allRows: EntryRow[];
  dailyAvgMinor?: number | null;
  isGapDay?: boolean;
  onSelectEntry?: (row: EntryRow) => void;
}

/** 单日支出下钻分析面板：3 格摘要 + 分类构成水平条 + 可点击切入详情的当日流水列表。 */
export function DayDetailPanel({
  date,
  allRows,
  dailyAvgMinor,
  isGapDay = false,
  onSelectEntry,
}: DayDetailPanelProps) {
  const analytics = useMemo(
    () => deriveDayAnalytics(date, allRows, dailyAvgMinor),
    [date, allRows, dailyAvgMinor],
  );

  const metricItems = useMemo<SidebarMetricItem[]>(() => {
    const delta = analytics.deltaVsDailyAvgRatio;
    return [
      {
        id: "day-confirmed",
        icon: Wallet,
        label: "当日已确认",
        value: isGapDay && analytics.confirmedCount === 0 ? "—" : money(analytics.confirmedTotalMinor),
        sublabel:
          analytics.pendingCount > 0
            ? `另有 ${analytics.pendingCount} 笔待确认`
            : `${analytics.confirmedCount} 笔已确认`,
        sublabelTone: analytics.pendingCount > 0 ? "warning" : "muted",
      },
      {
        id: "day-vs-avg",
        icon: Scale,
        label: "较日均偏差",
        value: delta != null ? percent(delta, 0, true) : "—",
        tone: delta == null ? "muted" : delta >= 0.35 ? "warning" : delta <= -0.2 ? "positive" : "default",
        sublabel: dailyAvgMinor != null ? `日均 ${moneyCompact(dailyAvgMinor)}` : "暂无日均参考",
      },
      {
        id: "day-max",
        icon: ReceiptText,
        label: "最大单笔",
        value: analytics.maxEntry ? moneyCompact(analytics.maxEntry.amount_minor) : "—",
        sublabel: analytics.maxEntry ? (analytics.maxEntry.merchant_name ?? "未知商户") : "当日无消费",
      },
    ];
  }, [analytics, dailyAvgMinor, isGapDay]);

  if (analytics.rows.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <SidebarMetricStrip items={metricItems} ariaLabel="当日支出摘要" />
        <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/20 p-4 text-xs text-muted-foreground">
          <ClockAlert className="mt-0.5 size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
          <p className="leading-5">
            {isGapDay
              ? "该业务日存在来源覆盖缺口，暂无已同步流水（无数据，非 0）。"
              : "来源已覆盖该业务日，当日无消费记录（真 0）。"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="day-analytics-panel">
      <SidebarMetricStrip items={metricItems} ariaLabel="当日支出摘要" />

      <DayCategoryDistribution
        items={analytics.categoryBreakdown}
        basisLabel={analytics.breakdownBasis === "confirmed" ? "按已确认统计" : "含待确认参考"}
      />

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <YunshuIcon icon={CalendarDays} size="xs" plate="tinted" tone="accent" decorative />
            当日流水（{analytics.rows.length} 笔）
          </h3>
          {onSelectEntry && (
            <span className="text-[11px] text-muted-foreground">点按单笔看深度分析</span>
          )}
        </div>
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {analytics.rows.map((row) => {
            const interactive = Boolean(onSelectEntry);
            const inner = (
              <>
                <BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size="sm" decorative />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">
                    {row.merchant_name ?? "未知商户"}
                  </p>
                  <p className="num truncate text-xs text-muted-foreground">
                    {row.category_name} · {timeHM(row.occurred_at)}
                  </p>
                </div>
                <StatusBadge
                  status={row.status === "voided" ? "excluded" : (row.status as EntryStatus)}
                  label={row.status === "voided" ? "已作废" : undefined}
                  reason={row.pending_reason}
                  compact
                />
                <MoneyCell
                  minor={row.amount_minor}
                  currency={row.currency}
                  direction={row.direction as "expense"}
                  muted={row.status === "pending" || row.status === "voided"}
                  struck={row.status === "excluded" || row.status === "voided"}
                  className="text-sm font-medium"
                />
                {interactive && (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                )}
              </>
            );
            return (
              <li key={row.entry_id}>
                {interactive ? (
                  <button
                    type="button"
                    onClick={() => onSelectEntry?.(row)}
                    className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                  >
                    {inner}
                  </button>
                ) : (
                  <div className="flex min-h-11 items-center gap-2.5 px-3 py-2">{inner}</div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

export interface MerchantDetailPanelProps {
  merchantName: string;
  allRows: EntryRow[];
  asOf: string;
  prevCovered?: boolean;
  onSelectEntry?: (row: EntryRow) => void;
}

/** 商户对比下钻分析面板：近 30 天 vs 前 30 天摘要 + 近期单笔走势图 + 可点击流水清单。 */
export function MerchantDetailPanel({
  merchantName,
  allRows,
  asOf,
  prevCovered = true,
  onSelectEntry,
}: MerchantDetailPanelProps) {
  const analytics = useMemo(
    () => deriveMerchantDrillAnalytics(merchantName, allRows, asOf),
    [merchantName, allRows, asOf],
  );

  const metricItems = useMemo<SidebarMetricItem[]>(() => {
    const isUp = analytics.deltaMinor > 0;
    const deltaLabel =
      !prevCovered
        ? "不可比"
        : analytics.deltaRatio != null
          ? percent(analytics.deltaRatio, 0, true)
          : analytics.deltaMinor !== 0
            ? money(analytics.deltaMinor, analytics.currency, { whole: true, sign: true })
            : "持平";

    return [
      {
        id: "m-recent30",
        icon: Wallet,
        label: "近 30 天",
        value: analytics.recent30Minor > 0 ? moneyCompact(analytics.recent30Minor) : "—",
        sublabel: `累计 ${analytics.totalCount} 笔`,
      },
      {
        id: "m-delta",
        icon: isUp ? TrendingUp : TrendingDown,
        label: "对比前 30 天",
        value: deltaLabel,
        tone: !prevCovered ? "muted" : isUp ? "warning" : analytics.deltaMinor < 0 ? "positive" : "default",
        sublabel: prevCovered ? `前期 ${moneyCompact(analytics.prev30Minor)}` : "前期来源未覆盖",
      },
      {
        id: "m-cadence",
        icon: Repeat,
        label: "单笔均值",
        value: analytics.avgMinor != null ? moneyCompact(analytics.avgMinor) : "—",
        sublabel: analytics.cadenceLabel,
      },
    ];
  }, [analytics, prevCovered]);

  return (
    <div className="flex flex-col gap-4" data-testid="merchant-analytics-panel">
      <SidebarMetricStrip items={metricItems} ariaLabel="商户消费分析摘要" />

      <MerchantTrendChart
        series={analytics.series}
        avgMinor={analytics.avgMinor}
        currency={analytics.currency}
        title={`「${merchantName}」历史消费走势`}
      />

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <YunshuIcon icon={ReceiptText} size="xs" plate="tinted" tone="accent" decorative />
            近期记录（{analytics.rows.length} 笔）
          </h3>
          {onSelectEntry && (
            <span className="text-[11px] text-muted-foreground">点按查看单笔分析</span>
          )}
        </div>
        {analytics.rows.length === 0 ? (
          <p className="rounded-lg border border-border bg-muted/20 p-4 text-xs text-muted-foreground">
            暂无该商户的历史消费记录。
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {analytics.rows.map((row) => {
              const interactive = Boolean(onSelectEntry);
              const inner = (
                <>
                  <CategoryIconBadge categoryId={row.category_id} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="num text-sm font-medium text-foreground">{mmdd(row.business_date)}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {row.category_name} · {row.account_name || "手工账户"}
                    </p>
                  </div>
                  <StatusBadge
                    status={row.status === "voided" ? "excluded" : (row.status as EntryStatus)}
                    label={row.status === "voided" ? "已作废" : undefined}
                    reason={row.pending_reason}
                    compact
                  />
                  <MoneyCell
                    minor={row.amount_minor}
                    currency={row.currency}
                    direction={row.direction as "expense"}
                    muted={row.status === "pending" || row.status === "voided"}
                    struck={row.status === "excluded" || row.status === "voided"}
                    className="text-sm font-medium"
                  />
                  {interactive && (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  )}
                </>
              );
              return (
                <li key={row.entry_id}>
                  {interactive ? (
                    <button
                      type="button"
                      onClick={() => onSelectEntry?.(row)}
                      className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                    >
                      {inner}
                    </button>
                  ) : (
                    <div className="flex min-h-11 items-center gap-2.5 px-3 py-2">{inner}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

export interface WeekdayCellDetailPanelProps {
  row: WeekdayHeatmapRow;
  cell: WeekdayHeatmapCell;
  weekdayTotalMinor?: number | null;
  currency?: string;
  onSelectEntry?: (row: EntryRow) => void;
}

/** 星期热力单元格下钻面板：Soft Duotone 指标条 + 占类/占同星期占比 + BrandIcon 流水清单。 */
export function WeekdayCellDetailPanel({
  row,
  cell,
  weekdayTotalMinor,
  currency = "CNY",
  onSelectEntry,
}: WeekdayCellDetailPanelProps) {
  const avgMinor = cell.count > 0 ? Math.round(cell.amountMinor / cell.count) : null;
  const weekdayShare =
    weekdayTotalMinor != null && weekdayTotalMinor > 0 ? cell.amountMinor / weekdayTotalMinor : null;

  const metricItems = useMemo<SidebarMetricItem[]>(
    () => [
      {
        id: "hm-amount",
        icon: Wallet,
        iconTone: "accent",
        label: `${cell.weekdayLabel}总额`,
        value: moneyCompact(cell.amountMinor),
        sublabel: avgMinor != null ? `${cell.count} 笔 · 均 ${moneyCompact(avgMinor)}` : `${cell.count} 笔`,
      },
      {
        id: "hm-row-share",
        icon: PieChart,
        iconTone: "info",
        label: `占「${row.name}」`,
        value: percent(cell.rowRatio, 1),
        sublabel: `该类合计 ${moneyCompact(row.totalMinor)}`,
      },
      {
        id: "hm-day-share",
        icon: Scale,
        iconTone: "positive",
        label: `占全类${cell.weekdayLabel}`,
        value: weekdayShare != null ? percent(weekdayShare, 1) : "—",
        sublabel:
          weekdayTotalMinor != null && weekdayTotalMinor > 0
            ? `同星期合计 ${moneyCompact(weekdayTotalMinor)}`
            : "暂无同星期参考",
      },
    ],
    [avgMinor, cell.amountMinor, cell.count, cell.rowRatio, cell.weekdayLabel, row.name, row.totalMinor, weekdayShare, weekdayTotalMinor],
  );

  return (
    <div className="flex flex-col gap-4" data-testid="weekday-cell-detail-panel">
      <SidebarMetricStrip items={metricItems} ariaLabel={`${row.name} ${cell.weekdayLabel} 指标摘要`} />

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <YunshuIcon icon={ReceiptText} size="xs" plate="tinted" tone="accent" decorative />
            <span>
              {cell.weekdayLabel}流水（{cell.entries.length} 笔）
            </span>
          </h3>
          {onSelectEntry && <span className="text-[11px] text-muted-foreground">点按查看单笔分析</span>}
        </div>
        {cell.entries.length === 0 ? (
          <p className="rounded-lg border border-border bg-muted/20 p-4 text-xs text-muted-foreground">
            该星期单元格暂无已确认记录。
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {cell.entries.map((entry) => {
              const interactive = Boolean(onSelectEntry);
              const inner = (
                <>
                  <BrandIcon merchant={entry.merchant_name} categoryId={entry.category_id} size="sm" decorative />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">
                      {entry.merchant_name ?? "未知商户"}
                    </p>
                    <p className="num truncate text-xs text-muted-foreground">
                      {entry.business_date} · {entry.account_name || "手工账户"}
                    </p>
                  </div>
                  <MoneyCell
                    minor={entry.amount_minor}
                    currency={entry.currency || currency}
                    direction={entry.direction as "expense"}
                    className="text-sm font-medium"
                  />
                  {interactive && (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  )}
                </>
              );
              return (
                <li key={entry.entry_id}>
                  {interactive ? (
                    <button
                      type="button"
                      onClick={() => onSelectEntry?.(entry)}
                      className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                    >
                      {inner}
                    </button>
                  ) : (
                    <div className="flex min-h-11 items-center gap-2.5 px-3 py-2">{inner}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
