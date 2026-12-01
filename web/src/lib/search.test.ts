import { describe, expect, test } from "bun:test";
import {
  buildAccountSearchItems,
  buildCategorySearchItems,
  buildCommandSearchItems,
  parseSearchPredicates,
  searchGroupedItems,
  type SearchItem,
} from "./search";
import type { AccountSnapshot, EntryRow } from "@/mygo";
import type { ManagedCategory } from "@/lib/categories";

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

describe("prefix syntax & new entity indexers (@account, #category, $fx, >command)", () => {
  const accounts: AccountSnapshot[] = [
    {
      account_id: "acct_cmb_usd",
      name: "招行全币种卡",
      account_type: "card",
      institution: "招商银行",
      currency: "USD",
      last4: "8899",
      status: "active",
      source_id: null,
      opened_on: "2024-01-01",
      closed_on: null,
      revision: 1,
      updated_at: "2026-11-01T00:00:00Z",
    },
    {
      account_id: "acct_alipay",
      name: "支付宝",
      account_type: "wallet",
      institution: "蚂蚁集团",
      currency: "CNY",
      last4: null,
      status: "active",
      source_id: null,
      opened_on: "2020-01-01",
      closed_on: null,
      revision: 1,
      updated_at: "2026-11-01T00:00:00Z",
    },
  ];
  const categories: ManagedCategory[] = [
    {
      category_id: "cat_dining",
      name: "餐饮美食",
      kind: "expense",
      icon_key: "utensils",
      group_tag: null,
      status: "active",
      is_system: true,
      sort_order: 1,
      revision: 1,
    },
  ];

  const allItems = [
    ...buildAccountSearchItems(accounts),
    ...buildCategorySearchItems(categories),
    ...buildCommandSearchItems(),
    {
      id: "e_usd",
      kind: "entry" as const,
      title: "OpenAI",
      subtitle: "11-20 · 订阅 · 招行全币种卡",
      keywords: "openai 订阅 usd 20",
      amountMinor: 2000,
      currency: "USD",
      route: "/ledger",
      entry: makeEntry({
        entry_id: "e_usd",
        merchant_name: "OpenAI",
        amount_minor: 2000,
        currency: "USD",
      }),
    },
  ];

  test("filters accounts via @ prefix and matches last4 and brand alias", () => {
    const groups = searchGroupedItems(allItems, "@8899");
    expect(groups.length).toBe(1);
    expect(groups[0]!.kind).toBe("account");
    expect(groups[0]!.items[0]!.id).toBe("account:acct_cmb_usd");

    const aliasGroups = searchGroupedItems(allItems, "@招行");
    expect(aliasGroups.length).toBe(1);
    expect(aliasGroups[0]!.items[0]!.id).toBe("account:acct_cmb_usd");
  });

  test("filters categories via # prefix", () => {
    const groups = searchGroupedItems(allItems, "#餐饮");
    expect(groups.length).toBe(1);
    expect(groups[0]!.kind).toBe("category");
    expect(groups[0]!.items[0]!.id).toBe("category:cat_dining");
  });

  test("filters foreign currency items via $USD prefix without breaking >500", () => {
    const groups = searchGroupedItems(allItems, "$USD");
    const ids = groups.flatMap((g) => g.items.map((x) => x.id));
    expect(ids.includes("account:acct_cmb_usd")).toBe(true);
    expect(ids.includes("e_usd")).toBe(true);
    expect(ids.includes("account:acct_alipay")).toBe(false);
  });

  test("filters commands via > prefix without breaking numeric >500", () => {
    const cmdGroups = searchGroupedItems(allItems, ">切换");
    expect(cmdGroups.every((g) => g.kind === "command")).toBe(true);
    expect(cmdGroups[0]!.items.some((x) => x.id === "cmd:toggle-dataset")).toBe(true);

    const numPred = parseSearchPredicates(">500");
    expect(numPred.scopePrefix).toBe(undefined);
    expect(numPred.minMinor).toBe(50000);
  });
});
