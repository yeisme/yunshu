import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  TopbarSubnavProvider,
  TopbarSubnavSetterContext,
  TopbarSubnavSlot,
  TopbarSubnavStateContext,
  itemsFingerprint,
  reconcileTopbarSubnavState,
  useTopbarSubnav,
  type TopbarSubnavItem,
  type TopbarSubnavState,
} from "./topbar-slot";

const ITEMS: readonly TopbarSubnavItem[] = [
  { id: "subs", label: "订阅与周期账", testId: "seg-subs" },
  { id: "loans", label: "账单与分期计划", testId: "seg-loans" },
  { id: "goals", label: "储蓄目标", badge: 3, testId: "seg-goals" },
];

describe("topbar-slot separated contexts & non-looping registration", () => {
  test("state and setter live in distinct contexts so setState updates never re-trigger useTopbarSubnav", () => {
    expect(TopbarSubnavStateContext === (TopbarSubnavSetterContext as unknown)).toBe(false);

    const src = readFileSync(fileURLToPath(new URL("./topbar-slot.tsx", import.meta.url)), "utf8");
    const hookBody = src.slice(src.indexOf("export function useTopbarSubnav"), src.indexOf("export function TopbarSubnavSlot"));
    // useTopbarSubnav must subscribe ONLY to the stable setter context, never to state
    expect(hookBody.includes("useContext(TopbarSubnavSetterContext)")).toBe(true);
    expect(hookBody.includes("TopbarSubnavStateContext")).toBe(false);
    // Provider must not wrap { state, setState } in a memoized object that changes every setState
    expect(src.includes("({ state, setState })")).toBe(false);
  });

  test("reconcileTopbarSubnavState is referentially idempotent when state is unchanged", () => {
    const onChange = () => {};
    const first = reconcileTopbarSubnavState(null, {
      items: ITEMS,
      activeId: "goals",
      onChange,
      ariaLabel: "周期与目标模块切换",
    });
    expect(first !== null).toBe(true);

    // Repeating with equivalent items/activeId/onChange returns exact same prev reference
    const repeated = reconcileTopbarSubnavState(first, {
      items: [...ITEMS],
      activeId: "goals",
      onChange,
      ariaLabel: "周期与目标模块切换",
    });
    expect(repeated).toBe(first);

    // Changing activeId produces a new state snapshot
    const switched = reconcileTopbarSubnavState(first, {
      items: ITEMS,
      activeId: "loans",
      onChange,
      ariaLabel: "周期与目标模块切换",
    });
    expect(switched !== first).toBe(true);
    expect(switched?.activeId).toBe("loans");

    // Empty items or null clears slot idempotently
    expect(reconcileTopbarSubnavState(first, null)).toBe(null);
    expect(reconcileTopbarSubnavState(null, null)).toBe(null);
    expect(
      reconcileTopbarSubnavState(first, {
        items: [],
        activeId: "goals",
        onChange,
        ariaLabel: "周期与目标模块切换",
      }),
    ).toBe(null);
  });

  test("TopbarSubnavSlot renders registered tabs, active state, and badges cleanly with zero contract violations", () => {
    const noop = () => {};
    const state: TopbarSubnavState = {
      items: ITEMS,
      activeId: "goals",
      onChange: noop,
      ariaLabel: "周期与目标模块切换",
      fingerprint: itemsFingerprint(ITEMS),
    };

    const html = renderToStaticMarkup(
      <TopbarSubnavStateContext.Provider value={state}>
        <TopbarSubnavSlot />
      </TopbarSubnavStateContext.Provider>,
    );
    expect(html.includes('data-testid="topbar-subnav-slot"')).toBe(true);
    expect(html.includes('data-testid="seg-goals"')).toBe(true);
    expect(html.includes('aria-selected="true"')).toBe(true);
    expect(html.includes("储蓄目标")).toBe(true);
    expect(html.includes(">3<")).toBe(true);

    // Consumer wrapped in provider renders cleanly during SSR without throwing
    function SamplePage() {
      useTopbarSubnav(ITEMS, "subs", noop, "测试切换");
      return <div data-testid="sample-page">ok</div>;
    }
    const providerHtml = renderToStaticMarkup(
      <TopbarSubnavProvider>
        <TopbarSubnavSlot />
        <SamplePage />
      </TopbarSubnavProvider>,
    );
    expect(providerHtml.includes('data-testid="sample-page"')).toBe(true);

    // Static hygiene: zero hex colors and zero bare outline suppression
    const bareToken = ["outline", "none"].join("-");
    const src = readFileSync(fileURLToPath(new URL("./topbar-slot.tsx", import.meta.url)), "utf8");
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(
      src.split(/\r?\n/).filter((line) => line.includes(bareToken) && !line.includes("focus-visible:")),
    ).toEqual([]);
  });

  test("Goals.tsx memoizes activePlannerGoals so CoordinatePanel debounce is never starved", () => {
    const goalsSrc = readFileSync(fileURLToPath(new URL("../pages/Goals.tsx", import.meta.url)), "utf8");
    expect(goalsSrc.includes("const activePlannerGoals = useMemo(")).toBe(true);
  });
});
