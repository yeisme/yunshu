import { useEffect, useId, useRef, useState } from "react";
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronDown,
  ClockAlert,
  Copy,
  Layers,
  PieChart,
  Repeat,
  ShieldCheck,
  Store,
  Tag,
  TrendingDown,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { YunshuIcon, type YunshuIconTone } from "@/components/yunshu/YunshuIcon";
import { pickResponsiveIndices } from "@/components/yunshu/charts/shared";
import { resolveCategoryTokens } from "@/lib/category-palette";
import { mmdd, money, moneyCompact, moneyLabel, percent } from "@/lib/format";
import { resolveCategoryIcon } from "@/lib/categories";
import type {
  CategoryAnalytics,
  DayCategoryBreakdownItem,
  EntrySignal,
  EntrySignalIcon,
  EntrySignalTone,
  MerchantTrendPoint,
} from "@/lib/derive/entry-analytics";

// ---------------------------------------------------------------------------
// 1. SidebarMetricStrip
// ---------------------------------------------------------------------------

export type SidebarMetricTone = "default" | "positive" | "negative" | "warning" | "info" | "muted";

export interface SidebarMetricItem {
  id?: string;
  label: string;
  value: string;
  sublabel?: string;
  icon?: LucideIcon;
  iconTone?: YunshuIconTone;
  tone?: SidebarMetricTone;
  sublabelTone?: SidebarMetricTone;
}

export interface SidebarMetricStripProps {
  items: SidebarMetricItem[];
  className?: string;
  ariaLabel?: string;
}

const METRIC_TONE_CLASS: Record<SidebarMetricTone, string> = {
  default: "text-foreground",
  positive: "text-positive",
  negative: "text-negative",
  warning: "text-warning",
  info: "text-info-text",
  muted: "text-muted-foreground",
};

function resolveMetricIconTone(tone?: SidebarMetricTone, explicit?: YunshuIconTone): YunshuIconTone {
  if (explicit) return explicit;
  if (tone === "positive") return "positive";
  if (tone === "negative") return "negative";
  if (tone === "warning") return "warning";
  if (tone === "info") return "info";
  return "neutral";
}

