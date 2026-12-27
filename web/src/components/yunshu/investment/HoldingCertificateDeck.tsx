import { StationeryPrint } from "../StationeryPrint";
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowDownRight, ArrowUpRight, CalendarClock, ChartPie, Clock, Coins, FileCheck2, History, Layers,
  PiggyBank, Plus, ReceiptText, RotateCw, Scale, ScrollText, TrendingUp, TriangleAlert,
} from "@/lib/ink-icons";
import {
  Investments,
  type AssetValuation,
  type InvestmentTradeRow,
  type PortfolioPosition,
} from "@/mygo";
import { mmdd, percent } from "@/lib/format";
import { formatCurrencyAmount } from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { ASSET_CLASS_LABEL, VALUATION_SOURCE_LABEL } from "@/components/yunshu/balance";
import {
  FlipCard,
  GhostDeck,
  ObjectDeck,
  ObjectSurface,
  createScrubChannel,
} from "@/components/yunshu/objects";

export interface HoldingCertificateItem {
  id: string;
  serialNo: string;
  name: string;
  assetClass: string;
  currency: string;
  marketValueMinor: number | null;
  costMinor: number | null;
  unrealizedPnlMinor: number | null;
  unrealizedPnlRatio: number | null;
  weightRatio: number | null;
  valuationAt: string | null;
  valuationStatus: string | null;
  valuationSource: string | null;
  liquidity: string | null;
  instrumentId: string | null;
  symbol: string | null;
  market: string | null;
  shares: string | null;
  avgCostMinor: number | null;
  latestPriceMinor: number | null;
  dividendTotalMinor: number | null;
  assetRef: AssetValuation | null;
}

export function formatTradeTypeLabel(tradeType: string): string {
  switch (tradeType.toLowerCase()) {
    case "buy":
      return "买入";
    case "sell":
      return "卖出";
    case "dividend":
      return "分红";
    case "split":
      return "拆股";
    case "fee":
      return "费用";
    default:
      return tradeType || "交易";
  }
}

