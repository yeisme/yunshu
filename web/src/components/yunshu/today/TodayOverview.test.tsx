import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { summarizeCoverage } from "@/lib/coverage-summary";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import type { AppEntryRow, Coverage, LedgerTodayPayload, MonthReview } from "@/mygo";
import { DailyNote, DailyNoteDetails, MonthNote, ReviewNote } from "./SummaryLeaf";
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

const monthReview: MonthReview = {
  month: "2026-12", as_of: "2026-12-09", coverage, days: [], categories: [], comparison: data.comparison,
  totals: {
    income_minor: 2000000, expense_minor: 644000, refund_minor: 0, net_expense_minor: 644000,
    balance_minor: 1356000, entry_count: 9, income_count: 1, pending_count: 6,
    missing_fx_count: 0, transfer_count: 0, excluded_count: 0,
  },
};

function monthBack(review = monthReview) {
  return renderToStaticMarkup(
    <PrivacyProvider><MonthNote month={review.month} currentReview={review} onClick={() => {}} /></PrivacyProvider>,
  );
}

function entry(direction: string, status = "confirmed"): AppEntryRow {
  return {
    entry_id: direction + status, business_date: "2026-12-09", occurred_at: "2026-12-09T12:00:00Z",
    merchant_name: "文具店", category_id: null, category_name: "文具", account_name: "零钱",
    amount_minor: 5376, currency: "CNY", direction, status, pending_reason: null, source_ref_count: 1, revision: 1,
  };
}

function dailyBack(rows: AppEntryRow[], covered = true, total = rows.length) {
  return renderToStaticMarkup(
    <PrivacyProvider>
      <DailyNoteDetails page={{ rows, total }} date="2026-12-09" covered={covered} onClick={() => {}} />
    </PrivacyProvider>,
  );
}

function withMask(check: () => void) {
  const global = globalThis as Record<string, unknown>;
  const before = global.window;
  try {
    global.window = {
      matchMedia: () => ({ matches: false }),
      localStorage: { getItem: (key: string) => key === "yunshu:privacy-mask" ? "1" : null },
    };
    check();
  } finally {
    if (before === undefined) delete global.window;
    else global.window = before;
  }
}

