import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { ThemeProvider } from "@/lib/theme";
import { groupRenewals, SubscriptionRenewals } from "./SubscriptionRenewals";
import { formatSameDaySummary, summarizeRenewals } from "./SubscriptionTicketHero";

function ticket(id: string, amount: number | null, day = 1): DeckTicket {
  const date = `2026-12-${String(day).padStart(2, "0")}`;
  return {
    key: id + ":" + date,
    dayOffset: day,
    subscription_id: id,
    merchant_name: id,
    currency: "CNY",
    plan_name: null,
    billing_period: "monthly",
    date,
    amount_minor: amount,
    kind: amount == null ? "variable" : "renewal",
    price_up: false,
    account_id: null,
    is_forecast: true,
  };
}

const tomorrow = [ticket("中国移动", 8800), ticket("中国联通", 5900), ticket("RackNerd VPS", 13800)];

function render(tickets: DeckTicket[], afterCancelCount = 0, priceRiseCount = 0, activeTrialCount = 0) {
  return renderToStaticMarkup(
    <ThemeProvider>
      <SubscriptionRenewals
        tickets={tickets}
        afterCancelCount={afterCancelCount}
        priceRiseCount={priceRiseCount}
        activeTrialCount={activeTrialCount}
        coverage={{ rows: [], unlinkedByCurrency: {}, unlinkedCount: tickets.length }}
        coverageStatus="ready"
        onOpen={() => {}}
      />
    </ThemeProvider>,
  );
}

test("the forecast, daily subtotal and last renewal share the full 30-day schedule", () => {
  const html = render([...tomorrow, ticket("月末续费", 70000, 30)]);
  expect(html.includes("未来 30 天预计扣费")).toBe(true);
  expect(html.includes("¥985.00")).toBe(true);
  expect(html.match(/明天/g)?.length).toBe(1);
  expect(html.match(/12月1日/g)?.length).toBe(1);
  expect(html.match(/当日 3 项 · 合计 ¥285.00/g)?.length).toBe(1);
  expect(html.match(/<time /g)?.length).toBe(2);
  expect(html.match(/data-testid="subs-decision-row-/g)?.length).toBe(4);
  expect(html.includes("12月30日")).toBe(true);
  expect(html.includes("4 项订阅未关联扣款账户")).toBe(true);
  expect(html.includes("subs-renewal-alerts")).toBe(false);
  expect(/同日合扣|当日共|overflow-y-auto|max-h-|已收起|subs-ticket-hero/.test(html)).toBe(false);
  expect(html.match(/text-right text-sm font-semibold/g)?.length).toBe(4);
  expect(html.includes("@2xl:grid-cols-[190px_minmax(0,1fr)]")).toBe(true);
  expect(html.includes("max-w-[51rem]")).toBe(true);
  expect(html.includes("@2xl:grid-cols-[minmax(0,22rem)_88px_128px]")).toBe(true);
  expect(html.includes("col-start-1 row-start-2")).toBe(true);
});

test("unlinked reminder counts subscriptions, filters individual renewals and keeps the full forecast", () => {
  const weekly = { ...ticket("周刊", 500), billing_period: "weekly" as const };
  const second = { ...weekly, key: "周刊:2026-12-08", date: "2026-12-08", dayOffset: 8 };
  const linked = { ...ticket("已关联", 300), account_id: "bank" };
  const tickets = [weekly, linked, second];
  const subset = groupRenewals(tickets, true);
  expect(subset.totalCount).toBe(2);
  expect(subset.unlinkedCount).toBe(1);
  expect(subset.filtered).toBe(true);
  expect([...subset.days.values()]).toEqual([[weekly], [second]]);
  expect([...groupRenewals(tickets, false).days.values()]).toEqual([[weekly, linked], [second]]);
  expect(groupRenewals([linked], true).filtered).toBe(false);
  const html = render(tickets);
  expect(html.includes("1 项订阅未关联扣款账户")).toBe(true);
  expect(html.includes("查看未关联")).toBe(true);
  expect(html.includes('aria-controls="subs-reminders-list" aria-pressed="false"')).toBe(true);
  expect(html.includes("¥13.00")).toBe(true);
  expect(render([linked]).includes("subs-unlinked-filter")).toBe(false);
  expect(render([linked]).includes("未关联扣款账户")).toBe(false);
});

test("all-unlinked ratios count each subscription once and preserve every weekly renewal", () => {
  const items = Array.from({ length: 10 }, (_, i) => ticket(`服务${i}`, 100, i + 1));
  const tickets = [...items, ticket("服务0", 100, 15), ticket("服务0", 100, 22)];
  const result = groupRenewals(tickets, true);
  expect(result.totalCount).toBe(10);
  expect(result.unlinkedCount).toBe(10);
  expect(result.filtered).toBe(true);
  expect([...result.days.values()].flat()).toEqual(tickets);
  expect(groupRenewals([], true)).toEqual({ days: new Map(), totalCount: 0, unlinkedCount: 0, filtered: false });
});

test("only present exceptions appear and the empty list does not claim zero charges", () => {
  const html = render([{ ...ticket("试用", 300), kind: "trial_convert" }], 2, 0, 1);
  expect(html.includes("退订后仍扣费 2 笔")).toBe(true);
  expect(html.includes("试用将转正 1 项")).toBe(true);
  expect(html.includes("涨价")).toBe(false);
  const undated = render([], 0, 1, 2);
  expect(undated.includes("2 项试用中")).toBe(true);
  expect(undated.includes("试用将转正")).toBe(false);
  expect(undated.includes("涨价 1 项")).toBe(true);
  const empty = render([]);
  expect(empty.includes("暂无到期续费")).toBe(true);
  expect(/¥0|未关联|subs-renewal-alerts|subs-forecast-total/.test(empty)).toBe(false);
});

test("currency totals are separate and manual or unknown amounts never inflate the forecast", () => {
  const tickets: DeckTicket[] = [
    ...tomorrow,
    { ...ticket("外币", 500), currency: "JPY" },
    { ...ticket("手动", 5600), kind: "manual" },
    ticket("不定额", null),
  ];
  expect(summarizeRenewals(tickets, false)).toEqual({
    amount: "¥285.00 + JPY 500",
    currencyNote: "含外币不折算",
    manualCount: 1,
    variableCount: 1,
  });
  expect(summarizeRenewals(tickets, true).amount).toBe("••••");
  expect(formatSameDaySummary(tickets, true).includes("285")).toBe(false);
  const html = render(tickets);
  expect(html.includes("1 笔手动续费、1 笔不定额未计入预计金额")).toBe(true);
  expect(html.includes("需手动续费")).toBe(true);
  expect(html.includes("金额不定")).toBe(true);
  expect(html.includes("¥56.00")).toBe(true);
});
