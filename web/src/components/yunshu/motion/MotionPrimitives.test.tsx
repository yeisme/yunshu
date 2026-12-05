import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { PrivacyProvider, PRIVACY_MASK_TEXT } from "@/lib/privacy";
import { AnimatedAmount, AnimatedNumber, IconTile, RubberStamp, splitMoneyText, TicketSplitBar } from "./MotionPrimitives";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

test("first paint contains final cents, a single accessible value, and an explicit unknown", () => {
  const html = render(<AnimatedAmount minor={-123456} currency="USD" split="kpi" />);
  expect(html.includes('class="sr-only">−USD 1,234.56')).toBe(true);
  expect(html.includes('class="text-3xl">1,234')).toBe(true);
  expect(html.includes('aria-hidden="true"')).toBe(true);
  expect(splitMoneyText("+¥1,234.56")).toEqual({ head: "+¥", int: "1,234", tail: ".56" });
  expect(splitMoneyText("—")).toEqual({ head: "", int: "—", tail: "" });
  for (const minor of [null, undefined, Number.NaN, 2.5, 2 ** 53]) {
    expect(render(<AnimatedAmount minor={minor} />).includes('class="sr-only">—')).toBe(true);
  }
  expect(render(<AnimatedNumber value={1.25} format={(v) => v.toFixed(2)} nullText="未知" />).includes('class="sr-only">1.25')).toBe(true);
  expect(render(<AnimatedNumber value={null} format={String} nullText="未知" />).includes('class="sr-only">未知')).toBe(true);
});

test("deck odometer starts at the requested digits and masking removes all amount content", () => {
  const deck = render(<AnimatedAmount minor={234} split="deck" />);
  expect([...deck.matchAll(/--d:(\d)/g)].map((match) => match[1])).toEqual(["2", "3", "4"]);
  const g = globalThis as Record<string, unknown>;
  const win = g.window;
  try {
    g.window = { matchMedia: () => ({ matches: false }), localStorage: { getItem: () => "1" } };
    const masked = render(<PrivacyProvider><AnimatedAmount minor={234} split="deck" /></PrivacyProvider>);
    expect(masked.replace(/<[^>]+>/g, "")).toBe(PRIVACY_MASK_TEXT);
    expect(masked.includes('data-privacy-masked="true"')).toBe(true);
    expect(masked.includes("2.34")).toBe(false);
  } finally { if (win === undefined) delete g.window; else g.window = win; }
});

test("stamps only print supplied facts, have unique SVG IDs and support decorative use", () => {
  const html = render(<><RubberStamp label="已扣" arc="12.01" foot="招行" /><RubberStamp label="已达成" decorative /></>);
  expect(html.includes('aria-label="已扣 · 12.01"')).toBe(true);
  expect(html.includes('aria-hidden="true"')).toBe(true);
  expect(html.includes("data-animate")).toBe(false);
  const ids = [...html.matchAll(/ id="(ys-[^"]+)"/g)].map((m) => m[1]);
  expect(new Set(ids).size).toBe(6);
  expect([...html.matchAll(/<textPath/g)].length).toBe(2);
  expect(render(<IconTile size={34}>商</IconTile>).includes('--tile:34px')).toBe(true);
});

test("split keeps unknown and future distinct, moves labels outside narrow segments and exposes progress", () => {
  const props = { ariaLabel: "预算", labels: { done: "已用", rest: "剩余" }, doneMinor: 50, restMinor: 50 };
  const even = render(<TicketSplitBar {...props} />);
  expect(even.includes('--split-at:50%')).toBe(true);
  expect(even.includes('ys-split-done"><span')).toBe(true);
  expect(even.includes('ys-hatch-future')).toBe(true);
  const unknown = render(<TicketSplitBar {...props} restMinor={null} />);
  expect(unknown.includes('--split-at:100%')).toBe(true);
  expect(unknown.includes('ys-split-rest hatch')).toBe(true);
  expect(unknown.includes('ys-hatch-future')).toBe(false);
  const empty = render(<TicketSplitBar {...props} doneMinor={0} />);
  expect(empty.includes('data-empty="done"')).toBe(true);
  const over = render(<TicketSplitBar {...props} restMinor={0} overMinor={20} size="sm" marker={{ at: 0.3, label: "今" }}
    role="progressbar" progress={{ now: 100, text: "已超支" }} />);
  for (const part of ['aria-valuenow="100"', 'aria-valuetext="已超支"', 'data-empty="rest"', 'data-over="true"', '--marker-at:30%', '超出']) {
    expect(over.includes(part)).toBe(true);
  }
});
