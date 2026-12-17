import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { badgeCountLabel, HighlightSweep, MorphingBadgeCount } from "./TextMotion";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

test("MorphingBadgeCount truncates at max and clamps negative or invalid counts to 0", () => {
  expect(badgeCountLabel(120, 99)).toBe("99+");
  expect(badgeCountLabel(7)).toBe("7");
  expect(badgeCountLabel(-3)).toBe("0");
  expect(badgeCountLabel(Number.NaN)).toBe("0");
  const html = render(<MorphingBadgeCount count={120} max={99} />);
  expect(html.includes("99+")).toBe(true);
  expect(render(<MorphingBadgeCount count={0} />).includes('data-zero="true"')).toBe(true);
});

test("HighlightSweep renders its content and drops the underline when inactive", () => {
  const active = render(<HighlightSweep active>核心资产</HighlightSweep>);
  expect(active.includes("核心资产")).toBe(true);
  expect(active.includes('data-active="true"')).toBe(true);
  const idle = render(<HighlightSweep active={false}>核心资产</HighlightSweep>);
  expect(idle.includes("核心资产")).toBe(true);
  expect(idle.includes("background-image:none")).toBe(true);
});
