import { RowPrint } from "@/components/yunshu/RowPrint";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Coins,
  Landmark,
  PieChart,
  Plus,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  X,
} from "@/lib/ink-icons";
import { type LucideIcon } from "lucide-react";
import {
  BalanceSheet,
  Investments,
  type AssetValuation,
  type BalanceSheetScreen,
  type InvestmentPortfolioView,
} from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { money, percent } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { LoadError } from "@/components/yunshu/EmptyState";
import type { YunshuIconTone } from "@/components/yunshu/YunshuIcon";
import { SpatialCard } from "@/components/yunshu/spatial";
import { ASSET_CLASS_LABEL, UnifiedAccountWizard } from "@/components/yunshu/balance";
import {
  HoldingCertificateDeck,
  buildHoldingCertificates,
} from "@/components/yunshu/investment/HoldingCertificateDeck";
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

const INVESTMENTS_DECK_PREF_KEY = "yunshu:investments-deck-expanded";

function readInvestmentsDeckPref(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(INVESTMENTS_DECK_PREF_KEY);
    if (raw === "0") return false;
    if (raw === "1") return true;
  } catch {
    // ignore storage restriction
  }
  return true;
}

export interface HoldingIconMeta {
  readonly kind: "deposit" | "fixed_income" | "equity" | "mixed" | "other";
  readonly icon: LucideIcon;
  readonly tone: YunshuIconTone;
}

const DEPOSIT_NAME_RE = /定期|存款|存单|国债/i;

/** 按持仓大类与品种特征映射到可辨识图标。 */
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

