import { describe, expect, test } from "bun:test";
import {
  resolveYunshuIconA11yProps,
  resolveYunshuIconClasses,
  YUNSHU_ICON_GLYPH_CLASSES,
  YUNSHU_ICON_PLATES,
  YUNSHU_ICON_SIZE_CLASSES,
  YUNSHU_ICON_STROKE_WIDTH,
  YUNSHU_ICON_TONES,
} from "./YunshuIcon";

describe("YunshuIcon", () => {
  test("defines consistent squircle size and glyph scales", () => {
    expect(YUNSHU_ICON_SIZE_CLASSES.xs).toBe("size-5 rounded-[6px]");
    expect(YUNSHU_ICON_SIZE_CLASSES.sm).toBe("size-6 rounded-[8px]");
    expect(YUNSHU_ICON_SIZE_CLASSES.md).toBe("size-8 rounded-[10px]");
    expect(YUNSHU_ICON_SIZE_CLASSES.lg).toBe("size-10 rounded-[13px]");

    expect(YUNSHU_ICON_GLYPH_CLASSES.xs).toBe("size-3");
    expect(YUNSHU_ICON_GLYPH_CLASSES.sm).toBe("size-3.5");
    expect(YUNSHU_ICON_GLYPH_CLASSES.md).toBe("size-4");
    expect(YUNSHU_ICON_GLYPH_CLASSES.lg).toBe("size-5");
    expect(YUNSHU_ICON_STROKE_WIDTH).toBe(1.85);
  });

  test("resolves plate and size classes cleanly without hardcoded colors", () => {
    for (const plate of YUNSHU_ICON_PLATES) {
      const cls = resolveYunshuIconClasses({ plate, size: "md", className: "custom-cls" });
      expect(cls.includes("size-8 rounded-[10px]")).toBe(true);
      expect(cls.includes("custom-cls")).toBe(true);
      expect(/#[0-9a-fA-F]{3,8}/.test(cls)).toBe(false);
    }
    expect(resolveYunshuIconClasses({ plate: "tinted", size: "sm" }).includes("ys-icon-plate")).toBe(true);
    expect(resolveYunshuIconClasses({ plate: "glass", size: "lg" }).includes("ys-icon-plate-glass")).toBe(true);
    expect(resolveYunshuIconClasses({ plate: "plain", size: "xs" }).includes("ys-icon-plate-plain")).toBe(true);
    expect(YUNSHU_ICON_TONES).toEqual(["accent", "neutral", "positive", "warning", "negative", "info"]);
  });

  test("handles decorative vs labeled accessibility props safely", () => {
    expect(resolveYunshuIconA11yProps({})).toEqual({ "aria-hidden": true });
    expect(resolveYunshuIconA11yProps({ decorative: false, label: "   " })).toEqual({ "aria-hidden": true });
    expect(resolveYunshuIconA11yProps({ decorative: true, label: "隐藏标签" })).toEqual({ "aria-hidden": true });
    expect(resolveYunshuIconA11yProps({ label: "已同步" })).toEqual({
      role: "img",
      "aria-label": "已同步",
    });
    expect(resolveYunshuIconA11yProps({ decorative: false, label: "  目标进度  " })).toEqual({
      role: "img",
      "aria-label": "目标进度",
    });
  });
});
