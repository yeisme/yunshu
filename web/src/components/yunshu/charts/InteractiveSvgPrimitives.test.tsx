import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnnualReviewReport, BudgetProgress, Goal } from "@/mygo";
import type { Subscription } from "@/lib/derive/subscriptions";
import { WorkspaceProvider } from "@/lib/go";
import { PageAnchorBar, PageAnchorProvider } from "@/lib/page-anchors";
import { ThemeProvider } from "@/lib/theme";
import { GOALS_TAB_STORAGE_KEY, navigateToPlanningTimeline } from "@/lib/timeline-events";
import { clearLocalTaskStore } from "@/lib/timeline-tasks";
import GoalsPage from "@/pages/Goals";
import { AnnualReviewContent } from "@/components/yunshu/AnnualReviewPanel";
import { BudgetUsage } from "@/components/yunshu/budget/BudgetProgressStrip";
import { TimelineAnalyticsDashboard } from "@/components/yunshu/timeline/TimelineAnalyticsDashboard";
import {
  SvgChartTooltip,
  SvgDonutChart,
  SvgPaceCurve,
  SvgSparkline,
  SvgStackedRatioBar,
} from "./InteractiveSvgPrimitives";
import { DeadlineTimeline, RequiredVsPace } from "./GoalCharts";
import { LifecycleGantt } from "./LifecycleGantt";
import { SubscriptionCalendarView } from "./SubscriptionCalendarView";
import { VenturePnlChart } from "./VenturePnlChart";

function renderWithTheme(node: ReactNode): string {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevGetComputedStyle = g.getComputedStyle;
  const fakeWindow = {
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    clearTimeout,
    setTimeout,
  };
  const fakeDoc = {
    documentElement: {
      classList: { toggle: () => false },
      style: { colorScheme: "", setProperty: () => {}, removeProperty: () => {} },
      dataset: {},
    },
  };
  g.window = fakeWindow;
  g.document = fakeDoc;
  g.getComputedStyle = () => ({ getPropertyValue: () => "" });
  try {
    return renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);
  } finally {
    g.window = prevWin;
    g.document = prevDoc;
    g.getComputedStyle = prevGetComputedStyle;
  }
}

function assertSafeSvgMarkup(html: string) {
  expect(html.includes("NaN")).toBe(false);
  expect(html.includes("Infinity")).toBe(false);
  expect(html.includes("undefined")).toBe(false);
}

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    goal_id: overrides.goal_id ?? "g_1",
    name: overrides.name ?? "应急基金",
    short_name: overrides.short_name ?? "应急",
    kind: "savings",
    category: "emergency",
    currency: "CNY",
    priority_rank: overrides.priority_rank ?? 1,
    target_date: overrides.target_date ?? "2026-12-31",
    funds_needed_by: overrides.funds_needed_by ?? "2026-12-31",
    lead_reason: "年底前补足",
    date_flexibility: "fixed",
    max_delay_months: 0,
    target_amount_minor: "target_amount_minor" in overrides ? (overrides.target_amount_minor ?? null) : 1000000,
    price_minor: null,
    down_ratio: null,
    extra_costs: [],
    loan_plan: [],
    pace: overrides.pace ?? { v_minor: 50000, source: "manual" },
    progress: overrides.progress ?? {
      saved_minor: 400000,
      paid_minor: 0,
      total_minor: 400000,
      need_minor: 1000000,
      remain_minor: 600000,
      pct: 0.4,
      auto_inflow_minor: 0,
    },
    required_monthly: overrides.required_monthly ?? ({ pmt_minor: 100000, n: 6, feasible: true, note: "" } as unknown as Goal["required_monthly"]),
    projected_date: "projected_date" in overrides ? (overrides.projected_date ?? null) : "2026-12-20",
    late_months: "late_months" in overrides ? (overrides.late_months ?? null) : -0.3,
    required_return: null,
    urgency: null,
    feasibility: overrides.feasibility ?? ({ tier: "easy", label: "轻松达成", reasons: [], levers: [] } as unknown as Goal["feasibility"]),
    post_purchase_health: null,
    status: overrides.status ?? "active",
  };
}

