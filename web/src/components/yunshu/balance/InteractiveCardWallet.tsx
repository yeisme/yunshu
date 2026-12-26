import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronUp, Landmark, TriangleAlert } from "@/lib/ink-icons";
import { Button } from "@/components/ui/button";
import { CardNetworkBadge } from "@/components/yunshu/CardNetworkBadge";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { AnimatedAmount } from "@/components/yunshu/motion";
import { accountTypeLabel } from "@/components/yunshu/account/account-service";
import { normalizeCardStyle, useEnamelSurface } from "@/lib/appearance-service";
import type { WalletCard, WalletForeignValue } from "@/lib/derive/wallet";
import { mmdd } from "@/lib/format";
import { formatCurrencyAmount } from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import type { AssetValuation, EntityAppearance, Liability } from "@/mygo";
import { VALUATION_SOURCE_LABEL } from "./balance-service";

export function WalletAmount({ minor, currency }: { minor: number | null; currency?: string }) {
  const { masked } = usePrivacy();
  return <span className="num" data-privacy-masked={(masked && minor !== null) || undefined}>
    {masked && minor !== null ? PRIVACY_MASK_TEXT : formatCurrencyAmount(minor, currency)}
  </span>;
}

function ForeignValue({ value }: { value: WalletForeignValue }) {
  return <span className="block text-xs">
    <WalletAmount minor={value.originalMinor} currency={value.currency} />
    {value.converted ? ` · 汇率快照 ${value.snapshotDate ? mmdd(value.snapshotDate) : "日期未知"}` : " · 不折算"}
  </span>;
}

function Statement({ row }: { row: Liability }) {
  return <span className="flex flex-wrap gap-x-2 text-xs">
    <span>本期账单 <WalletAmount minor={row.billed_minor} currency={row.currency} />{row.due_on && ` · ${mmdd(row.due_on)} 到期`}</span>
    <span>未出账 <WalletAmount minor={row.unbilled_known ? row.unbilled_minor : null} currency={row.currency} /></span>
  </span>;
}

function WalletFace({ card, appearance, index, active, afterActive, last, onClick }: {
  card: WalletCard; appearance?: EntityAppearance; index: number; active: boolean; afterActive: boolean; last: boolean; onClick: () => void;
}) {
  const { account } = card;
  const issuer = [account.institution, account.name].filter(Boolean).join(" ");
  const enamel = useEnamelSurface(normalizeCardStyle(appearance?.card_style), issuer);
  const { masked } = usePrivacy();
  const missingFx = card.missingFx || card.statements.some((row) => row.fx_missing);
  const note = !card.assets.length ? "未关联资产，暂无余额"
    : card.missingFx && card.balanceMinor !== null ? "部分资产缺汇率，未计入"
    : card.missingValuation ? "缺少估值的资产未计入" : null;
  return (
    <button type="button" {...enamel} style={{ ...enamel.style, "--i": index, height: active || last ? undefined : "var(--peek)" } as CSSProperties}
      className="ys-wallet-card ys-enamel ys-wallet-print text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      data-testid={`wallet-card-${account.account_id}`} data-active={active} data-after-active={afterActive}
      aria-expanded={active} aria-controls={active ? `wallet-detail-${account.account_id}` : undefined} onClick={onClick}>
      <span data-wallet-content="" className="flex min-h-(--wallet-min-height) flex-col justify-between">
        <span className="flex flex-col gap-2 px-4 py-2">
          <span className="flex min-w-0 items-center gap-2">
            <EntityAvatar appearance={appearance} fallbackQuery={issuer} fallbackIcon={Landmark} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{account.name}</span>
              <span className="ys-enamel-muted block truncate text-xs">{account.institution || accountTypeLabel(account.account_type)}</span>
            </span>
            <span className="ys-enamel-chip text-2xs">{account.currency}</span>
          </span>
          <span className="block">
            <AnimatedAmount split="ticket" minor={card.balanceMinor} className="font-semibold" />
            {card.foreignValues[0] && <ForeignValue value={card.foreignValues[0]} />}
            {note && <span className="ys-enamel-muted block text-xs">{note}</span>}
          </span>
          {(card.stale || missingFx) && <span className="ys-enamel-muted flex items-center gap-1 text-xs">
            <TriangleAlert aria-hidden="true" className="size-3 shrink-0" />
            {[card.stale && (card.staleDays === null ? "估值过期" : `估值过期 ${card.staleDays} 天`), missingFx && "缺汇率快照"].filter(Boolean).join(" · ")}
          </span>}
          {card.statements[0] && <Statement row={card.statements[0]} />}
        </span>
        <span className="flex items-center justify-between gap-2 px-4 pb-3">
          <span className="num font-mono text-xs">{masked ? PRIVACY_MASK_TEXT : account.last4 ? `•••• ${account.last4}` : "—"}</span>
          <CardNetworkBadge network={account.card_network} variant="card" />
        </span>
      </span>
    </button>
  );
}

