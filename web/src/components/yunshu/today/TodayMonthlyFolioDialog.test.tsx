import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { BudgetStatusReport, LedgerTodayPayload } from "@/mygo";
import type { CoverageSummary } from "@/lib/coverage-summary";
import { parseEditorialMarkdown } from "@/components/yunshu/folio";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import {
  TodayMonthlyFolioDialog,
  buildTodayMonthlyFolioMarkdown,
  chineseMonthSeal,
} from "./TodayMonthlyFolioDialog";

const sampleCoverage: CoverageSummary = {
  asOfDate: "2026-12-18",
  monthStart: "2026-12-01",
  month: { covered: 18, elapsed: 18, gaps: 0, ratio: 1 },
  currentGaps: [],
  comparisonGaps: [],
  groups: [
    {
      key: "src_cmb",
      name: "招商银行 CSV",
      kind: "feed",
      until: "2026-12-18",
      lagging: false,
      lagDays: 0,
      manualDays: 0,
      rawCount: 1,
    },
    {
      key: "manual",
      name: "手工记账",
      kind: "manual",
      until: "2026-12-17",
      lagging: false,
      lagDays: 0,
      manualDays: 4,
      rawCount: 4,
    },
  ],
  lagging: [],
  tone: "positive",
  headline: "18/18 天已覆盖",
  points: [],
};

const samplePayload: LedgerTodayPayload = {
  period_label: "2026-12",
  mtd: {
    period_label: "2026-12",
    month_start: "2026-12-01",
    period_end: "2026-12-18",
    total_minor: 842050,
    currency: "CNY",
    entry_count: 26,
  },
  comparison: {
    state: "comparable",
    current_minor: 842050,
    previous_minor: 950000,
    delta_minor: -107950,
    ratio: -0.1136,
    truncated: false,
    previous_label: "11-01 至 11-18",
    reason: "",
  },
  pending: {
    count: 0,
    amount_minor: 0,
    cleared: true,
    items: [],
  },
  confirmed_count: 467,
  daily: [
    {
      business_date: "2026-12-10",
      state: "observed",
      amount_minor: 168000,
      cumulative_minor: 450000,
      entry_count: 3,
    },
    {
      business_date: "2026-12-18",
      state: "observed",
      amount_minor: 21800,
      cumulative_minor: 842050,
      entry_count: 2,
    },
  ],
  weekly: [],
  monthly_trend: [],
  categories: [
    {
      category_id: "cat_food",
      name: "餐饮 | 茶歇",
      amount_minor: 246000,
      share: 0.292,
      delta_minor: -18000,
      direction: "expense",
      entry_count: 14,
    },
    {
      category_id: "cat_transport",
      name: "交通出行",
      amount_minor: 98050,
      share: 0.116,
      delta_minor: 12000,
      direction: "expense",
      entry_count: 7,
    },
  ],
  recent_entries: [],
};

const sampleBudget: BudgetStatusReport = {
  month: "2026-12",
  days_in_month: 31,
  days_elapsed: 18,
  days_remaining: 13,
  estimated_fx_count: 0,
  overall: {
    budget_id: "b_all",
    scope: "overall",
    category_id: "",
    category_name: "总预算",
    month: "2026-12",
    currency: "CNY",
    rollover_mode: "none",
    limit_minor: 1200000,
    carryover_minor: 0,
    effective_limit_minor: 1200000,
    spent_minor: 842050,
    remaining_minor: 357950,
    daily_remaining_minor: 27534,
    usage_bp: 7017,
    warn_pct: 80,
    status: "ok",
    enabled: true,
  },
  categories: [],
  exceeded_count: 0,
  warning_count: 0,
};

