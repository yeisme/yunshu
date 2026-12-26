import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Coins,
  PieChart,
  RefreshCw,
  TrendingUp,
  X,
} from "@/lib/ink-icons";
import {
  BalanceSheet,
  Investments,
  type AssetValuation,
  type BalanceSheetScreen,
  type InvestmentPortfolioView,
} from "@/mygo";
import { invalidateQueryCache, useGo, useWorkspace } from "@/lib/go";
import { money, moneyLabel, percent } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { LoadError } from "@/components/yunshu/EmptyState";
import { SpatialCard, SpatialSegmentedControl } from "@/components/yunshu/spatial";
import { AssetFormDialog, UnifiedAccountWizard } from "@/components/yunshu/balance";
import { ASSET_CLASS_LABEL } from "@/components/yunshu/balance/balance-service";
import {
  HoldingCertificateDeck,
  buildHoldingCertificates,
  useHoldingCertificatePreference,
} from "@/components/yunshu/investment/HoldingCertificateDeck";
import { HoldingsTable, summarizeHoldings } from "@/components/yunshu/investment/HoldingsTable";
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

export { resolveHoldingIconMeta, type HoldingIconMeta } from "@/components/yunshu/investment/HoldingsTable";

/**
 * 按当前持仓实际类别生成筛选项：
 * - 首项固定为「全部」；
 * - 已估值类别严格沿用配置图例的市值降序（如固收在前、权益在后）；
 * - 未估值或暂无法折算的类别追加其后保持可选；
 * - 无持仓的类别不生成空筛选项。
 */
export function buildHoldingFilterOptions(
  holdings: readonly Pick<AssetValuation, "asset_class">[],
  alloc: readonly { cls: string; label: string }[],
): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = [{ value: "all", label: "全部" }];
  const seen = new Set<string>();
  for (const bucket of alloc) {
    if (!seen.has(bucket.cls) && holdings.some((h) => h.asset_class === bucket.cls)) {
      seen.add(bucket.cls);
      options.push({ value: bucket.cls, label: bucket.label });
    }
  }
  for (const h of holdings) {
    if (!h.asset_class || seen.has(h.asset_class)) continue;
    seen.add(h.asset_class);
    options.push({ value: h.asset_class, label: ASSET_CLASS_LABEL[h.asset_class] ?? h.asset_class });
  }
  return options;
}

/** 若当前选中的类别在持仓刷新后已消失，自动回退为「全部」。 */
export function resolveActiveHoldingFilter(
  filterClass: string,
  options: readonly { value: string }[],
): string {
  return options.some((opt) => opt.value === filterClass) ? filterClass : "all";
}

