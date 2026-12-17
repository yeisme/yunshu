import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PageSkeleton } from "./PageSkeleton";

test("PageSkeleton announces loading once and hides the decorative blocks", () => {
  const html = renderToStaticMarkup(<PageSkeleton label="正在打开账本" />);
  expect(html.includes('role="status"')).toBe(true);
  expect(html.includes('aria-busy="true"')).toBe(true);
  expect(html.includes('data-testid="page-skeleton"')).toBe(true);
  expect(html.includes("正在打开账本")).toBe(true);
  expect(html.includes("ys-page-skeleton")).toBe(true);
  // 骨架块用 shell.css 的流光，不再用 animate-pulse
  expect(html.includes("animate-pulse")).toBe(false);
  expect((html.match(/data-slot="skeleton"/g) ?? []).length).toBe(8);
});
