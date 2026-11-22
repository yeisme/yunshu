import type { Coverage, DailyPoint } from "@/mygo";
import { money } from "@/lib/format";

export type TodayAmountState = "complete" | "empty" | "partial" | "error";

export interface AmountDisplay {
  value: string;
  note: string | null;
}

export function formatKpiAmount(
  totalMinor: number | null | undefined,
  state: TodayAmountState,
  hasCoverageGap: boolean,
  currency = "CNY",
): AmountDisplay {
  if (totalMinor == null || state === "empty" || state === "error") {
    return { value: "—", note: "暂无已确认支出" };
  }

  return {
    value: money(totalMinor, currency),
    note: hasCoverageGap ? "只计已覆盖来源" : null,
  };
}

export function isBusinessDateCovered(date: string, coverage: Coverage): boolean {
  if (coverage.missing_ranges.some((range) => date >= range.from && date <= range.to)) return false;
  return coverage.sources.some((source) => {
    const startsBefore = source.coverage_start == null || date >= source.coverage_start;
    const endsAfter = source.coverage_end == null || date <= source.coverage_end;
    return startsBefore && endsAfter;
  });
}

export function formatDailyAmount(point: DailyPoint | undefined, covered: boolean): string {
  if (!point) return "—";
  if (point.state === "observed" && point.amount_minor != null) return money(point.amount_minor);
  if (point.state === "no_record" && covered) return money(0);
  return "—";
}
