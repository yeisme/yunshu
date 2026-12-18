import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BudgetProgress, Goal } from "@/mygo";
import type { ForecastDay, Subscription } from "@/lib/derive/subscriptions";
import { WorkspaceProvider } from "@/lib/go";
import { ThemeProvider } from "@/lib/theme";
import { GOALS_TAB_STORAGE_KEY, navigateToPlanningTimeline } from "@/lib/timeline-events";
import { clearLocalTaskStore } from "@/lib/timeline-tasks.test-support";
import GoalsPage from "@/pages/Goals";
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
import { ForecastBars, hasForecastBarChart } from "./ForecastBars";
import { LifecycleGantt } from "./LifecycleGantt";
import { NetWorthChart } from "./NetWorthChart";
import { ChartSparseSummary } from "./shared";
import { SubscriptionCalendarView } from "./SubscriptionCalendarView";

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

  test("SvgStackedRatioBar renders floating absolute pointer-events-none tooltip above bar with zero flow shift", () => {
    const segments = [
      { id: "monthly", label: "月付 (5)", value: 42000, displayValue: "¥420.00/月", color: "var(--chart-1)" },
      { id: "yearly", label: "年付 (2)", value: 18000, displayValue: "¥180.00/月", color: "var(--chart-2)" },
      { id: "quarterly", label: "季付 (1)", value: 5000, displayValue: "¥50.00/月", color: "var(--chart-3)" },
    ];

    const idleHtml = renderToStaticMarkup(
      <SvgStackedRatioBar segments={segments} ariaLabel="周期支出结构" onSelectSegment={() => {}} />,
    );
    expect(idleHtml.includes('data-testid="stacked-ratio-bar-tooltip"')).toBe(false);

    const hoveredHtml = renderToStaticMarkup(
      <SvgStackedRatioBar
        segments={segments}
        ariaLabel="周期支出结构"
        initialHoveredId="monthly"
        onSelectSegment={() => {}}
      />,
    );
    assertSafeSvgMarkup(hoveredHtml);
    expect(hoveredHtml.includes('data-testid="stacked-ratio-bar-tooltip"')).toBe(true);
    expect(hoveredHtml.includes("pointer-events-none")).toBe(true);
    expect(hoveredHtml.includes("absolute")).toBe(true);
    expect(hoveredHtml.includes("bottom-full")).toBe(true);
    expect(hoveredHtml.includes("mb-2")).toBe(true);
    expect(hoveredHtml.includes("z-30")).toBe(true);
    expect(hoveredHtml.includes("¥420.00/月")).toBe(true);

    // Confirm nothing is inserted in-flow between </svg> and the legend container
    const afterSvgIdle = idleHtml.slice(idleHtml.indexOf("</svg>"));
    const afterSvgHovered = hoveredHtml.slice(hoveredHtml.indexOf("</svg>"));
    expect(afterSvgHovered).toBe(afterSvgIdle);

    // Unknown segment id renders no tooltip
    const invalidHoverHtml = renderToStaticMarkup(
      <SvgStackedRatioBar segments={segments} ariaLabel="周期支出结构" initialHoveredId="unknown" />,
    );
    expect(invalidHoverHtml.includes('data-testid="stacked-ratio-bar-tooltip"')).toBe(false);
  });

  test("SvgSparkline and SvgPaceCurve float tooltips cleanly without shifting flow layout", () => {
    const sparkHtml = renderToStaticMarkup(
      <SvgSparkline
        values={[100, 240, 180]}
        labels={["1月", "2月", "3月"]}
        initialHoverIndex={1}
        formatValue={(v) => `¥${v}`}
      />,
    );
    assertSafeSvgMarkup(sparkHtml);
    expect(sparkHtml.includes('data-testid="svg-sparkline-tooltip"')).toBe(true);
    expect(sparkHtml.includes("absolute")).toBe(true);
    expect(sparkHtml.includes("bottom-full")).toBe(true);
    expect(sparkHtml.includes("pointer-events-none")).toBe(true);
    expect(sparkHtml.includes("¥240")).toBe(true);

    // Decorative sparkline must never render tooltip
    const decorativeSparkHtml = renderToStaticMarkup(
      <SvgSparkline values={[100, 240]} initialHoverIndex={1} decorative />,
    );
    expect(decorativeSparkHtml.includes('data-testid="svg-sparkline-tooltip"')).toBe(false);

    const paceIdleHtml = renderToStaticMarkup(
      <SvgPaceCurve
        targetMinor={1200000}
        savedMinor={200000}
        requiredMonthlyMinor={100000}
        simulatedMonthlyMinor={120000}
        monthsRemaining={10}
      />,
    );
    const paceHoveredHtml = renderToStaticMarkup(
      <SvgPaceCurve
        targetMinor={1200000}
        savedMinor={200000}
        requiredMonthlyMinor={100000}
        simulatedMonthlyMinor={120000}
        monthsRemaining={10}
        initialHoverStep={5}
      />,
    );
    assertSafeSvgMarkup(paceHoveredHtml);
    expect(paceHoveredHtml.includes('data-testid="svg-pace-curve-tooltip"')).toBe(true);
    expect(paceHoveredHtml.includes("pointer-events-none")).toBe(true);
    expect(paceHoveredHtml.includes("absolute")).toBe(true);
    // Bottom legend stays identical when hovered (zero layout shift)
    expect(paceHoveredHtml.slice(paceHoveredHtml.indexOf("</svg>"))).toBe(
      paceIdleHtml.slice(paceIdleHtml.indexOf("</svg>")),
    );
  });

  test("NetWorthChart renders hovered breakdown inside pointer-events-none floating overlay without shifting SVG", () => {
    const points = [
      {
        d: "2026-01",
        nw_minor: 50000000,
        assets_minor: 60000000,
        liabilities_minor: 10000000,
        cash_minor: 15000000,
        fixed_minor: 15000000,
        equity_minor: 20000000,
        locked_minor: 5000000,
        self_use_minor: 5000000,
        flags: [],
      },
      {
        d: "2026-02",
        nw_minor: 54000000,
        assets_minor: 63000000,
        liabilities_minor: 9000000,
        cash_minor: 16000000,
        fixed_minor: 16000000,
        equity_minor: 21000000,
        locked_minor: 5000000,
        self_use_minor: 5000000,
        flags: [],
      },
      {
        d: "2026-03",
        nw_minor: 56000000,
        assets_minor: 64500000,
        liabilities_minor: 8500000,
        cash_minor: 17000000,
        fixed_minor: 16500000,
        equity_minor: 21000000,
        locked_minor: 5000000,
        self_use_minor: 5000000,
        flags: [],
      },
      {
        d: "2026-04",
        nw_minor: 58000000,
        assets_minor: 66000000,
        liabilities_minor: 8000000,
        cash_minor: 18000000,
        fixed_minor: 17000000,
        equity_minor: 21000000,
        locked_minor: 5000000,
        self_use_minor: 5000000,
        flags: [],
      },
    ];

    const idleHtml = renderWithTheme(<NetWorthChart points={points} />);
    expect(idleHtml.includes('data-testid="networth-floating-tooltip"')).toBe(false);

    const hoveredHtml = renderWithTheme(<NetWorthChart points={points} initialHoveredIndex={1} />);
    assertSafeSvgMarkup(hoveredHtml);
    expect(hoveredHtml.includes('data-testid="networth-floating-tooltip"')).toBe(true);
    expect(hoveredHtml.includes("pointer-events-none")).toBe(true);
    expect(hoveredHtml.includes("absolute")).toBe(true);
    expect(hoveredHtml.includes("z-30")).toBe(true);
    expect(hoveredHtml.includes("2026-02")).toBe(true);
    expect(hoveredHtml.includes("现金类")).toBe(true);
    expect(hoveredHtml.includes("负债")).toBe(true);
    // Floating tooltip must live inside a relative wrapper alongside the SVG (never in-flow above it)
    const relPlotIdx = hoveredHtml.indexOf('<div class="relative"><div role="status" aria-live="polite" data-testid="networth-floating-tooltip"');
    expect(relPlotIdx >= 0).toBe(true);
  });
});

