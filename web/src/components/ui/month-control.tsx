import { useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "@/lib/ink-icons";
import { Popover } from "radix-ui";
import { CHINESE_MONTH_LABELS, shiftIsoMonth } from "./date-picker";

export const monthLabel = (month: string) => `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`;
export const shiftMonth = (month: string, delta: number) => shiftIsoMonth(month + "-01", delta).slice(0, 7);

export function MonthControl({ month, current, onChange, allowFuture = false, label = "日历" }: {
  month: string;
  current: string;
  onChange: (month: string) => void;
  allowFuture?: boolean;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(Number(month.slice(0, 4)));
  const limit = allowFuture ? "2100-12" : current;
  const select = (m: string) => {
    setOpen(false);
    if (m !== month && m <= limit && m >= "1900-01") onChange(m);
  };
  return (
    <div className="ys-month-nav" role="group" aria-label={`${label}月份`}>
      <button type="button" aria-label="上一个月" disabled={month <= "1900-01"} onClick={() => select(shiftMonth(month, -1))}>
        <ChevronLeft aria-hidden="true" />
      </button>
      <Popover.Root open={open} onOpenChange={value => { if (value) setYear(Number(month.slice(0, 4))); setOpen(value); }}>
        <Popover.Trigger type="button" className="ys-month-trigger" aria-label={`选择月份，${monthLabel(month)}`}>
          <span aria-live="polite">{monthLabel(month)}</span><ChevronDown aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content sideOffset={8} collisionPadding={12} aria-label={`${label}选择月份`} className="ys-month-picker" data-ys-month-picker="">
            <header>
              <button type="button" aria-label="上一年" disabled={year <= 1900} onClick={() => setYear(year - 1)}><ChevronLeft aria-hidden="true" /></button>
              <strong className="num" aria-live="polite">{year} 年</strong>
              <button type="button" aria-label="下一年" disabled={year >= Number(limit.slice(0, 4))} onClick={() => setYear(year + 1)}><ChevronRight aria-hidden="true" /></button>
            </header>
            <div>
              {CHINESE_MONTH_LABELS.map((name, i) => {
                const key = `${year}-${String(i + 1).padStart(2, "0")}`;
                return <button type="button" key={key} disabled={key > limit} aria-pressed={key === month}
                  aria-label={monthLabel(key)} onClick={() => select(key)}>{name}</button>;
              })}
            </div>
            <button type="button" className="ys-month-reset" onClick={() => select(current)}>回到本月</button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <button type="button" aria-label="下一个月" disabled={month >= limit} onClick={() => select(shiftMonth(month, 1))}>
        <ChevronRight aria-hidden="true" />
      </button>
      {month !== current && <button type="button" className="ys-month-now" onClick={() => select(current)}>回本月</button>}
    </div>
  );
}