export function buildHoldingCertificates(
  holdings: readonly AssetValuation[],
  positions?: readonly PortfolioPosition[] | null,
): HoldingCertificateItem[] {
  const posByAssetId = new Map<string, PortfolioPosition>();
  const usedPosIds = new Set<string>();

  for (const pos of positions ?? []) {
    if (pos.linked_asset_id) {
      posByAssetId.set(pos.linked_asset_id, pos);
    }
  }

  const raw: Omit<HoldingCertificateItem, "serialNo" | "weightRatio">[] = [];

  for (const h of holdings) {
    const pos = posByAssetId.get(h.asset_id) ?? null;
    if (pos) usedPosIds.add(pos.instrument_id);

    const marketValueMinor = h.market_value_minor ?? pos?.market_value_minor ?? null;
    const costMinor = h.cost_minor ?? (pos ? pos.total_cost_minor : null);
    const unrealizedPnlMinor =
      pos?.unrealized_pnl_minor ??
      (marketValueMinor != null && costMinor != null ? marketValueMinor - costMinor : null);
    const unrealizedPnlRatio =
      pos?.unrealized_pnl_ratio ??
      (unrealizedPnlMinor != null && costMinor != null && costMinor > 0
        ? unrealizedPnlMinor / costMinor
        : null);

    raw.push({
      id: h.asset_id,
      name: h.name,
      assetClass: h.asset_class || pos?.asset_class || "equity",
      currency: h.currency || pos?.currency || "CNY",
      marketValueMinor,
      costMinor,
      unrealizedPnlMinor,
      unrealizedPnlRatio,
      valuationAt: h.valuation_at ?? pos?.quote_as_of ?? null,
      valuationStatus: h.valuation_status ?? null,
      valuationSource: h.valuation_source ?? null,
      liquidity: h.liquidity ?? null,
      instrumentId: pos?.instrument_id ?? null,
      symbol: pos?.symbol ?? null,
      market: pos?.market ?? null,
      shares: pos?.shares ?? null,
      avgCostMinor: pos?.avg_cost_minor ?? null,
      latestPriceMinor: pos?.latest_price_minor ?? null,
      dividendTotalMinor: pos?.dividend_total_minor ?? null,
      assetRef: h,
    });
  }

  for (const pos of positions ?? []) {
    if (usedPosIds.has(pos.instrument_id)) continue;
    raw.push({
      id: `inst:${pos.instrument_id}`,
      name: pos.name,
      assetClass: pos.asset_class || "equity",
      currency: pos.currency || "CNY",
      marketValueMinor: pos.market_value_minor,
      costMinor: pos.total_cost_minor,
      unrealizedPnlMinor: pos.unrealized_pnl_minor,
      unrealizedPnlRatio: pos.unrealized_pnl_ratio,
      valuationAt: pos.quote_as_of,
      valuationStatus: null,
      valuationSource: "market_quote",
      liquidity: null,
      instrumentId: pos.instrument_id,
      symbol: pos.symbol,
      market: pos.market,
      shares: pos.shares,
      avgCostMinor: pos.avg_cost_minor,
      latestPriceMinor: pos.latest_price_minor,
      dividendTotalMinor: pos.dividend_total_minor,
      assetRef: null,
    });
  }

  // 严格按市值降序排列（空值排末，同值按名称稳定排序）
  raw.sort((a, b) => {
    const av = a.marketValueMinor ?? -Infinity;
    const bv = b.marketValueMinor ?? -Infinity;
    if (av !== bv) return bv - av;
    return a.name.localeCompare(b.name, "zh-CN");
  });

  const totalValue = raw.reduce(
    (sum, item) => sum + (item.marketValueMinor != null && item.marketValueMinor > 0 ? item.marketValueMinor : 0),
    0,
  );

  return raw.map((item, idx) => ({
    ...item,
    serialNo: `NO. ${String(idx + 1).padStart(2, "0")}`,
    weightRatio:
      totalValue > 0 && item.marketValueMinor != null && item.marketValueMinor > 0
        ? item.marketValueMinor / totalValue
        : null,
  }));
}

export type CertificateTradesViewState =
  | "loading"
  | "error"
  | "trades"
  | "manual_only"
  | "empty_instrument";

/** Strictly separates trade-load failure from manual holdings and empty instrument logs. */
export function resolveCertificateTradesState(args: {
  instrumentId: string | null;
  loading: boolean;
  error: boolean;
  trades: readonly InvestmentTradeRow[] | undefined;
}): CertificateTradesViewState {
  if (args.loading) return "loading";
  if (args.error) return "error";
  if (args.trades && args.trades.length > 0) return "trades";
  if (!args.instrumentId) return "manual_only";
  return "empty_instrument";
}

function CertificateLabel({ icon: Icon, children }: { icon: typeof Scale; children: ReactNode }) {
  return <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
    <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
    {children}
  </span>;
}