function makeSub(overrides: Partial<Subscription> = {}): Subscription {
  return {
    subscription_id: overrides.subscription_id ?? "sub_1",
    merchant_name: overrides.merchant_name ?? "Figma",
    plan_name: overrides.plan_name ?? "Pro",
    category_id: "cat_subscription",
    kind: "subscription",
    currency: "CNY",
    price_minor: "price_minor" in overrides ? (overrides.price_minor ?? null) : 9800,
    billing_period: overrides.billing_period ?? "monthly",
    period_days: 30,
    started_on: "2026-01-01",
    started_at_earliest_record: false,
    trial_until: null,
    next_renewal_at: "next_renewal_at" in overrides ? (overrides.next_renewal_at ?? null) : "2026-12-15",
    next_amount_minor: "next_amount_minor" in overrides ? (overrides.next_amount_minor ?? null) : 9800,
    cancel_effective_at: null,
    lifecycle_status: overrides.lifecycle_status ?? "active",
    renewal: "auto",
    charges: overrides.charges ?? [],
    price_changes: overrides.price_changes ?? [],
    forecasts: overrides.forecasts ?? [],
    annualized_minor: 117600,
    monthly_minor: 9800,
    variable: null,
    missed: 0,
    declared: false,
    note: null,
  };
}

describe("InteractiveSvgPrimitives edge-case probes", () => {
  test("SvgSparkline handles empty, single-point, flat, negative, null/NaN, and max-safe-int series without NaN", () => {
    const cases: Array<{ values: readonly (number | null)[]; showZeroBaseline?: boolean; decorative?: boolean }> = [
      { values: [] },
      { values: [42] },
      { values: [42], showZeroBaseline: true },
      { values: [100, 100, 100] },
      { values: [0, 0, 0], showZeroBaseline: true },
      { values: [-100, -50, -25], showZeroBaseline: true },
      { values: [null, null, null] },
      { values: [10, null, 20] },
      { values: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 50] },
      { values: [Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER], decorative: true },
    ];

    for (const c of cases) {
      const html = renderToStaticMarkup(
        <SvgSparkline
          values={c.values}
          showZeroBaseline={c.showZeroBaseline}
          decorative={c.decorative}
          ariaLabel="边界测试折线图"
        />,
      );
      assertSafeSvgMarkup(html);
      expect(html.includes("<svg")).toBe(true);
      if (c.decorative) {
        expect(html.includes('aria-hidden="true"')).toBe(true);
      } else {
        expect(html.includes('role="img"')).toBe(true);
        expect(html.includes('aria-label="边界测试折线图"')).toBe(true);
      }
    }
  });

  test("SvgDonutChart handles empty, zero-total, negative, non-finite, and extreme ratios safely", () => {
    const cases = [
      [],
      [{ id: "zero", label: "零", value: 0, color: "var(--primary)" }],
      [{ id: "neg", label: "负", value: -50, color: "var(--state-negative)" }],
      [{ id: "bad", label: "非法", value: Number.NaN, color: "var(--primary)" }],
      [{ id: "one", label: "单项", value: 100, color: "var(--state-positive)" }],
      [
        { id: "huge", label: "极大", value: Number.MAX_SAFE_INTEGER, color: "var(--primary)" },
        { id: "tiny", label: "极小", value: 1, color: "var(--chart-2)" },
      ],
    ];

    for (const segments of cases) {
      const html = renderToStaticMarkup(
        <SvgDonutChart
          segments={segments}
          centerLabel="0%"
          ariaLabel="环形图边界测试"
        />,
      );
      assertSafeSvgMarkup(html);
      expect(html.includes('role="img"')).toBe(true);
      expect(html.includes('aria-label="环形图边界测试"')).toBe(true);
    }
  });

  test("SvgStackedRatioBar handles empty, zero-total, negative, and extreme ratio segments", () => {
    const cases = [
      [],
      [{ id: "z", label: "零", value: 0, color: "var(--primary)" }],
      [{ id: "n", label: "负", value: -20, color: "var(--state-negative)" }],
      [
        { id: "a", label: "主项", value: Number.MAX_SAFE_INTEGER, color: "var(--chart-1)" },
        { id: "b", label: "尾项", value: 1, color: "var(--chart-2)" },
      ],
    ];

    for (const segments of cases) {
      const html = renderToStaticMarkup(
        <SvgStackedRatioBar segments={segments} ariaLabel="堆叠比例条边界测试" />,
      );
      assertSafeSvgMarkup(html);
      expect(html.includes('role="img"')).toBe(true);
    }
  });

  test("SvgPaceCurve renders safe fallback for targetMinor<=0 or months<=0 and flat curve for simulatedMonthlyMinor=0", () => {
    const fallbackCases = [
      { targetMinor: 0, monthsRemaining: 6, simulatedMonthlyMinor: 10000 },
      { targetMinor: -500, monthsRemaining: 6, simulatedMonthlyMinor: 10000 },
      { targetMinor: 100000, monthsRemaining: 0, simulatedMonthlyMinor: 10000 },
      { targetMinor: 100000, monthsRemaining: -2, simulatedMonthlyMinor: 10000 },
      { targetMinor: Number.NaN, monthsRemaining: 6, simulatedMonthlyMinor: 10000 },
    ];

    for (const c of fallbackCases) {
      const html = renderToStaticMarkup(
        <SvgPaceCurve
          targetMinor={c.targetMinor}
          savedMinor={50000}
          requiredMonthlyMinor={10000}
          simulatedMonthlyMinor={c.simulatedMonthlyMinor}
          monthsRemaining={c.monthsRemaining}
        />,
      );
      assertSafeSvgMarkup(html);
      expect(html.includes("暂无足够目标金额或剩余期限以绘制节奏曲线")).toBe(true);
    }

    const zeroSimHtml = renderToStaticMarkup(
      <SvgPaceCurve
        targetMinor={1000000}
        savedMinor={250000}
        requiredMonthlyMinor={125000}
        simulatedMonthlyMinor={0}
        monthsRemaining={6}
      />,
    );
    assertSafeSvgMarkup(zeroSimHtml);
    expect(zeroSimHtml.includes("模拟速度")).toBe(true);
    expect(zeroSimHtml.includes("暂无足够目标金额")).toBe(false);

    const maxIntHtml = renderToStaticMarkup(
      <SvgPaceCurve
        targetMinor={Number.MAX_SAFE_INTEGER}
        savedMinor={Number.MAX_SAFE_INTEGER}
        requiredMonthlyMinor={0}
        simulatedMonthlyMinor={0}
        monthsRemaining={0.01}
      />,
    );
    assertSafeSvgMarkup(maxIntHtml);
  });

  test("SvgChartTooltip renders title, subtitle, and items cleanly", () => {
    const html = renderToStaticMarkup(
      <SvgChartTooltip
        title="2026-12"
        value="¥1,200"
        subtitle="月度明细"
        items={[{ label: "收入", value: "+¥2,000", color: "var(--state-positive)" }]}
      />,
    );
    assertSafeSvgMarkup(html);
    expect(html.includes("2026-12")).toBe(true);
  });
});

