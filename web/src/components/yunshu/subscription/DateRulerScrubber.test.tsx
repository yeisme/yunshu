import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { createScrubChannel, type ScrubFrame } from "./scrub-channel";
import { animateRulerDayJump, DateRulerScrubber } from "./DateRulerScrubber";

function withRafHarness<T>(
  mode: "expressive" | "subtle" | "reduced",
  fn: (ctrl: {
    step: (now: number) => boolean;
    drain: (stepMs?: number, maxSteps?: number) => number;
    pendingCount: () => number;
    cancelledCount: () => number;
  }) => T,
  opts: { systemReduce?: boolean } = {},
): T {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevRaf = g.requestAnimationFrame;
  const prevCancel = g.cancelAnimationFrame;

  let nextId = 1;
  let cancelled = 0;
  const queue = new Map<number, FrameRequestCallback>();
  const raf = (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  const cancel = (id: number) => {
    if (queue.delete(id)) cancelled++;
  };

  g.window = {
    matchMedia: () => ({
      matches: Boolean(opts.systemReduce),
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    requestAnimationFrame: raf,
    cancelAnimationFrame: cancel,
  };
  g.document = {
    documentElement: {
      dataset: { motion: mode },
    },
  };
  g.requestAnimationFrame = raf;
  g.cancelAnimationFrame = cancel;

  let clock = 0;
  const step = (now: number) => {
    const entries = [...queue.entries()];
    if (entries.length === 0) return false;
    queue.clear();
    for (const [, cb] of entries) cb(now);
    return true;
  };
  const drain = (stepMs = 16, maxSteps = 120) => {
    let ticks = 0;
    while (ticks < maxSteps && queue.size > 0) {
      clock += stepMs;
      step(clock);
      ticks++;
    }
    return ticks;
  };

  try {
    return fn({
      step,
      drain,
      pendingCount: () => queue.size,
      cancelledCount: () => cancelled,
    });
  } finally {
    g.window = prevWin;
    g.document = prevDoc;
    g.requestAnimationFrame = prevRaf;
    g.cancelAnimationFrame = prevCancel;
  }
}

test("both directions publish continuous positions; duplicate days snap to their first ticket and unsubscribed views stay quiet", () => {
  const c = createScrubChannel([1, 4, 4, 10]);
  const visits: number[] = [];
  const unsubscribe = c.subscribe((f) => visits.push(f.index));
  c.index(0.5);
  expect(c.get()).toEqual({ index: 0.5, day: 2.5, settled: false });
  c.day(4);
  c.day(7);
  expect(visits).toEqual([0.5, 1, 2.5]);
  expect(c.stops).toEqual([1, 4, 10]);
  unsubscribe();
  c.index(2, true);
  expect(visits.length).toBe(3);
  expect(c.get()).toEqual({ index: 2, day: 4, settled: true });
  let cancelled = 0;
  c.claim(() => {
    cancelled++;
  });
  c.claim(() => {});
  expect(cancelled).toBe(1);
});
test("ruler exposes ticket index, native amount and business countdown; reuses a bounded eleven-day tick window", () => {
  const ticket: DeckTicket = {
    key: "m:2026-12-10",
    subscription_id: "m",
    merchant_name: "Claude",
    plan_name: "Max",
    date: "2026-12-10",
    dayOffset: 6,
    amount_minor: 12499,
    currency: "USD",
    kind: "renewal",
    billing_period: "monthly",
    price_up: false,
    account_id: null,
    is_forecast: true,
  };
  const html = renderToStaticMarkup(
    <ThemeProvider>
      <DateRulerScrubber
        asOf="2026-12-04"
        selected={1}
        tickets={[ticket, { ...ticket, key: "m2:2026-12-10" }]}
        channel={createScrubChannel([6, 6])}
        onCommit={() => {}}
      />
    </ThemeProvider>,
  );
  expect(html.includes('aria-valuenow="1"')).toBe(true);
  expect(html.includes('aria-valuetext="12月10日 周四 · Claude · USD 124.99 · 6 天后"')).toBe(true);
  expect(html.includes('data-mobile-scroll="subs-date-ruler"')).toBe(true);
  expect(html.includes('data-surface="paper"')).toBe(true);
  expect(html.includes('data-surface="sky"')).toBe(false);
  expect((html.match(/class="ys-ruler-tick"/g) ?? []).length).toBe(41);
  expect(html.includes('data-testid="subs-ruler-multi-strip"')).toBe(true);
  expect(html.includes('data-testid="subs-ruler-multi-badge-6"')).toBe(true);
  expect(html.includes('data-count="2"')).toBe(true);
  expect(html.includes("×2")).toBe(true);
});

test("ruler renders count badge for multi-bill ticks (count >= 2) and omits strip when all days have a single bill", () => {
  const mk = (id: string, merchant: string, date: string, dayOffset: number): DeckTicket => ({
    key: `${id}:${date}`,
    subscription_id: id,
    merchant_name: merchant,
    plan_name: null,
    date,
    dayOffset,
    amount_minor: 5900,
    currency: "CNY",
    kind: "renewal",
    billing_period: "monthly",
    price_up: false,
    account_id: null,
    is_forecast: true,
  });
  const multi = [
    mk("cmcc", "中国移动", "2026-12-01", 1),
    mk("unicom", "中国联通", "2026-12-01", 1),
    mk("rn", "RackNerd VPS（洛杉矶）", "2026-12-01", 1),
    mk("ali", "阿里云", "2026-12-02", 2),
    mk("bwh", "搬瓦工 VPS（CN2 GIA）", "2026-12-02", 2),
    mk("solo", "网易云音乐", "2026-12-03", 3),
  ];
  const multiHtml = renderToStaticMarkup(
    <ThemeProvider>
      <DateRulerScrubber
        asOf="2026-11-30"
        selected={0}
        tickets={multi}
        channel={createScrubChannel(multi.map((t) => t.dayOffset))}
        onCommit={() => {}}
      />
    </ThemeProvider>,
  );
  expect(multiHtml.includes('data-testid="subs-ruler-multi-badge-1"')).toBe(true);
  expect(multiHtml.includes("×3")).toBe(true);
  expect(multiHtml.includes('data-testid="subs-ruler-multi-badge-2"')).toBe(true);
  expect(multiHtml.includes("×2")).toBe(true);
  expect(multiHtml.includes('data-testid="subs-ruler-multi-badge-3"')).toBe(false);

  const singleOnly = [mk("cmcc", "中国移动", "2026-12-01", 1), mk("solo", "网易云音乐", "2026-12-03", 3)];
  const singleHtml = renderToStaticMarkup(
    <ThemeProvider>
      <DateRulerScrubber
        asOf="2026-11-30"
        selected={0}
        tickets={singleOnly}
        channel={createScrubChannel(singleOnly.map((t) => t.dayOffset))}
        onCommit={() => {}}
      />
    </ThemeProvider>,
  );
  expect(singleHtml.includes('data-testid="subs-ruler-multi-strip"')).toBe(false);
});

test("channel.animateTo publishes intermediate continuous frames before settling and firing onComplete, and snaps immediately under reduced motion", () => {
  const days = [1, 3, 5, 8, 12, 16, 20, 25];

  withRafHarness("expressive", ({ drain }) => {
    const c = createScrubChannel(days);
    const frames: ScrubFrame[] = [];
    const completed: number[] = [];
    c.subscribe((f) => frames.push(f));

    c.animateTo(5, { onComplete: (idx) => completed.push(idx) });
    expect(c.get().settled).toBe(false);
    expect(c.target()).toBe(5);

    const ticks = drain(16);
    expect(ticks > 4).toBe(true);
    const intermediate = frames.filter((f) => !f.settled);
    expect(intermediate.length > 2).toBe(true);
    expect(intermediate.some((f) => f.index > 0 && f.index < 5)).toBe(true);
    expect(c.get()).toEqual({ index: 5, day: 16, settled: true });
    expect(completed).toEqual([5]);
  });

  withRafHarness("subtle", ({ drain }) => {
    const c = createScrubChannel(days);
    const frames: ScrubFrame[] = [];
    const completed: number[] = [];
    c.subscribe((f) => frames.push(f));

    c.animateTo(4, { onComplete: (idx) => completed.push(idx) });
    drain(20);
    const intermediate = frames.filter((f) => !f.settled);
    expect(intermediate.length > 2).toBe(true);
    expect(intermediate.every((f) => f.index >= 0 && f.index <= 4)).toBe(true);
    expect(c.get()).toEqual({ index: 4, day: 12, settled: true });
    expect(completed).toEqual([4]);
  });

  withRafHarness("reduced", ({ pendingCount }) => {
    const c = createScrubChannel(days);
    const frames: ScrubFrame[] = [];
    const completed: number[] = [];
    c.subscribe((f) => frames.push(f));

    c.animateTo(6, { onComplete: (idx) => completed.push(idx) });
    expect(pendingCount()).toBe(0);
    expect(frames).toEqual([{ index: 6, day: 20, settled: true }]);
    expect(c.get()).toEqual({ index: 6, day: 20, settled: true });
    expect(completed).toEqual([6]);
  });

  withRafHarness(
    "expressive",
    ({ pendingCount }) => {
      const c = createScrubChannel(days);
      const completed: number[] = [];
      c.animateTo(3, { onComplete: (idx) => completed.push(idx) });
      expect(pendingCount()).toBe(0);
      expect(c.get()).toEqual({ index: 3, day: 8, settled: true });
      expect(completed).toEqual([3]);
    },
    { systemReduce: true },
  );
});

test("rapid second animateTo cancels the first animation cleanly without double-committing, and ruler day jump glides & cycles multi-bill days", () => {
  const days = [1, 4, 4, 4, 10, 15, 22];

  withRafHarness("expressive", ({ step, drain, cancelledCount }) => {
    const c = createScrubChannel(days);
    const firstCommits: number[] = [];
    const secondCommits: number[] = [];
    const frames: ScrubFrame[] = [];
    c.subscribe((f) => frames.push(f));

    c.animateTo(6, { onComplete: (idx) => firstCommits.push(idx) });
    step(16);
    step(48);
    step(96);
    const midFlight = c.get().index;
    expect(midFlight > 0 && midFlight < 6).toBe(true);
    expect(firstCommits).toEqual([]);

    c.animateTo(1, { onComplete: (idx) => secondCommits.push(idx) });
    expect(cancelledCount() >= 1).toBe(true);
    expect(c.target()).toBe(1);

    drain(16);
    expect(firstCommits).toEqual([]);
    expect(secondCommits).toEqual([1]);
    expect(c.get()).toEqual({ index: 1, day: 4, settled: true });
  });

  withRafHarness("expressive", ({ drain }) => {
    const tickets = days.map((dayOffset) => ({ dayOffset }));
    const c = createScrubChannel(days);
    const committed: number[] = [];
    const visitedDays: number[] = [];
    c.subscribe((f) => {
      if (!f.settled) visitedDays.push(f.day);
    });

    // Jump across days to day 4 (first ticket index 1)
    animateRulerDayJump(c, tickets, 4, (idx) => committed.push(idx), true);
    drain(16);
    expect(visitedDays.some((d) => d > 1 && d < 4)).toBe(true);
    expect(committed).toEqual([1]);

    // Clicking the same multi-bill day badge again smoothly cycles to ticket index 2
    const sameDayIndices: number[] = [];
    c.subscribe((f) => {
      if (!f.settled) sameDayIndices.push(f.index);
    });
    animateRulerDayJump(c, tickets, 4, (idx) => committed.push(idx), true);
    drain(16);
    expect(sameDayIndices.some((i) => i > 1 && i < 2)).toBe(true);
    expect(committed).toEqual([1, 2]);
  });
});
