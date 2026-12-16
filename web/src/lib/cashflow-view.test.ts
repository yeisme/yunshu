import { describe, expect, test } from "bun:test";
import { buildCashflowRunwayGeometry, classifySafeToSpendTone, describeSafeToSpendState, selectUpcomingCashflowEvents } from "./cashflow-view";
import type { CashflowDay, CashflowEvent } from "@/mygo";

describe("cashflow-view", () => {
  test("computes runway coordinates and marks lowest closing day", () => {
    const days: CashflowDay[] = [
      { business_date: "2026-11-29", inflow_minor: 0, outflow_minor: 0, closing_minor: 1485000, state: "observed" },
      { business_date: "2026-12-04", inflow_minor: 0, outflow_minor: 420000, closing_minor: 1065000, state: "projected" },
      { business_date: "2026-12-10", inflow_minor: 1850000, outflow_minor: 0, closing_minor: 2915000, state: "projected" },
    ];
    const geo = buildCashflowRunwayGeometry(days, 360, 84);
    expect(geo.points.length).toBe(3);
    expect(geo.minMinor).toBe(1065000);
    expect(geo.maxMinor).toBe(2915000);
    expect(geo.lowestPoint?.businessDate).toBe("2026-12-04");
    expect(geo.lowestPoint?.closingMinor).toBe(1065000);
    expect(geo.zeroBaselineY).toBe(74);
  });

  test("returns empty geometry when all days have null closing balance", () => {
    const days: CashflowDay[] = [
      { business_date: "2026-11-29", inflow_minor: 0, outflow_minor: 0, closing_minor: null, state: "unavailable" },
    ];
    const geo = buildCashflowRunwayGeometry(days);
    expect(geo.points.length).toBe(0);
    expect(geo.polylinePoints).toBe("");
    expect(geo.lowestPoint).toBe(null);
  });

  test("classifies Safe-to-Spend tones and honest descriptions", () => {
    expect(classifySafeToSpendTone({ state: "unavailable", amount_minor: null, currency: "CNY", until: null, lowest_on: null })).toBe("neutral");
    expect(classifySafeToSpendTone({ state: "observed", amount_minor: -5000, currency: "CNY", until: "2026-12-28", lowest_on: "2026-12-04" })).toBe("negative");
    expect(classifySafeToSpendTone({ state: "partial", amount_minor: 800000, currency: "CNY", until: "2026-12-28", lowest_on: "2026-12-04" })).toBe("warning");
    expect(classifySafeToSpendTone({ state: "observed", amount_minor: 850000, currency: "CNY", until: "2026-12-28", lowest_on: "2026-12-04" })).toBe("positive");
    expect(describeSafeToSpendState({ state: "unavailable", amount_minor: null, currency: "CNY", until: null, lowest_on: null, unavailable_cause: "missing_anchor" })).toBe("暂不计算 · 尚未录入账户余额");
    expect(describeSafeToSpendState({ state: "unavailable", amount_minor: null, currency: "CNY", until: null, lowest_on: null, unavailable_cause: "missing_balance_anchor" })).toBe("暂不计算 · 尚未录入账户余额");
    expect(describeSafeToSpendState({ state: "unavailable", amount_minor: null, currency: "CNY", until: null, lowest_on: null, unavailable_cause: "balance_anchor_stale" })).toBe("暂不计算 · 账户余额已过期，请重新盘点");
  });

  test("limits upcoming cashflow events cleanly", () => {
    const events: CashflowEvent[] = [
      { event_date: "2026-12-01", source_kind: "recurring", source_id: "rcf_1", direction: "outflow", label: "房租", amount_minor: 420000, currency: "CNY" },
      { event_date: "2026-12-05", source_kind: "subscription", source_id: "sub_1", direction: "outflow", label: "iCloud+", amount_minor: 3800, currency: "CNY" },
    ];
    expect(selectUpcomingCashflowEvents(events, 1).length).toBe(1);
    expect(selectUpcomingCashflowEvents(events, 3).length).toBe(2);
  });
});
