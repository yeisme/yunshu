import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LedgerDay } from "@/lib/derive/ledger";
import { ThemeProvider } from "@/lib/theme";
import {
  analyzeLedgerDailyBreakAxis,
  LedgerDailyChart,
  resolveEffectivePlotHeight,
  shouldShowLedgerDailyTick,
} from "./LedgerCharts";
import {
  computeTickInterval,
  isChartInteractiveControlTarget,
  normalizeContainerSize,
  observeElementSize,
  useContainerSize,
} from "./shared";

function renderWithTheme(node: ReactNode): string {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevGetComputedStyle = g.getComputedStyle;
  g.window = {
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    clearTimeout,
    setTimeout,
  };
  g.document = {
    documentElement: {
      classList: { toggle: () => false },
      style: { colorScheme: "", setProperty: () => {}, removeProperty: () => {} },
      dataset: {},
    },
  };
  g.getComputedStyle = () => ({ getPropertyValue: () => "" });
  try {
    return renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);
  } finally {
    g.window = prevWin;
    g.document = prevDoc;
    g.getComputedStyle = prevGetComputedStyle;
  }
}

function assertSafeMarkup(html: string) {
  expect(html.includes("NaN")).toBe(false);
  expect(html.includes("Infinity")).toBe(false);
  expect(html.includes("undefined")).toBe(false);
}

function makeDay(index: number, confirmedMinor: number, overrides: Partial<LedgerDay> = {}): LedgerDay {
  const base = new Date(Date.UTC(2026, 8, 1 + index));
  const y = base.getUTCFullYear();
  const m = String(base.getUTCMonth() + 1).padStart(2, "0");
  const d = String(base.getUTCDate()).padStart(2, "0");
  return {
    date: overrides.date ?? `${y}-${m}-${d}`,
    state: overrides.state ?? (confirmedMinor !== 0 ? "observed" : "no_record"),
    confirmed_minor: confirmedMinor,
    pending_minor: overrides.pending_minor ?? 0,
    count: overrides.count ?? (confirmedMinor !== 0 ? 2 : 0),
  };
}

function make90DayRentSeries(): { days: LedgerDay[]; averageMinor: number } {
  const spikeIndices = new Set([5, 35, 65]);
  const days: LedgerDay[] = [];
  let sum = 0;
  let covered = 0;
  for (let i = 0; i < 90; i += 1) {
    if (spikeIndices.has(i)) {
      days.push(makeDay(i, 380000, { count: 1 }));
      sum += 380000;
      covered += 1;
    } else if (i % 13 === 0) {
      days.push(makeDay(i, 0, { state: "no_record", count: 0 }));
      covered += 1;
    } else {
      const minor = 4500 + ((i * 2900) % 21000);
      days.push(makeDay(i, minor, { count: 3 }));
      sum += minor;
      covered += 1;
    }
  }
  return { days, averageMinor: Math.round(sum / covered) };
}

