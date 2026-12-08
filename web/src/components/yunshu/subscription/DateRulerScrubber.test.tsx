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
  expect(html.includes('data-testid="subs-ruler-multi-strip"')).toBe(true);
  expect(html.includes('data-testid="subs-ruler-multi-badge-6"')).toBe(true);
  expect(html.includes('data-count="2"')).toBe(true);
  expect(html.includes("×2")).toBe(true);
});

test("ruler renders count badge for multi-bill ticks (count >= 2) and omits strip when all days have a single bill", () => {
  const mk = (id: string, merchant: string, date: string, dayOffset: number): DeckTicket => ({
    key: `${id}:${date}`,
    subscription_id: id,
    merchant_name: merchant,
    plan_name: null,
    date,
    dayOffset,
    amount_minor: 5900,
    currency: "CNY",
    kind: "renewal",
    billing_period: "monthly",
    price_up: false,
    account_id: null,
    is_forecast: true,
  });
  const multi = [
    mk("cmcc", "中国移动", "2026-12-01", 1),
    mk("unicom", "中国联通", "2026-12-01", 1),
    mk("rn", "RackNerd VPS（洛杉矶）", "2026-12-01", 1),
    mk("ali", "阿里云", "2026-12-02", 2),
    mk("bwh", "搬瓦工 VPS（CN2 GIA）", "2026-12-02", 2),
    mk("solo", "网易云音乐", "2026-12-03", 3),
  ];
  const multiHtml = renderToStaticMarkup(
    <ThemeProvider>
      <DateRulerScrubber
        asOf="2026-11-30"
        selected={0}
        tickets={multi}
        channel={createScrubChannel(multi.map((t) => t.dayOffset))}
        onCommit={() => {}}
      />
    </ThemeProvider>,
  );
  expect(multiHtml.includes('data-testid="subs-ruler-multi-badge-1"')).toBe(true);
  expect(multiHtml.includes("×3")).toBe(true);
  expect(multiHtml.includes('data-testid="subs-ruler-multi-badge-2"')).toBe(true);
  expect(multiHtml.includes("×2")).toBe(true);
  expect(multiHtml.includes('data-testid="subs-ruler-multi-badge-3"')).toBe(false);

  const singleOnly = [mk("cmcc", "中国移动", "2026-12-01", 1), mk("solo", "网易云音乐", "2026-12-03", 3)];
  const singleHtml = renderToStaticMarkup(
    <ThemeProvider>
      <DateRulerScrubber
        asOf="2026-11-30"
        selected={0}
        tickets={singleOnly}
        channel={createScrubChannel(singleOnly.map((t) => t.dayOffset))}
        onCommit={() => {}}
      />
    </ThemeProvider>,
  );
  expect(singleHtml.includes('data-testid="subs-ruler-multi-strip"')).toBe(false);
});
