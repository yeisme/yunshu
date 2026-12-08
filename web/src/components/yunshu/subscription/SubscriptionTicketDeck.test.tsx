import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { createScrubChannel } from "./scrub-channel";
import { SubscriptionTicketDeck, ticketAmount } from "./SubscriptionTicketDeck";
import { formatSameDaySummary, SubscriptionTicketHero } from "./SubscriptionTicketHero";

const MERCHANTS = [
  "iCloud+",
  "Netflix",
  "Spotify",
  "ChatGPT Plus",
  "Merchant 4",
  "B站大会员",
  "阿里云",
  "Notion AI",
  "GitHub Copilot",
] as const;

const tickets: DeckTicket[] = Array.from({ length: 9 }, (_, i) => ({
  key: "shop" + i + ":2026-12-10",
  dayOffset: i + 1,
  subscription_id: "shop" + i,
  currency: "USD",
  merchant_name: MERCHANTS[i] ?? "Merchant " + i,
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

test("deck cards wear full OKLCH brand surface gradients, 84px frameless transparent monochrome hero icons, 220px 12% watermarks, and zero white-box IconTile", () => {
  const html = render(1); // Netflix center, iCloud+ / Spotify / ChatGPT / B站 peeking
  // 零白色 IconTile 框体
  expect(html.includes("ys-icon-tile")).toBe(false);
  // 全卡面使用 OKLCH 品牌色（Netflix + 邻居品牌各自独立着色）
  expect(html.includes('data-brand-card="netflix"')).toBe(true);
  expect(html.includes('data-brand-card="icloud"')).toBe(true);
  expect(html.includes('data-brand-card="spotify"')).toBe(true);
  expect(html.includes("oklch(")).toBe(true);
  // 84px 无边框透明单色主徽标
  expect(html.includes('data-slot="brand-hero-icon"')).toBe(true);
  expect(html.includes('data-icon-size="84"')).toBe(true);
  expect(html.includes("background:transparent")).toBe(true);
  // 220px 12% 不透明度角落品牌水印
  expect(html.includes('data-slot="brand-watermark"')).toBe(true);
  expect(html.includes('data-icon-size="220"')).toBe(true);
  expect(html.includes("opacity:0.12")).toBe(true);
});

test("hero replaces heavy opaque ambient sky with restrained radial ambient glow and preserves empty-state disclosure", () => {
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
  for (const text of [
    "subs-ticket-empty",
    "subs-ambient-glow",
    "本月已扣",
    "subs-month-split",
    "subs-month-settled-pill",
    "subs-month-track-CNY",
    "¥1.00",
    "¥0.00",
    "另有 2 项周期未知",
  ])
    expect(html.includes(text)).toBe(true);
  expect(html.includes("ys-ambient-sky")).toBe(false);
  expect(html.includes('role="slider"')).toBe(false);

  const nonEmptyHero = renderToStaticMarkup(
    <ThemeProvider>
      <SubscriptionTicketHero
        asOf="2026-12-10"
        tickets={tickets}
        excludedUnknownCycle={0}
        month={{
          month: "2026-12",
          pending_count: 0,
          byCurrency: [
            {
              currency: "CNY",
              paid_minor: 5000,
              paid_count: 2,
              forecast_minor: 3000,
              forecast_count: 1,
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
  expect(nonEmptyHero.includes('data-testid="subs-deck-counter"')).toBe(true);
  expect(nonEmptyHero.includes('data-testid="subs-deck-dots"')).toBe(true);
  expect(nonEmptyHero.includes("bg-foreground/35")).toBe(true);
  expect(nonEmptyHero.includes('data-surface="paper"')).toBe(true);
  expect(nonEmptyHero.includes("ys-hatch-future")).toBe(true);
  expect(nonEmptyHero.includes("1 / 9")).toBe(true);
});

test("same-day multi-subscription cluster shows summary pill, interactive switcher chips, and frosted card pill", () => {
  const clusterTickets: DeckTicket[] = [
    {
      key: "sub_cmcc:2026-12-01",
      dayOffset: 1,
      subscription_id: "sub_cmcc",
      currency: "CNY",
      merchant_name: "中国移动",
      plan_name: null,
      billing_period: "monthly",
      date: "2026-12-01",
      amount_minor: 8800,
      kind: "renewal",
      price_up: false,
      account_id: null,
      is_forecast: true,
    },
    {
      key: "sub_unicom:2026-12-01",
      dayOffset: 1,
      subscription_id: "sub_unicom",
      currency: "CNY",
      merchant_name: "中国联通",
      plan_name: "5G 畅爽冰激凌",
      billing_period: "monthly",
      date: "2026-12-01",
      amount_minor: 5900,
      kind: "renewal",
      price_up: false,
      account_id: null,
      is_forecast: true,
    },
    {
      key: "sub_racknerd:2026-12-01",
      dayOffset: 1,
      subscription_id: "sub_racknerd",
      currency: "CNY",
      merchant_name: "RackNerd VPS（洛杉矶）",
      plan_name: "2C2G DC02 节点",
      billing_period: "yearly",
      date: "2026-12-01",
      amount_minor: 13800,
      kind: "renewal",
      price_up: false,
      account_id: null,
      is_forecast: true,
    },
    {
      key: "sub_solo:2026-12-03",
      dayOffset: 3,
      subscription_id: "sub_solo",
      currency: "CNY",
      merchant_name: "网易云音乐",
      plan_name: null,
      billing_period: "monthly",
      date: "2026-12-03",
      amount_minor: 1500,
      kind: "renewal",
      price_up: false,
      account_id: null,
      is_forecast: true,
    },
  ];

  // Pure integer minor-unit summary tests (single-currency, mixed-currency, variable, masked)
  expect(formatSameDaySummary(clusterTickets.slice(0, 3), false)).toBe("当日 3 项 · 合计 ¥285.00");
  expect(formatSameDaySummary(clusterTickets.slice(0, 3), true)).toBe("当日 3 项 · 合计 ••••");
  expect(
    formatSameDaySummary(
      [clusterTickets[0]!, { ...clusterTickets[1]!, currency: "USD", amount_minor: 2000 }],
      false,
    ),
  ).toBe("当日 2 项 · 合计 ¥88.00 + USD 20.00（含外币不折算）");
  expect(
    formatSameDaySummary([clusterTickets[0]!, { ...clusterTickets[1]!, amount_minor: null }], false),
  ).toBe("当日 2 项 · 合计 ¥88.00 · 另 1 项不定额");
  expect(formatSameDaySummary([clusterTickets[3]!], false)).toBe("");

  const clusterHero = renderToStaticMarkup(
    <ThemeProvider>
      <SubscriptionTicketHero
        asOf="2026-11-30"
        tickets={clusterTickets}
        excludedUnknownCycle={0}
        month={{ month: "2026-11", pending_count: 0, byCurrency: [] }}
        coverage={{ rows: [], unlinkedByCurrency: {}, unlinkedCount: 0 }}
        coverageStatus="ready"
        onOpen={() => {}}
      />
    </ThemeProvider>,
  );

  expect(clusterHero.includes('data-testid="subs-same-day-summary"')).toBe(true);
  expect(clusterHero.includes("当日 3 项 · 合计 ¥285.00")).toBe(true);
  expect(clusterHero.includes('data-testid="subs-same-day-switcher"')).toBe(true);
  expect(clusterHero.includes('data-testid="subs-same-day-chip-sub_cmcc"')).toBe(true);
  expect(clusterHero.includes('data-testid="subs-same-day-chip-sub_unicom"')).toBe(true);
  expect(clusterHero.includes('data-testid="subs-same-day-chip-sub_racknerd"')).toBe(true);
  expect(clusterHero.includes("¥88")).toBe(true);
  expect(clusterHero.includes("¥59")).toBe(true);
  expect(clusterHero.includes("¥138")).toBe(true);
  expect(clusterHero.includes('data-testid="subs-ticket-same-day-pill"')).toBe(true);
  expect(clusterHero.includes("同日 1/3")).toBe(true);
  expect(clusterHero.includes('data-brand-card="china-unicom"')).toBe(true);
  expect(clusterHero.includes('data-brand-card="racknerd"')).toBe(true);

  // Single-bill day hides same-day cluster header & card pill
  const soloHero = renderToStaticMarkup(
    <ThemeProvider>
      <SubscriptionTicketHero
        asOf="2026-11-30"
        tickets={[clusterTickets[3]!]}
        excludedUnknownCycle={0}
        month={{ month: "2026-11", pending_count: 0, byCurrency: [] }}
        coverage={{ rows: [], unlinkedByCurrency: {}, unlinkedCount: 0 }}
        coverageStatus="ready"
        onOpen={() => {}}
      />
    </ThemeProvider>,
  );
  expect(soloHero.includes('data-testid="subs-same-day-summary"')).toBe(false);
  expect(soloHero.includes('data-testid="subs-same-day-switcher"')).toBe(false);
  expect(soloHero.includes('data-testid="subs-ticket-same-day-pill"')).toBe(false);
});