describe("useContainerSize & observeElementSize", () => {
  test("normalizeContainerSize rounds finite values, clamps negatives to 0, and rejects non-finite inputs", () => {
    expect(normalizeContainerSize(640.4, 379.6)).toEqual({ width: 640, height: 380 });
    expect(normalizeContainerSize(-12, -4)).toEqual({ width: 0, height: 0 });
    expect(normalizeContainerSize(Number.NaN, 300)).toBe(null);
    expect(normalizeContainerSize(600, Number.POSITIVE_INFINITY)).toBe(null);
  });

  test("observeElementSize measures initial rect, tracks ResizeObserver width+height updates, and disconnects cleanly", () => {
    const g = globalThis as Record<string, unknown>;
    const prevRO = g.ResizeObserver;
    type ResizeCb = (entries: Array<{ contentRect: { width: number; height: number } }>) => void;
    let observedTarget: unknown = null;
    let disconnected = false;
    const listeners: ResizeCb[] = [];

    class MockResizeObserver {
      constructor(cb: ResizeCb) {
        listeners.push(cb);
      }
      observe(target: unknown) {
        observedTarget = target;
      }
      disconnect() {
        disconnected = true;
      }
    }

    g.ResizeObserver = MockResizeObserver;
    try {
      const fakeEl = {
        getBoundingClientRect: () => ({ width: 612.4, height: 368.7 }) as DOMRect,
      };
      const seen: Array<{ width: number; height: number }> = [];
      const cleanup = observeElementSize(fakeEl, (sz) => seen.push(sz));

      expect(observedTarget).toBe(fakeEl);
      expect(seen).toEqual([{ width: 612, height: 369 }]);

      const fireResize = listeners[0];
      expect(typeof fireResize).toBe("function");
      fireResize?.([{ contentRect: { width: 720.2, height: 410.8 } }]);
      expect(seen).toEqual([
        { width: 612, height: 369 },
        { width: 720, height: 411 },
      ]);

      // Non-finite entry is ignored safely
      fireResize?.([{ contentRect: { width: Number.NaN, height: 400 } }]);
      expect(seen.length).toBe(2);

      cleanup();
      expect(disconnected).toBe(true);
    } finally {
      g.ResizeObserver = prevRO;
    }
  });

  test("observeElementSize falls back cleanly when ResizeObserver is unavailable", () => {
    const g = globalThis as Record<string, unknown>;
    const prevRO = g.ResizeObserver;
    g.ResizeObserver = undefined;
    try {
      const seen: Array<{ width: number; height: number }> = [];
      const cleanup = observeElementSize(
        { getBoundingClientRect: () => ({ width: 500, height: 280 }) as DOMRect },
        (sz) => seen.push(sz),
      );
      expect(seen).toEqual([{ width: 500, height: 280 }]);
      cleanup();
      expect(seen.length).toBe(1);
    } finally {
      g.ResizeObserver = prevRO;
    }
  });

  test("useContainerSize renders safely during SSR with zero initial dimensions", () => {
    function Probe() {
      const [ref, size] = useContainerSize<HTMLDivElement>();
      return (
        <div ref={ref} data-w={size.width} data-h={size.height}>
          {size.width}x{size.height}
        </div>
      );
    }
    const html = renderToStaticMarkup(<Probe />);
    expect(html.includes('data-w="0"')).toBe(true);
    expect(html.includes('data-h="0"')).toBe(true);
  });
});

describe("isChartInteractiveControlTarget", () => {
  test("distinguishes native interactive controls from SVG plot surfaces", () => {
    const buttonTarget = { closest: (sel: string) => (sel.includes("button") ? {} : null) } as unknown as EventTarget;
    const svgBarTarget = { closest: () => null } as unknown as EventTarget;

    expect(isChartInteractiveControlTarget(buttonTarget)).toBe(true);
    expect(isChartInteractiveControlTarget(svgBarTarget)).toBe(false);
    expect(isChartInteractiveControlTarget(null)).toBe(false);
  });
});

describe("resolveEffectivePlotHeight", () => {
  test("fills measured card height within [max(height, 240), 440] when fill=true and preserves height when fill=false", () => {
    expect(resolveEffectivePlotHeight(220, 380, false)).toBe(220);
    expect(resolveEffectivePlotHeight(220, 0, true)).toBe(240);
    expect(resolveEffectivePlotHeight(220, 368, true)).toBe(368);
    expect(resolveEffectivePlotHeight(220, 620, true)).toBe(440);
    expect(resolveEffectivePlotHeight(300, 260, true)).toBe(300);
    expect(resolveEffectivePlotHeight(Number.NaN, Number.POSITIVE_INFINITY, true)).toBe(240);
    expect(resolveEffectivePlotHeight(-10, -20, false)).toBe(220);
  });
});

