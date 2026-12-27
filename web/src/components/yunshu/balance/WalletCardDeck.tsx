import { StationeryPrint } from "../StationeryPrint";
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  ClockAlert,
  CreditCard,
  Globe,
  Landmark,
  PenLine,
  Plus,
  ReceiptText,
  ShieldCheck,
  TriangleAlert,
  Wallet,
  ArrowRightLeft,
  RotateCw,
  Scale,
} from "@/lib/ink-icons";
import type { AssetValuation, EntityAppearance, Liability } from "@/mygo";
import { normalizeCardStyle, useEnamelSurface } from "@/lib/appearance-service";
import type { WalletCard, WalletForeignValue } from "@/lib/derive/wallet";
import { mmdd, percent } from "@/lib/format";
import { formatCurrencyAmount } from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { CardNetworkBadge } from "@/components/yunshu/CardNetworkBadge";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { accountTypeLabel } from "@/components/yunshu/account/account-service";
import {
  FlipCard,
  GhostDeck,
  ObjectDeck,
  ObjectSurface,
  createScrubChannel,
} from "@/components/yunshu/objects";
import { VALUATION_SOURCE_LABEL } from "./balance-service";
import { WalletAmount } from "./InteractiveCardWallet";
import type { SpatialAccountBalanceItem } from "./SpatialAccountsGrid";

export interface WalletDeckItem {
  accountId: string;
  name: string;
  accountType: string;
  institution: string | null;
  currency: string;
  last4: string | null;
  cardNetwork: string | null;
  balanceMinor: number | null;
  creditLimitMinor: number | null;
  billedMinor: number | null;
  unbilledMinor: number | null;
  availableCreditMinor: number | null;
  statementDay: number | null;
  dueDay: number | null;
  daysUntilDue: number | null;
  dueOn: string | null;
  balanceMode: string | null;
  anchorSource: string | null;
  stale: boolean;
  staleDays: number | null;
  missingFx: boolean;
  missingValuation: boolean;
  foreignValues: readonly WalletForeignValue[];
  assets: readonly AssetValuation[];
  statements: readonly Liability[];
  liveAccount: SpatialAccountBalanceItem;
}

export interface CreditUtilization {
  usedMinor: number;
  limitMinor: number;
  ratio: number;
}

export function computeCreditUtilization(
  item: Pick<WalletDeckItem, "accountType" | "balanceMinor" | "creditLimitMinor" | "billedMinor" | "unbilledMinor">,
): CreditUtilization | null {
  const limitMinor = item.creditLimitMinor ?? 0;
  if (limitMinor <= 0) return null;
  if (item.accountType !== "card" && item.billedMinor == null && item.unbilledMinor == null) {
    return null;
  }
  const statementSum =
    item.billedMinor != null || item.unbilledMinor != null
      ? Math.max(0, item.billedMinor ?? 0) + Math.max(0, item.unbilledMinor ?? 0)
      : null;
  const fallbackUsed = item.balanceMinor != null ? Math.abs(Math.min(0, item.balanceMinor)) || Math.abs(item.balanceMinor) : 0;
  const usedMinor = statementSum != null ? statementSum : fallbackUsed;
  return {
    usedMinor,
    limitMinor,
    ratio: usedMinor / limitMinor,
  };
}

const ANCHOR_SOURCE_LABELS: Record<string, string> = {
  opening: "期初余额",
  snapshot: "对账快照",
  reconcile: "对账校准",
  reconciliation: "对账校准",
  computed: "按流水计算",
  manual: "手工盘点",
};

/** Maps raw backend anchor_source enum values to human-readable Chinese labels, never leaking "none". */
export function formatWalletAnchorSource(anchorSource: string | null | undefined): string | null {
  const normalized = anchorSource?.trim().toLowerCase();
  if (!normalized || normalized === "none") return null;
  return ANCHOR_SOURCE_LABELS[normalized] ?? anchorSource!.trim();
}

