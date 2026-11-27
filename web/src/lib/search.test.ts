import { describe, expect, test } from "bun:test";
import { parseSearchPredicates, searchGroupedItems, type SearchItem } from "./search";
import type { EntryRow } from "@/mygo";

function makeEntry(overrides: Partial<EntryRow>): EntryRow {
  return {
    entry_id: "ent_1",
    occurred_at: "2026-11-15T10:00:00+08:00",
    business_date: "2026-11-15",
    merchant_name: "星巴克",
    category_id: "cat_dining",
    category_name: "餐饮",
    direction: "expense",
    amount_minor: 3800,
    currency: "CNY",
    status: "confirmed",
    pending_reason: null,
    account_name: "招行",
    source_ref_count: 1,
    revision: 1,
    ...overrides,
  };
}

describe("parseSearchPredicates", () => {
  test("parses amount bounds, status tokens, month prefix and text terms", () => {
    const pred = parseSearchPredicates("星巴克 >500 <=2000 待确认 2026-11");
    expect(pred.minMinor).toBe(50000);
    expect(pred.minExclusive).toBe(true);
    expect(pred.maxMinor).toBe(200000);
    expect(pred.maxExclusive).toBe(false);
    expect(pred.statusFilter).toBe("pending");
    expect(pred.monthPrefix).toBe("2026-11");
    expect(pred.textTerms).toEqual(["星巴克"]);
  });

  test("parses English status alias and currency prefix", () => {
    const pred = parseSearchPredicates("pending >=¥88.5");
    expect(pred.statusFilter).toBe("pending");
    expect(pred.minMinor).toBe(8850);
    expect(pred.minExclusive).toBe(false);
    expect(pred.textTerms).toEqual([]);
  });
});

describe("searchGroupedItems with predicates", () => {
  const items: SearchItem[] = [
    {
      id: "e1",
      kind: "entry",
      title: "星巴克",
      subtitle: "11-15",
      keywords: "星巴克 餐饮 38",
      amountMinor: 3800,
      sortDate: "2026-11-15",
      route: "/ledger",
      entry: makeEntry({ entry_id: "e1", merchant_name: "星巴克", amount_minor: 3800, status: "confirmed", business_date: "2026-11-15" }),
    },
    {
      id: "e2",
      kind: "entry",
      title: "山姆会员店",
      subtitle: "11-18",
      keywords: "山姆 购物 680 待确认",
      amountMinor: 68000,
      sortDate: "2026-11-18",
      route: "/ledger",
      entry: makeEntry({ entry_id: "e2", merchant_name: "山姆会员店", amount_minor: 68000, status: "pending", business_date: "2026-11-18" }),
    },
    {
      id: "e3",
      kind: "entry",
      title: "机票",
      subtitle: "10-02",
      keywords: "航司 出行 1200",
      amountMinor: 120000,
      sortDate: "2026-10-02",
      route: "/ledger",
      entry: makeEntry({ entry_id: "e3", merchant_name: "机票", amount_minor: 120000, status: "confirmed", business_date: "2026-10-02" }),
    },
  ];

  test("filters by >500", () => {
    const groups = searchGroupedItems(items, ">500");
    expect(groups.length).toBe(1);
    expect(groups[0]!.items.map((x) => x.id).sort()).toEqual(["e2", "e3"]);
  });

  test("combines pending status, amount bound and month prefix", () => {
    const groups = searchGroupedItems(items, "待确认 >500 2026-11");
    expect(groups.length).toBe(1);
    expect(groups[0]!.items.map((x) => x.id)).toEqual(["e2"]);
  });
});
