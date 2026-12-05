import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  collectDockResizeTargets,
  computeNextScrollDownTop,
  computeScrollRemaining,
  EVENT_OPEN_CREATE_ASSET,
  EVENT_OPEN_CREATE_CATEGORY,
  EVENT_OPEN_CREATE_GOAL,
  EVENT_OPEN_CREATE_SUB,
  EVENT_OPEN_CREATE_TIMELINE_TASK,
  EVENT_OPEN_CREATE_VENTURE,
  EVENT_OPEN_SHOCK_PRESET,
  EVENT_OPEN_SYNC_PROXY,
  EVENT_OPEN_VENTURE_QUICK_RECORD,
  executeDockMenuAction,
  executeDockPrimaryAction,
  FloatingQuickDock,
  performDockScrollDown,
  resolveDockMenuActions,
  resolveDockPrimaryAction,
  resolveDockScrollBehavior,
  shouldShowScrollDown,
  shouldShowScrollTop,
  subscribeDockScrollMetrics,
  type DockRoute,
} from "./FloatingQuickDock";

const ALL_NAV_ROUTES: readonly DockRoute[] = [
  "today",
  "ledger",
  "categories",
  "goals",
  "ventures",
  "balance",
  "shock",
  "subs",
  "settings",
];

function withPatchedWindow<T>(
  patch: {
    scrollY?: number;
    innerHeight?: number;
    scrollHeight?: number;
    reducedMotion?: boolean;
    motion?: "expressive" | "subtle" | "reduced";
    onScrollTo?: (opts: ScrollToOptions) => void;
    onDispatch?: (ev: CustomEvent) => void;
  },
  fn: () => T,
): T {
  const g = globalThis as Record<string, unknown>;
  const origWindow = g.window;
  const origDocument = g.document;
  g.window = {
    scrollY: patch.scrollY ?? 0,
    innerHeight: patch.innerHeight ?? 800,
    matchMedia: () => ({ matches: Boolean(patch.reducedMotion) }),
    scrollTo: (opts: ScrollToOptions) => patch.onScrollTo?.(opts),
    dispatchEvent: (ev: CustomEvent) => {
      patch.onDispatch?.(ev);
      return true;
    },
  };
  g.document = {
    documentElement: {
      dataset: { motion: patch.motion },
      scrollHeight: patch.scrollHeight ?? 2400,
    },
  };
  try {
    return fn();
  } finally {
    if (origWindow === undefined) delete g.window;
    else g.window = origWindow;
    if (origDocument === undefined) delete g.document;
    else g.document = origDocument;
  }
}

