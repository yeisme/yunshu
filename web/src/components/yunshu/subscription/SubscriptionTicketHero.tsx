import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { AnimatedAmount, TicketSplitBar } from "@/components/yunshu/motion";
import { ambientForMerchant, writeAmbient } from "@/lib/ambient";
import type { CoverageResult, DeckTicket, MonthSplit } from "@/lib/derive/subscription-deck";
import { currencyExponent } from "@/lib/fx";
import { relDays } from "@/lib/format";
import { usePrivacy } from "@/lib/privacy";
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
  const sky = useRef<HTMLDivElement>(null);
  const [key, setKey] = useState<string | null>(null);
  const selected = Math.max(
    0,
    tickets.findIndex((t) => t.key === key),
  );
  const ticket = tickets[selected];
  const channel = useMemo(() => createScrubChannel(tickets.map((t) => t.dayOffset)), [tickets]);
  const tints = useMemo(() => tickets.map((t) => ambientForMerchant(t.merchant_name)), [tickets]);
  const { masked } = usePrivacy();
  useLayoutEffect(() => {
    const el = sky.current!;
    if (!tints.length) el.removeAttribute("style");
    let timer = 0;
    const unsubscribe = channel.subscribe(({ index, settled }) => {
      if (!tints.length) return;
      const pos = clamp(index, 0, tints.length - 1);
      writeAmbient(el, "a", tints[Math.floor(pos)]!);
      writeAmbient(el, "b", tints[Math.ceil(pos)]!);
      el.style.setProperty("--ambient-mix", String(pos % 1));
      clearTimeout(timer);
      if (settled) {
        el.dataset.settling = "true";
        timer = window.setTimeout(() => {
          delete el.dataset.settling;
        }, 300);
      } else delete el.dataset.settling;
    });
    channel.index(selected, true);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [channel, tints, selected]);
  const commit = (i: number) => setKey(tickets[i]?.key ?? null);
  const control = { tickets, channel, selected, onCommit: commit };
  const variable = month.byCurrency.reduce((sum, row) => sum + row.variable_count, 0);
  return (
    <section className="ys-ambient-hero flex min-w-0 flex-col gap-3 p-4 md:p-6" data-testid="subs-ticket-hero">
      <div className="ys-ambient-sky" aria-hidden="true" ref={sky} />
      <h2 className="sr-only">订阅票根 · 未来 30 天预计扣费</h2>
      {ticket ? (
        <>
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="num text-xl font-semibold">{relDays(ticket.dayOffset)}</p>
              <p className="text-xs">{dateLabel(ticket.date)}</p>
            </div>
            {selected !== 0 && (
              <button
                type="button"
                className="min-h-8 rounded-md px-2 text-xs underline focus-visible:outline-ring"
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
          <SubscriptionTicketDeck {...control} onOpen={onOpen} />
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
      <div className="ys-ticket grid gap-2 p-4" data-testid="subs-month-split">
        <p className="text-xs font-medium">{Number(month.month.slice(5))}月 · 月结</p>
        {month.byCurrency.length === 0 && <p className="text-sm">本月暂无已扣或预计扣费</p>}
        {month.byCurrency.slice(0, 2).map((row) => {
          const standard = (currencyExponent(row.currency) ?? 2) === 2;
          return (
            <div className="grid min-w-0 gap-1" key={row.currency}>
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span>本月已扣</span>
                {standard ? (
                  <AnimatedAmount
                    minor={row.paid_minor}
                    currency={row.currency}
                    split="ticket"
                    className="font-semibold"
                  />
                ) : (
                  <strong className="num text-xl">
                    {ticketAmount({ amount_minor: row.paid_minor, currency: row.currency }, masked)}
                  </strong>
                )}
                <span>{row.paid_count} 笔</span>
              </div>
              <p className="text-xs">
                预计待扣 {ticketAmount({ amount_minor: row.forecast_minor, currency: row.currency }, masked)} ·{" "}
                {row.forecast_count} 笔 · 不计入已发生
              </p>
              {standard ? (
                <div className="[&_.ys-split-wrap+div]:hidden">
                  <TicketSplitBar
                    role="group"
                    size="sm"
                    doneMinor={row.paid_minor}
                    restMinor={row.forecast_minor}
                    currency={row.currency}
                    labels={{ done: "已扣", rest: "预计待扣" }}
                    ariaLabel={row.currency + " 已扣与预计待扣"}
                  />
                </div>
              ) : (
                <div
                  className="ys-split"
                  role="group"
                  aria-label={row.currency + " 已扣与预计待扣"}
                  data-size="sm"
                  style={
                    {
                      "--split-at": (100 * row.paid_minor) / (row.paid_minor + row.forecast_minor || 1) + "%",
                    } as CSSProperties
                  }
                >
                  <div className="ys-split-done" />
                  <div className="ys-split-rest ys-hatch-future" />
                </div>
              )}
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
