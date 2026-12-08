import { describe, expect, test } from "bun:test";
import type { EntryRow } from "@/mygo";
import { type SubscriptionProfile, deriveSubscriptions } from "./subscriptions";

function entry(id: string, date: string, merchant: string, amount_minor: number, category_id: string, account_name: string): EntryRow {
  return {
    entry_id: id,
    occurred_at: `${date}T09:00:00+08:00`,
    business_date: date,
    amount_minor,
    currency: "CNY",
    direction: "expense",
    account_name,
    category_id,
    category_name: category_id,
    merchant_name: merchant,
    status: "confirmed",
    pending_reason: null,
    source_ref_count: 1,
    revision: 1,
  };
}

const DEMO_PROFILES: SubscriptionProfile[] = [
  { merchant_name: "爱奇艺", plan_name: "黄金会员 · 连续包月", renewal: "auto", cancel_effective_at: "2026-10-12", note: "10-12 在 App 里点了退订，之后仍扣了一期" },
  {
    merchant_name: "Apple Music", plan_name: "个人 · 首月试用", renewal: "auto", category_id: "cat_subscription", started_on: "2026-11-02", trial_until: "2026-12-01",
    billing_period: "monthly", price_minor: 1100, next_renewal_at: "2026-12-02", note: "试用到 12-01，12-02 起自动按月扣",
  },
  {
    merchant_name: "个人域名", plan_name: "年付 · 没开自动续费", renewal: "manual", category_id: "cat_software", billing_period: "yearly", price_minor: 7900,
    next_renewal_at: "2026-12-08", note: "12-08 到期，过期后博客会打不开",
  },
  { merchant_name: "Netflix", plan_name: "标准", renewal: "auto", price_change: { from_minor: 6800, to_minor: 7800, effective_on: "2026-12-12", source: "11-15 官方邮件通知" } },
  { merchant_name: "中国联通", plan_name: "5G 畅爽冰激凌", renewal: "auto", category_id: "cat_subscription", note: "每月 1 日支付宝代扣，与移动及 VPS 同日" },
  { merchant_name: "RackNerd VPS（洛杉矶）", plan_name: "2C2G DC02 节点", renewal: "auto", category_id: "cat_cloud", note: "海外年付云主机，每年 12-01 自动续费" },
  { merchant_name: "搬瓦工 VPS（CN2 GIA）", plan_name: "CN2 GIA-E 节点", renewal: "auto", category_id: "cat_cloud", note: "每季 2 日自动续费，主力海外线路" },
  { merchant_name: "Cloudflare Pro", plan_name: "Pro 站点加速与 WAF", renewal: "auto", category_id: "cat_cloud", note: "每月 8 日信用卡自动续费，与个人域名同日" },
  { merchant_name: "GitHub Copilot", plan_name: "个人开发者", renewal: "auto", category_id: "cat_software", billing_period: "monthly", price_minor: 7000, next_renewal_at: "2026-12-15", note: "演示档案：用于展示软件订阅周期" },
  { merchant_name: "Microsoft 365", plan_name: "个人版", renewal: "auto", category_id: "cat_software", billing_period: "monthly", price_minor: 4900, next_renewal_at: "2026-12-18", note: "演示档案：用于展示软件订阅周期" },
  { merchant_name: "Dropbox", plan_name: "Plus", renewal: "auto", category_id: "cat_cloud", billing_period: "monthly", price_minor: 7900, next_renewal_at: "2026-12-21", note: "演示档案：用于展示云服务周期" },
];