export interface WalletCalibrationState {
  calibrated: boolean;
  kind: "uncalibrated" | "asset_linked" | "anchored" | "computed";
  sourceLabel: string;
  frontTag: string | null;
  guidance: string;
  footerLabel: string;
}

/**
 * Single source of truth for wallet card calibration across front badge, back source row,
 * guidance copy, and footer status so front and back can never contradict each other.
 */
export function resolveWalletCalibrationState(
  item: Pick<WalletDeckItem, "anchorSource" | "balanceMode" | "assets" | "balanceMinor">,
): WalletCalibrationState {
  const normalized = item.anchorSource?.trim().toLowerCase() ?? "";
  const mappedAnchor = formatWalletAnchorSource(item.anchorSource);

  if (mappedAnchor) {
    return {
      calibrated: true,
      kind: "anchored",
      sourceLabel: mappedAnchor,
      frontTag: null,
      guidance: "可点下方「校准余额」，按核对日更新真实余额",
      footerLabel: "已校准 · 可以对账",
    };
  }
  if (item.assets.length > 0) {
    return {
      calibrated: true,
      kind: "asset_linked",
      sourceLabel: `关联 ${item.assets.length} 项估值资产`,
      frontTag: null,
      guidance: "按关联资产估值汇总，也可按核对日校准真实余额",
      footerLabel: "关联估值 · 可以对账",
    };
  }
  if (item.balanceMode === "computed" && item.balanceMinor != null && normalized !== "none") {
    return {
      calibrated: true,
      kind: "computed",
      sourceLabel: "按流水计算",
      frontTag: null,
      guidance: "可点下方「校准余额」，按核对日核对真实余额",
      footerLabel: "按流水汇总 · 可以对账",
    };
  }
  return {
    calibrated: false,
    kind: "uncalibrated",
    sourceLabel: "待校准",
    frontTag: "待校准",
    guidance: "点「校准余额」，按核对日填写真实余额",
    footerLabel: "尚未校准 · 按核对日填写真实余额",
  };
}

export function isWalletUncalibrated(
  item: Pick<WalletDeckItem, "balanceMinor" | "anchorSource" | "assets" | "balanceMode">,
): boolean {
  return !resolveWalletCalibrationState(item).calibrated;
}

export function resolveWalletBalanceSourceLabel(
  item: Pick<WalletDeckItem, "anchorSource" | "balanceMode" | "assets" | "balanceMinor">,
): string {
  return resolveWalletCalibrationState(item).sourceLabel;
}

export function formatDueDateMark(
  item: Pick<WalletDeckItem, "daysUntilDue" | "dueDay" | "dueOn">,
): string | null {
  if (item.daysUntilDue != null && Number.isFinite(item.daysUntilDue)) {
    if (item.daysUntilDue <= 0) return "今日还款";
    return `${item.daysUntilDue} 天后还款`;
  }
  if (item.dueOn) {
    return `还款日 ${mmdd(item.dueOn)}`;
  }
  if (item.dueDay != null && item.dueDay >= 1 && item.dueDay <= 31) {
    return `每月 ${item.dueDay} 日还款`;
  }
  return null;
}

