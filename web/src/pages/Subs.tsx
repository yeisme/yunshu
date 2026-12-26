import { RowPrint } from "@/components/yunshu/RowPrint";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  PenLine,
  Plus,
  Receipt,
  Repeat,
  Search,
  X,
  Ban,
  CircleHelp,
  Ellipsis,
} from "@/lib/ink-icons";
import {
  CalendarRange,
  ChartGantt,
  Hourglass,
  ListChecks,
  OctagonAlert,
  PauseCircle,
  Rows3,
  ImagePlus,
} from "lucide-react";
import { BalanceSheet, FX, Ledger, type EntryRow, type SubscriptionSnapshot } from "@/mygo";
import { invalidateQueryCache, useGo, useWorkspace } from "@/lib/go";
import { readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { addDays, addMonths, money, mmdd, relDays, daysBetween } from "@/lib/format";
import {
  cadenceText,
  deriveSubscriptions,
  forecastSummary,
  type BillingPeriod,
  type Lifecycle,
  type Subscription,
} from "@/lib/derive/subscriptions";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Panel, formatList } from "@/components/yunshu/kit";
import { GhostDeck } from "@/components/yunshu/objects";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { EntityIconPicker } from "@/components/yunshu/EntityIconPicker";
import {
  appearanceToDraft,
  getCachedAppearance,
  upsertAppearance,
  useEntityAppearances,
  type AppearanceDraft,
} from "@/lib/appearance-service";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { LifecycleGantt } from "@/components/yunshu/charts/LifecycleGantt";
import { ForecastBars, ForecastLegend, hasForecastBarChart } from "@/components/yunshu/charts/ForecastBars";
import { SubscriptionCalendarView } from "@/components/yunshu/charts/SubscriptionCalendarView";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { Sparkline } from "@/components/yunshu/charts/Sparkline";
import { SvgChartTooltip } from "@/components/yunshu/charts/InteractiveSvgPrimitives";
import { ChartFloatingTooltip, useContainerWidth } from "@/components/yunshu/charts/shared";
import { SubscriptionChargeCharts } from "@/components/yunshu/charts/SubscriptionChargeCharts";
import {
  SubscriptionTicketHero,
  SubscriptionFullscreenDeck,
  SubscriptionActionDialog,
  SubscriptionFormDialog,
  useSubscriptionSnapshots,
} from "@/components/yunshu/subscription";
import { SubscriptionRenewals } from "@/components/yunshu/subscription/SubscriptionRenewals";
import { createScrubChannel } from "@/components/yunshu/subscription/scrub-channel";
import { SubscriptionBookDialog } from "@/components/yunshu/subscription/SubscriptionBookDialog";
import { extractDateOnly } from "@/components/yunshu/shared/form-utils";
import { EVENT_OPEN_CREATE_SUB } from "@/lib/shortcuts";
import { navigateToPlanningTimeline } from "@/lib/timeline-events";
import { useIsMobile } from "@/lib/use-mobile";
import { buildAccountCoverage, buildDeckTickets, buildMonthSplit, knownCycle, snapshotForecasts } from "@/lib/derive/subscription-deck";
import { useAccounts } from "@/components/yunshu/account/account-service";
import { formatCurrencyAmount } from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";

type Kind = "subscription" | "bill" | "all";
type Flag = "any" | "trial" | "after_cancel" | "price_up" | "manual" | "unknown";
type CadenceFilter = "all" | "monthly" | "quarterly" | "yearly" | "weekly" | "half_yearly";
type SubStatusFilter = "all" | "active" | "trial" | "cancelled_pending_end" | "stopped";
type SubSortBy = "next_renewal" | "monthly" | "merchant";

interface CadenceBucket {
  id: Exclude<CadenceFilter, "all">;
  label: string;
  color: string;
  monthlyMinor: number;
  count: number;
}

/** 最大余数法只分配整数标签。用分做整数除法，余数相同时沿用图例顺序。 */
export function cadenceShares(buckets: readonly CadenceBucket[]) {
  const positive = buckets.filter(({ monthlyMinor }) => Number.isSafeInteger(monthlyMinor) && monthlyMinor > 0);
  const total = positive.reduce((sum, bucket) => sum + BigInt(bucket.monthlyMinor), 0n);
  let left = 0;
  let missing = 100;
  const segments = positive.map((bucket) => {
    const scaled = BigInt(bucket.monthlyMinor) * 100n;
    const percent = Number(scaled / total);
    const start = left;
    left += bucket.monthlyMinor;
    missing -= percent;
    return {
      ...bucket,
      percent,
      remainder: scaled % total,
      x: start / Number(total) * 100,
      width: bucket.monthlyMinor / Number(total) * 100,
    };
  });
  const byRemainder = [...segments].sort((a, b) => Number(b.remainder - a.remainder));
  for (const segment of byRemainder.slice(0, missing)) segment.percent++;
  return segments;
}

