import { useMemo, useState } from "react";
import { monthCoverage, readMonthReview, reviewDays } from "@/lib/month-review";
import { useLedgerRead } from "@/lib/ledger-page";
import { calendarDay } from "./LedgerCalendarView";

export function useReviewCalendar(cutoff: string | undefined, revision: string, enabled = true, initialMonth = "") {
  const current = cutoff?.slice(0, 7) || "";
  const [picked, setPicked] = useState(initialMonth);
  const month = picked && picked <= current ? picked : current;
  const read = useLedgerRead(enabled && month ? JSON.stringify(["review", revision, cutoff, month]) : null,
    signal => readMonthReview(month, signal));
  const derived = useMemo(() => ({
    days: read.data?.days.map(calendarDay) ?? [],
    points: read.data ? reviewDays(read.data) : [],
    summary: read.data ? monthCoverage(read.data) : null,
  }), [read.data]);
  return { ...read, ...derived, month, current, onMonthChange: setPicked };
}

export type ReviewCalendar = ReturnType<typeof useReviewCalendar>;
