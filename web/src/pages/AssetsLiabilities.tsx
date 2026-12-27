import { RowPrint } from "@/components/yunshu/RowPrint";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Archive,
  BookOpen,
  Building2,
  CalendarClock,
  Car,
  ChartLine,
  ChartNoAxesCombined,
  CircleCheck,
  CreditCard,
  EyeOff,
  FileCheck2,
  HeartPulse,
  House,
  KeyRound,
  Landmark,
  Laptop,
  PenLine,
  Plus,
  TriangleAlert,
  Wallet,
  ArrowRightLeft,
  Plug,
  X,
} from "@/lib/ink-icons";
import {
  Accounts,
  BalanceSheet,
  FX,
  type AssetValuation,
  type HealthMetrics,
  type Indicator,
  type Liability,
  type NetWorthPoint,
} from "@/mygo";
import { invalidateQueryCache, useGo, useWorkspace } from "@/lib/go";
import { useEntityAppearances } from "@/lib/appearance-service";
import { deriveWallet } from "@/lib/derive/wallet";
import { useAccounts } from "@/components/yunshu/account/account-service";
import { mmdd, money, percent } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { formatRate } from "@/lib/fx";
import { useIsMobile } from "@/lib/use-mobile";
import { EVENT_OPEN_CREATE_ASSET } from "@/lib/shortcuts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KpiCell, KpiStrip } from "@/components/yunshu/KpiCard";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import { HealthGauge, type Tier } from "@/components/yunshu/HealthGauge";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { NetWorthChart } from "@/components/yunshu/charts/NetWorthChart";
import { AllocationCompare } from "@/components/yunshu/charts/BalanceCharts";
import { NetWorthBridgeChart } from "@/components/yunshu/charts/NetWorthBridgeChart";
import { Section } from "@/components/yunshu/Section";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { YunshuIcon } from "@/components/yunshu/YunshuIcon";
import { ValuationCheckinSheet } from "@/components/yunshu/ValuationCheckinSheet";
import { cn } from "@/lib/utils";
import {
  ASSET_CLASS_LABEL,
  AccountReconcileDialog,
  AssetFormDialog,
  WalletAmount,
  LIABILITY_TYPE_LABEL,
  LINK_STATUS_LABEL,
  LiabilityFormDialog,
  SpatialAccountsGrid,
  TransferDialog,
  UNIFIED_STARTER_PRESETS,
  UnifiedAccountWizard,
  VALUATION_SOURCE_LABEL,
  deriveWealthBridgeFallback,

  type SpatialAccountBalanceItem,
  type TransferKind,
  type UnifiedAccountKind
} from "@/components/yunshu/balance";
import { WalletCardDeck, buildWalletDeckItems } from "@/components/yunshu/balance/WalletCardDeck";

const pick = (m: HealthMetrics, k: "debt_ratio" | "dti" | "emergency_months" | "liquidity_ratio"): Indicator => m[k];

const ASSET_ICON: Record<string, typeof Wallet> = {
  cash: Wallet,
  fixed_income: Archive,
  equity: ChartLine,
  mixed: ChartLine,
  locked: KeyRound,
  self_use: Laptop,
};

const LIAB_ICON: Record<string, typeof Wallet> = {
  credit_card: CreditCard,
  bnpl: CalendarClock,
  consumer_loan: CalendarClock,
  mortgage: House,
  auto_loan: Car,
  student_loan: BookOpen,
  other: Landmark,
};

const kpiCell = "gap-1.5 px-3.5 py-3 [&>div:first-child]:min-h-6 [&>div:first-child]:items-center";
const kpiIcon = { className: "size-4", strokeWidth: 1.75, "aria-hidden": true } as const;

const ROW_BTN =
  "flex min-h-14 w-full items-start gap-3 rounded-lg px-2 py-3 text-left transition-colors active:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset";