export function CadenceBreakdown({
  buckets, selected, onSelect,
}: {
  buckets: readonly CadenceBucket[];
  selected: CadenceFilter;
  onSelect: (id: CadenceBucket["id"]) => void;
}) {
  const { masked } = usePrivacy();
  const [hovered, setHovered] = useState<CadenceBucket["id"] | null>(null);
  const [barRef, measuredWidth] = useContainerWidth();
  const segments = cadenceShares(buckets).map((segment) => ({
    ...segment,
    caption: `${segment.label} (${segment.count})`,
    share: `${segment.percent}%`,
    amount: masked ? PRIVACY_MASK_TEXT : `${money(segment.monthlyMinor)}/月`,
  }));
  if (!segments.length) return null;
  const current = segments.find((segment) => segment.id === hovered);
  const highlight = current?.id ?? selected;
  return (
    <div className="min-w-0 space-y-2.5" role="group" aria-label="按计费周期筛选下方订阅清单">
      <div ref={barRef} className="relative">
        {current && (
          <ChartFloatingTooltip
            xPct={current.x + current.width / 2}
            aboveContainer
            edgePadding={0}
            data-testid="stacked-ratio-bar-tooltip"
          >
            <SvgChartTooltip title={current.caption} value={current.share} subtitle={current.amount} live={false} />
          </ChartFloatingTooltip>
        )}
        <svg
          viewBox="0 0 100 10"
          preserveAspectRatio="none"
          className="block h-2.5 w-full overflow-hidden rounded-full"
          aria-hidden="true"
          onMouseLeave={() => setHovered(null)}
        >
          {segments.map((segment) => (
            <rect
              key={segment.id}
              x={segment.x}
              width={segment.width}
              height={10}
              fill={segment.color}
              opacity={highlight === "all" || highlight === segment.id ? 1 : 0.42}
              className="ys-svg-transition cursor-pointer"
              onMouseEnter={() => setHovered(segment.id)}
              onClick={() => onSelect(segment.id)}
            />
          ))}
          {segments.slice(1).map((segment, index) => {
            // 接缝居中覆盖真实交界，两侧都有接缝的窄段仍至少保留一半颜色。
            const narrowerPx = Math.min(segments[index]!.width, segment.width) / 100 * (measuredWidth || 280);
            return (
              <line
                key={`seam-${segment.id}`}
                x1={segment.x}
                x2={segment.x}
                y1={0}
                y2={10}
                stroke="var(--ledger-canvas)"
                strokeWidth={Math.min(2, narrowerPx / 2)}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            );
          })}
        </svg>
      </div>
      <div className="flex flex-col gap-0.5" data-testid="subs-cadence-legend">
        {segments.map((segment) => (
          <button
            key={segment.id}
            type="button"
            data-testid={`subs-cadence-${segment.id}`}
            aria-label={`按${segment.label}筛选下方订阅清单，${segment.count} 项，${segment.amount}，占比 ${segment.share}`}
            aria-pressed={selected === segment.id}
            onClick={() => onSelect(segment.id)}
            onMouseEnter={() => setHovered(segment.id)}
            onMouseLeave={() => setHovered(null)}
            onFocus={() => setHovered(segment.id)}
            onBlur={() => setHovered(null)}
            className="grid min-h-8 w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto_3rem] items-center gap-x-3 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-pressed:bg-[var(--ledger-selected)] aria-pressed:text-foreground max-md:min-h-9"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: segment.color }} />
              <span className="truncate font-medium text-foreground">{segment.caption}</span>
            </span>
            <span className="num whitespace-nowrap text-right text-muted-foreground">{segment.amount}</span>
            <span className="num text-right font-medium text-foreground">{segment.share}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function filterLifecycleSubscriptions(
  subs: readonly Subscription[],
  filters: {
    flag: Flag;
    cadence: CadenceFilter;
    status: SubStatusFilter;
    search: string;
  },
): Subscription[] {
  const normalizedSearch = filters.search.trim().toLowerCase();
  return subs.filter((s) => {
    if (!hasFlag(s, filters.flag)) return false;
    if (filters.cadence !== "all" && s.billing_period !== filters.cadence) return false;
    if (filters.status === "active" && s.lifecycle_status !== "active") return false;
    if (filters.status === "trial" && s.lifecycle_status !== "trial") return false;
    if (filters.status === "cancelled_pending_end" && s.lifecycle_status !== "cancelled_pending_end") return false;
    if (filters.status === "stopped" && s.lifecycle_status !== "ended" && s.lifecycle_status !== "suspected_stopped") return false;
    if (!normalizedSearch) return true;
    const haystack = [s.merchant_name, s.plan_name ?? "", s.note ?? ""].join(" ").toLowerCase();
    return haystack.includes(normalizedSearch);
  });
}

export function focusSubscriptionsList(
  doc: Document | null = typeof document !== "undefined" ? document : null,
  win: Window | null = typeof window !== "undefined" ? window : null,
): HTMLElement | null {
  if (!doc) return null;
  const target = doc.getElementById("subs-all-heading") ?? doc.getElementById("subs-all");
  if (!target) return null;
  const reduceMotion =
    typeof win?.matchMedia === "function" &&
    win.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView?.({
    behavior: reduceMotion ? "auto" : "smooth",
    block: "start",
  });
  target.focus?.({ preventScroll: true });
  return target;
}

const PER_YEAR: Partial<Record<BillingPeriod, number>> = {
  weekly: 52,
  monthly: 12,
  quarterly: 4,
  half_yearly: 2,
  yearly: 1,
};

const PERIOD_DAYS: Partial<Record<BillingPeriod, number>> = {
  weekly: 7,
  monthly: 30,
  quarterly: 91,
  half_yearly: 182,
  yearly: 365,
};

function normalizeBillingPeriod(p: string): BillingPeriod {
  if (["weekly", "monthly", "quarterly", "half_yearly", "yearly", "irregular", "unknown"].includes(p)) {
    return p as BillingPeriod;
  }
  return "unknown";
}

function normalizeLifecycle(s: string): Lifecycle {
  if (["trial", "active", "cancelled_pending_end", "suspected_stopped", "ended"].includes(s)) {
    return s as Lifecycle;
  }
  return "active";
}

function toSnapshotFromSub(s: Subscription, persisted?: SubscriptionSnapshot): SubscriptionSnapshot {
  if (persisted) return persisted;
  return {
    subscription_id: s.subscription_id,
    account_id: null,
    source_id: "src_manual_subscriptions",
    merchant_name: s.merchant_name,
    plan_name: s.plan_name,
    price_minor: s.price_minor,
    currency: s.currency || "CNY",
    billing_period: s.billing_period,
    next_renewal_at: s.next_renewal_at,
    lifecycle_status: s.lifecycle_status,
    revision: 1,
    updated_at: null,
  };
}

// The legacy cadence detector assumes one currency per input sequence.
function deriveByCurrency(rows: EntryRow[], asOf: string, earliest: string | null) {
  const groups = new Map<string, EntryRow[]>([["CNY", []]]);
  for (const entry of rows) {
    const currency = entry.currency || "CNY";
    const group = groups.get(currency) ?? [];
    group.push(entry);
    groups.set(currency, group);
  }
  const result: ReturnType<typeof deriveSubscriptions> = { subs: [], irregular: [] };
  for (const [currency, group] of groups) {
    const derived = deriveSubscriptions(group, { asOf, earliest });
    result.subs.push(...derived.subs.map(sub => currency === "CNY" ? sub : { ...sub, currency, subscription_id: sub.subscription_id + "-" + currency }));
    result.irregular.push(...derived.irregular);
  }
  return result;
}

function snapshotToManualSubscription(snap: SubscriptionSnapshot, asOf: string): Subscription {
  const period = normalizeBillingPeriod(snap.billing_period);
  const lifecycle = normalizeLifecycle(snap.lifecycle_status);
  const nextDate = extractDateOnly(snap.next_renewal_at) || null;
  const perYear = PER_YEAR[period];
  const annualized = perYear != null && snap.price_minor != null ? snap.price_minor * perYear : null;
  const monthly = annualized != null ? Math.round(annualized / 12) : null;
  const stopped = lifecycle === "ended" || lifecycle === "suspected_stopped";
  const forecasts = snapshotForecasts(snap, asOf);

  return {
    subscription_id: snap.subscription_id,
    merchant_name: snap.merchant_name,
    plan_name: snap.plan_name,
    category_id: "cat_subscription",
    kind: "subscription",
    currency: snap.currency || "CNY",
    price_minor: snap.price_minor,
    billing_period: period,
    period_days: PERIOD_DAYS[period] ?? null,
    started_on: asOf || null,
    started_at_earliest_record: false,
    trial_until: lifecycle === "trial" ? nextDate : null,
    next_renewal_at: stopped ? null : nextDate,
    next_amount_minor: stopped ? null : snap.price_minor,
    cancel_effective_at: lifecycle === "ended" ? asOf : null,
    lifecycle_status: lifecycle,
    renewal: "auto",
    charges: [],
    price_changes: [],
    forecasts,
    annualized_minor: annualized,
    monthly_minor: monthly,
    variable: null,
    missed: 0,
    declared: false,
    note: null,
  };
}

function applySnapshotOverride(base: Subscription, snap: SubscriptionSnapshot, asOf: string): Subscription {
  const period = normalizeBillingPeriod(snap.billing_period);
  const lifecycle = normalizeLifecycle(snap.lifecycle_status);
  const nextDate = extractDateOnly(snap.next_renewal_at) || null;
  const stopped = lifecycle === "ended" || lifecycle === "suspected_stopped";
  const perYear = PER_YEAR[period];
  const annualized = perYear != null && snap.price_minor != null ? snap.price_minor * perYear : null;
  const monthly = annualized != null ? Math.round(annualized / 12) : null;

  return {
    ...base,
    subscription_id: snap.subscription_id,
    merchant_name: snap.merchant_name,
    plan_name: snap.plan_name,
    currency: snap.currency || base.currency,
    variable: snap.price_minor == null ? base.variable : null,
    price_minor: snap.price_minor,
    billing_period: period,
    period_days: PERIOD_DAYS[period] ?? null,
    lifecycle_status: lifecycle,
    next_renewal_at: stopped ? null : nextDate,
    next_amount_minor: stopped ? null : snap.price_minor,
    forecasts: snapshotForecasts(snap, asOf, base),
    annualized_minor: annualized,
    monthly_minor: monthly,
  };
}

/** 扣费状态的人话说法（详情抽屉用，窄屏与桌面同一口径；未知取值原样显示，不猜） */
const CHARGE_STATUS_ZH: Record<string, string> = { confirmed: "已确认", pending: "待确认" };

const hasFlag = (s: Subscription, f: Flag) =>
  f === "any" ||
  (f === "trial" && s.lifecycle_status === "trial") ||
  (f === "after_cancel" && s.charges.some((c) => c.after_cancel)) ||
  (f === "price_up" && s.price_changes.some((p) => p.to_minor > p.from_minor)) ||
  (f === "manual" && s.renewal === "manual") ||
  (f === "unknown" && (s.billing_period === "unknown" || s.billing_period === "irregular"));

/** 生命周期状态 → 图标 + 文字 + 色（不只靠颜色） */
function statusOf(s: Subscription, asOf: string): { icon: typeof CircleCheck; text: string; cls: string } {
  if (s.charges.some((c) => c.after_cancel)) return { icon: OctagonAlert, text: "已退仍扣", cls: "bg-negative-bg text-negative" };
  if (s.lifecycle_status === "trial") return { icon: Hourglass, text: `试用中 · ${relDays(daysBetween(asOf, s.trial_until ?? asOf))}到期`, cls: "bg-[color-mix(in_oklab,var(--state-info)_12%,transparent)] text-info" };
  if (s.lifecycle_status === "cancelled_pending_end") return { icon: CalendarClock, text: "待到期退订", cls: "bg-[var(--state-warning-bg)] text-warning" };
  if (s.renewal === "manual" && s.lifecycle_status === "active") return { icon: CalendarClock, text: "需手动续", cls: "bg-[var(--state-warning-bg)] text-warning" };
  if (s.lifecycle_status === "suspected_stopped") return { icon: PauseCircle, text: s.missed > 0 ? `疑似停扣（漏 ${s.missed} 期）` : "已暂停", cls: "bg-muted text-muted-foreground" };
  if (s.lifecycle_status === "ended") return { icon: Ban, text: "已退订结束", cls: "bg-muted text-muted-foreground" };
  if (s.billing_period === "unknown" || s.billing_period === "irregular") return { icon: CircleHelp, text: "周期未知", cls: "bg-muted text-muted-foreground" };
  return { icon: CircleCheck, text: "生效中", cls: "bg-positive-bg text-positive" };
}

function StatusChip({ s, asOf }: { s: Subscription; asOf: string }) {
  const st = statusOf(s, asOf);
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap", st.cls)}>
      <st.icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      {st.text}
    </span>
  );
}

/**
 * 窄屏（< md）生命周期清单的一行：整行是一个按钮（点开扣费明细），「⋯」操作菜单是并列的兄弟按钮，
 * 不把按钮嵌进按钮里（键盘与读屏都按两个独立控件处理）。
 * 「生效中」是常态，不再每行都挂一枚绿胶囊；只有试用 / 已退仍扣 / 需手动续 / 疑似停扣这类要留意的状态才亮胶囊，
 * 一眼就能从列表里挑出例外。第三行允许换行：放不下时胶囊独占一行，不把文字挤成窄柱。
 */
function SubListRow({
  s,
  asOf,
  onOpen,
  onEdit,
  onCustomizeIcon,
  onPause,
  onCancel,
}: {
  s: Subscription;
  asOf: string;
  onOpen: () => void;
  onEdit: () => void;
  onCustomizeIcon: () => void;
  onPause: () => void;
  onCancel: () => void;
}) {
  const isEnded = s.lifecycle_status === "ended";
  const canPause = s.lifecycle_status === "active" || s.lifecycle_status === "trial";
  const notable = statusOf(s, asOf).text !== "生效中";
  return (
    <li className="-mx-2 flex items-stretch px-2">
      <button
        type="button"
        onClick={onOpen}
        data-testid={`sub-card-${s.subscription_id}`}
        className="flex min-h-14 min-w-0 flex-1 flex-col gap-1.5 rounded-lg py-3 text-left transition-colors active:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        <span className="flex w-full items-start gap-3">
          <span className="flex min-w-0 flex-initial flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
              <span className={cn("min-w-0 truncate text-sm font-medium", isEnded && "text-muted-foreground line-through")}>{s.merchant_name}</span>
            </span>
            <span className="truncate text-xs text-muted-foreground">{[s.plan_name, cadenceText(s)].filter(Boolean).join(" · ")}</span>
          </span>
          <RowPrint merchant={s.merchant_name} categoryId={s.category_id} />
          <span className="flex shrink-0 flex-col items-end gap-0.5">
            <MoneyCell minor={s.monthly_minor} currency={s.currency} muted={isEnded} className="text-sm font-medium" />
            <span className="text-xs text-muted-foreground">月化</span>
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-11">
          {notable && <StatusChip s={s} asOf={asOf} />}
          <span className="num text-xs text-muted-foreground">
            {s.next_renewal_at
              ? `下次 ${mmdd(s.next_renewal_at)} · ${s.next_amount_minor == null ? "—" : formatCurrencyAmount(s.next_amount_minor, s.currency)} · ${relDays(daysBetween(asOf, s.next_renewal_at))}`
              : "不预计"}
          </span>
        </span>
      </button>
      {isEnded ? (
        <span className="-mr-2 w-10 shrink-0" aria-hidden="true" />
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              className="-mr-2 self-center text-muted-foreground"
              aria-label={`操作订阅 ${s.merchant_name}`}
              data-testid={`sub-card-actions-${s.subscription_id}`}
            >
              <Ellipsis className="size-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem className="min-h-11" data-testid={`sub-card-edit-${s.subscription_id}`} onSelect={onEdit}>
              <PenLine className="size-3.5" aria-hidden="true" />
              编辑订阅
            </DropdownMenuItem>
            <DropdownMenuItem className="min-h-11" data-testid={`sub-card-icon-${s.subscription_id}`} onSelect={onCustomizeIcon}>
              <ImagePlus className="size-3.5" aria-hidden="true" />
              自定义图标
            </DropdownMenuItem>
            {canPause && (
              <DropdownMenuItem className="min-h-11" data-testid={`sub-card-pause-${s.subscription_id}`} onSelect={onPause}>
                <PauseCircle className="size-3.5" aria-hidden="true" />
                暂停订阅
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem className="min-h-11" variant="destructive" data-testid={`sub-card-cancel-${s.subscription_id}`} onSelect={onCancel}>
              <Ban className="size-3.5" aria-hidden="true" />
              退订订阅
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

/** 详情抽屉和行内详情共用的关键事实。 */
function SubFacts({ s }: { s: Subscription }) {
  const up = s.price_changes.filter((p) => p.to_minor > p.from_minor).at(-1);
  return (
    <dl className="flex flex-wrap gap-x-4 gap-y-2 text-xs [&_dt]:text-muted-foreground [&_dd]:mt-0.5 [&_dd]:font-medium">
      <div>
        <dt>{s.started_at_earliest_record ? "开始（最早记录）" : "开始"}</dt>
        <dd className="num">{s.started_on ?? "暂无记录"}</dd>
      </div>
      <div>
        <dt>下次扣费</dt>
        <dd className="num">{s.next_renewal_at ? `${s.next_renewal_at} · ${money(s.next_amount_minor, s.currency)}` : "不预计"}</dd>
      </div>
      <div>
        <dt>月化</dt>
        <dd className="num">{money(s.monthly_minor, s.currency)}</dd>
      </div>
      <div className={up ? "basis-full" : undefined}>
        <dt>涨价</dt>
        <dd className={cn("num", up && "text-negative")}>
          {up ? `${up.date} 起 ${money(up.from_minor, s.currency)} → ${money(up.to_minor, s.currency)}${up.announced ? `（${up.source ?? "已通知"}）` : ""}` : "无记录"}
        </dd>
      </div>
      {s.cancel_effective_at && (
        <div>
          <dt>退订生效</dt>
          <dd className="num text-negative">{s.cancel_effective_at}</dd>
        </div>
      )}
    </dl>
  );
}

function SubChargeDetails({ sub }: { sub: Subscription }) {
  return (
    <details className="group rounded-lg border border-border">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 text-sm font-medium hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
        全部 {sub.charges.length} 笔明细
        <ChevronDown className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
      </summary>
      <ul className="divide-y divide-border border-t border-border px-3 text-sm">
        {sub.charges.slice().reverse().map((charge) => (
          <li key={charge.entry_id} className="flex items-baseline justify-between gap-2 py-2">
            <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="num">{charge.date}</span>
              <span className="text-xs text-muted-foreground">{CHARGE_STATUS_ZH[charge.status] ?? charge.status}</span>
              {charge.after_cancel && <span className="text-xs text-negative">退订后</span>}
              {charge.price_up && charge.status === "confirmed" && <span className="text-xs text-negative">涨价</span>}
            </span>
            <span className={cn("num shrink-0", charge.status === "pending" && "text-muted-foreground")}>{money(charge.amount_minor, sub.currency)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** 选中一行之后看单个订阅：扣费序列、下次、月化、说明与操作入口 */
function SubDetail({
  s,
  asOf,
  chargeLabel,
  onEdit,
  onBook,
  onCustomizeIcon,
  onPause,
  onCancel,
}: {
  s: Subscription;
  asOf: string;
  chargeLabel: string;
  onEdit: () => void;
  onBook: () => void;
  onCustomizeIcon: () => void;
  onPause: () => void;
  onCancel: () => void;
}) {
  const confirmed = s.charges.filter((c) => c.status === "confirmed");
  const isEnded = s.lifecycle_status === "ended";
  const canPause = s.lifecycle_status === "active" || s.lifecycle_status === "trial";
  return (
    <div className="grid gap-4 border-t border-border pt-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="flex flex-col gap-3">
        {/* 窄屏：名称整行在上，编辑 / 暂停 / 退订换到下一行并等分、放大到 36px 高，拇指好点 */}
        <div className="flex items-start justify-between gap-2 max-md:flex-wrap">
          <div className="flex min-w-0 flex-1 items-center gap-3 max-md:basis-full">
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-base font-semibold">{s.merchant_name}</span>
              <span className="truncate text-xs text-muted-foreground">
                {s.plan_name ? `${s.plan_name} · ${cadenceText(s)}` : cadenceText(s)}
              </span>
            </div>
            <RowPrint merchant={s.merchant_name} categoryId={s.category_id} />
          </div>
          {!isEnded && (
            <div className="flex shrink-0 flex-wrap items-center gap-1 max-md:w-full max-md:gap-2">
              <Button type="button" size="xs" variant="default" className="max-md:h-9 max-md:flex-1 max-md:text-sm" onClick={onBook} data-testid={`sub-book-btn-${s.subscription_id}`}>
                <CircleCheck className="size-3" aria-hidden="true" />
                记为已扣
              </Button>
              <Button type="button" size="xs" variant="outline" className="max-md:h-9 max-md:flex-1 max-md:text-sm" onClick={onCustomizeIcon}>
                <ImagePlus className="size-3" aria-hidden="true" />
                图标
              </Button>
              <Button type="button" size="xs" variant="outline" className="max-md:h-9 max-md:flex-1 max-md:text-sm" onClick={onEdit}>
                <PenLine className="size-3" aria-hidden="true" />
                编辑
              </Button>
              {canPause && (
                <Button type="button" size="xs" variant="outline" className="max-md:h-9 max-md:flex-1 max-md:text-sm" onClick={onPause}>
                  <PauseCircle className="size-3" aria-hidden="true" />
                  暂停
                </Button>
              )}
              <Button type="button" size="xs" variant="outline" className="text-negative hover:text-negative max-md:h-9 max-md:flex-1 max-md:text-sm" onClick={onCancel}>
                <Ban className="size-3" aria-hidden="true" />
                退订
              </Button>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip s={s} asOf={asOf} />
        </div>
        <SubFacts s={s} />
        {s.note && <p className="text-xs text-muted-foreground">{s.note}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-xs text-muted-foreground">{chargeLabel} · 待确认不计入</span>
        {s.charges.length === 0 ? (
          <EmptyState variant="no_data" layout="compact" title="暂无扣费记录" description="记入首笔扣费后自动生成扣费记录。" />
        ) : (
          <SubChargeDetails key={s.subscription_id} sub={s} />
        )}
        {confirmed.length >= 2 && <span className="num text-xs text-muted-foreground">已确认 {confirmed.length} 笔，合计 {money(confirmed.reduce((t, c) => t + c.amount_minor, 0), s.currency)}</span>}
      </div>
    </div>
  );
}

type TicketBookProps = ComponentProps<typeof SubscriptionTicketHero>;

function QuickTicketReader({ asOf, tickets, subscriptionsById, accountNames, onOpen, onBook, onEdit, onPause }: TicketBookProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const selected = Math.max(0, tickets.findIndex((ticket) => ticket.key === key));
  const channel = useMemo(() => createScrubChannel(tickets.map((ticket) => ticket.dayOffset)), [tickets]);
  const commit = useCallback((index: number) => {
    const ticket = tickets[index];
    // 只在切卡落定时同步提交，让卡组先完成正面复位，再接收下一次翻面。
    if (ticket) flushSync(() => setKey(ticket.key));
  }, [tickets]);
  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (open) channel.index(selected, true);
  }, [open, channel, selected]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-testid="subs-fullscreen-trigger"
        aria-haspopup="dialog"
        aria-label="全屏翻阅订阅票根"
        className="min-h-[44px] shrink-0 cursor-pointer rounded-md px-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        onClick={() => setOpen(true)}
      >
        全屏翻阅
      </button>
      {open && (
        <SubscriptionFullscreenDeck
          open={open}
          onClose={close}
          asOf={asOf}
          tickets={tickets}
          selected={selected}
          channel={channel}
          onCommit={commit}
          subscriptionsById={subscriptionsById}
          accountNames={accountNames}
          onOpenDetail={onOpen}
          onBook={onBook}
          onEdit={onEdit}
          onPause={onPause}
        />
      )}
    </>
  );
}

export function SubscriptionTicketBinder({
  expanded, onToggle, aside, children, ...book
}: TicketBookProps & {
  expanded: boolean;
  onToggle: (next: boolean) => void;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <Panel id="subs-overview" data-testid="subs-ticket-desk" className="scroll-mt-28 max-md:scroll-mt-24">
        <div
          data-testid="subs-overview-layout"
          className={cn(
            "grid items-start gap-6",
            aside && "min-[1360px]:grid-cols-[minmax(0,46rem)_minmax(20rem,1fr)]",
          )}
        >
          <div className="w-full min-w-0 max-w-[46rem]">
            {children}
            <div data-testid="subs-ticket-binder-bar" className="mt-1 flex items-center justify-between gap-3 border-t border-border-hairline pt-2">
              <button
                type="button"
                className="flex min-h-[44px] min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                data-testid="subs-deck-toggle"
                aria-expanded={expanded}
                aria-controls="subs-ticket-book"
                onClick={() => onToggle(!expanded)}
              >
                订阅票根簿
                {expanded ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
              </button>
              {!expanded && book.tickets.length > 0 && <QuickTicketReader {...book} />}
            </div>
          </div>
          {aside && (
            <aside
              data-testid="subs-cadence-aside"
              className="w-full min-w-0 max-w-[46rem] border-t border-border-hairline pt-4 min-[1360px]:max-w-none min-[1360px]:border-t-0 min-[1360px]:border-l min-[1360px]:pt-0 min-[1360px]:pl-6"
            >
              {aside}
            </aside>
          )}
        </div>
      </Panel>
      <div id="subs-ticket-book" hidden={!expanded}>
        {expanded && <SubscriptionTicketHero {...book} />}
      </div>
    </>
  );
}

export default function SubsPage() {
  const { info, version, scopeKey } = useWorkspace();
  const { masked } = usePrivacy();
  const today = useGo(() => Ledger.today(), [version], { cacheKey: "ledger.today" });
  const cutoff = today.data?.meta.as_of ?? (today.error ? info?.as_of : undefined);
  const asOf = cutoff?.slice(0, 10) ?? "";
  const entries = useLedgerRead(cutoff ? JSON.stringify([scopeKey, cutoff]) : null, async signal => {
    // Cadence, price changes and post-cancellation charges depend on the entire
    // sequence. Pending charges are shown separately in the charge history.
    const query = { as_of: cutoff, to: asOf };
    const [confirmed, pending] = await Promise.all([
      readLedgerMatches({ ...query, status: "confirmed" }, signal),
      readLedgerMatches({ ...query, status: "pending" }, signal),
    ]);
    return [...confirmed, ...pending];
  });
  const persisted = useSubscriptionSnapshots(info?.dataset, version);
  const accounts = useAccounts(info?.dataset, version);
  const balance = useGo(() => BalanceSheet.snapshot(), [version], { cacheKey: "balance.snapshot" });
  useEntityAppearances("account", version);
  useEntityAppearances("subscription", version);
  // 窄屏（< md）把生命周期清单从表格换成触屏列表；只渲染其中一套 DOM
  const isMobile = useIsMobile();

  const [kind, setKind] = useState<Kind>("subscription");
  const [flag, setFlag] = useState<Flag>("any");
  const [cadenceFilter, setCadenceFilter] = useState<CadenceFilter>("all");
  const [statusFilter, setStatusFilter] = useState<SubStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<SubSortBy>("next_renewal");
  const [viewMode, setViewMode] = useState<"gantt" | "calendar">("gantt");
  const [selected, setSelected] = useState<string | null>(null);
  const [drill, setDrill] = useState<{
    subId?: string;
    title: string;
    subtitle: string;
    headerLeading?: ReactNode;
    body: ReactNode;
    evidence?: ReactNode;
  } | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [editingSub, setEditingSub] = useState<SubscriptionSnapshot | null>(null);
  const pendingMerchant = useRef<string | null>(null);
  const [actionDialog, setActionDialog] = useState<{ action: "pause" | "cancel"; sub: SubscriptionSnapshot } | null>(null);
  const [bookTarget, setBookTarget] = useState<Subscription | null>(null);
  const [iconTarget, setIconTarget] = useState<Subscription | null>(null);
  const [iconDraft, setIconDraft] = useState<AppearanceDraft>({ icon_mode: "auto", icon_value: "", card_style: "auto" });
  const [iconSaving, setIconSaving] = useState(false);
  const [liveMsg, setLiveMsg] = useState("");
  const [ticketDeckPref, setTicketDeckPref] = useState<boolean | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const raw = window.localStorage.getItem("yunshu:subs-deck-expanded");
      if (raw === "1") return true;
      if (raw === "0") return false;
    } catch {
      // ignore storage errors
    }
    return null;
  });
  const [irregularExpanded, setIrregularExpanded] = useState(false);
  const [methodologyOpen, setMethodologyOpen] = useState(false);
  const methodologyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!methodologyOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (methodologyRef.current && !methodologyRef.current.contains(e.target as Node)) {
        setMethodologyOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMethodologyOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [methodologyOpen]);

  const openCreate = useCallback((merchantName: string | null = null) => {
    pendingMerchant.current = merchantName;
    setFormMode("create");
    setEditingSub(null);
    setFormOpen(true);
  }, []);

  useEffect(() => {
    const onOpenCreate = () => openCreate();
    window.addEventListener(EVENT_OPEN_CREATE_SUB, onOpenCreate);
    return () => window.removeEventListener(EVENT_OPEN_CREATE_SUB, onOpenCreate);
  }, [openCreate]);

  const earliest = today.data?.data.source_coverage.sources.map((s) => s.coverage_start).filter((d): d is string => !!d).sort()[0] ?? null;
  const derived = useMemo(
    () => (entries.data ? deriveByCurrency(entries.data, asOf, earliest) : null),
    [entries.data, asOf, earliest],
  );

  // 将持久化 / 预览会话订阅快照与账本推导订阅合并
  const { mergedSubs, snapshotById, irregular } = useMemo(() => {
    const snapMap = new Map<string, SubscriptionSnapshot>();
    const snapByMerchant = new Map<string, SubscriptionSnapshot>();
    for (const snap of persisted.items) {
      snapMap.set(snap.subscription_id, snap);
      snapByMerchant.set((snap.currency || "CNY") + ":" + snap.merchant_name.trim().toLowerCase(), snap);
    }

    const usedIds = new Set<string>();
    const baseList: Subscription[] = (derived?.subs ?? []).map((sub) => {
      const exact = snapMap.get(sub.subscription_id);
      const matched = exact?.currency === sub.currency ? exact
        : snapByMerchant.get(sub.currency + ":" + sub.merchant_name.trim().toLowerCase());
      if (matched) {
        usedIds.add(matched.subscription_id);
        return applySnapshotOverride(sub, matched, asOf);
      }
      return sub;
    });

    const extraManual: Subscription[] = persisted.items
      .filter((snap) => !usedIds.has(snap.subscription_id))
      .map((snap) => snapshotToManualSubscription(snap, asOf));

    return {
      mergedSubs: [...extraManual, ...baseList],
      snapshotById: snapMap,
      irregular: (derived?.irregular ?? []).filter((row) => !persisted.items.some(snap => snap.merchant_name.trim().toLowerCase() === row.merchant_name.trim().toLowerCase())),
    };
  }, [derived, persisted.items, asOf]);

  const ofKind = useMemo(() => mergedSubs.filter(s => kind === "all" || s.kind === kind), [mergedSubs, kind]);
  const subscriptionsById = useMemo(() => new Map(ofKind.map((sub) => [sub.subscription_id, sub])), [ofKind]);
  const deck = useMemo(() => buildDeckTickets(ofKind, asOf, snapshotById), [ofKind, asOf, snapshotById]);
  const month = useMemo(() => buildMonthSplit(ofKind, asOf), [ofKind, asOf]);
  const needsFx = deck.tickets.some(t => t.account_id && t.currency !== "CNY" && t.amount_minor != null);
  const fx = useGo(() => needsFx ? FX.listSnapshots("", "CNY") : Promise.resolve([]), [version, needsFx], { cacheKey: "subs.fx" });
  const coverage = useMemo(() => {
    const rates = new Map<string, NonNullable<typeof fx.data>[number]>();
    const cutoff = Date.parse(asOf + "T23:59:59.999+08:00");
    for (const rate of fx.data ?? []) {
      const time = Date.parse(rate.rate_timestamp);
      const prev = rates.get(rate.base_currency);
      if (time <= cutoff && rate.quote_currency === "CNY" && (!prev || time > Date.parse(prev.rate_timestamp))) rates.set(rate.base_currency, rate);
    }
    return buildAccountCoverage(deck.tickets, accounts.items, balance.data?.assets ?? [], rates);
  }, [deck, accounts.items, balance.data, fx.data, asOf]);
  const accountNames = useMemo(() => {
    const names = new Map(accounts.items.map(a => [a.account_id, a.name]));
    const linked = new Map<string, string>();
    for (const snap of snapshotById.values()) {
      const name = snap.account_id && names.get(snap.account_id);
      if (name) linked.set(snap.subscription_id, name);
    }
    return linked;
  }, [snapshotById, accounts.items]);
  const openEdit = (sub: Subscription) => {
    const snap = toSnapshotFromSub(sub, snapshotById.get(sub.subscription_id));
    pendingMerchant.current = null;
    setFormMode("edit");
    setEditingSub(snap);
    setFormOpen(true);
  };

  const openAction = (sub: Subscription, action: "pause" | "cancel") => {
    const snap = toSnapshotFromSub(sub, snapshotById.get(sub.subscription_id));
    setActionDialog({ action, sub: snap });
  };

  const openCustomizeIcon = (sub: Subscription) => {
    setIconTarget(sub);
    setIconDraft(appearanceToDraft(getCachedAppearance("subscription", sub.subscription_id)));
  };

  const saveCustomIcon = async () => {
    if (!iconTarget || iconSaving) return;
    setIconSaving(true);
    try {
      await upsertAppearance({
        entity_type: "subscription",
        entity_id: iconTarget.subscription_id,
        icon_mode: iconDraft.icon_mode,
        icon_value: iconDraft.icon_value,
        card_style: iconDraft.card_style,
      });
      setLiveMsg(`已更新订阅「${iconTarget.merchant_name}」的图标外观`);
      setIconTarget(null);
    } finally {
      setIconSaving(false);
    }
  };

  const handleRefreshAll = () => {
    invalidateQueryCache();
    entries.reload();
    today.reload();
    persisted.reload();
  };

  if ((!cutoff && !today.error) || entries.loading || (persisted.loading && persisted.items.length === 0)) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <Skeleton className="h-16 w-56" />
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (entries.error || !entries.data || !derived) return <LoadError error={entries.error ?? today.error ?? null} onRetry={handleRefreshAll} />;

  if (entries.data.length === 0 && mergedSubs.length === 0) {
    return (
      <div className="grid gap-4" data-testid="subs-page">
        <Panel>
          <GhostDeck
            shape="portrait"
            icon={Repeat}
            objectLabel="订阅票根"
            title="还没有订阅 · 手工新建或导入账单自动识别"
            description="连续两期扣费后会自动识别周期，也可以手动添加订阅。"
            testId="subs-ghost-empty"
            actions={
              <Button type="button" size="sm" onClick={() => openCreate()}>
                <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                新建订阅
              </Button>
            }
          />
        </Panel>
        <SubscriptionFormDialog
          mode={formMode}
          open={formOpen}
          subscription={editingSub}
          onClose={() => setFormOpen(false)}
          onSuccess={(_res, summary) => {
            setLiveMsg(summary);
            handleRefreshAll();
          }}
          onRefreshRequested={handleRefreshAll}
        />
      </div>
    );
  }

  const chargeLabel = "实际扣费";

  const rows = filterLifecycleSubscriptions(ofKind, {
    flag,
    cadence: cadenceFilter,
    status: statusFilter,
    search: "",
  });

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const lifecycleRows = filterLifecycleSubscriptions(ofKind, {
    flag,
    cadence: cadenceFilter,
    status: statusFilter,
    search: searchQuery,
  })
    .slice()
    .sort((a, b) => {
      if (sortBy === "monthly") {
        return (b.monthly_minor ?? -1) - (a.monthly_minor ?? -1) || a.merchant_name.localeCompare(b.merchant_name, "zh-CN");
      }
      if (sortBy === "merchant") {
        return a.merchant_name.localeCompare(b.merchant_name, "zh-CN");
      }
      const da = a.next_renewal_at ?? "9999-12-31";
      const db = b.next_renewal_at ?? "9999-12-31";
      if (da !== db) return da.localeCompare(db);
      return (b.monthly_minor ?? -1) - (a.monthly_minor ?? -1);
    });

  // 按计费周期汇总月化基准支出（仅统计未停扣/未结束项目）
  const activeRecurring = ofKind.filter(
    (s) => s.lifecycle_status !== "ended" && s.lifecycle_status !== "suspected_stopped",
  );
  const cadenceBuckets: CadenceBucket[] = [
    { id: "monthly", label: "月付", color: "var(--chart-1)", monthlyMinor: 0, count: 0 },
    { id: "quarterly", label: "季付", color: "var(--chart-2)", monthlyMinor: 0, count: 0 },
    { id: "yearly", label: "年付", color: "var(--chart-3)", monthlyMinor: 0, count: 0 },
    { id: "weekly", label: "周付", color: "var(--chart-4)", monthlyMinor: 0, count: 0 },
    { id: "half_yearly", label: "半年付", color: "var(--chart-5)", monthlyMinor: 0, count: 0 },
  ];
  let totalMonthlyNormalizedMinor = 0;
  let totalAnnualizedNormalizedMinor = 0;
  let excludedFromMonthlyCount = 0;
  for (const s of activeRecurring) {
    const bucket = cadenceBuckets.find((b) => b.id === s.billing_period);
    const hasMonthly = s.monthly_minor != null && Number.isSafeInteger(s.monthly_minor);
    if (!bucket || !hasMonthly || s.currency !== "CNY") {
      excludedFromMonthlyCount += 1;
      continue;
    }
    const mMinor = s.monthly_minor!;
    const aMinor = s.annualized_minor != null && Number.isSafeInteger(s.annualized_minor) ? s.annualized_minor : mMinor * 12;
    totalMonthlyNormalizedMinor += mMinor;
    totalAnnualizedNormalizedMinor += aMinor;
    bucket.monthlyMinor += mMinor;
    bucket.count += 1;
  }
  const statusChipCounts = {
    all: ofKind.length,
    active: ofKind.filter((s) => s.lifecycle_status === "active").length,
    trial: ofKind.filter((s) => s.lifecycle_status === "trial").length,
    cancelled_pending_end: ofKind.filter((s) => s.lifecycle_status === "cancelled_pending_end").length,
    stopped: ofKind.filter((s) => s.lifecycle_status === "ended" || s.lifecycle_status === "suspected_stopped").length,
  };

  const subsOnly = mergedSubs.filter((s) => s.kind === "subscription");
  const bills = mergedSubs.filter((s) => s.kind === "bill");
  // 图表使用人民币坐标。首屏清单和总额均来自同一份 30 天排期，按原币展示。
  const fc = forecastSummary(
    ofKind.filter((s) => s.currency === "CNY").map((s) => knownCycle(s) ? s : { ...s, forecasts: [] }),
    asOf,
  );
  const afterCancelCount = ofKind.reduce((total, sub) => total + sub.charges.filter((charge) => charge.after_cancel).length, 0);
  const priceRiseCount = ofKind.filter((s) => s.price_changes.some((p) => p.to_minor > p.from_minor)).length;
  const count = (f: Flag) => ofKind.filter((s) => hasFlag(s, f)).length;
  const monthStart = `${asOf.slice(0, 7)}-01`;
  const from = addMonths(monthStart, -5, 1);
  const rangeEnd = addDays(addMonths(monthStart, 3, 1), -1);
  const sel = rows.find((s) => s.subscription_id === selected) ?? null;
  const showForecastChart = hasForecastBarChart(fc.days);
  const showKindToggle = bills.length > 0 || kind !== "subscription";
  const hasActiveFilter = flag !== "any" || cadenceFilter !== "all" || statusFilter !== "all";
  const hasAnyListFilter = hasActiveFilter || normalizedSearch.length > 0;

  // 合并状态与关注点为单一克制筛选条：仅展示能真正划分列表的非零项（不出现计数为 0 或与全量等价的冗余胶囊，且绝不重复「试用中」）
  type UnifiedChip =
    | { kind: "status"; value: Exclude<SubStatusFilter, "all">; label: string; count: number; testId: string }
    | { kind: "flag"; value: Exclude<Flag, "any" | "trial">; label: string; count: number; testId: string };
  const unifiedFilterChips: UnifiedChip[] = [
    ...(
      [
        { value: "active", label: "生效中", count: statusChipCounts.active },
        { value: "trial", label: "试用中", count: statusChipCounts.trial },
        { value: "cancelled_pending_end", label: "待到期退订", count: statusChipCounts.cancelled_pending_end },
        { value: "stopped", label: "已暂停/已结束", count: statusChipCounts.stopped },
      ] as const
    )
      .filter((c) => statusFilter === c.value || (c.count > 0 && c.count < ofKind.length))
      .map((c) => ({ kind: "status" as const, ...c, testId: `subs-status-chip-${c.value}` })),
    ...(
      [
        { value: "after_cancel", label: "已退仍扣", count: count("after_cancel") },
        { value: "price_up", label: "涨价", count: count("price_up") },
        { value: "manual", label: "需手动续", count: count("manual") },
        { value: "unknown", label: "周期未知", count: count("unknown") },
      ] as const
    )
      .filter((c) => flag === c.value || (c.count > 0 && c.count < ofKind.length))
      .map((c) => ({ kind: "flag" as const, ...c, testId: `subs-flag-chip-${c.value}` })),
  ];

  // 订阅 / 固定账单 / 全部：桌面放在区块标题右侧；窄屏挪进内容区首行、拉成等分满宽的分段控件（36px 高）
  const kindToggle = (
    <ToggleGroup
      type="single"
      size="sm"
      variant="segmented"
      value={kind}
      onValueChange={(v) => v && (setKind(v as Kind), setSelected(null))}
      aria-label="订阅还是固定账单"
      className="max-md:w-full [&_[data-slot=toggle-group-item]]:text-xs max-md:[&_[data-slot=toggle-group-item]]:h-9 max-md:[&_[data-slot=toggle-group-item]]:flex-1"
    >
      <ToggleGroupItem value="subscription"><Repeat className="size-3.5" strokeWidth={1.75} aria-hidden="true" />订阅 <span className="num text-xs text-muted-foreground">{subsOnly.length}</span></ToggleGroupItem>
      <ToggleGroupItem value="bill"><Receipt className="size-3.5" strokeWidth={1.75} aria-hidden="true" />固定账单 <span className="num text-xs text-muted-foreground">{bills.length}</span></ToggleGroupItem>
      <ToggleGroupItem value="all"><Rows3 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />全部</ToggleGroupItem>
    </ToggleGroup>
  );

  // select=false：窄屏清单点行只开抽屉。选中会把行内 SubDetail 插到清单上方，iOS Safari 没有滚动锚定，整页会被顶下去。
  const openSubDrill = (sub: Subscription, { select = true }: { select?: boolean } = {}) => {
    if (select) setSelected(sub.subscription_id);
    setDrill({
      subId: sub.subscription_id,
      title: sub.merchant_name,
      subtitle: `${cadenceText(sub)} · ${sub.charges.length} 笔扣费`,
      headerLeading: (
        <EntityAvatar
          entityType="subscription"
          entityId={sub.subscription_id}
          fallbackQuery={sub.merchant_name}
          categoryId={sub.category_id}
          size="lg"
          decorative
        />
      ),
      body: (
        <div key={sub.subscription_id} className="grid min-w-0 gap-4">
          <SubFacts s={sub} />
          <SubscriptionChargeCharts sub={sub} asOf={asOf} chargeLabel={chargeLabel} />
          {sub.charges.length > 0 && <SubChargeDetails sub={sub} />}
        </div>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          {chargeLabel}取自账本流水。周期和已扣到的价格变化按已确认扣费序列推导，通知来自订阅档案。
        </p>
      ),
    });
  };

  const ticketDeckExpanded = ticketDeckPref ?? false;
  const toggleTicketDeck = (next: boolean) => {
    setTicketDeckPref(next);
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem("yunshu:subs-deck-expanded", next ? "1" : "0");
      }
    } catch {
      // ignore storage errors
    }
  };

  return (
    <div className="grid gap-4 md:pb-14" data-testid="subs-page">
      {/* 常驻 aria-live 行内播报区 */}
      <div aria-live="polite" aria-atomic="true" className={liveMsg ? undefined : "sr-only"}>
        {liveMsg && (
          <div
            role="status"
            data-testid="subs-live-feedback"
            className="flex items-center justify-between gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
          >
            <div className="flex min-w-0 items-center gap-2">
              <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
              <span>{liveMsg}</span>
            </div>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setLiveMsg("")}
              className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-positive/80 transition-colors hover:bg-positive/10 hover:text-positive focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <SubscriptionTicketBinder
        expanded={ticketDeckExpanded}
        onToggle={toggleTicketDeck}
        asOf={asOf}
        {...deck}
        month={month}
        subscriptionsById={subscriptionsById}
        accountNames={accountNames}
        onOpen={(id) => {
          const sub = subscriptionsById.get(id);
          if (sub) openSubDrill(sub, { select: false });
        }}
        onBook={(id) => {
          const sub = subscriptionsById.get(id);
          if (sub) setBookTarget(sub);
        }}
        onEdit={(id) => {
          const sub = subscriptionsById.get(id);
          if (sub) openEdit(sub);
        }}
        onPause={(id) => {
          const sub = subscriptionsById.get(id);
          if (sub) openAction(sub, "pause");
        }}
        aside={
          <section
            data-testid="subs-cadence-strip"
            className="flex flex-col gap-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">周期与支出结构</h2>
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="shrink-0 max-md:min-h-9"
                data-testid="subs-open-timeline-btn"
                onClick={() => navigateToPlanningTimeline()}
              >
                <CalendarRange className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                查看目标时间轴
              </Button>
            </div>

            {totalMonthlyNormalizedMinor > 0 ? (
              <div className="flex flex-col gap-1">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="whitespace-nowrap text-xs text-muted-foreground">有效月均</span>
                  <strong className="num text-xl font-semibold tracking-tight text-foreground">
                    {masked ? PRIVACY_MASK_TEXT : money(totalMonthlyNormalizedMinor)}
                  </strong>
                </div>
                <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                  <span className="whitespace-nowrap">年化预计</span>
                  <span className="num font-medium text-foreground">
                    {masked ? PRIVACY_MASK_TEXT : money(totalAnnualizedNormalizedMinor)}
                  </span>
                </div>
                {excludedFromMonthlyCount > 0 && (
                  <p data-testid="subs-cadence-excluded-note" className="num text-xs text-muted-foreground">
                    另 {excludedFromMonthlyCount} 项未计入人民币月均
                  </p>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                <p>暂无可月化人民币订阅</p>
                {excludedFromMonthlyCount > 0 && (
                  <p data-testid="subs-cadence-excluded-note" className="num">
                    另 {excludedFromMonthlyCount} 项周期、金额不定或为外币
                  </p>
                )}
              </div>
            )}

            {totalMonthlyNormalizedMinor > 0 && (
              <div className="flex flex-col gap-1.5">
                <p className="text-2xs text-muted-foreground" data-testid="subs-cadence-scope-note">
                  筛选图表和清单，30 天总额不变
                </p>
                <CadenceBreakdown
                  buckets={cadenceBuckets}
                  selected={cadenceFilter}
                  onSelect={(id) => {
                    setCadenceFilter((cur) => (cur === id ? "all" : id));
                    setSelected(null);
                  }}
                />
              </div>
            )}

            {hasAnyListFilter && (
              <div
                data-testid="subs-cadence-filter-status"
                className="flex flex-wrap items-center justify-between gap-2 border-t border-border-hairline pt-2.5 text-xs"
              >
                <span className="num text-muted-foreground">
                  下方清单匹配 <strong className="font-medium text-foreground">{lifecycleRows.length}</strong> 项
                  {cadenceFilter !== "all"
                    ? `（${cadenceBuckets.find((b) => b.id === cadenceFilter)?.label ?? cadenceFilter}${normalizedSearch ? " · 含搜索" : ""}）`
                    : normalizedSearch
                      ? "（含搜索）"
                      : ""}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="subs-jump-lifecycle-btn"
                    onClick={() => focusSubscriptionsList()}
                    className="inline-flex min-h-7 cursor-pointer items-center rounded-md px-2 text-xs font-medium text-foreground underline decoration-border underline-offset-4 hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:min-h-9"
                  >
                    查看下方清单
                  </button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="max-md:min-h-9"
                    data-testid="subs-clear-cadence-status-btn"
                    onClick={() => {
                      setFlag("any");
                      setCadenceFilter("all");
                      setStatusFilter("all");
                      setSearchQuery("");
                      setSelected(null);
                    }}
                  >
                    清除筛选
                  </Button>
                </div>
              </div>
            )}
          </section>
        }
      >
        <SubscriptionRenewals
          key={kind}
          tickets={deck.tickets}
          selectedId={drill?.subId ?? selected}
          afterCancelCount={afterCancelCount}
          priceRiseCount={priceRiseCount}
          activeTrialCount={statusChipCounts.trial}
          coverage={coverage}
          coverageStatus={
            accounts.error || balance.error || (needsFx && fx.error)
              ? "error"
              : accounts.loading || balance.loading || persisted.loading || (needsFx && fx.loading)
                ? "loading"
                : "ready"
          }
          onOpen={(id) => {
            const sub = subscriptionsById.get(id);
            if (sub) openSubDrill(sub, { select: !isMobile });
          }}
        />
      </SubscriptionTicketBinder>

      {/* 台面 1：生命周期 / 扣费日历 */}
      <Panel padding="none">

        <section
          id="subs-lifecycle"
          className="flex scroll-mt-28 flex-col gap-3 p-5 max-md:scroll-mt-24 max-md:p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                {viewMode === "calendar"
                  ? <CalendarRange className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  : <ChartGantt className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />}
                {viewMode === "calendar" ? "扣费日历" : "生命周期"}
              </h2>
              {viewMode !== "calendar" && <span className="num text-xs text-muted-foreground">
                {from.slice(0, 7)} 至 {rangeEnd.slice(0, 7)}
              </span>}
            </div>

            {!isMobile && (
              <div className="flex flex-wrap items-center gap-2">
                <ToggleGroup
                  type="single"
                  size="sm"
                  variant="segmented"
                  value={viewMode}
                  onValueChange={(v) => v && setViewMode(v as "gantt" | "calendar")}
                  aria-label="切换时间轴或扣费日历视图"
                  className="[&_[data-slot=toggle-group-item]]:text-xs"
                >
                  <ToggleGroupItem value="gantt" data-testid="subs-view-gantt">时间轴</ToggleGroupItem>
                  <ToggleGroupItem value="calendar" data-testid="subs-view-calendar">扣费日历</ToggleGroupItem>
                </ToggleGroup>
                {showKindToggle && kindToggle}
              </div>
            )}
          </div>

          {isMobile && (
            <div className="flex flex-col gap-2">
              <ToggleGroup
                type="single"
                size="sm"
                variant="segmented"
                value={viewMode}
                onValueChange={(v) => v && setViewMode(v as "gantt" | "calendar")}
                aria-label="切换时间轴或扣费日历视图"
                className="w-full [&_[data-slot=toggle-group-item]]:h-9 [&_[data-slot=toggle-group-item]]:flex-1 [&_[data-slot=toggle-group-item]]:text-xs"
              >
                <ToggleGroupItem value="gantt" data-testid="subs-view-gantt">时间轴</ToggleGroupItem>
                <ToggleGroupItem value="calendar" data-testid="subs-view-calendar">扣费日历</ToggleGroupItem>
              </ToggleGroup>
              {showKindToggle && kindToggle}
            </div>
          )}

          {unifiedFilterChips.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按状态筛选订阅" data-testid="subs-unified-filters">
              <button
                type="button"
                aria-pressed={statusFilter === "all" && flag === "any"}
                data-testid="subs-status-chip-all"
                onClick={() => {
                  setStatusFilter("all");
                  setFlag("any");
                  setSelected(null);
                }}
                className={cn(
                  "inline-flex min-h-7 max-md:min-h-9 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  statusFilter === "all" && flag === "any"
                    ? "border-primary/40 bg-info-bg font-medium text-info-text"
                    : "border-border bg-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
              >
                <span>全部</span>
                <span className="num text-2xs font-medium">{ofKind.length}</span>
              </button>
              {unifiedFilterChips.map((chip) => {
                const active =
                  chip.kind === "status"
                    ? statusFilter === chip.value && flag === "any"
                    : flag === chip.value && statusFilter === "all";
                return (
                  <button
                    key={chip.testId}
                    type="button"
                    aria-pressed={active}
                    data-testid={chip.testId}
                    onClick={() => {
                      if (active) {
                        setStatusFilter("all");
                        setFlag("any");
                      } else if (chip.kind === "status") {
                        setStatusFilter(chip.value);
                        setFlag("any");
                      } else {
                        setFlag(chip.value);
                        setStatusFilter("all");
                      }
                      setSelected(null);
                    }}
                    className={cn(
                      "inline-flex min-h-7 max-md:min-h-9 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      active
                        ? "border-primary/40 bg-info-bg font-medium text-info-text"
                        : "border-border bg-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                    )}
                  >
                    <span>{chip.label}</span>
                    <span className="num text-2xs font-medium">{chip.count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {rows.length === 0 ? (
            <EmptyState
              variant="zero"
              layout="compact"
              title="没有符合条件的订阅"
              description="调整或清空筛选条件即可查看全部订阅。"
              actionLabel={hasActiveFilter ? "重置筛选" : undefined}
              onAction={
                hasActiveFilter
                  ? () => {
                      setFlag("any");
                      setCadenceFilter("all");
                      setStatusFilter("all");
                    }
                  : undefined
              }
            />
          ) : viewMode === "calendar" ? (
            <SubscriptionCalendarView
              subs={rows}
              accountNames={accountNames}
              asOf={asOf}
              onSelectSubscription={(id) => {
                const sub = rows.find((x) => x.subscription_id === id);
                if (sub) openSubDrill(sub);
              }}
            />
          ) : (
            <div
              data-testid="subs-gantt-compact"
              className="[&>div]:gap-1 [&_[role=option]]:h-11 [&_[role=option]]:min-h-11 [&_[role=option]]:py-1 [&_[role=option]_.text-sm]:leading-[18px] [&_[role=option]_.text-xs]:leading-[15px]"
            >
              <LifecycleGantt
                subs={rows}
                from={from}
                to={rangeEnd}
                asOf={asOf}
                selected={selected}
                onSelect={(id) => {
                  const sub = rows.find((x) => x.subscription_id === id);
                  if (sub) openSubDrill(sub);
                }}
                chargeLabel={chargeLabel}
              />
            </div>
          )}
          {sel && (
            <SubDetail
              s={sel}
              asOf={asOf}
              chargeLabel={chargeLabel}
              onEdit={() => openEdit(sel)}
              onBook={() => setBookTarget(sel)}
              onCustomizeIcon={() => openCustomizeIcon(sel)}
              onPause={() => openAction(sel, "pause")}
              onCancel={() => openAction(sel, "cancel")}
            />
          )}
          {irregular.length > 0 && (
            <div className="grid gap-1.5 border-t border-border/70 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  以下 {irregular.length} 个商户扣费不规律，尚未计入订阅。
                </p>
                {irregular.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setIrregularExpanded((v) => !v)}
                    className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {irregularExpanded ? "收起" : `展开其余 ${irregular.length - 6} 项`}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(irregularExpanded ? irregular : irregular.slice(0, 6)).map(({ merchant_name, count }) => (
                  <button
                    key={merchant_name}
                    type="button"
                    onClick={() => openCreate(merchant_name)}
                    className="inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 text-xs text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {merchant_name}（{count} 笔）+ 设为订阅
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      </Panel>

      {/* 台面 2：未来 30 天 + 生命周期清单（发丝线分组，单一 Panel 表面） */}
      <Panel padding="none" className="divide-y divide-border">
        <section className="flex flex-col gap-3 p-5 max-md:p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                <CalendarRange className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                未来 30 天{ofKind.some(s => s.currency !== "CNY") && " · CNY"}
              </h2>
              <span className="num text-xs text-muted-foreground">
                {mmdd(fc.days[0]?.date ?? asOf)} 至 {mmdd(fc.days[fc.days.length - 1]?.date ?? asOf)}
                {showForecastChart ? " · 预计不计入合计" : ""}
              </span>
            </div>
            {(showForecastChart || fc.predicted_minor > 0) && (
              <span className="num text-xs text-muted-foreground">
                预计 <span className="font-semibold text-foreground">{money(fc.predicted_minor)}</span>
                {fc.prev_actual_minor > 0 ? ` · 往期实付 ${money(fc.prev_actual_minor)}` : ""}
              </span>
            )}
          </div>
          <ForecastBars days={fc.days} />
          {showForecastChart && <ForecastLegend />}
          {(fc.unknown.length > 0 || fc.variable.length > 0) && (
            <p className="text-xs text-muted-foreground">
              {[
                fc.unknown.length > 0
                  ? `未排期：${formatList(fc.unknown, { max: 3 })}（周期未知）`
                  : "",
                fc.variable.length > 0
                  ? formatList(
                      fc.variable.map(
                        (v) =>
                          `${v.name} ${mmdd(v.date)} 金额不定${v.range ? `（${money(v.range.min)}–${money(v.range.max)}）` : ""}`,
                      ),
                      { max: 3, separator: "；" },
                    )
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </section>

        <section id="subs-all" className="flex scroll-mt-28 flex-col gap-3 p-5 max-md:scroll-mt-24 max-md:p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2
                id="subs-all-heading"
                tabIndex={-1}
                className="flex scroll-mt-28 items-center gap-2 rounded-sm text-base font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:scroll-mt-24"
              >
                <ListChecks className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                生命周期清单
              </h2>
              <span className="num text-xs text-muted-foreground">
                · {lifecycleRows.length === ofKind.length
                  ? `${ofKind.length} 项`
                  : `${lifecycleRows.length} / ${ofKind.length} 项`}
              </span>
              <div ref={methodologyRef} className="relative">
                <button
                  type="button"
                  aria-expanded={methodologyOpen}
                  aria-controls="subs-methodology-popover"
                  data-testid="subs-methodology-trigger"
                  onClick={() => setMethodologyOpen((open) => !open)}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <CircleHelp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  口径
                </button>
                {methodologyOpen && (
                  <div
                    id="subs-methodology-popover"
                    role="region"
                    aria-label="订阅计算口径"
                    data-testid="subs-methodology-popover"
                    className="absolute top-full left-0 z-30 mt-1.5 w-72 rounded-lg border border-border bg-popover p-3 text-xs leading-5 text-muted-foreground shadow-md sm:w-80"
                  >
                    <p className="font-medium text-popover-foreground">计算口径</p>
                    <ul className="mt-1.5 flex flex-col gap-1">
                      <li>开始日取首笔已记录扣费，无更早账单时标注「最早记录」。</li>
                      <li>月化金额按已确认扣费周期折算，仅作横向比较，不计入账本合计。</li>
                    </ul>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 max-md:w-full" data-testid="subs-list-toolbar">
              <div className="relative min-w-0 flex-1 sm:flex-initial">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索商户或套餐…"
                  aria-label="搜索订阅商户或套餐"
                  data-testid="subs-search-input"
                  className="h-8 w-full pr-8 pl-8 text-xs sm:w-48 max-md:h-10 max-md:text-base [&::-webkit-search-cancel-button]:hidden"
                />
                {searchQuery.trim().length > 0 && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    data-testid="subs-search-clear-btn"
                    onClick={() => setSearchQuery("")}
                    className="absolute top-1/2 right-1 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div
                role="group"
                aria-label="订阅清单排序"
                className="flex max-w-full flex-wrap items-center rounded-lg border border-border bg-muted/40 p-0.5"
              >
                {(
                  [
                    { value: "next_renewal", label: "下次扣费" },
                    { value: "monthly", label: "月化金额" },
                    { value: "merchant", label: "商户名" },
                  ] as const
                ).map((opt) => {
                  const active = sortBy === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      data-testid={`subs-sort-${opt.value}`}
                      onClick={() => setSortBy(opt.value)}
                      className={cn(
                        "inline-flex h-8 max-md:min-h-9 items-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="max-md:h-10"
                onClick={() => openCreate()}
                data-testid="subs-create-btn"
              >
                <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                新建订阅
              </Button>
            </div>
          </div>

          {lifecycleRows.length === 0 ? (
            <EmptyState
              variant="zero"
              layout="compact"
              title="没有匹配的订阅记录"
              description="尝试清空搜索关键词，或重置周期与状态筛选。"
              actionLabel="清空筛选"
              onAction={() => {
                setSearchQuery("");
                setFlag("any");
                setCadenceFilter("all");
                setStatusFilter("all");
              }}
            />
          ) : isMobile ? (
            <ul role="list" aria-label="生命周期清单" data-testid="subs-lifecycle-list" className="flex flex-col divide-y divide-border">
              {lifecycleRows.map((s) => (
                <SubListRow
                  key={s.subscription_id}
                  s={s}
                  asOf={asOf}
                  onOpen={() => openSubDrill(s, { select: false })}
                  onEdit={() => openEdit(s)}
                  onCustomizeIcon={() => openCustomizeIcon(s)}
                  onPause={() => openAction(s, "pause")}
                  onCancel={() => openAction(s, "cancel")}
                />
              ))}
            </ul>
          ) : (
            <Table data-testid="subs-lifecycle-table">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="text-xs text-muted-foreground">订阅</TableHead>
                  <TableHead className="text-xs text-muted-foreground">状态</TableHead>
                  <TableHead className="text-xs text-muted-foreground">开始</TableHead>
                  <TableHead className="text-xs text-muted-foreground">当前周期</TableHead>
                  <TableHead className="text-xs text-muted-foreground">下次扣费</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">月化</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">近 6 期</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lifecycleRows.map((s) => {
                  const confirmed = s.charges.filter((c) => c.status === "confirmed");
                  const last = confirmed[confirmed.length - 1];
                  const six = confirmed.slice(-6).map((c) => c.amount_minor / 100);
                  const isEnded = s.lifecycle_status === "ended";
                  const canPause = s.lifecycle_status === "active" || s.lifecycle_status === "trial";
                  return (
                    <TableRow
                      key={s.subscription_id}
                      tabIndex={0}
                      onClick={() => openSubDrill(s)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openSubDrill(s);
                        }
                      }}
                      data-state={selected === s.subscription_id || drill?.subId === s.subscription_id ? "selected" : undefined}
                      data-selected={selected === s.subscription_id || drill?.subId === s.subscription_id ? "true" : undefined}
                      data-testid={`sub-row-${s.subscription_id}`}
                      className={cn(
                        "group h-12 cursor-pointer transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
                        (selected === s.subscription_id || drill?.subId === s.subscription_id) && "ys-selected-table-row",
                      )}
                    >
                      <TableCell>
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className={cn("truncate font-medium", isEnded && "text-muted-foreground line-through")}>
                                {s.merchant_name}
                              </span>
                            </span>
                            <span className="truncate text-xs text-muted-foreground">{s.plan_name ?? cadenceText(s)}</span>
                          </span>
                          <RowPrint merchant={s.merchant_name} categoryId={s.category_id} />
                        </span>
                      </TableCell>
                      <TableCell><StatusChip s={s} asOf={asOf} /></TableCell>
                      <TableCell className="num text-muted-foreground">{s.started_on ? (s.started_at_earliest_record ? `最早记录 ${mmdd(s.started_on)}` : s.started_on) : "暂无记录"}</TableCell>
                      <TableCell className="num text-muted-foreground">{last && s.next_renewal_at ? `${mmdd(last.date)} → ${mmdd(s.next_renewal_at)}` : last ? `${mmdd(last.date)} → ?` : "—"}</TableCell>
                      <TableCell className="num">
                        {s.next_renewal_at ? (
                          <span className="flex flex-col">
                            <span>{mmdd(s.next_renewal_at)} · {s.next_amount_minor == null ? "—" : formatCurrencyAmount(s.next_amount_minor, s.currency)}</span>
                            <span className="text-xs text-muted-foreground">{relDays(daysBetween(asOf, s.next_renewal_at))} · 不计入</span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">不预计</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right"><MoneyCell minor={s.monthly_minor} currency={s.currency} muted={isEnded} /></TableCell>
                      <TableCell className="text-right">
                        {six.length >= 2 ? <span className="inline-block align-middle"><Sparkline values={six} width={84} height={24} color="var(--series-2)" /></span> : <span className="text-xs text-muted-foreground">不足两期</span>}
                      </TableCell>
                      <TableCell
                        className="text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {isEnded ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                aria-label={`操作订阅 ${s.merchant_name}`}
                                data-testid={`sub-row-actions-${s.subscription_id}`}
                              >
                                <Ellipsis className="size-4" aria-hidden="true" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                data-testid={`sub-row-edit-${s.subscription_id}`}
                                onSelect={() => openEdit(s)}
                              >
                                <PenLine className="size-3.5" aria-hidden="true" />
                                编辑订阅
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                data-testid={`sub-row-icon-${s.subscription_id}`}
                                onSelect={() => openCustomizeIcon(s)}
                              >
                                <ImagePlus className="size-3.5" aria-hidden="true" />
                                自定义图标
                              </DropdownMenuItem>
                              {canPause && (
                                <DropdownMenuItem
                                  data-testid={`sub-row-pause-${s.subscription_id}`}
                                  onSelect={() => openAction(s, "pause")}
                                >
                                  <PauseCircle className="size-3.5" aria-hidden="true" />
                                  暂停订阅
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                variant="destructive"
                                data-testid={`sub-row-cancel-${s.subscription_id}`}
                                onSelect={() => openAction(s, "cancel")}
                              >
                                <Ban className="size-3.5" aria-hidden="true" />
                                退订订阅
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </section>
      </Panel>

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        headerLeading={drill?.headerLeading}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        evidence={drill?.evidence}
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>

      <div className="contents" onFocus={({ target }) => {
        if (pendingMerchant.current === null || !(target instanceof HTMLInputElement) || target.dataset.testid !== "sub-merchant-input") return;
        // The dialog owns this controlled field and focuses it when it opens.
        target.setRangeText(pendingMerchant.current, 0, target.value.length, "end");
        pendingMerchant.current = null;
        target.dispatchEvent(new Event("input", { bubbles: true }));
      }}>
        <SubscriptionFormDialog
          mode={formMode}
          open={formOpen}
          subscription={editingSub}
          onClose={() => setFormOpen(false)}
          onSuccess={(_res, summary) => {
            setLiveMsg(summary);
            handleRefreshAll();
          }}
          onRefreshRequested={handleRefreshAll}
        />
      </div>

      <SubscriptionActionDialog
        open={actionDialog != null}
        action={actionDialog?.action ?? "pause"}
        subscription={actionDialog?.sub ?? null}
        onClose={() => setActionDialog(null)}
        onDone={(_res, summary) => {
          setLiveMsg(summary);
          handleRefreshAll();
        }}
        onRefreshRequested={handleRefreshAll}
      />

      {bookTarget && (
        <SubscriptionBookDialog
          open
          subscriptionId={bookTarget.subscription_id}
          subscriptionName={bookTarget.merchant_name}
          defaultPriceMinor={bookTarget.next_amount_minor ?? bookTarget.monthly_minor ?? null}
          currency={bookTarget.currency || "CNY"}
          defaultAccountId={snapshotById.get(bookTarget.subscription_id)?.account_id ?? ""}
          asOfDate={asOf}
          onClose={() => setBookTarget(null)}
          onSuccess={(msg) => {
            setBookTarget(null);
            setLiveMsg(msg);
            handleRefreshAll();
          }}
        />
      )}

      <Dialog open={iconTarget != null} onOpenChange={(open) => !open && !iconSaving && setIconTarget(null)}>
        <DialogContent size="md" data-testid="sub-icon-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <ImagePlus className="size-4 text-muted-foreground" aria-hidden="true" />
              自定义订阅图标 · {iconTarget?.merchant_name ?? ""}
            </DialogTitle>
            <DialogDescription className="text-xs">
              支持自动识别、内置品牌库、HTTPS 外链（可缓存离线）、本地上传或留空。
            </DialogDescription>
          </DialogHeader>
          {iconTarget && (
            <EntityIconPicker
              entityType="subscription"
              entityId={iconTarget.subscription_id}
              value={iconDraft}
              previewName={iconTarget.merchant_name}
              preferredCategory="subscription"
              disabled={iconSaving}
              onChange={setIconDraft}
            />
          )}
          <DialogFooter className="pt-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={iconSaving}
              onClick={() => setIconTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={iconSaving}
              data-testid="sub-icon-save-btn"
              onClick={() => void saveCustomIcon()}
            >
              {iconSaving ? "正在保存…" : "保存图标"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