export function buildWalletDeckItems(
  wallet: readonly WalletCard[],
  liveBalances?: readonly SpatialAccountBalanceItem[] | null,
): WalletDeckItem[] {
  const liveById = new Map<string, SpatialAccountBalanceItem>();
  for (const row of liveBalances ?? []) {
    if (row.status !== "archived") {
      liveById.set(row.account_id, row);
    }
  }

  const seen = new Set<string>();
  const out: WalletDeckItem[] = [];

  for (const card of wallet) {
    const acct = card.account;
    if (acct.status === "archived") continue;
    seen.add(acct.account_id);
    const live = liveById.get(acct.account_id);
    const firstStmt = card.statements[0] ?? null;
    const balanceMinor = live?.computed_balance_minor ?? card.balanceMinor;
    const creditLimitMinor = live?.credit_limit_minor ?? acct.credit_limit_minor ?? null;
    const billedMinor = live?.billed_minor ?? firstStmt?.billed_minor ?? null;
    const unbilledMinor =
      live?.unbilled_minor ?? (firstStmt?.unbilled_known ? firstStmt.unbilled_minor : null) ?? null;

    const liveAccount: SpatialAccountBalanceItem = live ?? {
      account_id: acct.account_id,
      name: acct.name,
      account_type: acct.account_type,
      institution: acct.institution,
      currency: acct.currency,
      last4: acct.last4,
      card_network: acct.card_network,
      status: acct.status,
      balance_mode: acct.balance_mode,
      computed_balance_minor: balanceMinor,
      credit_limit_minor: creditLimitMinor,
      statement_day: acct.statement_day ?? null,
      due_day: acct.due_day ?? null,
      billed_minor: billedMinor,
      unbilled_minor: unbilledMinor,
    };

    out.push({
      accountId: acct.account_id,
      name: acct.name,
      accountType: acct.account_type,
      institution: acct.institution ?? live?.institution ?? null,
      currency: acct.currency || "CNY",
      last4: acct.last4 ?? live?.last4 ?? null,
      cardNetwork: acct.card_network ?? live?.card_network ?? null,
      balanceMinor,
      creditLimitMinor,
      billedMinor,
      unbilledMinor,
      availableCreditMinor: live?.available_credit_minor ?? null,
      statementDay: live?.statement_day ?? acct.statement_day ?? null,
      dueDay: live?.due_day ?? acct.due_day ?? null,
      daysUntilDue: live?.days_until_due ?? null,
      dueOn: firstStmt?.due_on ?? null,
      balanceMode: live?.balance_mode ?? acct.balance_mode ?? null,
      anchorSource: live?.anchor_source ?? null,
      stale: card.stale,
      staleDays: card.staleDays,
      missingFx: card.missingFx || card.statements.some((row) => Boolean(row.fx_missing)),
      missingValuation: card.missingValuation,
      foreignValues: card.foreignValues,
      assets: card.assets,
      statements: card.statements,
      liveAccount,
    });
  }

  for (const live of liveBalances ?? []) {
    if (live.status === "archived" || seen.has(live.account_id)) continue;
    out.push({
      accountId: live.account_id,
      name: live.name,
      accountType: live.account_type,
      institution: live.institution ?? null,
      currency: live.currency || "CNY",
      last4: live.last4 ?? null,
      cardNetwork: live.card_network ?? null,
      balanceMinor: live.computed_balance_minor,
      creditLimitMinor: live.credit_limit_minor ?? null,
      billedMinor: live.billed_minor ?? null,
      unbilledMinor: live.unbilled_minor ?? null,
      availableCreditMinor: live.available_credit_minor ?? null,
      statementDay: live.statement_day ?? null,
      dueDay: live.due_day ?? null,
      daysUntilDue: live.days_until_due ?? null,
      dueOn: null,
      balanceMode: live.balance_mode ?? null,
      anchorSource: live.anchor_source ?? null,
      stale: false,
      staleDays: null,
      missingFx: false,
      missingValuation: false,
      foreignValues: [],
      assets: [],
      statements: [],
      liveAccount: live,
    });
  }

  return out;
}

function WalletDetail({ icon: Icon, label, children }: { icon: typeof Scale; label: string; children: ReactNode }) {
  return <span className="flex min-w-0 items-center justify-between gap-2">
    <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
      <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
      <span className="truncate">{label}</span>
    </span>
    <span className="num shrink-0 font-medium text-foreground">{children}</span>
  </span>;
}

