import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { Subscription } from "@/lib/derive/subscriptions";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { ThemeProvider } from "@/lib/theme";
import {
  CadenceBreakdown,
  cadenceShares,
  filterLifecycleSubscriptions,
  focusSubscriptionsList,
  SubscriptionTicketBinder,
} from "./Subs";

const ticket: DeckTicket = {
  key: "phone:2026-12-01",
  dayOffset: 1,
  subscription_id: "phone",
  merchant_name: "中国移动",
  currency: "CNY",
  plan_name: null,
  billing_period: "monthly",
  date: "2026-12-01",
  amount_minor: 8800,
  kind: "renewal",
  price_up: false,
  account_id: null,
  is_forecast: true,
};

function renderBook(expanded: boolean, tickets: DeckTicket[] = [ticket]) {
  return renderToStaticMarkup(
    <ThemeProvider>
      <SubscriptionTicketBinder
        expanded={expanded}
        onToggle={() => {}}
        asOf="2026-11-30"
        tickets={tickets}
        excludedUnknownCycle={0}
        month={{ month: "2026-11", pending_count: 0, byCurrency: [] }}
        onOpen={() => {}}
      >
        <div>续费清单</div>
      </SubscriptionTicketBinder>
    </ThemeProvider>,
  );
}

test("the collapsed binder and the expanded hero each own exactly one fullscreen trigger", () => {
  for (const expanded of [false, true]) {
    const html = renderBook(expanded);
    const [above, book] = html.split('id="subs-ticket-book"');
    const trigger = 'data-testid="subs-fullscreen-trigger"';
    expect(html.split(trigger).length).toBe(2);
    expect(above?.includes(`aria-expanded="${expanded}"`)).toBe(true);
    expect(above!.includes(trigger)).toBe(!expanded);
    expect(above!.includes("全屏翻阅")).toBe(!expanded);
    expect(book!.includes(trigger)).toBe(expanded);
    expect(book!.includes('data-testid="subs-ticket-center"')).toBe(expanded);
    expect(html.includes('data-testid="subs-fullscreen-deck"')).toBe(false);
  }
});

test("an empty binder retains its disclosure without a dead fullscreen action", () => {
  for (const expanded of [false, true]) {
    const html = renderBook(expanded, []);
    expect(html.includes('data-testid="subs-deck-toggle"')).toBe(true);
    expect(html.includes('data-testid="subs-fullscreen-trigger"')).toBe(false);
  }
});

test("companion aside pairs beside the 46rem renewal list on 1360px+ viewports and aligns to 46rem when stacked", () => {
  const html = renderToStaticMarkup(
    <ThemeProvider>
      <SubscriptionTicketBinder
        expanded={false}
        onToggle={() => {}}
        asOf="2026-11-30"
        tickets={[ticket]}
        excludedUnknownCycle={0}
        month={{ month: "2026-11", pending_count: 0, byCurrency: [] }}
        onOpen={() => {}}
        aside={<section data-testid="subs-cadence-strip">周期与支出结构</section>}
      >
        <div>续费清单</div>
      </SubscriptionTicketBinder>
    </ThemeProvider>,
  );
  expect(html.includes('data-testid="subs-overview-layout"')).toBe(true);
  expect(html.includes("min-[1360px]:grid-cols-[minmax(0,46rem)_minmax(20rem,1fr)]")).toBe(true);
  expect(html.includes('data-testid="subs-cadence-aside"')).toBe(true);
  expect(html.includes("max-w-[46rem]")).toBe(true);
  expect(html.includes("min-[1360px]:max-w-none")).toBe(true);
  expect(html.includes('data-testid="subs-fullscreen-trigger"')).toBe(true);
});

const buckets = [
  { id: "monthly", label: "月付", color: "var(--chart-1)", monthlyMinor: 49900, count: 7 },
  { id: "quarterly", label: "季付", color: "var(--chart-2)", monthlyMinor: 11600, count: 1 },
  { id: "yearly", label: "年付", color: "var(--chart-3)", monthlyMinor: 1150, count: 1 },
] as const;

test("noninteractive 2px seams follow raw amounts while the 3-column breakdown list shows amounts and 100-point split", () => {
  const html = renderToStaticMarkup(<CadenceBreakdown buckets={buckets} selected="quarterly" onSelect={() => {}} />);
  const shares = cadenceShares(buckets);
  const lines = html.match(/<line [^>]*>/g) ?? [];
  expect(lines.length).toBe(2);
  for (const [index, line] of lines.entries()) {
    const x = shares[index + 1]!.x;
    expect(line.includes(`x1="${x}" x2="${x}"`)).toBe(true);
    expect(line.includes('stroke="var(--ledger-canvas)" stroke-width="2"')).toBe(true);
    expect(line.includes('vector-effect="non-scaling-stroke" pointer-events="none"')).toBe(true);
  }
  expect(html.includes('data-testid="subs-cadence-legend"')).toBe(true);
  expect(html.includes("¥499.00/月")).toBe(true);
  expect(html.includes("¥116.00/月")).toBe(true);
  expect(html.includes("¥11.50/月")).toBe(true);
  expect(html.match(/>\d+%<\/span>/g)).toEqual([">80%</span>", ">18%</span>", ">2%</span>"]);
  const buttons = html.match(/<button [^>]*>/g) ?? [];
  expect(buttons.length).toBe(3);
  for (const button of buttons) {
    expect(/rounded-full|\bborder\b/.test(button)).toBe(false);
    expect(button.includes("grid-cols-[minmax(0,1fr)_auto_3rem]")).toBe(true);
    expect(button.includes("focus-visible:outline-2")).toBe(true);
    expect(button.includes("aria-pressed:bg-[var(--ledger-selected)]")).toBe(true);
  }
});

