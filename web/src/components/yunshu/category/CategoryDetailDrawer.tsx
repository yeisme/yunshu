import { useMemo } from "react";
import {
  Activity,
  BarChart3,
  CalendarDays,
  ChevronRight,
  Layers,
  PenLine,
  Plus,
  ReceiptText,
  Scale,
  Store,
  Wallet,
} from "lucide-react";
import type { EntryRow, Source } from "@/mygo";
import { CATEGORY_KIND_LABEL, resolveCategoryIcon, type ManagedCategory } from "@/lib/categories";
import {
  deriveCategoryDrilldownAnalytics,
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
} from "@/lib/derive/category-analytics";
import { mmdd, money, moneyCompact, moneyLabel, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import {
  SidebarMetricStrip,
  SidebarSignalList,
  type SidebarMetricItem,
} from "@/components/yunshu/sidebar/SidebarAnalyticsWidgets";

export interface CategoryDetailDrawerProps {
  categoryId: string | null;
  suite: CategoryAnalyticsSuite;
  rows: EntryRow[];
  categories: ManagedCategory[];
  sources: Source[];
  asOf: string;
  loadedFrom?: string | null;
  onClose: () => void;
  onSelectEntry: (entry: EntryRow) => void;
  onCreateEntryForCategory?: (categoryId: string | null) => void;
  onEditCategory?: (category: ManagedCategory) => void;
}

/**
 * 分类深度分析右侧抽屉（严格遵循 LAYOUT-SYSTEM-V1 size="md" = 448px）：
 * - 3 格核心指标条（总额+环比 / 笔数+均价 / 排名+最大单笔）
 * - 确定性事实信号列表
 * - 6–12 个月趋势微图（纯 SVG + CSS 变量 + 缺口斜线 + 月均虚线）
 * - 分类内 Top 5 商户分布条
 * - 星期分布微条 + 近期流水清单（点按直接切入单笔 EntryDetailDrawer）
 */
export function CategoryDetailDrawer({
  categoryId,
  suite,
  rows,
  categories,
  sources,
  asOf,
  loadedFrom = null,
  onClose,
  onSelectEntry,
  onCreateEntryForCategory,
  onEditCategory,
}: CategoryDetailDrawerProps) {
  const analytics = useMemo(() => {
    if (!categoryId) return null;
    return deriveCategoryDrilldownAnalytics({
      categoryId,
      suite,
      rows,
      categories,
      sources,
      asOf,
      loadedFrom,
    });
  }, [categoryId, suite, rows, categories, sources, asOf, loadedFrom]);

  const managed = useMemo(
    () => (categoryId && categoryId !== UNCATEGORIZED_ID ? categories.find((c) => c.category_id === categoryId) ?? null : null),
    [categoryId, categories],
  );

  const metricItems = useMemo<SidebarMetricItem[]>(() => {
    if (!analytics) return [];
    const deltaText =
      analytics.deltaRatio != null
        ? percent(analytics.deltaRatio, 1, true)
        : analytics.deltaMinor != null
          ? analytics.deltaMinor === 0
            ? "持平"
            : money(analytics.deltaMinor, suite.currency, { whole: true, sign: true })
          : "无上期对照";

    return [
      {
        id: "cat-total",
        icon: Wallet,
        label: "区间已确认",
        value: analytics.amountMinor > 0 ? moneyCompact(analytics.amountMinor) : "—",
        sublabel: `占总额 ${percent(analytics.share, 1)}`,
      },
      {
        id: "cat-avg",
        icon: Scale,
        label: "均价与环比",
        value: analytics.avgTicketMinor != null ? moneyCompact(analytics.avgTicketMinor) : "—",
        sublabel: deltaText,
        sublabelTone:
          analytics.deltaMinor == null
            ? "muted"
            : analytics.deltaMinor > 0
              ? "warning"
              : analytics.deltaMinor < 0
                ? "positive"
                : "muted",
      },
      {
        id: "cat-rank",
        icon: BarChart3,
        label: "区间排名",
        value: analytics.rank != null ? `第 ${analytics.rank} 位` : "—",
        sublabel:
          analytics.maxEntry != null
            ? `最大 ${moneyCompact(analytics.maxEntry.amount_minor)}`
            : `${analytics.entryCount} 笔`,
      },
    ];
  }, [analytics, suite.currency]);

  const Icon = resolveCategoryIcon(categoryId, analytics?.iconKey);
  const isUncat = categoryId === UNCATEGORIZED_ID;

  const actions = analytics ? (
    <div className="flex w-full items-center justify-between gap-2" data-testid="category-drawer-actions">
      <div className="flex flex-wrap items-center gap-2">
        {onCreateEntryForCategory && analytics.status === "active" && (
          <Button
            type="button"
            size="sm"
            onClick={() => {
              const target = isUncat ? null : analytics.categoryId;
              onClose();
              onCreateEntryForCategory(target);
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            记一笔该分类
          </Button>
        )}
        {managed && onEditCategory && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              onClose();
              onEditCategory(managed);
            }}
          >
            <PenLine className="size-3.5" aria-hidden="true" />
            管理此分类
          </Button>
        )}
      </div>
      <Button type="button" size="sm" variant="ghost" onClick={onClose}>
        关闭
      </Button>
    </div>
  ) : undefined;

  return (
    <ChartDetailSheet
      open={Boolean(categoryId && analytics)}
      onClose={onClose}
      size="md"
      headerLeading={
        <span
          className={cn(
            "grid size-9 place-items-center rounded-lg border",
            isUncat
              ? "border-warning/40 bg-warning-bg text-warning"
              : "border-border bg-muted/40 text-foreground",
          )}
        >
          <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
      }
      title={analytics ? `分类分析 · ${analytics.name}` : "分类分析"}
      subtitle={
        analytics
          ? `${CATEGORY_KIND_LABEL[analytics.kind]} · ${analytics.isSystem ? "系统内置" : isUncat ? "待归类项" : "自定义分类"}${analytics.status === "archived" ? "（已归档）" : ""} · ${analytics.rangeLabel}`
          : undefined
      }
      evidenceSummary={
        analytics
          ? `口径核验 · 第 ${analytics.revision} 版 · 只算已确认`
          : undefined
      }
      evidence={
        analytics ? (
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            <p>
              统计范围：{suite.from} 至 {suite.to}（北京时间），仅汇总已确认记录。
            </p>
            <p className="num">
              {analytics.pendingCount > 0
                ? `另有 ${analytics.pendingCount} 笔待确认（${money(analytics.pendingMinor, suite.currency)}）已单列，未计入分类总额。`
                : "本区间无待确认挂起记录。"}
            </p>
          </div>
        ) : undefined
      }
      actions={actions}
    >
      {analytics && (
        <div className="flex flex-col gap-4" data-testid="category-detail-body">
          {/* 1. 3 格核心指标 */}
          <SidebarMetricStrip items={metricItems} ariaLabel="分类核心指标摘要" />

          {/* 2. 确定性事实信号 */}
          {analytics.signals.length > 0 && (
            <SidebarSignalList
              signals={analytics.signals.map((s) => ({
                ...s,
                icon:
                  s.tone === "warning"
                    ? "trending-up"
                    : s.tone === "positive"
                      ? "check"
                      : "store",
              }))}
            />
          )}

          {/* 3. 多月趋势微图（纯 SVG + CSS 变量，缺口月画斜线，不补 0） */}
          <CategoryMonthlySparkChart
            series={analytics.monthlySeries}
            avgMinor={analytics.monthlyAvgMinor}
            currency={suite.currency}
          />

          {/* 4. 该分类 Top 5 商户分布 */}
          <div className="rounded-lg border border-border bg-muted/20 p-3.5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Store className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                该分类主要商户
              </h3>
              <span className="num text-[11px] text-muted-foreground">
                前 {analytics.topMerchants.length} 名
              </span>
            </div>
            {analytics.topMerchants.length === 0 ? (
              <p className="text-xs text-muted-foreground">本区间暂无商户消费记录。</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {analytics.topMerchants.map((m, idx) => (
                  <li key={m.merchant} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <BrandIcon merchant={m.merchant} categoryId={isUncat ? null : analytics.categoryId} size="sm" decorative />
                        <span className="truncate font-medium text-foreground">{m.merchant}</span>
                        <span className="num shrink-0 text-[11px] text-muted-foreground">{m.count} 笔</span>
                      </span>
                      <span className="num flex shrink-0 items-baseline gap-1.5">
                        <span className="font-medium text-foreground">
                          {moneyLabel(m.amountMinor, suite.currency)}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {percent(m.share, 0)}
                        </span>
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(4, Math.round(m.share * 100))}%`,
                          backgroundColor: idx === 0 ? "var(--series-accent)" : "var(--series-3)",
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 5. 星期消费节律微条 */}
          {analytics.amountMinor > 0 && (
            <div className="rounded-lg border border-border bg-muted/20 p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <CalendarDays className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  一周分布
                </h3>
                <span className="num text-[11px] text-muted-foreground">
                  周末占比 {percent(analytics.weekendRatio, 0)}
                </span>
              </div>
              <div className="grid grid-cols-7 gap-1.5" role="img" aria-label={`一周分布，周末占比 ${percent(analytics.weekendRatio, 0)}`}>
                {analytics.weekdayShares.map((w, idx) => {
                  const pct = Math.max(w.amountMinor > 0 ? 14 : 0, Math.round(w.ratio * 100));
                  return (
                    <div key={w.label} className="flex flex-col items-center gap-1">
                      <div className="flex h-12 w-full items-end rounded bg-muted/60 p-0.5" aria-hidden="true">
                        {pct > 0 && (
                          <div
                            className="w-full rounded-sm"
                            style={{
                              height: `${pct}%`,
                              backgroundColor: idx >= 5 ? "var(--series-accent)" : "var(--series-2)",
                            }}
                          />
                        )}
                      </div>
                      <span className="text-[11px] text-muted-foreground">{w.label.replace("周", "")}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 6. 近期流水列表 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <ReceiptText className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                区间内流水（最近 {analytics.recentEntries.length} 笔）
              </h3>
              <span className="text-[11px] text-muted-foreground">点按查看单笔详情</span>
            </div>
            {analytics.recentEntries.length === 0 ? (
              <p className="rounded-lg border border-border bg-muted/20 p-3.5 text-xs text-muted-foreground">
                本区间内暂无该分类记录。
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                {analytics.recentEntries.map((row) => (
                  <li key={row.entry_id}>
                    <button
                      type="button"
                      onClick={() => onSelectEntry(row)}
                      className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/50"
                    >
                      <BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size="sm" decorative />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {row.merchant_name ?? "未知商户"}
                        </p>
                        <p className="num truncate text-xs text-muted-foreground">
                          {mmdd(row.business_date)} · {row.account_name || "手工账户"}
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
                      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </ChartDetailSheet>
  );
}

function CategoryMonthlySparkChart({
  series,
  avgMinor,
  currency,
}: {
  series: Array<{ month: string; label: string; covered: boolean; amountMinor: number | null; entryCount: number }>;
  avgMinor: number | null;
  currency: string;
}) {
  const maxMinor = Math.max(
    100,
    ...series.map((s) => s.amountMinor ?? 0),
    avgMinor ?? 0,
  );
  const viewW = 360;
  const viewH = 92;
  const padX = 10;
  const padTop = 18;
  const padBottom = 6;
  const baselineY = viewH - padBottom;
  const plotW = viewW - padX * 2;
  const plotH = baselineY - padTop;
  const slotW = plotW / Math.max(1, series.length);
  const barW = Math.min(26, Math.max(10, Math.floor(slotW * 0.48)));

  const avgY =
    avgMinor != null && avgMinor > 0
      ? Math.max(padTop + 1, baselineY - Math.round((avgMinor / maxMinor) * plotH))
      : null;

  const ariaLabel = `分类近 ${series.length} 个月趋势，覆盖月均 ${avgMinor != null ? money(avgMinor, currency) : "未知"}`;

  return (
    <div className="rounded-lg border border-border bg-muted/20 p-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Activity className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          近 {series.length} 个月走势
        </h3>
        <span className="num text-[11px] text-muted-foreground">
          {avgMinor != null ? `月均 ${moneyLabel(avgMinor, currency)}` : "—"}
        </span>
      </div>

      <div role="img" aria-label={ariaLabel} className="flex flex-col gap-1">
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${viewW} ${viewH}`}
          className="block h-[92px] w-full"
          preserveAspectRatio="xMidYMid meet"
        >
          <defs>
            <pattern id="cat-drawer-gap" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="5" stroke="var(--state-warning)" strokeOpacity={0.55} strokeWidth="1.2" />
            </pattern>
          </defs>
          <line x1={padX} y1={baselineY} x2={viewW - padX} y2={baselineY} stroke="var(--border)" strokeWidth={1} />
          {avgY != null && (
            <line
              x1={padX}
              y1={avgY}
              x2={viewW - padX}
              y2={avgY}
              stroke="var(--series-reference)"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
          )}
          {series.map((s, idx) => {
            const cx = padX + slotW * idx + slotW / 2;
            const x = cx - barW / 2;
            if (!s.covered) {
              return (
                <rect
                  key={s.month}
                  x={x}
                  y={padTop}
                  width={barW}
                  height={plotH}
                  rx={2}
                  fill="url(#cat-drawer-gap)"
                  stroke="var(--state-warning)"
                  strokeOpacity={0.5}
                  strokeDasharray="2 2"
                />
              );
            }
            const amt = s.amountMinor ?? 0;
            const barH = amt > 0 ? Math.max(4, Math.round((amt / maxMinor) * plotH)) : 2;
            const y = baselineY - barH;
            const isLatest = idx === series.length - 1;
            return (
              <g key={s.month}>
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx={3}
                  fill={isLatest ? "var(--series-accent)" : "var(--series-2)"}
                  fillOpacity={amt > 0 ? (isLatest ? 0.92 : 0.6) : 0.25}
                />
                {isLatest && amt > 0 && (
                  <text
                    x={Math.max(padX + 20, Math.min(viewW - padX - 20, cx))}
                    y={Math.max(11, y - 5)}
                    textAnchor="middle"
                    fontSize={11}
                    fontWeight={600}
                    fill="var(--foreground)"
                  >
                    {moneyCompact(amt)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        <div
          className="grid gap-1 px-0.5"
          style={{ gridTemplateColumns: `repeat(${series.length}, minmax(0, 1fr))` }}
          aria-hidden="true"
        >
          {series.map((s, idx) => (
            <span
              key={s.month}
              className={cn(
                "num truncate text-center text-[11px]",
                idx === series.length - 1 ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {s.label.replace("月", "")}
            </span>
          ))}
        </div>
      </div>

      {series.some((s) => !s.covered) && (
        <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Layers className="size-3 text-warning" aria-hidden="true" />
          斜线柱表示来源未覆盖月份（不补 0）
        </p>
      )}
    </div>
  );
}
