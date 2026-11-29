import { describe, expect, test } from "bun:test";
import { deltaTone, layoutScatterLabels, phoneCellAmount, roundedMedian, sparklineSegments } from "./chart-math";

describe("deltaTone", () => {
  test("more spending is bad news, more income is good news", () => {
    expect(deltaTone(500, "expense")).toBe("negative");
    expect(deltaTone(-500, "expense")).toBe("positive");
    expect(deltaTone(500, "income")).toBe("positive");
    expect(deltaTone(-500, "income")).toBe("negative");
  });

  test("zero, unknown and non-finite changes are neutral", () => {
    expect(deltaTone(0, "expense")).toBe("neutral");
    expect(deltaTone(null, "income")).toBe("neutral");
    expect(deltaTone(undefined, "expense")).toBe("neutral");
    expect(deltaTone(Number.NaN, "expense")).toBe("neutral");
  });
});

describe("phoneCellAmount", () => {
  test("whole yuan without grouping below 10k, 万 above", () => {
    expect(phoneCellAmount(123456)).toBe("1235");
    expect(phoneCellAmount(999_949)).toBe("9999");
    expect(phoneCellAmount(1_000_000)).toBe("1.0万");
    expect(phoneCellAmount(2_430_000)).toBe("2.4万");
  });

  test("sign is dropped; the cell colour carries direction", () => {
    expect(phoneCellAmount(-50_000)).toBe("500");
    expect(phoneCellAmount(0)).toBe("0");
  });
});

describe("roundedMedian", () => {
  test("odd and even samples", () => {
    expect(roundedMedian([3, 1, 2])).toBe(2);
    expect(roundedMedian([4, 1, 3, 2])).toBe(3);
    expect(roundedMedian([10, 11])).toBe(11);
  });

  test("does not mutate its input and handles empty samples", () => {
    const sample = [5, 1, 3];
    expect(roundedMedian(sample)).toBe(3);
    expect(sample).toEqual([5, 1, 3]);
    expect(roundedMedian([])).toBe(null);
  });
});

describe("sparklineSegments", () => {
  test("uncovered months break the line instead of drawing zero", () => {
    const segments = sparklineSegments(
      [
        { covered: true, amountMinor: 0 },
        { covered: true, amountMinor: 100 },
        { covered: false, amountMinor: null },
        { covered: true, amountMinor: 50 },
      ],
      100,
      56,
      20,
    );
    // stepX = (56 − 4) / 3; the 4th point sits at 2 + 3·stepX = 54.
    expect(segments).toEqual(["2.0,18.0 19.3,3.0", "54.0,10.0"]);
  });

  test("a single covered point and an all-gap series", () => {
    expect(sparklineSegments([{ covered: true, amountMinor: 100 }], 100, 56, 20)).toEqual(["2.0,3.0"]);
    expect(sparklineSegments([{ covered: false, amountMinor: null }], 100, 56, 20)).toEqual([]);
  });

  test("a zero peak does not divide by zero", () => {
    expect(sparklineSegments([{ covered: true, amountMinor: 0 }], 0, 56, 20)).toEqual(["2.0,18.0"]);
  });
});

describe("layoutScatterLabels", () => {
  const plot = { x0: 60, x1: 336, y0: 22, y1: 225 };

  test("an isolated bubble is labelled on its right", () => {
    const out = layoutScatterLabels([{ id: "a", name: "餐饮", cx: 150, cy: 120, r: 10 }], plot);
    expect(out.get("a")).toEqual({ dx: 14, dy: 3.5, anchor: "start" });
  });

  test("a bubble against the right edge flips its label to the left", () => {
    const out = layoutScatterLabels([{ id: "a", name: "交通出行", cx: 330, cy: 120, r: 8 }], plot);
    expect(out.get("a")?.anchor).toBe("end");
  });

  test("a second bubble never reuses an occupied slot", () => {
    const out = layoutScatterLabels(
      [
        { id: "big", name: "居住", cx: 150, cy: 120, r: 12 },
        { id: "near", name: "餐饮", cx: 150, cy: 150, r: 8 },
      ],
      plot,
    );
    const big = out.get("big");
    const near = out.get("near");
    expect(big != null).toBe(true);
    expect(near === null || JSON.stringify(near) !== JSON.stringify(big)).toBe(true);
  });

  test("every bubble gets an entry, null when no slot is free", () => {
    const crowd = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, name: "很长的分类名称", cx: 70 + i * 2, cy: 30 + i * 2, r: 6 }));
    const out = layoutScatterLabels(crowd, plot);
    expect(out.size).toBe(12);
    expect([...out.values()].some((slot) => slot === null)).toBe(true);
  });
});
