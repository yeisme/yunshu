import { describe, expect, test } from "bun:test";
import { claimStatusBadge, claimStatusLabel, formatReimbursementError, settlementPercentInt } from "./reimbursement";

describe("reimbursement helpers", () => {
  test("maps claim lifecycle statuses and badges cleanly", () => {
    expect(claimStatusLabel("draft")).toBe("草稿");
    expect(claimStatusLabel("partially_settled")).toBe("部分结清");
    expect(claimStatusLabel("written_off")).toBe("已核销（个人承担）");
    expect(claimStatusBadge("submitted")).toBe("awaiting");
    expect(claimStatusBadge("settled")).toBe("confirmed");
    expect(claimStatusBadge("rejected")).toBe("excluded");
  });

  test("computes integer-only settlement progress and maps domain errors", () => {
    expect(settlementPercentInt({ claimed_minor: 0, settled_minor: 0 })).toBe(0);
    expect(settlementPercentInt({ claimed_minor: 100000, settled_minor: 50000 })).toBe(50);
    expect(settlementPercentInt({ claimed_minor: 100000, settled_minor: 120000 })).toBe(100);
    expect(formatReimbursementError(new Error("YUNSHU_REIMBURSEMENT_EXCEEDED: over"))).toBe(
      "报销申领或结清金额超过允许上限，请核对已申领余额后再试。",
    );
    expect(formatReimbursementError(new Error("YUNSHU_CURRENCY_MIXED: USD"))).toBe(
      "报销单与账目币种不一致，跨币种关联须指定有效汇率快照。",
    );
  });
});
