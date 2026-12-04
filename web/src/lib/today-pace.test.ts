import { describe, expect, test } from "bun:test";
import type { Comparison, ReviewPayload } from "@/mygo";
import { PACE_ALERT_RATIO, PACE_FLAT_BAND, paceVerdict, pendingSummary } from "./today-pace";

const cmp = (over: Partial<Comparison>): Comparison => ({
  state: "comparable",
  current_minor: 90_000,
  previous_minor: 100_000,
  delta_minor: -10_000,
  ratio: -0.1,
  truncated: false,
  previous_label: "10-01 至 10-23",
  reason: "",
  ...over,
});

const ok = { available: true, hasCoverageGap: false };

describe("paceVerdict", () => {
  test("spending less than last month is good news with the saved amount", () => {
    expect(paceVerdict(cmp({}), ok)).toEqual({
      tone: "positive",
      headline: "比上月同期少 10.0%",
      detail: "上月同期（10-01 至 10-23）¥1,000.00 · 少花 ¥100.00",
    });
  });

  test("within the flat band reads as flat in both directions", () => {
    expect(PACE_FLAT_BAND).toBe(0.05);
    expect(paceVerdict(cmp({ ratio: 0.05, delta_minor: 5_000 }), ok).tone).toBe("neutral");
    expect(paceVerdict(cmp({ ratio: -0.049, delta_minor: -4_900 }), ok).headline).toBe("与上月同期持平");
  });

  test("moderately above last month is a caution, far above is an alert", () => {
    expect(PACE_ALERT_RATIO).toBe(0.2);
    const caution = paceVerdict(cmp({ ratio: 0.12, delta_minor: 12_000, current_minor: 112_000 }), ok);
    expect([caution.tone, caution.headline]).toEqual(["caution", "比上月同期多 12.0%"]);
    expect(caution.detail).toBe("上月同期（10-01 至 10-23）¥1,000.00 · 多花 ¥120.00");
    expect(paceVerdict(cmp({ ratio: 0.35, delta_minor: 35_000 }), ok).tone).toBe("alert");
    expect(paceVerdict(cmp({ ratio: 0.2, delta_minor: 20_000 }), ok).tone).toBe("caution");
  });

  test("coverage gaps are disclosed in the detail", () => {
    expect(paceVerdict(cmp({}), { available: true, hasCoverageGap: true }).detail).toBe(
      "上月同期（10-01 至 10-23）¥1,000.00 · 少花 ¥100.00 · 只计已覆盖来源",
    );
  });

  test("never produces a percentage against nothing", () => {
    const zero = paceVerdict(
      cmp({ state: "zero_base", previous_minor: 0, delta_minor: 90_000, ratio: null, reason: "上月为 0，百分比不可用" }),
      ok,
    );
    expect(zero).toEqual({ tone: "neutral", headline: "上月同期为 0", detail: "百分比不可用 · 本月已确认 ¥900.00" });
    const none = paceVerdict(
      cmp({ state: "not_comparable", previous_minor: null, delta_minor: null, ratio: null, reason: "上月无记录，暂不可比" }),
      ok,
    );
    expect([none.tone, none.headline, none.detail]).toEqual(["unknown", "暂不可比", "上月无记录，暂不可比"]);
  });

  test("unavailable data yields an explicit unknown, not a verdict", () => {
    expect(paceVerdict(cmp({}), { available: false, hasCoverageGap: false }).tone).toBe("unknown");
    expect(paceVerdict(null, ok).headline).toBe("暂无可比节奏");
  });

  test("a net-refund base never inverts the verdict", () => {
    // Go counts refunds negative: last month −¥50, this month ¥100 → ratio −3 although spending rose.
    const refundBase = cmp({ previous_minor: -5_000, current_minor: 10_000, delta_minor: 15_000, ratio: -3 });
    expect(paceVerdict(refundBase, ok)).toEqual({
      tone: "neutral",
      headline: "上月同期为净退款",
      detail: "百分比不可用 · 本月已确认 ¥100.00",
    });
    expect(paceVerdict(cmp({ previous_minor: 0, delta_minor: 90_000, ratio: 0 }), ok).headline).toBe("上月同期为 0");
  });

  test("direction follows the delta, magnitude the ratio", () => {
    const up = paceVerdict(cmp({ previous_minor: 100_000, current_minor: 130_000, delta_minor: 30_000, ratio: 0.3 }), ok);
    expect([up.tone, up.headline]).toEqual(["alert", "比上月同期多 30.0%"]);
  });

  test("privacy mask keeps the percentage but drops every amount", () => {
    const masked = { ...ok, hideAmounts: true };
    expect(paceVerdict(cmp({}), masked)).toEqual({
      tone: "positive",
      headline: "比上月同期少 10.0%",
      detail: "上月同期（10-01 至 10-23）",
    });
    expect(paceVerdict(cmp({ ratio: 0.3, delta_minor: 30_000 }), { ...masked, hasCoverageGap: true }).detail).toBe(
      "上月同期（10-01 至 10-23） · 只计已覆盖来源",
    );
    expect(
      paceVerdict(cmp({ state: "zero_base", previous_minor: 0, delta_minor: 90_000, ratio: null }), masked).detail,
    ).toBe("百分比不可用");
  });
});

describe("pendingSummary", () => {
  const pending = (over: Partial<ReviewPayload>): ReviewPayload => ({ count: 3, amount_minor: 12_800, cleared: false, items: [], ...over });

  test("states the waiting amount, not just a count", () => {
    expect(pendingSummary(pending({}), true)).toEqual({ value: "3 笔", note: "¥128.00 待核对 · 不计入合计", waiting: true });
  });

  test("unknown pending amount keeps the count and the rule", () => {
    expect(pendingSummary(pending({ amount_minor: null }), true)).toEqual({
      value: "3 笔",
      note: "不计入合计",
      waiting: true,
    });
  });

  test("privacy mask hides the waiting amount but keeps the count", () => {
    expect(pendingSummary(pending({}), true, { hideAmounts: true })).toEqual({ value: "3 笔", note: "不计入合计", waiting: true });
  });

  test("cleared queues and unavailable data", () => {
    expect(pendingSummary(pending({ cleared: true, count: 0 }), true)).toEqual({ value: "清完了", note: "没有待核对的账目", waiting: false });
    expect(pendingSummary(pending({}), false)).toEqual({ value: "—", note: "不计入本月合计", waiting: false });
    expect(pendingSummary(null, true).value).toBe("—");
  });
});
