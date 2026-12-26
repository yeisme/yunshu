import { useMemo, useState } from "react";
import { SlidersHorizontal } from "@/lib/ink-icons";
import { CATEGORY_GROUP_LABEL } from "@/lib/categories";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { resolveCategoryTokens } from "@/lib/category-palette";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryMerchantConcentrationItem,
  type CategoryStabilityItem,
  type MerchantConcentrationTier,
  type StabilityTier,
} from "@/lib/derive/category-analytics";
import { currencyUnit, money, moneyCompact, moneyLabel, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChartEmptyState, ChartUnitBar } from "@/components/yunshu/charts/shared";

// ===========================================================================
// 6. 分类月度稳定性与预算参照（极差区间 + 月均刻度 + 最新月圆点 + 月度上限标线）
// ===========================================================================

type StabilityFilter = "all" | "rigid" | "elastic";

const TIER_BADGE_CLS: Record<StabilityTier, string> = {
  rigid: "border-border bg-muted/50 text-foreground",
  moderate: "border-info/30 bg-info-bg text-info-text",
  elastic: "border-warning/35 bg-warning-bg text-warning",
  unknown: "border-border bg-muted/40 text-muted-foreground",
};

export function CategoryStabilityChart({
  suite,
  onSelectCategory,
  onConfigureBudget,
}: {
  suite: CategoryAnalyticsSuite;
  onSelectCategory: (categoryId: string) => void;
  onConfigureBudget?: (categoryId: string) => void;
}) {
  const [filter, setFilter] = useState<StabilityFilter>("all");
  const { items, coveredMonthCount, latestMonth } = suite.stability;

  const visibleItems = useMemo(() => {
    if (filter === "rigid") return items.filter((i) => i.tier === "rigid");
    if (filter === "elastic") return items.filter((i) => i.tier === "elastic" || i.tier === "moderate");
    return items;
  }, [items, filter]);

  if (items.length === 0 || coveredMonthCount === 0) {
    return (
      <ChartEmptyState
        variant="zero"
        reason="暂无月度稳定性样本"
        detail="至少覆盖 1 个完整月份并确认账目后，这里展示各类月度极差、均值与参考上限对照。"
      />
    );
  }

  // 每行使用行内自适应标尺还是统一标尺？采用「行内独立标尺」避免房租把餐饮/订阅的月度极差压成一点。
  const rigidCount = items.filter((i) => i.tier === "rigid").length;
  const elasticCount = items.filter((i) => i.tier === "elastic" || i.tier === "moderate").length;

  return (
    <div className="flex flex-col gap-3" data-testid="category-stability-chart">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartUnitBar
          className="flex-1 max-md:basis-full"
          unit={currencyUnit(suite.currency) + " / 月（每行独立刻度）"}
          right={
            <span className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <i className="inline-block h-2 w-4 rounded-full bg-muted-foreground/30" aria-hidden="true" />
                最小–最大
              </span>
              <span className="inline-flex items-center gap-1">
                <i className="inline-block h-3 w-0.5 bg-foreground" aria-hidden="true" />
                月均
              </span>
              <span className="inline-flex items-center gap-1 text-info-text">
                <i
                  className="inline-block size-2 rounded-full"
                  style={{ backgroundColor: "var(--series-accent)" }}
                  aria-hidden="true"
                />
                {latestMonth.slice(5)}月
              </span>
            </span>
          }
        />

        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={filter}
          onValueChange={(v) => v && setFilter(v as StabilityFilter)}
          aria-label="按稳定性筛选分类"
        >
          <ToggleGroupItem value="all" className="px-2 text-xs max-md:h-9" data-testid="stability-filter-all">
            全部 ({items.length})
          </ToggleGroupItem>
          <ToggleGroupItem value="rigid" className="px-2 text-xs max-md:h-9" data-testid="stability-filter-rigid">
            刚性 ({rigidCount})
          </ToggleGroupItem>
          <ToggleGroupItem value="elastic" className="px-2 text-xs max-md:h-9" data-testid="stability-filter-elastic">
            波动 ({elasticCount})
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {visibleItems.length === 0 ? (
        <ChartEmptyState
          variant="zero"
          reason="该筛选下暂无分类"
          detail={
            coveredMonthCount < 3
              ? `当前仅覆盖 ${coveredMonthCount} 个月，需至少 3 个覆盖月才计算变异系数分层。`
              : "切换为「全部」查看所有分类的月度区间。"
          }
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border/70" aria-label="分类月度稳定性与预算参照">
          {visibleItems.slice(0, 8).map((item) => (
            <StabilityRow
              key={item.categoryId}
              item={item}
              currency={suite.currency}
              onSelectCategory={onSelectCategory}
              onConfigureBudget={onConfigureBudget}
            />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2 text-2xs text-muted-foreground">
        <span>
          口径：基于近 {coveredMonthCount} 个已覆盖月份计算变异系数（CV &lt; 15% 刚性 · 15%–45% 中度波动 · ≥ 45% 高度弹性）
        </span>
        <span>未设上限显示「—」</span>
      </div>
    </div>
  );
}

function StabilityRow({
  item,
  currency,
  onSelectCategory,
  onConfigureBudget,
}: {
  item: CategoryStabilityItem;
  currency: string;
  onSelectCategory: (categoryId: string) => void;
  onConfigureBudget?: (categoryId: string) => void;
}) {
  const minVal = item.minMinor ?? 0;
  const maxVal = item.maxMinor ?? 0;
  const avgVal = item.avgMinor ?? 0;
  const latestVal = item.latestCovered && item.latestMinor != null ? item.latestMinor : null;
  const budgetVal = item.monthlyBudgetMinor;

  const scaleMax = Math.max(100, maxVal, latestVal ?? 0, budgetVal ?? 0) * 1.08;
  const posPct = (v: number) => Math.max(0, Math.min(100, (v / scaleMax) * 100));

  const minLeft = posPct(minVal);
  const maxRight = posPct(maxVal);
  const rangeW = Math.max(2, maxRight - minLeft);
  const avgLeft = posPct(avgVal);
  const latestLeft = latestVal != null ? posPct(latestVal) : null;
  const budgetLeft = budgetVal != null ? posPct(budgetVal) : null;

  const overBudget = item.budgetRatio != null && item.budgetRatio > 1;
  const nearBudget = item.budgetRatio != null && item.budgetRatio >= 0.85 && item.budgetRatio <= 1;
  const canSetBudget = Boolean(onConfigureBudget && item.categoryId !== UNCATEGORIZED_ID);
  const isMobile = useIsMobile();

  // 极差轨道 + 月均刻度 + 最新月蓝点 + 预算上限虚线：桌面三栏与手机三行共用同一份
  const track = (
    <span className="relative flex h-4 w-full items-center" aria-hidden="true">
      {/* 底部轨道线 */}
      <span className="h-1 w-full rounded-full bg-muted" />
      {/* 最小-最大极差段 */}
      <span
        className="absolute h-2 rounded-full"
        style={{
          left: `${minLeft}%`,
          width: `${rangeW}%`,
          backgroundColor: "color-mix(in oklab, var(--series-2) 38%, transparent)",
        }}
      />
      {/* 预算上限竖虚线 */}
      {budgetLeft != null && (
        <span
          className="absolute top-0 bottom-0 w-0 border-l border-dashed"
          style={{
            left: `${budgetLeft}%`,
            borderColor: overBudget ? "var(--state-negative)" : "var(--state-warning)",
          }}
        />
      )}
      {/* 月均竖线 */}
      {item.avgMinor != null && (
        <span
          className="absolute top-0.5 bottom-0.5 w-0.5 rounded-full"
          style={{
            left: `${avgLeft}%`,
            backgroundColor: "var(--foreground)",
          }}
        />
      )}
      {/* 最新月蓝点 */}
      {latestLeft != null && (
        <span
          className="absolute size-2.5 -translate-x-1/2 rounded-full border border-card"
          style={{
            left: `${latestLeft}%`,
            backgroundColor: overBudget
              ? "var(--state-negative)"
              : nearBudget
                ? "var(--state-warning)"
                : "var(--series-accent)",
          }}
        />
      )}
    </span>
  );
  const budgetOrLatestText =
    budgetVal != null
      ? `限 ${moneyCompact(budgetVal, currency)} (${percent(item.budgetRatio, 0)})`
      : latestVal != null
        ? `近月 ${moneyCompact(latestVal, currency)}`
        : "近月 —";
  const budgetOrLatestCls = overBudget
    ? "font-medium text-negative"
    : nearBudget
      ? "font-medium text-warning"
      : "text-muted-foreground";

  return (
    <li className="flex items-center gap-2 py-2 first:pt-0.5 last:pb-0.5">
      <button
        type="button"
        onClick={() => onSelectCategory(item.categoryId)}
        className={cn(
          "min-h-11 min-w-0 flex-1 items-center rounded-md px-1.5 py-1 text-left transition-colors hover:bg-muted/50",
          isMobile ? "flex" : "grid grid-cols-[minmax(0,7.25rem)_1fr_auto] gap-3",
        )}
        aria-label={`${item.name}，${item.tierLabel}，月均 ${item.avgMinor != null ? money(item.avgMinor, currency) : "未知"}，最近月 ${latestVal != null ? money(latestVal, currency) : "未覆盖"}，点击查看分类分析`}
      >
        {isMobile ? (
          /* 窄屏：第一行 图标 + 名称 + 分层徽章（nowrap）+ 月均靠右；第二行 整宽极差轨道；第三行 区间 · CV · 近月/上限 */
          <span className="flex min-w-0 flex-1 flex-col gap-1.5 py-1">
            <span className="flex min-w-0 items-center gap-2">
              <CategoryIconBadge categoryId={item.categoryId} iconKey={item.iconKey} size="sm" />
              <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
              <span
                className={cn(
                  "inline-flex shrink-0 items-center rounded border px-1 py-0 text-2xs leading-4 whitespace-nowrap",
                  TIER_BADGE_CLS[item.tier],
                )}
              >
                {item.tierLabel}
              </span>
              <span className="num ml-auto shrink-0 text-xs font-medium whitespace-nowrap text-foreground">
                均 {item.avgMinor != null ? moneyCompact(item.avgMinor, currency) : "—"}
              </span>
            </span>
            {track}
            <span className="num flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-2xs text-muted-foreground">
              <span className="whitespace-nowrap">
                区间 {item.minMinor != null ? moneyCompact(item.minMinor, currency) : "—"}–
                {item.maxMinor != null ? moneyCompact(item.maxMinor, currency) : "—"}
              </span>
              <span className="whitespace-nowrap">{item.cv != null ? `CV ${Math.round(item.cv * 100)}%` : "CV —"}</span>
              <span className={cn("whitespace-nowrap", budgetOrLatestCls)}>{budgetOrLatestText}</span>
            </span>
          </span>
        ) : (
          <>
            {/* 分类名 + 稳定分层 */}
            <span className="flex min-w-0 items-center gap-2">
              <CategoryIconBadge categoryId={item.categoryId} iconKey={item.iconKey} size="sm" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
                <span className="flex items-center gap-1">
                  <span
                    className={cn(
                      "inline-flex items-center rounded border px-1 py-0 text-2xs leading-4",
                      TIER_BADGE_CLS[item.tier],
                    )}
                  >
                    {item.tierLabel}
                  </span>
                  {item.groupTag && (
                    <span className="hidden truncate text-2xs text-muted-foreground sm:inline">
                      {CATEGORY_GROUP_LABEL[item.groupTag]}
                    </span>
                  )}
                </span>
              </span>
            </span>

            {/* 极差轨道 + 月均刻度 + 最新月点 + 预算上限虚线 */}
            <span className="flex flex-col gap-1">
              {track}
              <span className="num flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                <span>
                  区间 {item.minMinor != null ? moneyCompact(item.minMinor, currency) : "—"}–
                  {item.maxMinor != null ? moneyCompact(item.maxMinor, currency) : "—"}
                </span>
                <span>
                  {item.cv != null ? `CV ${Math.round(item.cv * 100)}%` : "CV —"}
                </span>
              </span>
            </span>

            {/* 右侧精确读数 */}
            <span className="flex min-w-24 flex-col items-end">
              <span className="num text-xs font-medium text-foreground">
                均 {item.avgMinor != null ? moneyCompact(item.avgMinor, currency) : "—"}
              </span>
              <span
                className={cn(
                  "num text-2xs",
                  overBudget
                    ? "font-medium text-negative"
                    : nearBudget
                      ? "font-medium text-warning"
                      : "text-muted-foreground",
                )}
              >
                {budgetOrLatestText}
              </span>
            </span>
          </>
        )}
      </button>

      {canSetBudget && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label={`为 ${item.name} 设置月度参考上限`}
          title={budgetVal != null ? "调整月度参考上限" : "设置月度参考上限"}
          onClick={() => onConfigureBudget?.(item.categoryId)}
          className="shrink-0 text-muted-foreground hover:text-foreground max-md:size-9 max-md:px-0"
        >
          <SlidersHorizontal className="size-3" aria-hidden="true" />
          <span className="hidden sm:inline">{budgetVal != null ? "调上限" : "设上限"}</span>
        </Button>
      )}
    </li>
  );
}

// ===========================================================================
// 7. 分类 × 商户集中度剖析（Top 1 / Top 2-3 / 长尾分散 100% 堆叠条）
// ===========================================================================

type ConcentrationFilter = "all" | MerchantConcentrationTier;

const CONC_BADGE_CLS: Record<MerchantConcentrationTier, string> = {
  single_dominant: "border-info/30 bg-info-bg text-info-text",
  oligopoly: "border-border bg-muted/50 text-foreground",
  dispersed: "border-positive/30 bg-positive-bg text-positive",
};

export function CategoryMerchantConcentrationChart({
  suite,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  onSelectCategory: (categoryId: string) => void;
}) {
  const [filter, setFilter] = useState<ConcentrationFilter>("all");
  const { items } = suite.merchantConcentration;

  const visible = useMemo(() => {
    if (filter === "all") return items;
    return items.filter((i) => i.tier === filter);
  }, [items, filter]);

  if (items.length === 0) {
    return (
      <ChartEmptyState
        variant="zero"
        reason="暂无商户分布数据"
        detail="有已确认分类账目后，自动评估每个分类对单一商户的依赖程度。"
      />
    );
  }

  const singleCount = items.filter((i) => i.tier === "single_dominant").length;
  const dispersedCount = items.filter((i) => i.tier === "dispersed").length;

  return (
    <div className="flex flex-col gap-3" data-testid="category-merchant-concentration">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartUnitBar
          className="flex-1 max-md:basis-full"
          unit="分类内占比 %"
          right={
            <span className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1">
                <i
                  className="inline-block size-2 rounded-[2px]"
                  style={{ backgroundColor: "var(--series-accent)" }}
                  aria-hidden="true"
                />
                第 1 商户
              </span>
              <span className="inline-flex items-center gap-1">
                <i
                  className="inline-block size-2 rounded-[2px]"
                  style={{ backgroundColor: "var(--series-1)" }}
                  aria-hidden="true"
                />
                第 2–3 名
              </span>
              <span className="inline-flex items-center gap-1">
                <i
                  className="inline-block size-2 rounded-[2px]"
                  style={{ backgroundColor: "var(--series-3)" }}
                  aria-hidden="true"
                />
                其余长尾
              </span>
            </span>
          }
        />

        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={filter}
          onValueChange={(v) => v && setFilter(v as ConcentrationFilter)}
          aria-label="按商户集中度筛选"
        >
          <ToggleGroupItem value="all" className="px-2 text-xs max-md:h-9">
            全部 ({items.length})
          </ToggleGroupItem>
          <ToggleGroupItem value="single_dominant" className="px-2 text-xs max-md:h-9">
            单商主导 ({singleCount})
          </ToggleGroupItem>
          <ToggleGroupItem value="dispersed" className="px-2 text-xs max-md:h-9">
            分散 ({dispersedCount})
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {visible.length === 0 ? (
        <ChartEmptyState
          variant="zero"
          reason="该分层下暂无分类"
          detail="切换「全部」可查看全部活跃分类的商户集中度结构。"
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border/70" aria-label="分类商户集中度列表">
          {visible.map((item) => (
            <MerchantConcentrationRow
              key={item.categoryId}
              item={item}
              currency={suite.currency}
              onSelectCategory={onSelectCategory}
            />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2 text-2xs text-muted-foreground">
        <span>判定：第 1 商户 ≥ 60% 为单一主导；前 3 名 ≥ 75% 为头部集中；其余为分散消费</span>
        <span>点按任意分类查全部商户明细</span>
      </div>
    </div>
  );
}

function MerchantConcentrationRow({
  item,
  currency,
  onSelectCategory,
}: {
  item: CategoryMerchantConcentrationItem;
  currency: string;
  onSelectCategory: (categoryId: string) => void;
}) {
  const catTokens = resolveCategoryTokens(item.categoryId, item.iconKey);
  const p1 = Math.max(0, Math.min(100, item.top1Share * 100));
  const p23 = Math.max(0, Math.min(100 - p1, item.top2to3Share * 100));
  const pTail = Math.max(0, 100 - p1 - p23);

  return (
    <li className="py-1.5 first:pt-0.5 last:pb-0.5">
      <button
        type="button"
        onClick={() => onSelectCategory(item.categoryId)}
        className="flex min-h-11 w-full flex-col gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50"
        aria-label={`${item.name}，共 ${item.distinctMerchants} 家商户，第一大商户 ${item.top1Name} 占 ${percent(item.top1Share, 0)}，点击查看明细`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2">
            <CategoryIconBadge categoryId={item.categoryId} iconKey={item.iconKey} size="xs" />
            <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
            <span className={cn("shrink-0 rounded border px-1.5 py-0 text-2xs leading-4 max-md:whitespace-nowrap", CONC_BADGE_CLS[item.tier])}>
              {item.tierLabel}
            </span>
          </span>
          {/* 窄屏不再重复「Top1 商户名」——第三行已按占比列出前三商户，这里只留 占比 + 家数，名称才不会被挤成「健..」 */}
          <span className="num flex shrink-0 items-baseline gap-2 text-xs">
            <span className="inline-flex max-w-36 items-center gap-1 truncate text-muted-foreground max-md:hidden">
              <BrandIcon merchant={item.top1Name} categoryId={item.categoryId} size="xs" decorative />
              <span className="truncate">{item.top1Name}</span>
            </span>
            <span className="font-medium text-foreground">{percent(item.top1Share, 0)}</span>
            <span className="text-2xs text-muted-foreground">{item.distinctMerchants} 家</span>
          </span>
        </div>

        {/* 100% 三段构成条 */}
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
          {p1 > 0 && (
            <span
              className="h-full border-r border-card last:border-r-0"
              style={{ width: `${p1}%`, backgroundColor: catTokens.color }}
            />
          )}
          {p23 > 0.4 && (
            <span
              className="h-full border-r border-card last:border-r-0"
              style={{ width: `${p23}%`, backgroundColor: "var(--series-2)" }}
            />
          )}
          {pTail > 0.4 && (
            <span
              className="h-full"
              style={{ width: `${pTail}%`, backgroundColor: "var(--series-3)" }}
            />
          )}
        </div>

        <div className="num flex items-center justify-between gap-2 text-2xs text-muted-foreground">
          <span className="truncate">
            {item.topMerchants
              .slice(0, 3)
              .map((m) => `${m.merchant} ${percent(m.share, 0)}`)
              .join(" · ")}
          </span>
          <span className="shrink-0">共 {moneyLabel(item.totalMinor, currency)}</span>
        </div>
      </button>
    </li>
  );
}
