import { expect, test } from "bun:test";
import { useRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { cleanGhostClone, useExitGhosts } from "./ExitGhost";

test("ghosts have an inert hidden layer and never clone live rows on initial render", () => {
  function List() {
    const containerRef = useRef<HTMLDivElement>(null);
    const layer = useExitGhosts({ containerRef, ids: ["a"], stampFor: () => "已确认" });
    return <div ref={containerRef}><button data-ghost-key="a">待确认</button>{layer}</div>;
  }
  const html = renderToStaticMarkup(<ThemeProvider><List /></ThemeProvider>);
  expect(html.includes('class="ys-exit-layer" aria-hidden="true" inert=""></div>')).toBe(true);
  expect(html.includes("ys-exit-ghost")).toBe(false);
});

test("sanitization removes row identity, focus, form participation and accessibility attributes recursively", () => {
  function element() {
    const attrs = new Set(["aria-label", "aria-live", "tabindex", "autofocus", "id", "data-testid", "data-ghost-key", "data-kbd-focused", "name", "onclick", "class"]);
    return { attrs, getAttributeNames: () => [...attrs], removeAttribute: (attr: string) => attrs.delete(attr) };
  }
  const child = element();
  const clone = { ...element(), querySelectorAll: () => [child], inert: false };
  cleanGhostClone(clone as unknown as HTMLElement);
  expect([...clone.attrs]).toEqual(["class"]);
  expect([...child.attrs]).toEqual(["class"]);
  expect(clone.inert).toBe(true);
});
