import { StationeryPrint } from "../StationeryPrint";
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, Plus, TrendingUp, ArrowDownRight, RotateCw } from "@/lib/ink-icons";
import { ScrollText } from "lucide-react";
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
import { holdingValue } from "./HoldingsTable";
import {
  FlipCard,
  GhostDeck,
  ObjectDeck,
  ObjectSurface,
  createScrubChannel,
} from "@/components/yunshu/objects";

const DECK_STORAGE_KEY = "yunshu:investments-deck-expanded";

/** 只有主动展开过凭证的用户才在下次进入时直接看到卡面。 */
export function useHoldingCertificatePreference() {
  const [expanded, setExpanded] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(DECK_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  function toggle(next: boolean) {
    setExpanded(next);
    try {
      window.localStorage.setItem(DECK_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // 存储受限时仍可在本页切换。
    }
  }
  return [expanded, toggle] as const;
}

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

    // 凭证按原币展示。快照的 market_value_minor / cost_minor 已折算为人民币。
    const currency = h.currency || pos?.currency || "CNY";
    const foreign = currency !== "CNY";
    const marketValueMinor = foreign
      ? h.original_value_minor ?? pos?.market_value_minor ?? null
      : holdingValue(h) ?? pos?.market_value_minor ?? null;
    const costMinor = (foreign ? h.original_cost_minor : h.cost_minor) ?? pos?.total_cost_minor ?? null;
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
      currency,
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

  // 只使用与明细表相同的人民币快照作为占比分母，交易标的可能尚未关联资产。
  const totalValue = holdings.reduce((sum, asset) => sum + (holdingValue(asset) ?? 0), 0);

  return raw.map((item, idx) => {
    const value = item.assetRef && holdingValue(item.assetRef);
    return {
      ...item,
      serialNo: `NO. ${String(idx + 1).padStart(2, "0")}`,
      weightRatio: totalValue > 0 && value != null ? value / totalValue : null,
    };
  });
}

function HoldingCertificateFace({
  item,
  center,
  flipped,
  trades,
  loadingTrades,
}: {
  item: HoldingCertificateItem;
  center: boolean;
  flipped: boolean;
  trades: readonly InvestmentTradeRow[] | undefined;
  loadingTrades: boolean;
}) {
  const { masked } = usePrivacy();
  const classLabel = ASSET_CLASS_LABEL[item.assetClass] ?? item.assetClass;
  const pnl = item.unrealizedPnlMinor;
  const pnlRatio = item.unrealizedPnlRatio;
  const isGain = pnl != null && pnl > 0;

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
                  pnl === 0 ? "bg-muted text-muted-foreground" : isGain ? "bg-positive-bg text-positive" : "bg-negative-bg text-negative",
                )}
              >
                {pnl === 0 ? "持平" : isGain ? (
                  <ArrowUpRight className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <ArrowDownRight className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                )}
                {pnl !== 0 && formatCurrencyAmount(pnl, item.currency, { sign: true })}
                {pnl !== 0 && pnlRatio != null ? ` (${percent(pnlRatio, 1)})` : ""}
              </span>
            ) : item.marketValueMinor == null ? (
              <span className="text-2xs text-muted-foreground">市值待更新</span>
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
                  : "暂无估值日期"}
            </span>
          </span>
        </span>
      </span>
    </ObjectSurface>
  );

  const backFace = (
    <ObjectSurface
      material="porcelain"
      data-testid={center ? "holding-cert-back" : undefined}
      className="flex size-full flex-col justify-between gap-2 p-3.5 text-left"
    >
      <span className="flex items-center justify-between gap-2 border-b border-border pb-1.5">
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          <ScrollText className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate">{item.name}</span>
        </span>
        <span className="num shrink-0 font-mono text-2xs text-muted-foreground">
          {item.serialNo}
        </span>
      </span>

      <span className="grid gap-1 text-2xs">
        <span className="flex items-baseline justify-between gap-2">
          <span className="shrink-0 text-muted-foreground">累计投入成本</span>
          <span className="num font-medium text-foreground">
            {masked ? PRIVACY_MASK_TEXT : item.costMinor != null ? formatCurrencyAmount(item.costMinor, item.currency) : "未录入"}
          </span>
        </span>
        {item.shares && (
          <span className="flex items-baseline justify-between gap-2">
            <span className="shrink-0 text-muted-foreground">持有份额 / 均价</span>
            <span className="num text-foreground">
              {masked ? PRIVACY_MASK_TEXT : item.shares + " 份 · " + formatCurrencyAmount(item.avgCostMinor, item.currency)}
            </span>
          </span>
        )}
        {item.dividendTotalMinor != null && item.dividendTotalMinor > 0 && (
          <span className="flex items-baseline justify-between gap-2">
            <span className="shrink-0 text-muted-foreground">累计分红</span>
            <span className="num font-medium text-positive">
              {masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(item.dividendTotalMinor, item.currency)}
            </span>
          </span>
        )}
        <span className="flex items-baseline justify-between gap-2">
          <span className="shrink-0 text-muted-foreground">估值来源</span>
          <span className="truncate text-foreground">
            {item.valuationSource
              ? VALUATION_SOURCE_LABEL[item.valuationSource] ?? item.valuationSource
              : "估值快照"}
          </span>
        </span>
      </span>

      {/* 近期交易流水（最多 3 条） */}
      <span className="flex flex-1 flex-col gap-1 border-t border-border pt-1.5 text-2xs">
        <span className="font-medium text-muted-foreground">近期交易记录</span>
        {loadingTrades ? (
          <span className="text-muted-foreground">正在读取交易流水…</span>
        ) : trades && trades.length > 0 ? (
          trades.slice(0, 3).map((tr) => (
            <span key={tr.trade_id} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-foreground">
                <span className="num mr-1 font-mono text-muted-foreground">{mmdd(tr.trade_date)}</span>
                {formatTradeTypeLabel(tr.trade_type)}
              </span>
              <span className="num shrink-0 font-mono text-foreground">
                {masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(tr.amount_minor, tr.currency)}
              </span>
            </span>
          ))
        ) : (
          <span className="text-muted-foreground">
            {item.instrumentId
              ? "暂无交易记录，可点下方「记交易」补录"
              : "手动盘点持仓 · 暂无逐笔成交记录"}
          </span>
        )}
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

  useEffect(() => {
    const instId = current?.instrumentId;
    if (!flipped || !instId) return;
    if (tradesByInstrument?.has(instId) || loadedTrades[instId]) return;
    let alive = true;
    setLoadingId(instId);
    Investments.listTrades(instId, 5)
      .then((rows) => {
        if (!alive) return;
        setLoadedTrades((prev) => ({ ...prev, [instId]: rows ?? [] }));
      })
      .catch(() => {
        if (!alive) return;
        setLoadedTrades((prev) => ({ ...prev, [instId]: [] }));
      })
      .finally(() => {
        if (alive) setLoadingId((prev) => (prev === instId ? null : prev));
      });
    return () => {
      alive = false;
    };
  }, [flipped, current?.instrumentId, tradesByInstrument, loadedTrades]);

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
          <h3 className="text-sm font-semibold text-foreground">持仓凭证</h3>
          <span className="num text-2xs text-muted-foreground">
            第 {clampedSelected + 1} / {items.length} 份
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onAddHolding && (
            <Button type="button" size="sm" variant="ghost" onClick={onAddHolding}>
              手动登记资产
            </Button>
          )}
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
          return (
            <HoldingCertificateFace
              item={item}
              center={center}
              flipped={flipped}
              trades={trades}
              loadingTrades={Boolean(center && flipped && instId && loadingId === instId)}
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