export function resolveNextWalletCardId(
  cards: readonly WalletCard[],
  activeId: string | null,
  key: string,
): string | null | undefined {
  if (!cards.length) return undefined;
  const idx = cards.findIndex((card) => card.account.account_id === activeId);
  if (key === "Escape") return activeId ? null : undefined;
  if (key === "Home") return cards[0]!.account.account_id;
  if (key === "End") return cards[cards.length - 1]!.account.account_id;
  if (key === "ArrowDown") {
    const nextIdx = idx < 0 ? 0 : Math.min(cards.length - 1, idx + 1);
    return cards[nextIdx]!.account.account_id;
  }
  if (key === "ArrowUp") {
    const nextIdx = idx < 0 ? cards.length - 1 : Math.max(0, idx - 1);
    return cards[nextIdx]!.account.account_id;
  }
  return undefined;
}

export function InteractiveCardWallet({ cards, appearances, onViewAsset }: {
  cards: readonly WalletCard[];
  appearances: ReadonlyMap<string, EntityAppearance>;
  onViewAsset: (asset: AssetValuation) => void;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const stack = useRef<HTMLDivElement>(null);
  const activeIndex = cards.findIndex((card) => card.account.account_id === activeId);
  const active = cards[activeIndex];

  // Wrapped statements and enlarged text must fit the card before the next card is pushed down.
  useLayoutEffect(() => {
    const root = stack.current;
    if (!root) return;
    const faces = Array.from(root.querySelectorAll<HTMLElement>("[data-wallet-content]"));
    const measure = () => {
      const height = faces.reduce((max, face) => Math.max(max, face.offsetHeight), 0);
      root.style.setProperty("--card-h", height + "px");
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const face of faces) observer.observe(face);
    return () => observer.disconnect();
  }, [cards]);

  const handleStackKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = resolveNextWalletCardId(cards, activeId, e.key);
    if (next === undefined) return;
    e.preventDefault();
    setActiveId(next);
    if (next) {
      const btn = stack.current?.querySelector<HTMLButtonElement>(
        `[data-testid="wallet-card-${next}"]`,
      );
      btn?.focus();
    }
  };

  if (!cards.length) return <p className="text-sm text-muted-foreground">暂无启用的账户</p>;
  return (
    <div className="grid min-w-0 max-w-lg gap-4 px-1.5 pt-1.5" data-testid="interactive-card-wallet">
      <div
        ref={stack}
        role="group"
        aria-label="账户卡包栈，使用上下方向键切换卡片，Esc 收起"
        onKeyDown={handleStackKeyDown}
        className="ys-wallet [--wallet-min-height:12rem] max-md:[--wallet-min-height:11rem]"
        style={{ "--n": cards.length, "--wallet-extra": active && activeIndex < cards.length - 1 ? "calc(var(--card-h) - var(--peek) + 0.75rem)" : "0px" } as CSSProperties}
      >
        {cards.map((card, index) => <WalletFace key={card.account.account_id} card={card} index={index}
          appearance={appearances.get(card.account.account_id)} active={index === activeIndex} last={index === cards.length - 1}
          afterActive={activeIndex >= 0 && index > activeIndex}
          onClick={() => setActiveId(index === activeIndex ? null : card.account.account_id)} />)}
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {active ? `已展开账户卡 ${active.account.name}` : "卡片栈已收起"}
      </span>
      {active && <div id={`wallet-detail-${active.account.account_id}`} data-testid={`wallet-card-detail-${active.account.account_id}`}
        className="grid gap-2 border-t border-border pt-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium">{active.account.name} · 关联资产 {active.assets.length} 项</p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="wallet-card-collapse-btn"
            onClick={() => setActiveId(null)}
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <ChevronUp className="size-3.5" aria-hidden="true" />
            收起
          </Button>
        </div>
        {active.assets.map((asset) => <div key={asset.asset_id} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="break-words text-sm">{asset.name}</p>
            <p className="text-muted-foreground">估值时间 {asset.valuation_at || "—"} · 来源 {VALUATION_SOURCE_LABEL[asset.valuation_source] || asset.valuation_source || "—"}</p>
          </div>
          <Button size="sm" variant="outline" aria-label={`查看估值 · ${asset.name}`} onClick={() => onViewAsset(asset)}>查看估值</Button>
        </div>)}
        {active.foreignValues.length > 1 && active.foreignValues.map((value) => <ForeignValue key={value.assetId} value={value} />)}
        {active.statements.length > 1 && active.statements.map((row) => <div key={row.liability_id}>{row.name}<Statement row={row} /></div>)}
      </div>}
    </div>
  );
}
