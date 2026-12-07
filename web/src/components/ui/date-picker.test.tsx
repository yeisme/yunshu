import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CHINESE_WEEKDAYS,
  DatePicker,
  DateRangePicker,
  buildCalendarMonthGrid,
  computeCalendarArrowTarget,
  formatChineseDateLabel,
  parseChineseDateInput,
  resolveQuickDatePresets,
  resolveQuickDateRangePresets,
  shiftIsoDate,
  shiftIsoMonth,
} from "./date-picker";

describe("Spatial Chinese DatePicker & DateRangePicker", () => {
  test("Chinese IME date parser normalizes fullwidth, CJK, dot, slash, compact, and relative inputs", () => {
    const ref = "2026-12-07";

    expect(parseChineseDateInput("2026年12月7日", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("2026年12月07号", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("2026.12.7", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("2026。12。7", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("2026/12/7", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("２０２６－１２－０７", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("２０２６．１２．７", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("20261207", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("12月7日", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("12.7", ref)).toBe("2026-12-07");

    // 自然语言相对词
    expect(parseChineseDateInput("今天", ref)).toBe("2026-12-07");
    expect(parseChineseDateInput("昨天", ref)).toBe("2026-12-06");
    expect(parseChineseDateInput("前天", ref)).toBe("2026-12-05");
    expect(parseChineseDateInput("本月初", ref)).toBe("2026-12-01");
    expect(parseChineseDateInput("上月末", ref)).toBe("2026-11-30");

    // 闰年与非法日期严格校验
    expect(parseChineseDateInput("2024年2月29日", ref)).toBe("2024-02-29");
    expect(parseChineseDateInput("2026年2月29日", ref)).toBe(null);
    expect(parseChineseDateInput("2026-04-31", ref)).toBe(null);
    expect(parseChineseDateInput("2026-13-01", ref)).toBe(null);
    expect(parseChineseDateInput("不是日期", ref)).toBe(null);
    expect(parseChineseDateInput("", ref)).toBe(null);
  });

  test("calendar grid always renders 42 cells starting on Monday with Chinese weekdays 一二三四五六日", () => {
    expect(CHINESE_WEEKDAYS.join("")).toBe("一二三四五六日");

    // 2026-12-01 是周二，因此首行第 1 格应为 2026-11-30（周一）
    const dec2026 = buildCalendarMonthGrid(2026, 12);
    expect(dec2026.length).toBe(42);
    expect(dec2026[0]?.iso).toBe("2026-11-30");
    expect(dec2026[0]?.inCurrentMonth).toBe(false);
    expect(dec2026[1]?.iso).toBe("2026-12-01");
    expect(dec2026[1]?.inCurrentMonth).toBe(true);
    expect(dec2026[31]?.iso).toBe("2026-12-31");
    expect(dec2026[31]?.inCurrentMonth).toBe(true);
  });

  test("quick presets compute exact 今天 / 昨天 / 前天 / 本月初 / 上月末 including cross-year boundary", () => {
    const decPresets = resolveQuickDatePresets("2026-12-07");
    expect(decPresets.map((p) => p.label)).toEqual(["今天", "昨天", "前天", "本月初", "上月末"]);
    expect(decPresets.map((p) => p.value)).toEqual([
      "2026-12-07",
      "2026-12-06",
      "2026-12-05",
      "2026-12-01",
      "2026-11-30",
    ]);

    // 跨年边界：2026-01-01 的昨天与上月末均为 2025-12-31
    const janPresets = resolveQuickDatePresets("2026-01-01");
    expect(janPresets.find((p) => p.id === "yesterday")?.value).toBe("2025-12-31");
    expect(janPresets.find((p) => p.id === "prev_month_end")?.value).toBe("2025-12-31");

    const rangePresets = resolveQuickDateRangePresets("2026-12-07");
    expect(rangePresets.find((p) => p.id === "this_month")?.range).toEqual({
      start: "2026-12-01",
      end: "2026-12-31",
    });
    expect(rangePresets.find((p) => p.id === "last_month")?.range).toEqual({
      start: "2026-11-01",
      end: "2026-11-30",
    });
  });

  test("keyboard arrow navigation moves by day, week, month, year, and week bounds accurately", () => {
    const anchor = "2026-12-07"; // 周一
    expect(computeCalendarArrowTarget(anchor, "ArrowLeft")).toBe("2026-12-06");
    expect(computeCalendarArrowTarget(anchor, "ArrowRight")).toBe("2026-12-08");
    expect(computeCalendarArrowTarget(anchor, "ArrowUp")).toBe("2026-11-30");
    expect(computeCalendarArrowTarget(anchor, "ArrowDown")).toBe("2026-12-14");
    expect(computeCalendarArrowTarget(anchor, "PageUp")).toBe("2026-11-07");
    expect(computeCalendarArrowTarget(anchor, "PageDown")).toBe("2027-01-07");
    expect(computeCalendarArrowTarget(anchor, "PageUp", true)).toBe("2025-12-07");
    expect(computeCalendarArrowTarget(anchor, "PageDown", true)).toBe("2027-12-07");
    expect(computeCalendarArrowTarget("2026-12-09", "Home")).toBe("2026-12-07");
    expect(computeCalendarArrowTarget("2026-12-09", "End")).toBe("2026-12-13");

    // 月末钳位
    expect(shiftIsoMonth("2026-01-31", 1)).toBe("2026-02-28");
    expect(shiftIsoMonth("2024-01-31", 1)).toBe("2024-02-29");
    expect(shiftIsoDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(formatChineseDateLabel("2026-12-07")).toBe("2026年12月7日");
  });

  test("DatePicker and DateRangePicker render clean semantic triggers with accessible labels", () => {
    const singleHtml = renderToStaticMarkup(
      <DatePicker value="2026-12-07" onValueChange={() => {}} today="2026-12-07" clearable />,
    );
    expect(singleHtml.includes("2026-12-07 (2026年12月7日)")).toBe(true);
    expect(singleHtml.includes("date-picker-trigger")).toBe(true);
    expect(singleHtml.includes("清除日期")).toBe(true);

    const rangeHtml = renderToStaticMarkup(
      <DateRangePicker
        value={{ start: "2026-12-01", end: "2026-12-07" }}
        onValueChange={() => {}}
        today="2026-12-07"
      />,
    );
    expect(rangeHtml.includes("2026-12-01 至 2026-12-07")).toBe(true);
    expect(rangeHtml.includes("date-range-picker-trigger")).toBe(true);
  });

  test("source enforces Radix Popover Portal z-[75], avoidCollisions, and zero hardcoded hex colors", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./date-picker.tsx", import.meta.url)),
      "utf8",
    );
    expect(src.includes("Popover.Portal")).toBe(true);
    expect(src.includes("z-[75]")).toBe(true);
    expect(src.includes("avoidCollisions")).toBe(true);
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
  });
});