function WalletEnamelDeckFace({
  item,
  appearance,
  center,
  flipped,
  canReconcile,
}: {
  item: WalletDeckItem;
  appearance?: EntityAppearance;
  center: boolean;
  flipped: boolean;
  canReconcile: boolean;
}) {
  const issuer = [item.institution, item.name].filter(Boolean).join(" ");
  const enamel = useEnamelSurface(normalizeCardStyle(appearance?.card_style), issuer);
  const { masked } = usePrivacy();
  const util = computeCreditUtilization(item);
  const dueMark = formatDueDateMark(item);
  const isCredit = item.accountType === "card";
  const utilPct = util ? Math.min(100, Math.max(0, Math.round(util.ratio * 100))) : 0;
  const calibration = resolveWalletCalibrationState(item);
  const uncalibrated = !calibration.calibrated;
  const sourceLabel = calibration.sourceLabel;
  const latestValuationAt = item.assets.reduce((latest, asset) =>
    asset.valuation_at && asset.valuation_at > latest ? asset.valuation_at : latest, "");
  const showGuidance = uncalibrated || (!isCredit && !item.assets.length && canReconcile);
  const StatusIcon = uncalibrated ? ClockAlert : item.missingFx || item.stale ? TriangleAlert : ShieldCheck;

  const frontFace = (
    <ObjectSurface
      material="enamel"
      {...enamel}
      data-testid={center ? "wallet-deck-card-front" : undefined}
      className="ys-enamel ys-wallet-print flex size-full flex-col justify-between p-4 text-left"
    >
      <StationeryPrint className="ys-wallet-bridge" subject="bridge" />
      <span className="relative z-2 flex size-full flex-col justify-between gap-2">
        {/* 顶行：银行徽标 + 名称 + 币种 */}
        <span className="flex min-w-0 items-center gap-2">
          <EntityAvatar
            appearance={appearance}
            fallbackQuery={issuer}
            fallbackIcon={isCredit ? CreditCard : Landmark}
            size="sm"
            decorative
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{item.name}</span>
            <span className="ys-enamel-muted block truncate text-2xs">
              {item.institution || accountTypeLabel(item.accountType)}
            </span>
          </span>
          <span className="ys-enamel-chip shrink-0 font-mono text-2xs">{item.currency}</span>
        </span>

        {/* 主余额 + 信用卡额度刻度与朱砂还款日标 */}
        <span className="flex flex-col gap-1.5">
          <span className="flex items-baseline gap-2">
            <span className="block text-2xl leading-none font-semibold tracking-tight">
              <WalletAmount minor={item.balanceMinor} currency={item.currency} />
            </span>
            {calibration.frontTag && (
              <span
                data-testid={center ? "wallet-deck-uncalibrated-tag" : undefined}
                className="ys-enamel-muted rounded-full bg-background/12 px-2 py-0.5 text-2xs font-medium"
              >
                {calibration.frontTag}
              </span>
            )}
          </span>

          {util && !masked && (
            <span className="flex flex-col gap-1" data-usage="" data-testid={center ? "wallet-deck-credit-meter" : undefined}>
              <span className="h-1.5 w-full overflow-hidden rounded-full bg-background/20">
                <span
                  className={cn(
                    "block h-full rounded-full",
                    util.ratio >= 0.85 ? "bg-[var(--seal-ink-bright)]" : "bg-[var(--enamel-ink)]",
                  )}
                  style={{ width: `${utilPct}%` }}
                />
              </span>
              <span className="ys-enamel-muted num flex items-center justify-between gap-2 text-2xs">
                <span>已用 {percent(util.ratio, 0)}</span>
                <span>额度 {formatCurrencyAmount(util.limitMinor, item.currency)}</span>
              </span>
            </span>
          )}

          {dueMark && (
            <span
              className="inline-flex w-fit items-center gap-1.5 rounded-full bg-background/15 px-2 py-0.5 text-2xs font-medium"
              data-testid={center ? "wallet-deck-due-mark" : undefined}
            >
              <span
                className="size-1.5 shrink-0 rounded-full bg-[var(--seal-ink-bright)]"
                aria-hidden="true"
              />
              <span className="num">{dueMark}</span>
            </span>
          )}

          {(item.stale || item.missingFx) && !util && (
            <span className="ys-enamel-muted inline-flex items-center gap-1 text-2xs">
              <TriangleAlert className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              {[
                item.stale && (item.staleDays == null ? "估值过期" : `过期 ${item.staleDays} 天`),
                item.missingFx && "缺汇率快照",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </span>

        {/* 底行：尾号 + 卡组织 */}
        <span className="flex items-center justify-between gap-2 pt-0.5">
          <span className="num font-mono text-xs">
            {masked ? PRIVACY_MASK_TEXT : item.last4 ? `•••• ${item.last4}` : accountTypeLabel(item.accountType)}
          </span>
          <CardNetworkBadge network={item.cardNetwork} variant="card" />
        </span>
      </span>
    </ObjectSurface>
  );

  const backFace = (
    <ObjectSurface
      material="porcelain"
      data-back-kind="wallet"
      data-testid={center ? "wallet-deck-card-back" : undefined}
      className="relative flex size-full flex-col justify-between gap-1 px-3.5 py-2.5 text-left text-2xs leading-4"
    >
      <StationeryPrint
        className="pointer-events-none absolute right-2 bottom-7 z-0 w-24 opacity-[0.11]"
        subject="bridge"
      />
      <span className="relative z-1 flex items-center justify-between gap-2 border-b border-dashed border-border pb-1">
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          <Landmark className="size-3.5" strokeWidth={1.75} aria-hidden />
          <span className="truncate">{item.name}</span>
        </span>
        <span className="num shrink-0 font-mono text-2xs text-muted-foreground">
          对账底单 · {item.currency}
        </span>
      </span>

      <span className="relative z-1 grid gap-0.5">
        <WalletDetail icon={Scale} label="余额来源">{sourceLabel}</WalletDetail>
        {isCredit ? (
          <>
            <WalletDetail icon={ReceiptText} label="本期已出账">
              <WalletAmount minor={item.billedMinor} currency={item.currency} />
            </WalletDetail>
            <WalletDetail icon={CreditCard} label="未出账消费">
              <WalletAmount minor={item.unbilledMinor} currency={item.currency} />
            </WalletDetail>
            {(item.statementDay != null || item.dueDay != null) && (
              <WalletDetail icon={CalendarClock} label="账单日 / 还款日">
                {item.statementDay == null ? "—" : `${item.statementDay} 日`} / {item.dueDay == null ? "—" : `${item.dueDay} 日`}
              </WalletDetail>
            )}
          </>
        ) : item.assets.length > 0 ? (
          item.assets.slice(0, 2).map((asset) => (
            <WalletDetail key={asset.asset_id} icon={Landmark} label={asset.name}>
              {VALUATION_SOURCE_LABEL[asset.valuation_source === "manual" ? "manual_checkin" : asset.valuation_source] ?? asset.valuation_source}
              {asset.valuation_at ? ` · ${mmdd(asset.valuation_at)}` : ""}
            </WalletDetail>
          ))
        ) : item.foreignValues[0] ? (
          <WalletDetail icon={Globe} label="原币">
            <WalletAmount minor={item.foreignValues[0].originalMinor} currency={item.foreignValues[0].currency} />
          </WalletDetail>
        ) : null}
      </span>

      {showGuidance && (
        <span data-testid={center ? "wallet-calibration-guide" : undefined}
          className="relative z-1 inline-flex items-center gap-1 rounded-md bg-[var(--ledger-soft)] px-1.5 py-0.5 font-medium text-foreground">
          <PenLine className="size-3.5" strokeWidth={1.75} aria-hidden />
          {canReconcile ? calibration.guidance : "校准时按核对日填写真实余额"}
        </span>
      )}

      <span className="relative z-1 flex items-center justify-between gap-1 border-t border-dashed border-border pt-1 text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1">
          <StatusIcon className="size-3.5" strokeWidth={1.75} aria-hidden />
          <span className="truncate">
            {uncalibrated ? "尚未校准" : item.missingFx ? "部分外币缺汇率快照"
              : item.stale ? "存在过期估值，建议盘点" : calibration.footerLabel}
          </span>
        </span>
        <span className="num inline-flex shrink-0 items-center gap-1">
          {(latestValuationAt || item.dueOn) && <Clock className="size-3.5" strokeWidth={1.75} aria-hidden />}
          {latestValuationAt
            ? `盘点 ${mmdd(latestValuationAt.slice(0, 10))}`
            : item.dueOn
              ? `还款 ${mmdd(item.dueOn.slice(0, 10))}`
              : accountTypeLabel(item.accountType)}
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
      testId={center ? "wallet-deck-center-flip" : undefined}
    />
  );
}

export interface WalletCardDeckProps {
  items: readonly WalletDeckItem[];
  appearances: ReadonlyMap<string, EntityAppearance>;
  onTransferFrom?: (account: SpatialAccountBalanceItem) => void;
  onRepayCard?: (card: SpatialAccountBalanceItem) => void;
  onReconcile?: (account: SpatialAccountBalanceItem) => void;
  onViewAsset?: (asset: AssetValuation) => void;
  onAddAccount?: () => void;
  onOpenTransfer?: () => void;
  collapsible?: boolean;
  storageKey?: string;
  defaultCollapsed?: boolean;
  emptyPresets?: ReactNode;
  emptyActions?: ReactNode;
  initialFlipped?: boolean;
  className?: string;
  testId?: string;
}

function readCollapsedPref(storageKey: string, fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // ignore storage restriction
  }
  return fallback;
}

/**
 * UI-SYSTEM-V4 账户与净值主角器物：横向账户卡包。
 * - 复用 `ObjectDeck`（`shape="landscape"`）+ `ObjectSurface`（`material="enamel"` + `useEnamelSurface` 卡面套色）+ `FlipCard` 瓷面对账口径层。
 * - 信用卡内置额度使用率刻度与朱砂还款日标；空态呈现横幅幽灵卡包 `GhostDeck`。
 */
export function WalletCardDeck({
  items,
  appearances,
  onTransferFrom,
  onRepayCard,
  onReconcile,
  onViewAsset,
  onAddAccount,
  onOpenTransfer,
  collapsible = true,
  storageKey = "yunshu:wallet-deck-collapsed",
  defaultCollapsed = false,
  emptyPresets,
  emptyActions,
  initialFlipped = false,
  className,
  testId = "wallet-card-deck",
}: WalletCardDeckProps) {
  const [selected, setSelected] = useState(0);
  const [flipped, setFlipped] = useState(initialFlipped);
  const [collapsed, setCollapsed] = useState<boolean>(() =>
    collapsible ? readCollapsedPref(storageKey, defaultCollapsed) : false,
  );
  const clampedSelected = items.length > 0 ? Math.min(selected, items.length - 1) : 0;
  const channel = useMemo(() => createScrubChannel(items.map((_, idx) => idx)), [items]);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem(storageKey, next ? "1" : "0");
    } catch {
      // 存储受限时仍可在本页展开和收起。
    }
  };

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

  if (items.length === 0) {
    return (
      <div className={cn("flex min-w-0 flex-col items-center gap-4", className)} data-testid={testId}>
        <GhostDeck
          shape="landscape"
          icon={CreditCard}
          objectLabel="银行卡"
          title="添加第一个账户"
          description="选择账户类型，填入余额。之后的消费与转账会更新账户余额。"
          actions={
            emptyActions ??
            (onAddAccount ? (
              <Button type="button" size="sm" onClick={onAddAccount}>
                <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                添加第一个账户 / 资产
              </Button>
            ) : undefined)
          }
          testId="wallet-deck-ghost"
        />
        {emptyPresets}
      </div>
    );
  }

  const current = items[clampedSelected] ?? items[0]!;
  const isCredit = current.accountType === "card";
  const creditCount = items.filter((item) => item.accountType === "card").length;

  if (collapsible && collapsed) {
    return (
      <div
        data-testid={testId}
        data-collapsed="true"
        className={cn(
          "flex w-full min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border-hairline bg-card px-4 py-2.5",
          className,
        )}
      >
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Wallet className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
          <span className="font-semibold text-foreground">账户卡包</span>
          <span className="num text-muted-foreground">
            共 {items.length} 张{creditCount > 0 && <> · 含 {creditCount} 张信用卡</>}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onOpenTransfer && (
            <Button type="button" size="xs" variant="outline" onClick={onOpenTransfer}>
              <ArrowRightLeft className="size-3.5" aria-hidden="true" />
              转账 / 还款
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-expanded={false}
            data-testid="wallet-deck-collapse-btn"
            onClick={toggleCollapsed}
            className="text-muted-foreground hover:text-foreground"
          >
            展开卡包
            <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>
      </div>
    );
  }

  return (
    <section
      aria-label="账户卡包"
      data-testid={testId}
      data-collapsed="false"
      className={cn("flex w-full min-w-0 flex-col gap-3 lg:gap-1.5", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex flex-wrap items-center gap-2">
          <Wallet className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">账户卡包</h2>
          <span className="num text-2xs text-muted-foreground">
            第 {clampedSelected + 1} / {items.length} 张
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onAddAccount && (
            <Button type="button" size="xs" variant="ghost" data-testid="wallet-deck-add-btn" onClick={onAddAccount}>
              <Plus className="size-3.5" aria-hidden="true" />
              新增账户
            </Button>
          )}
          {collapsible && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-expanded={true}
              data-testid="wallet-deck-collapse-btn"
              onClick={toggleCollapsed}
              className="text-muted-foreground hover:text-foreground"
            >
              收起卡包
              <ChevronUp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      <ObjectDeck
        className={cn("ys-wallet-stage", items.length === 1 && "ys-wallet-single")}
        items={items}
        getKey={(item) => item.accountId}
        selected={clampedSelected}
        channel={channel}
        onCommit={setSelected}
        shape="landscape"
        onOpen={() => setFlipped((prev) => !prev)}
        centerLabel={(item) => `${item.name}，翻面查看余额明细`}
        testIds={{
          deck: "wallet-object-deck",
          center: "wallet-deck-center-card",
          prev: "wallet-deck-prev-btn",
          next: "wallet-deck-next-btn",
        }}
        navLabels={{ prev: "上一张账户卡", next: "下一张账户卡" }}
        mobileScrollId="wallet-card-deck"
        renderFace={(item, { center }) => (
          <WalletEnamelDeckFace
            item={item}
            appearance={appearances.get(item.accountId)}
            center={center}
            flipped={flipped}
            canReconcile={!!onReconcile}
          />
        )}
      />

      {/* 紧凑卡包操作条置于 ObjectDeck 下方，保障无嵌套按钮 */}
      <div className="flex flex-wrap items-center justify-center gap-2 px-1">
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-pressed={flipped}
          data-testid="wallet-deck-flip-btn"
          onClick={() => setFlipped((prev) => !prev)}
          className="max-md:min-h-9"
        >
          <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          {flipped ? "翻回卡面" : "翻面看余额明细"}
        </Button>

        {isCredit && onRepayCard ? (
          <Button
            type="button"
            size="xs"
            data-testid="wallet-deck-repay-btn"
            onClick={() => onRepayCard(current.liveAccount)}
            className="max-md:min-h-9"
          >
            <ArrowRightLeft className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            去还款
          </Button>
        ) : onTransferFrom ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="wallet-deck-transfer-btn"
            onClick={() => onTransferFrom(current.liveAccount)}
            className="max-md:min-h-9"
          >
            <ArrowRightLeft className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            转账
          </Button>
        ) : null}

        {onReconcile && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="wallet-deck-reconcile-btn"
            onClick={() => onReconcile(current.liveAccount)}
            className="max-md:min-h-9"
          >
            <Scale className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            校准余额
          </Button>
        )}

        {current.assets[0] && onViewAsset && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-testid="wallet-deck-view-asset-btn"
            onClick={() => onViewAsset(current.assets[0]!)}
            className="max-md:min-h-9"
          >
            查看估值
          </Button>
        )}
      </div>
    </section>
  );
}
