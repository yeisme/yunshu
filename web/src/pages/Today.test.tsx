import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { summarizeCoverage } from "@/lib/coverage-summary";
import { ThemeProvider } from "@/lib/theme";
import type { ReviewCalendar } from "@/components/yunshu/ledger/use-review-calendar";
import { TodayLedgerCalendarCard } from "./Today";

function calendarHtml(ready: boolean) {
  const summary = summarizeCoverage({
    asOf: "2026-11-30",
    daily: Array.from({ length: 30 }, (_, i) => ({
      business_date: "2026-11-" + String(i + 1).padStart(2, "0"), state: "observed",
    })),
    coverage: {
      covered_days: 30, missing_ranges: [],
      sources: [{ source_id: "bill", name: "账单", status: "stale",
        coverage_start: "2026-11-01", coverage_end: "2026-11-25", last_success_at: null }],
    },
  });
  const calendar: ReviewCalendar = {
    current: "2026-11", month: "2026-11", days: [], points: [], summary: ready ? summary : null,
    data: undefined, loadedKey: undefined, error: undefined, loading: !ready, onMonthChange: () => {}, reload: () => {},
  };
  return renderToStaticMarkup(<ThemeProvider>
    <TodayLedgerCalendarCard calendar={calendar} today="2026-11-30" onSelectDate={() => {}} onOpenFolio={() => {}} />
  </ThemeProvider>);
}

describe("总览月历覆盖详情", () => {
  test("翻面与返回按钮的可见文案和读屏名称一致，不借用来源设置动作", () => {
    const html = calendarHtml(true);
    expect(html.includes('aria-label="覆盖详情"')).toBe(true);
    expect(html.includes('aria-label="返回月历"')).toBe(true);
    expect(html.includes(">覆盖详情</button>")).toBe(true);
    expect(html.includes(">返回月历</button>")).toBe(true);
    expect(html.includes("看来源")).toBe(false);
    expect(html.includes("已覆盖 30 / 30 天")).toBe(true);
    expect(html.includes("1 个来源待同步")).toBe(true);
  });

  test("没有月度覆盖数据时禁止翻入空详情", () => {
    const html = calendarHtml(false);
    const flip = html.match(/<button[^>]*data-testid="today-calendar-flip-btn"[^>]*>/)?.[0];
    expect(flip?.includes("disabled")).toBe(true);
    expect(html.includes("已覆盖 0")).toBe(false);
  });
});
