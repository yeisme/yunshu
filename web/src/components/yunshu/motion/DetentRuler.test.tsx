import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { DetentRuler, rulerKeyTarget } from "./DetentRuler";

test("ruler exposes the controlled value and renders only the visible tick and marker window", () => {
  const html = renderToStaticMarkup(<ThemeProvider><DetentRuler min={0} max={1000000} value={20}
    ariaLabel="日期" ariaValueText={(v) => v + " 天后"} data-mobile-scroll="subs-date-ruler" onCommit={() => {}}
    label={(d) => d === 20 ? "周一" : null} markers={[{ at: 0, kind: "today" }, { at: 20, kind: "event" }]} /></ThemeProvider>);
  expect([...html.matchAll(/class="ys-ruler-tick"/g)].length).toBe(41);
  expect([...html.matchAll(/data-major="true"/g)].length).toBe(11);
  expect([...html.matchAll(/class="ys-ruler-label/g)].length).toBe(1);
  for (const attr of ['role="slider"', 'aria-valuenow="20"', 'aria-valuetext="20 天后"', 'data-mobile-scroll="subs-date-ruler"', 'data-kind="event"']) {
    expect(html.includes(attr)).toBe(true);
  }
  expect(html.includes('data-kind="today"')).toBe(false);
});

test("arrows select adjacent stops, page keys project seven units, home/end use valid stops", () => {
  const move = (key: string, v = 4) => rulerKeyTarget(key, v, 0, 25, [1, 4, 8, 10, 22], 7);
  expect(["Home", "End", "ArrowLeft", "ArrowDown", "ArrowRight", "ArrowUp", "PageUp", "PageDown", "Escape"].map((k) => move(k)))
    .toEqual([1, 22, 1, 1, 8, 8, 10, 1, null]);
  expect(move("ArrowLeft", 1)).toBe(1);
  expect(move("ArrowRight", 22)).toBe(22);
  for (const [key, result] of [["ArrowUp", 4], ["ArrowLeft", 3], ["PageUp", 9], ["PageDown", -4]] as const) {
    expect(rulerKeyTarget(key, 3.5, -5, 9, undefined, 7)).toBe(result);
  }
});