function inks(html: string) {
  return Array.from(html.matchAll(/data-ink="([^"]+)"/g), match => match[1]);
}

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
  test("Art-3 note and deck surfaces use semantic colors and the ink icon registry", () => {
    const files = [
      "./SummaryLeaf.tsx", "./TodayOverview.tsx", "../balance/WalletCardDeck.tsx", "../charts/NetWorthChart.tsx",
      "../investment/HoldingCertificateDeck.tsx", "../agent/AgentKeyDeck.tsx", "../../../pages/AssetsLiabilities.tsx",
      "../../../styles/ledger-day.css", "../../../styles/stationery.css",
    ];
    const offenders = files.filter(path => {
      const source = readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
      const literal = /#[\da-f]{3,8}\b|\brgba?\s*\(/i;
      const palette = /\b(?:text|bg|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+/;
      return literal.test(source) || palette.test(source) ||
        (path.endsWith(".tsx") && (!source.includes('from "@/lib/ink-icons"') || /from ["']lucide-react["']/.test(source)));
    });
    expect(offenders).toEqual([]);
  });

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

  test("mint back prints four ink rows, gross spending share, rounded daily average and savings seal", () => {
    const html = monthBack();
    expect(inks(html)).toEqual(["journal", "open", "rise", "fall", "return", "wallet"]);
    expect(html.includes('data-total="true"')).toBe(true);
    expect(html.includes("ys-note-watermark")).toBe(true);
    expect(html.includes("日均支出 <b>¥715.56")).toBe(true);
    expect(html.includes("支出占收入 <b>32.2%")).toBe(true);
    expect(html.includes("width:32.20%")).toBe(true);
    expect(html.includes("结余率 67.8%")).toBe(true);
    expect(html.indexOf("</dl>") < html.indexOf("ys-note-meter")).toBe(true);
    expect(html.indexOf("ys-note-meter") < html.indexOf("ys-note-footer")).toBe(true);
    for (const part of ["body", "meter", "footer", "seal"]) {
      expect(html.includes(`ys-note-${part} ys-note-stagger`)).toBe(true);
    }
  });

  test("refunds affect the balance but stay separate from gross expenses and their daily average", () => {
    const html = monthBack({ ...monthReview, totals: {
      ...monthReview.totals, refund_minor: 12000, net_expense_minor: 632000, balance_minor: 1368000,
    } });
    expect(html.includes("¥120.00")).toBe(true);
    expect(html.includes("日均支出 <b>¥715.56")).toBe(true);
    expect(html.includes("支出占收入 <b>32.2%")).toBe(true);
    expect(html.includes("结余率 68.4%")).toBe(true);
  });

  test("zero income has no share, overspending saturates the bar only, and unpriced totals stay unknown", () => {
    const totals = { ...monthReview.totals, income_minor: 0, income_count: 0, balance_minor: -644000 };
    const noIncome = monthBack({ ...monthReview, totals });
    expect(noIncome.includes("ys-note-meter")).toBe(false);
    expect(noIncome.includes("已覆盖 9 天")).toBe(true);
    expect(noIncome.includes("结余率")).toBe(false);
    const over = monthBack({ ...monthReview, totals: { ...totals, income_minor: 400000, income_count: 1, balance_minor: -244000 } });
    expect(over.includes("161.0%")).toBe(true);
    expect(over.includes("width:100.00%")).toBe(true);
    expect(over.includes("结余率 −61.0%")).toBe(true);
    const unknown = monthBack({ ...monthReview, totals: { ...totals, entry_count: 0, missing_fx_count: 2 } });
    expect(unknown.includes("2 笔缺汇率，未计入")).toBe(true);
    expect(unknown.includes("month-note-summary")).toBe(false);
    expect(unknown.includes("¥")).toBe(false);
  });

  test("sky back separates loading from empty tickets and marks direction and status in the three-row preview", () => {
    const loading = renderToStaticMarkup(<DailyNote date="2026-12-09" covered onClick={() => {}} />);
    expect(inks(loading)).toEqual(["receipt", "open"]);
    expect(loading.includes("正在读取账单")).toBe(true);
    expect(loading.includes("0 笔")).toBe(false);
    const empty = dailyBack([]);
    expect(inks(empty)).toEqual(["plane", "right"]);
    expect(empty.includes("当天没有账目")).toBe(true);
    expect(empty.includes("daily-note-summary")).toBe(false);
    expect(dailyBack([], false).includes("来源待同步")).toBe(true);
    const unavailable = dailyBack([], true, 3);
    expect(unavailable.includes("明细暂不可用")).toBe(true);
    expect(unavailable.includes("0 笔")).toBe(false);
    const single = dailyBack([entry("expense")]);
    expect(inks(single)).toEqual(["fall", "right"]);
    expect(single.includes("当日 1 笔")).toBe(true);
    expect(single.includes("已覆盖")).toBe(true);
    const pair = dailyBack([entry("refund"), entry("income", "pending")], false);
    expect(inks(pair)).toEqual(["return", "wait", "right"]);
    expect(pair.includes("待确认 · 文具店")).toBe(true);
    expect(pair.includes("来源待同步")).toBe(true);
    const longer = dailyBack([entry("income"), entry("expense", "excluded"), entry("refund", "voided"), entry("transfer")], true, 12);
    expect(inks(longer)).toEqual(["rise", "minus", "void", "right"]);
    expect(longer.includes("查看全部 12 笔")).toBe(true);
    expect(longer.includes("daily-note-summary")).toBe(false);
  });

  test("peach back uses ledger progress for one or two groups and omits the band for a cleared or busy queue", () => {
    const groups = [
      { direction: "expense", currency: "CNY", count: 6, amount_minor: 591393 },
      { direction: "refund", currency: "JPY", count: 2, amount_minor: 12 },
      { direction: "income", currency: "USD", count: 2, amount_minor: 552 },
    ];
    function note(length: number) {
      const visible = groups.slice(0, length);
      const count = visible.reduce((n, g) => n + g.count, 0);
      return renderToStaticMarkup(
        <ReviewNote pending={{ ...data.pending, count, groups: visible, cleared: count === 0 }}
          progress={reviewProgress(24, count)} onClick={() => {}} />,
      );
    }
    const single = note(1);
    expect(inks(single)).toEqual(["wait", "open", "fall", "wait", "right"]);
    expect(single.includes('data-testid="review-note-stamp"')).toBe(true);
    expect(single.includes("已入账 24 笔")).toBe(true);
    expect(single.includes("待核对 · 6 笔")).toBe(true);
    expect(single.includes("width:80.00%")).toBe(true);
    expect(single.includes("前往逐笔核对")).toBe(true);
    expect(note(2).includes("width:75.00%")).toBe(true);
    expect(inks(note(3))).toEqual(["wait", "open", "fall", "return", "rise", "right"]);
    expect(note(3).includes("review-note-summary")).toBe(false);
    expect(inks(note(0))).toEqual(["checked", "open", "checked"]);
    expect(note(0).includes("逐笔核对")).toBe(false);
  });

  test("privacy produces indistinguishable masked amounts and meter geometry, including zero income", () => {
    withMask(() => {
      const month = monthBack();
      expect(month).toBe(monthBack({ ...monthReview, totals: {
        ...monthReview.totals, expense_minor: 8765, income_minor: 0, refund_minor: 275, balance_minor: -8490,
      } }));
      const daily = dailyBack([entry("expense")]);
      expect(daily).toBe(dailyBack([{ ...entry("expense"), amount_minor: 992348 }]));
      const review = (confirmed: number, amount: number) => renderToStaticMarkup(
        <PrivacyProvider>
          <ReviewNote progress={reviewProgress(confirmed, 6)} pending={{ ...data.pending,
            groups: [{ direction: "expense", count: 6, currency: "CNY", amount_minor: amount }],
          }} onClick={() => {}} />
        </PrivacyProvider>,
      );
      const peach = review(24, 591393);
      expect(peach).toBe(review(375, 185));
      for (const back of [month, peach]) {
        expect(back.includes('data-masked="true"><i></i><i></i>')).toBe(true);
        expect(/¥|%|style="width|aria-valuenow/.test(back)).toBe(false);
      }
      expect(daily.includes("¥")).toBe(false);
      expect(daily.includes("••••")).toBe(true);
    });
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
    withMask(() => {
      const html = render(data, "complete", { pendingRows: samplePendingRows });
      expect(html.includes("¥")).toBe(false);
      expect(html.includes('aria-valuetext="12-09 · ••••"')).toBe(true);
      expect(html.match(/--bar:0"/g)?.length).toBe(7);
      expect(html.match(/--rbar:0"/g)?.length).toBe(3);
      expect(html.includes('aria-valuetext="进度已隐藏"')).toBe(true);
      expect(html.includes('aria-valuenow="24"')).toBe(false);
      expect(html.includes("23.5%")).toBe(false);
      expect(html.match(/--fill:0"/g)?.length).toBe(10);
    });
  });
});
