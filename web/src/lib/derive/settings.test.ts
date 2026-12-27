// §3.1 R7：事件型来源（source_type === "manual"）不因 coverage_end 被判「覆盖滞后」，
// 但馈送型来源（csv/ofx/…）的缺口仍然滞后，failed 优先级不变。
import { describe, expect, test } from "bun:test";
import type { Source } from "@/mygo";
import { ledgerFreshness, tierOf } from "./settings";

const source = (overrides: Partial<Source> = {}): Source => ({
  source_id: "src_manual_2026-12-01", name: "手工记账", source_type: "manual", status: "active",
  coverage_start: "2026-12-01", coverage_end: "2026-12-01", last_success_at: "2026-12-01T09:00:00+08:00",
  ...overrides,
});

const AS_OF = "2026-12-15T10:00:00+08:00";
const rowOf = (s: Source) => ledgerFreshness([s], AS_OF)[0]!;

describe("ledgerFreshness · 事件型来源", () => {
  test("manual 行没有「覆盖滞后」：gap_days 归零、tier_label 缺省", () => {
    const row = rowOf(source());
    expect(row.coverage?.gap_days).toBe(0);
    expect(row.tier === "stale").toBe(false);
    expect(row.tier_label).toBe(undefined);
    expect(row.threshold_why).toBe("事件型来源：按最近记账时间提示，不判覆盖滞后");
  });

  test("manual 行即使覆盖到很久以前也不滞后，tier 仍按 last_success_at 的年龄算", () => {
    const row = rowOf(source({ coverage_end: "2026-06-01", coverage_start: "2026-06-01", last_success_at: "2026-12-14T09:00:00+08:00" }));
    expect(row.coverage).toEqual({ start: "2026-06-01", end: "2026-06-01", gap_days: 0 });
    expect(row.tier).toBe("recent");
    expect(row.tier_label).toBe(undefined);
    // tier 走 SOURCE_POLICY.manual（31 + 4 天），不是「覆盖滞后」的强制 stale。
    expect(row.threshold_days).toBe(35);
  });

  test("manual 行仍然会因太久没记账而 aging/stale", () => {
    const aging = rowOf(source({ last_success_at: "2026-12-01T09:00:00+08:00" }));
    expect(aging.tier).toBe("aging");
    const stale = rowOf(source({ last_success_at: "2026-10-01T09:00:00+08:00" }));
    expect(stale.tier).toBe("stale");
    expect(stale.tier_label).toBe(undefined);
  });

  test("failed 状态优先级不变", () => {
    const row = rowOf(source({ status: "failed", last_success_at: "2026-12-14T09:00:00+08:00" }));
    expect(row.tier).toBe("stale");
    expect(row.tier_label).toBe("失败");
    expect(row.coverage?.gap_days).toBe(0);
  });
});

describe("ledgerFreshness · 馈送型来源", () => {
  test("csv 有缺口仍是 stale + 覆盖滞后", () => {
    const row = rowOf(source({ source_id: "src_cmb", name: "招行账单", source_type: "csv", coverage_end: "2026-12-10" }));
    expect(row.coverage?.gap_days).toBe(5);
    expect(row.tier).toBe("stale");
    expect(row.tier_label).toBe("覆盖滞后");
    expect(row.threshold_why.startsWith("事件型")).toBe(false);
  });

  test("csv 覆盖到今天则正常，tier 按年龄判定", () => {
    const row = rowOf(source({ source_id: "src_cmb", name: "招行账单", source_type: "csv", coverage_end: "2026-12-15", last_success_at: "2026-12-15T08:00:00+08:00" }));
    expect(row.coverage?.gap_days).toBe(0);
    expect(row.tier).toBe("fresh");
    expect(row.tier_label).toBe(undefined);
  });

  test("后端标 stale 的 csv 即使覆盖到今天也滞后", () => {
    const row = rowOf(source({ source_id: "src_cmb", name: "招行账单", source_type: "csv", status: "stale", coverage_end: "2026-12-15" }));
    expect(row.tier).toBe("stale");
    expect(row.tier_label).toBe("覆盖滞后");
  });

  test("unknown 来源类型沿用默认策略但仍判缺口", () => {
    const row = rowOf(source({ source_id: "src_x", name: "某来源", source_type: "probe", coverage_end: "2026-12-11" }));
    expect(row.threshold_days).toBe(35);
    expect(row.coverage?.gap_days).toBe(4);
    expect(row.tier_label).toBe("覆盖滞后");
  });
});

test("tierOf 阈值边界未变", () => {
  expect(tierOf(null, 35)).toBe("never");
  expect(tierOf(35, 35)).toBe("stale");
  expect(tierOf(0.5, 35)).toBe("fresh");
  expect(tierOf(3, 35)).toBe("recent");
  expect(tierOf(10, 35)).toBe("aging");
});
