import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { summarizeCoverage } from "@/lib/coverage-summary";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import type { Coverage, LedgerTodayPayload } from "@/mygo";
import { MonthNote, ReviewNote } from "./SummaryLeaf";
import { TodayOverview, computeDailyAvgMinor, reviewProgress, type OverviewProps, type PendingPreviewRow } from "./TodayOverview";

const coverage: Coverage = {
  covered_days: 9, missing_ranges: [],
  sources: [{ source_id: "test", name: "CSV", status: "active", coverage_start: "2026-12-01",
    coverage_end: "2026-12-09", last_success_at: null }],
};
const data: LedgerTodayPayload = {
  period_label: "2026-12",
  mtd: { period_label: "2026-12", month_start: "2026-12-01", period_end: "2026-12-09", total_minor: 123456, currency: "CNY", entry_count: 9 },
  comparison: { state: "comparable", previous_label: "11-01 至 11-09", reason: "", truncated: false,
    previous_minor: 100000, current_minor: 123456, delta_minor: 23456, ratio: .23456 },
  confirmed_count: 24,
  pending: { count: 6, amount_minor: 2000, items: [], cleared: false },
  daily: Array.from({ length: 10 }, (_, i) => ({
    business_date: "2026-12-" + String(i + 1).padStart(2, "0"),
    state: i === 9 ? "future" : i === 7 ? "gap" : "observed",
    amount_minor: i >= 7 && i !== 8 ? null : (i + 1) * 111,
    entry_count: 1, cumulative_minor: null,
  })),
  weekly: [], categories: [], monthly_trend: [], recent_entries: [],
};

const samplePendingRows: PendingPreviewRow[] = [
  { entry_id: "p1", merchant_name: "星巴克臻选", category_name: "餐饮", amount_minor: 4200, currency: "CNY", direction: "expense", occurred_on: "2026-12-09" },
  { entry_id: "p2", merchant_name: "盒马鲜生", category_name: "食材", amount_minor: 16840, currency: "CNY", direction: "expense", occurred_on: "2026-12-08" },
  { entry_id: "p3", merchant_name: "退款入账", category_name: "购物", amount_minor: 8420, currency: "CNY", direction: "refund", occurred_on: "2026-12-07" },
];

function render(
  payload: LedgerTodayPayload | null,
  state: "complete" | "partial" | "empty" | "error" = "complete",
  extra?: Partial<OverviewProps>,
) {
  const summary = summarizeCoverage({ coverage, asOf: "2026-12-09", daily: payload?.daily });
  return renderToStaticMarkup(
    <ThemeProvider>
      <PrivacyProvider>
        <TodayOverview
          data={payload}
          state={state}
          coverage={coverage}
          coverageSummary={summary}
          onOpenFolio={() => {}}
          onSelectDate={() => {}}
          onReview={() => {}}
          {...extra}
        />
      </PrivacyProvider>
    </ThemeProvider>,
  );
}

