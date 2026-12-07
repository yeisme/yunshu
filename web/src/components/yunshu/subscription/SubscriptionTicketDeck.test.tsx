import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { createScrubChannel } from "./scrub-channel";
import { SubscriptionTicketDeck, ticketAmount } from "./SubscriptionTicketDeck";
import { SubscriptionTicketHero } from "./SubscriptionTicketHero";

const tickets: DeckTicket[] = Array.from({ length: 9 }, (_, i) => ({
  key: "shop" + i + ":2026-12-10",
  dayOffset: i + 1,
  subscription_id: "shop" + i,
  currency: "USD",
  merchant_name: "Merchant " + i,
  plan_name: "Max",
  billing_period: "weekly",
  date: "2026-12-10",
  amount_minor: i === 0 ? null : 1234,
  kind: i === 2 ? "after_cancel" : "renewal",
  price_up: false,
  account_id: null,
  is_forecast: true,
}));
function render(selected: number) {
  return renderToStaticMarkup(
    <ThemeProvider>
      <SubscriptionTicketDeck
        tickets={tickets}
        selected={selected}
        channel={createScrubChannel(tickets.map((t) => t.dayOffset))}
        onOpen={() => {}}
        onCommit={() => {}}
      />
    </ThemeProvider>,
  );
}
test("center is the only interactive ticket card; 3D stage renders up to three peeking neighbors each side plus nav controls", () => {
  const html = render(4);
  expect((html.match(/class="ys-deck-card /g) ?? []).length).toBe(7);
  expect((html.match(/data-testid="subs-ticket-center"/g) ?? []).length).toBe(1);
  expect(html.includes('data-testid="subs-deck-prev"')).toBe(true);
  expect(html.includes('data-testid="subs-deck-next"')).toBe(true);
  expect(html.includes('class="ys-ticket-specular"')).toBe(true);
  expect(html.includes('aria-label="打开 Merchant 4 详情，12月10日 周四，USD 12.34"')).toBe(true);
  expect(html.includes("已退订仍预计扣费")).toBe(true);
  expect(html.includes("touch-pan-y")).toBe(true);
  expect((render(0).match(/class="ys-deck-card /g) ?? []).length).toBe(4);
  expect(render(0).includes("金额不定")).toBe(true);
  expect(ticketAmount({ amount_minor: 500, currency: "JPY" }, false)).toBe("JPY 500");
  expect(ticketAmount(tickets[0]!, true)).toBe("••••");
});
test("empty forecast still shows paid settlement and unknown-cycle disclosure without a slider", () => {
  const html = renderToStaticMarkup(
    <ThemeProvider>
      <SubscriptionTicketHero
        asOf="2026-12-10"
        tickets={[]}
        excludedUnknownCycle={2}
        month={{
          month: "2026-12",
          pending_count: 1,
          byCurrency: [
            {
              currency: "CNY",
              paid_minor: 100,
              paid_count: 1,
              forecast_minor: 0,
              forecast_count: 0,
              variable_count: 0,
            },
          ],
        }}
        coverage={{ rows: [], unlinkedByCurrency: {}, unlinkedCount: 0 }}
        coverageStatus="ready"
        onOpen={() => {}}
      />
    </ThemeProvider>,
  );
  for (const text of ["subs-ticket-empty", "本月已扣", "subs-month-split", "¥1.00", "另有 2 项周期未知"])
    expect(html.includes(text)).toBe(true);
  expect(html.includes('role="slider"')).toBe(false);
});
