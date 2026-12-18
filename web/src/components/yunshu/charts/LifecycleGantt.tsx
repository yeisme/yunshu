import { useRef, useState, type KeyboardEvent } from "react";
import { CircleHelp, TrendingUp } from "lucide-react";
import type { Subscription } from "@/lib/derive/subscriptions";
import { cadenceText } from "@/lib/derive/subscriptions";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { addMonths, daysBetween, money, mmdd } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import {
  ChartEmptyState,
  ChartFloatingTooltip,
  ChartSparseSummary,
  ChartTooltipCard,
  ChartUnitBar,
  pickResponsiveIndices,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

export interface LifecycleGanttProps {
  subs: Subscription[];
  /** 时间窗（含两端，YYYY-MM-DD） */
  from: string;
  to: string;
  asOf: string;
  selected: string | null;
  onSelect: (id: string) => void;
  /** 统一下钻回调 */
  onPointSelect?: ChartPointSelectHandler<Subscription>;
  chargeLabel: string;
}

interface GanttReadout {
  merchant: string;
  badge: string;
  detail: string;
  tone: "positive" | "warning" | "negative" | "info" | "neutral";
  rowIndex: number;
  xPct: number;
}

const READOUT_TONE_CLS: Record<GanttReadout["tone"], string> = {
  positive: "bg-positive-bg text-positive",
  warning: "bg-warning-bg text-warning",
  negative: "bg-negative-bg text-negative",
  info: "bg-info-bg text-info-text",
  neutral: "bg-muted text-muted-foreground",
};

const dot = "absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full";

/**
 * 订阅生命周期甘特：每行一个订阅，左边已发生、右边是预计（不计入）。
 * 五种标记：扣费点（实心）/ 预计（虚线空心）/ 试用（条纹）/ 已退仍扣（红点加环）/ 需手动续（琥珀菱形），另有涨价箭头与周期未知。
 * 键盘：整张图一个 Tab 位，↑↓ 在订阅间移动，Enter/Space 选中看详情。
 */
export function LifecycleGantt({ subs, from, to, asOf, selected, onSelect, onPointSelect, chargeLabel }: LifecycleGanttProps) {
  const theme = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const listRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(0);
  const [readout, setReadout] = useState<GanttReadout | null>(null);
  // 窄屏：键盘提示换成触屏说法；月份标签最小间距放到 40px（「6 月」「10 月」这类短标签不会撞，轴上能多标一两个月）
  const isMobile = useIsMobile();

  const buildPayload = (s: Subscription): ChartDrilldownPayload<Subscription> => {
    const confirmed = s.charges.filter((c) => c.status === "confirmed");
    const unknown = s.billing_period === "unknown" || s.billing_period === "irregular";
    return {
      chartId: "lifecycle-gantt",
      title: s.merchant_name,
      time: s.next_renewal_at ? `下次 ${s.next_renewal_at}` : `${from.slice(0, 7)} 至 ${to.slice(0, 7)}`,
      value: s.price_minor != null ? money(s.price_minor) : s.variable ? `${money(s.variable.min, "CNY", { whole: true })}–${money(s.variable.max, "CNY", { whole: true })}` : "—",
      rawValue: s.price_minor,
      unit: "元/期",
      source: "Ledger.Entries 推导周期",
      status: unknown ? "unavailable" : s.charges.some((c) => c.after_cancel) ? "partial" : "observed",
      statusLabel: cadenceText(s),
      note: `${confirmed.length} 笔已扣${s.declared ? " · 含订阅档案" : ""}`,
      breakdown: s.charges.slice(-5).map((c) => ({
        label: `${c.date} · ${c.status === "pending" ? "待确认" : c.after_cancel ? "退订后仍扣" : chargeLabel}`,
        value: money(c.amount_minor),
        tone: c.after_cancel ? "negative" : c.status === "pending" ? "warning" : "default",
      })),
      formula: "subs-lifecycle-v1",
      raw: s,
    };
  };

  const drill = useChartDrilldown<Subscription>(subs.length, {
    onPointSelect,
    legacySelect: (raw) => onSelect(raw.subscription_id),
    buildPayload: (idx) => {
      const s = subs[idx];
      return s ? buildPayload(s) : null;
    },
    insideButton,
  });

  if (subs.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="zero"
          reason="暂无周期性订阅或固定账单"
          detail="导入至少两期连续账单后自动识别订阅周期。"
        />
      </div>
    );
  }

  const usable = subs.filter((s) => s.charges.length >= 2 || s.forecasts.length > 0 || s.next_renewal_at);
  if (usable.length < 3) {
    const summaryItems = subs.map((s) => {
      const priceText =
        s.price_minor != null
          ? money(s.price_minor, s.currency)
          : s.variable
            ? `${money(s.variable.min, s.currency, { whole: true })}–${money(s.variable.max, s.currency, { whole: true })}`
            : "金额不定";
      const meta = [cadenceText(s)];
      if (s.charges.length > 0) meta.push(`${s.charges.length} 笔扣费`);
      if (s.next_renewal_at) meta.push(`下次 ${mmdd(s.next_renewal_at)}`);
      return {
        key: s.subscription_id,
        merchant: s.merchant_name,
        title: s.merchant_name,
        label: meta.join(" · "),
        valueText: priceText,
        payload: buildPayload(s),
      };
    });
    return (
      <div ref={wrapRef} data-sparse-tier="too_sparse">
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="订阅周期摘要"
          insideButton={insideButton}
          summaryText={usable.length === 0 ? "暂无已确认周期的订阅，记满两次扣费后自动生成时间轴。" : undefined}
          onSelect={(idx, pl) => drill.triggerAt(idx, pl)}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const total = Math.max(1, daysBetween(from, to));
  const x = (d: string) => Math.max(0, Math.min(100, (daysBetween(from, d) / total) * 100));
  const months: string[] = [];
  for (let m = `${from.slice(0, 7)}-01`; m <= to; m = addMonths(m, 1, 1)) if (m >= from) months.push(m);

  const labelColPx = width > 0 && width < 640 ? 152 : 208;
  const timelinePx = Math.max(180, (width > 0 ? width : 720) - labelColPx - 12);
  const visibleMonthIdx = pickResponsiveIndices(months.length, timelinePx, isMobile ? 40 : 52);
  const asOfPct = x(asOf);
  const minTodayGapPct = (58 / timelinePx) * 100;

  const active = Math.min(cursor, Math.max(0, subs.length - 1));
  const buildRowReadout = (s: Subscription, rowIndex: number): GanttReadout => {
    const confirmedCount = s.charges.filter((c) => c.status === "confirmed").length;
    const latestUp = s.price_changes.filter((p) => p.to_minor > p.from_minor).at(-1);
    const hasAfterCancel = s.charges.some((c) => c.after_cancel);
    const amountText =
      s.price_minor != null && Number.isSafeInteger(s.price_minor)
        ? money(s.price_minor)
        : s.variable
          ? `${money(s.variable.min, "CNY", { whole: true })}–${money(s.variable.max, "CNY", { whole: true })}`
          : "金额不定";
    return {
      merchant: s.merchant_name,
      badge: hasAfterCancel ? "已退仍扣" : latestUp ? "观察到涨价" : cadenceText(s),
      detail: `${amountText} · 已扣 ${confirmedCount} 笔${s.next_renewal_at ? ` · 下次 ${s.next_renewal_at}` : ""}${latestUp ? ` · 涨价 ${money(latestUp.from_minor)}→${money(latestUp.to_minor)}` : ""}`,
      tone: hasAfterCancel || latestUp ? "negative" : s.lifecycle_status === "trial" ? "info" : "neutral",
      rowIndex,
      xPct: asOfPct,
    };
  };
  const focusRow = (i: number) => {
    const next = Math.max(0, Math.min(subs.length - 1, i));
    setCursor(next);
    const target = subs[next];
    if (target) setReadout(buildRowReadout(target, next));
    listRef.current?.querySelectorAll<HTMLDivElement>("[role=option]")[next]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>, i: number, s: Subscription) => {
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      focusRow(i + 1);
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      focusRow(i - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusRow(0);
    } else if (e.key === "End") {
      e.preventDefault();
      focusRow(subs.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      drill.triggerAt(i, buildPayload(s));
    }
  };

  const ganttWidth = labelColPx + 12 + timelinePx;
  const ganttHeight = Math.max(120, subs.length * 44);

  return (
    <div
      ref={wrapRef}
      className="flex flex-col gap-3 [--label-w:9.5rem] sm:[--label-w:13rem]"
      onMouseLeave={() => setReadout(null)}
    >
      <ChartUnitBar unit="时间（月） · 单期金额（元）" right={<span>{isMobile ? "点一行查看明细" : "点击订阅查看扣费明细"}</span>} />
      <div className="grid grid-cols-[var(--label-w)_1fr] items-end gap-3 text-xs text-muted-foreground">
        <span className="pl-1">订阅 · 周期</span>
        <div className="relative h-5" aria-hidden="true">
          {months.map((m, idx) => {
            if (!visibleMonthIdx.has(idx)) return null;
            const mPct = x(m);
            if (Math.abs(mPct - asOfPct) < minTodayGapPct) return null;
            return (
              <span
                key={m}
                className={cn(
                  "num absolute whitespace-nowrap",
                  mPct < 6 ? "translate-x-0" : mPct > 94 ? "-translate-x-full" : "-translate-x-1/2",
                )}
                style={{ left: `${mPct}%` }}
              >
                {m.slice(5, 7) === "01" ? `${m.slice(0, 4)} · 1 月` : `${+m.slice(5, 7)} 月`}
              </span>
            );
          })}
        </div>
      </div>
      <div className="relative">
        {readout && (
          <ChartFloatingTooltip
            x={labelColPx + 12 + (readout.xPct / 100) * timelinePx}
            yPct={((readout.rowIndex + 0.5) / Math.max(1, subs.length)) * 100}
            containerWidth={ganttWidth}
            containerHeight={ganttHeight}
            placement="top"
            estimatedWidth={244}
            estimatedHeight={82}
            data-testid="gantt-live-readout"
          >
            <ChartTooltipCard
              title={readout.merchant}
              value={
                <span className={cn("rounded-full px-1.5 py-0.5 text-2xs font-medium", READOUT_TONE_CLS[readout.tone])}>
                  {readout.badge}
                </span>
              }
              subtitle={readout.detail}
            />
          </ChartFloatingTooltip>
        )}
        {/* 月份网格线与「今天」线，叠在时间轴那一列上 */}
        <div className="pointer-events-none absolute inset-y-0 right-0 left-[calc(var(--label-w)+0.75rem)]" aria-hidden="true">
          {months.map((m) => (
            <span key={m} className="absolute inset-y-0 border-l border-border/70" style={{ left: `${x(m)}%` }} />
          ))}
          <span
            className="absolute inset-y-0 border-l border-dashed"
            style={{ left: `${asOfPct}%`, borderColor: theme.accentSafe }}
          />
          <span
            className={cn(
              "num absolute -top-5 rounded bg-card px-1 text-xs font-medium whitespace-nowrap",
              asOfPct < 8 ? "translate-x-0" : asOfPct > 92 ? "-translate-x-full" : "-translate-x-1/2",
            )}
            style={{ left: `${asOfPct}%`, color: theme.accentSafe }}
          >
            今天 {mmdd(asOf)}
          </span>
        </div>
        <div ref={listRef} role="listbox" aria-label="订阅生命周期" className="relative flex flex-col">
          {subs.map((s, i) => {
            const confirmed = s.charges.filter((c) => c.status === "confirmed");
            const cancelled = s.cancel_effective_at != null && s.cancel_effective_at <= asOf;
            const start = s.started_on && s.started_on > from ? s.started_on : from;
            const end = cancelled && !s.charges.some((c) => c.after_cancel)
              ? s.cancel_effective_at!
              : s.forecasts.length || s.next_renewal_at
                ? to
                : (confirmed[confirmed.length - 1]?.date ?? start);
            const unknown = s.billing_period === "unknown" || s.billing_period === "irregular";
            const price =
              s.price_minor != null
                ? money(s.price_minor)
                : s.variable
                  ? `${money(s.variable.min, "CNY", { whole: true })}–${money(s.variable.max, "CNY", { whole: true })}`
                  : "金额不定";
            const sel = selected === s.subscription_id;
            const summary = `${s.merchant_name}：${cadenceText(s)}，${confirmed.length} 笔已扣${s.next_renewal_at ? `，下次 ${s.next_renewal_at}` : ""}`;
            return (
              <div
                key={s.subscription_id}
                role="option"
                aria-selected={sel}
                aria-label={summary}
                tabIndex={i === active ? 0 : -1}
                onFocus={() => {
                  setCursor(i);
                  setReadout(buildRowReadout(s, i));
                }}
                onBlur={() => setReadout((cur) => (cur?.rowIndex === i ? null : cur))}
                onMouseEnter={() => setReadout(buildRowReadout(s, i))}
                onClick={() => drill.triggerAt(i, buildPayload(s))}
                onKeyDown={(e) => onKey(e, i, s)}
                className={cn(
                  "grid min-h-[42px] cursor-pointer grid-cols-[var(--label-w)_1fr] items-center gap-3 rounded-md px-1 py-1.5 transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  sel && "bg-muted",
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <BrandIcon merchant={s.merchant_name} categoryId={s.category_id} size="sm" />
                  <div className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1 truncate text-sm font-medium">
                      <span className="truncate">{s.merchant_name}</span>
                      {s.declared && <span className="shrink-0 rounded bg-muted px-1 text-xs font-normal text-muted-foreground">已登记</span>}
                    </span>
                    <span className={cn("num truncate text-xs text-muted-foreground", unknown && "text-warning")}>
                      {unknown ? cadenceText(s) : `${cadenceText(s)} · ${price}`}
                    </span>
                  </div>
                </div>
                <div className="relative h-7">
                  {/* 生效期 */}
                  <span
                    className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-foreground/15 dark:bg-foreground/25"
                    style={{ left: `${x(start)}%`, width: `${Math.max(0.6, x(end) - x(start))}%` }}
                  />
                  {/* 试用 */}
                  {s.trial_until && s.started_on && (
                    <span
                      className="trial-stripes absolute top-1/2 h-3 -translate-y-1/2 rounded-sm border border-info/50"
                      style={{ left: `${x(s.started_on)}%`, width: `${Math.max(0.8, x(s.trial_until) - x(s.started_on))}%` }}
                      onMouseEnter={() =>
                        setReadout({
                          merchant: s.merchant_name,
                          badge: "试用期",
                          detail: `${s.started_on} 至 ${s.trial_until}`,
                          tone: "info",
                          rowIndex: i,
                          xPct: (x(s.started_on!) + x(s.trial_until!)) / 2,
                        })
                      }
                      onMouseLeave={() => setReadout(buildRowReadout(s, i))}
                    />
                  )}
                  {/* 退订生效 */}
                  {s.cancel_effective_at && (
                    <span
                      className="absolute top-1/2 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                      style={{ left: `${x(s.cancel_effective_at)}%`, backgroundColor: theme.negativeSafe }}
                      onMouseEnter={() =>
                        setReadout({
                          merchant: s.merchant_name,
                          badge: "已标记退订",
                          detail: `${s.cancel_effective_at} 生效`,
                          tone: "negative",
                          rowIndex: i,
                          xPct: x(s.cancel_effective_at!),
                        })
                      }
                      onMouseLeave={() => setReadout(buildRowReadout(s, i))}
                    />
                  )}
                  {/* 已发生的扣费 */}
                  {s.charges
                    .filter((c) => c.date >= from && c.date <= to)
                    .map((c) => (
                      <span
                        key={c.entry_id}
                        className={cn(
                          dot,
                          c.status === "pending"
                            ? "border-2 border-warning bg-card"
                            : c.after_cancel
                              ? "ring-3 ring-negative/30"
                              : "",
                        )}
                        style={{
                          left: `${x(c.date)}%`,
                          backgroundColor:
                            c.status === "pending" ? undefined : c.after_cancel ? theme.negativeSafe : theme.series1Safe,
                        }}
                        onMouseEnter={() =>
                          setReadout({
                            merchant: s.merchant_name,
                            badge: c.status === "pending" ? "待确认（不计入）" : c.after_cancel ? "退订后仍扣" : chargeLabel,
                            detail: `${c.date} · ${money(c.amount_minor)}${c.price_up ? " · 涨价" : ""}`,
                            tone: c.after_cancel ? "negative" : c.status === "pending" ? "warning" : "positive",
                            rowIndex: i,
                            xPct: x(c.date),
                          })
                        }
                        onMouseLeave={() => setReadout(buildRowReadout(s, i))}
                      />
                    ))}
                  {/* 观察到 / 已通知的涨价 */}
                  {s.price_changes
                    .filter((p) => p.to_minor > p.from_minor && p.date >= from && p.date <= to)
                    .map((p) => (
                      <span
                        key={`${p.date}-up`}
                        className="absolute -top-1 -translate-x-1/2"
                        style={{ left: `${x(p.date)}%` }}
                        onMouseEnter={() =>
                          setReadout({
                            merchant: s.merchant_name,
                            badge: p.announced ? "涨价（已通知）" : "观察到涨价",
                            detail: `${p.date} · ${money(p.from_minor)} → ${money(p.to_minor)}`,
                            tone: "negative",
                            rowIndex: i,
                            xPct: x(p.date),
                          })
                        }
                        onMouseLeave={() => setReadout(buildRowReadout(s, i))}
                      >
                        <TrendingUp
                          className="size-3.5 text-negative"
                          strokeWidth={2.25}
                          aria-hidden="true"
                        />
                      </span>
                    ))}
                  {/* 预计（不计入） */}
                  {s.forecasts
                    .filter((f) => f.date <= to)
                    .map((f) =>
                      f.kind === "manual" ? (
                        <span
                          key={f.date}
                          className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px]"
                          style={{ left: `${x(f.date)}%`, backgroundColor: theme.warningSafe }}
                          onMouseEnter={() =>
                            setReadout({
                              merchant: s.merchant_name,
                              badge: "需手动续费",
                              detail: `${f.date} · ${f.amount_minor == null ? "金额待定" : money(f.amount_minor)} · 不计入`,
                              tone: "warning",
                              rowIndex: i,
                              xPct: x(f.date),
                            })
                          }
                          onMouseLeave={() => setReadout(buildRowReadout(s, i))}
                        />
                      ) : (
                        <span
                          key={f.date}
                          className={cn(
                            dot,
                            "border-2 border-dashed bg-card",
                            f.kind === "after_cancel"
                              ? "border-negative"
                              : f.kind === "trial_convert"
                                ? "border-info"
                                : "border-muted-foreground",
                          )}
                          style={{ left: `${x(f.date)}%` }}
                          onMouseEnter={() =>
                            setReadout({
                              merchant: s.merchant_name,
                              badge:
                                f.kind === "after_cancel"
                                  ? "预计（若不处理还会扣）"
                                  : f.kind === "trial_convert"
                                    ? "预计（试用转正）"
                                    : f.kind === "variable"
                                      ? "预计（金额不定）"
                                      : "预计扣费",
                              detail: `${f.date} · ${f.amount_minor == null ? "金额不定" : money(f.amount_minor)} · 不计入`,
                              tone:
                                f.kind === "after_cancel"
                                  ? "negative"
                                  : f.kind === "trial_convert"
                                    ? "info"
                                    : "neutral",
                              rowIndex: i,
                              xPct: x(f.date),
                            })
                          }
                          onMouseLeave={() => setReadout(buildRowReadout(s, i))}
                        />
                      ),
                    )}
                  {/* 窄屏时间轴只有 ~125px，这枚 60px 的胶囊会盖住「已退仍扣」等标记；左列第二行已用琥珀色写了「不规律」，窄屏不再重复 */}
                  {unknown && (
                    <span
                      className="absolute top-1/2 right-0 -translate-y-1/2 rounded-full border border-dashed border-warning/60 px-1.5 text-xs text-muted-foreground max-md:hidden"
                      onMouseEnter={() =>
                        setReadout({
                          merchant: s.merchant_name,
                          badge: "周期未知",
                          detail: "至少两期相邻扣费才能给出周期，暂不预计",
                          tone: "warning",
                          rowIndex: i,
                          xPct: 92,
                        })
                      }
                      onMouseLeave={() => setReadout(buildRowReadout(s, i))}
                    >
                      <CircleHelp className="mr-0.5 inline size-3" strokeWidth={1.75} aria-hidden="true" />
                      不预计
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <GanttLegend chargeLabel={chargeLabel} solidColor={theme.series1Safe} />
      {drill.sheetElement}
    </div>
  );
}

function GanttLegend({ chargeLabel, solidColor }: { chargeLabel: string; solidColor: string }) {
  const item = (mark: React.ReactNode, text: string) => (
    <span className="inline-flex items-center gap-1.5">
      <span className="relative inline-grid h-3 w-4 place-items-center" aria-hidden="true">
        {mark}
      </span>
      {text}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
      {item(<i className="size-2.5 rounded-full" style={{ backgroundColor: solidColor }} />, chargeLabel)}
      {item(<i className="size-2.5 rounded-full border-2 border-warning bg-card" />, "待确认（不计入）")}
      {item(<i className="h-1.5 w-4 rounded-full bg-foreground/20" />, "生效期")}
      {item(<i className="size-2.5 rounded-full border-2 border-dashed border-muted-foreground bg-card" />, "预计（不计入）")}
      {item(<i className="trial-stripes h-3 w-4 rounded-sm border border-info/50" />, "试用")}
      {item(<i className="size-2.5 rounded-full bg-negative ring-3 ring-negative/30" />, "已退仍扣")}
      {item(<i className="size-2.5 rotate-45 rounded-[2px] bg-warning" />, "需手动续")}
      {item(<TrendingUp className="size-3.5 text-negative" strokeWidth={2.25} aria-hidden="true" />, "涨价")}
      {item(<CircleHelp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />, "周期未知，不预计")}
    </div>
  );
}