export default function InvestmentsPage() {
  const { info, version } = useWorkspace();
  const { masked } = usePrivacy();
  const q = useGo<BalanceSheetScreen>(() => BalanceSheet.snapshot(), [version]);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [instrumentDialogOpen, setInstrumentDialogOpen] = useState(false);
  const [checkinAsset, setCheckinAsset] = useState<AssetValuation | null>(null);
  const [costAsset, setCostAsset] = useState<AssetValuation | null>(null);
  const [deckExpanded, toggleDeckExpanded] = useHoldingCertificatePreference();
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

  const summary = useMemo(() => summarizeHoldings(holdings), [holdings]);

  const filterOptions = useMemo(
    () => buildHoldingFilterOptions(holdings, summary.alloc),
    [holdings, summary.alloc],
  );
  const activeFilterClass = resolveActiveHoldingFilter(filterClass, filterOptions);

  useEffect(() => {
    if (filterClass !== activeFilterClass) {
      setFilterClass(activeFilterClass);
    }
  }, [filterClass, activeFilterClass]);

  const filtered = useMemo(() => {
    if (activeFilterClass === "all") return holdings;
    return holdings.filter((a) => a.asset_class === activeFilterClass);
  }, [holdings, activeFilterClass]);

  const certificateItems = useMemo(
    () => buildHoldingCertificates(holdings, portfolioView?.positions),
    [holdings, portfolioView?.positions],
  );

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

  const hasCertificates = certificateItems.length > 0;
  const showDeck = hasCertificates && deckExpanded;
  const unlinkedPositions = certificateItems.filter(item => !item.assetRef).length;
  const { totalValue, totalCost, costNote, missingValues, unrealized, staleCount } = summary;
  const alloc = summary.alloc.filter(bucket => bucket.ratio != null && bucket.ratio > 0);
  const DeckChevron = showDeck ? ChevronUp : ChevronDown;

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="investments-page">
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

      <SpatialCard padding="default" className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:items-start">
        <section aria-labelledby="portfolio-title" className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="portfolio-title" className="text-sm font-medium text-muted-foreground">
              {missingValues ? "已估值持仓市值" : "投资组合总市值"}（折合 CNY）
            </h2>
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
              {refreshingQuotes ? "刷新中…" : "刷新行情"}
            </Button>
          </div>
          <div className="num mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-3xl font-semibold tracking-tight" data-testid="investments-total-value">
              {totalValue == null ? "—" : masked ? PRIVACY_MASK_TEXT : moneyLabel(totalValue)}
            </span>
            {unrealized != null && !masked && (
              <span className={cn("text-sm font-medium", unrealized > 0 ? "text-positive" : unrealized < 0 ? "text-negative" : "text-muted-foreground")}>
                浮盈亏 {money(unrealized, "CNY", { sign: true })}
                {totalCost != null && totalCost > 0 && ` · ${percent(unrealized / totalCost, 1)}`}
              </span>
            )}
          </div>
          <div className="num mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{holdings.length} 项持仓</span>
            {unlinkedPositions > 0 && <span>另有 {unlinkedPositions} 项交易标的未关联资产，未计入市值</span>}
            {totalCost != null && <span>投入成本 {masked ? PRIVACY_MASK_TEXT : moneyLabel(totalCost)}</span>}
            {costNote && <span data-testid="investments-cost-note">{costNote}</span>}
            {missingValues > 0 && <span className="text-warning">{missingValues} 项待估值或折算，未计入</span>}
            {staleCount > 0 && <span className="text-warning">{staleCount} 项待盘点</span>}
          </div>
        </section>

        <section aria-labelledby="allocation-title" className="grid min-w-0 gap-3 border-border-hairline lg:border-l lg:pl-6 max-lg:border-t max-lg:pt-4">
          <h2 id="allocation-title" className="flex min-h-8 items-center gap-2 text-sm font-medium">
            <PieChart className="size-4 text-muted-foreground" aria-hidden="true" />
            资产配置结构
          </h2>
          {masked ? <p className="text-xs text-muted-foreground">已隐藏金额与占比</p>
            : totalValue != null && totalValue > 0 ? (
            <>
              {/* 分隔居中覆盖接缝，两侧各 1px，不占用按实际市值计算的段宽。 */}
              <div aria-hidden="true" data-testid="investments-allocation-bar" className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                {alloc.map(bucket => (
                  <div
                    key={bucket.cls}
                    style={{ width: `${(bucket.ratio ?? 0) * 100}%` }}
                    className={cn(
                      "relative before:absolute before:inset-y-0 before:-left-px before:w-0.5 before:bg-[var(--ledger-canvas)] first:before:hidden",
                      ALLOC_BAR_COLORS[bucket.cls] ?? "bg-primary",
                    )}
                  />
                ))}
              </div>
              <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
                {alloc.map(bucket => (
                  <li key={bucket.cls} className="num flex items-center gap-1.5">
                    <span className={cn("size-2 rounded-full", ALLOC_BAR_COLORS[bucket.cls] ?? "bg-primary")} />
                    {bucket.label} <strong className="font-semibold">{percent(bucket.ratio, 0)}</strong>
                    <span className="text-xs text-muted-foreground">{moneyLabel(bucket.minor)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : <p className="text-sm text-muted-foreground">暂无可计算占比的市值</p>}
        </section>
      </SpatialCard>

      <SpatialCard padding="compact" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Coins className="size-4 text-muted-foreground" aria-hidden="true" />
              持仓明细
            </h2>
            {hasCertificates && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="investments-deck-toggle"
                aria-expanded={showDeck}
                aria-controls={showDeck ? "investments-deck-section" : undefined}
                onClick={() => toggleDeckExpanded(!showDeck)}
                className="text-muted-foreground hover:text-foreground"
              >
                {showDeck ? "收起凭证" : "展开凭证"}
                <DeckChevron className="size-3.5" aria-hidden="true" />
              </Button>
            )}
          </div>
          {holdings.length > 0 && (
            <SpatialSegmentedControl
              options={filterOptions}
              ariaLabel="按持仓类别筛选"
              value={activeFilterClass}
              onChange={setFilterClass}
            />
          )}
        </div>

        {(showDeck || !hasCertificates) && (
          <div id="investments-deck-section" data-testid="investments-deck-section">
            <HoldingCertificateDeck
              items={certificateItems}
              onCheckin={setCheckinAsset}
              onRecordTrade={setTradeTarget}
              onAddHolding={() => setWizardOpen(true)}
              onCreateInstrument={!hasCertificates ? () => setInstrumentDialogOpen(true) : undefined}
            />
          </div>
        )}
        {holdings.length > 0 && (
          <HoldingsTable rows={filtered} totalValue={totalValue} partial={missingValues > 0}
            onCheckin={setCheckinAsset} onEnterCost={setCostAsset} />
        )}
      </SpatialCard>

      {portfolioView && portfolioView.positions.length > 0 && (
        <SpatialCard variant="default" padding="default" className="flex flex-col gap-3" data-testid="investments-v22-positions">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <TrendingUp className="size-4 text-primary" aria-hidden="true" />
              交易记录与持仓盈亏
            </h2>
            <span className="num text-xs text-muted-foreground">
              人民币标的累计分红{" "}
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
                          pos.unrealized_pnl_minor > 0 ? "text-positive" : pos.unrealized_pnl_minor < 0 ? "text-negative" : "text-muted-foreground",
                        )}
                      >
                        {masked ? PRIVACY_MASK_TEXT : money(pos.unrealized_pnl_minor, pos.currency, { sign: true })}
                        {!masked && pos.unrealized_pnl_ratio != null ? ` (${percent(pos.unrealized_pnl_ratio, 1)})` : ""}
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

      {costAsset && (
        <AssetFormDialog
          key={costAsset.asset_id}
          open
          mode="edit"
          initialFocus="cost"
          asset={costAsset}
          dataset={info?.dataset}
          asOfDate={q.data?.meta.as_of.slice(0, 10)}
          onClose={() => setCostAsset(null)}
          onSuccess={(message) => {
            setBanner(message);
            invalidateQueryCache();
            q.reload();
            void loadPortfolio();
          }}
        />
      )}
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