describe("Cross-module extreme & empty boundary probes", () => {
  test("GoalsPage mounts timeline tab cleanly even while goals are loading", () => {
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
          <GoalsPage />
        </WorkspaceProvider>,
      );

      expect(html.includes('data-testid="goals-tab-timeline"')).toBe(true);
      expect(html.includes('aria-selected="true"')).toBe(true);
      expect(html.includes('data-testid="goals-panel-timeline"')).toBe(true);
      expect(html.includes('data-planning-timeline="true"')).toBe(true);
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

  test("ChartSparseSummary renders flat hairline rows with zero curved border-l accent stripes", () => {
    const html = renderToStaticMarkup(
      <ChartSparseSummary
        ariaLabel="稀疏订阅摘要"
        items={[
          {
            key: "sub_1",
            title: "Cloudflare",
            label: "周期未知 · 1 笔扣费",
            valueText: "金额不定",
            payload: {
              chartId: "lifecycle-gantt",
              title: "Cloudflare",
              time: "2026-12",
              value: "—",
              source: "账本",
              status: "unavailable",
              statusLabel: "周期未知",
              raw: { id: "sub_1" },
            },
          },
        ]}
        onSelect={() => {}}
      />,
    );
    expect(html.includes("divide-y")).toBe(true);
    expect(html.includes("border-l-2")).toBe(false);
    expect(html.includes("border-l-4")).toBe(false);
    expect(html.includes("Cloudflare")).toBe(true);
    expect(html.includes("<figcaption")).toBe(false);
  });

  test("LifecycleGantt & ForecastBars omit developer threshold excuses and gate chart legend", () => {
    const unknownSub = makeSub({
      subscription_id: "sub_unknown",
      merchant_name: "某云服务",
      billing_period: "unknown",
      price_minor: null,
      next_renewal_at: null,
      next_amount_minor: null,
      charges: [],
      forecasts: [],
    });
    const sparseGantt = renderWithTheme(
      <LifecycleGantt
        subs={[unknownSub]}
        from="2026-07-01"
        to="2027-02-28"
        asOf="2026-12-18"
        selected={null}
        onSelect={() => {}}
        chargeLabel="实际扣费"
      />,
    );
    expect(sparseGantt.includes("少于 3 个")).toBe(false);
    expect(sparseGantt.includes("收紧为紧凑摘要视图")).toBe(false);
    expect(sparseGantt.includes("border-l-2")).toBe(false);
    expect(sparseGantt.includes("某云服务")).toBe(true);
    expect(sparseGantt.includes("暂无已确认周期的订阅")).toBe(true);

    const makeDay = (date: string, overrides: Partial<ForecastDay> = {}): ForecastDay => ({
      date,
      prev_date: date,
      renewal: 0,
      trial_convert: 0,
      after_cancel: 0,
      manual: 0,
      variable: [],
      prev_actual: 0,
      items: [],
      prev_items: [],
      ...overrides,
    });

    const emptyDaysWithPrev = [
      makeDay("2026-12-19", {
        prev_actual: 12800,
        prev_items: [{ name: "云服务", amount_minor: 12800 }],
      }),
    ];
    expect(hasForecastBarChart(emptyDaysWithPrev)).toBe(false);
    const emptyForecastHtml = renderWithTheme(<ForecastBars days={emptyDaysWithPrev} />);
    expect(emptyForecastHtml.includes("未来 30 天暂无预计扣费")).toBe(true);
    expect(emptyForecastHtml.includes("往期 30 天实付")).toBe(true);
    expect(emptyForecastHtml.includes("少于 3 个点")).toBe(false);
    expect(emptyForecastHtml.includes("暂不绘制 30 天柱图")).toBe(false);
    expect(emptyForecastHtml.includes("aggregation §11")).toBe(false);

    const twoDays = [
      makeDay("2026-12-20", {
        renewal: 6800,
        items: [
          { name: "服务A", kind: "renewal", amount_minor: 1000, price_up: false },
          { name: "服务B", kind: "renewal", amount_minor: 1000, price_up: false },
          { name: "服务C", kind: "renewal", amount_minor: 1000, price_up: false },
          { name: "服务D", kind: "renewal", amount_minor: 3800, price_up: false },
        ],
      }),
      makeDay("2026-12-25", {
        renewal: 2800,
        items: [{ name: "服务E", kind: "renewal", amount_minor: 2800, price_up: false }],
      }),
    ];
    expect(hasForecastBarChart(twoDays)).toBe(false);
    const sparseForecastHtml = renderWithTheme(<ForecastBars days={twoDays} />);
    expect(sparseForecastHtml.includes("等 4 项")).toBe(true);
    expect(sparseForecastHtml.includes("暂不绘制 30 天柱图")).toBe(false);
    expect(sparseForecastHtml.includes("border-l-2")).toBe(false);

    const threeDays = [
      ...twoDays,
      makeDay("2026-12-28", {
        renewal: 1900,
        items: [{ name: "服务F", kind: "renewal", amount_minor: 1900, price_up: false }],
      }),
    ];
    expect(hasForecastBarChart(threeDays)).toBe(true);
    const fullForecastHtml = renderWithTheme(<ForecastBars days={threeDays} />);
    assertSafeSvgMarkup(fullForecastHtml);
    expect(fullForecastHtml.includes("<svg")).toBe(true);
  });

  test("Subs & chart sources satisfy de-AI copy and border restraint contracts", () => {
    const subsSrc = readFileSync(fileURLToPath(new URL("../../../pages/Subs.tsx", import.meta.url)), "utf8");
    const sharedSrc = readFileSync(fileURLToPath(new URL("./shared.tsx", import.meta.url)), "utf8");
    const ganttSrc = readFileSync(fileURLToPath(new URL("./LifecycleGantt.tsx", import.meta.url)), "utf8");
    const forecastSrc = readFileSync(fileURLToPath(new URL("./ForecastBars.tsx", import.meta.url)), "utf8");

    for (const src of [subsSrc, sharedSrc, ganttSrc, forecastSrc]) {
      expect(/border-l-[24]\b/.test(src)).toBe(false);
    }
    expect(subsSrc.includes("点击周期色段或状态标签")).toBe(false);
    expect(subsSrc.includes("开始日取第一笔扣费")).toBe(false);
    expect(subsSrc.includes("套餐未知（不猜）")).toBe(false);
    expect(subsSrc.includes('.join("、")')).toBe(false);
    expect(subsSrc.includes('.join("；")')).toBe(false);
    expect(ganttSrc.includes("收紧为紧凑摘要视图")).toBe(false);
    expect(forecastSrc.includes("暂不绘制 30 天柱图")).toBe(false);
    expect(forecastSrc.includes("aggregation §11")).toBe(false);
    expect(forecastSrc.includes('.join("、")')).toBe(false);
  });
});