test("a tiny middle segment keeps paint on both sides and a lone segment has no seam", () => {
  const tiny = [buckets[0], { ...buckets[1], monthlyMinor: 1 }, buckets[2]];
  const html = renderToStaticMarkup(<CadenceBreakdown buckets={tiny} selected="all" onSelect={() => {}} />);
  const widths = [...html.matchAll(/stroke-width="([^"]+)"/g)].map((match) => Number(match[1]));
  expect(widths.length).toBe(2);
  expect(widths[0]).toBe(widths[1]);
  expect(widths[0]! > 0).toBe(true);
  expect(widths[0]! < 0.01).toBe(true);
  const single = renderToStaticMarkup(<CadenceBreakdown buckets={[buckets[0]]} selected="all" onSelect={() => {}} />);
  expect(single.includes("<line ")).toBe(false);
  expect(single.includes("100%")).toBe(true);
});

test("subs companion clarifies goal timeline destination, scope note, unified lifecycle count, and focus transfer to #subs-all", () => {
  const src = readFileSync(fileURLToPath(new URL("./Subs.tsx", import.meta.url)), "utf8");
  expect(src.includes("查看目标时间轴")).toBe(true);
  expect(src.includes("筛选图表和清单，30 天总额不变")).toBe(true);
  expect(src.includes("不影响左侧")).toBe(false);
  expect(src.includes('data-testid="subs-cadence-filter-status"')).toBe(true);
  expect(src.includes('data-testid="subs-jump-lifecycle-btn"')).toBe(true);
  expect(src.includes('id="subs-all-heading"')).toBe(true);

  const sampleSubs = [
    {
      subscription_id: "s1",
      merchant_name: "Apple iCloud",
      plan_name: "2TB",
      note: null,
      billing_period: "monthly",
      lifecycle_status: "active",
      charges: [],
      price_changes: [],
      forecasts: [],
    },
    {
      subscription_id: "s2",
      merchant_name: "Vercel Pro",
      plan_name: "Team",
      note: null,
      billing_period: "monthly",
      lifecycle_status: "trial",
      charges: [],
      price_changes: [],
      forecasts: [],
    },
    {
      subscription_id: "s3",
      merchant_name: "Spotify",
      plan_name: null,
      note: "家庭",
      billing_period: "yearly",
      lifecycle_status: "ended",
      charges: [],
      price_changes: [],
      forecasts: [],
    },
  ] as unknown as Subscription[];

  expect(
    filterLifecycleSubscriptions(sampleSubs, { flag: "any", cadence: "monthly", status: "all", search: "" }).map((s) => s.subscription_id),
  ).toEqual(["s1", "s2"]);
  expect(
    filterLifecycleSubscriptions(sampleSubs, { flag: "any", cadence: "monthly", status: "active", search: "icloud" }).map((s) => s.subscription_id),
  ).toEqual(["s1"]);
  expect(
    filterLifecycleSubscriptions(sampleSubs, { flag: "any", cadence: "monthly", status: "all", search: "不存在的商户" }),
  ).toEqual([]);
  expect(
    filterLifecycleSubscriptions(sampleSubs, { flag: "any", cadence: "all", status: "stopped", search: "家庭" }).map((s) => s.subscription_id),
  ).toEqual(["s3"]);

  const calls: Array<{ scroll?: ScrollIntoViewOptions; focus?: FocusOptions }> = [];
  const makeTarget = () => ({
    scrollIntoView: (opts?: ScrollIntoViewOptions) => calls.push({ scroll: opts }),
    focus: (opts?: FocusOptions) => calls.push({ focus: opts }),
  }) as unknown as HTMLElement;

  const heading = makeTarget();
  const fakeDoc = { getElementById: (id: string) => (id === "subs-all-heading" ? heading : null) } as unknown as Document;
  const normalWin = { matchMedia: () => ({ matches: false }) } as unknown as Window;
  const reducedWin = { matchMedia: () => ({ matches: true }) } as unknown as Window;

  expect(focusSubscriptionsList(fakeDoc, normalWin)).toBe(heading);
  expect(calls[0]?.scroll).toEqual({ behavior: "smooth", block: "start" });
  expect(calls[1]?.focus).toEqual({ preventScroll: true });

  calls.length = 0;
  expect(focusSubscriptionsList(fakeDoc, reducedWin)).toBe(heading);
  expect(calls[0]?.scroll).toEqual({ behavior: "auto", block: "start" });
  expect(calls[1]?.focus).toEqual({ preventScroll: true });

  const sectionFallback = makeTarget();
  const fallbackDoc = { getElementById: (id: string) => (id === "subs-all" ? sectionFallback : null) } as unknown as Document;
  expect(focusSubscriptionsList(fallbackDoc, reducedWin)).toBe(sectionFallback);
});
