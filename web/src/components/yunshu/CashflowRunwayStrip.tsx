import { CalendarClock, ShieldAlert, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import {
  buildCashflowRunwayGeometry,
  classifySafeToSpendTone,
  describeSafeToSpendState,
  selectUpcomingCashflowEvents,
} from "@/lib/cashflow-view";
import { cn } from "@/lib/utils";
import type { EnvelopeCashflowResult } from "@/mygo";

const TONE_CLS: Record<ReturnType<typeof classifySafeToSpendTone>, string> = {
  positive: "text-positive",
  warning: "text-warning",
  negative: "text-negative",
  neutral: "text-muted-foreground",
};

export interface CashflowRunwayStripProps {
  envelope: EnvelopeCashflowResult | null;
  horizonDays: 30 | 90;
  onChangeHorizon: (days: 30 | 90) => void;
}

/** Today 页面现金流安全水位与 30/90 日预测跑道（只消费已确认余额快照与周期性承诺）。 */
export function CashflowRunwayStrip({ envelope, horizonDays, onChangeHorizon }: CashflowRunwayStripProps) {
  const result = envelope?.data ?? null;
  const safe = result?.safe_to_spend;
  const tone = classifySafeToSpendTone(safe, envelope?.state);
  const geometry = buildCashflowRunwayGeometry(result?.days ?? []);
  const upcoming = selectUpcomingCashflowEvents(result?.events, 3);
  const stateLabel = describeSafeToSpendState(safe);
  const badgeStatus =
    envelope?.state === "error"
      ? "error"
      : !safe || safe.amount_minor == null || envelope?.state === "empty"
        ? "empty"
        : envelope?.state === "partial" || safe.state === "partial"
          ? "partial"
          : "complete";

  return (
    <section className="today-block border-b border-border" data-testid="today-cashflow-runway">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          <h2 className="text-base font-semibold">未来 {horizonDays} 天可用余钱</h2>
          <StatusBadge status={badgeStatus} compact />
        </div>
        <div className="inline-flex items-center gap-1" role="group" aria-label="预测窗口切换">
          {([30, 90] as const).map((days) => (
            <Button
              key={days}
              type="button"
              size="xs"
              variant={horizonDays === days ? "default" : "outline"}
              aria-pressed={horizonDays === days}
              onClick={() => onChangeHorizon(days)}
              data-testid={`cashflow-horizon-${days}`}
            >
              {days}天
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">扣掉待付房租与固定订阅后的安全余量</p>
          <p className={cn("num mt-1 text-xl leading-7 font-semibold tracking-tight", TONE_CLS[tone])} data-testid="cashflow-safe-to-spend">
            {safe?.amount_minor != null ? (
              <MoneyCell minor={safe.amount_minor} currency={safe.currency || "CNY"} />
            ) : (
              <span>暂不计算</span>
            )}
          </p>
        </div>
        {result?.starting_balance_minor != null && (
          <div className="text-right">
            <p className="text-xs text-muted-foreground">当前账户余额</p>
            <p className="num mt-0.5 text-sm font-medium text-foreground">
              <MoneyCell minor={result.starting_balance_minor} currency={result.currency || "CNY"} />
            </p>
          </div>
        )}
      </div>

      {geometry.points.length > 1 ? (
        <div className="mt-3">
          <svg
            viewBox={`0 0 ${geometry.width} ${geometry.height}`}
            className="h-20 w-full overflow-visible"
            role="img"
            aria-label={`未来 ${horizonDays} 天结余走势图`}
            data-testid="cashflow-runway-svg"
          >
            {geometry.zeroBaselineY != null && (
              <line
                x1={8}
                y1={geometry.zeroBaselineY}
                x2={geometry.width - 8}
                y2={geometry.zeroBaselineY}
                stroke="var(--border)"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
            )}
            <polyline
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              className="text-primary"
              points={geometry.polylinePoints}
            />
            {geometry.lowestPoint && (
              <circle
                cx={geometry.lowestPoint.x}
                cy={geometry.lowestPoint.y}
                r={3.5}
                className={tone === "negative" ? "fill-negative" : "fill-warning"}
              />
            )}
          </svg>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs text-muted-foreground">
          <span className="flex items-center gap-2">
            <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{stateLabel}</span>
          </span>
          {(safe?.unavailable_cause === "missing_anchor" ||
            safe?.unavailable_cause === "missing_balance_anchor" ||
            safe?.unavailable_cause === "no_balance_anchor") && (
            <a
              href="#/accounts"
              className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground transition-colors hover:border-primary/45 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              前往账户录入余额
            </a>
          )}
        </div>
      )}

      {geometry.points.length > 1 && (
        <p className="mt-2 text-xs text-muted-foreground" title={`计算口径：${envelope?.formula ?? "cashflow-forecast-v1"}`}>
          {stateLabel}
        </p>
      )}

      {upcoming.length > 0 && (
        <div className="mt-2.5 divide-y divide-border/70 border-t border-border/70 pt-1">
          {upcoming.map((ev) => (
            <div key={`${ev.source_id}-${ev.event_date}`} className="flex items-center justify-between gap-2 py-1.5 text-xs">
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="num">{ev.event_date}</span>
                <span className="truncate text-foreground">{ev.label}</span>
              </span>
              <MoneyCell
                minor={ev.amount_minor}
                currency={ev.currency || "CNY"}
                direction={ev.direction === "inflow" ? "income" : "expense"}
                className="text-xs font-medium"
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