describe("FloatingQuickDock route context actions", () => {
  test("provides context-matched primary and menu actions for all 9 NAV routes", () => {
    for (const route of ALL_NAV_ROUTES) {
      const primary = resolveDockPrimaryAction(route);
      const menu = resolveDockMenuActions(route);
      expect(primary.label.length > 0).toBe(true);
      expect(menu.length >= 3).toBe(true);
    }

    expect(resolveDockPrimaryAction("today").label).toBe("记一笔");
    expect(resolveDockPrimaryAction("ledger").label).toBe("记一笔");
    expect(resolveDockPrimaryAction("categories")).toEqual({
      kind: "event",
      label: "新建分类",
      eventName: EVENT_OPEN_CREATE_CATEGORY,
    });
    expect(resolveDockPrimaryAction("goals")).toEqual({
      kind: "event",
      label: "新建目标",
      eventName: EVENT_OPEN_CREATE_GOAL,
    });
    expect(resolveDockPrimaryAction("ventures")).toEqual({
      kind: "event",
      label: "记事业收支",
      eventName: EVENT_OPEN_VENTURE_QUICK_RECORD,
      eventDetail: { direction: "expense" },
    });
    expect(resolveDockPrimaryAction("balance")).toEqual({
      kind: "event",
      label: "记资产/负债",
      eventName: EVENT_OPEN_CREATE_ASSET,
    });
    expect(resolveDockPrimaryAction("shock")).toEqual({
      kind: "event",
      label: "压力推演",
      eventName: EVENT_OPEN_SHOCK_PRESET,
      eventDetail: { preset: "stop6" },
    });
    expect(resolveDockPrimaryAction("subs")).toEqual({
      kind: "event",
      label: "新建周期账",
      eventName: EVENT_OPEN_CREATE_SUB,
    });
    expect(resolveDockPrimaryAction("settings")).toEqual({
      kind: "event",
      label: "网络与代理",
      eventName: EVENT_OPEN_SYNC_PROXY,
      eventDetail: { focus: "sync" },
    });
  });

  test("ventures menu includes 记事业支出 / 记事业收入 / 新建项目 and dispatches direction: expense", () => {
    const ventureMenu = resolveDockMenuActions("ventures");
    expect(ventureMenu.map((a) => a.label)).toEqual([
      "记事业支出",
      "记事业收入",
      "新建项目",
      "查看流水明细",
    ]);

    const expenseAction = ventureMenu.find((a) => a.label === "记事业支出");
    const createVentureAction = ventureMenu.find((a) => a.label === "新建项目");
    expect(Boolean(expenseAction)).toBe(true);
    expect(createVentureAction?.eventName).toBe(EVENT_OPEN_CREATE_VENTURE);

    const dispatched: Array<{ type: string; detail: unknown }> = [];
    withPatchedWindow(
      {
        onDispatch: (ev) => dispatched.push({ type: ev.type, detail: ev.detail }),
      },
      () => {
        executeDockMenuAction(expenseAction!, "ventures", {
          onNavigate: () => undefined,
          onOpenSearch: () => undefined,
          onPasteQuickEntry: () => undefined,
          onImportCsv: () => undefined,
        });
      },
    );

    expect(dispatched).toEqual([
      {
        type: EVENT_OPEN_VENTURE_QUICK_RECORD,
        detail: { direction: "expense" },
      },
    ]);
  });

  test("goals and settings contextual actions dispatch expected custom events", () => {
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    withPatchedWindow(
      {
        onDispatch: (ev) => dispatched.push({ type: ev.type, detail: ev.detail }),
      },
      () => {
        const goalsTaskAction = resolveDockMenuActions("goals").find(
          (a) => a.eventName === EVENT_OPEN_CREATE_TIMELINE_TASK,
        );
        expect(Boolean(goalsTaskAction)).toBe(true);
        executeDockMenuAction(goalsTaskAction!, "goals", {
          onNavigate: () => undefined,
          onOpenSearch: () => undefined,
          onPasteQuickEntry: () => undefined,
          onImportCsv: () => undefined,
        });

        const settingsPrimary = resolveDockPrimaryAction("settings");
        executeDockPrimaryAction(settingsPrimary, "settings", () => undefined);
      },
    );

    expect(dispatched).toEqual([
      { type: EVENT_OPEN_CREATE_TIMELINE_TASK, detail: null },
      { type: EVENT_OPEN_SYNC_PROXY, detail: { focus: "sync" } },
    ]);
  });
});