function AssetRow({ a, selected = false, onOpen }: { a: AssetValuation; selected?: boolean; onOpen: () => void }) {
  const Icon = ASSET_ICON[a.asset_class] ?? Wallet;
  const isForeign = Boolean(a.currency && a.currency !== "CNY");
  const isFxUnavailable = isForeign && a.valuation_status === "unavailable";

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        data-selected={selected ? "true" : undefined}
        aria-current={selected || undefined}
        className={cn(ROW_BTN, selected && "ys-selected-row")}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-medium">{a.name}</span>
              {selected && (
                <Badge variant="secondary" className="h-4 shrink-0 px-1.5 text-[10px] font-medium">
                  检视中
                </Badge>
              )}
              {isForeign && (
                <Badge variant="outline" className="h-5 shrink-0 px-1.5 font-mono text-2xs">
                  {a.currency}
                </Badge>
              )}
            </span>
            <RowPrint merchant={a.name} icon={Icon} />
            {isFxUnavailable ? (
              <span className="shrink-0 text-xs font-medium text-warning">待折算</span>
            ) : (
              <MoneyCell minor={a.market_value_minor} whole className="shrink-0 text-sm font-medium" />
            )}
          </span>
          <span className="text-xs text-muted-foreground">
            {[...new Set([ASSET_CLASS_LABEL[a.asset_class] ?? a.asset_class, a.liquidity].filter(Boolean))].join(" · ")}
          </span>
          {isForeign && a.original_value_minor != null && (
            <span className="num text-xs text-muted-foreground">
              原币 <WalletAmount minor={a.original_value_minor} currency={a.currency} />
              {a.fx_rate_num && a.fx_rate_den ? ` · ${formatRate(a.currency ?? "CNY", "CNY", a.fx_rate_num, a.fx_rate_den)}` : ""}
            </span>
          )}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>
              {VALUATION_SOURCE_LABEL[a.valuation_source] ?? a.valuation_source}
              {a.valuation_at && <span className="num"> · {a.valuation_at.slice(5)}</span>}
            </span>
            {a.valuation_status === "stale" && (
              <Badge variant="outline" className="shrink-0 border-warning/50 whitespace-nowrap text-warning">
                <TriangleAlert className="size-3" strokeWidth={1.75} aria-hidden="true" />
                过期 {a.stale_days} 天
              </Badge>
            )}
            {isFxUnavailable && (
              <Badge variant="outline" className="shrink-0 border-warning/50 whitespace-nowrap text-warning">
                <TriangleAlert className="size-3" strokeWidth={1.75} aria-hidden="true" />
                缺汇率快照
              </Badge>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

function isLiabilityFxMissing(l: Liability): boolean {
  return (
    l.link_status !== "unlinked" &&
    Boolean(l.fx_missing || (l.currency && l.currency !== "CNY" && l.balance_minor == null))
  );
}

function LiabilityApr({ liability, withLabel = false }: { liability: Liability; withLabel?: boolean }) {
  const { masked } = usePrivacy();
  if (liability.apr == null && liability.type === "credit_card") return "免息";
  const value = liability.apr == null ? "—" : masked ? PRIVACY_MASK_TEXT : percent(liability.apr, 2);
  return withLabel ? `实际年化 ${value}` : value;
}

function LiabilityRow({ l, selected = false, onOpen }: { l: Liability; selected?: boolean; onOpen: () => void }) {
  const LiabilityIcon = LIAB_ICON[l.type] ?? Landmark;
  const unlinked = l.link_status === "unlinked";
  const isForeign = Boolean(l.currency && l.currency !== "CNY");
  const fxMissing = isLiabilityFxMissing(l);

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        data-selected={selected ? "true" : undefined}
        aria-current={selected || undefined}
        className={cn(ROW_BTN, selected && "ys-selected-row")}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-medium">{l.name}</span>
              {selected && (
                <Badge variant="secondary" className="h-4 shrink-0 px-1.5 text-[10px] font-medium">
                  检视中
                </Badge>
              )}
              {isForeign && (
                <Badge variant="outline" className="h-5 shrink-0 px-1.5 font-mono text-2xs">
                  {l.currency}
                </Badge>
              )}
            </span>
            <RowPrint merchant={l.name} icon={LiabilityIcon} />
            {unlinked ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-xs whitespace-nowrap text-warning">
                <Plug className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                未接入
              </span>
            ) : fxMissing ? (
              <Badge variant="outline" className="shrink-0 border-warning/50 whitespace-nowrap text-warning">
                <TriangleAlert className="size-3" strokeWidth={1.75} aria-hidden="true" />
                缺少汇率快照
              </Badge>
            ) : (
              <MoneyCell minor={l.balance_minor} className="shrink-0 text-sm font-medium" />
            )}
          </span>
          <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span className="num">
              {LIABILITY_TYPE_LABEL[l.type] ?? l.type} · <LiabilityApr liability={l} withLabel />
            </span>
            {!unlinked && !l.unbilled_known && <span className="shrink-0 whitespace-nowrap text-warning">不含未出账</span>}
          </span>
          {isForeign && !unlinked && l.original_balance_minor != null && (
            <span className="num text-xs text-muted-foreground">
              原币 <WalletAmount minor={l.original_balance_minor} currency={l.currency} />
            </span>
          )}
          {l.note && <span className="text-xs text-muted-foreground">{l.note}</span>}
        </span>
      </button>
    </li>
  );
}

export type NetWorthBadgeSpec =
  | { kind: "baseline"; label: string }
  | { kind: "delta"; state: "up" | "down" | "flat"; ratio: number };

/** Never emits "↗ 多 0.0%" on a single snapshot point; requires >= 2 distinct dates for period delta. */
export function resolveNetWorthBadgeSpec(
  series: readonly Pick<NetWorthPoint, "d" | "nw_minor">[],
  deltaMinor: number,
): NetWorthBadgeSpec | null {
  if (series.length === 0) return null;
  const distinctDates = new Set(series.map((p) => p.d).filter(Boolean));
  const first = series[0];
  if (distinctDates.size < 2) {
    return {
      kind: "baseline",
      label: first?.d ? `首期基准 · ${mmdd(first.d)}` : "首期基准",
    };
  }
  if (!first || first.nw_minor === 0) return null;
  const state = deltaMinor > 0 ? "up" : deltaMinor < 0 ? "down" : "flat";
  return {
    kind: "delta",
    state,
    ratio: deltaMinor / Math.abs(first.nw_minor),
  };
}

export default function AssetsLiabilitiesPage() {
  const { info, version } = useWorkspace();
  const { masked } = usePrivacy();
  const dataset = info?.dataset;
  const [balanceTick, setBalanceTick] = useState(0);
  const sheetBundle = useGo(async () => {
    const [snap, balances] = await Promise.all([
      BalanceSheet.snapshot(),
      Accounts.listAccountBalances("").catch(() => null),
    ]);
    return { snap, balances };
  }, [version, balanceTick], { cacheKey: "balance.bundle" });
  const sheet = {
    data: sheetBundle.data?.snap,
    loading: sheetBundle.loading,
    error: sheetBundle.error,
    reload: sheetBundle.reload,
  };
  const liveAccountBalances: SpatialAccountBalanceItem[] | null =
    sheetBundle.data?.balances?.items && sheetBundle.data.balances.items.length > 0
      ? sheetBundle.data.balances.items
      : null;
  // The grid derives its usage bar from the credit limit even when its amounts are masked.
  const gridBalances = masked
    ? liveAccountBalances?.map((row) => ({ ...row, last4: null, credit_limit_minor: null }))
    : liveAccountBalances;
  const accounts = useAccounts(dataset, version);
  const accountAppearances = useEntityAppearances("account", version);
  const exposures = sheet.data?.currency_exposure;
  const snapshots = useGo(() => exposures?.some((row) => row.fx_snapshot_id)
    ? FX.listSnapshots("", "CNY") : Promise.resolve([]), [exposures], { cacheKey: "balance.fx-snapshots" });
  const wallet = useMemo(() => deriveWallet(accounts.items, sheet.data?.assets ?? [], sheet.data?.liabilities ?? [],
    exposures, snapshots.data ?? []), [accounts.items, sheet.data, exposures, snapshots.data]);
  const walletDeckItems = useMemo(
    () => buildWalletDeckItems(wallet, liveAccountBalances),
    [wallet, liveAccountBalances],
  );
  useEntityAppearances("asset", version);
  useEntityAppearances("liability", version);
  const isMobile = useIsMobile();
  const cardSize = isMobile ? "sm" : "default";

  const [drill, setDrill] = useState<{
    selectedKey?: string;
    headerLeading?: ReactNode;
    title: string;
    subtitle: string;
    body: ReactNode;
    evidence?: ReactNode;
    actions?: ReactNode;
  } | null>(null);
  const [highlightedAssetClass, setHighlightedAssetClass] = useState<keyof NetWorthPoint | null>(null);
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [checkinAssetId, setCheckinAssetId] = useState<string | null>(null);
  const [assetDialog, setAssetDialog] = useState<{ mode: "create" | "edit"; asset?: AssetValuation | null } | null>(null);
  const [liabilityDialog, setLiabilityDialog] = useState<{ mode: "create" | "edit"; liability?: Liability | null } | null>(null);
  const [wizardState, setWizardState] = useState<{ open: boolean; kind?: UnifiedAccountKind; presetId?: string | null }>({ open: false });
  const [transferState, setTransferState] = useState<{
    open: boolean;
    fromAccountId?: string;
    toAccountId?: string;
    amountMinor?: number | null;
    kind?: TransferKind;
  }>({ open: false });
  const [reconcileTarget, setReconcileTarget] = useState<SpatialAccountBalanceItem | null>(null);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const onOpenCreate = () => {
      setWizardState({ open: true, kind: "cash_account", presetId: null });
    };
    if (sessionStorage.getItem("yunshu.openAccountWizard") === "1") {
      sessionStorage.removeItem("yunshu.openAccountWizard");
      onOpenCreate();
    }
    window.addEventListener(EVENT_OPEN_CREATE_ASSET, onOpenCreate);
    return () => window.removeEventListener(EVENT_OPEN_CREATE_ASSET, onOpenCreate);
  }, []);

  if (sheet.loading && !sheet.data) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <Skeleton className="h-36" />
        <Skeleton className="h-80" />
      </div>
    );
  }
  if (sheet.error || !sheet.data) return <LoadError error={sheet.error} onRetry={sheet.reload} />;

  const s = sheet.data;
  const now = s.health[0]?.metrics;
  const unlinked = s.liabilities.filter((l) => l.link_status === "unlinked");
  const ch = s.net_worth_change;
  const nwBadge = resolveNetWorthBadgeSpec(s.net_worth_series, ch.delta_minor);
  const sparseTrend = s.net_worth_series.length < 3;
  const hiddenChart = <p className="flex items-center gap-2 text-sm text-muted-foreground">
    <EyeOff className="size-4" strokeWidth={1.75} aria-hidden />金额和比例已隐藏
  </p>;
  const liquidRatio =
    now && now.assets_minor > 0
      ? Math.min(1, Math.max(0, now.liquid_minor / now.assets_minor))
      : null;
  const staleAssets = s.assets.filter((x) => x.valuation_status === "stale");
  const bridge = s.wealth_bridge ?? deriveWealthBridgeFallback(s.net_worth_series, s.net_worth_change);
  const asOfDate = s.meta.as_of.slice(0, 10);

  const gauge = (key: "debt_ratio" | "dti" | "emergency_months" | "liquidity_ratio") =>
    s.health.map((h) => {
      const ind = pick(h.metrics, key);
      const tier: Tier = ind.tier === "green" || ind.tier === "yellow" || ind.tier === "red" ? ind.tier : "yellow";
      return {
        label: h.label,
        date: h.key === "now" ? undefined : h.d,
        value: ind.value,
        tier,
      };
    });

  const handleWriteSuccess = (msg: string) => {
    invalidateQueryCache();
    setFeedback(msg);
    setDrill(null);
    setBalanceTick((t) => t + 1);
    sheet.reload();
  };

  const openCheckin = (id: string | null) => {
    setCheckinAssetId(id);
    setCheckinOpen(true);
  };

  const snapshotAction = (
    <Button
      size="sm"
      variant="ghost"
      className="max-md:min-h-11"
      onClick={() => {
        const point = s.net_worth_series.at(-1);
        const prev = s.net_worth_series.at(-2);
        setDrill({
          selectedKey: "snapshot",
          headerLeading: <YunshuIcon icon={Landmark} tone="accent" size="lg" decorative />,
          title: `净值快照 · ${point?.d ?? "未知月份"}`,
          subtitle: "资产负债快照与环比归因",
          body: point ? (
            <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
              <dt>净值</dt>
              <dd className="num whitespace-nowrap text-right"><WalletAmount minor={point.nw_minor} /></dd>
              <dt>资产</dt>
              <dd className="num whitespace-nowrap text-right"><WalletAmount minor={point.assets_minor} /></dd>
              <dt>负债</dt>
              <dd className="num whitespace-nowrap text-right"><WalletAmount minor={point.liabilities_minor} /></dd>
              <dt>环比</dt>
              <dd className="num whitespace-nowrap text-right">
                {prev
                  ? <MoneyCell minor={Number(BigInt(point.nw_minor) - BigInt(prev.nw_minor))} signed />
                  : "无数据"}
              </dd>
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">无数据</p>
          ),
          evidence: (
            <p className="text-xs text-muted-foreground">
              BalanceSheet.Snapshot · {point?.flags?.length ? point.flags.join("、") : "来源快照"}
            </p>
          ),
        });
      }}
    >
      看快照
    </Button>
  );

  const openAssetDetail = (asset: AssetValuation) => {
    const isForeign = Boolean(asset.currency && asset.currency !== "CNY");
    const AssetIcon = ASSET_ICON[asset.asset_class] ?? Wallet;
    setDrill({
      selectedKey: `asset:${asset.asset_id}`,
      headerLeading: <EntityAvatar entityType="asset" entityId={asset.asset_id} fallbackQuery={asset.name} fallbackIcon={AssetIcon} size="lg" decorative />,
      title: `资产估值 · ${asset.name}`,
      subtitle: `${ASSET_CLASS_LABEL[asset.asset_class] ?? asset.asset_class} · ${asset.liquidity}`,
      body: (
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">当前折算估值 (CNY)</dt>
          <dd className="num text-right font-medium">
            {asset.valuation_status === "unavailable"
              ? "缺少汇率快照，暂未折算"
              : <WalletAmount minor={asset.market_value_minor} />}
          </dd>
          {isForeign && asset.original_value_minor != null && (
            <>
              <dt className="text-muted-foreground">原币金额 ({asset.currency})</dt>
              <dd className="num text-right font-medium"><WalletAmount minor={asset.original_value_minor} currency={asset.currency} /></dd>
            </>
          )}
          {isForeign && asset.fx_rate_num && asset.fx_rate_den && (
            <>
              <dt className="text-muted-foreground">折算汇率快照</dt>
              <dd className="num text-right">{formatRate(asset.currency ?? "CNY", "CNY", asset.fx_rate_num, asset.fx_rate_den)}</dd>
            </>
          )}
          {isForeign && asset.original_cost_minor != null && (
            <>
              <dt className="text-muted-foreground">原币投入成本 ({asset.currency})</dt>
              <dd className="num text-right"><WalletAmount minor={asset.original_cost_minor} currency={asset.currency} /></dd>
            </>
          )}
          {asset.cost_minor != null && (
            <>
              <dt className="text-muted-foreground">{isForeign ? "折算投入成本 (CNY)" : "投入成本"}</dt>
              <dd className="num text-right"><WalletAmount minor={asset.cost_minor} /></dd>
            </>
          )}
          <dt className="text-muted-foreground">估值来源</dt>
          <dd className="text-right">{VALUATION_SOURCE_LABEL[asset.valuation_source] ?? asset.valuation_source}</dd>
          <dt className="text-muted-foreground">估值时间</dt>
          <dd className="num text-right">{asset.valuation_at ?? "无数据"}</dd>
          <dt className="text-muted-foreground">新鲜度</dt>
          <dd className="num text-right">
            {asset.valuation_status === "stale"
              ? `已过期 ${asset.stale_days ?? "—"} 天`
              : asset.stale_days == null
                ? "有效"
                : `${asset.stale_days} 天内有效`}
          </dd>
          {asset.note && (
            <>
              <dt className="text-muted-foreground">备注</dt>
              <dd className="text-right text-xs text-muted-foreground">{asset.note}</dd>
            </>
          )}
        </dl>
      ),
      evidence: <p className="text-xs text-muted-foreground">BalanceSheet.Snapshot.assets · asset_id={asset.asset_id}</p>,
      actions: (
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setDrill(null);
              openCheckin(asset.asset_id);
            }}
            data-testid={`detail-checkin-asset-${asset.asset_id}`}
            className="min-h-11 sm:min-h-9"
          >
            <FileCheck2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            盘点与凭据
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setDrill(null);
              setAssetDialog({ mode: "edit", asset });
            }}
            data-testid={`detail-edit-asset-${asset.asset_id}`}
            className="min-h-11 sm:min-h-9"
          >
            <PenLine className="size-3.5" aria-hidden="true" />
            编辑 / 归档
          </Button>
        </div>
      ),
    });
  };

  const openLiabilityDetail = (liab: Liability) => {
    const isForeign = Boolean(liab.currency && liab.currency !== "CNY");
    const fxMissing = isLiabilityFxMissing(liab);
    const LiabilityIcon = LIAB_ICON[liab.type] ?? Landmark;
    setDrill({
      selectedKey: `liability:${liab.liability_id}`,
      headerLeading: <EntityAvatar entityType="liability" entityId={liab.liability_id} fallbackQuery={liab.name} fallbackIcon={LiabilityIcon} size="lg" decorative />,
      title: `负债明细 · ${liab.name}`,
      subtitle: LIABILITY_TYPE_LABEL[liab.type] ?? liab.type,
      body: (
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">接入状态</dt>
          <dd className="text-right font-medium">{LINK_STATUS_LABEL[liab.link_status] ?? liab.link_status}</dd>
          <dt className="text-muted-foreground">当前余额 (CNY)</dt>
          <dd className="num text-right font-medium">
            {liab.link_status === "unlinked" ? (
              "未接入"
            ) : fxMissing ? (
              <Badge variant="outline" className="border-warning/50 whitespace-nowrap text-warning">
                <TriangleAlert className="size-3" strokeWidth={1.75} aria-hidden="true" />
                缺少汇率快照
              </Badge>
            ) : (
              <WalletAmount minor={liab.balance_minor} />
            )}
          </dd>
          {isForeign && liab.link_status !== "unlinked" && liab.original_balance_minor != null && (
            <>
              <dt className="text-muted-foreground">原币余额 ({liab.currency})</dt>
              <dd className="num text-right"><WalletAmount minor={liab.original_balance_minor} currency={liab.currency} /></dd>
            </>
          )}
          {isForeign && liab.link_status !== "unlinked" && liab.fx_rate_num && liab.fx_rate_den && (
            <>
              <dt className="text-muted-foreground">折算汇率快照</dt>
              <dd className="num text-right">{formatRate(liab.currency ?? "CNY", "CNY", liab.fx_rate_num, liab.fx_rate_den)}</dd>
            </>
          )}
          <dt className="text-muted-foreground">实际年化</dt>
          <dd className="num text-right"><LiabilityApr liability={liab} /></dd>
          <dt className="text-muted-foreground">未出账状态</dt>
          <dd className="text-right">{liab.unbilled_known ? "已含未出账" : "不含未出账"}</dd>
          {liab.due_on && (
            <>
              <dt className="text-muted-foreground">还款日</dt>
              <dd className="num text-right">{liab.due_on}</dd>
            </>
          )}
          {liab.note && (
            <>
              <dt className="text-muted-foreground">说明</dt>
              <dd className="text-right text-xs text-muted-foreground">{liab.note}</dd>
            </>
          )}
        </dl>
      ),
      evidence: <p className="text-xs text-muted-foreground">BalanceSheet.Snapshot.liabilities · liability_id={liab.liability_id}</p>,
      actions: (
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setDrill(null);
              setLiabilityDialog({ mode: "edit", liability: liab });
            }}
            data-testid={`detail-edit-liability-${liab.liability_id}`}
            className="min-h-11 sm:min-h-9"
          >
            <PenLine className="size-3.5" aria-hidden="true" />
            编辑 / 归档
          </Button>
        </div>
      ),
    });
  };

  const isTrulyEmptyBook = walletDeckItems.length === 0 && s.assets.length === 0 && s.liabilities.length === 0;
  const hasSnapshotMetrics = s.assets.length > 0 || s.liabilities.length > 0;

  return (
    <div className="grid min-w-0 gap-4 [&>*]:min-w-0" data-testid="balance-page">
      <div aria-live="polite" aria-atomic="true" className={feedback ? "" : "sr-only"}>
        {feedback && (
          <div
            role="status"
            data-testid="balance-live-feedback"
            className="flex items-center justify-between gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
          >
            <span className="flex min-w-0 items-center gap-2">
              <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
              <span>{feedback}</span>
            </span>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setFeedback("")}
              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-positive/80 transition-colors hover:bg-positive/10 hover:text-positive focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {isTrulyEmptyBook ? (
        <div
          data-testid="balance-empty-real-state"
          className="flex min-w-0 flex-col items-center gap-4 py-2"
        >
          <WalletCardDeck
            items={walletDeckItems}
            appearances={accountAppearances.byId}
            emptyPresets={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {UNIFIED_STARTER_PRESETS.slice(0, 6).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      setWizardState({ open: true, kind: preset.kind, presetId: preset.id })
                    }
                    className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-xs font-medium text-foreground shadow-xs transition-colors hover:border-primary/40 hover:text-primary"
                  >
                    <Plus className="size-3.5 text-primary" aria-hidden="true" />
                    {preset.label}
                  </button>
                ))}
              </div>
            }
            emptyActions={
              <Button
                type="button"
                size="sm"
                onClick={() => setWizardState({ open: true, kind: "cash_account", presetId: null })}
                data-testid="balance-empty-create-asset-btn"
                className="min-h-10"
              >
                <Plus className="size-4" aria-hidden="true" />
                添加第一个账户 / 资产
              </Button>
            }
          />
        </div>
      ) : (
        <>
          <WalletCardDeck
            items={walletDeckItems}
            appearances={accountAppearances.byId}
            onTransferFrom={(acct) =>
              setTransferState({
                open: true,
                kind: "transfer",
                fromAccountId: acct.account_id,
              })
            }
            onRepayCard={(card) =>
              setTransferState({
                open: true,
                kind: "credit_card_repayment",
                toAccountId: card.account_id,
                amountMinor:
                  card.billed_minor ??
                  (card.computed_balance_minor != null ? Math.abs(card.computed_balance_minor) : null),
              })
            }
            onReconcile={(acct) => setReconcileTarget(acct)}
            onViewAsset={openAssetDetail}
            onAddAccount={() => setWizardState({ open: true, kind: "cash_account", presetId: null })}
            onOpenTransfer={() => setTransferState({ open: true, kind: "transfer" })}
          />

          {hasSnapshotMetrics && (
            <>
              {now && (
                <div id="balance-overview" className="scroll-mt-28 max-md:scroll-mt-24">
                  <KpiStrip
                    columns={4}
                    data-testid="balance-kpi-strip"
                    className="border-border bg-[color-mix(in_oklab,var(--paper)_58%,var(--card))] shadow-xs"
                  >
                    <KpiCell
                      className={cn(kpiCell, "border-b bg-[color-mix(in_oklab,var(--primary)_4%,transparent)] sm:border-r xl:border-b-0")}
                      label="净值"
                      icon={<Landmark {...kpiIcon} />}
                      value={money(now.net_worth_minor, "CNY", { whole: true })}
                      badge={
                        nwBadge?.kind === "delta" && !masked ? (
                          <DeltaBadge state={nwBadge.state} ratio={nwBadge.ratio} upIsGood />
                        ) : nwBadge?.kind === "baseline" ? (
                          <Badge
                            variant="outline"
                            data-testid="balance-baseline-stamp"
                            className="num border-border bg-background/60 font-mono text-2xs font-medium text-muted-foreground"
                          >
                            {nwBadge.label}
                          </Badge>
                        ) : undefined
                      }
                      conclusion={
                        nwBadge?.kind === "delta" ? (
                          <span className="leading-snug">
                            区间变化：
                            <span className="inline-block whitespace-nowrap">
                              结余{" "}
                              <span className="num whitespace-nowrap">
                                {masked ? PRIVACY_MASK_TEXT : money(ch.savings_minor, "CNY", { whole: true, sign: true })}
                              </span>
                            </span>
                            {" · "}
                            <span className="inline-block whitespace-nowrap">
                              市值{" "}
                              <span className="num whitespace-nowrap">
                                {masked ? PRIVACY_MASK_TEXT : money(ch.market_minor, "CNY", { whole: true, sign: true })}
                              </span>
                            </span>
                          </span>
                        ) : (
                          "首期对账基准 · 跨期后自动计算变化"
                        )
                      }
                      footnote={
                        <>
                          折旧{" "}
                          <span className="num whitespace-nowrap">
                            {masked ? PRIVACY_MASK_TEXT : money(-ch.depreciation_minor, "CNY", { whole: true })}
                          </span>{" "}
                          · 资产 − 负债，自用资产计入净值
                        </>
                      }
                    />
                    <KpiCell
                      className={cn(kpiCell, "border-b xl:border-r xl:border-b-0")}
                      label="资产"
                      icon={<Wallet {...kpiIcon} />}
                      value={money(now.assets_minor, "CNY", { whole: true })}
                      badge={
                        staleAssets.length > 0 ? (
                          <Badge variant="outline" className="border-warning/50 bg-warning-bg/60 text-warning">
                            {staleAssets.length} 项估值过期
                          </Badge>
                        ) : undefined
                      }
                      conclusion={
                        <div className="flex flex-col gap-1.5">
                          <span>
                            其中可随时动用{" "}
                            <span className="num whitespace-nowrap">
                              {masked ? PRIVACY_MASK_TEXT : money(now.liquid_minor, "CNY", { whole: true })}
                            </span>
                          </span>
                          {liquidRatio != null && !masked && (
                            <div className="flex flex-col gap-1" data-testid="balance-liquidity-scale">
                              <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                <div
                                  className="h-full rounded-full bg-primary/80"
                                  style={{ width: `${liquidRatio * 100}%` }}
                                />
                              </div>
                              <div className="num flex items-center justify-between font-mono text-[11px] font-normal text-foreground/75">
                                <span>0%</span>
                                <span>
                                  流动占比 {percent(liquidRatio, 1)}
                                </span>
                                <span>100%</span>
                              </div>
                            </div>
                          )}
                        </div>
                      }
                      footnote={
                        staleAssets.length > 0
                          ? `${staleAssets.map((x) => `${x.name}过期 ${x.stale_days} 天`).join("、")}，按最后一次估值算`
                          : "每项都标估值来源与时间"
                      }
                    />
                    <KpiCell
                      className={cn(kpiCell, "border-b sm:border-r sm:border-b-0")}
                      label="负债"
                      icon={<Building2 {...kpiIcon} />}
                      value={money(now.liabilities_minor, "CNY", { whole: true })}
                      badge={unlinked.length ? <StatusBadge status="anomaly" reason={null} /> : undefined}
                      conclusion={unlinked.length ? `${unlinked.map((l) => l.name).join("、")}未接入：不知道 ≠ 0` : "全部已接入"}
                      footnote={
                        <>
                          短期负债{" "}
                          <span className="num whitespace-nowrap">
                            {masked ? PRIVACY_MASK_TEXT : money(now.short_term_minor, "CNY", { whole: true })}
                          </span>{" "}
                          · 月供{" "}
                          <span className="num whitespace-nowrap">
                            {masked ? PRIVACY_MASK_TEXT : money(now.debt_service_minor)}
                          </span>
                        </>
                      }
                    />
                    <KpiCell
                      className={kpiCell}
                      label="四项健康指标"
                      icon={<HeartPulse {...kpiIcon} />}
                      badge={
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-2xs font-medium",
                            now.worst === "green"
                              ? "border-positive/40 bg-positive-bg text-positive"
                              : now.worst === "yellow"
                                ? "border-warning/45 bg-warning-bg text-warning"
                                : now.worst === "red"
                                  ? "border-negative/45 bg-negative-bg text-negative"
                                  : "border-border text-muted-foreground",
                          )}
                        >
                          {now.worst === "green"
                            ? "安全区"
                            : now.worst === "yellow"
                              ? "需留意"
                              : now.worst === "red"
                                ? "预警区"
                                : "待补充"}
                        </Badge>
                      }
                      value={
                        now.worst === "green"
                          ? "全绿"
                          : now.worst === "yellow"
                            ? "有黄"
                            : now.worst === "red"
                              ? "有红"
                              : "待补充"
                      }
                      conclusion={
                        s.health.length >= 3
                          ? `买车后 ${s.health[1]?.metrics.worst === "yellow" ? "进黄区" : "仍健康"} · 买房后 ${s.health[2]?.metrics.worst === "yellow" ? "进黄区" : "仍健康"}`
                          : "按当前资产与负债估算"
                      }
                      footnote="按当前顺序估算，不含收益与市值变动"
                    />
                  </KpiStrip>
                </div>
              )}

              {(() => {
                const trendCard = (
                  <Section
                    anchorId="balance-trend"
                    size={sparseTrend ? "sm" : cardSize}
                    className={cn(
                      !(sparseTrend && !masked) && "xl:col-span-2",
                      (sparseTrend || masked) &&
                        "w-full min-h-0 gap-2 [&_[data-slot=card-header]>div:first-child]:min-w-32",
                      !(sparseTrend && !masked) && (sparseTrend || masked) && "self-start",
                    )}
                    title="净值曲线"
                    icon={ChartLine}
                    description={sparseTrend || masked ? undefined : "资产按类别叠在 0 上方，负债画在下方。可切换时间和计算口径，查看盘点节点。"}
                    action={snapshotAction}
                  >
                    <NetWorthChart
                      points={s.net_worth_series}
                      dataset={dataset}
                      highlightedClass={highlightedAssetClass}
                    />
                  </Section>
                );
                const allocationCard = (
                  <Section
                    size={cardSize}
                    className={sparseTrend && !masked ? "self-start" : undefined}
                    title={<span className="max-md:text-balance">资产构成与币种敞口</span>}
                    icon={ChartNoAxesCombined}
                    description="可切换「按资产类别」对比 12 个月变化，或「按币种敞口」核对原币余额与折算汇率快照"
                    action={
                      s.assets.length > 0 ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="max-md:min-h-11"
                          onClick={() => {
                            const asset = s.assets[0];
                            if (asset) openAssetDetail(asset);
                          }}
                        >
                          看估值
                        </Button>
                      ) : undefined
                    }
                  >
                    {masked ? hiddenChart : <AllocationCompare
                      series={s.net_worth_series}
                      currencyExposure={s.currency_exposure}
                      assets={s.assets}
                      liabilities={s.liabilities}
                      highlightedClass={highlightedAssetClass}
                      onHoverClass={setHighlightedAssetClass}
                    />}
                  </Section>
                );
                const bridgeCard = (
                  <Section
                    anchorId="balance-attribution"
                    size={sparseTrend ? "sm" : cardSize}
                    title="净值变动归因 · 财富桥"
                    icon={ArrowRightLeft}
                    description={sparseTrend ? undefined : "查看储蓄、市值、折旧和负债对净值的影响"}
                  >
                    {masked ? hiddenChart : <NetWorthBridgeChart bridge={bridge} />}
                  </Section>
                );
                if (sparseTrend && !masked) {
                  return (
                    <div className="ys-dock-stack-grid grid gap-4 xl:grid-cols-3">
                      <div className="flex min-w-0 flex-col gap-4 xl:col-span-2">
                        {trendCard}
                        {bridgeCard}
                      </div>
                      {allocationCard}
                    </div>
                  );
                }
                return (
                  <>
                    <div className="ys-dock-stack-grid grid gap-4 xl:grid-cols-3">
                      {trendCard}
                      {allocationCard}
                    </div>
                    {bridgeCard}
                  </>
                );
              })()}

              {s.health.some((h) => h.metrics.worst !== "unavailable") && (
                <Section
                  size={cardSize}
                  title={s.health.length >= 3 ? "健康指标 · 现在 / 买车后 / 买房后" : "健康指标 · 当前状态"}
                  icon={HeartPulse}
                  description="刻度为常见参考阈值与经验上限，按当前资产与负债顺序估算，不含收益与市值变动"
                  contentClassName="grid gap-x-8 gap-y-6 md:grid-cols-2"
                >
                  {masked ? hiddenChart : <>
                    <HealthGauge title="负债率" formula="负债 ÷ 资产" format={(v) => percent(v, 1)} green={0.5} red={0.7} max={1} points={gauge("debt_ratio")} />
                    <HealthGauge title="月供收入比" formula="每月要还 ÷ 税后到手" format={(v) => percent(v, 1)} green={0.3} red={0.5} max={0.8} points={gauge("dti")} />
                    <HealthGauge title="应急金" formula="未划拨现金 ÷ (月支出 + 月供)" format={(v) => `${v.toFixed(1)} 个月`} green={6} red={3} higherIsBetter max={12} points={gauge("emergency_months")} />
                    <HealthGauge title="流动性比例" formula="未划拨现金 ÷ 短期负债" format={(v) => `${v.toFixed(1)} 倍`} green={2} red={1} higherIsBetter max={10} points={gauge("liquidity_ratio")} />
                  </>}
                </Section>
              )}
            </>
          )}
        </>
      )}

      <section id="balance-wallet" data-testid="balance-wallet" aria-labelledby="balance-wallet-title" className="grid min-w-0 gap-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="balance-wallet-title" className="text-base font-semibold">账户余额</h2>
            <p className="text-xs text-muted-foreground">日常账户、信用卡与投资账户集中查看，支持转账、还款与余额校准。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="accounts-open-transfer-btn"
              onClick={() => setTransferState({ open: true, kind: "transfer" })}
            >
              <ArrowRightLeft className="size-3.5" aria-hidden="true" />
              转账 / 还款
            </Button>
          </div>
        </header>
        {accounts.error ? <LoadError error={accounts.error} onRetry={accounts.reload} layout="compact" />
          : accounts.loading ? <Skeleton className="h-44 w-full rounded-2xl" aria-label="正在读取账户" />
          : (
            <>
              <SpatialAccountsGrid
                items={
                  gridBalances ??
                  wallet.map((w) => ({
                    account_id: w.account.account_id,
                    name: w.account.name,
                    account_type: w.account.account_type,
                    institution: w.account.institution,
                    currency: w.account.currency,
                    last4: masked ? null : w.account.last4,
                    card_network: w.account.card_network,
                    status: w.account.status,
                    computed_balance_minor: w.balanceMinor,
                    billed_minor: w.statements[0]?.billed_minor ?? null,
                    unbilled_minor: w.statements[0]?.unbilled_minor ?? null,
                  }))
                }
                onTransferFrom={(acct) =>
                  setTransferState({
                    open: true,
                    kind: "transfer",
                    fromAccountId: acct.account_id,
                  })
                }
                onRepayCard={(card) =>
                  setTransferState({
                    open: true,
                    kind: "credit_card_repayment",
                    toAccountId: card.account_id,
                    amountMinor: card.billed_minor ?? (card.computed_balance_minor != null ? Math.abs(card.computed_balance_minor) : null),
                  })
                }
                onReconcile={(acct) => setReconcileTarget(acct)}
              />
            </>
          )}
      </section>

      <div id="balance-holdings" className="grid scroll-mt-28 gap-4 xl:grid-cols-2 max-md:scroll-mt-24">
        <Section
          size={cardSize}
          title={`资产 · ${s.assets.length} 项`}
          icon={Wallet}
          description={`每一项都带估值来源与时间；过期的标出来，不悄悄当最新 · ${isMobile ? "点一行管理估值、编辑或归档" : "点按或回车查看详情、盘点凭证与编辑"}`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11 sm:min-h-8"
                onClick={() => openCheckin(null)}
                disabled={s.assets.length === 0}
                data-testid="balance-checkin-btn"
              >
                快速盘点
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11 sm:min-h-8"
                onClick={() => setAssetDialog({ mode: "create" })}
                data-testid="balance-create-asset-btn"
              >
                <Plus className="size-4" aria-hidden="true" />
                新建资产
              </Button>
            </div>
          }
        >
          {s.assets.length === 0 ? (
            <EmptyState
              variant="no_data"
              icon={Wallet}
              title="暂无资产记录"
              description="点击「新建资产」录入第一项资产。"
              layout="compact"
            />
          ) : isMobile ? (
            <ul role="list" aria-label="资产清单" data-testid="balance-assets-list" className="flex flex-col divide-y divide-border">
              {s.assets.map((a) => (
                <AssetRow
                  key={a.asset_id}
                  a={a}
                  selected={drill?.selectedKey === `asset:${a.asset_id}`}
                  onOpen={() => openAssetDetail(a)}
                />
              ))}
            </ul>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs text-muted-foreground">名称</TableHead>
                  <TableHead className="text-xs text-muted-foreground">类别</TableHead>
                  <TableHead className="text-xs text-muted-foreground">估值来源</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">估值</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.assets.map((a) => {
                  const Icon = ASSET_ICON[a.asset_class] ?? Wallet;
                  const isForeign = Boolean(a.currency && a.currency !== "CNY");
                  const isFxUnavailable = isForeign && a.valuation_status === "unavailable";
                  const isSelected = drill?.selectedKey === `asset:${a.asset_id}`;
                  return (
                    <TableRow
                      key={a.asset_id}
                      tabIndex={0}
                      data-selected={isSelected ? "true" : undefined}
                      onClick={() => openAssetDetail(a)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openAssetDetail(a);
                        }
                      }}
                      className={cn(
                        "h-11 cursor-pointer transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
                        isSelected && "ys-selected-table-row",
                      )}
                    >
                      <TableCell className="max-w-48 font-medium whitespace-normal">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>{a.name}</span>
                              {isSelected && (
                                <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-medium">
                                  检视中
                                </Badge>
                              )}
                              {isForeign && (
                                <Badge variant="outline" className="h-4 px-1 font-mono text-2xs font-normal">
                                  {a.currency}
                                </Badge>
                              )}
                            </div>
                            <div className="text-xs font-normal text-muted-foreground">{a.liquidity}</div>
                          </div>
                          <RowPrint merchant={a.name} icon={Icon} />
                        </div>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{ASSET_CLASS_LABEL[a.asset_class] ?? a.asset_class}</TableCell>
                      <TableCell className="text-xs whitespace-normal text-muted-foreground">
                        {VALUATION_SOURCE_LABEL[a.valuation_source] ?? a.valuation_source}
                        {a.valuation_at && <span className="num"> · {a.valuation_at.slice(5)}</span>}
                        {a.valuation_status === "stale" && (
                          <Badge variant="outline" className="mt-1 flex w-fit border-warning/50 text-warning">
                            <TriangleAlert className="size-3" strokeWidth={1.75} aria-hidden="true" />
                            过期 {a.stale_days} 天
                          </Badge>
                        )}
                        {isFxUnavailable && (
                          <Badge variant="outline" className="mt-1 flex w-fit border-warning/50 text-warning">
                            <TriangleAlert className="size-3" strokeWidth={1.75} aria-hidden="true" />
                            缺汇率快照
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-col items-end">
                          {isFxUnavailable ? (
                            <span className="text-xs font-medium text-warning">待折算</span>
                          ) : (
                            <MoneyCell minor={a.market_value_minor} whole />
                          )}
                          {isForeign && a.original_value_minor != null && (
                            <span className="num text-2xs text-muted-foreground">
                              <WalletAmount minor={a.original_value_minor} currency={a.currency} />
                            </span>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Section>

        <Section
          size={cardSize}
          title={`负债 · ${s.liabilities.length} 项`}
          icon={Building2}
          description={`信用卡标是否含未出账；没接入的写「未接入」，不当 0 · ${isMobile ? "点一行查看或编辑" : "点按或回车查看详情与编辑"}`}
          action={
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11 sm:min-h-8"
              onClick={() => setLiabilityDialog({ mode: "create" })}
              data-testid="balance-create-liability-btn"
            >
              <Plus className="size-4" aria-hidden="true" />
              新建负债
            </Button>
          }
        >
          {s.liabilities.length === 0 ? (
            <EmptyState
              variant="no_data"
              icon={Building2}
              title="暂无负债记录"
              description="如有信用卡、花呗或按揭贷款，可点击「新建负债」登记。"
              layout="compact"
            />
          ) : isMobile ? (
            <ul role="list" aria-label="负债清单" data-testid="balance-liabilities-list" className="flex flex-col divide-y divide-border">
              {s.liabilities.map((l) => (
                <LiabilityRow
                  key={l.liability_id}
                  l={l}
                  selected={drill?.selectedKey === `liability:${l.liability_id}`}
                  onOpen={() => openLiabilityDetail(l)}
                />
              ))}
            </ul>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs text-muted-foreground">名称</TableHead>
                  <TableHead className="text-xs text-muted-foreground">类型</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">实际年化</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">余额</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.liabilities.map((l) => {
                  const LiabilityIcon = LIAB_ICON[l.type] ?? Landmark;
                  const isForeign = Boolean(l.currency && l.currency !== "CNY");
                  const isSelected = drill?.selectedKey === `liability:${l.liability_id}`;
                  return (
                    <TableRow
                      key={l.liability_id}
                      tabIndex={0}
                      data-selected={isSelected ? "true" : undefined}
                      onClick={() => openLiabilityDetail(l)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openLiabilityDetail(l);
                        }
                      }}
                      className={cn(
                        "h-11 cursor-pointer transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
                        isSelected && "ys-selected-table-row",
                      )}
                    >
                      <TableCell className="max-w-48 font-medium whitespace-normal">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>{l.name}</span>
                              {isSelected && (
                                <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-medium">
                                  检视中
                                </Badge>
                              )}
                              {isForeign && (
                                <Badge variant="outline" className="h-4 px-1 font-mono text-2xs font-normal">
                                  {l.currency}
                                </Badge>
                              )}
                            </div>
                            {l.note && <div className="text-xs font-normal text-muted-foreground">{l.note}</div>}
                          </div>
                          <RowPrint merchant={l.name} icon={LiabilityIcon} />
                        </div>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{LIABILITY_TYPE_LABEL[l.type] ?? l.type}</TableCell>
                      <TableCell className="num text-right text-muted-foreground">
                        <LiabilityApr liability={l} />
                      </TableCell>
                      <TableCell className="text-right">
                        {l.link_status === "unlinked" ? (
                          <span className="inline-flex items-center gap-1 text-xs text-warning">
                            <Plug className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                            未接入
                          </span>
                        ) : (
                          <span className="flex flex-col items-end gap-0.5">
                            {isLiabilityFxMissing(l) ? (
                              <Badge variant="outline" className="w-fit border-warning/50 whitespace-nowrap text-warning">
                                <TriangleAlert className="size-3" strokeWidth={1.75} aria-hidden="true" />
                                缺少汇率快照
                              </Badge>
                            ) : (
                              <MoneyCell minor={l.balance_minor} />
                            )}
                            {isForeign && l.original_balance_minor != null && (
                              <span className="num text-2xs text-muted-foreground">
                                <WalletAmount minor={l.original_balance_minor} currency={l.currency} />
                              </span>
                            )}
                            {!l.unbilled_known && <span className="text-xs text-warning">不含未出账</span>}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Section>
      </div>

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        headerLeading={drill?.headerLeading}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        evidence={drill?.evidence}
        actions={drill?.actions}
        navigation={(() => {
          if (drill?.selectedKey?.startsWith("asset:") && s.assets.length > 1) {
            const idx = s.assets.findIndex((a) => `asset:${a.asset_id}` === drill.selectedKey);
            if (idx >= 0) {
              return {
                index: idx,
                total: s.assets.length,
                prevLabel: "上一项资产",
                nextLabel: "下一项资产",
                onPrev: () => {
                  const prev = s.assets[idx - 1];
                  if (prev) openAssetDetail(prev);
                },
                onNext: () => {
                  const next = s.assets[idx + 1];
                  if (next) openAssetDetail(next);
                },
              };
            }
          }
          if (drill?.selectedKey?.startsWith("liability:") && s.liabilities.length > 1) {
            const idx = s.liabilities.findIndex((l) => `liability:${l.liability_id}` === drill.selectedKey);
            if (idx >= 0) {
              return {
                index: idx,
                total: s.liabilities.length,
                prevLabel: "上一项负债",
                nextLabel: "下一项负债",
                onPrev: () => {
                  const prev = s.liabilities[idx - 1];
                  if (prev) openLiabilityDetail(prev);
                },
                onNext: () => {
                  const next = s.liabilities[idx + 1];
                  if (next) openLiabilityDetail(next);
                },
              };
            }
          }
          return undefined;
        })()}
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>

      <ValuationCheckinSheet
        open={checkinOpen}
        onClose={() => {
          setCheckinOpen(false);
          setCheckinAssetId(null);
        }}
        assets={s.assets}
        asOfDate={asOfDate}
        dataset={dataset}
        initialAssetId={checkinAssetId}
        onUpdated={() => sheet.reload()}
      />

      <UnifiedAccountWizard
        open={wizardState.open}
        dataset={dataset}
        asOfDate={asOfDate}
        initialKind={wizardState.kind}
        initialPresetId={wizardState.presetId}
        onClose={() => setWizardState({ open: false })}
        onSuccess={handleWriteSuccess}
      />

      <TransferDialog
        open={transferState.open}
        initialFromAccountId={transferState.fromAccountId}
        initialToAccountId={transferState.toAccountId}
        initialAmountMinor={transferState.amountMinor}
        initialKind={transferState.kind}
        asOfDate={asOfDate}
        onClose={() => setTransferState({ open: false })}
        onSuccess={(msg) => {
          handleWriteSuccess(msg);
          accounts.reload();
        }}
      />

      {reconcileTarget && (
        <AccountReconcileDialog
          open
          accountId={reconcileTarget.account_id}
          accountName={reconcileTarget.name}
          currency={reconcileTarget.currency || "CNY"}
          currentComputedMinor={reconcileTarget.computed_balance_minor}
          asOfDate={asOfDate}
          onClose={() => setReconcileTarget(null)}
          onSuccess={(msg) => {
            setReconcileTarget(null);
            handleWriteSuccess(msg);
            accounts.reload();
          }}
        />
      )}

      <AssetFormDialog
        mode={assetDialog?.mode ?? "create"}
        open={assetDialog != null}
        asset={assetDialog?.asset ?? null}
        dataset={dataset}
        asOfDate={asOfDate}
        onClose={() => setAssetDialog(null)}
        onSuccess={handleWriteSuccess}
      />

      <LiabilityFormDialog
        mode={liabilityDialog?.mode ?? "create"}
        open={liabilityDialog != null}
        liability={liabilityDialog?.liability ?? null}
        dataset={dataset}
        onClose={() => setLiabilityDialog(null)}
        onSuccess={handleWriteSuccess}
      />
    </div>
  );
}