describe("deriveSubscriptions multi-cadence & same-day cluster derivation", () => {
  test("derives monthly, quarterly, and yearly cadences with annualized minor totals and observed accounts", () => {
    const rows: EntryRow[] = [
      // 12-01 monthly x2 (中国移动 + 中国联通)
      entry("m1", "2026-10-01", "中国移动", 8800, "cat_other", "支付宝"),
      entry("m2", "2026-11-01", "中国移动", 8800, "cat_other", "支付宝"),
      entry("u1", "2026-10-01", "中国联通", 5900, "cat_subscription", "支付宝"),
      entry("u2", "2026-11-01", "中国联通", 5900, "cat_subscription", "支付宝"),
      // 12-01 yearly (RackNerd VPS)
      entry("r1", "2024-12-01", "RackNerd VPS（洛杉矶）", 13800, "cat_cloud", "招商银行信用卡"),
      entry("r2", "2025-12-01", "RackNerd VPS（洛杉矶）", 13800, "cat_cloud", "招商银行信用卡"),
      // 12-02 quarterly (搬瓦工 VPS) + monthly (阿里云)
      entry("b1", "2025-12-02", "搬瓦工 VPS（CN2 GIA）", 34800, "cat_cloud", "招商银行信用卡"),
      entry("b2", "2026-03-02", "搬瓦工 VPS（CN2 GIA）", 34800, "cat_cloud", "招商银行信用卡"),
      entry("b3", "2026-06-02", "搬瓦工 VPS（CN2 GIA）", 34800, "cat_cloud", "招商银行信用卡"),
      entry("b4", "2026-09-02", "搬瓦工 VPS（CN2 GIA）", 34800, "cat_cloud", "招商银行信用卡"),
      entry("a1", "2026-10-02", "阿里云", 9900, "cat_cloud", "支付宝"),
      entry("a2", "2026-11-02", "阿里云", 9900, "cat_cloud", "支付宝"),
      // 12-08 monthly (Cloudflare Pro)
      entry("c1", "2026-10-08", "Cloudflare Pro", 14500, "cat_cloud", "招商银行信用卡"),
      entry("c2", "2026-11-08", "Cloudflare Pro", 14500, "cat_cloud", "招商银行信用卡"),
    ];

    const { subs } = deriveSubscriptions(rows, {
      asOf: "2026-11-30",
      earliest: "2025-12-01",
      profiles: DEMO_PROFILES,
    });
    const byName = new Map(subs.map((s) => [s.merchant_name, s]));

    const unicom = byName.get("中国联通");
    expect(unicom?.billing_period).toBe("monthly");
    expect(unicom?.next_renewal_at).toBe("2026-12-01");
    expect(unicom?.monthly_minor).toBe(5900);
    expect(unicom?.last_account_name).toBe("支付宝");

    const racknerd = byName.get("RackNerd VPS（洛杉矶）");
    expect(racknerd?.billing_period).toBe("yearly");
    expect(racknerd?.next_renewal_at).toBe("2026-12-01");
    expect(racknerd?.annualized_minor).toBe(13800);
    expect(racknerd?.monthly_minor).toBe(1150);
    expect(racknerd?.last_account_name).toBe("招商银行信用卡");

    const bwh = byName.get("搬瓦工 VPS（CN2 GIA）");
    expect(bwh?.billing_period).toBe("quarterly");
    expect(bwh?.next_renewal_at).toBe("2026-12-02");
    expect(bwh?.annualized_minor).toBe(139200);
    expect(bwh?.monthly_minor).toBe(11600);
    expect(bwh?.last_account_name).toBe("招商银行信用卡");

    const cf = byName.get("Cloudflare Pro");
    expect(cf?.billing_period).toBe("monthly");
    expect(cf?.next_renewal_at).toBe("2026-12-08");
    expect(cf?.monthly_minor).toBe(14500);

    // Same-day clusters have exact expected counts on 12-01 (3), 12-02 (3), 12-08 (2)
    const countsByDate = new Map<string, number>();
    for (const s of subs) {
      for (const f of s.forecasts) {
        countsByDate.set(f.date, (countsByDate.get(f.date) ?? 0) + 1);
      }
    }
    expect(countsByDate.get("2026-12-01")).toBe(3);
    expect(countsByDate.get("2026-12-02")).toBe(3);
    expect(countsByDate.get("2026-12-08")).toBe(2);
  });
});