describe("FloatingQuickDock scroll visibility, downward scroll & reduced motion", () => {
  test("computes scrollRemaining and button visibility thresholds accurately", () => {
    const remainingTop = computeScrollRemaining(2400, 800, 0);
    expect(remainingTop).toBe(1600);
    expect(shouldShowScrollDown(remainingTop)).toBe(true);
    expect(shouldShowScrollTop(0, 0)).toBe(false);

    const remainingNearBottom = computeScrollRemaining(2400, 800, 1520);
    expect(remainingNearBottom).toBe(80);
    expect(shouldShowScrollDown(remainingNearBottom)).toBe(false);
    expect(shouldShowScrollTop(1520, 0.95)).toBe(true);
  });

  test("performDockScrollDown advances downward and respects prefers-reduced-motion", () => {
    const smoothCalls: ScrollToOptions[] = [];
    withPatchedWindow(
      {
        scrollY: 100,
        innerHeight: 800,
        scrollHeight: 2400,
        reducedMotion: false,
        onScrollTo: (opts) => smoothCalls.push(opts),
      },
      () => {
        expect(resolveDockScrollBehavior()).toBe("smooth");
        const nextTop = performDockScrollDown();
        expect(nextTop).toBe(100 + Math.round(800 * 0.78));
      },
    );
    expect(smoothCalls).toEqual([{ top: 724, behavior: "smooth" }]);

    const reducedCalls: ScrollToOptions[] = [];
    withPatchedWindow(
      {
        scrollY: 1200,
        innerHeight: 800,
        scrollHeight: 2400,
        reducedMotion: true,
        onScrollTo: (opts) => reducedCalls.push(opts),
      },
      () => {
        expect(resolveDockScrollBehavior()).toBe("auto");
        const nextTop = performDockScrollDown();
        expect(nextTop).toBe(1600);
      },
    );
    expect(reducedCalls).toEqual([{ top: 1600, behavior: "auto" }]);
    expect(computeNextScrollDownTop(1500, 800, 2400)).toBe(1600);
  });

  test("the appearance preference also disables smooth scrolling", () => {
    withPatchedWindow({ motion: "reduced", reducedMotion: false }, () => {
      expect(resolveDockScrollBehavior()).toBe("auto");
    });
  });

  test("renders the contextual action, ellipsis, and mobile dock clearance", () => {
    const venturesHtml = renderToStaticMarkup(
      <FloatingQuickDock
        route="ventures"
        scrollY={400}
        scrollProgress={0.5}
        onNavigate={() => undefined}
        onOpenSearch={() => undefined}
      />,
    );
    expect(venturesHtml.includes('data-testid="floating-quick-dock"')).toBe(true);
    expect(venturesHtml.includes('data-testid="quick-dock-primary-btn"')).toBe(true);
    const primaryButton = venturesHtml.match(/<button\b[^>]*data-testid="quick-dock-primary-btn"[^>]*>/)![0];
    expect(primaryButton.includes("ys-btn-tactile")).toBe(true);
    expect(primaryButton.includes(" bg-primary ")).toBe(true);
    expect(venturesHtml.includes("lucide-ellipsis")).toBe(true);
    expect(venturesHtml.includes("max-md:bottom-[calc(var(--mobile-tabbar-h)+0.75rem)]")).toBe(true);
    expect(venturesHtml.includes("记事业收支")).toBe(true);
    expect(venturesHtml.includes('data-testid="quick-dock-back-to-top"')).toBe(true);
    expect(venturesHtml.includes('aria-hidden="true"')).toBe(true);
  });

  test("subscribeDockScrollMetrics observes documentElement, body, and main, schedules RAF, and updates when lazy route content grows", () => {
    const g = globalThis as Record<string, unknown>;
    const origWindow = g.window;
    const origDocument = g.document;
    const origResizeObserver = g.ResizeObserver;

    const docEl = { scrollHeight: 800 } as unknown as Element & { scrollHeight: number };
    const bodyEl = { tagName: "BODY" } as unknown as Element;
    const mainEl = { tagName: "MAIN" } as unknown as Element;

    expect(
      collectDockResizeTargets({
        documentElement: docEl,
        body: bodyEl,
        querySelector: () => null,
      }),
    ).toEqual([docEl, bodyEl]);

    const observedTargets: Element[] = [];
    const state: {
      resizeCallback: (() => void) | null;
      disconnected: boolean;
      rafCallback: (() => void) | null;
      cancelledRafId: number | null;
    } = {
      resizeCallback: null,
      disconnected: false,
      rafCallback: null,
      cancelledRafId: null,
    };

    g.ResizeObserver = class MockResizeObserver {
      constructor(cb: () => void) {
        state.resizeCallback = cb;
      }
      observe(target: Element) {
        observedTargets.push(target);
      }
      disconnect() {
        state.disconnected = true;
      }
    };

    g.window = {
      scrollY: 0,
      innerHeight: 800,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      requestAnimationFrame: (cb: () => void) => {
        state.rafCallback = cb;
        return 77;
      },
      cancelAnimationFrame: (id: number) => {
        state.cancelledRafId = id;
      },
    };
    g.document = {
      documentElement: docEl,
      body: bodyEl,
      querySelector: (selector: string) => (selector === "main" ? mainEl : null),
    };

    const readings: number[] = [];
    try {
      const cleanup = subscribeDockScrollMetrics((remaining) => readings.push(remaining));
      expect(observedTargets).toEqual([docEl, bodyEl, mainEl]);
      expect(readings).toEqual([0]);
      expect(shouldShowScrollDown(readings[readings.length - 1]!)).toBe(false);

      // Simulate lazy route chunk mounting and growing body/main height before next RAF / ResizeObserver tick
      docEl.scrollHeight = 1950;
      state.rafCallback?.();
      expect(readings[readings.length - 1]).toBe(1150);
      expect(shouldShowScrollDown(readings[readings.length - 1]!)).toBe(true);

      // Subsequent growth triggers ResizeObserver
      docEl.scrollHeight = 2400;
      state.resizeCallback?.();
      expect(readings[readings.length - 1]).toBe(1600);

      cleanup();
      expect(state.disconnected).toBe(true);
      expect(state.cancelledRafId).toBe(null);

      // Unmounting before RAF fires cancels the pending frame
      const pendingCleanup = subscribeDockScrollMetrics(() => undefined);
      pendingCleanup();
      expect(state.cancelledRafId).toBe(77);
    } finally {
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
      if (origDocument === undefined) delete g.document;
      else g.document = origDocument;
      if (origResizeObserver === undefined) delete g.ResizeObserver;
      else g.ResizeObserver = origResizeObserver;
    }
  });
});
