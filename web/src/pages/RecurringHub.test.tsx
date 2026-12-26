import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { Landmark, PieChart, ShieldCheck, TrendingUp } from "@/lib/ink-icons";
import type { CoordinateResult, EnvelopeCoordinateResult } from "@/mygo";
import { buildLoanScheduleRequest } from "./RecurringHub";
import { CadenceBreakdown, cadenceShares } from "./Subs";
import { resolveCoordinateEnvelopeState } from "./Goals";
import { resolveHoldingIconMeta } from "./Investments";

describe("monthly cadence distribution", () => {
  const buckets = [
    { id: "monthly", label: "月付", color: "var(--chart-1)", monthlyMinor: 49900, count: 7 },
    { id: "quarterly", label: "季付", color: "var(--chart-2)", monthlyMinor: 11600, count: 1 },
    { id: "yearly", label: "年付", color: "var(--chart-3)", monthlyMinor: 1150, count: 1 },
  ] as const;

  test("allocates exactly 100 points while retaining unrounded widths and matching accessible labels", () => {
    const shares = cadenceShares(buckets);
    expect(shares.map((item) => item.percent)).toEqual([80, 18, 2]);
    expect(shares.map((item) => item.width)).toEqual(buckets.map((item) => item.monthlyMinor / 62650 * 100));
    const html = renderToStaticMarkup(
      <CadenceBreakdown buckets={buckets} selected="quarterly" onSelect={() => {}} />,
    );
    expect(html.match(/>\d+%<\/span>/g)).toEqual([">80%</span>", ">18%</span>", ">2%</span>"]);
    expect(html.includes('aria-label="按季付筛选下方订阅清单，1 项，¥116.00/月，占比 18%" aria-pressed="true"')).toBe(true);
    expect(html.includes(`width="${11600 / 62650 * 100}"`)).toBe(true);
    expect(html.includes("19%")).toBe(false);
  });

  test("uses stable ties, handles both directions of rounding, and skips empty or invalid amounts", () => {
    const shares = (...values: number[]) => cadenceShares(
      values.map((monthlyMinor, i) => ({ ...buckets[i]!, monthlyMinor })),
    ).map((item) => item.percent);
    expect(shares(1, 1, 1)).toEqual([34, 33, 33]);
    expect(shares(1, 1, 4)).toEqual([17, 17, 66]);
    expect(shares(0, 0, 0)).toEqual([]);
    expect(shares(NaN, 20, -1)).toEqual([100]);
    expect(shares(1, Number.MAX_SAFE_INTEGER, 1)).toEqual([0, 100, 0]);
    expect(shares(1, 1, 6)).toEqual([13, 12, 75]);
  });
});

