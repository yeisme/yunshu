import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatedAmount } from "@/components/yunshu/motion";
import { resolveBrandCardTheme } from "@/lib/brand-cards";
import type { CoverageResult, DeckTicket, MonthSplit } from "@/lib/derive/subscription-deck";
import { currencyExponent } from "@/lib/fx";
import { relDays } from "@/lib/format";
import { usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { AccountCoverageStrip } from "./AccountCoverageStrip";
import { DateRulerScrubber } from "./DateRulerScrubber";
import { SubscriptionTicketDeck, ticketAmount } from "./SubscriptionTicketDeck";
import { clamp, createScrubChannel, dateLabel } from "./scrub-channel";

export function SubscriptionTicketHero({
  asOf,
  tickets,
  excludedUnknownCycle,
  month,
  coverage,
  coverageStatus,
  onOpen,
}: {
  asOf: string;
  tickets: readonly DeckTicket[];
  excludedUnknownCycle: number;
  month: MonthSplit;
  coverage: CoverageResult;
  coverageStatus: "ready" | "loading" | "error";
  onOpen: (id: string) => void;
}) {
  const glowStopRef = useRef<SVGStopElement>(null);
  const glowMidStopRef = useRef<SVGStopElement>(null);
  const glowId = useId();
  const [key, setKey] = useState<string | null>(null);
  const selected = Math.max(
    0,
    tickets.findIndex((t) => t.key === key),
  );
  const ticket = tickets[selected];
  const channel = useMemo(() => createScrubChannel(tickets.map((t) => t.dayOffset)), [tickets]);
  const themes = useMemo(() => tickets.map((t) => resolveBrandCardTheme(t.merchant_name)), [tickets]);
  const activeTheme = themes[selected] ?? null;
  const { masked } = usePrivacy();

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
    channel.index(selected, true);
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
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <p className="num text-xl leading-tight font-semibold tracking-tight text-foreground">
                {relDays(ticket.dayOffset)}
              </p>
              <p className="text-xs text-muted-foreground">{dateLabel(ticket.date)}</p>
            </div>
            <div className="flex items-center gap-2">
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
                    channel.stop();
                    channel.index(0, true);
                    commit(0);
                  }}
                >
                  回到最近
                </button>
              )}
            </div>
          </div>
          <SubscriptionTicketDeck {...control} onOpen={onOpen} />
          {tickets.length > 1 && tickets.length <= 12 && (
            <div
              className="flex flex-wrap items-center justify-center gap-0.5"
              role="tablist"
              aria-label="切换订阅票根"
              data-testid="subs-deck-dots"
            >
              {tickets.map((t, idx) => {
                const active = idx === selected;
                return (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-label={`切换到第 ${idx + 1} 张：${t.merchant_name}`}
                    onClick={() => {
                      channel.stop();
                      channel.index(idx, true);
                      commit(idx);
                    }}
                    className="inline-flex min-h-6 min-w-6 cursor-pointer items-center justify-center rounded-full px-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-8 max-md:min-w-6"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "block h-1.5 rounded-full transition-all",
                        active ? "w-5 bg-primary" : "w-1.5 bg-foreground/35 hover:bg-foreground/60",
                      )}
                    />
                  </button>
                );
              })}
            </div>
          )}
          <DateRulerScrubber {...control} asOf={asOf} />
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
