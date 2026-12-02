import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PageAnchorProvider } from "@/lib/page-anchors";
import { ThemeProvider } from "@/lib/theme";
import type { EnvelopeShockResult } from "@/mygo";
import {
  SHOCK_PAGE_ANCHORS,
  ShockRunwayView,
  buildShockPageAnchors,
  dedupeCoverageSources,
  isRealShockScope,
  isShockPopulatedState,
  type ShockRunwayViewProps,
} from "./ShockRunway";

function renderShock(props: ShockRunwayViewProps): string {
  const g = globalThis as Record<string, unknown>;
  const hadWindow = "window" in g;
  const hadDocument = "document" in g;
  const hadGetComputedStyle = "getComputedStyle" in g;
  const prevWindow = g.window;
  const prevDocument = g.document;
  const prevGetComputedStyle = g.getComputedStyle;

  g.window = {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  g.document = {
    documentElement: { dataset: {} },
  };
  g.getComputedStyle = () => ({
    getPropertyValue: () => "",
  });

  try {
    return renderToStaticMarkup(
      <ThemeProvider>
        <PageAnchorProvider>
          <ShockRunwayView {...props} />
        </PageAnchorProvider>
      </ThemeProvider>,
    );
  } finally {
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
    if (hadDocument) g.document = prevDocument;
    else delete g.document;
    if (hadGetComputedStyle) g.getComputedStyle = prevGetComputedStyle;
    else delete g.getComputedStyle;
  }
}

function makeRealPopulatedEnvelope(overrides?: Partial<EnvelopeShockResult>): EnvelopeShockResult {
  const warnings = [
    "部分真实数据源未声明完整起止覆盖日期，已按有记录月份估算分类月均支出",
    "当前未识别到居住、月供或必要订阅等刚性月支出，收入中断期将按 ¥0 刚性支出测算。",
  ];
  return {
    request_id: "req_real_shock_ok",
    state: "partial",
    as_of: "2026-12-01T10:00:00+08:00",
    timezone: "Asia/Shanghai",
    data_scope: "plan; dataset=real; currency=CNY",
    formula: "plan-shock-v1",
    refs: ["src_bank_01", "src_balance_01"],
    warnings,
    error: null,
    coverage: {
      covered_days: 150,
      missing_ranges: [{ from: "2026-06-01", to: "2026-06-30", reason: "source_lag" }],
      sources: [
        {
          source_id: "src_bank_01",
          name: "招商银行储蓄卡",
          status: "active",
          coverage_start: "2026-07-01",
          coverage_end: "2026-11-30",
          last_success_at: "2026-12-01T09:00:00+08:00",
        },
        {
          source_id: "src_balance_01",
          name: "真实资产负债表",
          status: "active",
          coverage_start: null,
          coverage_end: null,
          last_success_at: "2026-12-01T09:00:00+08:00",
        },
      ],
    },
    data: {
      state: "partial",
      runway_months: 8.5,
      depletion_date: "2027-08-16",
      monthly_gap_minor: 1200000,
      liquid_minor: 10200000,
      rigid_monthly_minor: 650000,
      cuttable_list: [
        {
          category: "cat_subscription",
          label: "非刚性订阅",
          monthly_minor: 45000,
          runway_extension_months: 0.4,
          prevents_depletion: false,
          selected: false,
        },
      ],
      deferrable_goals: ["京都秋叶旅行"],
      coverage: {
        covered_days: 150,
        missing_ranges: [{ from: "2026-06-01", to: "2026-06-30", reason: "source_lag" }],
        sources: [
          {
            source_id: "src_bank_01",
            name: "招商银行储蓄卡",
            status: "active",
            coverage_start: "2026-07-01",
            coverage_end: "2026-11-30",
            last_success_at: "2026-12-01T09:00:00+08:00",
          },
          {
            source_id: "src_balance_01",
            name: "真实资产负债表",
            status: "active",
            coverage_start: null,
            coverage_end: null,
            last_success_at: "2026-12-01T09:00:00+08:00",
          },
        ],
      },
      assumptions: [
        "真实账本快照截至 2026-12-01：可动用流动资产来自资产负债表；月收入采用「手动月收入基线」，月支出采用「近 6 个月净支出」。",
        "未假设投资收益、税费、续借、赔付或变现折价；仅以当前流动资产与月收支结构试算。",
      ],
      warnings,
    },
    ...overrides,
  };
}

function makeRealEmptyEnvelope(): EnvelopeShockResult {
  const cause = "当前真实账本暂无可动用流动资产或收支基线，无法计算压力测试 Runway；请先录入现金/活期账户或在「目标」设置手动月收支基线。";
  return {
    request_id: "req_real_shock_empty",
    state: "empty",
    as_of: "2026-12-01T10:00:00+08:00",
    timezone: "Asia/Shanghai",
    data_scope: "plan; dataset=real; currency=CNY",
    formula: "plan-shock-v1",
    refs: [],
    warnings: [cause],
    error: null,
    coverage: { covered_days: 0, missing_ranges: [], sources: [] },
    data: {
      state: "empty",
      runway_months: null,
      depletion_date: null,
      monthly_gap_minor: 0,
      liquid_minor: 0,
      rigid_monthly_minor: 0,
      cuttable_list: [],
      deferrable_goals: [],
      coverage: { covered_days: 0, missing_ranges: [], sources: [] },
      assumptions: ["当前真实账本未发现可用的流动资产、月供或收支记录。"],
      warnings: [cause],
      unavailable_cause: cause,
    },
  };
}

describe("ShockRunway helpers", () => {
  test("buildShockPageAnchors registers expected semantic anchors only when content is populated", () => {
    expect(buildShockPageAnchors(false)).toEqual([]);
    const anchors = buildShockPageAnchors(true);
    expect(anchors).toEqual(SHOCK_PAGE_ANCHORS);
    expect(anchors.map((a) => [a.id, a.label])).toEqual([
      ["shock-kpi", "概览 KPI"],
      ["shock-controls", "压力滑杆与预设"],
      ["shock-trajectory", "资金消耗曲线"],
      ["shock-levers", "可削减与目标顺延"],
      ["shock-evidence", "数据源与口径"],
    ]);
  });

  test("isRealShockScope prioritizes explicit data_scope and falls back to workspaceDataset", () => {
    expect(isRealShockScope({ data_scope: "plan; dataset=real; currency=CNY" }, "demo")).toBe(true);
    expect(isRealShockScope({ data_scope: "plan; dataset=demo; currency=CNY" }, "real")).toBe(false);
    expect(isRealShockScope(null, "real")).toBe(true);
    expect(isRealShockScope(null, "demo")).toBe(false);
  });

  test("isShockPopulatedState treats complete/partial/ok with data as populated and empty/error/null as not populated", () => {
    expect(isShockPopulatedState(makeRealPopulatedEnvelope({ state: "complete" }))).toBe(true);
    expect(isShockPopulatedState(makeRealPopulatedEnvelope({ state: "partial" }))).toBe(true);
    expect(isShockPopulatedState(makeRealPopulatedEnvelope({ state: "ok" }))).toBe(true);
    expect(isShockPopulatedState(makeRealEmptyEnvelope())).toBe(false);
    expect(isShockPopulatedState(null)).toBe(false);
  });

  test("dedupeCoverageSources collapses repeated display names cleanly into ×N labels", () => {
    const grouped = dedupeCoverageSources([
      { source_id: "src_1", name: "手工记账" },
      { source_id: "src_2", name: "手工记账" },
      { source_id: "src_3", name: "招商银行储蓄卡" },
      { source_id: "src_4", name: "手工记账" },
      { source_id: "src_5", name: "手工记账" },
      { source_id: "src_6", name: "手工记账" },
    ]);
    expect(grouped).toEqual([
      { key: "src_1", name: "手工记账", count: 5, label: "手工记账 ×5" },
      { key: "src_3", name: "招商银行储蓄卡", count: 1, label: "招商银行储蓄卡" },
    ]);
  });
});

describe("ShockRunwayView rendering", () => {
  test("populated real-mode payload renders clean real-ledger banner, deduplicated sources, warnings, KPI, and zero jargon", () => {
    const env = makeRealPopulatedEnvelope();
    env.data!.coverage.sources = [
      { source_id: "src_m1", name: "手工记账", status: "active", coverage_start: null, coverage_end: null, last_success_at: null },
      { source_id: "src_m2", name: "手工记账", status: "active", coverage_start: null, coverage_end: null, last_success_at: null },
      { source_id: "src_m3", name: "手工记账", status: "active", coverage_start: null, coverage_end: null, last_success_at: null },
      { source_id: "src_m4", name: "手工记账", status: "active", coverage_start: null, coverage_end: null, last_success_at: null },
      { source_id: "src_m5", name: "手工记账", status: "active", coverage_start: null, coverage_end: null, last_success_at: null },
      { source_id: "src_bank_01", name: "招商银行储蓄卡", status: "active", coverage_start: "2026-07-01", coverage_end: "2026-11-30", last_success_at: "2026-12-01T09:00:00+08:00" },
      { source_id: "src_balance_01", name: "真实资产负债表", status: "active", coverage_start: null, coverage_end: null, last_success_at: "2026-12-01T09:00:00+08:00" },
    ];
    const html = renderShock({
      env,
      loading: false,
      err: null,
      workspaceDataset: "real",
      incomeStopMonths: 6,
      oneOffYuan: 0,
      fixedCostPct: 0,
      cutCategories: [],
    });

    for (const anchor of SHOCK_PAGE_ANCHORS) {
      expect(html.includes(`id="${anchor.id}"`)).toBe(true);
    }
    expect(html.includes("scroll-mt-24")).toBe(true);

    expect(html.includes('data-testid="shock-real-banner"')).toBe(true);
    expect(html.includes("实时账本测算")).toBe(true);
    expect(html.includes("基于当前账本实时推演，不会修改任何记录")).toBe(true);
    // Zero engineering jargon on the main card
    expect(html.includes("SQLite")).toBe(false);
    expect(html.includes("只读持久化")).toBe(false);
    expect(html.includes("只读不持久化")).toBe(false);
    expect(html.includes("plan-shock-v1")).toBe(false);
    // Duplicate source names collapse into a single ×5 chip
    expect(html.includes("手工记账 ×5")).toBe(true);
    expect((html.match(/手工记账/g) ?? []).length).toBe(1);
    expect(html.includes("真实账户流动资产 · 负债月供 · 收支基线 / 近 6 个月净支出")).toBe(true);
    expect(html.includes("招商银行储蓄卡")).toBe(true);
    expect(html.includes("真实资产负债表")).toBe(true);
    expect(html.includes('data-testid="shock-real-warnings"')).toBe(true);
    expect(html.includes("部分真实数据源未声明完整起止覆盖日期，已按有记录月份估算分类月均支出")).toBe(true);
    expect(html.includes("当前未识别到居住、月供或必要订阅等刚性月支出")).toBe(true);
    expect(html.includes('data-testid="shock-evidence-warnings"')).toBe(true);

    expect(html.includes("8.5")).toBe(true);
    expect(html.includes("2027-08-16")).toBe(true);
    expect(html.includes("京都秋叶旅行")).toBe(true);
    expect(html.includes('data-testid="shock-empty-state"')).toBe(false);
    expect(html.includes("切换到演示数据试算")).toBe(false);
  });

  test("real-mode empty state renders honest onboarding CTAs (/balance, /goals) without forcing demo fallback", () => {
    const html = renderShock({
      env: makeRealEmptyEnvelope(),
      loading: false,
      err: null,
      workspaceDataset: "real",
      incomeStopMonths: 0,
      oneOffYuan: 0,
      fixedCostPct: 0,
      cutCategories: [],
    });

    expect(html.includes('data-testid="shock-empty-state"')).toBe(true);
    expect(html.includes("真实账本暂无足够压力测试数据")).toBe(true);
    expect(html.includes("当前真实账本暂无可动用流动资产或收支基线")).toBe(true);

    expect(html.includes('data-testid="shock-empty-balance-btn"')).toBe(true);
    expect(html.includes("前往资产负债录入账户")).toBe(true);
    expect(html.includes('data-testid="shock-empty-goals-btn"')).toBe(true);
    expect(html.includes("去设置月度收支基线")).toBe(true);
    expect(html.includes('data-testid="shock-empty-evidence-btn"')).toBe(true);
    expect(html.includes("查看缺失原因与口径")).toBe(true);
    expect(html.includes('data-testid="shock-empty-demo-btn"')).toBe(true);
    expect(html.includes("切换演示数据预览")).toBe(true);

    expect(html.includes("切换到演示数据试算")).toBe(false);
    expect(html.includes('data-testid="shock-kpi-strip"')).toBe(false);
    expect(html.includes('id="shock-kpi"')).toBe(false);
    expect(html.includes('data-testid="shock-real-banner"')).toBe(false);
  });

  test("demo-mode populated payload omits real-mode SQLite banner while keeping section anchors", () => {
    const demoEnv = makeRealPopulatedEnvelope({
      data_scope: "plan; dataset=demo; currency=CNY",
      state: "partial",
    });
    const html = renderShock({
      env: demoEnv,
      loading: false,
      err: null,
      workspaceDataset: "demo",
      incomeStopMonths: 0,
      oneOffYuan: 0,
      fixedCostPct: 0,
      cutCategories: [],
    });

    expect(html.includes('data-testid="shock-real-banner"')).toBe(false);
    expect(html.includes("演示快照口径")).toBe(true);
    for (const anchor of SHOCK_PAGE_ANCHORS) {
      expect(html.includes(`id="${anchor.id}"`)).toBe(true);
    }
  });
});
