import { useMemo, useState } from "react";
import { AlertTriangle, BarChart3, ChevronRight, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { accountTypeLabel } from "@/components/yunshu/account/account-service";
import {
  formatShareBps,
  type AccountAnalyticsResult,
  type AccountSpendItem,
} from "@/lib/derive/account-analytics";
import { money } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import {
  ChartBarGradientDef,
  ChartFloatingTooltip,
  ChartHoverTooltip,
  ChartTooltipCard,
  ChartTooltipRow,
  formatChartMoneyAxis,
  MobileChartReadoutBar,
} from "./shared";

const ACCOUNT_SERIES_TOKENS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--primary)",
] as const;

const MAX_SHARE_ROWS = 6;
const MAX_TREND_ACCOUNTS = 5;

function seriesTokenFor(index: number): string {
  return ACCOUNT_SERIES_TOKENS[index % ACCOUNT_SERIES_TOKENS.length]!;
}

/** 纯整数计算纵轴上限与半高刻度（均保证为偶数安全整数分，绝不产生浮点误差）。 */
function computeIntegerMinorAxis(peakMinor: number): { maxMinor: number; midMinor: number } {
  if (!Number.isSafeInteger(peakMinor) || peakMinor <= 0) {
    return { maxMinor: 10000, midMinor: 5000 };
  }
  const target = BigInt(peakMinor);
  let unit = 100n; // 1 元 = 100 分
  const multipliers = [1n, 2n, 4n, 5n, 8n, 10n] as const;
  while (unit * 10n < target) {
    unit *= 10n;
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const m of multipliers) {
      const candidate = unit * m;
      if (candidate >= target && candidate % 2n === 0n) {
        const maxNum = Number(candidate);
        return { maxMinor: maxNum, midMinor: Number(candidate / 2n) };
      }
    }
    unit *= 10n;
  }
  const fallback = Number(target + (target % 2n));
  return { maxMinor: fallback, midMinor: fallback / 2 };
}

function shareWidthPercent(shareBps: number, hasSpend: boolean): string {
  if (!hasSpend || shareBps <= 0) return "0%";
  const pct = Number((BigInt(shareBps) + 50n) / 100n);
  return `${Math.max(2, Math.min(100, pct))}%`;
}

export interface AccountAnalyticsChartsProps {
  analytics: AccountAnalyticsResult;
  onSelectAccount?: (accountId: string, accountName: string) => void;
  className?: string;
}

/**
 * 设置页「账户管理」消费分布与近 6 个月趋势图表组：
 * - 使用 1px 发丝线双列面板（不嵌套 Card，兼容桌面 1440px 与手机 390px）
 * - 全部采用 CSS 语义色板 token（var(--chart-1..5) / var(--primary)），零硬编码 hex
 * - 金额严格使用已结算人民币整数分（settledCnyMinor），未结算外币单列警示徽章
 */
