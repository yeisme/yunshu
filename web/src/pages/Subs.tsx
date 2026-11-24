import { useMemo, useState, type ReactNode } from "react";
import {
  BellRing, CalendarClock, CalendarRange, ChartGantt, ChevronDown, ChevronUp, CircleCheck, CircleHelp, Hourglass, ListChecks, OctagonAlert, Receipt, Repeat, Rows3, TrendingUp,
} from "lucide-react";
import { Ledger } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { addDays, addMonths, money, mmdd, relDays, daysBetween } from "@/lib/format";
import { cadenceText, deriveSubscriptions, forecastSummary, DEMO_PROFILES, type Subscription } from "@/lib/derive/subscriptions";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Section } from "@/components/yunshu/Section";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { LifecycleGantt } from "@/components/yunshu/charts/LifecycleGantt";
import { ForecastBars, ForecastLegend } from "@/components/yunshu/charts/ForecastBars";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { SubscriptionVentureSection, VentureSubscriptionTags } from "@/components/yunshu/VentureAttributionControl";
import { Sparkline } from "@/components/yunshu/charts/Sparkline";
import { cn } from "@/lib/utils";

type Kind = "subscription" | "bill" | "all";
type Flag = "any" | "trial" | "after_cancel" | "price_up" | "manual" | "unknown";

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
  if (s.renewal === "manual") return { icon: CalendarClock, text: "需手动续", cls: "bg-[var(--state-warning-bg)] text-warning" };
  if (s.lifecycle_status === "suspected_stopped") return { icon: CircleHelp, text: `疑似停扣（漏 ${s.missed} 期）`, cls: "bg-muted text-muted-foreground" };
  if (s.billing_period === "unknown" || s.billing_period === "irregular") return { icon: CircleHelp, text: "周期未知", cls: "bg-muted text-muted-foreground" };
  if (s.lifecycle_status === "ended") return { icon: CircleCheck, text: "已结束", cls: "bg-muted text-muted-foreground" };
  return { icon: CircleCheck, text: "生效中", cls: "bg-positive-bg text-positive" };
}

function StatusChip({ s, asOf }: { s: Subscription; asOf: string }) {
  const st = statusOf(s, asOf);
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap", st.cls)}>
      <st.icon className="size-3.5" strokeWidth={1.75} aria-hidden />
      {st.text}
    </span>
  );
}

