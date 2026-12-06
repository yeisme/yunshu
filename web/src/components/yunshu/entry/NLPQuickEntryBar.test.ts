import { describe, expect, test } from "bun:test";
import { parseQuickEntryLocal } from "./NLPQuickEntryBar";

describe("parseQuickEntryLocal (0ms Chinese NLP quick-entry parser)", () => {
  test("parses full Chinese sentence with date, merchant, AA split, account, category, and tags", () => {
    const res = parseQuickEntryLocal("昨晚和朋友吃海底捞 AA 240 招行卡 #聚餐 #周末", "2026-12-06");
    expect(res.direction).toBe("expense");
    expect(res.amount_minor).toBe(24000);
    expect(res.currency).toBe("CNY");
    expect(res.business_date).toBe("2026-12-05");
    expect(res.merchant_name).toBe("海底捞");
    expect(res.account_hint).toBe("招行卡");
    expect(res.category_hint).toBe("餐饮");
    expect(res.aa_people).toBe(2);
    expect(res.my_share_minor).toBe(12000);
    expect(res.tag_names).toEqual(["聚餐", "周末"]);
    expect(res.engine).toBe("local");
  });

  test("parses multi-person AA and foreign currency", () => {
    const res = parseQuickEntryLocal("前天 Starbucks 3人AA $36.60 #出差", "2026-12-06");
    expect(res.business_date).toBe("2026-12-04");
    expect(res.currency).toBe("USD");
    expect(res.amount_minor).toBe(3660);
    expect(res.aa_people).toBe(3);
    expect(res.my_share_minor).toBe(1220);
    expect(res.tag_names).toEqual(["出差"]);
  });

  test("detects income direction and handles missing amount as null (unknown != 0)", () => {
    const inc = parseQuickEntryLocal("今天发工资 18500 招商银行", "2026-12-06");
    expect(inc.direction).toBe("income");
    expect(inc.amount_minor).toBe(1850000);
    expect(inc.account_hint).toBe("招商银行");

    const noAmt = parseQuickEntryLocal("星巴克咖啡", "2026-12-06");
    expect(noAmt.amount_minor).toBeNull();
    expect(noAmt.category_hint).toBe("餐饮");
  });
});