describe("v2.2.1 Craft FE Core: Loans guard, Goals empty-state & Investments icons", () => {
  test("buildLoanScheduleRequest omits prepayment_mode and prepayment_month when prepayment_minor is 0", () => {
    const base = buildLoanScheduleRequest({
      liabilityId: "custom",
      method: "equal_installment",
      principalMinor: 100000000,
      annualRateBps: 345,
      totalMonths: 360,
      startDate: "2026-11-30",
      prepayMinor: 0,
      prepayMonth: 24,
      prepayMode: "shorten_term",
    });
    expect(base.liability_id).toBe(undefined);
    expect("prepayment_minor" in base).toBe(false);
    expect("prepayment_month" in base).toBe(false);
    expect("prepayment_mode" in base).toBe(false);
    expect(base.principal_minor).toBe(100000000);
    expect(base.annual_rate_bps).toBe(345);
    expect(base.total_months).toBe(360);

    const withPrepay = buildLoanScheduleRequest({
      liabilityId: "liab_mortgage_1",
      method: "equal_principal",
      principalMinor: 100000000,
      annualRateBps: 345,
      totalMonths: 360,
      startDate: "2026-11-30",
      prepayMinor: 20000000,
      prepayMonth: 24,
      prepayMode: "reduce_payment",
    });
    expect(withPrepay.liability_id).toBe("liab_mortgage_1");
    expect(withPrepay.prepayment_minor).toBe(20000000);
    expect(withPrepay.prepayment_month).toBe(24);
    expect(withPrepay.prepayment_mode).toBe("reduce_payment");
  });

  test("resolveCoordinateEnvelopeState handles state:empty cleanly without infinite skeleton", () => {
    const emptyEnvelope: EnvelopeCoordinateResult = {
      request_id: "req_1",
      state: "empty",
      data: null,
      as_of: "2026-11-30",
      timezone: "Asia/Shanghai",
      data_scope: "demo",
      coverage: { covered_days: 0, missing_ranges: [], sources: [] },
      formula: "coordinate-v1",
      refs: [],
      warnings: ["缺少收入或支出数据"],
      error: null,
    };
    const resEmpty = resolveCoordinateEnvelopeState(emptyEnvelope);
    expect(resEmpty.status).toBe("empty");
    if (resEmpty.status === "empty") {
      expect(resEmpty.reason.includes("缺少收入或支出数据")).toBe(true);
    }

    const emptyNull = resolveCoordinateEnvelopeState(null);
    expect(emptyNull.status).toBe("empty");

    const errorEnvelope: EnvelopeCoordinateResult = {
      ...emptyEnvelope,
      state: "error",
      error: { code: "YUNSHU_INTERNAL", message: "calc failed", retryable: false },
    };
    expect(resolveCoordinateEnvelopeState(errorEnvelope).status).toBe("error");

    const readyData: CoordinateResult = {
      state: "ok",
      allocation: [],
      conflicts: [],
      loan_impact: {
        total_payment_minor: 0,
        total_interest_minor: 0,
        dti: null,
        emergency_months: null,
        loans: [],
      },
      feasibility: { tier: "easy", reasons: ["资金充足"] },
      assumptions: [],
      coverage: { covered_days: 30, missing_ranges: [], sources: [] },
      as_of: "2026-11-30",
    };
    const resReady = resolveCoordinateEnvelopeState({
      ...emptyEnvelope,
      state: "ok",
      data: readyData,
      warnings: [],
    });
    expect(resReady.status).toBe("ready");
    if (resReady.status === "ready") {
      expect(resReady.data.feasibility.tier).toBe("easy");
    }
  });

  test("resolveHoldingIconMeta maps each holding class to a distinct ink drawing", () => {
    const deposit = resolveHoldingIconMeta({ asset_class: "fixed_income", name: "定期存款 · 1 年" });
    const shortBond = resolveHoldingIconMeta({ asset_class: "fixed_income", name: "短债基金 · 房" });
    const equity = resolveHoldingIconMeta({ asset_class: "equity", name: "宽基指数基金" });
    const mixed = resolveHoldingIconMeta({ asset_class: "mixed", name: "稳健混合配置基金" });

    expect(deposit.icon).toBe(Landmark);
    expect(shortBond.icon).toBe(ShieldCheck);
    expect(equity.icon).toBe(TrendingUp);
    expect(mixed.icon).toBe(PieChart);

    const uniqueIcons = new Set([deposit.icon, shortBond.icon, equity.icon, mixed.icon]);
    expect(uniqueIcons.size).toBe(4);
  });

  test("all v2.2.1 core polish files uphold strict static contracts and eliminate regressions", () => {
    const bareToken = ["outline", "none"].join("-");
    const ownedTsx = [
      "../components/yunshu/ChartDetailSheet.tsx",
      "../components/yunshu/entry/EntryDetailDrawer.tsx",
      "../components/yunshu/evidence/EvidencePasteDropzone.tsx",
      "../components/yunshu/evidence/EvidenceGallery.tsx",
      "../components/yunshu/subscription/DateRulerScrubber.tsx",
      "../components/yunshu/subscription/SubscriptionTicketHero.tsx",
      "../components/yunshu/charts/BalanceCharts.tsx",
      "./RecurringHub.tsx",
      "./Goals.tsx",
      "./Investments.tsx",
      "./AssetsLiabilities.tsx",
    ];
    for (const rel of ownedTsx) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
      const bareLines = src
        .split(/\r?\n/)
        .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
      expect(bareLines).toEqual([]);
    }

    const sheetSrc = readFileSync(
      fileURLToPath(new URL("../components/yunshu/ChartDetailSheet.tsx", import.meta.url)),
      "utf8",
    );
    expect(sheetSrc.includes("onOpenAutoFocus")).toBe(true);

    const drawerSrc = readFileSync(
      fileURLToPath(new URL("../components/yunshu/entry/EntryDetailDrawer.tsx", import.meta.url)),
      "utf8",
    );
    expect(drawerSrc.includes('className="flex flex-col gap-3.5 pb-6"')).toBe(true);

    const goalsSrc = readFileSync(fileURLToPath(new URL("./Goals.tsx", import.meta.url)), "utf8");
    expect(goalsSrc.includes('data-testid="goals-create-btn"')).toBe(false);
    expect(goalsSrc.includes('data-testid="coordinate-empty-state"')).toBe(true);

    const invSrc = readFileSync(fileURLToPath(new URL("./Investments.tsx", import.meta.url)), "utf8");
    expect(invSrc.includes('data-testid="investments-create-instrument-btn"')).toBe(false);
    expect(invSrc.includes("Building2")).toBe(false);

    const assetsSrc = readFileSync(
      fileURLToPath(new URL("./AssetsLiabilities.tsx", import.meta.url)),
      "utf8",
    );
    expect(assetsSrc.includes("num whitespace-nowrap")).toBe(true);

    const balanceChartsSrc = readFileSync(
      fileURLToPath(new URL("../components/yunshu/charts/BalanceCharts.tsx", import.meta.url)),
      "utf8",
    );
    expect(balanceChartsSrc.includes("活期 · 货基")).toBe(true);
    expect(balanceChartsSrc.includes("活期、货币基金")).toBe(false);
  });
});
