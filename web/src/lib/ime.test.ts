import { describe, expect, test } from "bun:test";
import {
  getLogicalShortcutKey,
  isImeComposing,
  normalizeNumericInput,
  normalizeQuickEntryInput,
  normalizeSearchInput,
} from "./ime";
import { parseSearchPredicates } from "./search";

describe("Chinese IME normalization and physical key fallback", () => {
  test("detects IME composition across native and synthetic events", () => {
    expect(isImeComposing({ isComposing: true, key: "Enter" })).toBe(true);
    expect(isImeComposing({ key: "Process" })).toBe(true);
    expect(isImeComposing({ keyCode: 229 })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposing({ isComposing: false, key: "Enter", keyCode: 13 })).toBe(false);
  });

  test("normalizes full-width digits and Chinese decimal point in numeric inputs", () => {
    expect(normalizeNumericInput("１２８。５０")).toBe("128.50");
    expect(normalizeNumericInput("￥１，２８０．５")).toBe("¥1,280.5");
    expect(normalizeNumericInput("－４５")).toBe("-45");
  });

  test("normalizes full-width symbols and Chinese natural predicates in search", () => {
    expect(normalizeSearchInput("》500")).toBe(">500");
    expect(normalizeSearchInput("》＝５００")).toBe(">=500");
    expect(normalizeSearchInput("《100。5")).toBe("<100.5");
    expect(normalizeSearchInput("》切换")).toBe(">切换");
    expect(normalizeSearchInput("！待确认")).toBe("!待确认");
    expect(normalizeSearchInput("＃餐饮 ＠招行")).toBe("#餐饮 @招行");
    expect(normalizeSearchInput("大于500 有凭证")).toBe(">500 !凭证");
    expect(normalizeSearchInput("不少于 200 小于1000")).toBe(">=200 <1000");
    expect(normalizeSearchInput("命令 切换主题")).toBe("> 切换主题");
    expect(normalizeSearchInput("账户：招行 分类：餐饮")).toBe("@招行 #餐饮");
    expect(normalizeSearchInput("外币 待结算")).toBe("$外币 !待结算");
  });

  test("integrates with parseSearchPredicates seamlessly", () => {
    const p1 = parseSearchPredicates("》500");
    expect(p1.minMinor).toBe(50000);
    expect(p1.minExclusive).toBe(true);

    const p2 = parseSearchPredicates("大于500 有凭证");
    expect(p2.minMinor).toBe(50000);
    expect(p2.hasEvidenceOnly).toBe(true);

    const p3 = parseSearchPredicates("》切换");
    expect(p3.scopePrefix).toBe("command");
    expect(p3.textTerms).toEqual(["切换"]);

    const p4 = parseSearchPredicates("命令 隐私");
    expect(p4.scopePrefix).toBe("command");
    expect(p4.textTerms).toEqual(["隐私"]);

    const p5 = parseSearchPredicates("＠招行");
    expect(p5.scopePrefix).toBe("account");
    expect(p5.textTerms).toEqual(["招行"]);

    const p6 = parseSearchPredicates("＃餐饮");
    expect(p6.scopePrefix).toBe("category");
    expect(p6.textTerms).toEqual(["餐饮"]);
  });

  test("normalizes quick-entry text with Chinese IME punctuation", () => {
    expect(normalizeQuickEntryInput("昨晚海底捞 AA ２４０。５ 招行卡 ＃聚餐")).toBe(
      "昨晚海底捞 AA 240.5 招行卡 #聚餐",
    );
  });

  test("maps physical event.code when Chinese IME emits full-width or Process", () => {
    expect(getLogicalShortcutKey({ key: "？", code: "Slash", shiftKey: true })).toBe("?");
    expect(getLogicalShortcutKey({ key: "、", code: "Slash", shiftKey: false })).toBe("/");
    expect(getLogicalShortcutKey({ key: "Process", code: "KeyG", shiftKey: false })).toBe("g");
    expect(getLogicalShortcutKey({ key: "Process", code: "KeyK", shiftKey: false })).toBe("k");
    expect(getLogicalShortcutKey({ key: "Process", code: "Backslash", shiftKey: false })).toBe("\\");
    expect(getLogicalShortcutKey({ key: "Process", code: "Digit3", shiftKey: false })).toBe("3");
  });
});
