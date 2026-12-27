import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createSubNavControls, SubNav } from "./SubNav";

const options = [
  { value: "all", label: "全部", badge: 0 },
  { value: "archived", label: "归档", disabled: true },
  { value: "review", label: "待核对", badge: 12, testId: "pending" },
] as const;

test("SubNav exposes one tab stop and one decorative indicator, including reduced motion", () => {
  for (const motion of ["expressive", "subtle", "reduced"]) {
    const html = renderToStaticMarkup(
      <div data-motion={motion}>
        <SubNav options={options} ariaLabel="流水视图" value="review" onChange={() => {}} testId="views" stretch />
      </div>,
    );
    expect(html.includes('role="tablist" aria-label="流水视图"')).toBe(true);
    expect(html.match(/role="tab"/g)?.length).toBe(3);
    expect(html.match(/aria-selected="true"/g)?.length).toBe(1);
    expect(html.match(/tabindex="0"/g)?.length).toBe(1);
    expect(html.includes('aria-selected="true" tabindex="0" data-active="true" data-testid="pending"')).toBe(true);
    expect(html.includes('tabindex="-1" disabled="" data-active="false" data-testid="views-archived"')).toBe(true);
    expect(html.match(/aria-hidden="true" class="ys-subnav-pill"/g)?.length).toBe(1);
    expect(html.match(/class="ys-subnav-badge num"/g)?.length).toBe(1);
    expect(html.includes(">12</span>")).toBe(true);
  }
});

test("clicking an enabled, inactive tab changes selection exactly once without stealing focus", () => {
  const changes: string[] = [];
  const focus: string[] = [];
  const controls = createSubNavControls(options, "all", (next) => changes.push(next), (next) => focus.push(next));
  controls.select(options[0]);
  controls.select(options[1]);
  expect(changes).toEqual([]);
  controls.select(options[2]);
  expect(changes).toEqual(["review"]);
  expect(focus).toEqual([]);
});

test("arrows wrap and skip disabled tabs, Home/End preserve focus, other keys are not consumed", () => {
  const events: string[] = [];
  const controls = createSubNavControls(options, "all", (next) => events.push("change " + next), (next) => events.push("focus " + next));
  const key = (key: string) => ({ key, preventDefault: () => events.push("prevent") });
  for (const direction of ["ArrowDown", "ArrowRight", "ArrowLeft", "ArrowUp", "End"]) {
    controls.move(key(direction), "all");
    expect(events.splice(0)).toEqual(["prevent", "focus review", "change review"]);
  }
  controls.move(key("Home"), "review");
  expect(events.splice(0)).toEqual(["prevent", "focus all"]);
  controls.move(key("Tab"), "all");
  controls.move(key("Enter"), "all");
  controls.move(key("ArrowRight"), "archived");
  expect(events).toEqual([]);
});

test("a removed or disabled value leaves a usable keyboard entry without inventing a selection", () => {
  const fail = () => { throw new Error("selection must stay controlled"); };
  const html = renderToStaticMarkup(<SubNav options={options} ariaLabel="流水视图" value="missing" onChange={fail} />);
  expect(html.includes('aria-selected="true"')).toBe(false);
  expect(html.match(/tabindex="0"/g)?.length).toBe(1);
  expect(createSubNavControls(options, "archived", fail, fail).tabStop).toBe("all");
  const disabled = createSubNavControls([options[1]], "archived", fail, fail);
  expect(disabled.tabStop).toBe(undefined);
  disabled.move({ key: "Home", preventDefault: fail }, "archived");
  expect(createSubNavControls([], "missing", fail, fail).tabStop).toBe(undefined);
});

test("the pill uses a single composite transform with opt-in motion, and leaves the tab outline intact", () => {
  const css = readFileSync(new URL("../../../styles/kit.css", import.meta.url), "utf8");
  const subnav = css.slice(0, css.indexOf(".ys-notice {"));
  expect(subnav.includes("transform: translate3d(var(--pill-x, 0px), 0, 0) scaleX(var(--pill-scale, 1))")).toBe(true);
  expect(/transition:[^;]*\bwidth\b/.test(subnav)).toBe(false);
  expect(subnav.includes("@media (prefers-reduced-motion: no-preference)")).toBe(true);
  expect(subnav.includes('html:not([data-motion="reduced"]) .ys-subnav-pill')).toBe(true);
  expect(subnav.includes('html:not([data-motion="reduced"]) .ys-subnav-btn:active:not(:disabled)')).toBe(true);
  expect(subnav.includes('html[data-motion="subtle"] .ys-subnav')).toBe(true);
  expect(/\.ys-subnav-btn:focus-visible\s*\{[^}]*outline: 2px solid var\(--ring\)/.test(subnav)).toBe(true);
});

test("navigation, card and shell styles use tokens, preserve focus and keep both 3D layers unclipped", () => {
  for (const path of [
    "../kit/SubNav.tsx", "../motion/NavigationMotion.tsx", "../objects/FlipCard.tsx", "../objects/ObjectDeck.tsx",
    "../../../styles/motion.css", "../../../styles/kit.css", "../../../styles/objects.css", "../../../styles/shell.css",
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    expect(source.match(/#[\da-f]{3,8}\b|\brgba?\s*\(/gi)).toBe(null);
    expect(source.match(/(?<!focus-visible:)\boutline-none\b|outline:\s*none/g)).toBe(null);
    expect(source.match(/\.ys-flip-(?:rotor|face)\s*\{[^}]*overflow:\s*hidden/g)).toBe(null);
  }
});