describe("TodayMonthlyFolioDialog & Song Editorial monthly synthesis", () => {
  test("chineseMonthSeal maps valid YYYY-MM strings to Song seals and falls back cleanly", () => {
    expect(chineseMonthSeal("2026-01-15")).toBe("一月");
    expect(chineseMonthSeal("2026-12-18")).toBe("十二月");
    expect(chineseMonthSeal("2026-06")).toBe("六月");
    expect(chineseMonthSeal("")).toBe("本月");
    expect(chineseMonthSeal(undefined)).toBe("本月");
    expect(chineseMonthSeal("2026-99-01")).toBe("本月");
  });

  test("synthesizes real MTD spend, Booktabs category table, coverage, and verification stamp with zero fabricated numbers", () => {
    const out = buildTodayMonthlyFolioMarkdown({
      state: "complete",
      asOf: "2026-12-18T12:00:00+08:00",
      data: samplePayload,
      coverageSummary: sampleCoverage,
      budget: sampleBudget,
      staleValuationsCount: 0,
      masked: false,
    });

    expect(out.meta.title).toBe("2026 年 12 月 · 月度账册复盘");
    expect(out.meta.kind).toBe("月度账册");
    expect(out.meta.issue).toBe("2026-12");
    expect(out.meta.refs).toEqual(["招商银行 CSV", "手工记账"]);

    const ast = parseEditorialMarkdown(out.markdown, out.meta);
    expect(ast.blocks.some((b) => b.type === "kpi")).toBe(true);
    expect(ast.blocks.some((b) => b.type === "table")).toBe(true);
    expect(ast.blocks.some((b) => b.type === "pullquote")).toBe(true);
    expect(ast.blocks.some((b) => b.type === "stamp")).toBe(true);

    // Pipe characters in category names must be sanitized so GFM table stays intact
    expect(out.markdown.includes("餐饮 ／ 茶歇")).toBe(true);
    expect(out.markdown.includes("¥8,420.50")).toBe(true);
    expect(out.markdown.includes("¥2,460.00")).toBe(true);
    expect(out.markdown.includes("18/18 天")).toBe(true);
    expect(out.markdown.includes("70.2%")).toBe(true);
    expect(out.markdown.includes("26 笔支出及退款")).toBe(true);
    expect(out.markdown.includes("467 笔")).toBe(false);
  });

  test("respects privacy mask by replacing every monetary amount with •••• while keeping counts and percentages", () => {
    const out = buildTodayMonthlyFolioMarkdown({
      state: "complete",
      asOf: "2026-12-18T12:00:00+08:00",
      data: samplePayload,
      coverageSummary: sampleCoverage,
      budget: sampleBudget,
      masked: true,
    });

    expect(out.markdown.includes("••••")).toBe(true);
    expect(out.markdown.includes("8,420")).toBe(false);
    expect(out.markdown.includes("2,460")).toBe(false);
    expect(out.markdown.includes("1,680")).toBe(false);
    expect(out.markdown.includes("12,000")).toBe(false);
    expect(out.markdown.includes("26 笔")).toBe(true);
    expect(out.markdown.includes("18/18 天")).toBe(true);
  });

  test("handles partial/gap/pending/empty states truthfully with callout alerts and without inventing zeros or stamps", () => {
    const gapCoverage: CoverageSummary = {
      ...sampleCoverage,
      month: { covered: 12, elapsed: 18, gaps: 6, ratio: 12 / 18 },
      currentGaps: [{ from: "2026-12-13", to: "2026-12-18", days: 6 }],
      lagging: [
        {
          key: "src_alipay",
          name: "支付宝账单",
          kind: "feed",
          until: "2026-12-12",
          lagging: true,
          lagDays: 6,
          manualDays: 0,
          rawCount: 1,
        },
      ],
      tone: "warning",
      headline: "12/18 天已覆盖",
    };

    const partialOut = buildTodayMonthlyFolioMarkdown({
      state: "partial",
      asOf: "2026-12-18",
      data: {
        ...samplePayload,
        pending: { count: 3, amount_minor: 35000, cleared: false, items: [] },
      },
      coverageSummary: gapCoverage,
      staleValuationsCount: 2,
      masked: false,
    });

    const partialAst = parseEditorialMarkdown(partialOut.markdown, partialOut.meta);
    expect(partialAst.blocks.some((b) => b.type === "callout")).toBe(true);
    expect(partialAst.blocks.some((b) => b.type === "stamp")).toBe(false);
    expect(partialOut.markdown.includes("12-13–12-18")).toBe(true);
    expect(partialOut.markdown.includes("支付宝账单")).toBe(true);
    expect(partialOut.markdown.includes("3 笔待核对账目")).toBe(true);
    expect(partialOut.markdown.includes("2 项资产估值待更新")).toBe(true);

    const emptyOut = buildTodayMonthlyFolioMarkdown({
      state: "empty",
      asOf: "2026-12-18",
      data: null,
      coverageSummary: { ...sampleCoverage, groups: [], month: { covered: 0, elapsed: 18, gaps: 18, ratio: 0 } },
      masked: false,
    });
    expect(emptyOut.markdown.includes("本月暂无已确认的分类支出记录")).toBe(true);
    expect(emptyOut.markdown.includes("¥0")).toBe(false);
  });

  test("renders FolioFullscreenDialog cleanly when open, returns empty markup when closed, and obeys V4 static contracts", () => {
    const closedHtml = renderToStaticMarkup(
      <ThemeProvider>
        <PrivacyProvider>
          <TodayMonthlyFolioDialog
            open={false}
            onOpenChange={() => {}}
            state="complete"
            asOf="2026-12-18"
            data={samplePayload}
            coverageSummary={sampleCoverage}
          />
        </PrivacyProvider>
      </ThemeProvider>,
    );
    expect(closedHtml).toBe("");

    const openHtml = renderToStaticMarkup(
      <ThemeProvider>
        <PrivacyProvider>
          <TodayMonthlyFolioDialog
            open
            onOpenChange={() => {}}
            state="complete"
            asOf="2026-12-18"
            data={samplePayload}
            coverageSummary={sampleCoverage}
            budget={sampleBudget}
          />
        </PrivacyProvider>
      </ThemeProvider>,
    );
    expect(openHtml.includes('data-testid="today-monthly-folio-dialog"')).toBe(true);
    expect(openHtml.includes('data-testid="today-folio-copy-btn"')).toBe(true);
    expect(openHtml.includes("2026 年 12 月 · 月度账册复盘")).toBe(true);
    expect(openHtml.includes("ys-folio-root")).toBe(true);

    const dialogSrc = readFileSync(
      fileURLToPath(new URL("./TodayMonthlyFolioDialog.tsx", import.meta.url)),
      "utf8",
    );
    const todaySrc = readFileSync(
      fileURLToPath(new URL("../../../pages/Today.tsx", import.meta.url)),
      "utf8",
    );
    for (const src of [dialogSrc, todaySrc]) {
      expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
      expect(/\bbg-gradient|linear-gradient\(/i.test(src)).toBe(false);
      expect(/\banimate-spin\b|\bLoader2\b/.test(src)).toBe(false);
      expect(src.includes("dangerouslySetInnerHTML")).toBe(false);
    }
    expect(todaySrc.includes("ys-linen-spine-edge")).toBe(true);
    expect(todaySrc.includes('data-testid="today-open-folio-btn"')).toBe(true);
    expect(todaySrc.includes('data-testid="today-calendar-flip-btn"')).toBe(true);
    expect(todaySrc.includes('data-testid="today-coverage-summary"')).toBe(true);
  });
});
