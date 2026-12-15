import { describe, expect, test } from "bun:test";
import {
  formatQuickSuccessAmount,
  resolveQuickQueueHint,
  shouldForceUnconfirmed,
} from "./MobileQuickEntrySheet";

describe("MobileQuickEntrySheet behavior", () => {
  test("routes confirmation based on the switch contract", () => {
    expect(shouldForceUnconfirmed("CNY")).toBe(false);
    expect(shouldForceUnconfirmed("USD")).toBe(true);
    expect(shouldForceUnconfirmed("USD", true)).toBe(false);
  });
  test("renders privacy-safe success feedback", () => {
    expect(formatQuickSuccessAmount(1850, "CNY", true)).toBe("¥••••");
    expect(formatQuickSuccessAmount(1850, "CNY", false)).toBe("¥18.50");
  });
  test("reports queued and online states without amounts or merchants", () => {
    expect(resolveQuickQueueHint(false, 2)).toBe(
      "离线 · 已暂存 2 笔，联网后自动回传",
    );
    expect(resolveQuickQueueHint(true, 0)).toBe("在线 · 新记录会立即提交");
  });
});