/** 选中一行之后看单个订阅：扣费序列、下次、月化、说明 */
function SubDetail({ s, asOf, chargeLabel }: { s: Subscription; asOf: string; chargeLabel: string }) {
  const confirmed = s.charges.filter((c) => c.status === "confirmed");
  const up = s.price_changes.find((p) => p.to_minor > p.from_minor);
  return (
    <div className="grid gap-4 rounded-xl border p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <BrandIcon merchant={s.merchant_name} categoryId={s.category_id} size="lg" />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-base font-semibold">{s.merchant_name}</span>
            <span className="truncate text-xs text-muted-foreground">{s.plan_name ?? "套餐未知（不猜）"} · {cadenceText(s)}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip s={s} asOf={asOf} />
          <VentureSubscriptionTags subscriptionIdOrName={s.subscription_id} />
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">开始</dt>
          <dd className="num text-right">{s.started_on ? `${s.started_on}${s.started_at_earliest_record ? "（最早记录，可能更早）" : ""}` : "早于最早记录"}</dd>
          <dt className="text-muted-foreground">下次扣费</dt>
          <dd className="num text-right">{s.next_renewal_at ? `${s.next_renewal_at} · ${s.next_amount_minor == null ? "金额不定" : money(s.next_amount_minor)}` : "不预计"}</dd>
          <dt className="text-muted-foreground">月化</dt>
          <dd className="num text-right">{s.monthly_minor == null ? "—（只用已确认扣费序列算）" : money(s.monthly_minor)}</dd>
          {s.cancel_effective_at && (
            <>
              <dt className="text-muted-foreground">退订生效</dt>
              <dd className="num text-right text-negative">{s.cancel_effective_at}</dd>
            </>
          )}
          {up && (
            <>
              <dt className="text-muted-foreground">涨价</dt>
              <dd className="num text-right text-negative">{mmdd(up.date)} 起 {money(up.from_minor)} → {money(up.to_minor)}{up.announced ? `（${up.source ?? "已通知"}）` : ""}</dd>
            </>
          )}
        </dl>
        {s.note && <p className="text-xs text-muted-foreground">{s.note}{s.declared ? " · 演示档案" : ""}</p>}
        <SubscriptionVentureSection subscription={s} />
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-xs text-muted-foreground">扣费序列（新的在上；{chargeLabel}，待确认不计入）</span>
        {s.charges.length === 0 ? (
          <EmptyState variant="no_data" layout="compact" title="账本里还没有扣费" description="这是声明的订阅（试用或年付），扣到第一笔之后才有序列。" />
        ) : (
          <ul className="flex max-h-56 flex-col overflow-y-auto text-sm">
            {[...s.charges].reverse().slice(0, 12).map((c) => (
              <li key={c.entry_id} className="flex items-center justify-between gap-3 border-b py-1.5 last:border-0">
                <span className="num text-muted-foreground">{c.date}</span>
                <span className="flex items-center gap-2">
                  {c.after_cancel && <Badge variant="outline" className="border-negative/40 text-negative">退订后</Badge>}
                  {c.price_up && <TrendingUp className="size-3.5 text-negative" strokeWidth={2} aria-label="涨价" />}
                  <MoneyCell minor={c.amount_minor} muted={c.status === "pending"} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {confirmed.length >= 2 && <span className="num text-xs text-muted-foreground">已确认 {confirmed.length} 笔，合计 {money(confirmed.reduce((t, c) => t + c.amount_minor, 0))}</span>}
      </div>
    </div>
  );
}

export default function SubsPage() {
  const { info, version } = useWorkspace();
  const entries = useGo(() => Ledger.entries("", "", "all", 0), [version]);
  const today = useGo(() => Ledger.today(), [version]);
  const [kind, setKind] = useState<Kind>("subscription");
  const [flag, setFlag] = useState<Flag>("any");
  const [selected, setSelected] = useState<string | null>(null);
  const [remindersExpanded, setRemindersExpanded] = useState(false);
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);
  const demo = info?.dataset === "demo";
  const asOf = entries.data?.meta.as_of.slice(0, 10) ?? "";
  const earliest = today.data?.data.source_coverage.sources.map((s) => s.coverage_start).filter((d): d is string => !!d).sort()[0] ?? null;
  const derived = useMemo(
    () => (entries.data ? deriveSubscriptions(entries.data.rows, { asOf, earliest, profiles: demo ? DEMO_PROFILES : [] }) : null),
    [entries.data, asOf, earliest, demo],
  );

  if (entries.loading && !entries.data) {
    return (
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40" />)}</div>
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (entries.error || !entries.data || !derived) return <LoadError error={entries.error} onRetry={entries.reload} />;
  if (entries.data.rows.length === 0) return <EmptyState variant="no_data" />;

  const chargeLabel = demo ? "演示扣费" : "真实扣费";
  const ofKind = derived.subs.filter((s) => kind === "all" || s.kind === kind);
  const rows = ofKind.filter((s) => hasFlag(s, flag));
  const subsOnly = derived.subs.filter((s) => s.kind === "subscription");
  const bills = derived.subs.filter((s) => s.kind === "bill");
  const fc = forecastSummary(ofKind, asOf);
  const fcSubs = forecastSummary(subsOnly, asOf);
  const trials = subsOnly.filter((s) => s.lifecycle_status === "trial");
  const afterCancel = derived.subs.flatMap((s) => s.charges.filter((c) => c.after_cancel).map((c) => ({ s, c })));
  const ups = derived.subs.flatMap((s) => s.price_changes.filter((p) => p.to_minor > p.from_minor).map((p) => ({ s, p })));
  const yearlyMore = ups.reduce((t, { s, p }) => t + (p.to_minor - p.from_minor) * (s.billing_period === "monthly" ? 12 : s.billing_period === "weekly" ? 52 : 1), 0);
  const count = (f: Flag) => ofKind.filter((s) => hasFlag(s, f)).length;
  // 时间窗：往前 5 个整月到往后 2 个整月（2026-06 至 2027-01）
  const monthStart = `${asOf.slice(0, 7)}-01`;
  const from = addMonths(monthStart, -5, 1);
  const rangeEnd = addDays(addMonths(monthStart, 3, 1), -1);
  const sel = rows.find((s) => s.subscription_id === selected) ?? null;
  const truncated = isPreview() && entries.data.rows.length <= 60;

  const openSubDrill = (sub: Subscription) => {
    setSelected((cur) => (cur === sub.subscription_id ? null : sub.subscription_id));
    setDrill({
      title: sub.merchant_name,
      subtitle: `${sub.billing_period} · ${sub.charges.length} 笔扣费`,
      body: (
        <div className="divide-y">
          {sub.charges.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">账本里还没有实际扣费（仅声明档案）</p>
          ) : (
            sub.charges.map((c) => (
              <div key={c.entry_id} className="flex justify-between py-2 text-sm">
                <span>{c.date} · {c.status}</span>
                <span className="num">{money(c.amount_minor)}</span>
              </div>
            ))
          )}
        </div>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          扣费序列与周期推断来自 Ledger.Entries{sub.price_changes.length ? ` · ${sub.price_changes.length} 条涨价记录` : ""}
        </p>
      ),
    });
  };

  // 这几天要你决定的：特殊事件（已退仍扣 / 试用转正 / 手动续 / 涨价 / 变额）按紧急度置顶，普通续费只列 7 天内
  const reminderPriority = (f: Subscription["forecasts"][number]) =>
    f.kind === "after_cancel" ? 0
    : f.kind === "trial_convert" ? 1
    : f.kind === "manual" ? 2
    : f.price_up ? 3
    : f.kind === "variable" ? 4
    : 5;
  const reminders = ofKind
    .flatMap((s) => s.forecasts.map((f) => ({ s, f })))
    .filter(({ f }) => f.kind !== "renewal" || f.price_up || daysBetween(asOf, f.date) <= 7)
    .sort((a, b) => reminderPriority(a.f) - reminderPriority(b.f) || a.f.date.localeCompare(b.f.date))
    .slice(0, 6);
  const visibleReminders = remindersExpanded ? reminders : reminders.slice(0, 3);

  const compactKpis = [
    {
      label: "30 天预计扣费",
      icon: CalendarClock,
      value: fcSubs.predicted_minor > 0 ? money(fcSubs.predicted_minor) : "—",
      unit: undefined as string | undefined,
      unknown: fcSubs.predicted_minor === 0,
      primary: true,
      badge: <Badge variant="outline" className="h-5 px-1.5 text-xs text-muted-foreground">不计入合计</Badge>,
      summary: fcSubs.prev_actual_minor > 0 ? `实扣 ${money(fcSubs.prev_actual_minor)}` : "近 30 天无扣费",
    },
    {
      label: "试用将转正",
      icon: Hourglass,
      value: `${trials.length}`,
      unit: "个",
      unknown: false,
      primary: false,
      badge: trials[0]?.next_renewal_at
        ? <Badge variant="outline" className="h-5 border-info/40 px-1.5 text-xs text-info">{relDays(daysBetween(asOf, trials[0].next_renewal_at))}</Badge>
        : undefined,
      summary: trials[0] ? `${trials[0].merchant_name} · ${mmdd(trials[0].next_renewal_at ?? "")}` : "无试用中订阅",
    },
    {
      label: "已退订，仍在扣",
      icon: OctagonAlert,
      value: `${afterCancel.length}`,
      unit: "笔",
      unknown: false,
      primary: false,
      badge: afterCancel.length
        ? <span className="inline-flex h-5 items-center gap-1 rounded-full bg-negative-bg px-1.5 text-xs font-medium text-negative"><OctagonAlert className="size-3" strokeWidth={1.75} aria-hidden />紧急</span>
        : undefined,
      summary: afterCancel[0] ? `${afterCancel[0].s.merchant_name} ${mmdd(afterCancel[0].c.date)} ${money(afterCancel[0].c.amount_minor, "CNY", { whole: true })}` : "无退订后扣费",
    },
    {
      label: "涨价",
      icon: TrendingUp,
      value: `${ups.length}`,
      unit: "项",
      unknown: false,
      primary: false,
      badge: ups.length ? <span className="num text-xs font-medium text-negative">每年多 {money(yearlyMore, "CNY", { whole: true })}</span> : undefined,
      summary: ups[0] ? `${ups[0].s.merchant_name} ${mmdd(ups[0].p.date)} +${(((ups[0].p.to_minor - ups[0].p.from_minor) / ups[0].p.from_minor) * 100).toFixed(1)}%` : "未观察到涨价",
    },
  ];

  return (
    <div className="grid gap-2" data-testid="subs-page">
      {/* 首屏紧凑顶部：左侧 2×2 两行紧凑 KPI 卡，右侧置顶「这几天要你决定的」 */}
      <div className="grid items-stretch gap-2 lg:grid-cols-[minmax(0,1.22fr)_minmax(0,1fr)]" data-testid="subs-top-hero">
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2" data-testid="subs-kpi-grid">
          {compactKpis.map((k) => {
            const Icon = k.icon;
            return (
              <Card key={k.label} className="gap-0.5 px-3 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
                    <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
                    <span className="truncate">{k.label}</span>
                  </span>
                  {k.badge && <span className="shrink-0">{k.badge}</span>}
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <div className={cn("num flex shrink-0 items-baseline gap-1 font-semibold tracking-tight leading-none", k.primary ? "text-xl sm:text-2xl" : "text-xl", k.unknown && "text-muted-foreground")}>
                    {k.value}
                    {k.unit && <span className="text-xs font-normal text-muted-foreground">{k.unit}</span>}
                  </div>
                  <span className="num min-w-0 truncate text-right text-xs text-muted-foreground" title={k.summary}>
                    {k.summary}
                  </span>
                </div>
              </Card>
            );
          })}
        </div>

        <Section
          title="这几天要你决定的"
          icon={BellRing}
          className="gap-1 py-2 [--card-spacing:0.875rem]"
          contentClassName="flex flex-col gap-0.5"
          action={
            reminders.length > 3 ? (
              <Button
                size="xs"
                variant="ghost"
                aria-expanded={remindersExpanded}
                aria-controls="subs-reminders-list"
                onClick={() => setRemindersExpanded((v) => !v)}
              >
                {remindersExpanded ? (
                  <>
                    <ChevronUp className="size-3.5" aria-hidden />
                    收起
                  </>
                ) : (
                  <>
                    <ChevronDown className="size-3.5" aria-hidden />
                    全部 {reminders.length} 项
                  </>
                )}
              </Button>
            ) : (
              <span className="num text-xs text-muted-foreground">{reminders.length} 项</span>
            )
          }
        >
          <div className="sr-only" aria-live="polite" aria-atomic="true">
            {remindersExpanded ? `已展开全部 ${reminders.length} 项待决定订阅` : `当前显示置顶 ${visibleReminders.length} 项待决定订阅`}
          </div>
          {reminders.length === 0 ? (
            <p className="py-1.5 text-xs text-muted-foreground">最近没有试用转正、手动续费或涨价需要处理。</p>
          ) : (
            <ul id="subs-reminders-list" className="flex flex-col divide-y divide-border/80">
              {visibleReminders.map(({ s, f }) => {
                const d = daysBetween(asOf, f.date);
                const what =
                  f.kind === "trial_convert" ? `${mmdd(s.trial_until ?? "")} 前可退 · 转正 ${money(f.amount_minor, "CNY", { whole: true })}/月`
                  : f.kind === "manual" ? `手动续 ${money(f.amount_minor, "CNY", { whole: true })}`
                  : f.kind === "after_cancel" ? `已退仍扣 ${money(f.amount_minor, "CNY", { whole: true })}`
                  : f.kind === "variable" ? "固定账单 · 金额不定"
                  : f.price_up ? `涨价首期 ${money(f.amount_minor, "CNY", { whole: true })}（原 ${money(s.price_minor, "CNY", { whole: true })}）`
                  : `自动续费 ${money(f.amount_minor, "CNY", { whole: true })}`;
                return (
                  <li key={`${s.subscription_id}-${f.date}`} className="first:pt-0 last:pb-0">
                    <button
                      type="button"
                      onClick={() => openSubDrill(s)}
                      className="today-entry-row flex min-h-8 w-full items-center gap-2 px-1 py-0.5 text-left"
                    >
                      <BrandIcon merchant={s.merchant_name} categoryId={s.category_id} size="sm" />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="flex items-center gap-1.5 text-xs font-medium leading-4">
                          <span className="num truncate">{s.merchant_name} · {mmdd(f.date)}</span>
                          <VentureSubscriptionTags subscriptionIdOrName={s.subscription_id} />
                        </span>
                        <span className="num truncate text-xs leading-4 text-muted-foreground">
                          {what}
                        </span>
                      </div>
                      <span className={cn("num shrink-0 rounded-full px-2 py-0.5 text-xs font-medium", d <= 3 ? "bg-[var(--state-warning-bg)] text-warning" : "bg-muted text-muted-foreground")}>
                        {relDays(d)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>

      {truncated && (
        <p className="text-xs text-muted-foreground" role="note">
          浏览器预览只回放最近 60 笔，部分订阅凑不齐两期扣费，周期会显示「未知」；在桌面端查看完整账本。
        </p>
      )}

      <Section
        title={
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span>生命周期</span>
            <span className="num text-xs font-normal text-muted-foreground">
              {from.slice(0, 7)} 至 {rangeEnd.slice(0, 7)} · 点一行看明细
            </span>
          </span>
        }
        icon={ChartGantt}
        className="gap-1 py-2 [--card-spacing:0.875rem]"
        action={
          <ToggleGroup type="single" size="sm" variant="outline" value={kind} onValueChange={(v) => v && (setKind(v as Kind), setSelected(null))} aria-label="订阅还是固定账单" className="[&_[data-slot=toggle-group-item]]:h-7 [&_[data-slot=toggle-group-item]]:text-xs">
            <ToggleGroupItem value="subscription"><Repeat className="size-3.5" strokeWidth={1.75} aria-hidden />订阅 <span className="num text-xs text-muted-foreground">{subsOnly.length}</span></ToggleGroupItem>
            <ToggleGroupItem value="bill"><Receipt className="size-3.5" strokeWidth={1.75} aria-hidden />固定账单 <span className="num text-xs text-muted-foreground">{bills.length}</span></ToggleGroupItem>
            <ToggleGroupItem value="all"><Rows3 className="size-3.5" strokeWidth={1.75} aria-hidden />全部</ToggleGroupItem>
          </ToggleGroup>
        }
        contentClassName="flex flex-col gap-1"
      >
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={flag}
          onValueChange={(v) => v && (setFlag(v as Flag), setSelected(null))}
          aria-label="按状态筛选"
          className="flex-wrap justify-start [&_[data-slot=toggle-group-item]]:h-7 [&_[data-slot=toggle-group-item]]:text-xs"
        >
          <ToggleGroupItem value="any"><Rows3 className="size-3.5" strokeWidth={1.75} aria-hidden />全部 <span className="num text-xs">{ofKind.length}</span></ToggleGroupItem>
          <ToggleGroupItem value="trial" disabled={!count("trial")}><Hourglass className="size-3.5" strokeWidth={1.75} aria-hidden />试用中 <span className="num text-xs">{count("trial")}</span></ToggleGroupItem>
          <ToggleGroupItem value="after_cancel" disabled={!count("after_cancel")}><OctagonAlert className="size-3.5" strokeWidth={1.75} aria-hidden />已退仍扣 <span className="num text-xs">{count("after_cancel")}</span></ToggleGroupItem>
          <ToggleGroupItem value="price_up" disabled={!count("price_up")}><TrendingUp className="size-3.5" strokeWidth={1.75} aria-hidden />涨价 <span className="num text-xs">{count("price_up")}</span></ToggleGroupItem>
          <ToggleGroupItem value="manual" disabled={!count("manual")}><CalendarClock className="size-3.5" strokeWidth={1.75} aria-hidden />需手动续 <span className="num text-xs">{count("manual")}</span></ToggleGroupItem>
          <ToggleGroupItem value="unknown" disabled={!count("unknown")}><CircleHelp className="size-3.5" strokeWidth={1.75} aria-hidden />周期未知 <span className="num text-xs">{count("unknown")}</span></ToggleGroupItem>
        </ToggleGroup>
        {rows.length === 0 ? (
          <EmptyState variant="zero" layout="compact" title="没有符合条件的订阅" description="换个筛选；订阅要至少两期相邻扣费才认得出周期。" />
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
        {sel && <SubDetail s={sel} asOf={asOf} chargeLabel={chargeLabel} />}
        {derived.irregular.length > 0 && (
          <p className="text-xs text-muted-foreground">
            另有 {derived.irregular.map((x) => `${x.merchant_name}（${x.count} 笔）`).join("、")}扣费不规律，没当订阅：像是零散购买。
          </p>
        )}
      </Section>

      <Section
        title="未来 30 天"
        icon={CalendarRange}
        description={`${mmdd(fc.days[0]?.date ?? asOf)} 至 ${mmdd(fc.days[fc.days.length - 1]?.date ?? asOf)} · 柱高 = 预计金额，每一根都不进合计 · 虚框是往前 30 天同一天的实际扣费`}
        action={
          <span className="num text-xs text-muted-foreground">
            预计 <span className="font-semibold text-foreground">{money(fc.predicted_minor)}</span> · 对照 {money(fc.prev_actual_minor)}
          </span>
        }
        contentClassName="flex flex-col gap-3"
      >
        <button
          type="button"
          aria-label="查看未来 30 天预计扣费与往期对照"
          className="block w-full rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            const day = fc.days.find((d) => d.items.length || d.prev_items.length);
            setDrill({
              title: `未来扣费 · ${day?.date ?? asOf}`,
              subtitle: "预计扣费与往期对照",
              body: day ? (
                <div className="divide-y">
                  {day.items.length ? (
                    day.items.map((it) => (
                      <div key={it.name} className="flex justify-between py-2 text-sm">
                        <span>{it.name}</span>
                        <span className="num">{it.amount_minor == null ? "金额不定" : money(it.amount_minor)}</span>
                      </div>
                    ))
                  ) : (
                    <p className="py-2 text-sm text-muted-foreground">无数据，非 0</p>
                  )}
                  {day.prev_items.length === 0 && <p className="py-2 text-xs text-muted-foreground">对照日无数据，非 0</p>}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">无数据，非 0</p>
              ),
              evidence: <p className="text-xs text-muted-foreground">Planner forecast · {day?.prev_date ?? "无来源可追"}</p>,
            });
          }}
        >
          <ForecastBars days={fc.days} />
        </button>
        <ForecastLegend />
        {(fc.unknown.length > 0 || fc.variable.length > 0) && (
          <p className="text-xs text-muted-foreground">
            {fc.unknown.length > 0 && `不预计：${fc.unknown.join("、")}（周期未知）。`}
            {fc.variable.map((v) => `${v.name} ${mmdd(v.date)} 金额不定${v.range ? `（近几期 ${money(v.range.min)}–${money(v.range.max)}）` : ""}`).join("；")}
          </p>
        )}
      </Section>

      <Section title="生命周期清单" icon={ListChecks} description="开始日取第一笔扣费，没有更早账单就写「最早记录」，不猜 · 月化只用已确认扣费序列算，只用于比较，不是合计">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="text-xs text-muted-foreground">订阅</TableHead>
              <TableHead className="text-xs text-muted-foreground">状态</TableHead>
              <TableHead className="text-xs text-muted-foreground">开始</TableHead>
              <TableHead className="text-xs text-muted-foreground">当前周期</TableHead>
              <TableHead className="text-xs text-muted-foreground">下次扣费</TableHead>
              <TableHead className="text-right text-xs text-muted-foreground">月化</TableHead>
              <TableHead className="text-right text-xs text-muted-foreground">近 6 期</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ofKind.map((s) => {
              const confirmed = s.charges.filter((c) => c.status === "confirmed");
              const last = confirmed[confirmed.length - 1];
              const six = confirmed.slice(-6).map((c) => c.amount_minor / 100);
              return (
                <TableRow key={s.subscription_id} data-state={selected === s.subscription_id ? "selected" : undefined} className="h-12">
                  <TableCell>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <BrandIcon merchant={s.merchant_name} categoryId={s.category_id} size="sm" />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-medium">{s.merchant_name}</span>
                          <VentureSubscriptionTags subscriptionIdOrName={s.subscription_id} />
                        </span>
                        <span className="truncate text-xs text-muted-foreground">{s.plan_name ?? cadenceText(s)}</span>
                      </span>
                    </span>
                  </TableCell>
                  <TableCell><StatusChip s={s} asOf={asOf} /></TableCell>
                  <TableCell className="num text-muted-foreground">{s.started_on ? (s.started_at_earliest_record ? `最早记录 ${mmdd(s.started_on)}` : s.started_on) : "早于最早记录"}</TableCell>
                  <TableCell className="num text-muted-foreground">{last && s.next_renewal_at ? `${mmdd(last.date)} → ${mmdd(s.next_renewal_at)}` : last ? `${mmdd(last.date)} → ?` : "—"}</TableCell>
                  <TableCell className="num">
                    {s.next_renewal_at ? (
                      <span className="flex flex-col">
                        <span>{mmdd(s.next_renewal_at)} · {s.next_amount_minor == null ? "金额不定" : money(s.next_amount_minor)}</span>
                        <span className="text-xs text-muted-foreground">{relDays(daysBetween(asOf, s.next_renewal_at))} · 不计入</span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">不预计</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right"><MoneyCell minor={s.monthly_minor} muted={s.lifecycle_status === "ended"} /></TableCell>
                  <TableCell className="text-right">
                    {six.length >= 2 ? <span className="inline-block align-middle"><Sparkline values={six} width={84} height={24} color="var(--series-2)" /></span> : <span className="text-xs text-muted-foreground">不足两期</span>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Section>
      <ChartDetailSheet open={drill != null} onClose={() => setDrill(null)} title={drill?.title ?? ""} subtitle={drill?.subtitle} evidence={drill?.evidence}>{drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}</ChartDetailSheet>
    </div>
  );
}