export default function InvestmentsPage() {
  const { info, version } = useWorkspace();
  const { masked } = usePrivacy();
  const q = useGo<BalanceSheetScreen>(() => BalanceSheet.snapshot(), [version]);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [instrumentDialogOpen, setInstrumentDialogOpen] = useState(false);
  const [checkinAsset, setCheckinAsset] = useState<AssetValuation | null>(null);
  const [deckExpanded, setDeckExpanded] = useState<boolean>(() => readInvestmentsDeckPref());
  const [tradeTarget, setTradeTarget] = useState<{
    instrumentId: string;
    name: string;
    symbol: string;
    currency: string;
  } | null>(null);
  const [portfolioView, setPortfolioView] = useState<InvestmentPortfolioView | null>(null);
  const [refreshingQuotes, setRefreshingQuotes] = useState(false);
  const [filterClass, setFilterClass] = useState<string>("all");
  const [banner, setBanner] = useState<string | null>(null);

  const toggleDeckExpanded = (next: boolean) => {
    setDeckExpanded(next);
    try {
      window.localStorage.setItem(INVESTMENTS_DECK_PREF_KEY, next ? "1" : "0");
    } catch {
      // ignore storage errors
    }
  };

  const loadPortfolio = async () => {
    try {
      const res = await Investments.portfolio(info?.as_of?.slice(0, 10) ?? "");
      if (res && Array.isArray(res.positions)) {
        setPortfolioView(res);
      }
    } catch {
      // 预览/回退时保留 BalanceSheet 证券持仓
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

  const certificateItems = useMemo(
    () => buildHoldingCertificates(holdings, portfolioView?.positions),
    [holdings, portfolioView?.positions],
  );

  const summary = useMemo(() => {
    let totalValue = 0;
    let totalCost = 0;
    let knownCostCount = 0;
    let staleCount = 0;
    const byClass = new Map<string, number>();

    for (const h of holdings) {
      if (h.valuation_status === "stale") staleCount++;
      if (h.market_value_minor != null) {
        totalValue += h.market_value_minor;
        byClass.set(h.asset_class, (byClass.get(h.asset_class) ?? 0) + h.market_value_minor);
      }
      if (h.cost_minor != null) {
        totalCost += h.cost_minor;
        knownCostCount++;
      }
    }
    const unrealized = knownCostCount > 0 ? totalValue - totalCost : null;
    const returnRatio =
      unrealized != null && totalCost > 0 ? unrealized / totalCost : null;
    const alloc = [...byClass.entries()]
      .map(([cls, minor]) => ({
        cls,
        label: ASSET_CLASS_LABEL[cls] ?? cls,
        minor,
        ratio: totalValue > 0 ? minor / totalValue : 0,
      }))
      .sort((a, b) => b.minor - a.minor);

    return {
      totalValue: holdings.length > 0 ? totalValue : null,
      totalCost: knownCostCount > 0 ? totalCost : null,
      unrealized,
      returnRatio,
      staleCount,
      alloc,
    };
  }, [holdings]);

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
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-positive/30 bg-positive-bg px-4 py-2.5 text-xs font-medium text-positive"
        >
          <span>{banner}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setBanner(null)}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-positive/80 transition-colors hover:bg-positive/10 hover:text-positive focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* V4 主角器物：竖幅债券式持仓凭证叠（默认展开置顶，支持收起为单行摘要条） */}
      {deckExpanded ? (
        <div className="flex w-full flex-col gap-2">
          {certificateItems.length === 0 && (
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-foreground">持仓凭证叠</span>
                <span className="num text-2xs text-muted-foreground">暂无持仓凭证</span>
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid="investments-deck-toggle"
                aria-expanded={true}
                onClick={() => toggleDeckExpanded(false)}
                className="text-muted-foreground hover:text-foreground"
              >
                收起凭证
                <ChevronUp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </div>
          )}
          <HoldingCertificateDeck
            items={certificateItems}
            onCheckin={(asset) => setCheckinAsset(asset)}
            onRecordTrade={(target) => setTradeTarget(target)}
            onAddHolding={() => setWizardOpen(true)}
            onCreateInstrument={() => setInstrumentDialogOpen(true)}
            headerActions={
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid="investments-deck-toggle"
                aria-expanded={true}
                onClick={() => toggleDeckExpanded(false)}
                className="text-muted-foreground hover:text-foreground"
              >
                收起凭证
                <ChevronUp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              </Button>
            }
          />
        </div>
      ) : (
        <div
          data-testid="investments-deck-collapsed-bar"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-hairline bg-card px-4 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-foreground">持仓凭证叠</span>
            <span className="num text-muted-foreground">
              {certificateItems.length > 0 ? `${certificateItems.length} 份凭证已收起` : "暂无持仓凭证"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setWizardOpen(true)}
            >
              <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              添加持仓
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="investments-deck-toggle"
              aria-expanded={false}
              onClick={() => toggleDeckExpanded(true)}
              className="text-muted-foreground hover:text-foreground"
            >
              展开凭证
              <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      {/* Hero 总持仓与盈亏驾驶舱 */}
      <div className="grid gap-4 lg:grid-cols-12" data-bento-grid="true">
        <SpatialCard variant="hero" padding="hero" className="flex flex-col justify-between gap-5 lg:col-span-8">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">投资组合总市值（折合 CNY）</span>
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="num text-3xl leading-none font-semibold tracking-tight text-foreground">
                  {summary.totalValue != null ? (masked ? PRIVACY_MASK_TEXT : money(summary.totalValue, "CNY")) : "—"}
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
                    {masked
                      ? PRIVACY_MASK_TEXT
                      : `${summary.unrealized >= 0 ? "+" : ""}${money(summary.unrealized, "CNY")}`}
                    {summary.returnRatio != null && ` (${percent(summary.returnRatio, 1)})`}
                  </span>
                )}
              </div>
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
                    await loadPortfolio();
                    q.reload();
                    const updated = res?.quotes?.length ?? 0;
                    const failed = res?.failures?.length ?? 0;
                    setBanner(
                      `已按需刷新行情：更新 ${updated} 项${failed > 0 ? `，${failed} 项保持原快照` : ""}`,
                    );
                  } catch (err) {
                    setBanner(err instanceof Error ? err.message : "刷新行情失败，已保留原估值快照");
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

          <div className="grid grid-cols-1 gap-3 border-t border-border-hairline pt-4 min-[380px]:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-xs text-muted-foreground">累计投入成本</span>
              <span className="num truncate text-base font-semibold text-foreground">
                {summary.totalCost != null ? (masked ? PRIVACY_MASK_TEXT : money(summary.totalCost, "CNY")) : "待录入"}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-xs text-muted-foreground">持仓标的数</span>
              <span className="num truncate text-base font-semibold text-foreground">
                {holdings.length} 项
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-xs text-muted-foreground">估值新鲜度</span>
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
              <div className="ys-progress-track flex h-3 w-full overflow-hidden rounded-full bg-muted">
                {summary.alloc.map((b) => (
                  <div
                    key={b.cls}
                    style={{ width: `${Math.max(4, Math.round(b.ratio * 100))}%` }}
                    className={cn("ys-progress-fill h-full transition-all", ALLOC_BAR_COLORS[b.cls] ?? "bg-primary")}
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
                      {percent(b.ratio, 1)} · {masked ? PRIVACY_MASK_TEXT : money(b.minor, "CNY")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </SpatialCard>
      </div>

      {/* 持仓明细（空态已由首屏竖幅幽灵凭证叠统一承接） */}
      {holdings.length > 0 && (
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
                  aria-pressed={filterClass === tab.key}
                  onClick={() => setFilterClass(tab.key)}
                  className={cn(
                    "h-8 cursor-pointer rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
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

          <div className="divide-y divide-border-hairline">
            {filtered.map((h) => {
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
                  className="flex flex-wrap items-center justify-between gap-3 py-3.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {h.name}
                        </span>
                        <Badge variant="outline" className="h-5 px-1.5 text-2xs">
                          {ASSET_CLASS_LABEL[h.asset_class] ?? h.asset_class}
                        </Badge>
                        {h.currency && h.currency !== "CNY" && (
                          <Badge variant="outline" className="h-5 px-1.5 font-mono text-2xs">
                            {h.currency}
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {h.liquidity || "T+1"}
                        {h.valuation_at ? ` · 盘点于 ${h.valuation_at.slice(0, 10)}` : ""}
                        {h.valuation_status === "stale" ? " · 估值待更新" : ""}
                      </p>
                    </div>
                    <RowPrint merchant={h.name} icon={iconMeta.icon} />
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="text-right">
                      <MoneyCell
                        minor={h.market_value_minor}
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
                          {masked
                            ? PRIVACY_MASK_TEXT
                            : `${pnl >= 0 ? "+" : ""}${money(pnl, "CNY")}`}
                          {pnlRatio != null ? ` (${percent(pnlRatio, 1)})` : ""}
                        </span>
                      ) : (
                        <span className="block text-xs text-muted-foreground">成本未录入</span>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setCheckinAsset(h)}
                    >
                      更新净值
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </SpatialCard>
      )}

      {portfolioView && portfolioView.positions.length > 0 && (
        <SpatialCard variant="default" padding="default" className="flex flex-col gap-3" data-testid="investments-v22-positions">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <TrendingUp className="size-4 text-primary" aria-hidden="true" />
              按交易记录计算持仓（份额 × 均价 × 浮盈亏）
            </h2>
            <span className="num text-xs text-muted-foreground">
              累计分红{" "}
              {masked
                ? PRIVACY_MASK_TEXT
                : money(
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
                    <Badge variant="outline" className="h-5 px-1.5 font-mono text-2xs">
                      {pos.symbol}
                    </Badge>
                    <Badge variant="outline" className="h-5 px-1.5 text-2xs">
                      {pos.market}
                    </Badge>
                  </div>
                  <p className="num text-xs text-muted-foreground">
                    持有 {masked ? PRIVACY_MASK_TEXT : pos.shares} 份 · 成本均价{" "}
                    {pos.avg_cost_minor != null ? (masked ? PRIVACY_MASK_TEXT : money(pos.avg_cost_minor, pos.currency)) : "—"}
                    {pos.latest_price_minor != null
                      ? ` · 现价 ${masked ? PRIVACY_MASK_TEXT : money(pos.latest_price_minor, pos.currency)}`
                      : ""}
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
                        {masked ? PRIVACY_MASK_TEXT : money(pos.unrealized_pnl_minor, pos.currency, { sign: true })}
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
          setBanner(msg);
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
            setBanner(msg);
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
          setBanner(msg);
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
            setBanner("净值快照已更新");
            q.reload();
          }}
        />
      )}
    </div>
  );
}
