import { describe, expect, test } from "bun:test";
import type { Coverage, DailyPoint } from "@/mygo";
import { formatDailyAmount, formatKpiAmount, isBusinessDateCovered } from "./today-zero";

const coverage: Coverage = {
  covered_days: 17,
  missing_ranges: [{ from: "2026-11-18", to: "2026-11-21", reason: "source_lag" }],
  sources: [{
    source_id: "test", name: "CSV 导入", status: "active",
    coverage_start: "2026-11-01", coverage_end: "2026-11-17", last_success_at: null,
  }],
};

const point = (state: string, amount_minor: number | null = null): DailyPoint => ({
  business_date: "2026-11-17", state, amount_minor, entry_count: 0, cumulative_minor: null,
});

describe("Today amount semantics", () => {
  test("partial with null total stays unknown", () => {
    expect(formatKpiAmount(null, "partial", true).value).toBe("—");
  });

  test("complete zero is a real zero", () => {
    expect(formatKpiAmount(0, "complete", false).value).toBe("¥0.00");
  });

  test("partial total is shown with its coverage note", () => {
    expect(formatKpiAmount(3000, "partial", true)).toEqual({ value: "¥30.00", note: "只计已覆盖来源" });
  });

  test("no_record on a covered day is zero", () => {
    expect(formatDailyAmount(point("no_record"), isBusinessDateCovered("2026-11-17", coverage))).toBe("¥0.00");
  });

  test("no_record on an uncovered day is unknown", () => {
    expect(formatDailyAmount({ ...point("no_record"), business_date: "2026-11-19" }, isBusinessDateCovered("2026-11-19", coverage))).toBe("—");
  });
});
