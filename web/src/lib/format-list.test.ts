import { expect, test } from "bun:test";
import { formatList } from "./format-list";

test("formatList joins short lists and caps long ones with a count", () => {
  expect(formatList([])).toBe("");
  expect(formatList(["微信", "支付宝"])).toBe("微信、支付宝");
  expect(formatList(["a", "b", "c"])).toBe("a、b、c");
  expect(formatList(["a", "b", "c", "d", "e"])).toBe("a、b、c 等 5 项");
  expect(formatList(["a", "b", "c", "d"], { max: 2, unit: "个来源" })).toBe("a、b 等 4 个来源");
  expect(formatList(["a", "", null, "  ", "b"], { separator: " · " })).toBe("a · b");
  expect(formatList(["a", "b"], { max: 0 })).toBe("a 等 2 项");
});
