import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Coins,
  Landmark,
  PieChart,
  Plus,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";
import {
  BalanceSheet,
  Investments,
  type AssetValuation,
  type BalanceSheetScreen,
  type InvestmentPortfolioView,
} from "@/mygo";
import { invalidateQueryCache, useGo, useWorkspace } from "@/lib/go";
import { money, percent } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { LoadError } from "@/components/yunshu/EmptyState";
import { YunshuIcon, type YunshuIconTone } from "@/components/yunshu/YunshuIcon";
import {
  SpatialCard,
  SpatialEmptyState,
} from "@/components/yunshu/spatial";
import {
  ASSET_CLASS_LABEL,
  UnifiedAccountWizard,
} from "@/components/yunshu/balance";
import { InvestmentTradeDialog } from "@/components/yunshu/investment/InvestmentTradeDialog";
import { InstrumentCreateDialog } from "@/components/yunshu/investment/InstrumentCreateDialog";
import { ValuationCheckinSheet } from "@/components/yunshu/ValuationCheckinSheet";
import { cn } from "@/lib/utils";

const ALLOC_BAR_COLORS: Record<string, string> = {
  equity: "bg-chart-1",
  fixed_income: "bg-chart-2",
  mixed: "bg-chart-3",
  cash: "bg-chart-5",
  locked: "bg-chart-4",
};

export interface HoldingIconMeta {
  readonly kind: "deposit" | "fixed_income" | "equity" | "mixed" | "other";
  readonly icon: LucideIcon;
  readonly tone: YunshuIconTone;
}

const DEPOSIT_NAME_RE = /定期|存款|存单|国债/i;

/** 按持仓大类与品种特征映射到可辨识的 Soft Duotone Squircle 图标，告别同质化建筑图标。 */
export function resolveHoldingIconMeta(
  holding: Pick<AssetValuation, "asset_class" | "name">,
): HoldingIconMeta {
  if (DEPOSIT_NAME_RE.test(holding.name ?? "")) {
    return { kind: "deposit", icon: Landmark, tone: "info" };
  }
  switch (holding.asset_class) {
    case "fixed_income":
      return { kind: "fixed_income", icon: ShieldCheck, tone: "positive" };
    case "equity":
      return { kind: "equity", icon: TrendingUp, tone: "accent" };
    case "mixed":
      return { kind: "mixed", icon: PieChart, tone: "warning" };
    default:
      return { kind: "other", icon: Coins, tone: "neutral" };
  }
}

/**
 * 独立「投资与持仓」旗舰页（#/investments）
 * - M1：基于现有 BalanceSheet 证券/权益/固收/混合资产提供完整的组合净值、成本、浮盈亏、资产配置条与快速盘点入口；
 * - M3：无缝接入 Schema v22 `Investments.portfolio()`、`recordTrade()`、`refreshQuotes()`（按需手动拉行情）。
 */
