import { DailyNote, MonthNote, ReviewNote, SummaryLeaf, type SummaryIssue } from "./SummaryLeaf";
import { useEffect, useState, type CSSProperties } from "react";
import { ArrowUpRight, Check, ChevronRight, Eye, EyeOff, Minus, TrendingDown, TrendingUp, X } from "@/lib/ink-icons";
import { AnimatedAmount } from "@/components/yunshu/motion";
import type { CoverageSummary } from "@/lib/coverage-summary";
import { mmdd, percent } from "@/lib/format";
import { formatCurrencyAmount } from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { paceVerdict } from "@/lib/today-pace";
import { formatDailyAmount, formatKpiAmount, isBusinessDateCovered, type TodayAmountState } from "@/lib/today-zero";
import type { Coverage, DailyPoint, LedgerTodayPayload } from "@/mygo";

export interface PendingPreviewRow {
  entry_id: string;
  merchant_name?: string | null;
  category_name?: string | null;
  amount_minor: number;
  currency?: string;
  direction?: string;
  occurred_on?: string;
}

export interface OverviewProps {
  data: LedgerTodayPayload | null;
  issue?: SummaryIssue;
  state: TodayAmountState;
  coverage: Coverage;
  coverageSummary: CoverageSummary;
  onOpenFolio: () => void;
  onSelectDate: (date: string, point?: DailyPoint) => void;
  onReview: () => void;
  pendingRows?: PendingPreviewRow[];
  onInspectPending?: (entryId: string) => void;
  onConfirmPending?: (entryId: string) => Promise<void> | void;
  confirmingId?: string | null;
  receiptStatus?: (entryId: string) => string | undefined;
}

const segments = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const directionLabel: Record<string, string> = {
  expense: "支出",
  income: "收入",
  refund: "退款",
  transfer: "转账",
};

/** Average daily spending across elapsed business days of the current month. */
export function computeDailyAvgMinor(totalMinor: number | null | undefined, asOfDate: string | null | undefined) {
  if (totalMinor == null || !Number.isFinite(totalMinor)) return null;
  const elapsedDays = Math.max(1, Number(asOfDate?.slice(8, 10)) || 1);
  return { elapsedDays, avgMinor: Math.round(totalMinor / elapsedDays) };
}

/** Both counts cover the full ledger up to as_of. Excluded and voided rows stay outside the denominator. */
export function reviewProgress(confirmed: number, pending: number) {
  if (![confirmed, pending].every(n => Number.isSafeInteger(n) && n >= 0) || confirmed + pending === 0) return null;
  const ratio = confirmed / (confirmed + pending);
  return {
    // Do not advertise completion while even one entry is still waiting.
    label: pending > 0 && ratio >= 0.9995 ? ">99.9%" : percent(ratio, 1).replace(".0%", "%"),
    fills: segments.map(i => Math.max(0, Math.min(1, ratio * 10 - i))),
  };
}

interface ReviewBarItem {
  key: string;
  label: string;
  caption: string;
  amountMinor: number;
  currency?: string;
  entryId?: string;
}

