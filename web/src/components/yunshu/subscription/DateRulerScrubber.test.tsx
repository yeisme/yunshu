import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { createScrubChannel } from "./scrub-channel";
import { DateRulerScrubber } from "./DateRulerScrubber";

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
});
