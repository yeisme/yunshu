import { useLayoutEffect, useRef } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "@/lib/ink-icons";
import { DayReceiptButton } from "@/components/yunshu/today/ReviewShareDialog";
import { useCalendarMotion } from "@/lib/calendar-interactions";
import { addDays, money } from "@/lib/format";
import { hasPricedData, reviewCount, reviewReadError } from "@/lib/month-review";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import type { ReviewCalendar } from "./use-review-calendar";

export function LedgerDayStatement({ date, today, calendar, onDate, onCalendar }: {
  date: string; today: string; calendar: ReviewCalendar; onDate: (date: string) => void; onCalendar: () => void;
}) {
  const { masked } = usePrivacy();
  const title = useRef<HTMLHeadingElement>(null);
  const day = calendar.data?.days.find(item => item.date === date);
  const t = day?.totals;
  const step = (delta: number) => {
    const next = addDays(date, delta);
    if (next <= today && next >= "1900-01-01") onDate(next);
  };
  const motion = useCalendarMotion(date, step);
  useLayoutEffect(() => {
    // The selected cell disappears when entering the list. Keep its destination
    // in view and restore a usable focus target for keyboard users.
    title.current?.focus({ preventScroll: true });
    title.current?.closest("section")?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, []);
  const weekday = "日一二三四五六"[new Date(date + "T00:00:00Z").getUTCDay()];
  const amount = (value?: number) => !day || !hasPricedData(day.totals, day.covered) ? "—"
    : masked ? PRIVACY_MASK_TEXT : money(value);
  const notes = [
    t && "全日 " + reviewCount(t) + " 笔",
    day && !day.covered && "来源未覆盖",
    t && t.refund_minor > 0 && "已抵扣退款 " + amount(t.refund_minor),
    t && t.pending_count > 0 && t.pending_count + " 笔待确认",
    t && t.missing_fx_count > 0 && t.missing_fx_count + " 笔缺汇率",
    t && t.transfer_count > 0 && t.transfer_count + " 笔转账",
    t && t.excluded_count > 0 && t.excluded_count + " 笔不计入",
  ].filter(Boolean);
  return <section className="ys-day-statement" data-testid="ledger-day-statement" aria-label="单日账单">
    <header>
      <div className="ys-month-nav">
        <button type="button" disabled={date <= "1900-01-01"} aria-label="前一天" onClick={() => step(-1)}><ChevronLeft aria-hidden="true" /></button>
        <h2 tabIndex={-1} ref={title} aria-live="polite">{date.replaceAll("-", ".")}　周{weekday}</h2>
        <button type="button" disabled={date >= today} aria-label="后一天" onClick={() => step(1)}><ChevronRight aria-hidden="true" /></button>
      </div>
      <button className="ys-statement-action" type="button" onClick={onCalendar}>
        <CalendarDays size={15} aria-hidden="true" />返回月历
      </button>
    </header>
    <div {...motion} className="ys-day-sums ys-calendar-swipe" aria-busy={calendar.loading}>
      <div><span>净支出</span><strong>{amount(t?.net_expense_minor)}</strong></div>
      <div><span>收入</span><strong>{amount(t?.income_minor)}</strong></div>
      <div><span>收支结余</span><strong>{amount(t?.balance_minor)}</strong></div>
    </div>
    <footer>
      {calendar.error ? <button type="button" onClick={calendar.reload}>{reviewReadError(calendar.error)} · 重试</button> :
        <span>{day ? notes.join(" · ") : "正在读取账单…"}</span>}
      {day && <DayReceiptButton key={date} date={date} day={day} cutoff={calendar.data?.as_of} />}
    </footer>
  </section>;
}
