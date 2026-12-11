import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Children, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveBrandCardTheme } from "@/lib/brand-cards";
import type { Subscription } from "@/lib/derive/subscriptions";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { createScrubChannel, type ScrubFrame } from "./scrub-channel";
import { SubscriptionFullscreenDeck } from "./SubscriptionFullscreenDeck";
import {
  cadenceShortLabel,
  stubMicroLabel,
  SubscriptionTicketDeck,
  ticketAmount,
  type DeckTicketFace,
} from "./SubscriptionTicketDeck";
import {
  DeckPaginationDots,
  formatSameDaySummary,
  SameDayTicketChips,
  SubscriptionTicketHero,
} from "./SubscriptionTicketHero";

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

function withDeckRafHarness<T>(
  fn: (ctrl: { drain: (stepMs?: number, maxSteps?: number) => number }) => T,
): T {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevRaf = g.requestAnimationFrame;
  const prevCancel = g.cancelAnimationFrame;

  let nextId = 1;
  const queue = new Map<number, FrameRequestCallback>();
  const raf = (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  const cancel = (id: number) => {
    queue.delete(id);
  };

  g.window = {
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    requestAnimationFrame: raf,
    cancelAnimationFrame: cancel,
  };
  g.document = {
    documentElement: {
      dataset: { motion: "expressive" },
    },
  };
  g.requestAnimationFrame = raf;
  g.cancelAnimationFrame = cancel;

  let clock = 0;
  const drain = (stepMs = 16, maxSteps = 120) => {
    let ticks = 0;
    while (ticks < maxSteps && queue.size > 0) {
      clock += stepMs;
      const entries = [...queue.entries()];
      queue.clear();
      for (const [, cb] of entries) cb(clock);
      ticks++;
    }
    return ticks;
  };

  try {
    return fn({ drain });
  } finally {
    g.window = prevWin;
    g.document = prevDoc;
    g.requestAnimationFrame = prevRaf;
    g.cancelAnimationFrame = prevCancel;
  }
}

test("clicking pagination dot or same-day chip invokes smooth animated channel transition", () => {
  const sameDayTickets: DeckTicketFace[] = [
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
      merchant_name: "RackNerd VPS",
      plan_name: "2C2G",
      billing_period: "yearly",
      date: "2026-12-01",
      amount_minor: 13800,
      kind: "renewal",
      price_up: false,
      account_id: null,
      is_forecast: true,
    },
    {
      key: "sub_netflix:2026-12-12",
      dayOffset: 12,
      subscription_id: "sub_netflix",
      currency: "CNY",
      merchant_name: "Netflix",
      plan_name: "标准",
      billing_period: "monthly",
      date: "2026-12-12",
      amount_minor: 7800,
      previous_amount_minor: 6800,
      kind: "renewal",
      price_up: true,
      account_id: null,
      is_forecast: true,
    },
  ];
  const themes = sameDayTickets.map((t) => resolveBrandCardTheme(t.merchant_name));

  withDeckRafHarness(({ drain }) => {
    // 1. Clicking pagination dot #3 (Netflix) animates across cards 0 -> 3 before committing
    const dotChannel = createScrubChannel(sameDayTickets.map((t) => t.dayOffset));
    const dotFrames: ScrubFrame[] = [];
    const dotCommits: number[] = [];
    dotChannel.subscribe((f) => dotFrames.push(f));

    const dotsTree = DeckPaginationDots({
      tickets: sameDayTickets,
      selected: 0,
      activeTheme: themes[0]!,
      themes,
      masked: false,
      channel: dotChannel,
      onCommit: (idx) => dotCommits.push(idx),
    });
    const dotButtons = Children.toArray(dotsTree.props.children).filter(
      (child): child is React.ReactElement<{ role?: string; title?: string; onClick(): void }> =>
        isValidElement(child) && child.type === "button",
    );
    expect(dotButtons.length).toBe(4);
    expect(dotButtons[3]!.props.title).toBe("Netflix · 12月12日 周六 · ¥78.00");

    dotButtons[3]!.props.onClick();
    expect(dotChannel.get().settled).toBe(false);
    expect(dotCommits).toEqual([]);
    drain(16);
    expect(dotFrames.some((f) => !f.settled && f.index > 0 && f.index < 3)).toBe(true);
    expect(dotChannel.get()).toEqual({ index: 3, day: 12, settled: true });
    expect(dotCommits).toEqual([3]);

    // 2. Clicking same-day chip #2 (RackNerd) animates smoothly from 0 -> 2 before committing
    const chipChannel = createScrubChannel(sameDayTickets.map((t) => t.dayOffset));
    const chipFrames: ScrubFrame[] = [];
    const chipCommits: number[] = [];
    chipChannel.subscribe((f) => chipFrames.push(f));

    const chipsTree = SameDayTicketChips({
      date: "2026-12-01",
      entries: sameDayTickets.slice(0, 3).map((ticket, deckIndex) => ({ ticket, deckIndex })),
      selected: 0,
      themes,
      masked: false,
      channel: chipChannel,
      onCommit: (idx) => chipCommits.push(idx),
    });
    const chipButtons = Children.toArray(chipsTree.props.children).filter(
      (child): child is React.ReactElement<{ "data-testid"?: string; onClick(): void }> =>
        isValidElement(child) && child.type === "button",
    );
    const racknerdChip = chipButtons.find((btn) => btn.props["data-testid"] === "subs-same-day-chip-sub_racknerd");
    if (!racknerdChip) throw new Error("Missing RackNerd same-day chip");

    racknerdChip.props.onClick();
    expect(chipChannel.get().settled).toBe(false);
    expect(chipCommits).toEqual([]);
    drain(16);
    expect(chipFrames.some((f) => !f.settled && f.index > 0 && f.index < 2)).toBe(true);
    expect(chipChannel.get()).toEqual({ index: 2, day: 1, settled: true });
    expect(chipCommits).toEqual([2]);
  });
});