export function AccountAnalyticsCharts({
  analytics,
  onSelectAccount,
  className,
}: AccountAnalyticsChartsProps) {
  const isMobile = useIsMobile();
  const [focusedAccountId, setFocusedAccountId] = useState<string | null>(null);
  const [hoveredLegendId, setHoveredLegendId] = useState<string | null>(null);
  const [hoveredMonthIdx, setHoveredMonthIdx] = useState<number | null>(null);
  const [selectedMonthIdx, setSelectedMonthIdx] = useState<number | null>(null);

  const shareRows = useMemo(
    () => analytics.accountsBySpend.slice(0, MAX_SHARE_ROWS),
    [analytics.accountsBySpend],
  );
  const tailAccounts = useMemo(
    () => analytics.accountsBySpend.slice(MAX_SHARE_ROWS),
    [analytics.accountsBySpend],
  );
  const tailMinor = useMemo(
    () => tailAccounts.reduce((acc, item) => acc + item.settledCnyMinor, 0),
    [tailAccounts],
  );

  const trendAccounts = useMemo(
    () => analytics.topAccounts.slice(0, MAX_TREND_ACCOUNTS),
    [analytics.topAccounts],
  );

  const colorByAccountId = useMemo(() => {
    const map = new Map<string, string>();
    analytics.accountsBySpend.forEach((item, idx) => {
      map.set(item.account_id, seriesTokenFor(idx));
    });
    return map;
  }, [analytics.accountsBySpend]);

  const activeFocusedId =
    focusedAccountId && trendAccounts.some((a) => a.account_id === focusedAccountId)
      ? focusedAccountId
      : null;

  const displayedTrendAccounts = useMemo(
    () =>
      activeFocusedId
        ? trendAccounts.filter((a) => a.account_id === activeFocusedId)
        : trendAccounts,
    [trendAccounts, activeFocusedId],
  );

  const monthlyTotalsForScale = useMemo(() => {
    return analytics.monthlySeries.map((point) => {
      let sum = 0;
      for (const acct of displayedTrendAccounts) {
        sum += point.byAccountMinor[acct.account_id] ?? 0;
      }
      return sum;
    });
  }, [analytics.monthlySeries, displayedTrendAccounts]);

  const peakMonthMinor = useMemo(
    () => monthlyTotalsForScale.reduce((m, v) => (v > m ? v : m), 0),
    [monthlyTotalsForScale],
  );
  const yAxis = useMemo(() => computeIntegerMinorAxis(peakMonthMinor), [peakMonthMinor]);

  const defaultMonthIdx = useMemo(() => {
    for (let i = analytics.monthlySeries.length - 1; i >= 0; i--) {
      if ((monthlyTotalsForScale[i] ?? 0) > 0) return i;
    }
    return Math.max(0, analytics.monthlySeries.length - 1);
  }, [analytics.monthlySeries.length, monthlyTotalsForScale]);

  const pinnedMonthIdx =
    selectedMonthIdx != null && selectedMonthIdx < analytics.monthlySeries.length
      ? selectedMonthIdx
      : defaultMonthIdx;
  const pinnedMonthPoint = analytics.monthlySeries[pinnedMonthIdx] ?? null;
  const activeMonthIdx = hoveredMonthIdx ?? pinnedMonthIdx;
  const activeMonthPoint = analytics.monthlySeries[activeMonthIdx] ?? null;
  const activeMonthTotalMinor = monthlyTotalsForScale[activeMonthIdx] ?? 0;
  const hoveredMonthPoint =
    !isMobile && hoveredMonthIdx != null ? analytics.monthlySeries[hoveredMonthIdx] ?? null : null;
  const hoveredMonthTotalMinor =
    hoveredMonthIdx != null ? monthlyTotalsForScale[hoveredMonthIdx] ?? 0 : 0;

  if (analytics.structure.totalAccounts === 0) {
    return null;
  }

  if (!analytics.hasConfirmedExpenses) {
    return (
      <div
        data-testid="account-analytics-empty"
        className={cn(
          "mb-4 rounded-lg border border-border bg-muted/20 px-4 py-2",
          className,
        )}
      >
        <EmptyState
          variant="no_data"
          layout="compact"
          icon={BarChart3}
          title="暂无已确认账户支出 · 记入首笔支出后显示分析"
          description="已确认的人民币及外币结算支出将在此展示各账户消费占比与近 6 个月趋势；未结算外币会单独标注提醒。"
        />
      </div>
    );
  }

  return (
    <div
      data-testid="account-analytics-charts"
      className={cn("mb-4 grid grid-cols-1 gap-3 lg:grid-cols-12", className)}
    >
      {/* 左栏：账户支出占比（交互式横向条） */}
      <div
        data-testid="account-spend-share-panel"
        className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border border-border bg-card/50 p-3.5 lg:col-span-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <BarChart3 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              账户支出占比
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              已确认支出 · 按人民币结算口径 · 点击账户直达账本筛选
            </p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <span className="num text-sm font-semibold text-foreground" data-testid="account-analytics-total-cny">
              {money(analytics.totalSettledCnyMinor, "CNY")}
            </span>
            {analytics.totalUnsettledForeignCount > 0 && (
              <Badge
                variant="outline"
                data-testid="account-analytics-unsettled-total"
                className="num h-5 gap-1 border-warning/40 bg-warning-bg px-1.5 text-[11px] font-normal text-warning"
              >
                <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                {analytics.totalUnsettledForeignCount} 笔外币待结算
              </Badge>
            )}
          </div>
        </div>

        <ul className="flex flex-col gap-1.5" role="list" aria-label="各账户已结算人民币支出占比">
          {shareRows.map((acct: AccountSpendItem, idx: number) => {
            const colorToken = colorByAccountId.get(acct.account_id) ?? seriesTokenFor(idx);
            const shareText = formatShareBps(acct.shareBps);
            const widthPct = shareWidthPercent(acct.shareBps, acct.settledCnyMinor > 0);
            const interactive = typeof onSelectAccount === "function";

            return (
              <li key={acct.account_id}>
                <ChartHoverTooltip
                  content={
                    <div className="flex min-w-44 flex-col gap-1">
                      <ChartTooltipRow
                        merchant={acct.institution ? `${acct.institution} ${acct.name}` : acct.name}
                        label={acct.name}
                        value={money(acct.settledCnyMinor, "CNY")}
                        badge={accountTypeLabel(acct.account_type)}
                      />
                      <ChartTooltipRow
                        label="占比 / 笔数"
                        value={`${shareText} · ${acct.entryCount} 笔`}
                      />
                    </div>
                  }
                >
                  <button
                    type="button"
                    disabled={!interactive}
                    onClick={() => onSelectAccount?.(acct.account_id, acct.name)}
                    data-testid={`account-chart-row-${acct.account_id}`}
                    aria-label={`${acct.name}，已结算 ${money(acct.settledCnyMinor, "CNY")}，占比 ${shareText}，${acct.entryCount} 笔${acct.unsettledForeignCount > 0 ? `，含 ${acct.unsettledForeignCount} 笔未结算外币` : ""}${interactive ? "，点击前往账本筛选该账户" : ""}`}
                    className={cn(
                      "group flex min-h-11 w-full flex-col gap-1.5 rounded-md border border-transparent px-2 py-2 text-left transition-colors",
                      interactive
                        ? "cursor-pointer hover:border-border hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:bg-muted/70"
                        : "cursor-default",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="size-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: colorToken }}
                          aria-hidden="true"
                        />
                        <BrandIcon
                          merchant={acct.institution ? `${acct.institution} ${acct.name}` : acct.name}
                          size="sm"
                          decorative
                        />
                        <span className="truncate text-sm font-medium text-foreground">{acct.name}</span>
                        <span className="hidden text-xs text-muted-foreground sm:inline">
                          {accountTypeLabel(acct.account_type)}
                        </span>
                        {acct.currency !== "CNY" && (
                          <Badge variant="outline" className="h-5 px-1.5 font-mono text-[11px] font-normal">
                            {acct.currency}
                          </Badge>
                        )}
                        {acct.unsettledForeignCount > 0 && (
                          <Badge
                            variant="outline"
                            data-testid={`account-unsettled-badge-${acct.account_id}`}
                            className="num h-5 gap-1 border-warning/40 bg-warning-bg px-1.5 text-[11px] font-normal text-warning"
                          >
                            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                            {acct.unsettledForeignCount} 笔外币未结算
                          </Badge>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <div className="flex items-baseline gap-1.5">
                          <span className="num text-sm font-medium text-foreground">
                            {money(acct.settledCnyMinor, "CNY")}
                          </span>
                          <span className="num text-xs text-muted-foreground">{shareText}</span>
                          <span className="num hidden text-[11px] text-muted-foreground sm:inline">
                            · {acct.entryCount} 笔
                          </span>
                        </div>
                        {interactive && (
                          <ChevronRight
                            className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                      <div
                        className="h-full rounded-full transition-[width] duration-200"
                        style={{ width: widthPct, backgroundColor: colorToken }}
                      />
                    </div>
                  </button>
                </ChartHoverTooltip>
              </li>
            );
          })}
        </ul>

        {tailAccounts.length > 0 && (
          <p className="num border-t border-border pt-2 text-xs text-muted-foreground">
            其余 {tailAccounts.length} 个账户合计 {money(tailMinor, "CNY")}
          </p>
        )}
      </div>

      {/* 右栏：近 6 个月 Top 账户支出趋势 */}
      <div
        data-testid="account-monthly-trend-panel"
        className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border border-border bg-card/50 p-3.5 lg:col-span-6"
      >
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <TrendingUp className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                近 6 个月账户趋势
              </h3>
              <p className="num mt-0.5 text-xs text-muted-foreground">
                {analytics.months[0]} 至 {analytics.months[analytics.months.length - 1]} · 按月已结算 CNY
              </p>
            </div>
            {activeMonthPoint && (
              <div
                data-testid="account-trend-active-readout"
                className="flex flex-col items-end rounded-md border border-border bg-background/80 px-2.5 py-1 text-right"
              >
                <span className="num text-[11px] text-muted-foreground">{activeMonthPoint.month}</span>
                <span className="num text-xs font-semibold text-foreground">
                  {money(activeMonthTotalMinor, "CNY")}
                </span>
              </div>
            )}
          </div>

          {/* 交互式账户图例（点按可单选/取消聚焦某一账户，悬停交叉高亮） */}
          {trendAccounts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="趋势图账户图例筛选">
              {trendAccounts.map((acct, idx) => {
                const token = colorByAccountId.get(acct.account_id) ?? seriesTokenFor(idx);
                const selected = activeFocusedId === acct.account_id;
                const dimmed =
                  (activeFocusedId != null && !selected) ||
                  (hoveredLegendId != null && hoveredLegendId !== acct.account_id);
                return (
                  <button
                    key={acct.account_id}
                    type="button"
                    aria-pressed={selected}
                    onMouseEnter={() => setHoveredLegendId(acct.account_id)}
                    onMouseLeave={() => setHoveredLegendId(null)}
                    onFocus={() => setHoveredLegendId(acct.account_id)}
                    onBlur={() => setHoveredLegendId(null)}
                    onClick={() =>
                      setFocusedAccountId((prev) => (prev === acct.account_id ? null : acct.account_id))
                    }
                    data-testid={`account-trend-legend-${acct.account_id}`}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-full border pr-2.5 pl-1 text-xs transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-9",
                      selected
                        ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                      dimmed && "opacity-50",
                    )}
                  >
                    <BrandIcon
                      merchant={acct.institution ? `${acct.institution} ${acct.name}` : acct.name}
                      size="xs"
                      decorative
                    />
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: token }}
                      aria-hidden="true"
                    />
                    <span className="max-w-28 truncate">{acct.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {isMobile && selectedMonthIdx != null && activeMonthPoint && (
          <MobileChartReadoutBar
            activeItem={{
              title: activeMonthPoint.month,
              value: money(activeMonthTotalMinor, "CNY"),
              subtitle:
                displayedTrendAccounts
                  .filter((a) => (activeMonthPoint.byAccountMinor[a.account_id] ?? 0) > 0)
                  .slice(0, 2)
                  .map((a) => `${a.name} ${money(activeMonthPoint.byAccountMinor[a.account_id] ?? 0, "CNY")}`)
                  .join(" · ") || "该月暂无支出",
              icon: TrendingUp,
              color: "var(--chart-1)",
            }}
            onDismiss={() => setSelectedMonthIdx(null)}
          />
        )}

        {/* 6 个月堆叠柱形图（HTML 坐标轴 + 可访问 SVG 堆叠柱列） */}
        <div className="flex flex-col gap-2">
          <div className="flex items-stretch gap-2">
            {/* Y 轴整数分刻度 */}
            <div
              className="num flex w-12 shrink-0 flex-col justify-between pb-6 text-right text-[11px] text-muted-foreground"
              aria-hidden="true"
            >
              <span>{formatChartMoneyAxis(yAxis.maxMinor)}</span>
              <span>{formatChartMoneyAxis(yAxis.midMinor)}</span>
              <span>{formatChartMoneyAxis(0)}</span>
            </div>

            {/* 6 列月度交互柱区 */}
            <div className="relative min-w-0 flex-1">
              {hoveredMonthPoint && hoveredMonthIdx != null && (
                <ChartFloatingTooltip
                  xPct={((hoveredMonthIdx + 0.5) / Math.max(1, analytics.monthlySeries.length)) * 100}
                  yPct={
                    (1 - Math.min(1, hoveredMonthTotalMinor / Math.max(1, yAxis.maxMinor))) * 82
                  }
                  containerWidth={360}
                  containerHeight={160}
                  placement="top"
                  estimatedWidth={210}
                  estimatedHeight={116}
                  data-testid="account-trend-floating-tooltip"
                >
                  <ChartTooltipCard
                    title={hoveredMonthPoint.month}
                    value={money(hoveredMonthTotalMinor, "CNY")}
                    icon={TrendingUp}
                  >
                    {displayedTrendAccounts.every(
                      (acct) => (hoveredMonthPoint.byAccountMinor[acct.account_id] ?? 0) === 0,
                    ) ? (
                      <ChartTooltipRow label="已确认支出" value="¥0.00" />
                    ) : (
                      displayedTrendAccounts.map((acct, idx) => {
                        const m = hoveredMonthPoint.byAccountMinor[acct.account_id] ?? 0;
                        if (m <= 0) return null;
                        const token = colorByAccountId.get(acct.account_id) ?? seriesTokenFor(idx);
                        return (
                          <ChartTooltipRow
                            key={acct.account_id}
                            label={acct.name}
                            value={money(m, "CNY")}
                            color={token}
                            swatch="dot"
                            dimmed={hoveredLegendId != null && hoveredLegendId !== acct.account_id}
                          />
                        );
                      })
                    )}
                  </ChartTooltipCard>
                </ChartFloatingTooltip>
              )}

              {/* 水平虚线网格 */}
              <div
                className="pointer-events-none absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between"
                aria-hidden="true"
              >
                <div className="border-t border-dashed border-border" />
                <div className="border-t border-dashed border-border" />
                <div className="border-t border-border" />
              </div>

              <div className="relative grid h-40 grid-cols-6 gap-1.5 sm:gap-2">
                {analytics.monthlySeries.map((point, mIdx) => {
                  const isActive = mIdx === activeMonthIdx;
                  const monthTotal = monthlyTotalsForScale[mIdx] ?? 0;

                  // 计算各账户在该月 SVG 堆叠矩形（坐标系 y: 0..100）
                  const segments: Array<{
                    accountId: string;
                    name: string;
                    minor: number;
                    color: string;
                    y: number;
                    h: number;
                  }> = [];
                  let cursorY = 100;
                  const axisMaxBi = BigInt(Math.max(1, yAxis.maxMinor));

                  for (const acct of displayedTrendAccounts) {
                    const minor = point.byAccountMinor[acct.account_id] ?? 0;
                    if (minor <= 0) continue;
                    const rawH = Number((BigInt(minor) * 1000n + axisMaxBi / 2n) / axisMaxBi) / 10;
                    const segH = Math.max(2, Math.min(cursorY, rawH));
                    cursorY = Math.max(0, cursorY - segH);
                    segments.push({
                      accountId: acct.account_id,
                      name: acct.name,
                      minor,
                      color: colorByAccountId.get(acct.account_id) ?? "var(--chart-1)",
                      y: cursorY,
                      h: segH,
                    });
                  }

                  const segSummary = segments
                    .map((s) => `${s.name} ${money(s.minor, "CNY")}`)
                    .join("，");

                  return (
                    <button
                      key={point.month}
                      type="button"
                      data-testid={`account-trend-month-${point.month}`}
                      onMouseEnter={() => setHoveredMonthIdx(mIdx)}
                      onMouseLeave={() => setHoveredMonthIdx(null)}
                      onFocus={() => setHoveredMonthIdx(mIdx)}
                      onBlur={() => setHoveredMonthIdx(null)}
                      onClick={() => setSelectedMonthIdx(mIdx)}
                      aria-pressed={isActive}
                      aria-label={`${point.month} 已结算支出 ${money(monthTotal, "CNY")}${segSummary ? `（${segSummary}）` : ""}`}
                      className={cn(
                        "flex h-full min-w-0 flex-col items-center justify-end rounded-md px-0.5 pt-1 pb-0.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        isActive ? "bg-muted/60" : "hover:bg-muted/35",
                      )}
                    >
                      <div className="flex h-[calc(100%-1.5rem)] w-full items-end justify-center px-1">
                        <svg
                          viewBox="0 0 28 100"
                          preserveAspectRatio="none"
                          className="h-full w-full max-w-7 overflow-visible"
                          aria-hidden="true"
                        >
                          <defs>
                            {segments.map((seg) => (
                              <ChartBarGradientDef
                                key={seg.accountId}
                                id={`grad-acct-${mIdx}-${seg.accountId.replace(/[^a-zA-Z0-9_-]/g, "_")}`}
                                color={seg.color}
                                topOpacity={0.96}
                                bottomOpacity={0.68}
                              />
                            ))}
                          </defs>
                          {segments.length === 0 ? (
                            <rect
                              x={4}
                              y={98}
                              width={20}
                              height={2}
                              rx={1}
                              fill="var(--border)"
                            />
                          ) : (
                            segments.map((seg, sIdx) => {
                              const segOpacity =
                                hoveredLegendId != null && hoveredLegendId !== seg.accountId ? 0.22 : 1;
                              return (
                                <rect
                                  key={seg.accountId}
                                  x={3}
                                  y={seg.y}
                                  width={22}
                                  height={seg.h}
                                  rx={sIdx === segments.length - 1 ? 3 : 0}
                                  fill={`url(#grad-acct-${mIdx}-${seg.accountId.replace(/[^a-zA-Z0-9_-]/g, "_")})`}
                                  fillOpacity={segOpacity}
                                />
                              );
                            })
                          )}
                        </svg>
                      </div>
                      <span
                        className={cn(
                          "num mt-1 h-5 text-[11px] leading-5 whitespace-nowrap",
                          isActive ? "font-semibold text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {point.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 选中月份各账户明细条（固定绑定点击选中月，悬停由上方悬浮卡片承载，避免折行抖动） */}
          {pinnedMonthPoint && (
            <div
              data-testid="account-trend-month-breakdown"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2 text-xs text-muted-foreground"
            >
              <span className="num font-medium text-foreground">{pinnedMonthPoint.month}</span>
              {displayedTrendAccounts.every(
                (acct) => (pinnedMonthPoint.byAccountMinor[acct.account_id] ?? 0) === 0,
              ) ? (
                <span>该月暂无匹配账户的已确认支出</span>
              ) : (
                displayedTrendAccounts.map((acct, idx) => {
                  const m = pinnedMonthPoint.byAccountMinor[acct.account_id] ?? 0;
                  if (m <= 0) return null;
                  const token = colorByAccountId.get(acct.account_id) ?? seriesTokenFor(idx);
                  return (
                    <span key={acct.account_id} className="inline-flex items-center gap-1 text-foreground">
                      <span
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: token }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{acct.name}</span>
                      <span className="num text-muted-foreground">{money(m, "CNY")}</span>
                    </span>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
