import { expect, test } from "bun:test";
import { RIPPLE_SELECTOR, distanceToRect, installDeskLight, rippleRadius } from "./desk-light";

const rect = { left: 100, top: 50, right: 300, bottom: 150 };

test("distanceToRect is zero inside and euclidean outside the panel", () => {
  expect(distanceToRect(150, 100, rect)).toBe(0);
  expect(distanceToRect(100, 50, rect)).toBe(0);
  expect(distanceToRect(80, 100, rect)).toBe(20);
  expect(distanceToRect(200, 190, rect)).toBe(40);
  // 角外：勾股
  expect(distanceToRect(330, 190, rect)).toBe(50);
});

test("rippleRadius reaches the farthest corner from the press point", () => {
  expect(rippleRadius(0, 0, 30, 40)).toBe(50);
  expect(rippleRadius(15, 20, 30, 40)).toBe(25);
  expect(rippleRadius(29, 1, 30, 40)).toBe(49);
});

test("ripple only targets primary / destructive buttons and skips xs hit-area sizes", () => {
  expect(RIPPLE_SELECTOR.includes('[data-variant="default"]')).toBe(true);
  expect(RIPPLE_SELECTOR.includes('[data-variant="destructive"]')).toBe(true);
  expect(RIPPLE_SELECTOR.includes('[data-variant="ghost"]')).toBe(false);
  expect(RIPPLE_SELECTOR.split(",").filter((s) => s.includes('[data-slot="button"]')).every((s) => s.includes(':not([data-size="xs"])'))).toBe(true);
});

test("installDeskLight is a no-op without a browser window", () => {
  const fakeDoc = { defaultView: null } as unknown as Document;
  const dispose = installDeskLight(fakeDoc);
  expect(typeof dispose).toBe("function");
  dispose();
});