describe("overview ledger cards", () => {
  test("each fold starts closed, outside the cards, with the front actions still available", () => {
    const html = render(data);
    for (const kind of ["month", "daily", "review"]) {
      expect(html.includes(`data-testid="today-flip-${kind}" aria-pressed="false"`)).toBe(true);
    }
    expect(html.match(/class="ys-flip-face ys-flip-back" aria-hidden="true" inert=""/g)?.length).toBe(3);
    expect(html.includes('aria-label="打开本月复盘"')).toBe(true);
    expect(html.includes('查看当日明细"')).toBe(true);
    expect(html.includes('aria-controls="today-queue"')).toBe(true);
    expect(html.includes('class="ys-note-heading"')).toBe(false);
    expect(html.includes('data-testid="today-pace-toggle"')).toBe(true);
    expect(html.includes("日均")).toBe(true);
    expect(html.includes("ys-daily-inspect-chip")).toBe(true);
    expect(html.includes("ys-sketch-book")).toBe(true);
    expect(html.includes("ys-sketch-plane")).toBe(true);
    expect(html.includes("ys-sketch-bank")).toBe(true);
  });

  test("the reverse shows complete queue groups as clickable rows in original units and never infers missing totals", () => {
    const groups = [
      { direction: "expense", currency: "CNY", count: 4, amount_minor: 1604 },
      { direction: "income", currency: "JPY", count: 2, amount_minor: 3200 },
    ];
    const note = (count: number) => renderToStaticMarkup(
      <PrivacyProvider>
        <ReviewNote pending={{ ...data.pending, count, groups, amount_minor: null }} onClick={() => {}} />
      </PrivacyProvider>,
    );
    expect(note(6).includes("支出 · 4 笔")).toBe(true);
    expect(note(6).includes("¥16.04")).toBe(true);
    expect(note(6).includes("JPY 3,200")).toBe(true);
    expect(note(6).includes('data-interactive="true"')).toBe(true);
    expect(note(6).includes("ys-note-line-trigger")).toBe(true);
    expect(note(7).includes("7 笔待核对，分组暂不可用")).toBe(true);
    expect(note(7).includes("¥")).toBe(false);
    expect(note(0).includes("都已核对")).toBe(true);
  });

  test("ten capsules use confirmed and pending ledger totals, independent of monthly spending", () => {
    expect(reviewProgress(24, 6)?.fills).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0, 0]);
    expect(reviewProgress(3, 1)?.fills).toEqual([1, 1, 1, 1, 1, 1, 1, .5, 0, 0]);
    expect(reviewProgress(1, 0)?.label).toBe("100%");
    expect(reviewProgress(9000, 1)?.label).toBe(">99.9%");
    expect(reviewProgress(0, 0)).toBe(null);
    expect(reviewProgress(-1, 4)).toBe(null);
    const html = render(data);
    expect(html.includes('aria-valuemax="30" aria-valuenow="24"')).toBe(true);
    expect(html.match(/--fill:/g)?.length).toBe(10);
  });

  test("review card renders interactive scrubbable bars with item-preview label for pendingRows and keeps compact progressbar", () => {
    const html = render(data, "complete", {
      pendingRows: samplePendingRows,
      onInspectPending: () => {},
      onConfirmPending: () => {},
    });
    expect(html.includes('data-testid="today-review-preview"')).toBe(true);
    expect(html.includes("逐笔预览")).toBe(true);
    expect(html.match(/--rbar:/g)?.length).toBe(3);
    expect(html.includes('aria-label="浏览待核对账目"')).toBe(true);
    expect(html.includes('aria-valuemax="30" aria-valuenow="24"')).toBe(true);
  });

  test("month note prints double-rule balance total with honest savings-rate stamp and respects privacy mask", () => {
    const currentReview = {
      month: "2026-11",
      as_of: "2026-11-30",
      totals: {
        income_minor: 2000000,
        expense_minor: 644000,
        refund_minor: 0,
        balance_minor: 1356000,
        missing_fx_count: 0,
      },
      coverage: { covered_days: 30, missing_ranges: [], sources: [] },
    } as unknown as Parameters<typeof MonthNote>[0]["currentReview"];

    const html = renderToStaticMarkup(
      <PrivacyProvider>
        <MonthNote month="2026-11" currentReview={currentReview} onClick={() => {}} />
      </PrivacyProvider>,
    );
    expect(html.includes('data-total="true"')).toBe(true);
    expect(html.includes('data-testid="month-note-savings-rate"')).toBe(true);
    expect(html.includes("结余率 67.8%")).toBe(true);

    const singleGroupHtml = renderToStaticMarkup(
      <PrivacyProvider>
        <ReviewNote
          pending={{
            count: 25,
            amount_minor: 591393,
            items: [],
            cleared: false,
            groups: [{ direction: "expense", currency: "CNY", count: 25, amount_minor: 591393 }],
          }}
          onClick={() => {}}
        />
      </PrivacyProvider>,
    );
    expect(singleGroupHtml.includes('data-testid="review-note-stamp"')).toBe(true);
    expect(singleGroupHtml.includes("待核对 · 25 笔")).toBe(true);
    expect(singleGroupHtml.match(/ys-note-line"/g)?.length ?? 0).toBe(1);
  });

  test("review card falls back to pending.groups interactive bars when pendingRows is omitted", () => {
    const withGroups: LedgerTodayPayload = {
      ...data,
      pending: {
        ...data.pending,
        groups: [
          { direction: "expense", currency: "CNY", count: 4, amount_minor: 16040 },
          { direction: "refund", currency: "CNY", count: 2, amount_minor: 4000 },
        ],
      },
    };
    const html = render(withGroups);
    expect(html.includes('data-testid="today-review-preview"')).toBe(true);
    expect(html.match(/--rbar:/g)?.length).toBe(2);
  });

  test("reconciled review card hides scrubbable bars when zero entries are waiting", () => {
    const caughtUp: LedgerTodayPayload = {
      ...data,
      pending: { count: 0, amount_minor: 0, items: [], cleared: true, groups: [] },
    };
    const html = render(caughtUp, "complete", { pendingRows: samplePendingRows });
    expect(html.includes('data-testid="today-review-preview"')).toBe(false);
    expect(html.includes("已全部核对")).toBe(true);
    expect(html.includes("100%")).toBe(true);
  });

  test("the day selector keeps real gaps, excludes future days, and ends at the business date", () => {
    const html = render(data, "partial");
    expect(html.match(/data-selected=/g)?.length).toBe(7);
    expect(html.includes('data-state="gap"')).toBe(true);
    expect(html.includes('data-state="future"')).toBe(false);
    expect(html.includes('aria-valuetext="12-09 · ¥9.99"')).toBe(true);
    expect(html.includes('class="sr-only">¥1,234.56')).toBe(true);
  });

  test("empty and failed reads do not display synthetic zeros or stale ledger progress", () => {
    for (const html of [render(null, "empty"), render(data, "error")]) {
      expect(html.includes("¥")).toBe(false);
      expect(html.includes("progressbar")).toBe(false);
      expect(html.includes("today-day-preview")).toBe(false);
      expect(html.includes("today-review-preview")).toBe(false);
      expect(html.includes("today-flip-")).toBe(false);
    }
    expect(render(null, "empty").includes("暂无账目")).toBe(true);
    expect(render(data, "error").includes("暂无账目")).toBe(false);
    expect(render(data, "error").match(/读取失败/g)?.length).toBe(2);
  });

  test("a covered day without spending can show zero, a gap cannot", () => {
    const day = { business_date: "2026-12-09", amount_minor: null, entry_count: 0, cumulative_minor: null };
    const covered = render({ ...data, daily: [{ ...day, state: "no_record" }] });
    const gap = render({ ...data, daily: [{ ...day, state: "gap" }] }, "partial");
    expect(covered.includes('aria-valuetext="12-09 · ¥0.00"')).toBe(true);
    expect(covered.includes("暂无消费")).toBe(true);
    expect(gap.includes('aria-valuetext="12-09 · —"')).toBe(true);
    expect(gap.includes("来源待同步")).toBe(true);
    expect(gap.match(/data-selected=/g)?.length).toBe(1);
  });

  test("daily average helper divides month-to-date spending cleanly by elapsed days", () => {
    expect(computeDailyAvgMinor(123456, "2026-12-09")).toEqual({ elapsedDays: 9, avgMinor: 13717 });
    expect(computeDailyAvgMinor(0, "2026-12-01")).toEqual({ elapsedDays: 1, avgMinor: 0 });
    expect(computeDailyAvgMinor(null, "2026-12-09")).toBe(null);
  });

  test("privacy removes monetary text, daily bar heights, review bar heights, and accessible amounts together", () => {
    const global = globalThis as Record<string, unknown>;
    const before = global.window;
    try {
      global.window = { matchMedia: () => ({ matches: false }), localStorage: { getItem: (key: string) => key === "yunshu:privacy-mask" ? "1" : null } };
      const html = render(data, "complete", { pendingRows: samplePendingRows });
      expect(html.includes("¥")).toBe(false);
      expect(html.includes('aria-valuetext="12-09 · ••••"')).toBe(true);
      expect(html.match(/--bar:0"/g)?.length).toBe(7);
      expect(html.match(/--rbar:0"/g)?.length).toBe(3);
    } finally {
      if (before === undefined) delete global.window;
      else global.window = before;
    }
  });
});