/** 侧边栏三列发丝线指标条（严格使用 11px 标签 + 16px 主值，零嵌套 Card）。 */
export function SidebarMetricStrip({ items, className, ariaLabel = "核心指标摘要" }: SidebarMetricStripProps) {
  if (items.length === 0) return null;
  const gridColsClass =
    items.length === 1 ? "grid-cols-1" : items.length === 2 ? "grid-cols-2" : "grid-cols-3";

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "grid divide-x divide-border rounded-lg border border-border bg-card",
        gridColsClass,
        className,
      )}
    >
      {items.map((item, idx) => {
        const Icon = item.icon;
        const iconTone = resolveMetricIconTone(item.tone, item.iconTone);
        return (
          <div key={item.id ?? `${item.label}-${idx}`} className="flex min-w-0 flex-col gap-1 px-3 py-2.5">
            <span className="flex items-center gap-1.5 text-[11px] leading-4 text-muted-foreground">
              {Icon && <YunshuIcon icon={Icon} size="xs" plate="tinted" tone={iconTone} decorative />}
              {/* 窄屏三格各只有 ~100px：标签与注脚允许折行（平衡换行），不再截成「平均每 19 天 1 …」 */}
              <span className="truncate max-md:whitespace-normal max-md:text-balance">{item.label}</span>
            </span>
            <span
              className={cn(
                "num truncate text-base leading-snug font-semibold tracking-tight",
                METRIC_TONE_CLASS[item.tone ?? "default"],
              )}
              title={item.value || "—"}
            >
              {item.value || "—"}
            </span>
            {item.sublabel ? (
              <span
                className={cn(
                  "num truncate text-[11px] leading-4 max-md:whitespace-normal max-md:text-balance",
                  METRIC_TONE_CLASS[item.sublabelTone ?? "muted"],
                )}
                title={item.sublabel}
              >
                {item.sublabel}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. SidebarSignalList
// ---------------------------------------------------------------------------

export interface SidebarSignalListProps {
  signals: EntrySignal[];
  className?: string;
}

const SIGNAL_ICONS: Record<EntrySignalIcon, LucideIcon> = {
  copy: Copy,
  "trending-up": TrendingUp,
  "trending-down": TrendingDown,
  repeat: Repeat,
  tag: Tag,
  store: Store,
  clock: ClockAlert,
  check: CheckCircle2,
};

const SIGNAL_STYLES: Record<EntrySignalTone, { box: string }> = {
  warning: {
    box: "border-warning/30 bg-[var(--state-warning-bg)]",
  },
  positive: {
    box: "border-positive/25 bg-positive-bg",
  },
  info: {
    box: "border-info/25 bg-info-bg",
  },
  neutral: {
    box: "border-border bg-muted/20",
  },
};

/** 紧凑的事实核对信号列表：Soft Duotone 图标徽章 + 标题 + 精确数值说明。 */
export function SidebarSignalList({ signals, className }: SidebarSignalListProps) {
  if (signals.length === 0) return null;

  return (
    <ul className={cn("flex flex-col gap-2", className)} aria-label="核对信号">
      {signals.map((signal) => {
        const Icon = SIGNAL_ICONS[signal.icon];
        const style = SIGNAL_STYLES[signal.tone];
        return (
          <li
            key={signal.id}
            className={cn("flex items-start gap-2.5 rounded-lg border px-3 py-2.5", style.box)}
          >
            <YunshuIcon
              icon={Icon}
              size="sm"
              plate="tinted"
              tone={signal.tone}
              decorative
              className="mt-0.5"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-xs leading-4 font-medium text-foreground">{signal.title}</span>
              <span className="text-[11px] leading-4 text-muted-foreground">{signal.detail}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// 3. MerchantTrendChart
// ---------------------------------------------------------------------------

export interface MerchantTrendChartProps {
  series: MerchantTrendPoint[];
  avgMinor: number | null;
  currency?: string;
  title?: string;
  /** 当序列中未标记 isCurrent 时，默认高亮最后一笔 */
  highlightLatestWhenNoneCurrent?: boolean;
  className?: string;
}

/** 商户历史单笔柱线走势微图（纯 SVG + CSS 变量，零硬编码色）。 */
export function MerchantTrendChart({
  series,
  avgMinor,
  currency = "CNY",
  title = "历史单笔走势",
  highlightLatestWhenNoneCurrent = true,
  className,
}: MerchantTrendChartProps) {
  const points = series.slice(-8);

  if (points.length < 2) {
    const single = points[0];
    return (
      <div className={cn("rounded-lg border border-border bg-muted/20 p-3.5", className)}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <YunshuIcon icon={Activity} size="xs" plate="tinted" tone="accent" decorative />
            <span>{title}</span>
          </h3>
          <span className="text-[11px] text-muted-foreground">单笔基准</span>
        </div>
        {single ? (
          <div className="mt-2.5 flex flex-col gap-2">
            <div className="flex items-center gap-2.5">
              <span className="num shrink-0 text-[11px] text-muted-foreground">{mmdd(single.date)}</span>
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <div
                  className="h-full w-full rounded-full"
                  style={{ backgroundColor: "var(--series-accent)" }}
                />
              </div>
              <span className="num shrink-0 text-xs font-medium text-foreground">
                {money(single.amountMinor, currency)}
              </span>
            </div>
            <p className="text-[11px] leading-4 text-muted-foreground">
              首次出现 · 累积 2 笔以上自动生成走势
            </p>
          </div>
        ) : (
          <p className="mt-2 text-[11px] leading-4 text-muted-foreground">
            首次出现 · 累积 2 笔以上自动生成走势
          </p>
        )}
      </div>
    );
  }

  const hasExplicitCurrent = points.some((p) => p.isCurrent);
  const viewWidth = 360;
  const viewHeight = 88;
  const padX = 12;
  const padTop = 20;
  const padBottom = 6;
  const baselineY = viewHeight - padBottom;
  const plotW = viewWidth - padX * 2;
  const plotH = baselineY - padTop;

  const maxAmount = Math.max(
    ...points.map((p) => p.amountMinor),
    avgMinor != null && avgMinor > 0 ? avgMinor : 0,
    1,
  );
  const slotW = plotW / points.length;
  const barW = Math.min(28, Math.max(12, Math.floor(slotW * 0.42)));

  const coords = points.map((point, idx) => {
    const isHighlighted = hasExplicitCurrent
      ? point.isCurrent
      : highlightLatestWhenNoneCurrent && idx === points.length - 1;
    const cx = padX + slotW * idx + slotW / 2;
    const rawHeight = Math.round((point.amountMinor / maxAmount) * plotH);
    const barH = Math.max(4, rawHeight);
    const barY = baselineY - barH;
    return {
      point,
      idx,
      isHighlighted,
      cx,
      barX: cx - barW / 2,
      barY,
      barH,
    };
  });

  const avgLineY =
    avgMinor != null && avgMinor > 0
      ? Math.max(
          padTop + 1,
          Math.min(baselineY - 2, baselineY - Math.round((avgMinor / maxAmount) * plotH)),
        )
      : null;

  const polylinePoints = coords.map((c) => `${c.cx.toFixed(1)},${c.barY.toFixed(1)}`).join(" ");
  // 窄屏（< md）抽屉里 8 根柱每格只有 ~31px，放不下「MM-DD」：只保留首尾、等距抽样与焦点那天的日期，
  // 其余隐藏（保留网格占位），保留下来的日期允许溢出到相邻空格里，不再截成「04-…」。桌面全部显示，不变。
  const phoneLabelIdx = pickResponsiveIndices(points.length, 260, 56);
  const focusCoord = coords.find((c) => c.isHighlighted) ?? coords[coords.length - 1];
  const latestPoint = points[points.length - 1];

  const chartAriaLabel = [
    `${title}，共 ${points.length} 笔记录`,
    avgMinor != null ? `历史均值 ${money(avgMinor, currency)}` : null,
    focusCoord ? `当前焦点 ${focusCoord.point.date} ${money(focusCoord.point.amountMinor, currency)}` : null,
    latestPoint && focusCoord?.point.entryId !== latestPoint.entryId
      ? `最近一笔 ${latestPoint.date} ${money(latestPoint.amountMinor, currency)}`
      : null,
  ]
    .filter(Boolean)
    .join("，");

  return (
    <div className={cn("rounded-lg border border-border bg-muted/20 p-3.5", className)}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <YunshuIcon icon={Activity} size="xs" plate="tinted" tone="accent" decorative />
          <span>{title}</span>
        </h3>
        <span className="num text-[11px] text-muted-foreground">
          {avgMinor != null ? `均值 ${moneyLabel(avgMinor, currency)}` : "—"}
        </span>
      </div>

      <div role="img" aria-label={chartAriaLabel} className="flex flex-col gap-1.5">
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${viewWidth} ${viewHeight}`}
          className="block h-[88px] w-full"
          preserveAspectRatio="xMidYMid meet"
        >
          {/* 底部基线 */}
          <line
            x1={padX}
            y1={baselineY}
            x2={viewWidth - padX}
            y2={baselineY}
            stroke="var(--border)"
            strokeWidth={1}
          />

          {/* 均值虚线参考线 */}
          {avgLineY != null && (
            <line
              x1={padX}
              y1={avgLineY}
              x2={viewWidth - padX}
              y2={avgLineY}
              stroke="var(--muted-foreground)"
              strokeOpacity={0.55}
              strokeWidth={1}
              strokeDasharray="3 3"
            />
          )}

          {/* 柱形 */}
          {coords.map((c) => {
            const isPending = c.point.status === "pending";
            return (
              <rect
                key={c.point.entryId}
                x={c.barX}
                y={c.barY}
                width={barW}
                height={c.barH}
                rx={3}
                fill={c.isHighlighted ? "var(--series-accent)" : "var(--series-3)"}
                fillOpacity={c.isHighlighted ? (isPending ? 0.65 : 0.92) : isPending ? 0.35 : 0.55}
                stroke={isPending ? (c.isHighlighted ? "var(--series-accent)" : "var(--series-2)") : undefined}
                strokeWidth={isPending ? 1 : undefined}
                strokeDasharray={isPending ? "2 2" : undefined}
              />
            );
          })}

          {/* 趋势折线与节点 */}
          <polyline
            points={polylinePoints}
            fill="none"
            stroke="var(--series-2)"
            strokeWidth={1.25}
            strokeOpacity={0.7}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {coords.map((c) => (
            <circle
              key={`dot-${c.point.entryId}`}
              cx={c.cx}
              cy={c.barY}
              r={c.isHighlighted ? 3 : 2}
              fill={c.isHighlighted ? "var(--series-accent)" : "var(--series-2)"}
              stroke="var(--card)"
              strokeWidth={1}
            />
          ))}

          {/* 焦点柱顶数值标注（11px） */}
          {focusCoord && (
            <text
              x={Math.max(padX + 22, Math.min(viewWidth - padX - 22, focusCoord.cx))}
              y={Math.max(11, focusCoord.barY - 6)}
              textAnchor="middle"
              fontSize={11}
              fontWeight={600}
              fill="var(--foreground)"
            >
              {moneyCompact(focusCoord.point.amountMinor)}
            </text>
          )}
        </svg>

        {/* 底部日期标签（HTML 渲染确保 11px 清晰不拉伸） */}
        <div
          className="grid gap-1 px-1"
          style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}
          aria-hidden="true"
        >
          {coords.map((c) => (
            <span
              key={`lbl-${c.point.entryId}`}
              className={cn(
                "num truncate text-center text-[11px] leading-4 max-md:overflow-visible max-md:text-clip",
                c.isHighlighted ? "font-medium text-foreground" : "text-muted-foreground",
                !c.isHighlighted && !phoneLabelIdx.has(c.idx) && "max-md:invisible",
              )}
            >
              {mmdd(c.point.date)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. CategorySharePanel
// ---------------------------------------------------------------------------

export interface CategorySharePanelProps {
  category: CategoryAnalytics;
  currentAmountMinor: number;
  currency?: string;
  className?: string;
}

/** 本月分类占比、排行徽章、分位描述与同分类主要商户占比条。 */
export function CategorySharePanel({
  category,
  currentAmountMinor,
  currency = "CNY",
  className,
}: CategorySharePanelProps) {
  const denominatorMinor = category.isProjected
    ? category.monthConfirmedTotalMinor + Math.trunc(currentAmountMinor)
    : category.monthConfirmedTotalMinor;

  const currentPct =
    category.shareRatio != null
      ? Math.max(0, Math.min(100, category.shareRatio * 100))
      : null;

  const stackedAriaLabel =
    currentPct != null
      ? `${category.name}分类本月占比 ${percent(category.shareRatio, 1)}，当前记录 ${money(currentAmountMinor, currency)}，分类总计 ${money(denominatorMinor, currency)}`
      : `${category.name}分类暂无已确认月度占比基准`;

  return (
    <div className={cn("rounded-lg border border-border bg-muted/20 p-3.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
          <YunshuIcon icon={PieChart} size="xs" plate="tinted" tone="accent" decorative />
          <span className="shrink-0">本月分类占比</span>
          <span className="truncate text-[11px] font-normal text-muted-foreground">· {category.name}</span>
        </h3>
        {category.categoryRankInMonth != null && category.totalCategoriesInMonth > 0 ? (
          <span className="num shrink-0 rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground">
            第 {category.categoryRankInMonth} / {category.totalCategoriesInMonth} 位
          </span>
        ) : null}
      </div>

      <div className="mt-2.5 flex items-baseline justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="num text-base leading-snug font-semibold text-foreground">
            {percent(category.shareRatio, 1)}
          </span>
          <span className="truncate text-[11px] text-muted-foreground">
            {category.isProjected ? "确认后预计占比" : "占本月该类已确认"}
          </span>
        </div>
        <span className="num shrink-0 text-[11px] text-muted-foreground">
          {money(currentAmountMinor, currency)} / {denominatorMinor > 0 ? money(denominatorMinor, currency) : "—"}
        </span>
      </div>

      {/* 水平堆叠进度条 */}
      <div
        role="img"
        aria-label={stackedAriaLabel}
        className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        {currentPct != null ? (
          <>
            <div
              className="h-full shrink-0"
              style={{
                width: `${currentPct > 0 ? Math.max(3, currentPct) : 0}%`,
                backgroundColor: "var(--series-accent)",
              }}
            />
            {100 - currentPct > 0.1 ? (
              <div
                className="h-full flex-1"
                style={{
                  backgroundColor: "var(--series-3)",
                  opacity: 0.45,
                }}
              />
            ) : null}
          </>
        ) : null}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-block size-2 rounded-full"
              style={{ backgroundColor: "var(--series-accent)" }}
              aria-hidden="true"
            />
            本笔
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-block size-2 rounded-full"
              style={{ backgroundColor: "var(--series-3)", opacity: 0.6 }}
              aria-hidden="true"
            />
            同类其他
          </span>
        </span>
        {category.percentileHigherThan != null ? (
          <span className="num text-foreground">
            {category.percentileHigherThan === 0
              ? "处于同类单笔最低区间"
              : `高于同类 ${category.percentileHigherThan}% 的记录`}
          </span>
        ) : (
          <span>同类样本不足 3 笔</span>
        )}
      </div>

      {/* 本月该分类 Top 3 商户 */}
      {category.topMerchantsInCategory.length > 0 && (
        <div className="mt-3 border-t border-border/80 pt-2.5">
          <div className="mb-2 flex items-center justify-between text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              <Store className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <span>本月该类主要商户</span>
            </span>
            <span className="num">前 {category.topMerchantsInCategory.length} 名</span>
          </div>
          <ul className="flex flex-col gap-2">
            {category.topMerchantsInCategory.map((item, idx) => {
              const barPct = Math.max(4, Math.min(100, Math.round(item.ratio * 100)));
              const catTokens = resolveCategoryTokens(category.id);
              return (
                <li key={item.name} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <BrandIcon merchant={item.name} categoryId={category.id} size="xs" decorative />
                      <span
                        className={cn(
                          "truncate",
                          item.isCurrentMerchant ? "font-medium text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {item.name}
                      </span>
                      {item.isCurrentMerchant ? (
                        <span className="shrink-0 rounded border border-border bg-card px-1 py-0 text-[11px] leading-4 text-foreground">
                          当前
                        </span>
                      ) : null}
                    </span>
                    <span className="num flex shrink-0 items-baseline gap-1.5">
                      <span className="font-medium text-foreground">
                        {money(item.amountMinor, currency)}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {percent(item.ratio, 0)}
                      </span>
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${barPct}%`,
                        backgroundColor: item.isCurrentMerchant || idx === 0
                          ? catTokens.color
                          : "var(--series-3)",
                      }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5. DayCategoryDistribution
// ---------------------------------------------------------------------------

export function getCategoryIcon(categoryId: string | null | undefined): LucideIcon {
  return resolveCategoryIcon(categoryId);
}

export interface DayCategoryDistributionProps {
  items: DayCategoryBreakdownItem[];
  currency?: string;
  basisLabel?: string;
  className?: string;
}

/** 单日支出分类构成水平条。 */
export function DayCategoryDistribution({
  items,
  currency = "CNY",
  basisLabel,
  className,
}: DayCategoryDistributionProps) {
  return (
    <div className={cn("rounded-lg border border-border bg-muted/20 p-3.5", className)}>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <YunshuIcon icon={Layers} size="xs" plate="tinted" tone="accent" decorative />
          <span>当日分类构成</span>
        </h3>
        {basisLabel ? <span className="text-[11px] text-muted-foreground">{basisLabel}</span> : null}
      </div>

      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">当日暂无支出分类构成</p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {items.map((item, idx) => {
            const tokens = resolveCategoryTokens(item.categoryId);
            const barPct = Math.max(4, Math.min(100, Math.round(item.ratio * 100)));
            return (
              <li key={item.categoryId ?? `uncat-${idx}`} className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-2">
                    <CategoryIconBadge categoryId={item.categoryId} size="sm" />
                    <span className="truncate font-medium text-foreground">{item.categoryName}</span>
                    <span className="num shrink-0 text-[11px] text-muted-foreground">{item.count} 笔</span>
                  </span>
                  <span className="num flex shrink-0 items-baseline gap-1.5">
                    <span className="font-medium text-foreground">
                      {money(item.amountMinor, currency)}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {percent(item.ratio, 0)}
                    </span>
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${barPct}%`,
                      backgroundColor: tokens.color,
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 6. CollapsibleSourceDisclosure
// ---------------------------------------------------------------------------

export interface CollapsibleSourceDisclosureProps {
  /** 折叠态人话摘要（未提供时按凭据数与版本号自动组合） */
  summary?: string;
  /** 账目编号（提供时显示并附带一键复制） */
  entryId?: string | null;
  /** 数据来源人话标签 */
  sourceLabel?: string | null;
  /** 关联凭据条数 */
  sourceRefCount?: number | null;
  /** 当前版本号 */
  revision?: number | null;
  /** 附加键值对 */
  extraFields?: Array<{ label: string; value: string; mono?: boolean }>;
  defaultOpen?: boolean;
  className?: string;
}

/** 折叠式来源与版本核验区：默认只展示人话摘要，点击展开技术详情与编号复制。 */
export function CollapsibleSourceDisclosure({
  summary,
  entryId,
  sourceLabel,
  sourceRefCount,
  revision,
  extraFields,
  defaultOpen = false,
  className,
}: CollapsibleSourceDisclosureProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelId = useId();

  useEffect(() => {
    return () => {
      if (timerRef.current != null) clearTimeout(timerRef.current);
    };
  }, []);

  const resolvedSummary =
    summary ??
    [
      "来源与版本",
      sourceRefCount != null ? `${sourceRefCount} 条凭据` : null,
      revision != null ? `第 ${revision} 版` : null,
    ]
      .filter(Boolean)
      .join(" · ");

  async function handleCopyId() {
    if (!entryId) return;
    if (timerRef.current != null) clearTimeout(timerRef.current);
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(entryId);
        setCopyState("copied");
      } else {
        setCopyState("failed");
      }
    } catch {
      setCopyState("failed");
    }
    timerRef.current = setTimeout(() => {
      setCopyState("idle");
    }, 2000);
  }

  return (
    <div className={cn("rounded-lg border border-border bg-muted/20", className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((prev) => !prev)}
        className="flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <ShieldCheck className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate">{resolvedSummary}</span>
        </span>
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150",
            open && "rotate-180",
          )}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div id={panelId} className="border-t border-border px-3.5 py-3">
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-[11px]">
            {entryId ? (
              <>
                <dt className="text-muted-foreground">账目编号</dt>
                <dd className="flex min-w-0 items-center justify-end gap-1.5">
                  <span className="truncate font-mono text-foreground" title={entryId}>
                    {entryId}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyId()}
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-border bg-card px-1.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={copyState === "copied" ? "已复制账目编号" : "复制账目编号"}
                  >
                    {copyState === "copied" ? (
                      <Check className="size-3 shrink-0 text-positive" strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Copy className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>{copyState === "copied" ? "已复制" : "复制"}</span>
                  </button>
                </dd>
              </>
            ) : null}

            {sourceLabel ? (
              <>
                <dt className="text-muted-foreground">来源渠道</dt>
                <dd className="truncate text-right text-foreground">{sourceLabel}</dd>
              </>
            ) : null}

            {sourceRefCount != null ? (
              <>
                <dt className="text-muted-foreground">关联凭据</dt>
                <dd className="num text-right text-foreground">{sourceRefCount} 条</dd>
              </>
            ) : null}

            {revision != null ? (
              <>
                <dt className="text-muted-foreground">当前版本</dt>
                <dd className="num text-right text-foreground">第 {revision} 版</dd>
              </>
            ) : null}

            {extraFields?.map((field, idx) => (
              <div key={`${field.label}-${idx}`} className="contents">
                <dt className="text-muted-foreground">{field.label}</dt>
                <dd
                  className={cn(
                    "truncate text-right text-foreground",
                    field.mono ? "font-mono" : "num",
                  )}
                  title={field.value}
                >
                  {field.value || "—"}
                </dd>
              </div>
            ))}
          </dl>

          <span role="status" aria-live="polite" className="sr-only">
            {copyState === "copied"
              ? "已复制账目编号"
              : copyState === "failed"
                ? "复制失败，请手动选中编号复制"
                : ""}
          </span>
        </div>
      )}
    </div>
  );
}