test("3D subscription pass renders cadence pill, annualized & price-delta stub micro-line, notch/tear craft, and brand-tinted morphing pagination dots", () => {
  expect(cadenceShortLabel("monthly")).toBe("月付");
  expect(cadenceShortLabel("quarterly")).toBe("季付");
  expect(cadenceShortLabel("half_yearly")).toBe("半年付");
  expect(cadenceShortLabel("yearly")).toBe("年付");
  expect(cadenceShortLabel("weekly")).toBe("周付");
  expect(cadenceShortLabel("unknown")).toBe("");

  const monthlyUnicom: DeckTicketFace = {
    key: "sub_unicom:2026-12-01",
    dayOffset: 1,
    subscription_id: "sub_unicom",
    currency: "CNY",
    merchant_name: "中国联通",
    plan_name: "5G 套餐",
    billing_period: "monthly",
    date: "2026-12-01",
    amount_minor: 5900,
    kind: "renewal",
    price_up: false,
    account_id: null,
    is_forecast: true,
  };
  const priceUpNetflix: DeckTicketFace = {
    key: "sub_netflix:2026-12-12",
    dayOffset: 12,
    subscription_id: "sub_netflix",
    currency: "CNY",
    merchant_name: "Netflix",
    plan_name: "标准",
    billing_period: "monthly",
    date: "2026-12-12",
    amount_minor: 7800,
    previous_amount_minor: 6800,
    kind: "renewal",
    price_up: true,
    account_id: null,
    is_forecast: true,
  };
  const yearlyRacknerd: DeckTicketFace = {
    key: "sub_racknerd:2026-12-15",
    dayOffset: 15,
    subscription_id: "sub_racknerd",
    currency: "CNY",
    merchant_name: "RackNerd VPS",
    plan_name: "2C2G",
    billing_period: "yearly",
    date: "2026-12-15",
    amount_minor: 13800,
    kind: "renewal",
    price_up: false,
    account_id: null,
    is_forecast: true,
  };

  expect(stubMicroLabel(monthlyUnicom, false)).toBe("年化 ¥708");
  expect(stubMicroLabel(monthlyUnicom, true)).toBe("");
  expect(stubMicroLabel({ ...monthlyUnicom, billing_period: "quarterly", amount_minor: 6800 }, false)).toBe("年化 ¥272");
  expect(stubMicroLabel(yearlyRacknerd, false)).toBe("");
  expect(stubMicroLabel(priceUpNetflix, false)).toBe("原 ¥68 → ¥78");
  expect(stubMicroLabel({ ...priceUpNetflix, previous_amount_minor: undefined }, false)).toBe("新价 · 年化 ¥936");
  expect(stubMicroLabel({ ...monthlyUnicom, amount_minor: null }, false)).toBe("");

  const unicomTheme = resolveBrandCardTheme(monthlyUnicom.merchant_name);
  const heroHtml = renderToStaticMarkup(
    <ThemeProvider>
      <SubscriptionTicketHero
        asOf="2026-11-30"
        tickets={[monthlyUnicom, priceUpNetflix, yearlyRacknerd]}
        excludedUnknownCycle={0}
        month={{ month: "2026-11", pending_count: 0, byCurrency: [] }}
        coverage={{ rows: [], unlinkedByCurrency: {}, unlinkedCount: 0 }}
        coverageStatus="ready"
        onOpen={() => {}}
      />
    </ThemeProvider>,
  );

  // Collectible physical pass craft & hover elevation hooks
  expect(heroHtml.includes("ys-ticket-pass")).toBe(true);
  expect(heroHtml.includes("ys-ticket-perf")).toBe(true);
  expect(heroHtml.includes("ys-ticket-card-center")).toBe(true);
  expect(heroHtml.includes("hover:-translate-y-1")).toBe(true);
  expect(heroHtml.includes("transition-transform")).toBe(true);

  // Top-left cadence pill & bottom stub annualized micro-line
  expect(heroHtml.includes('data-testid="subs-ticket-cadence-pill"')).toBe(true);
  expect(heroHtml.includes(">月付<")).toBe(true);
  expect(heroHtml.includes('data-testid="subs-ticket-stub-micro"')).toBe(true);
  expect(heroHtml.includes("年化 ¥708")).toBe(true);
  // Neighbor Netflix card carries price-delta stub micro-line
  expect(heroHtml.includes("原 ¥68 → ¥78")).toBe(true);

  // Brand-tinted morphing pagination dot & informative dot tooltips
  expect(heroHtml.includes('data-dot-active="true"')).toBe(true);
  expect(heroHtml.includes("transition-all duration-300")).toBe(true);
  expect(heroHtml.includes(`background-color:${unicomTheme.surfaceColor}`)).toBe(true);
  expect(heroHtml.includes('title="中国联通 · 12月1日 周二 · ¥59.00"')).toBe(true);
  expect(heroHtml.includes('title="Netflix · 12月12日 周六 · ¥78.00"')).toBe(true);
  expect(heroHtml.includes('title="RackNerd VPS · 12月15日 周二 · ¥138.00"')).toBe(true);
  expect(heroHtml.includes('data-testid="subs-fullscreen-trigger"')).toBe(true);
});

