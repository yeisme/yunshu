import { describe, expect, test } from "bun:test";
import { resolveActiveAnchorId, type AnchorRectMap, type PageAnchorItem } from "./page-anchors";

const SAMPLE_ANCHORS: PageAnchorItem[] = [
  { id: "sec-overview", label: "概览" },
  { id: "sec-trend", label: "趋势" },
  { id: "sec-breakdown", label: "明细" },
];

describe("resolveActiveAnchorId", () => {
  test("returns null when anchors list is empty", () => {
    expect(resolveActiveAnchorId([], {}, 0, 1200, 800)).toBe(null);
  });

  test("returns first anchor at top of page", () => {
    const rects: AnchorRectMap = {
      "sec-overview": { top: 80 },
      "sec-trend": { top: 420 },
      "sec-breakdown": { top: 880 },
    };
    expect(resolveActiveAnchorId(SAMPLE_ANCHORS, rects, 0, 1800, 900)).toBe("sec-overview");
  });

  test("activates the last section whose top crossed thresholdTop while scrolling", () => {
    const rects: AnchorRectMap = {
      "sec-overview": { top: -260 },
      "sec-trend": { top: 112 },
      "sec-breakdown": { top: 540 },
    };
    expect(resolveActiveAnchorId(SAMPLE_ANCHORS, rects, 380, 2000, 900)).toBe("sec-trend");
  });

  test("snaps to last valid anchor when scrolled to bottom of a scrollable document", () => {
    const rects: AnchorRectMap = {
      "sec-overview": { top: -820 },
      "sec-trend": { top: -240 },
      "sec-breakdown": { top: 260 },
    };
    expect(resolveActiveAnchorId(SAMPLE_ANCHORS, rects, 1085, 2000, 900)).toBe("sec-breakdown");
  });

  test("does not falsely snap to last anchor on short non-scrollable pages", () => {
    const rects: AnchorRectMap = {
      "sec-overview": { top: 80 },
      "sec-trend": { top: 340 },
      "sec-breakdown": { top: 620 },
    };
    expect(resolveActiveAnchorId(SAMPLE_ANCHORS, rects, 0, 820, 900)).toBe("sec-overview");
  });

  test("gracefully skips anchors missing from DOM rects and falls back if none mounted", () => {
    const partial: AnchorRectMap = {
      "sec-overview": { top: -180 },
      "sec-breakdown": { top: 130 },
    };
    expect(resolveActiveAnchorId(SAMPLE_ANCHORS, partial, 250, 2000, 900)).toBe("sec-breakdown");
    expect(resolveActiveAnchorId(SAMPLE_ANCHORS, {}, 250, 2000, 900)).toBe("sec-overview");
  });
});
