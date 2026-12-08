import { describe, expect, test } from "bun:test";
import {
  computeFloatingTooltipPosition,
  computeSeriesOpacity,
  toggleSeriesIsolate,
  toggleSeriesMute,
} from "./shared";

describe("toggleSeriesMute", () => {
  const all = ["food", "housing", "transport"] as const;

  test("mutes and unmutes individual series without mutating input", () => {
    const initial = new Set<string>();
    const afterMute = toggleSeriesMute(initial, "food", all);
    expect(initial.size).toBe(0);
    expect([...afterMute]).toEqual(["food"]);

    const afterSecondMute = toggleSeriesMute(afterMute, "housing", all);
    expect([...afterSecondMute].sort()).toEqual(["food", "housing"]);

    const afterUnmute = toggleSeriesMute(afterSecondMute, "food", all);
    expect([...afterUnmute]).toEqual(["housing"]);
  });

  test("clears muted set when toggling the last remaining visible series", () => {
    const twoMuted = new Set(["food", "housing"]);
    const restored = toggleSeriesMute(twoMuted, "transport", all);
    expect(restored.size).toBe(0);
  });

  test("handles single-series, empty, and unknown keys safely", () => {
    expect(toggleSeriesMute(new Set(), "only", ["only"]).size).toBe(0);
    expect(toggleSeriesMute(new Set(["food"]), "food", []).size).toBe(0);
    // Unknown key is ignored and stale keys outside allKeys are pruned
    const res = toggleSeriesMute(new Set(["stale", "food"]), "unknown", all);
    expect([...res]).toEqual(["food"]);
  });
});

describe("toggleSeriesIsolate", () => {
  const all = ["food", "housing", "transport"] as const;

  test("isolates a single series by muting all others, and restores all on repeat", () => {
    const isolated = toggleSeriesIsolate(new Set(), "housing", all);
    expect([...isolated].sort()).toEqual(["food", "transport"]);

    const restored = toggleSeriesIsolate(isolated, "housing", all);
    expect(restored.size).toBe(0);
  });

  test("switches isolation directly from one series to another", () => {
    const isolatedFood = toggleSeriesIsolate(new Set(), "food", all);
    const switchedTransport = toggleSeriesIsolate(isolatedFood, "transport", all);
    expect([...switchedTransport].sort()).toEqual(["food", "housing"]);
  });

  test("returns empty set for single-series, empty list, or unknown key", () => {
    expect(toggleSeriesIsolate(new Set(), "only", ["only"]).size).toBe(0);
    expect(toggleSeriesIsolate(new Set(), "food", []).size).toBe(0);
    expect(toggleSeriesIsolate(new Set(["food"]), "unknown", all).size).toBe(0);
  });
});

describe("computeSeriesOpacity", () => {
  test("returns 0 for muted series even when hovered", () => {
    const muted = new Set(["food"]);
    expect(computeSeriesOpacity("food", null, muted)).toBe(0);
    expect(computeSeriesOpacity("food", "food", muted)).toBe(0);
  });

  test("highlights active or unhovered series at 1 and dims non-hovered siblings to 0.22", () => {
    const muted = new Set<string>();
    expect(computeSeriesOpacity("food", null, muted)).toBe(1);
    expect(computeSeriesOpacity("food", "food", muted)).toBe(1);
    expect(computeSeriesOpacity("housing", "food", muted)).toBe(0.22);
  });
});

