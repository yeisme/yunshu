import { describe, expect, test } from "bun:test";
import {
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