describe("Cross-module extreme & empty boundary probes", () => {
  test("GoalsPage mounts timeline tab cleanly even while goals are loading and clears PageAnchorBar", () => {
    clearLocalTaskStore("demo");
    const store = new Map<string, string>();
    const prevSession = globalThis.sessionStorage;
    const prevLocation = globalThis.location;
    (globalThis as Record<string, unknown>).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };
    const fakeLoc = { hash: "#/ventures" };
    (globalThis as Record<string, unknown>).location = fakeLoc;

    try {
      navigateToPlanningTimeline();
      expect(store.get(GOALS_TAB_STORAGE_KEY)).toBe("timeline");
      expect(fakeLoc.hash).toBe("/goals");

      const html = renderToStaticMarkup(
        <WorkspaceProvider>
          <PageAnchorProvider>
            <PageAnchorBar />
            <GoalsPage />
          </PageAnchorProvider>
        </WorkspaceProvider>,
      );

      expect(html.includes('data-testid="goals-tab-timeline"')).toBe(true);
      expect(html.includes('aria-selected="true"')).toBe(true);
      expect(html.includes('data-testid="goals-panel-timeline"')).toBe(true);
      expect(html.includes('data-planning-timeline="true"')).toBe(true);
      expect(html.includes('data-testid="page-anchor-bar"')).toBe(false);
    } finally {
      (globalThis as Record<string, unknown>).sessionStorage = prevSession;
      (globalThis as Record<string, unknown>).location = prevLocation;
    }
  });

  test("BudgetUsage guards daysInMonth<=0, single-day month, and huge minor values", () => {
    const base: BudgetProgress = {
      budget_id: "b_1",
      scope: "overall",
      category_id: "",
      category_name: "总预算",
      month: "2026-12",
      currency: "CNY",
      rollover_mode: "none",
      limit_minor: Number.MAX_SAFE_INTEGER,
      carryover_minor: 0,
      effective_limit_minor: Number.MAX_SAFE_INTEGER,
      spent_minor: 50000,
      remaining_minor: Number.MAX_SAFE_INTEGER - 50000,
      daily_remaining_minor: 1000,
      usage_bp: 1,
      warn_pct: 80,
      enabled: true,
      status: "ok",
    };

    const zeroDaysHtml = renderToStaticMarkup(<BudgetUsage progress={base} daysElapsed={10} daysInMonth={0} />);
    assertSafeSvgMarkup(zeroDaysHtml);
    expect(zeroDaysHtml.includes('data-testid="budget-pace-marker"')).toBe(false);

    const singleDayHtml = renderToStaticMarkup(<BudgetUsage progress={base} daysElapsed={1} daysInMonth={1} />);
    assertSafeSvgMarkup(singleDayHtml);
    expect(singleDayHtml.includes('data-testid="budget-pace-marker"')).toBe(true);
    expect(singleDayHtml.includes("日历 100%")).toBe(true);
  });

  test("VenturePnlChart handles empty points, zero costBreakdown, and large int64 values", () => {
    const emptyHtml = renderWithTheme(
      <VenturePnlChart
        points={[]}
        costBreakdown={[{ bucket: "subscription", label: "订阅", amount_minor: 0, ratio: 0 }]}
        paidBack={false}
      />,
    );
    assertSafeSvgMarkup(emptyHtml);
    expect(emptyHtml.includes("暂无月度收支")).toBe(true);
    expect(emptyHtml.includes("投入期 · 尚未回本")).toBe(true);

    const hugeHtml = renderWithTheme(
      <VenturePnlChart
        points={[
          {
            month: "2026-12",
            revenue_minor: Number.MAX_SAFE_INTEGER,
            cost_minor: 10000,
            net_minor: Number.MAX_SAFE_INTEGER - 10000,
            output_count: 1,
          },
        ]}
        costBreakdown={[{ bucket: "one_time", label: "一次性", amount_minor: 10000, ratio: 1 }]}
        paidBack={true}
      />,
    );
    assertSafeSvgMarkup(hugeHtml);
    expect(hugeHtml.includes("已过回本线")).toBe(true);
  });

  test("LifecycleGantt & SubscriptionCalendarView handle 0 subs, 1 sub, single-day window, and null amounts", () => {
    const emptyGantt = renderWithTheme(
      <LifecycleGantt
        subs={[]}
        from="2026-12-01"
        to="2026-12-01"
        asOf="2026-12-01"
        selected={null}
        onSelect={() => {}}
        chargeLabel="真实扣费"
      />,
    );
    assertSafeSvgMarkup(emptyGantt);
    expect(emptyGantt.includes("暂无周期性订阅或固定账单")).toBe(true);

    const sparseGantt = renderWithTheme(
      <LifecycleGantt
        subs={[makeSub({ price_minor: null, next_amount_minor: null })]}
        from="2026-12-01"
        to="2026-12-01"
        asOf="2026-12-01"
        selected={null}
        onSelect={() => {}}
        chargeLabel="真实扣费"
      />,
    );
    assertSafeSvgMarkup(sparseGantt);
    expect(sparseGantt.includes('data-sparse-tier="too_sparse"')).toBe(true);

    const emptyCal = renderWithTheme(
      <SubscriptionCalendarView subs={[]} asOf="" />,
    );
    assertSafeSvgMarkup(emptyCal);
    expect(emptyCal.includes("暂无活跃订阅或固定账单")).toBe(true);

    const singleCal = renderWithTheme(
      <SubscriptionCalendarView
        subs={[makeSub({ price_minor: null, next_amount_minor: null })]}
        asOf="2026-12-15"
      />,
    );
    assertSafeSvgMarkup(singleCal);
    expect(singleCal.includes('data-testid="subscription-calendar-view"')).toBe(true);
  });

  test("AnnualReviewContent handles 0 active months, 0 income, empty categories, and large int64 totals", () => {
    const emptyReport: AnnualReviewReport = {
      year: 2026,
      as_of: "2026-12-31",
      active_months: 0,
      estimated_fx_count: 0,
      total_income_minor: 0,
      total_expense_minor: 0,
      reimbursed_minor: 0,
      net_expense_after_reimb_minor: 0,
      side_venture_tax_rate_bp: 0,
      estimated_side_tax_minor: 0,
      net_savings_minor: 0,
      savings_rate_bp: 0,
      net_worth_minor: 0,
      monthly_series: [],
      top_categories: [],
      top_merchants: [],
      achieved_goals: [],
      ventures: {
        venture_count: 0,
        total_revenue_minor: 0,
        total_cost_minor: 0,
        total_net_minor: 0,
        top_venture_name: "",
        top_venture_revenue_minor: 0,
      },
      markdown: "# 2026",
    };
    const emptyHtml = renderToStaticMarkup(<AnnualReviewContent report={emptyReport} />);
    assertSafeSvgMarkup(emptyHtml);
    expect(emptyHtml.includes("本年度暂无已确认收支记录")).toBe(true);
    expect(emptyHtml.includes('data-testid="annual-venture-share-badge"')).toBe(false);

    const hugeReport: AnnualReviewReport = {
      ...emptyReport,
      active_months: 1,
      total_income_minor: Number.MAX_SAFE_INTEGER,
      total_expense_minor: 500000,
      net_savings_minor: Number.MAX_SAFE_INTEGER - 500000,
      top_categories: [
        { category_id: "c1", category_name: "餐饮", expense_minor: 300000, share_bp: 6000, entry_count: 3 },
      ],
      ventures: {
        venture_count: 1,
        total_revenue_minor: 100000,
        total_cost_minor: 50000,
        total_net_minor: 50000,
        top_venture_name: "专栏",
        top_venture_revenue_minor: 100000,
      },
    };
    const hugeHtml = renderToStaticMarkup(<AnnualReviewContent report={hugeReport} />);
    assertSafeSvgMarkup(hugeHtml);
    expect(hugeHtml.includes('data-testid="annual-venture-share-badge"')).toBe(true);
  });

  test("GoalCharts (RequiredVsPace & DeadlineTimeline) handle 0 goals, <3 goals, and 3+ goals with null projected dates", () => {
    const emptyReq = renderWithTheme(<RequiredVsPace goals={[]} surplus={0} />);
    const emptyDl = renderWithTheme(<DeadlineTimeline goals={[]} asOf="2026-12-10" />);
    assertSafeSvgMarkup(emptyReq);
    assertSafeSvgMarkup(emptyDl);

    const threeGoals = [
      makeGoal({ goal_id: "g1", short_name: "目标1", projected_date: null, late_months: null }),
      makeGoal({ goal_id: "g2", short_name: "目标2", target_amount_minor: Number.MAX_SAFE_INTEGER }),
      makeGoal({ goal_id: "g3", short_name: "目标3", pace: { v_minor: 0, source: "manual" } }),
    ];
    const req3 = renderWithTheme(<RequiredVsPace goals={threeGoals} surplus={0} />);
    const dl3 = renderWithTheme(<DeadlineTimeline goals={threeGoals} asOf="2026-12-10" />);
    assertSafeSvgMarkup(req3);
    assertSafeSvgMarkup(dl3);
  });

  test("TimelineAnalyticsDashboard handles 0 nodes and 0 tasks without NaN or card walls", () => {
    const html = renderToStaticMarkup(
      <TimelineAnalyticsDashboard
        nodes={[]}
        overallTaskStats={{
          total: 0,
          done: 0,
          open: 0,
          starred: 0,
          overdue: 0,
          highPriorityOpen: 0,
          completionPct: 0,
        }}
        statusFilter="all"
        onStatusFilterChange={() => {}}
        moduleFilter={null}
        onModuleFilterChange={() => {}}
        bucketFilter={null}
        onBucketFilterChange={() => {}}
        focusFilter={null}
        onFocusFilterChange={() => {}}
      />,
    );
    assertSafeSvgMarkup(html);
    expect(html.includes('data-timeline-dashboard="true"')).toBe(true);
    expect(html.includes('data-slot="card"')).toBe(false);
    expect(html.includes("0/0 项待办已完成")).toBe(true);
  });
});
