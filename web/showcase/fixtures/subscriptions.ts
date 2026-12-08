import type { DeckTicketFace } from "@/components/yunshu/subscription/SubscriptionTicketDeck";
import { addDays } from "@/lib/format";

export const asOf = "2026-12-01";

function pass(
  id: string,
  merchant: string,
  plan: string,
  day: number,
  minor: number | null,
  options: Partial<
    Pick<DeckTicketFace, "kind" | "currency" | "billing_period" | "previous_amount_minor">
  > = {},
): DeckTicketFace {
  return {
    key: id,
    subscription_id: id,
    merchant_name: merchant,
    plan_name: plan,
    date: addDays(asOf, day),
    dayOffset: day,
    amount_minor: minor,
    currency: "CNY",
    account_id: null,
    is_forecast: true,
    billing_period: "monthly",
    kind: "renewal",
    price_up: options.previous_amount_minor != null,
    ...options,
  };
}

export const subscriptions = [
  pass("netflix", "Netflix", "高级会员", 2, 7800, { previous_amount_minor: 6800 }),
  pass("unicom", "中国联通", "手机套餐", 4, 5900),
  pass("cloud", "腾讯云轻量", "服务器与流量", 4, null, { kind: "variable" }),
  pass("mobile", "中国移动", "家庭共享套餐", 4, 8800),
  pass("openai", "ChatGPT Plus", "个人方案", 7, 2000, { currency: "USD" }),
  pass("music", "Apple Music", "个人订阅", 9, 1100, { kind: "trial_convert" }),
  pass("copilot", "GitHub Copilot", "Pro", 12, 1000, { currency: "USD" }),
  pass("icloud", "iCloud+ 2TB", "家庭储存空间", 14, 6800),
  pass("spotify", "Spotify", "Premium", 18, 1199, { currency: "USD" }),
  pass("jd", "京东 PLUS", "年度会员", 21, 9900, { billing_period: "yearly" }),
  pass("domain", "个人域名", "域名注册", 24, 8900, { kind: "manual", billing_period: "yearly" }),
  pass("fiber", "宽带年付", "千兆家庭宽带", 28, 96000, { billing_period: "yearly" }),
];
export const featured = [subscriptions[0]!, subscriptions[4]!, subscriptions[5]!, subscriptions[6]!];