function ReviewCard({
  data,
  state,
  onReview,
  pendingRows,
  onInspectPending,
  onConfirmPending,
  confirmingId,
}: Pick<
  OverviewProps,
  "data" | "state" | "onReview" | "pendingRows" | "onInspectPending" | "onConfirmPending" | "confirmingId"
>) {
  const { masked } = usePrivacy();
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const waiting = data?.pending.count;
  const progress = data && reviewProgress(data.confirmed_count, data.pending.count);
  const headline = waiting == null ? "—" : waiting + " 笔";

  const bars: ReviewBarItem[] = (() => {
    if (!waiting) return [];
    if (pendingRows && pendingRows.length > 0) {
      return pendingRows.slice(0, 7).map((row, idx) => {
        const day = row.occurred_on ? String(Number(row.occurred_on.slice(8, 10)) || idx + 1) : String(idx + 1);
        const name = row.merchant_name?.trim() || row.category_name || "待核对账目";
        const amt = masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(Math.abs(row.amount_minor), row.currency);
        return {
          key: row.entry_id,
          label: day,
          caption: `${name} · ${amt}`,
          amountMinor: Math.abs(row.amount_minor),
          currency: row.currency,
          entryId: row.entry_id,
        };
      });
    }
    const groups = data?.pending.groups ?? [];
    if (groups.length > 0) {
      return groups.slice(0, 7).map((g, idx) => {
        const dir = directionLabel[g.direction] ?? "其他";
        const amt = masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(Math.abs(g.amount_minor), g.currency);
        return {
          key: `${g.direction}:${g.currency}:${idx}`,
          label: `${g.count}笔`,
          caption: `${dir} · ${g.count} 笔 · ${amt}`,
          amountMinor: Math.abs(g.amount_minor),
          currency: g.currency,
        };
      });
    }
    return [];
  })();

  useEffect(() => {
    if (activeIdx != null && activeIdx >= bars.length) {
      setActiveIdx(null);
    }
  }, [activeIdx, bars.length]);

  const activeBar = activeIdx != null ? bars[activeIdx] ?? null : null;
  const peak = Math.max(1, ...bars.map(b => b.amountMinor));
  const caption = activeBar
    ? activeBar.caption
    : waiting
      ? "待核对"
      : state === "error"
        ? "读取失败"
        : progress
          ? "已全部核对"
          : "暂无账目";

  return (
    <SummaryLeaf kind="review" label="待核对构成" disabled={!data}
      reverse={data && <ReviewNote pending={data.pending} onClick={onReview} />}>
      <section className="ys-summary-card ys-review-card" data-long={headline.length > 7} data-wide={headline.length > 10}>
        <span className="ys-sketch ys-sketch-bank" aria-hidden />
        <button type="button" className="ys-card-link" aria-controls="today-queue" onClick={onReview} aria-label="账目核对，前往待核对队列">
          账目核对
          <ArrowUpRight aria-hidden />
        </button>
        <div className="ys-card-number num" aria-live="polite">{headline}</div>
        <div className="ys-review-caption-row">
          <p className="ys-card-caption truncate" title={activeIdx != null ? caption : undefined}>
            {caption}
          </p>
          {activeBar && (
            <div className="ys-review-inline-actions">
              {activeBar.entryId && onConfirmPending && (
                <button
                  type="button"
                  className="ys-review-chip ys-review-chip-confirm"
                  disabled={confirmingId === activeBar.entryId}
                  onClick={() => void onConfirmPending(activeBar.entryId!)}
                  aria-label={`确认入账 ${activeBar.caption}`}
                >
                  <Check className="size-3" aria-hidden="true" />
                  {confirmingId === activeBar.entryId ? "入账中" : "确认入账"}
                </button>
              )}
              <button
                type="button"
                className="ys-review-chip"
                onClick={() => (activeBar.entryId && onInspectPending ? onInspectPending(activeBar.entryId) : onReview())}
                aria-label={`查看 ${activeBar.caption}`}
              >
                查看
              </button>
              <button
                type="button"
                className="ys-review-chip-clear"
                onClick={() => setActiveIdx(null)}
                aria-label="取消选中"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {bars.length > 0 && (
          <div className="mt-auto flex w-full flex-col gap-0.5 pt-2">
            <div className="flex items-center gap-1.5 pr-16 text-[11px] font-semibold text-foreground/90 max-sm:pr-0">
              <span className="whitespace-nowrap">逐笔预览</span>
              <span aria-hidden="true" className="max-sm:hidden">·</span>
              <span className="num whitespace-nowrap max-sm:hidden">前 {bars.length} 笔</span>
            </div>
            <div className="ys-review-preview !mt-0 !pt-1" data-testid="today-review-preview">
              {bars.map((bar, i) => (
                <span key={bar.key} aria-hidden="true" data-active={i === activeIdx}>
                  <i style={{ "--rbar": masked ? 0 : bar.amountMinor / peak } as CSSProperties} />
                  <b>{bar.label}</b>
                </span>
              ))}
              <input
                type="range"
                aria-label="浏览待核对账目"
                aria-valuetext={activeBar ? activeBar.caption : `${waiting ?? 0} 笔待核对`}
                min={0}
                max={Math.max(0, bars.length - 1)}
                step={1}
                value={activeIdx ?? 0}
                disabled={bars.length === 1}
                onChange={(e) => setActiveIdx(e.currentTarget.valueAsNumber)}
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  if (box.width <= 0) return;
                  const clickedIdx = Math.max(0, Math.min(bars.length - 1, Math.floor(((e.clientX - box.left) / box.width) * bars.length)));
                  const target = bars[clickedIdx];
                  if (!target) return;
                  if (clickedIdx === activeIdx) {
                    if (target.entryId && onInspectPending) onInspectPending(target.entryId);
                    else onReview();
                  } else {
                    setActiveIdx(clickedIdx);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && activeBar) {
                    if (activeBar.entryId && onInspectPending) onInspectPending(activeBar.entryId);
                    else onReview();
                  }
                }}
                onPointerMove={(e) => {
                  if (e.pointerType !== "mouse" || e.buttons) return;
                  const box = e.currentTarget.getBoundingClientRect();
                  if (box.width <= 0) return;
                  const next = Math.max(0, Math.min(bars.length - 1, Math.floor(((e.clientX - box.left) / box.width) * bars.length)));
                  if (next !== activeIdx) setActiveIdx(next);
                }}
                onPointerLeave={() => setActiveIdx(null)}
              />
            </div>
          </div>
        )}

        {progress && data && (
          <div className="ys-review-meter" role="progressbar" aria-label="账目核对进度" aria-valuemin={0}
            aria-valuemax={data.pending.count + data.confirmed_count} aria-valuenow={data.confirmed_count}
            aria-valuetext={`已入账 ${data.confirmed_count} 笔，完成 ${progress.label}`}>
            <div className="ys-meter-label num">
              <span>已入账 {data.confirmed_count} 笔</span>
              <strong>{progress.label}</strong>
            </div>
            <div className="ys-meter-track" aria-hidden="true">
              {progress.fills.map((fill, i) => (
                <i key={i} style={{ "--fill": fill } as CSSProperties} />
              ))}
            </div>
          </div>
        )}
      </section>
    </SummaryLeaf>
  );
}