function HoldingCertificateFace({
  item,
  center,
  flipped,
  trades,
  loadingTrades,
  tradesError,
  onRetryTrades,
}: {
  item: HoldingCertificateItem;
  center: boolean;
  flipped: boolean;
  trades: readonly InvestmentTradeRow[] | undefined;
  loadingTrades: boolean;
  tradesError: boolean;
  onRetryTrades?: () => void;
}) {
  const { masked } = usePrivacy();
  const classLabel = ASSET_CLASS_LABEL[item.assetClass] ?? item.assetClass;
  const pnl = item.unrealizedPnlMinor;
  const pnlRatio = item.unrealizedPnlRatio;
  const isGain = pnl != null && pnl >= 0;

  const frontFace = (
    <ObjectSurface
      material="paper"
      data-testid={center ? "holding-cert-front" : undefined}
      className="flex size-full flex-col p-2 text-left"
    >
      <span className="ys-double-frame relative z-1 size-full rounded-xl">
        <span className="ys-double-frame-inner ys-certificate-print relative flex size-full flex-col justify-between gap-2.5 rounded-lg p-3">
          {/* 顶行：拉丝黄铜凭证铭牌号 + 资产类别 */}
          <span className="flex items-center justify-between gap-2 border-b border-border pb-2">
            <ObjectSurface
              material="brass"
              data-testid={center ? "holding-cert-brass-badge" : undefined}
              className="num inline-flex items-center rounded-sm px-2 py-0.5 font-mono text-2xs font-semibold tracking-wider"
            >
              {item.serialNo}
            </ObjectSurface>
            <span className="truncate text-2xs font-medium text-muted-foreground">
              {classLabel}
            </span>
          </span>

          <StationeryPrint className="ys-certificate-mark" subject="sapling" />

          {/* 中部：标的名称、代码与当前市值 */}
          <span className="flex flex-col gap-1.5">
            <span className="line-clamp-2 text-sm leading-snug font-semibold text-foreground">
              {item.name}
            </span>
            {(item.symbol || item.currency !== "CNY") && (
              <span className="num font-mono text-2xs text-muted-foreground">
                {[item.symbol, item.market, item.currency !== "CNY" ? item.currency : null]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
            <span className="pt-1">
              <MoneyCell
                minor={item.marketValueMinor}
                currency={item.currency}
                className="block text-2xl leading-none font-semibold tracking-tight text-foreground"
              />
            </span>
            {masked ? <span className="text-2xs text-muted-foreground">盈亏 {PRIVACY_MASK_TEXT}</span> : pnl != null ? (
              <span
                className={cn(
                  "num inline-flex w-fit items-center gap-0.5 rounded-full px-2 py-0.5 text-2xs font-semibold",
                  isGain ? "bg-positive-bg text-positive" : "bg-negative-bg text-negative",
                )}
              >
                {isGain ? (
                  <ArrowUpRight className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <ArrowDownRight className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                )}
                {formatCurrencyAmount(pnl, item.currency, { sign: true })}
                {pnlRatio != null ? ` (${percent(pnlRatio, 1)})` : ""}
              </span>
            ) : (
              <span className="text-2xs text-muted-foreground">投入成本待录入</span>
            )}
          </span>

          {/* 底部：占比与盘点新鲜度 */}
          <span className="flex items-center justify-between gap-2 border-t border-border pt-2 text-2xs text-muted-foreground">
            <span className="num">
              {!masked && item.weightRatio != null ? `占比 ${percent(item.weightRatio, 1)}` : item.liquidity || "持仓"}
            </span>
            <span
              className={cn(
                "num shrink-0",
                item.valuationStatus === "stale" && "font-medium text-warning",
              )}
            >
              {item.valuationStatus === "stale"
                ? "估值待更新"
                : item.valuationAt
                  ? `盘点 ${mmdd(item.valuationAt.slice(0, 10))}`
                  : "最新快照"}
            </span>
          </span>
        </span>
      </span>
    </ObjectSurface>
  );

  const weightPct = item.weightRatio != null ? Math.min(100, Math.max(0, item.weightRatio * 100)) : null;
  const source = item.valuationSource === "manual" ? "manual_checkin"
    : item.valuationSource === "market_quote" ? "market" : item.valuationSource;
  const checkInStamp =
    item.valuationStatus === "stale"
      ? "估值待更新"
      : item.valuationAt
        ? `${mmdd(item.valuationAt.slice(0, 10))} 盘点`
        : "最新快照";

  const weightFooter = <>
    {/* 完整幼苗浅印置于中段安全留白内，不裁叶、不穿压下方占比标尺 */}
    <span className="flex min-h-0 flex-1 items-center justify-center py-0.5">
      <StationeryPrint
        className="pointer-events-none h-full max-h-16 w-auto max-w-full opacity-[0.22]"
        subject="sapling"
      />
    </span>

    <span className="flex flex-col gap-1 border-t border-border/60 pt-1.5">
      <span className="flex items-center justify-between gap-2">
        <CertificateLabel icon={ChartPie}>组合市值占比</CertificateLabel>
        <span className="num font-mono font-semibold text-foreground">
          {masked
            ? PRIVACY_MASK_TEXT
            : item.weightRatio != null
              ? percent(item.weightRatio, 1)
              : "—"}
        </span>
      </span>
      <span
        aria-hidden="true"
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <span
          className="block h-full rounded-full bg-[var(--ledger-green)]"
          style={{ width: masked || weightPct == null ? "0%" : `${weightPct}%` }}
        />
      </span>
    </span>
  </>;

  const backFace = (
    <ObjectSurface
      material="porcelain"
      data-back-kind="certificate"
      data-testid={center ? "holding-cert-back" : undefined}
      className="flex size-full flex-col p-2 text-left"
    >
      <span className="ys-double-frame relative z-1 size-full rounded-xl">
        <span className="ys-double-frame-inner relative flex size-full flex-col gap-1.5 rounded-lg">
          {/* 顶行：沿用正面拉丝黄铜铭牌号 + 凭证存根标题 */}
          <span className="flex items-center justify-between gap-2 border-b border-dashed border-border pb-1">
            <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
              <ScrollText className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">{item.name}</span>
            </span>
            <ObjectSurface
              material="brass"
              data-testid={center ? "holding-cert-back-brass-badge" : undefined}
              className="num inline-flex shrink-0 items-center rounded-sm px-1.5 py-0.5 font-mono text-2xs font-semibold tracking-wider"
            >
              {item.serialNo}
            </ObjectSurface>
          </span>

          {/* 中上区：成本与估值来源存根栏 */}
          <span className="grid gap-0.5 text-2xs leading-4">
            <span className="flex items-center justify-between gap-2 border-b border-border/50 pb-0.5">
              <CertificateLabel icon={Coins}>投入成本</CertificateLabel>
              <span className="num font-medium text-foreground">
                {masked
                  ? PRIVACY_MASK_TEXT
                  : item.costMinor != null
                    ? formatCurrencyAmount(item.costMinor, item.currency)
                    : "成本待录入"}
              </span>
            </span>
            {item.shares && (
              <span className="flex flex-wrap items-center justify-between gap-x-1 border-b border-border/50 pb-0.5">
                <CertificateLabel icon={Layers}>持有份额 / 均价</CertificateLabel>
                <span className="num ml-auto text-foreground">
                  {masked
                    ? PRIVACY_MASK_TEXT
                    : `${item.shares} 份 · ${formatCurrencyAmount(item.avgCostMinor, item.currency)}`}
                </span>
              </span>
            )}
            {item.dividendTotalMinor != null && item.dividendTotalMinor > 0 && (
              <span className="flex items-center justify-between gap-2 border-b border-border/50 pb-0.5">
                <CertificateLabel icon={PiggyBank}>累计分红</CertificateLabel>
                <span className="num font-medium text-[var(--ledger-green)]">
                  {masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(item.dividendTotalMinor, item.currency)}
                </span>
              </span>
            )}
            <span className="flex items-center justify-between gap-2">
              <CertificateLabel icon={Scale}>估值来源</CertificateLabel>
              <span className="truncate font-medium text-foreground">
                {source ? VALUATION_SOURCE_LABEL[source] ?? source : "估值快照"}
              </span>
            </span>
          </span>

          {/* 下半区：四态严格分离（加载中 / 读取失败可重试 / 3 列成交存根 / 手动或空流水存根 + 完整幼苗水印） */}
          {(() => {
            const tradesView = resolveCertificateTradesState({
              instrumentId: item.instrumentId,
              loading: loadingTrades,
              error: tradesError,
              trades,
            });
            if (tradesView === "loading") {
              return (
                <span className="flex flex-1 flex-col justify-center rounded-md border border-dashed border-border/75 px-2.5 py-2 text-2xs text-muted-foreground">
                  <CertificateLabel icon={Clock}>正在读取交易流水…</CertificateLabel>
                </span>
              );
            }
            if (tradesView === "error") {
              return (
                <span
                  data-testid={center ? "holding-cert-trades-error" : undefined}
                  className="flex flex-1 flex-col justify-between gap-2 rounded-md border border-dashed border-negative/40 bg-negative-bg/35 p-2.5 text-2xs"
                >
                  <span className="flex items-center justify-between gap-2">
                    <CertificateLabel icon={TriangleAlert}>成交记录读取失败</CertificateLabel>
                    <span className="num font-mono text-muted-foreground">{checkInStamp}</span>
                  </span>
                  <span className="leading-snug text-muted-foreground">持仓估值仍以最新快照为准。</span>
                  {onRetryTrades && (
                    <button
                      type="button"
                      data-testid={center ? "holding-cert-trades-retry-btn" : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRetryTrades();
                      }}
                      className="inline-flex h-7 w-fit cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2.5 text-2xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      重试读取
                    </button>
                  )}
                </span>
              );
            }
            if (tradesView === "trades" && trades) {
              return (
                <span
                  data-testid={center ? "holding-cert-trade-stub" : undefined}
                  className="flex min-h-0 flex-1 flex-col gap-1 border-t border-dashed border-border pt-2 text-2xs"
                >
                  <span className="flex items-center justify-between text-muted-foreground">
                    <CertificateLabel icon={History}>近期成交存根</CertificateLabel>
                    <span className="num font-mono">{checkInStamp}</span>
                  </span>
                  <span className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 pt-0.5">
                    {trades.slice(0, 3).map((tr) => (
                      <span key={tr.trade_id} className="contents">
                        <CertificateLabel icon={CalendarClock}>
                          <span className="num font-mono">{mmdd(tr.trade_date)}</span>
                        </CertificateLabel>
                        <span className="font-medium text-foreground">{formatTradeTypeLabel(tr.trade_type)}</span>
                        <span className="num text-right font-mono font-medium text-foreground">
                          {masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(tr.amount_minor, tr.currency)}
                        </span>
                      </span>
                    ))}
                  </span>
                  {weightFooter}
                </span>
              );
            }
            return (
              <span
                data-testid={center ? "holding-cert-snapshot-stub" : undefined}
                className="flex min-h-0 flex-1 flex-col gap-1 rounded-md border border-dashed border-border/80 bg-background/45 p-2 text-2xs"
              >
                <span className="flex items-center justify-between gap-2">
                  <span
                    className={cn(
                      "num inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-2xs font-medium text-foreground",
                      item.valuationStatus === "stale"
                        ? "border-warning/45"
                        : "border-primary/35",
                    )}
                  >
                    <FileCheck2 className="size-3.5" strokeWidth={1.75} aria-hidden />
                    {checkInStamp}
                  </span>
                  <span className="text-muted-foreground">{item.liquidity || classLabel}</span>
                </span>

                <span className="flex items-center gap-1 leading-snug text-muted-foreground">
                  <ReceiptText className="size-3.5" strokeWidth={1.75} aria-hidden />
                  {tradesView === "empty_instrument"
                    ? "暂无逐笔成交 · 可点下方「记交易」补录"
                    : "手动盘点持仓 · 无独立交易流水"}
                </span>

                {weightFooter}
              </span>
            );
          })()}
        </span>
      </span>
    </ObjectSurface>
  );

  return (
    <FlipCard
      flipped={center && flipped}
      className="size-full [&>.ys-flip-rotor]:size-full"
      front={frontFace}
      back={backFace}
      testId={center ? "holding-cert-flip" : undefined}
    />
  );
}

export interface HoldingCertificateDeckProps {
  items: readonly HoldingCertificateItem[];
  tradesByInstrument?: ReadonlyMap<string, readonly InvestmentTradeRow[]>;
  tradesErrorByInstrument?: ReadonlySet<string>;
  onRetryTrades?: (instrumentId: string) => void;
  onCheckin?: (asset: AssetValuation) => void;
  onRecordTrade?: (target: {
    instrumentId: string;
    name: string;
    symbol: string;
    currency: string;
  }) => void;
  onAddHolding?: () => void;
  onCreateInstrument?: () => void;
  headerActions?: ReactNode;
  initialFlipped?: boolean;
  className?: string;
  testId?: string;
}

/**
 * UI-SYSTEM-V4 投资主角器物：「竖幅 · 债券式持仓凭证叠」。
 * - 按市值降序排布；宣纸双线框 + 拉丝黄铜凭证铭牌 + `FlipCard` 瓷面成本与交易流水背面。
 * - 空态呈献竖幅幽灵凭证叠 `GhostDeck`。
 */
export function HoldingCertificateDeck({
  items,
  tradesByInstrument,
  tradesErrorByInstrument,
  onRetryTrades,
  onCheckin,
  onRecordTrade,
  onAddHolding,
  onCreateInstrument,
  headerActions,
  initialFlipped = false,
  className,
  testId = "holding-certificate-deck",
}: HoldingCertificateDeckProps) {
  const [selected, setSelected] = useState(0);
  const [flipped, setFlipped] = useState(initialFlipped);
  const [loadedTrades, setLoadedTrades] = useState<Record<string, InvestmentTradeRow[]>>({});
  const [tradesErrorById, setTradesErrorById] = useState<Record<string, boolean>>({});
  const [retryNonceById, setRetryNonceById] = useState<Record<string, number>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const clampedSelected = items.length > 0 ? Math.min(selected, items.length - 1) : 0;
  const channel = useMemo(() => createScrubChannel(items.map((_, idx) => idx)), [items]);

  useEffect(() => {
    if (selected !== clampedSelected) setSelected(clampedSelected);
  }, [selected, clampedSelected]);

  useLayoutEffect(() => {
    channel.index(clampedSelected, true);
    return () => channel.stop();
  }, [channel, clampedSelected]);

  useEffect(() => {
    setFlipped(initialFlipped);
  }, [clampedSelected, initialFlipped]);

  const current = items[clampedSelected] ?? null;
  const currentRetryNonce = current?.instrumentId ? retryNonceById[current.instrumentId] ?? 0 : 0;

  useEffect(() => {
    const instId = current?.instrumentId;
    if (!flipped || !instId) return;
    if (tradesByInstrument?.has(instId) || loadedTrades[instId]) return;
    let alive = true;
    setLoadingId(instId);
    setTradesErrorById((prev) => (prev[instId] ? { ...prev, [instId]: false } : prev));
    Investments.listTrades(instId, 5)
      .then((rows) => {
        if (!alive) return;
        setLoadedTrades((prev) => ({ ...prev, [instId]: rows ?? [] }));
        setTradesErrorById((prev) => (prev[instId] ? { ...prev, [instId]: false } : prev));
      })
      .catch(() => {
        if (!alive) return;
        // Never cache failure as empty trades [] so re-flipping or clicking retry re-fetches honestly.
        setTradesErrorById((prev) => ({ ...prev, [instId]: true }));
      })
      .finally(() => {
        if (alive) setLoadingId((prev) => (prev === instId ? null : prev));
      });
    return () => {
      alive = false;
    };
  }, [flipped, current?.instrumentId, tradesByInstrument, loadedTrades, currentRetryNonce]);

  const handleRetryTrades = (instId: string) => {
    onRetryTrades?.(instId);
    setTradesErrorById((prev) => ({ ...prev, [instId]: false }));
    setRetryNonceById((prev) => ({ ...prev, [instId]: (prev[instId] ?? 0) + 1 }));
  };

  if (items.length === 0) {
    return (
      <GhostDeck
        shape="portrait"
        icon={TrendingUp}
        objectLabel="持仓凭证"
        title="开始记录你的投资持仓"
        description="支持 A 股、ETF、公募基金、美港股与固收理财，行情仅在手动刷新时更新。"
        actions={
          <>
            {onAddHolding && (
              <Button type="button" size="sm" onClick={onAddHolding}>
                <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                添加第一项持仓
              </Button>
            )}
            {onCreateInstrument && (
              <Button type="button" size="sm" variant="outline" onClick={onCreateInstrument}>
                新建交易标的
              </Button>
            )}
          </>
        }
        className={className}
        testId="holding-cert-ghost"
      />
    );
  }

  return (
    <section
      aria-label="持仓凭证叠"
      data-testid={testId}
      className={cn("flex w-full min-w-0 flex-col gap-3", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2">
          <ScrollText className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">持仓凭证叠</h2>
          <span className="num text-2xs text-muted-foreground">
            按市值排序 · 第 {clampedSelected + 1} / {items.length} 份
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onCreateInstrument && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="holding-cert-create-instrument-btn"
              onClick={onCreateInstrument}
            >
              <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              新建标的
            </Button>
          )}
          {headerActions}
        </div>
      </div>

      <ObjectDeck
        items={items}
        getKey={(item) => item.id}
        selected={clampedSelected}
        channel={channel}
        onCommit={setSelected}
        shape="portrait"
        onOpen={() => setFlipped((prev) => !prev)}
        centerLabel={(item) => `${item.name} 持仓凭证，点按翻转查看成本与交易记录`}
        testIds={{
          deck: "holding-cert-object-deck",
          center: "holding-cert-center-card",
          prev: "holding-cert-prev-btn",
          next: "holding-cert-next-btn",
        }}
        navLabels={{ prev: "上一份持仓凭证", next: "下一份持仓凭证" }}
        mobileScrollId="holding-certificate-deck"
        renderFace={(item, { center }) => {
          const instId = item.instrumentId;
          const trades = instId
            ? tradesByInstrument?.get(instId) ?? loadedTrades[instId]
            : undefined;
          const hasError = Boolean(
            instId &&
              !trades &&
              (tradesErrorByInstrument?.has(instId) || tradesErrorById[instId]),
          );
          return (
            <HoldingCertificateFace
              item={item}
              center={center}
              flipped={flipped}
              trades={trades}
              loadingTrades={Boolean(center && flipped && instId && loadingId === instId)}
              tradesError={hasError}
              onRetryTrades={instId ? () => handleRetryTrades(instId) : undefined}
            />
          );
        }}
      />

      {current && (
        <div className="flex flex-wrap items-center justify-center gap-2 px-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-pressed={flipped}
            data-testid="holding-cert-flip-btn"
            onClick={() => setFlipped((prev) => !prev)}
            className="max-md:min-h-9"
          >
            <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {flipped ? "翻回凭证正面" : "翻面看交易与成本"}
          </Button>
          {current.assetRef && onCheckin && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="holding-cert-checkin-btn"
              onClick={() => onCheckin(current.assetRef!)}
              className="max-md:min-h-9"
            >
              更新净值
            </Button>
          )}
          {current.instrumentId && onRecordTrade && (
            <Button
              type="button"
              size="xs"
              data-testid="holding-cert-trade-btn"
              onClick={() =>
                onRecordTrade({
                  instrumentId: current.instrumentId!,
                  name: current.name,
                  symbol: current.symbol || current.name,
                  currency: current.currency,
                })
              }
              className="max-md:min-h-9"
            >
              记交易
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
