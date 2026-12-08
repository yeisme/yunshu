import { describe, expect, test } from "bun:test";
import type { EntryRow } from "@/mygo";
import { DEMO_PROFILES, deriveSubscriptions } from "./subscriptions";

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
