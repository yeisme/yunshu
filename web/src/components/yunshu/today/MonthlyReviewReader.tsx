import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SlidersHorizontal } from "@/lib/ink-icons";
import { ImageDown } from "lucide-react";
import { MonthControl } from "@/components/ui/month-control";
import { Button } from "@/components/ui/button";
import { readBudgetStatus } from "@/components/yunshu/budget/BudgetProgressStrip";
import type { ReviewCalendar } from "@/components/yunshu/ledger/use-review-calendar";
import type { FolioEdition } from "@/components/yunshu/folio";
import { summarizeCoverage } from "@/lib/coverage-summary";
import { money, mmdd } from "@/lib/format";
import { readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { reviewAsToday, reviewCount, reviewReadError } from "@/lib/month-review";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import type { BudgetStatusReport, MonthReview } from "@/mygo";
import { TodayMonthlyFolioDialog } from "./TodayMonthlyFolioDialog";
import { ReviewDock } from "./ReviewDock";
import { monthlySheets, type InspectReview } from "./ReviewSheets";
import { DayReceiptButton, ReviewOverlay, ReviewShareDialog } from "./ReviewShareDialog";
import "@/styles/monthly-review.css";

const emptySummary = summarizeCoverage({ coverage: { covered_days: 0, missing_ranges: [], sources: [] } });

function ReviewDetails({ review, target, masked, onClose }: {
  review: MonthReview; target: InspectReview; masked: boolean; onClose: () => void;
}) {
  const date = target.type === "date" ? target.date : null;
  const day = review.days.find(item => item.date === date);
  const query = {
    from: date ?? review.month + "-01", to: date ?? review.as_of.slice(0, 10), as_of: review.as_of,
    ...(target.type === "pending" ? { status: "pending" } : {}),
    ...(target.type === "category" ? { category_id: target.categoryId, status: "confirmed" } : {}),
  };
  const rows = useLedgerRead(JSON.stringify(query), async signal => {
    const items = await readLedgerMatches(query, signal);
    return items.filter(row => row.status !== "voided" &&
      (target.type !== "category" || row.direction === "expense" || row.direction === "refund"));
  });
  const title = target.type === "category" ? target.name : target.type === "pending" ? "待确认流水" : target.date;
  return <ReviewOverlay title={title} onClose={onClose}>
    <div className="ys-review-detail">
      {rows.error ? <Button onClick={rows.reload}>读取失败，重试</Button>
        : !rows.data ? <p role="status">正在读取流水…</p>
        : <>
          {!rows.data.length && <p>{day?.covered ? "当日没有流水" : "这个日期暂未查到流水"}</p>}
          {rows.data.map(row => <div key={row.entry_id}>
            <span><b>{row.merchant_name || row.category_name}</b><small>{mmdd(row.business_date)} · {row.category_name}
              {row.status === "pending" ? " · 待确认" : row.status === "excluded" ? " · 不计入" : ""}</small></span>
            <span><strong>{masked ? PRIVACY_MASK_TEXT : money(row.amount_minor, row.currency)}</strong>
              <small>{{ expense: "支出", refund: "退款", income: "收入", transfer: "转账" }[row.direction]}</small></span>
          </div>)}
          {day && <DayReceiptButton date={day.date} rows={rows.data} cutoff={review.as_of} day={day} masked={masked} />}
        </>}
    </div>
  </ReviewOverlay>;
}

export function MonthlyReviewReader({ calendar, currentBudget, onOpenChange }: {
  calendar: ReviewCalendar;
  currentBudget?: BudgetStatusReport | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: review, summary, month, current, onMonthChange, error, reload } = calendar;
  const { masked: locked } = usePrivacy();
  const lastAmount = useRef<number | null>(null);
  const [hide, setHide] = useState(false);
  const [tools, setTools] = useState(false);
  const [inspect, setInspect] = useState<InspectReview | null>(null);
  const [share, setShare] = useState(false);
  const masked = locked || hide;
  const local = currentBudget?.month === month ? currentBudget : undefined;
  const budgetRead = useLedgerRead(!local && review ? calendar.loadedKey ?? null : null, () => readBudgetStatus(month));
  const budget = local ?? budgetRead.data;
  const save = useCallback(() => setShare(true), []);
  const data = useMemo(() => review ? reviewAsToday(review) : null, [review]);

  useEffect(() => {
    if (!tools) return;
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape" || event.defaultPrevented || inspect || share) return;
        event.preventDefault();
        event.stopPropagation();
        document.querySelector<HTMLElement>("[data-review-settings]")?.focus({ preventScroll: true });
      } else if (event.target instanceof Element && event.target.closest(".ys-folio-toolbar, [data-review-settings]")) return;
      setTools(false);
    };
    document.addEventListener("keydown", close, true);
    document.addEventListener("pointerdown", close);
    return () => {
      document.removeEventListener("keydown", close, true);
      document.removeEventListener("pointerdown", close);
    };
  }, [tools, inspect, share]);

  const paginate: FolioEdition["paginate"] = useCallback(size => {
    if (!review || !summary) return [{ id: "loading", chapter: "月度账册", body:
      <div className="ys-print-empty" role="status">{error ? <><p>{reviewReadError(error)}</p>
        <Button type="button" onClick={reload}>重试</Button></> : "正在读取账册…"}</div> }];
    return monthlySheets({ review, summary, lastAmount, budget, budgetError: !!budgetRead.error, masked, onInspect: setInspect, onSave: save }, size);
  }, [review, summary, budget, budgetRead.error, masked, save, error, reload]);
  const edition: FolioEdition = {
    paginate, showTools: tools,
    controls: navigation => <ReviewDock navigation={navigation} review={review}
      masked={masked} locked={locked} onToggle={() => setHide(value => !value)} />,
  };

  return <>
    <TodayMonthlyFolioDialog open onOpenChange={onOpenChange}
      state={error ? "error" : !review || (!reviewCount(review.totals) && !review.coverage.covered_days) ? "empty"
        : summary?.month.gaps || summary?.lagging.length || review.totals.missing_fx_count ? "partial" : "complete"}
      data={data} totals={review?.totals} asOf={review?.as_of ?? month + "-01"} coverageSummary={summary ?? emptySummary}
      budget={budget} masked={masked} edition={edition}
      headingSlot={<div className="ys-print-heading">
        <MonthControl month={month} current={current} onChange={onMonthChange} label="账册" />
        <span>月度账册复盘</span>
      </div>}
      actions={<>
        <Button variant="outline" size="sm" type="button" aria-label="阅读设置" title="阅读设置" data-review-settings=""
          aria-expanded={tools} onClick={() => setTools(value => !value)}><SlidersHorizontal size={16} aria-hidden="true" /><span>阅读设置</span></Button>
        <Button size="sm" type="button" disabled={!review} onClick={save} aria-label="保存月报" title="保存月报" data-review-save="">
          <ImageDown size={16} aria-hidden="true" /><span>保存月报</span>
        </Button>
      </>}
    />
    {inspect && review && <ReviewDetails key={calendar.loadedKey} review={review} target={inspect} masked={masked} onClose={() => setInspect(null)} />}
    {share && review && <ReviewShareDialog key={calendar.loadedKey} source={{ kind: "month", review }} masked={masked} onClose={() => setShare(false)} />}
  </>;
}
