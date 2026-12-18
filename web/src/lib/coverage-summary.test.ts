import { expect, test } from "bun:test";
import type { Coverage, CoverageSource, DailyPoint } from "@/mygo";
import { groupCoverageSources, isManualSource, splitGaps, summarizeCoverage } from "./coverage-summary";

const manualDay = (date: string, withType = true): CoverageSource => ({
  source_id: `src_manual_${date}`,
  name: "手工记账",
  ...(withType ? { source_type: "manual" } : {}),
  status: "active",
  coverage_start: date,
  coverage_end: date,
  last_success_at: `${date}T10:00:00+08:00`,
});

function decDaily(asOf: string, uncovered: readonly string[]): Pick<DailyPoint, "business_date" | "state">[] {
  const out: Pick<DailyPoint, "business_date" | "state">[] = [];
  for (let d = 1; d <= 31; d++) {
    const date = `2025-12-${String(d).padStart(2, "0")}`;
    out.push({
      business_date: date,
      state: date > asOf ? "future" : uncovered.includes(date) ? "unavailable" : d % 3 === 0 ? "no_record" : "observed",
    });
  }
  return out;
}

// 截图场景：20 天手工记账（每天一个 src_manual_<日期> 来源）+ 同比不可比时并入的上月同期缺口 11-01–11-17
const days: string[] = [];
for (let i = 0; i < 20; i++) days.push(new Date(Date.UTC(2025, 10, 27 + i)).toISOString().slice(0, 10));
const screenshotCoverage: Coverage = {
  covered_days: 16,
  missing_ranges: [
    { from: "2025-11-01", to: "2025-11-17", reason: "source_lag" },
    { from: "2025-12-17", to: "2025-12-17", reason: "source_lag" },
  ],
  sources: days.map((d) => manualDay(d)),
};

test("20 per-day manual sources collapse into one logical source that is never 'lagging'", () => {
  const groups = groupCoverageSources(screenshotCoverage.sources, "2025-12-17");
  expect(groups.length).toBe(1);
  expect(groups[0]).toEqual({ key: "manual", name: "手工记账", kind: "manual", until: "2025-12-16", lagging: false, lagDays: 0, manualDays: 20, rawCount: 20 });
  // 旧 payload 没有 source_type 时按 src_manual_ 前缀识别
  expect(isManualSource(manualDay("2025-12-01", false))).toBe(true);
  expect(groupCoverageSources(days.map((d) => manualDay(d, false)), "2025-12-17").length).toBe(1);
});

test("screenshot scenario: comparison-period gap is separated from this month, ratio comes from daily states", () => {
  const s = summarizeCoverage({ coverage: screenshotCoverage, asOf: "2025-12-17T09:00:00+08:00", daily: decDaily("2025-12-17", ["2025-12-17"]) });
  expect(s.monthStart).toBe("2025-12-01");
  expect(s.month).toEqual({ covered: 16, elapsed: 17, gaps: 1, ratio: 16 / 17 });
  expect(s.comparisonGaps).toEqual([{ from: "2025-11-01", to: "2025-11-17", days: 17 }]);
  expect(s.currentGaps).toEqual([{ from: "2025-12-17", to: "2025-12-17", days: 1 }]);
  expect(s.lagging).toEqual([]);
  expect(s.tone).toBe("warning");
  expect(s.headline).toBe("本月 17 天中 1 天未覆盖");
  expect(s.points).toEqual(["12-17 未覆盖", "上月同期 11-01–11-17 未覆盖", "手工记账 20 天"]);
  // 反文字墙：结论与每条要点都短，无论有多少来源
  expect(s.headline.length <= 24).toBe(true);
  for (const p of s.points) expect(p.length <= 20).toBe(true);
});

test("a lagging feed is named with its end date; healthy month reads as fully covered", () => {
  const coverage: Coverage = {
    covered_days: 30,
    missing_ranges: [],
    sources: [
      { source_id: "src_cmb", name: "招商银行", source_type: "csv", status: "active", coverage_start: "2025-11-01", coverage_end: "2025-11-30", last_success_at: null },
      { source_id: "src_alipay", name: "支付宝", source_type: "csv", status: "stale", coverage_start: "2025-11-01", coverage_end: "2025-11-18", last_success_at: null },
    ],
  };
  const daily: Pick<DailyPoint, "business_date" | "state">[] = Array.from({ length: 30 }, (_, i) => ({
    business_date: `2025-11-${String(i + 1).padStart(2, "0")}`,
    state: "observed",
  }));
  const s = summarizeCoverage({ coverage, asOf: "2025-11-30", daily });
  expect(s.lagging.map((g) => [g.name, g.lagDays])).toEqual([["支付宝", 12]]);
  expect(s.groups[0]?.name).toBe("支付宝");
  expect(s.headline).toBe("支付宝滞后");
  expect(s.points[0]).toBe("支付宝至 11-18");
  expect(s.month.ratio).toBe(1);

  const healthy = summarizeCoverage({ coverage: { ...coverage, sources: [coverage.sources[0]!] }, asOf: "2025-11-30", daily });
  expect(healthy.tone).toBe("positive");
  expect(healthy.headline).toBe("本月 30 天全部覆盖");
});

test("ranges spanning the month start are split; ranges without dates are ignored", () => {
  const { current, comparison } = splitGaps(
    [
      { from: "2025-11-25", to: "2025-12-03", reason: "source_lag" },
      { from: "", to: "", reason: "partial_planning_inputs" },
    ],
    "2025-12-01",
    "2025-12-17",
  );
  expect(comparison).toEqual([{ from: "2025-11-25", to: "2025-11-30", days: 6 }]);
  expect(current).toEqual([{ from: "2025-12-01", to: "2025-12-03", days: 3 }]);
});

test("no sources reads as not connected, with no ratio", () => {
  const s = summarizeCoverage({ coverage: { covered_days: 0, missing_ranges: [], sources: [] }, asOf: "2025-12-17", daily: [] });
  expect(s.tone).toBe("neutral");
  expect(s.headline).toBe("尚未接入数据来源");
  expect(s.month.ratio).toBe(null);
  expect(s.points).toEqual([]);
});
