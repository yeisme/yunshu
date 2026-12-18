import type { Coverage, CoverageSource, DailyPoint } from "@/mygo";
import { daysBetween, mmdd } from "@/lib/format";
import { formatList } from "@/lib/format-list";

export interface DateSpan {
  from: string;
  to: string;
  days: number;
}

export interface CoverageSourceGroup {
  /** "manual" 或原始 source_id */
  key: string;
  name: string;
  /** manual：手工记账（按业务日逐笔建源，合并为一个逻辑来源，不算「滞后」）；feed：导入 / 同步来源 */
  kind: "manual" | "feed";
  /** feed：声明覆盖至；manual：最近一天手工记录 */
  until: string | null;
  /** 仅 feed：覆盖止于 as_of 之前 */
  lagging: boolean;
  /** 仅 feed：落后 as_of 的天数 */
  lagDays: number;
  /** 仅 manual：有手工记录的业务日数 */
  manualDays: number;
  /** 合并了几个原始来源 */
  rawCount: number;
}

export interface CoverageSummary {
  asOfDate: string;
  monthStart: string;
  /** 本月口径（逐日 state 计算，不使用被对比期合并过的 covered_days） */
  month: { covered: number; elapsed: number; gaps: number; ratio: number | null };
  /** 本月内的缺口区间 */
  currentGaps: DateSpan[];
  /** 对比期（上月同期）的缺口：只影响同比，不影响本月合计 */
  comparisonGaps: DateSpan[];
  groups: CoverageSourceGroup[];
  /** 滞后的导入 / 同步来源（手工记账永远不在这里） */
  lagging: CoverageSourceGroup[];
  tone: "positive" | "warning" | "neutral";
  /** 一句话结论（≤ 24 字） */
  headline: string;
  /** 要点 chip（每条 ≤ 20 字，按重要性排序；Notice 只显示前 3 条） */
  points: string[];
}

const MANUAL_PREFIX = "src_manual_";
const COVERED_STATES = new Set(["observed", "no_record"]);

export function isManualSource(source: Pick<CoverageSource, "source_id" | "source_type">): boolean {
  return source.source_type === "manual" || source.source_id.startsWith(MANUAL_PREFIX);
}