describe("computeFloatingTooltipPosition", () => {
  test("auto placement places tooltip on the right for left-half anchors and flips left near the right edge", () => {
    const leftAnchor = computeFloatingTooltipPosition({
      x: 120,
      y: 110,
      containerWidth: 640,
      containerHeight: 260,
      placement: "auto",
      estimatedWidth: 224,
    });
    expect(leftAnchor.resolvedSide).toBe("right");
    expect(leftAnchor.clampedLeft >= 8).toBe(true);
    expect(leftAnchor.clampedRight <= 632).toBe(true);
    expect(leftAnchor.style.left !== undefined).toBe(true);
    expect(leftAnchor.style.right === undefined).toBe(true);

    const rightAnchor = computeFloatingTooltipPosition({
      x: 590,
      y: 110,
      containerWidth: 640,
      containerHeight: 260,
      placement: "auto",
      estimatedWidth: 224,
    });
    expect(rightAnchor.resolvedSide).toBe("left");
    expect(rightAnchor.clampedLeft >= 8).toBe(true);
    expect(rightAnchor.clampedRight <= 632).toBe(true);
    expect(rightAnchor.style.right !== undefined).toBe(true);
    expect(rightAnchor.style.left === undefined).toBe(true);
  });

  test("clamps horizontally within [8px, containerWidth - 8px] at extreme left and right boundaries", () => {
    const farLeft = computeFloatingTooltipPosition({
      x: 0,
      y: 160,
      containerWidth: 600,
      containerHeight: 220,
      placement: "top",
      estimatedWidth: 220,
    });
    expect(farLeft.clampedLeft >= 8).toBe(true);
    expect(farLeft.clampedRight <= 592).toBe(true);

    const farRight = computeFloatingTooltipPosition({
      x: 600,
      y: 160,
      containerWidth: 600,
      containerHeight: 220,
      placement: "top",
      estimatedWidth: 220,
    });
    expect(farRight.clampedLeft >= 8).toBe(true);
    expect(farRight.clampedRight <= 592).toBe(true);
  });

  test("top and bottom placements flip vertically near top/bottom edges to avoid clipping", () => {
    const nearTop = computeFloatingTooltipPosition({
      x: 300,
      y: 16,
      containerWidth: 600,
      containerHeight: 220,
      placement: "top",
      estimatedHeight: 110,
    });
    expect(nearTop.resolvedSide).toBe("bottom");
    expect(nearTop.style.top !== undefined).toBe(true);

    const midBar = computeFloatingTooltipPosition({
      x: 300,
      y: 165,
      containerWidth: 600,
      containerHeight: 220,
      placement: "top",
      estimatedHeight: 110,
    });
    expect(midBar.resolvedSide).toBe("top");
    expect(midBar.style.bottom !== undefined).toBe(true);

    const nearBottom = computeFloatingTooltipPosition({
      x: 300,
      y: 206,
      containerWidth: 600,
      containerHeight: 220,
      placement: "bottom",
      estimatedHeight: 110,
    });
    expect(nearBottom.resolvedSide).toBe("top");
    expect(nearBottom.style.bottom !== undefined).toBe(true);
  });

  test("auto placement falls back to vertical above/below on narrow containers and aboveContainer clamps xPct safely", () => {
    const narrowBottom = computeFloatingTooltipPosition({
      x: 160,
      y: 140,
      containerWidth: 320,
      containerHeight: 200,
      placement: "auto",
      estimatedWidth: 224,
    });
    expect(narrowBottom.resolvedSide).toBe("top");
    expect(narrowBottom.clampedLeft >= 8).toBe(true);
    expect(narrowBottom.clampedRight <= 312).toBe(true);

    const aboveOutOfRange = computeFloatingTooltipPosition({
      xPct: 140,
      aboveContainer: true,
      edgePadding: 0,
      containerWidth: 400,
    });
    expect(aboveOutOfRange.resolvedSide).toBe("top");
    expect(aboveOutOfRange.xPct).toBe(100);
    expect(aboveOutOfRange.style.bottom === undefined).toBe(true);
    expect(String(aboveOutOfRange.style.transform).includes("translateX(-100.00%)")).toBe(true);

    const invalidInputs = computeFloatingTooltipPosition({
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      containerWidth: 0,
      containerHeight: -50,
    });
    expect(JSON.stringify(invalidInputs).includes("NaN")).toBe(false);
    expect(JSON.stringify(invalidInputs).includes("Infinity")).toBe(false);
  });
});