describe("shouldShowLedgerDailyTick (90d rightmost X-axis anti-collision)", () => {
  test("skips penultimate regular tick (index 88 / 11-29) when it falls too close to final tick (index 89 / 11-30)", () => {
    // At plotWidth = 630, computeTickInterval(90, 630, 46, 68) === 7 (step = 8):
    // 88 % 8 === 0 used to collide directly with final tick 89 ("11-29" + "11-30" => "111290").
    const xInterval = computeTickInterval(90, 630, 46, 68);
    expect(xInterval).toBe(7);
    expect(shouldShowLedgerDailyTick(80, 90, xInterval)).toBe(true);
    expect(shouldShowLedgerDailyTick(88, 90, xInterval)).toBe(false);
    expect(shouldShowLedgerDailyTick(89, 90, xInterval)).toBe(true);
  });

  test("guarantees zero label collision near the final tick across 320px..1440px widths for 30d/60d/90d", () => {
    for (const total of [30, 60, 90]) {
      const lastIdx = total - 1;
      for (let width = 320; width <= 1440; width += 10) {
        const xInterval = computeTickInterval(total, width, 46, 68);
        const shown: number[] = [];
        for (let idx = 0; idx < total; idx += 1) {
          if (shouldShowLedgerDailyTick(idx, total, xInterval)) shown.push(idx);
        }
        expect(shown[0]).toBe(0);
        expect(shown[shown.length - 1]).toBe(lastIdx);

        if (xInterval > 0) {
          const minFinalGap = Math.max(2, Math.floor((xInterval + 1) * 0.65));
          const penultimate = shown[shown.length - 2]!;
          expect(lastIdx - penultimate > minFinalGap).toBe(true);
        }

        const innerW = Math.max(60, width - 58 - 16);
        const slotW = innerW / total;
        for (let i = 1; i < shown.length; i += 1) {
          const pxGap = (shown[i]! - shown[i - 1]!) * slotW;
          expect(pxGap >= 32).toBe(true);
        }
      }
    }

    // When xInterval === 0 (e.g. 7-day window on desktop), all days fit and remain shown
    for (let idx = 0; idx < 7; idx += 1) {
      expect(shouldShowLedgerDailyTick(idx, 7, 0)).toBe(true);
    }
  });
});

describe("analyzeLedgerDailyBreakAxis", () => {
  test("detects 90-day rent spikes (3 x ¥3,800) while keeping average line comfortably inside break cap", () => {
    const { days, averageMinor } = make90DayRentSeries();
    const result = analyzeLedgerDailyBreakAxis(days, { averageMinor });

    expect(result.hasOutliers).toBe(true);
    expect(result.outlierIndices).toEqual([5, 35, 65]);
    expect(result.peakIndex).toBe(5);
    expect(result.peakTotalMinor).toBe(380000);
    expect(result.p90Yuan > 0 && result.p90Yuan < 300).toBe(true);
    expect(result.breakCapYuan < 1000).toBe(true);
    expect(result.breakCapYuan > averageMinor / 100).toBe(true);
  });

  test("detects single extreme spike in a 14-day window", () => {
    const days: LedgerDay[] = Array.from({ length: 14 }, (_, i) =>
      makeDay(i, i === 6 ? 380000 : 8000 + i * 1000),
    );
    const result = analyzeLedgerDailyBreakAxis(days, { averageMinor: 39000 });
    expect(result.hasOutliers).toBe(true);
    expect(result.outlierIndices).toEqual([6]);
    expect(result.peakIndex).toBe(6);
  });

  test("does not trigger break-axis for smooth spending without extreme spikes", () => {
    const days: LedgerDay[] = Array.from({ length: 30 }, (_, i) =>
      makeDay(i, 6000 + ((i * 3100) % 22000)),
    );
    const result = analyzeLedgerDailyBreakAxis(days, { averageMinor: 16500 });
    expect(result.hasOutliers).toBe(false);
    expect(result.outlierIndices).toEqual([]);
  });

  test("handles sparse (<4 active days), all-gap, negative refund, and muted-series cases safely", () => {
    const sparse = [makeDay(0, 5000), makeDay(1, 6000), makeDay(2, 380000)];
    expect(analyzeLedgerDailyBreakAxis(sparse).hasOutliers).toBe(false);

    const allGap = Array.from({ length: 10 }, (_, i) => makeDay(i, 0, { state: "gap", count: 0 }));
    expect(analyzeLedgerDailyBreakAxis(allGap).hasOutliers).toBe(false);

    const withRefund = [
      makeDay(0, -12000),
      makeDay(1, 5000),
      makeDay(2, 6000),
      makeDay(3, 7000),
      makeDay(4, 380000),
    ];
    expect(analyzeLedgerDailyBreakAxis(withRefund).hasOutliers).toBe(true);

    // When confirmed is muted and no pending spikes exist, break-axis turns off
    const { days } = make90DayRentSeries();
    expect(
      analyzeLedgerDailyBreakAxis(days, { showConfirmed: false, showPending: true }).hasOutliers,
    ).toBe(false);

    // Pending spike triggers break-axis when showPending=true
    const pendingSpikeDays: LedgerDay[] = Array.from({ length: 10 }, (_, i) =>
      makeDay(i, 8000, { pending_minor: i === 4 ? 420000 : 0 }),
    );
    expect(analyzeLedgerDailyBreakAxis(pendingSpikeDays, { showPending: true }).hasOutliers).toBe(true);
    expect(analyzeLedgerDailyBreakAxis(pendingSpikeDays, { showPending: false }).hasOutliers).toBe(false);
  });
});

