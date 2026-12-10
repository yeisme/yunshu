import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize2 } from "lucide-react";
import { AnimatedAmount } from "@/components/yunshu/motion";
import { resolveBrandCardTheme, type BrandCardTheme } from "@/lib/brand-cards";
import type { CoverageResult, DeckTicket, MonthSplit } from "@/lib/derive/subscription-deck";
import type { Subscription } from "@/lib/derive/subscriptions";
import { currencyExponent, formatCurrencyAmount } from "@/lib/fx";
import { money, relDays } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { AccountCoverageStrip } from "./AccountCoverageStrip";
import { DateRulerScrubber } from "./DateRulerScrubber";
import { SubscriptionFullscreenDeck } from "./SubscriptionFullscreenDeck";
import { SubscriptionTicketDeck, ticketAmount, type DeckTicketFace } from "./SubscriptionTicketDeck";
import { clamp, createScrubChannel, dateLabel, type ScrubChannel } from "./scrub-channel";

/** 纯整数分聚合同一天的预计扣费总额；绝不跨币种相加。 */
export function formatSameDaySummary(sameDay: readonly DeckTicket[], masked: boolean): string {
  const count = sameDay.length;
  if (count <= 1) return "";
  if (masked) return `当日 ${count} 项 · 合计 ${PRIVACY_MASK_TEXT}`;

  const totals = new Map<string, number>();
  let variableCount = 0;
  for (const item of sameDay) {
    if (item.amount_minor == null || !Number.isSafeInteger(item.amount_minor)) {
      variableCount += 1;
      continue;
    }
    totals.set(item.currency, (totals.get(item.currency) ?? 0) + item.amount_minor);
  }
  if (totals.size === 0) {
    return `当日 ${count} 项 · 金额不定`;
  }
  const currencies = [...totals.keys()].sort((a, b) => (a === "CNY" ? -1 : b === "CNY" ? 1 : a.localeCompare(b)));
  const parts = currencies.map((cur) => formatCurrencyAmount(totals.get(cur)!, cur));
  const amountText =
    currencies.length === 1
      ? `合计 ${parts[0]}`
      : currencies[0] === "CNY"
        ? `合计 ${parts.join(" + ")}（含外币不折算）`
        : `合计 ${parts.join(" + ")}（多币种不折算）`;
  const varSuffix = variableCount > 0 ? ` · 另 ${variableCount} 项不定额` : "";
  return `当日 ${count} 项 · ${amountText}${varSuffix}`;
}

function sameDayChipAmount(ticket: Pick<DeckTicket, "amount_minor" | "currency">, masked: boolean): string {
  if (masked) return PRIVACY_MASK_TEXT;
  if (ticket.amount_minor == null || !Number.isSafeInteger(ticket.amount_minor)) return "不定额";
  if (ticket.currency === "CNY" && ticket.amount_minor % 100 === 0) {
    return money(ticket.amount_minor, "CNY", { whole: true });
  }
  return formatCurrencyAmount(ticket.amount_minor, ticket.currency);
}

