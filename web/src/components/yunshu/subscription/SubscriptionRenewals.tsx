import { useState } from "react";
import type { CoverageResult, DeckTicket } from "@/lib/derive/subscription-deck";
import { usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { AccountCoverageStrip } from "./AccountCoverageStrip";
import { dateLabel } from "./scrub-channel";
import { cadenceShortLabel, ticketAmount } from "./SubscriptionTicketDeck";
import { formatSameDaySummary, summarizeRenewals } from "./SubscriptionTicketHero";

interface SubscriptionRenewalsProps {
  tickets: readonly DeckTicket[];
  selectedId?: string | null;
  afterCancelCount: number;
  priceRiseCount: number;
  activeTrialCount: number;
  coverage: CoverageResult;
  coverageStatus: "ready" | "loading" | "error";
  onOpen: (id: string) => void;
}

/** 提醒按订阅去重，清单保留每个实际续费日。同一订阅可能在 30 天内续费多次。 */
export function groupRenewals(tickets: readonly DeckTicket[], onlyUnlinked: boolean) {
  const unlinked = tickets.filter((ticket) => !ticket.account_id);
  const totalCount = new Set(tickets.map((ticket) => ticket.subscription_id)).size;
  const unlinkedCount = new Set(unlinked.map((ticket) => ticket.subscription_id)).size;
  const filtered = onlyUnlinked && unlinkedCount > 0;
  const days = new Map<string, DeckTicket[]>();
  for (const ticket of filtered ? unlinked : tickets) {
    const day = days.get(ticket.date) ?? [];
    day.push(ticket);
    days.set(ticket.date, day);
  }
  return { days, totalCount, unlinkedCount, filtered };
}

export function SubscriptionRenewals({
  tickets, selectedId, afterCancelCount, priceRiseCount, activeTrialCount, coverage, coverageStatus, onOpen,
}: SubscriptionRenewalsProps) {
  const { masked } = usePrivacy();
  const [onlyUnlinked, setOnlyUnlinked] = useState(false);
  const { days, totalCount, unlinkedCount, filtered } = groupRenewals(tickets, onlyUnlinked);
  const { amount, currencyNote, manualCount, variableCount } = summarizeRenewals(tickets, masked);
  const trialCount = tickets.filter((ticket) => ticket.kind === "trial_convert").length;
  const otherTrials = activeTrialCount - trialCount;
  const excluded = [
    manualCount > 0 && `${manualCount} 笔手动续费`,
    variableCount > 0 && `${variableCount} 笔不定额`,
  ].filter(Boolean).join("、");

  return (
    <section data-testid="subs-top-hero" aria-labelledby="subs-forecast-title" className="w-full max-w-[51rem]">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pb-4">
        <div className="min-w-0">
          <h2 id="subs-forecast-title" className="text-sm font-medium text-muted-foreground">
            未来 30 天预计扣费{filtered && "（全部项目）"}
          </h2>
          {amount && (
            <p className="num mt-1 text-3xl font-semibold tracking-tight text-foreground" data-testid="subs-forecast-total">
              {amount}
            </p>
          )}
          {currencyNote && <p className="mt-1 text-xs text-muted-foreground">{currencyNote}</p>}
          {excluded && <p className="mt-1 text-xs text-muted-foreground">{excluded}未计入预计金额</p>}
        </div>
        <div className="grid min-w-0 gap-1.5 text-xs text-muted-foreground">
          {unlinkedCount > 0 && (
            <div className="flex flex-wrap items-center gap-y-1">
              <span role="status" className="num text-warning" data-testid="subs-unlinked-accounts">
                {filtered ? `未关联 ${unlinkedCount}/${totalCount}` : `${unlinkedCount} 项订阅未关联扣款账户`}
              </span>
              {filtered && <span aria-hidden="true" className="pl-2"> · </span>}
              <button
                type="button"
                data-testid="subs-unlinked-filter"
                aria-controls="subs-reminders-list"
                aria-pressed={filtered}
                onClick={() => setOnlyUnlinked(!filtered)}
                className="min-h-8 cursor-pointer rounded-md px-2 text-xs font-medium text-foreground underline decoration-border underline-offset-4 hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:min-h-10"
              >
                {filtered ? "查看全部" : "查看未关联"}
              </button>
            </div>
          )}
          {/* 未关联提醒由上面的清单筛选统一呈现，这里只显示已关联账户的余额覆盖情况。 */}
          {(coverage.rows.length > 0 || coverageStatus !== "ready") && (
            <AccountCoverageStrip coverage={{ ...coverage, unlinkedCount: 0 }} status={coverageStatus} />
          )}
          {(afterCancelCount > 0 || priceRiseCount > 0 || trialCount > 0 || otherTrials > 0) && (
            <div className="num flex flex-wrap gap-x-4 gap-y-1" data-testid="subs-renewal-alerts">
              {afterCancelCount > 0 && <span className="text-negative">退订后仍扣费 {afterCancelCount} 笔</span>}
              {priceRiseCount > 0 && <span className="text-negative">涨价 {priceRiseCount} 项</span>}
              {trialCount > 0 && <span className="text-warning">试用将转正 {trialCount} 项</span>}
              {otherTrials > 0 && <span>{trialCount > 0 ? "另有 " : ""}{otherTrials} 项试用中</span>}
            </div>
          )}
        </div>
      </div>
      {days.size === 0 ? (
        <p className="border-t border-border-hairline py-3 text-sm text-muted-foreground">暂无到期续费</p>
      ) : (
        <ol
          id="subs-reminders-list"
          aria-label={filtered ? "未关联扣款账户的续费清单" : "续费清单"}
          data-testid="subs-decisions-feed"
          className="@container divide-y divide-border-hairline border-t border-border-hairline"
        >
          {[...days].map(([date, entries]) => {
            const summary = formatSameDaySummary(entries, masked);
            return (
              <li
                key={date}
                data-testid={`subs-renewals-${date}`}
                className="grid items-start gap-x-5 py-1 @2xl:grid-cols-[190px_minmax(0,1fr)]"
              >
                <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1 py-2 @2xl:flex-col @2xl:py-3">
                  <h3 className="text-sm font-semibold">
                    <time dateTime={date}>{entries[0]?.dayOffset === 1 ? "明天 · " : ""}{dateLabel(date)}</time>
                  </h3>
                  {summary && <span className="num text-xs text-muted-foreground">{summary}</span>}
                </div>
                <ul className="min-w-0 divide-y divide-border-hairline">
                  {entries.map((ticket) => {
                    const selected = selectedId === ticket.subscription_id;
                    return (
                      <li key={ticket.key}>
                        <button
                          type="button"
                          data-testid={`subs-decision-row-${ticket.subscription_id}-${date}`}
                          data-selected={selected ? "true" : undefined}
                          aria-current={selected || undefined}
                          onClick={() => onOpen(ticket.subscription_id)}
                          className={cn(
                            "grid min-h-11 w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-md py-2 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring @2xl:grid-cols-[minmax(0,22rem)_88px_128px] @2xl:px-2",
                            selected && "ys-selected-row",
                          )}
                        >
                          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                            <span className="max-w-full truncate text-sm font-medium text-foreground">{ticket.merchant_name}</span>
                            {ticket.plan_name && <span className="max-w-full truncate">{ticket.plan_name}</span>}
                            {ticket.kind === "after_cancel" && <span className="text-negative">已退订仍预计扣费</span>}
                            {ticket.kind === "trial_convert" && <span className="text-warning">试用转正</span>}
                            {ticket.price_up && <span className="text-negative">涨价</span>}
                            {ticket.kind === "manual" && <span className="text-warning">需手动续费</span>}
                          </span>
                          <span className="col-start-1 row-start-2 text-xs text-muted-foreground @2xl:col-start-2 @2xl:row-start-1">
                            {cadenceShortLabel(ticket.billing_period)}
                          </span>
                          <span className="num col-start-2 row-span-2 row-start-1 min-w-0 text-right text-sm font-semibold text-foreground [overflow-wrap:anywhere] @2xl:col-start-3 @2xl:row-span-1">
                            {ticketAmount(ticket, masked)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