/** Recent business days within the current month. No artificial samples before day one or after as_of. */
function DailyCard({ data, issue, state, coverage, coverageSummary: summary, onSelectDate }: Pick<
  OverviewProps, "data" | "issue" | "state" | "coverage" | "coverageSummary" | "onSelectDate"
>) {
  const { masked } = usePrivacy();
  const [selection, setSelection] = useState<string>();
  const days = (data?.daily ?? []).filter(p => p.business_date >= summary.monthStart &&
    p.business_date <= summary.asOfDate && p.state !== "future").slice(-7);
  const selected = days.find(p => p.business_date === selection) ?? days.at(-1);
  const index = selected ? days.indexOf(selected) : 0;
  const date = selected?.business_date ?? summary.asOfDate;
  const manualOnly = summary.groups.length > 0 && summary.groups.every(g => g.kind === "manual");
  const covered = manualOnly || isBusinessDateCovered(date, coverage);
  const isToday = date === summary.asOfDate;
  const label = isToday ? "今日支出" : mmdd(date) + " 支出";
  const value = formatDailyAmount(selected, covered);
  const display = masked && value !== "—" ? PRIVACY_MASK_TEXT : value;
  const caption = !data
    ? state === "error" ? "读取失败" : "暂无数据"
    : value === "—" ? "来源待同步" : selected?.state === "no_record" ? "暂无消费" : (selected?.entry_count ?? 0) + " 笔已确认";
  const peak = Math.max(1, ...days.map(p => p.state === "observed" ? Math.abs(p.amount_minor ?? 0) : 0));
  const inspect = () => { if (selected) onSelectDate(date, selected); };

  return (
    <SummaryLeaf kind="daily" label="当日明细" disabled={!selected}
      reverse={<DailyNote {...issue} covered={covered} date={date} onClick={inspect} />}>
      <section className="ys-summary-card ys-daily-card" data-long={display.length > 7} data-wide={display.length > 10}>
        <span key={date} className="ys-sketch ys-sketch-plane" aria-hidden />
        <button type="button" disabled={!selected} className="ys-card-link" onClick={inspect} aria-label={label + "，查看当日明细"}>
          {label}
          {selected && <ArrowUpRight aria-hidden />}
        </button>
        <div className="ys-card-number num" aria-live="polite">{display}</div>
        <div className="ys-daily-caption-row">
          <p className="ys-card-caption">{caption}</p>
          {selected && (
            <button
              type="button"
              className="ys-daily-inspect-chip"
              onClick={inspect}
              aria-label={`查看 ${mmdd(date)} 小票`}
            >
              小票
              <ArrowUpRight className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>
        {days.length > 0 && (
          <div className="ys-day-preview" data-testid="today-day-preview">
            {days.map((p, i) => {
              const amount = p.state === "observed" ? p.amount_minor : null;
              return (
                <span key={p.business_date} aria-hidden="true" data-selected={i === index} data-state={p.state}>
                  <i style={{ "--bar": masked || amount == null ? 0 : Math.abs(amount) / peak } as CSSProperties} />
                  <b>{Number(p.business_date.slice(-2))}</b>
                </span>
              );
            })}
            <input type="range" aria-label="选择支出日期" aria-valuetext={mmdd(date) + " · " + display}
              min={0} max={days.length - 1} step={1} value={index} disabled={days.length === 1}
              onChange={e => setSelection(days[e.currentTarget.valueAsNumber]?.business_date)}
              onClick={e => {
                const box = e.currentTarget.getBoundingClientRect();
                if (box.width <= 0) return;
                const clickedIdx = Math.max(0, Math.min(days.length - 1, Math.floor(((e.clientX - box.left) / box.width) * days.length)));
                const target = days[clickedIdx];
                if (!target) return;
                if (clickedIdx === index) {
                  onSelectDate(target.business_date, target);
                } else {
                  setSelection(target.business_date);
                }
              }}
              onDoubleClick={() => inspect()}
              onKeyDown={e => { if (e.key === "Enter") inspect(); }}
              onPointerMove={e => {
                if (e.pointerType !== "mouse" || e.buttons) return;
                const box = e.currentTarget.getBoundingClientRect();
                const next = Math.min(days.length - 1, Math.floor((e.clientX - box.left) / box.width * days.length));
                if (next !== index) setSelection(days[next]?.business_date);
              }}
            />
          </div>
        )}
      </section>
    </SummaryLeaf>
  );
}

export function TodayOverview({
  data,
  issue,
  state,
  coverage,
  coverageSummary,
  onOpenFolio,
  onReview,
  onSelectDate,
  pendingRows,
  onInspectPending,
  onConfirmPending,
  confirmingId,
}: OverviewProps) {
  const { masked, toggle } = usePrivacy();
  const [paceMode, setPaceMode] = useState<"compare" | "dailyAvg">("compare");
  const readable = state !== "empty" && state !== "error" ? data : null;
  const asOf = coverageSummary.asOfDate;
  const hasCoverageGap = coverageSummary.month.gaps > 0;
  const mtd = readable?.mtd;
  const amount = formatKpiAmount(mtd?.total_minor, state, hasCoverageGap, mtd?.currency);
  const pace = paceVerdict(readable?.comparison, {
    available: mtd?.total_minor != null, hasCoverageGap, currency: mtd?.currency, hideAmounts: masked,
  });
  const Trend = pace.tone === "positive" ? TrendingDown : pace.tone === "caution" || pace.tone === "alert" ? TrendingUp : Minus;

  const dailyAvg = computeDailyAvgMinor(mtd?.total_minor, asOf);
  const elapsedDays = dailyAvg?.elapsedDays ?? 1;
  const dailyAvgText = dailyAvg != null
    ? masked
      ? `${PRIVACY_MASK_TEXT}/天`
      : `${formatCurrencyAmount(dailyAvg.avgMinor, mtd?.currency)}/天`
    : null;

  return (
    <div id="today-overview" className="ys-summary scroll-mt-24" data-testid="today-kpi-strip"
      aria-describedby={state !== "complete" ? "today-coverage-summary" : undefined}>
      <SummaryLeaf kind="month" label="本月收支拆分" disabled={!readable || !asOf}
        reverse={<MonthNote {...issue} month={asOf.slice(0, 7)} onClick={onOpenFolio} />}>
        <section className="ys-summary-card ys-month-card" data-long={!masked && amount.value.length > 10}
          data-wide={!masked && amount.value.length > 13}>
          <span className="ys-sketch ys-sketch-book" aria-hidden />
          <h2>
            本月支出
            <button type="button" onClick={toggle} aria-label={masked ? "显示金额" : "隐藏金额"} aria-pressed={masked}>
              {masked ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
            </button>
          </h2>
          <div className="ys-month-amount num">
            {mtd?.total_minor != null
              ? <AnimatedAmount split="kpi" minor={mtd.total_minor} currency={mtd.currency} />
              : "—"}
          </div>
          <button type="button" className="ys-month-link" onClick={onOpenFolio} disabled={state === "error"} aria-label="打开本月复盘">
            {asOf ? asOf.slice(0, 4) + " 年 " + Number(asOf.slice(5, 7)) + " 月" : "本月复盘"}
            <ChevronRight aria-hidden />
          </button>
          <div className="ys-month-pace" data-testid="today-pace-verdict" data-tone={paceMode === "dailyAvg" ? "neutral" : pace.tone}>
            {mtd?.total_minor != null ? <>
              {paceMode === "dailyAvg" ? (
                <>
                  <strong>日均消费</strong>
                  <span className="num">{dailyAvgText} · {elapsedDays} 天</span>
                </>
              ) : (
                <>
                  <strong><Trend aria-hidden />{pace.headline}</strong>
                  {pace.detail && <span className="num">{pace.detail}</span>}
                </>
              )}
              <button
                type="button"
                className="ys-month-pace-btn"
                data-testid="today-pace-toggle"
                aria-pressed={paceMode === "dailyAvg"}
                aria-label={paceMode === "dailyAvg" ? "切换回较上月同期对比" : "切换查看本月日均消费"}
                onClick={() => setPaceMode(m => (m === "compare" ? "dailyAvg" : "compare"))}
              >
                {paceMode === "dailyAvg" ? "较上月" : "日均"}
              </button>
            </> : <span>{state === "error" ? "本月支出暂不可用" : amount.note}</span>}
          </div>
        </section>
      </SummaryLeaf>
      <DailyCard data={readable} issue={issue} state={state} coverage={coverage} coverageSummary={coverageSummary} onSelectDate={onSelectDate} />
      <ReviewCard
        data={readable}
        state={state}
        onReview={onReview}
        pendingRows={pendingRows}
        onInspectPending={onInspectPending}
        onConfirmPending={onConfirmPending}
        confirmingId={confirmingId}
      />
    </div>
  );
}