describe("LedgerDailyChart rendering & zero-void contracts", () => {
  test("renders 90-day rent spike chart in break-axis mode by default with full-height plot host, break marks, and peak badge", () => {
    const { days, averageMinor } = make90DayRentSeries();
    const html = renderWithTheme(
      <LedgerDailyChart fill days={days} average={averageMinor} />,
    );
    assertSafeMarkup(html);

    // Zero white-void flex-1 bottom pinning
    expect(html.includes("items-end")).toBe(false);
    expect(html.includes('data-testid="ledger-daily-plot-host"')).toBe(true);
    expect(html.includes("min-h-[240px] flex-1")).toBe(true);
    expect(html.includes("absolute inset-0")).toBe(true);
    expect(html.includes('viewBox="0 0 600 240"')).toBe(true);

    // Break-axis active by default with 断轴缩放 | 原比例 toggle
    expect(html.includes('data-scale-mode="break"')).toBe(true);
    expect(html.includes('data-testid="ledger-daily-scale-toggle"')).toBe(true);
    expect(html.includes('aria-pressed="true"')).toBe(true);
    expect(html.includes("断轴缩放")).toBe(true);
    expect(html.includes("原比例")).toBe(true);

    // 3 truncated rent bars get diagonal break marks + 1 peak badge ¥3,800 ↗
    const breakMarkCount = html.match(/data-axis-break-mark="true"/g)?.length ?? 0;
    expect(breakMarkCount).toBe(3);
    expect(html.includes('data-testid="ledger-daily-peak-badge"')).toBe(true);
    expect(html.includes("¥3,800 ↗")).toBe(true);
    // Compressed Y axis should NOT stretch up to ¥4,000
    expect(html.includes("¥4,000")).toBe(false);

    // Average label has right padding & nowrap protection against clipping
    expect(html.includes("pr-1")).toBe(true);
    expect(html.includes("覆盖日均")).toBe(true);
    expect(html.includes("whitespace-nowrap")).toBe(true);

    // 90-day X-axis labels preserve final date ("11-29" in make90DayRentSeries starting 09-01) with >= 32px gap
    const xTicks = Array.from(
      html.matchAll(/<text[^>]*data-axis="x-tick"[^>]*data-tick-index="(\d+)"[^>]*x="([\d.]+)"[^>]*>([^<]+)<\/text>/g),
    ).map((m) => ({ idx: Number(m[1]), x: Number(m[2]), label: m[3]! }));
    expect(xTicks.length >= 5).toBe(true);
    expect(xTicks[xTicks.length - 1]?.idx).toBe(89);
    for (let i = 1; i < xTicks.length; i += 1) {
      expect(xTicks[i]!.x - xTicks[i - 1]!.x >= 32).toBe(true);
    }
  });

  test("switches cleanly to linear (原比例) mode without break marks or peak badge", () => {
    const { days, averageMinor } = make90DayRentSeries();
    const html = renderWithTheme(
      <LedgerDailyChart fill days={days} average={averageMinor} initialScaleMode="linear" />,
    );
    assertSafeMarkup(html);

    expect(html.includes('data-scale-mode="linear"')).toBe(true);
    expect(html.includes('data-testid="ledger-daily-scale-toggle"')).toBe(true);
    expect(html.includes('data-axis-break-mark="true"')).toBe(false);
    expect(html.includes('data-testid="ledger-daily-peak-badge"')).toBe(false);
    expect(html.includes("¥4,000")).toBe(true);
  });

  test("omits break-axis toggle when there are no extreme outliers", () => {
    const smoothDays: LedgerDay[] = Array.from({ length: 30 }, (_, i) =>
      makeDay(i, 7500 + ((i * 2100) % 14000)),
    );
    const html = renderWithTheme(<LedgerDailyChart fill days={smoothDays} average={14500} />);
    assertSafeMarkup(html);

    expect(html.includes('data-scale-mode="linear"')).toBe(true);
    expect(html.includes('data-testid="ledger-daily-scale-toggle"')).toBe(false);
    expect(html.includes('data-axis-break-mark="true"')).toBe(false);
  });

  test("anchors floating hover tooltip accurately on truncated spike bars without clipping off the top", () => {
    const { days, averageMinor } = make90DayRentSeries();
    const html = renderWithTheme(
      <LedgerDailyChart fill days={days} average={averageMinor} initialHoveredIndex={5} />,
    );
    assertSafeMarkup(html);

    expect(html.includes('data-testid="ledger-daily-floating-tooltip"')).toBe(true);
    // Tall truncated bar sits at padT, so tooltip flips to bottom inside the plot
    expect(html.includes('data-tooltip-side="bottom"')).toBe(true);
    expect(html.includes("¥3,800.00")).toBe(true);
    expect(html.includes("峰值已断轴")).toBe(true);
  });

  test("handles empty, all-gap, sparse (<3 active), and ready=false states cleanly", () => {
    const emptyHtml = renderWithTheme(<LedgerDailyChart fill days={[]} average={null} />);
    assertSafeMarkup(emptyHtml);
    expect(emptyHtml.includes("无数据")).toBe(true);

    const sparseHtml = renderWithTheme(
      <LedgerDailyChart fill days={[makeDay(0, 12000), makeDay(1, 0), makeDay(2, 8500)]} average={6833} />,
    );
    assertSafeMarkup(sparseHtml);
    expect(sparseHtml.includes('data-sparse-tier="too_sparse"')).toBe(true);

    const { days, averageMinor } = make90DayRentSeries();
    const notReadyHtml = renderWithTheme(
      <LedgerDailyChart ready={false} fill days={days} average={averageMinor} />,
    );
    assertSafeMarkup(notReadyHtml);
    expect(notReadyHtml.includes('data-testid="ledger-daily-plot-host"')).toBe(true);
    expect(notReadyHtml.includes('role="img"')).toBe(false);
  });

  test("source code has zero flex-1 items-end white-void trap and zero hardcoded hex colors", () => {
    const ledgerSrc = readFileSync(fileURLToPath(new URL("./LedgerCharts.tsx", import.meta.url)), "utf8");
    const sharedSrc = readFileSync(fileURLToPath(new URL("./shared.tsx", import.meta.url)), "utf8");

    expect(ledgerSrc.includes("flex-1 items-end")).toBe(false);
    expect(ledgerSrc.includes("items-end flex-1")).toBe(false);

    // Verify no hardcoded hex literals in LedgerCharts.tsx or shared.tsx
    const hexPattern = /#[\da-f]{3,8}\b/gi;
    expect(ledgerSrc.match(hexPattern)).toBe(null);
    expect(sharedSrc.match(hexPattern)).toBe(null);
  });
});