function addDays(date: string, delta: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + delta * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

function span(from: string, to: string): DateSpan {
  return { from, to, days: Math.max(1, daysBetween(from, to) + 1) };
}

export function spanLabel(s: Pick<DateSpan, "from" | "to">): string {
  return s.from === s.to ? mmdd(s.from) : `${mmdd(s.from)}–${mmdd(s.to)}`;
}

/** 来源分组：手工记账的逐日来源合并为一个逻辑来源；导入 / 同步来源各自一组，滞后的排在最前。 */
export function groupCoverageSources(sources: readonly CoverageSource[], asOfDate: string): CoverageSourceGroup[] {
  const manual = sources.filter(isManualSource);
  const feeds = sources.filter((s) => !isManualSource(s));
  const groups: CoverageSourceGroup[] = feeds.map((s) => {
    const until = s.coverage_end ?? null;
    const lagging = until != null && asOfDate.length > 0 && until < asOfDate;
    return {
      key: s.source_id,
      name: s.name,
      kind: "feed",
      until,
      lagging,
      lagDays: lagging && until ? daysBetween(until, asOfDate) : 0,
      manualDays: 0,
      rawCount: 1,
    };
  });
  groups.sort((a, b) => Number(b.lagging) - Number(a.lagging) || b.lagDays - a.lagDays || a.name.localeCompare(b.name, "zh-CN"));
  if (manual.length > 0) {
    const days = new Set<string>();
    for (const s of manual) {
      if (s.coverage_start && s.coverage_end && s.coverage_start <= s.coverage_end) {
        for (let d = s.coverage_start; d <= s.coverage_end && days.size < 400; d = addDays(d, 1)) days.add(d);
      }
    }
    const sorted = [...days].sort();
    groups.push({
      key: "manual",
      name: "手工记账",
      kind: "manual",
      until: sorted.at(-1) ?? null,
      lagging: false,
      lagDays: 0,
      manualDays: days.size,
      rawCount: manual.length,
    });
  }
  return groups;
}

/** 把缺口区间按 as_of 所在月的月初拆成「本月」与「对比期」两部分（跨月初的区间一分为二）。 */
export function splitGaps(ranges: Coverage["missing_ranges"], monthStart: string, asOfDate: string) {
  const current: DateSpan[] = [];
  const comparison: DateSpan[] = [];
  for (const r of ranges) {
    if (!r.from || !r.to || r.from > r.to) continue;
    if (r.to < monthStart) comparison.push(span(r.from, r.to));
    else if (r.from >= monthStart) {
      const to = asOfDate && r.to > asOfDate ? asOfDate : r.to;
      if (r.from <= to) current.push(span(r.from, to));
    } else {
      comparison.push(span(r.from, addDays(monthStart, -1)));
      current.push(span(monthStart, asOfDate && r.to > asOfDate ? asOfDate : r.to));
    }
  }
  return { current, comparison };
}

/**
 * 总览页来源覆盖的视图模型（UI-SYSTEM-V3 §三.1，反文字墙）：
 * 结论一句话 + 有上限的要点，细节留给「详情」，任何列表都不会无上限地拼进一句话。
 */
export function summarizeCoverage(input: {
  coverage: Coverage;
  asOf?: string | null;
  daily?: readonly Pick<DailyPoint, "business_date" | "state">[] | null;
}): CoverageSummary {
  const asOfDate = (input.asOf ?? "").slice(0, 10);
  const monthStart = asOfDate ? `${asOfDate.slice(0, 7)}-01` : "";
  const groups = groupCoverageSources(input.coverage.sources, asOfDate);
  const lagging = groups.filter((g) => g.lagging);
  const { current, comparison } = splitGaps(input.coverage.missing_ranges, monthStart, asOfDate);

  const days = (input.daily ?? []).filter(
    (p) => p.state !== "future" && (!asOfDate || p.business_date <= asOfDate) && (!monthStart || p.business_date >= monthStart),
  );
  const elapsed = days.length;
  const covered = days.filter((p) => COVERED_STATES.has(p.state)).length;
  const gaps = elapsed - covered;
  const month = { covered, elapsed, gaps, ratio: elapsed > 0 ? covered / elapsed : null };

  const points: string[] = [];
  for (const g of lagging) points.push(g.until ? `${g.name}至 ${mmdd(g.until)}` : `${g.name}未同步`);
  for (const gap of current) points.push(`${spanLabel(gap)} 未覆盖`);
  for (const gap of comparison) points.push(`上月同期 ${spanLabel(gap)} 未覆盖`);
  const manual = groups.find((g) => g.kind === "manual");
  if (manual && manual.manualDays > 0) points.push(`手工记账 ${manual.manualDays} 天`);

  let headline: string;
  let tone: CoverageSummary["tone"];
  if (groups.length === 0) {
    headline = "尚未接入数据来源";
    tone = "neutral";
  } else if (gaps > 0) {
    headline = `本月 ${elapsed} 天中 ${gaps} 天未覆盖`;
    tone = "warning";
  } else if (lagging.length > 0) {
    headline = `${formatList(lagging.map((g) => g.name), { max: 2, unit: "个来源" })}滞后`;
    tone = "warning";
  } else if (comparison.length > 0) {
    headline = elapsed > 0 ? `本月 ${elapsed} 天全部覆盖 · 同比暂不可比` : "同比暂不可比";
    tone = "warning";
  } else {
    headline = elapsed > 0 ? `本月 ${elapsed} 天全部覆盖` : "来源覆盖正常";
    tone = "positive";
  }

  return { asOfDate, monthStart, month, currentGaps: current, comparisonGaps: comparison, groups, lagging, tone, headline, points };
}