export default function InvestmentsPage() {
  const { info, version } = useWorkspace();
  const q = useGo<BalanceSheetScreen>(() => BalanceSheet.snapshot(), [version]);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [instrumentDialogOpen, setInstrumentDialogOpen] = useState(false);
  const [checkinAsset, setCheckinAsset] = useState<AssetValuation | null>(null);
  const [tradeTarget, setTradeTarget] = useState<{
    instrumentId: string;
    name: string;
    symbol: string;
    currency: string;
  } | null>(null);
  const [portfolioView, setPortfolioView] = useState<InvestmentPortfolioView | null>(null);
  const [portfolioError, setPortfolioError] = useState<string | null>(null);
  const [refreshingQuotes, setRefreshingQuotes] = useState(false);
  const [filterClass, setFilterClass] = useState<string>("all");
  const [banner, setBanner] = useState<{ tone: "positive" | "negative"; text: string } | null>(null);

  const loadPortfolio = async () => {
    setPortfolioError(null);
    try {
      const res = await Investments.portfolio(info?.as_of?.slice(0, 10) ?? "");
      if (res && Array.isArray(res.positions)) {
        setPortfolioView(res);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/not bound|was not recorded|404/i.test(msg)) {
        setPortfolioError(msg || "实时交易持仓读取失败");
      }
    }
  };

  useEffect(() => {
    void loadPortfolio();
  }, [version, info?.as_of]);

  useEffect(() => {
    const onOpen = () => setInstrumentDialogOpen(true);
    window.addEventListener("yunshu:open-create-investment", onOpen);
    return () => window.removeEventListener("yunshu:open-create-investment", onOpen);
  }, []);

  const holdings = useMemo(() => {
    const all = q.data?.assets ?? [];
    return all.filter(
      (a) =>
        a.asset_type === "security" ||
        a.asset_class === "equity" ||
        a.asset_class === "fixed_income" ||
        a.asset_class === "mixed",
    );
  }, [q.data?.assets]);

  const filtered = useMemo(() => {
    if (filterClass === "all") return holdings;
    return holdings.filter((a) => a.asset_class === filterClass);
  }, [holdings, filterClass]);

  const v22Positions = portfolioView?.positions ?? [];
  const holdingAssetIds = useMemo(
    () => new Set(holdings.map((h) => h.asset_id)),
    [holdings],
  );
  const unlinkedV22Positions = useMemo(
    () => v22Positions.filter((pos) => !pos.linked_asset_id || !holdingAssetIds.has(pos.linked_asset_id)),
    [v22Positions, holdingAssetIds],
  );
  const totalHoldingsCount = holdings.length + unlinkedV22Positions.length;

  const summary = useMemo(() => {
    let staleCount = portfolioView?.stale_count ?? 0;
    const byCurrency = new Map<
      string,
      { value: number; cost: number; knownCostCount: number; count: number }
    >();
    const byClassCny = new Map<string, number>();

    const addBucket = (
      rawCurrency: string | undefined,
      valueMinor: number | null | undefined,
      costMinor: number | null | undefined,
    ) => {
      const cur = (rawCurrency || "CNY").trim().toUpperCase() || "CNY";
      const prev = byCurrency.get(cur) ?? { value: 0, cost: 0, knownCostCount: 0, count: 0 };
      prev.count += 1;
      if (valueMinor != null) prev.value += valueMinor;
      if (costMinor != null) {
        prev.cost += costMinor;
        prev.knownCostCount += 1;
      }
      byCurrency.set(cur, prev);
      return cur;
    };

    for (const h of holdings) {
      if (h.valuation_status === "stale") staleCount++;
      const cur = addBucket(h.currency, h.market_value_minor, h.cost_minor);
      if (h.market_value_minor != null && cur === "CNY") {
        byClassCny.set(h.asset_class, (byClassCny.get(h.asset_class) ?? 0) + h.market_value_minor);
      }
    }

    for (const pos of unlinkedV22Positions) {
      const costMinor = pos.total_cost_minor > 0 ? pos.total_cost_minor : null;
      const cur = addBucket(pos.currency, pos.market_value_minor, costMinor);
      const cls = pos.asset_class || "equity";
      if (pos.market_value_minor != null && cur === "CNY") {
        byClassCny.set(cls, (byClassCny.get(cls) ?? 0) + pos.market_value_minor);
      }
    }

    const currencyEntries = [...byCurrency.entries()].sort((a, b) => {
      if (a[0] === "CNY") return -1;
      if (b[0] === "CNY") return 1;
      return b[1].value - a[1].value;
    });
    const primaryCurrency = currencyEntries[0]?.[0] ?? "CNY";
    const primary = currencyEntries[0]?.[1] ?? null;
    const secondaryCurrencies = currencyEntries.slice(1);

    const totalValue = primary && primary.count > 0 ? primary.value : null;
    const totalCost = primary && primary.knownCostCount > 0 ? primary.cost : null;
    const unrealized =
      totalValue != null && totalCost != null ? totalValue - totalCost : null;
    const returnRatio =
      unrealized != null && totalCost != null && totalCost > 0
        ? unrealized / totalCost
        : null;

    const allocCurrency = primaryCurrency;
    const allocSource = new Map<string, number>();
    if (allocCurrency === "CNY") {
      for (const [cls, v] of byClassCny.entries()) allocSource.set(cls, v);
    } else {
      for (const h of holdings) {
        if ((h.currency || "CNY").toUpperCase() === allocCurrency && h.market_value_minor != null) {
          allocSource.set(h.asset_class, (allocSource.get(h.asset_class) ?? 0) + h.market_value_minor);
        }
      }
      for (const pos of unlinkedV22Positions) {
        if ((pos.currency || "CNY").toUpperCase() === allocCurrency && pos.market_value_minor != null) {
          const cls = pos.asset_class || "equity";
          allocSource.set(cls, (allocSource.get(cls) ?? 0) + pos.market_value_minor);
        }
      }
    }
    const allocBase = [...allocSource.values()].reduce((s, v) => s + v, 0);
    const alloc = [...allocSource.entries()]
      .map(([cls, minor]) => ({
        cls,
        label: ASSET_CLASS_LABEL[cls] ?? cls,
        minor,
        ratio: allocBase > 0 ? minor / allocBase : 0,
      }))
      .sort((a, b) => b.minor - a.minor);

    return {
      primaryCurrency,
      secondaryCurrencies,
      totalValue,
      totalCost,
      unrealized,
      returnRatio,
      staleCount,
      alloc,
      allocCurrency,
    };
  }, [holdings, unlinkedV22Positions, portfolioView?.stale_count]);

  if (q.loading) {
    return (
      <div className="flex flex-col gap-5">
        <Skeleton className="h-44 w-full rounded-[20px]" />
        <Skeleton className="h-72 w-full rounded-2xl" />
      </div>
    );
  }
  if (q.error) {
    return <LoadError error={q.error} onRetry={q.reload} />;
  }

  return (
    <div className="flex flex-col gap-5" data-testid="investments-page">
      {banner && (
        <div
          role={banner.tone === "negative" ? "alert" : "status"}
          className={cn(
            "flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs font-medium",
            banner.tone === "negative"
              ? "border-negative/35 bg-negative-bg text-negative"
              : "border-positive/30 bg-positive-bg text-positive",
          )}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="cursor-pointer text-xs underline underline-offset-2"
          >
            关闭
          </button>
        </div>
      )}

      {portfolioError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning-bg px-4 py-2.5 text-xs text-warning"
        >
          <span>实时交易持仓读取失败：{portfolioError}</span>
          <Button type="button" size="xs" variant="outline" onClick={() => void loadPortfolio()}>
            重试
          </Button>
        </div>
      )}

      {/* Hero 总持仓与盈亏驾驶舱 */}
      <div className="grid gap-4 lg:grid-cols-12" data-bento-grid="true">
        <SpatialCard variant="hero" padding="hero" className="flex flex-col justify-between gap-5 lg:col-span-8">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                {summary.secondaryCurrencies.length > 0
                  ? `投资组合总市值（主币种 ${summary.primaryCurrency} · 多币种分列）`
                  : `投资组合总市值（${summary.primaryCurrency}）`}
              </span>
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="num text-3xl leading-none font-semibold tracking-tight text-foreground">
                  {summary.totalValue != null ? money(summary.totalValue, summary.primaryCurrency) : "—"}
                </span>
                {summary.unrealized != null && (
                  <span
                    className={cn(
                      "num inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold",
                      summary.unrealized >= 0
                        ? "bg-positive-bg text-positive"
                        : "bg-negative-bg text-negative",
                    )}
                  >
                    {summary.unrealized >= 0 ? (
                      <ArrowUpRight className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ArrowDownRight className="size-3.5" aria-hidden="true" />
                    )}
                    {summary.unrealized >= 0 ? "+" : ""}
                    {money(summary.unrealized, summary.primaryCurrency)}
                    {summary.returnRatio != null && ` (${percent(summary.returnRatio, 1)})`}
                  </span>
                )}
              </div>
              {summary.secondaryCurrencies.length > 0 && (
                <p className="num mt-1 text-xs text-muted-foreground">
                  其他外币持仓：
                  {summary.secondaryCurrencies
                    .map(([cur, bucket]) => `${cur} ${money(bucket.value, cur)}`)
                    .join(" · ")}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={refreshingQuotes}
                data-testid="investments-refresh-quotes-btn"
                onClick={async () => {
                  setRefreshingQuotes(true);
                  try {
                    const res = await Investments.refreshQuotes([]);
                    invalidateQueryCache();
                    await loadPortfolio();
                    q.reload();
                    const updated = res?.quotes?.length ?? 0;
                    const failed = res?.failures?.length ?? 0;
                    setBanner({
                      tone: failed > 0 && updated === 0 ? "negative" : "positive",
                      text: `已按需刷新行情：更新 ${updated} 项${failed > 0 ? `，${failed} 项保持原快照` : ""}`,
                    });
                  } catch (err) {
                    setBanner({
                      tone: "negative",
                      text: err instanceof Error ? err.message : "刷新行情失败，已保留原估值快照",
                    });
                  } finally {
                    setRefreshingQuotes(false);
                  }
                }}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {refreshingQuotes ? "刷新中…" : "手动刷新行情"}
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 border-t border-border-hairline pt-3.5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-xs text-muted-foreground">投入成本</span>
              <span className="num truncate text-base font-semibold text-foreground">
                {summary.totalCost != null ? money(summary.totalCost, summary.primaryCurrency) : "待录入"}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-xs text-muted-foreground">持仓标的</span>
              <span className="num truncate text-base font-semibold text-foreground">
                {totalHoldingsCount} 项
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-xs text-muted-foreground">估值状态</span>
              <span className={cn("num truncate text-base font-semibold", summary.staleCount > 0 ? "text-warning" : "text-positive")}>
                {summary.staleCount > 0 ? `${summary.staleCount} 项待盘点` : "全部最新"}
              </span>
            </div>
          </div>
        </SpatialCard>

        {/* 资产配置分布 */}
        <SpatialCard variant="default" padding="hero" className="flex flex-col justify-between gap-4 lg:col-span-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <PieChart className="size-4 text-primary" aria-hidden="true" />
              资产配置结构
            </h2>
            <span className="text-xs text-muted-foreground">按市值占比</span>
          </div>

          {summary.alloc.length === 0 ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              添加股票、ETF、基金或固收理财后，这里会自动展示你的大类配置分布与偏离状态。
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
                {summary.alloc.map((b) => (
                  <div
                    key={b.cls}
                    style={{ width: `${Math.max(4, Math.round(b.ratio * 100))}%` }}
                    className={cn("h-full transition-all", ALLOC_BAR_COLORS[b.cls] ?? "bg-primary")}
                    title={`${b.label} ${percent(b.ratio, 1)}`}
                  />
                ))}
              </div>
              <ul className="flex flex-col gap-2">
                {summary.alloc.map((b) => (
                  <li key={b.cls} className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 text-foreground">
                      <span className={cn("size-2.5 rounded-full", ALLOC_BAR_COLORS[b.cls] ?? "bg-primary")} />
                      {b.label}
                    </span>
                    <span className="num font-medium text-muted-foreground">
                      {percent(b.ratio, 1)} · {money(b.minor, summary.allocCurrency)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </SpatialCard>
      </div>

      {/* 持仓列表或温润空态 */}
      {totalHoldingsCount === 0 ? (
        <SpatialEmptyState
          icon={TrendingUp}
          title="开始记录你的投资持仓"
          description="支持 A 股、ETF、公募基金、美港股与固收理财，成本与未实现盈亏清晰可见，行情完全由你手动触发刷新。"
          actions={
            <Button type="button" onClick={() => setWizardOpen(true)}>
              <Plus className="size-4" aria-hidden="true" />
              添加第一项持仓
            </Button>
          }
        />
      ) : holdings.length > 0 ? (
        <SpatialCard variant="default" padding="default" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <Coins className="size-4 text-primary" aria-hidden="true" />
              持仓明细
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { key: "all", label: "全部" },
                { key: "equity", label: "权益" },
                { key: "fixed_income", label: "固收" },
                { key: "mixed", label: "混合" },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilterClass(tab.key)}
                  className={cn(
                    "h-8 cursor-pointer rounded-lg px-2.5 text-xs font-medium transition-colors",
                    filterClass === tab.key
                      ? "bg-primary/12 text-primary"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border px-4 py-6 text-xs text-muted-foreground">
              <span>当前分类下暂无持仓标的。</span>
              <Button type="button" size="xs" variant="outline" onClick={() => setFilterClass("all")}>
                查看全部持仓
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-border-hairline">
              {filtered.map((h) => {
                const rowCurrency = h.currency || "CNY";
                const pnl =
                  h.market_value_minor != null && h.cost_minor != null
                    ? h.market_value_minor - h.cost_minor
                    : null;
                const pnlRatio =
                  pnl != null && h.cost_minor && h.cost_minor > 0 ? pnl / h.cost_minor : null;

                const iconMeta = resolveHoldingIconMeta(h);

                return (
                  <div
                    key={h.asset_id}
                    className="flex flex-col gap-2.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                  >
                    <div className="flex min-w-0 items-center justify-between gap-3 sm:flex-1">
                      <div className="flex min-w-0 items-center gap-3">
                        <span data-holding-icon={iconMeta.kind} className="shrink-0">
                          <YunshuIcon
                            icon={iconMeta.icon}
                            tone={iconMeta.tone}
                            size="lg"
                            decorative
                          />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-semibold text-foreground">
                              {h.name}
                            </span>
                            <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[11px]">
                              {ASSET_CLASS_LABEL[h.asset_class] ?? h.asset_class}
                            </Badge>
                            {rowCurrency !== "CNY" && (
                              <Badge variant="outline" className="h-5 shrink-0 px-1.5 font-mono text-[11px]">
                                {rowCurrency}
                              </Badge>
                            )}
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            {h.liquidity || "T+1"}
                            {h.valuation_at ? ` · ${h.valuation_at.slice(5, 10)} 盘点` : ""}
                            {h.valuation_status === "stale" ? " · 待更新" : ""}
                          </p>
                        </div>
                      </div>

                      <div className="shrink-0 text-right sm:hidden">
                        <MoneyCell
                          minor={h.market_value_minor}
                          currency={rowCurrency}
                          whole={false}
                          className="block text-sm font-semibold text-foreground"
                        />
                        {pnl != null ? (
                          <span
                            className={cn(
                              "num block text-xs font-medium",
                              pnl >= 0 ? "text-positive" : "text-negative",
                            )}
                          >
                            {pnl >= 0 ? "+" : ""}
                            {money(pnl, rowCurrency)}
                          </span>
                        ) : (
                          <span className="block text-[11px] text-muted-foreground">未录成本</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-4">
                      <div className="hidden text-right sm:block">
                        <MoneyCell
                          minor={h.market_value_minor}
                          currency={rowCurrency}
                          whole={false}
                          className="block text-sm font-semibold text-foreground"
                        />
                        {pnl != null ? (
                          <span
                            className={cn(
                              "num block text-xs font-medium",
                              pnl >= 0 ? "text-positive" : "text-negative",
                            )}
                          >
                            {pnl >= 0 ? "+" : ""}
                            {money(pnl, rowCurrency)}
                            {pnlRatio != null ? ` (${percent(pnlRatio, 1)})` : ""}
                          </span>
                        ) : (
                          <span className="block text-xs text-muted-foreground">未录成本</span>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="max-sm:h-8 max-sm:px-3 max-sm:text-xs"
                        onClick={() => setCheckinAsset(h)}
                      >
                        更新净值
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SpatialCard>
      ) : null}

      {portfolioView && portfolioView.positions.length > 0 && (
        <SpatialCard variant="default" padding="default" className="flex flex-col gap-3" data-testid="investments-v22-positions">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <TrendingUp className="size-4 text-primary" aria-hidden="true" />
              交易驱动实时持仓（份额 × 均价 × 浮盈亏）
            </h2>
            <span className="num text-xs text-muted-foreground">
              累计分红{" "}
              {money(
                portfolioView.positions
                  .filter((p) => p.currency === "CNY")
                  .reduce((sum, p) => sum + (p.dividend_total_minor ?? 0), 0),
                "CNY",
              )}
            </span>
          </div>
          <div className="divide-y divide-border-hairline">
            {portfolioView.positions.map((pos) => (
              <div key={pos.instrument_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-foreground">{pos.name}</span>
                    <Badge variant="outline" className="h-5 px-1.5 font-mono text-[11px]">
                      {pos.symbol}
                    </Badge>
                    <Badge variant="outline" className="h-5 px-1.5 text-[11px]">
                      {pos.market}
                    </Badge>
                  </div>
                  <p className="num text-xs text-muted-foreground">
                    持有 {pos.shares} 份 · 成本均价 {pos.avg_cost_minor != null ? money(pos.avg_cost_minor, pos.currency) : "—"}
                    {pos.latest_price_minor != null ? ` · 现价 ${money(pos.latest_price_minor, pos.currency)}` : ""}
                    {pos.quote_as_of ? ` · ${pos.quote_as_of.slice(0, 10)}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <MoneyCell minor={pos.market_value_minor} currency={pos.currency} className="block text-sm font-semibold" />
                    {pos.unrealized_pnl_minor != null && (
                      <span
                        className={cn(
                          "num block text-xs font-medium",
                          pos.unrealized_pnl_minor >= 0 ? "text-positive" : "text-negative",
                        )}
                      >
                        {money(pos.unrealized_pnl_minor, pos.currency, { sign: true })}
                        {pos.unrealized_pnl_ratio != null ? ` (${percent(pos.unrealized_pnl_ratio, 1)})` : ""}
                      </span>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setTradeTarget({
                        instrumentId: pos.instrument_id,
                        name: pos.name,
                        symbol: pos.symbol,
                        currency: pos.currency,
                      })
                    }
                  >
                    记交易
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </SpatialCard>
      )}

      <InstrumentCreateDialog
        open={instrumentDialogOpen}
        onClose={() => setInstrumentDialogOpen(false)}
        onSuccess={(msg) => {
          setInstrumentDialogOpen(false);
          setBanner({ tone: "positive", text: msg });
          invalidateQueryCache();
          void loadPortfolio();
          q.reload();
        }}
      />

      {tradeTarget && (
        <InvestmentTradeDialog
          open
          instrumentId={tradeTarget.instrumentId}
          instrumentName={tradeTarget.name}
          symbol={tradeTarget.symbol}
          currency={tradeTarget.currency}
          asOfDate={info?.as_of?.slice(0, 10)}
          onClose={() => setTradeTarget(null)}
          onSuccess={(msg) => {
            setTradeTarget(null);
            setBanner({ tone: "positive", text: msg });
            invalidateQueryCache();
            void loadPortfolio();
            q.reload();
          }}
        />
      )}

      <UnifiedAccountWizard
        open={wizardOpen}
        dataset={info?.dataset}
        asOfDate={info?.as_of?.slice(0, 10)}
        initialKind="investment_physical"
        onClose={() => setWizardOpen(false)}
        onSuccess={(msg) => {
          setBanner({ tone: "positive", text: msg });
          invalidateQueryCache();
          q.reload();
        }}
      />

      {checkinAsset && (
        <ValuationCheckinSheet
          open
          assets={holdings}
          initialAssetId={checkinAsset.asset_id}
          asOfDate={q.data?.meta.as_of.slice(0, 10) ?? new Date().toISOString().slice(0, 10)}
          dataset={info?.dataset}
          onClose={() => setCheckinAsset(null)}
          onUpdated={() => {
            setCheckinAsset(null);
            setBanner({ tone: "positive", text: "净值快照已更新" });
            invalidateQueryCache();
            q.reload();
          }}
        />
      )}
    </div>
  );
}