export function SameDayTicketChips({
  date,
  entries,
  selected,
  themes,
  masked,
  channel,
  onCommit,
}: {
  date: string;
  entries: readonly { ticket: DeckTicketFace; deckIndex: number }[];
  selected: number;
  themes: readonly BrandCardTheme[];
  masked: boolean;
  channel: ScrubChannel;
  onCommit: (index: number) => void;
}) {
  return (
    <div
      role="group"
      aria-label={`${dateLabel(date)} 同日订阅切换`}
      data-testid="subs-same-day-switcher"
      className="flex flex-wrap items-center gap-1.5"
    >
      {entries.map(({ ticket: item, deckIndex }) => {
        const isActive = deckIndex === selected;
        const itemTheme = themes[deckIndex];
        return (
          <button
            key={item.key}
            type="button"
            aria-pressed={isActive}
            data-testid={`subs-same-day-chip-${item.subscription_id}`}
            onClick={() => {
              channel.animateTo(deckIndex, { onComplete: onCommit });
            }}
            className={cn(
              "inline-flex min-h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-9",
              isActive
                ? "border-primary/45 bg-primary/12 font-medium text-foreground shadow-2xs"
                : "border-border-hairline bg-muted/45 text-muted-foreground hover:bg-muted/80 hover:text-foreground",
            )}
          >
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: itemTheme?.surfaceColor ?? "var(--primary)" }}
            />
            <span className="max-w-36 truncate">{item.merchant_name}</span>
            <span className="num shrink-0 text-[11px] text-muted-foreground">
              {sameDayChipAmount(item, masked)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function DeckPaginationDots({
  tickets,
  selected,
  activeTheme,
  themes,
  masked,
  channel,
  onCommit,
}: {
  tickets: readonly DeckTicketFace[];
  selected: number;
  activeTheme: BrandCardTheme | null;
  themes: readonly BrandCardTheme[];
  masked: boolean;
  channel: ScrubChannel;
  onCommit: (index: number) => void;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-center gap-0.5"
      role="tablist"
      aria-label="切换订阅票根"
      data-testid="subs-deck-dots"
    >
      {tickets.map((t, idx) => {
        const active = idx === selected;
        const amount = ticketAmount(t, masked);
        const dotTitle = `${t.merchant_name} · ${dateLabel(t.date)} · ${amount}`;
        const dotTheme = themes[idx];
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={active}
            title={dotTitle}
            aria-label={`切换到第 ${idx + 1} 张：${dotTitle}`}
            onClick={() => {
              channel.animateTo(idx, { onComplete: onCommit });
            }}
            className="inline-flex min-h-6 min-w-6 cursor-pointer items-center justify-center rounded-full px-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-8 max-md:min-w-6"
          >
            <span
              aria-hidden="true"
              data-dot-active={active ? "true" : undefined}
              className={cn(
                "block h-1.5 rounded-full transition-all duration-300",
                active
                  ? "w-6 ring-1 ring-foreground/15"
                  : "w-1.5 bg-foreground/35 hover:bg-foreground/60",
              )}
              style={
                active
                  ? { backgroundColor: activeTheme?.surfaceColor ?? dotTheme?.surfaceColor ?? "var(--primary)" }
                  : undefined
              }
            />
          </button>
        );
      })}
    </div>
  );
}

export function SubscriptionTicketHero({
  asOf,
  tickets,
  excludedUnknownCycle,
  month,
  coverage,
  coverageStatus,
  subscriptionsById,
  accountNames,
  onOpen,
  onBook,
  onEdit,
  onPause,
}: {
  asOf: string;
  tickets: readonly DeckTicketFace[];
  excludedUnknownCycle: number;
  month: MonthSplit;
  coverage: CoverageResult;
  coverageStatus: "ready" | "loading" | "error";
  subscriptionsById?: ReadonlyMap<string, Subscription>;
  accountNames?: ReadonlyMap<string, string>;
  onOpen: (id: string) => void;
  onBook?: (id: string) => void;
  onEdit?: (id: string) => void;
  onPause?: (id: string) => void;
}) {
  const glowStopRef = useRef<SVGStopElement>(null);
  const glowMidStopRef = useRef<SVGStopElement>(null);
  const fullscreenTriggerRef = useRef<HTMLButtonElement>(null);
  const glowId = useId();
  const [key, setKey] = useState<string | null>(null);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const selected = Math.max(
    0,
    tickets.findIndex((t) => t.key === key),
  );
  const ticket = tickets[selected];
  const channel = useMemo(() => createScrubChannel(tickets.map((t) => t.dayOffset)), [tickets]);
  const themes = useMemo(() => tickets.map((t) => resolveBrandCardTheme(t.merchant_name)), [tickets]);
  const activeTheme = themes[selected] ?? null;
  const { masked } = usePrivacy();
  const sameDayTickets = useMemo(() => {
    if (!ticket) return [];
    const entries: { ticket: DeckTicket; deckIndex: number }[] = [];
    for (let i = 0; i < tickets.length; i += 1) {
      const item = tickets[i]!;
      if (item.date === ticket.date) entries.push({ ticket: item, deckIndex: i });
    }
    return entries;
  }, [tickets, ticket]);
  const sameDaySummary = useMemo(
    () => formatSameDaySummary(sameDayTickets.map((entry) => entry.ticket), masked),
    [sameDayTickets, masked],
  );

  useLayoutEffect(() => () => channel.stop(), [channel]);

  useLayoutEffect(() => {
    const unsubscribe = channel.subscribe(({ index }) => {
      if (!themes.length || !glowStopRef.current) return;
      const pos = clamp(Math.round(index), 0, themes.length - 1);
      const t = themes[pos];
      if (t) {
        glowStopRef.current.setAttribute("stop-color", t.surfaceColor);
        glowMidStopRef.current?.setAttribute("stop-color", t.surfaceColor);
      }
    });
    if (channel.get().settled) {
      channel.index(selected, true);
    }
    return () => {
      unsubscribe();
    };
  }, [channel, themes, selected]);

  const commit = (i: number) => setKey(tickets[i]?.key ?? null);
  const control = { tickets, channel, selected, onCommit: commit };
  const variable = month.byCurrency.reduce((sum, row) => sum + row.variable_count, 0);
  const allMonthSettled =
    month.byCurrency.length > 0 &&
    month.byCurrency.every((row) => row.forecast_minor === 0 && row.forecast_count === 0);

  return (
    <section
      className="relative isolate flex min-w-0 flex-col gap-3 overflow-clip rounded-2xl border border-border bg-card p-4 text-foreground shadow-sm md:p-6"
      data-testid="subs-ticket-hero"
    >
      {/* 克制柔光径向环境晕：让高饱和品牌色卡成为视觉主角，取代厚重深蓝纯色幕布 */}
      <svg
        aria-hidden="true"
        data-testid="subs-ambient-glow"
        viewBox="0 0 800 480"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 -z-10 size-full"
      >
        <defs>
          <radialGradient id={glowId} cx="50%" cy="36%" r="58%">
            <stop
              ref={glowStopRef}
              offset="0%"
              stopColor={activeTheme?.surfaceColor ?? "var(--primary)"}
              stopOpacity={0.14}
            />
            <stop
              ref={glowMidStopRef}
              offset="52%"
              stopColor={activeTheme?.surfaceColor ?? "var(--primary)"}
              stopOpacity={0.04}
            />
            <stop offset="100%" stopColor="var(--card)" stopOpacity={0} />
          </radialGradient>
        </defs>
        <rect x={0} y={0} width={800} height={480} fill={`url(#${glowId})`} />
      </svg>

      <h2 className="sr-only">订阅票根 · 未来 30 天预计扣费</h2>
      {ticket ? (
        <>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="num text-xl leading-tight font-semibold tracking-tight text-foreground">
                {relDays(ticket.dayOffset)}
              </p>
              <p className="text-xs text-muted-foreground">{dateLabel(ticket.date)}</p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {sameDayTickets.length > 1 && sameDaySummary && (
                <span
                  data-testid="subs-same-day-summary"
                  className="num inline-flex min-h-7 max-w-full items-center rounded-full border border-primary/25 bg-primary/10 px-2.5 text-[11px] font-medium text-primary"
                >
                  {sameDaySummary}
                </span>
              )}
              {tickets.length > 1 && (
                <span
                  data-testid="subs-deck-counter"
                  className="num inline-flex min-h-7 items-center rounded-full border border-border-hairline bg-muted/45 px-2.5 text-[11px] font-medium text-muted-foreground"
                >
                  {selected + 1} / {tickets.length}
                </span>
              )}
              {selected !== 0 && (
                <button
                  type="button"
                  className="min-h-8 cursor-pointer rounded-lg border border-border-hairline bg-card/85 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    channel.animateTo(0, { onComplete: commit });
                  }}
                >
                  回到最近
                </button>
              )}
              <button
                ref={fullscreenTriggerRef}
                type="button"
                data-testid="subs-fullscreen-trigger"
                aria-label="全屏浏览订阅卡片"
                onClick={() => setFullscreenOpen(true)}
                className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-border-hairline bg-card/85 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-9"
              >
                <Maximize2 className="size-3.5 text-primary" aria-hidden="true" />
                <span>全屏</span>
              </button>
            </div>
          </div>
          {sameDayTickets.length > 1 && (
            <SameDayTicketChips
              date={ticket.date}
              entries={sameDayTickets}
              selected={selected}
              themes={themes}
              masked={masked}
              channel={channel}
              onCommit={commit}
            />
          )}
          <div className="max-sm:-mx-4">
            <SubscriptionTicketDeck {...control} onOpen={onOpen} />
          </div>
          {tickets.length > 1 && tickets.length <= 16 && (
            <DeckPaginationDots
              tickets={tickets}
              selected={selected}
              activeTheme={activeTheme}
              themes={themes}
              masked={masked}
              channel={channel}
              onCommit={commit}
            />
          )}
          <DateRulerScrubber {...control} asOf={asOf} />
          <SubscriptionFullscreenDeck
            open={fullscreenOpen}
            onClose={() => {
              setFullscreenOpen(false);
              requestAnimationFrame(() => fullscreenTriggerRef.current?.focus({ preventScroll: true }));
            }}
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
        </>
      ) : (
        <div
          className="ys-ticket ys-ticket-vertical grid min-h-32 place-items-center px-4 text-sm"
          data-testid="subs-ticket-empty"
        >
          未来 30 天没有预计扣费
        </div>
      )}
      <div className="ys-ticket grid gap-3 p-4 sm:p-5" data-testid="subs-month-split">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-muted-foreground">{Number(month.month.slice(5))}月 · 月结</p>
          {allMonthSettled && (
            <span
              data-testid="subs-month-settled-pill"
              className="inline-flex items-center rounded-full border border-positive/25 bg-positive-bg px-2 py-0.5 text-[11px] font-medium text-positive"
            >
              本月待扣已结清
            </span>
          )}
        </div>
        {month.byCurrency.length === 0 && <p className="text-sm text-muted-foreground">本月暂无已扣或预计扣费</p>}
        {month.byCurrency.slice(0, 2).map((row) => {
          const standard = (currencyExponent(row.currency) ?? 2) === 2;
          const totalMinor = Math.max(0, row.paid_minor) + Math.max(0, row.forecast_minor);
          const paidPct = totalMinor > 0 ? Math.min(100, Math.max(0, (row.paid_minor / totalMinor) * 100)) : 0;
          const hasPendingForecast = row.forecast_minor > 0 || row.forecast_count > 0;
          return (
            <div className="grid min-w-0 gap-2" key={row.currency}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                  <span className="text-muted-foreground">本月已扣</span>
                  {standard ? (
                    <AnimatedAmount
                      minor={row.paid_minor}
                      currency={row.currency}
                      split="ticket"
                      className="font-semibold text-foreground"
                    />
                  ) : (
                    <strong className="num text-xl text-foreground">
                      {ticketAmount({ amount_minor: row.paid_minor, currency: row.currency }, masked)}
                    </strong>
                  )}
                  <span className="num text-muted-foreground">{row.paid_count} 笔</span>
                </div>
                <p className="num text-xs text-muted-foreground">
                  预计待扣{" "}
                  <span className={cn("font-medium whitespace-nowrap", hasPendingForecast ? "text-foreground" : "text-muted-foreground")}>
                    {ticketAmount({ amount_minor: row.forecast_minor, currency: row.currency }, masked)}
                  </span>{" "}
                  · {row.forecast_count} 笔 · {hasPendingForecast ? "不计入已发生" : "已全部结清"}
                </p>
              </div>
              <div
                role="group"
                aria-label={`${row.currency} 已扣与预计待扣`}
                data-testid={`subs-month-track-${row.currency}`}
                className="flex h-2 w-full overflow-hidden rounded-full bg-muted ring-1 ring-border-hairline"
              >
                {paidPct > 0 && (
                  <div
                    className={cn(
                      "h-full transition-[width] duration-200",
                      hasPendingForecast ? "bg-primary" : "bg-positive",
                    )}
                    style={{ width: `${paidPct}%` }}
                  />
                )}
                {hasPendingForecast && paidPct < 100 && (
                  <div className="ys-hatch-future h-full flex-1 border-l border-border/70" />
                )}
              </div>
            </div>
          );
        })}
        {month.byCurrency.length > 2 && <p className="text-xs">另有 {month.byCurrency.length - 2} 币种</p>}
        {month.pending_count > 0 && <p className="text-xs">{month.pending_count} 笔待确认，未计入已扣</p>}
        {variable > 0 && <p className="text-xs">{variable} 笔金额不定，未计入预计金额</p>}
        {excludedUnknownCycle > 0 && <p className="text-xs">另有 {excludedUnknownCycle} 项周期未知，未画入</p>}
        <AccountCoverageStrip coverage={coverage} status={coverageStatus} />
      </div>
    </section>
  );
}