test("SubscriptionFullscreenDeck renders 3D flippable pass, account/history back face, ruler, and obeys visual contracts", () => {
  const sampleTicket: DeckTicketFace = {
    key: "sub_netflix:2026-12-12",
    dayOffset: 2,
    subscription_id: "sub_netflix",
    currency: "CNY",
    merchant_name: "Netflix",
    plan_name: "标准方案",
    billing_period: "monthly",
    date: "2026-12-12",
    amount_minor: 7800,
    previous_amount_minor: 6800,
    kind: "renewal",
    price_up: true,
    account_id: "acc_cmb",
    is_forecast: true,
  };
  const sampleSub: Subscription = {
    subscription_id: "sub_netflix",
    merchant_name: "Netflix",
    plan_name: "标准方案",
    category_id: "cat_subscription",
    kind: "subscription",
    currency: "CNY",
    price_minor: 7800,
    billing_period: "monthly",
    period_days: 30,
    started_on: "2026-06-12",
    started_at_earliest_record: false,
    trial_until: null,
    next_renewal_at: "2026-12-12",
    next_amount_minor: 7800,
    cancel_effective_at: null,
    lifecycle_status: "active",
    renewal: "auto",
    charges: [
      { entry_id: "e1", date: "2026-11-12", amount_minor: 7800, status: "confirmed", after_cancel: false, price_up: true },
      { entry_id: "e2", date: "2026-10-12", amount_minor: 6800, status: "confirmed", after_cancel: false, price_up: false },
    ],
    price_changes: [],
    forecasts: [],
    annualized_minor: 93600,
    monthly_minor: 7800,
    variable: null,
    missed: 0,
    declared: true,
    note: null,
  };
  const channel = createScrubChannel([sampleTicket.dayOffset]);
  const subsMap = new Map([[sampleSub.subscription_id, sampleSub]]);
  const accMap = new Map([["acc_cmb", "招商银行信用卡"]]);

  const closedHtml = renderToStaticMarkup(
    <ThemeProvider>
      <PrivacyProvider>
        <SubscriptionFullscreenDeck
          open={false}
          onClose={() => {}}
          asOf="2026-12-10"
          tickets={[sampleTicket]}
          selected={0}
          channel={channel}
          onCommit={() => {}}
          subscriptionsById={subsMap}
          accountNames={accMap}
          onOpenDetail={() => {}}
        />
      </PrivacyProvider>
    </ThemeProvider>,
  );
  expect(closedHtml).toBe("");

  const openHtml = renderToStaticMarkup(
    <ThemeProvider>
      <PrivacyProvider>
        <SubscriptionFullscreenDeck
          open
          onClose={() => {}}
          asOf="2026-12-10"
          tickets={[sampleTicket]}
          selected={0}
          channel={channel}
          onCommit={() => {}}
          subscriptionsById={subsMap}
          accountNames={accMap}
          onOpenDetail={() => {}}
          onBook={() => {}}
          onEdit={() => {}}
          onPause={() => {}}
        />
      </PrivacyProvider>
    </ThemeProvider>,
  );

  expect(openHtml.includes('role="dialog"')).toBe(true);
  expect(openHtml.includes('aria-modal="true"')).toBe(true);
  expect(openHtml.includes('data-testid="subs-fullscreen-deck"')).toBe(true);
  expect(openHtml.includes('data-testid="subs-fullscreen-ambient"')).toBe(true);
  expect(openHtml.includes('data-testid="subs-fullscreen-flip-btn"')).toBe(true);
  expect(openHtml.includes('data-testid="subs-fullscreen-close-btn"')).toBe(true);
  expect(openHtml.includes('data-testid="subs-fullscreen-card-back"')).toBe(true);
  expect(openHtml.includes('data-testid="subs-date-ruler"')).toBe(true);
  expect(openHtml.includes("招商银行信用卡")).toBe(true);
  expect(openHtml.includes("2026-11-12")).toBe(true);
  expect(openHtml.includes("¥936.00")).toBe(true);
  expect(openHtml.includes(">入账<")).toBe(true);
  expect(openHtml.includes(">编辑<")).toBe(true);
  expect(openHtml.includes(">暂停<")).toBe(true);
  expect(openHtml.includes(">详情<")).toBe(true);

  const fsSrc = readFileSync(
    fileURLToPath(new URL("./SubscriptionFullscreenDeck.tsx", import.meta.url)),
    "utf8",
  );
  expect(/#[\da-f]{3,8}\b/i.test(fsSrc)).toBe(false);
  expect(/\bbg-gradient|linear-gradient\(/i.test(fsSrc)).toBe(false);
  expect(fsSrc.includes("animate-" + "spin")).toBe(false);
  const bareToken = ["outline", "none"].join("-");
  const bareLines = fsSrc
    .split(/\r?\n/)
    .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
  expect(bareLines).toEqual([]);
});
