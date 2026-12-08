import { describe, expect, test } from "bun:test";
import {
  buildAccountSearchItems,
  buildAssetSearchItems,
  buildCategorySearchItems,
  buildCommandSearchItems,
  buildEntrySearchItems,
  buildGoalSearchItems,
  buildLiabilitySearchItems,
  buildPageSearchItems,
  ledgerFastSearchPlan,
  ledgerSearchPlan,
  parseSearchPredicates,
  readSearchViewStyle,
  SEARCH_COMMANDS,
  SEARCH_PAGES,
  SEARCH_SCOPES,
  searchGroupedItems,
  writeSearchViewStyle,
  type SearchItem,
} from "./search";
import type {
  AccountSnapshot,
  AssetValuation,
  EntityAttachmentSummary,
  EntryRow,
  Goal,
  Liability,
} from "@/mygo";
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
      sortTimeMs: Date.parse("2026-11-15"),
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
      sortTimeMs: Date.parse("2026-11-18"),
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
      sortTimeMs: Date.parse("2026-10-02"),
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
      card_network: "visa",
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
      card_network: null,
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
    expect(cmdGroups[0]!.items.some((x) => x.id === "cmd:toggle-dataset")).toBe(false);

    const numPred = parseSearchPredicates(">500");
    expect(numPred.scopePrefix).toBe(undefined);
    expect(numPred.minMinor).toBe(50000);
  });

  test("includes action:paste-quick-entry command with ⌘⇧V", () => {
    const cmdGroups = searchGroupedItems(allItems, ">截图");
    const pasteCmd = cmdGroups.flatMap((g) => g.items).find((x) => x.id === "action:paste-quick-entry");
    expect(Boolean(pasteCmd)).toBe(true);
    expect(pasteCmd!.title).toBe("粘贴截图快记");
    expect(pasteCmd!.shortcut).toBe("⌘⇧V");
  });
});

describe("Wave 13B: assets, liabilities, attachment summaries & ! flag filters", () => {
  const assets: AssetValuation[] = [
    {
      asset_id: "ast_cash_cmb",
      name: "招行朝朝宝",
      asset_class: "cash",
      liquidity: "T+0",
      market_value_minor: 5200000,
      cost_minor: 5000000,
      valuation_source: "statement",
      valuation_at: "2026-11-28",
      stale_after_days: 30,
      stale_days: 2,
      valuation_status: "fresh",
      goal_id: null,
      auto_inflow_minor: null,
      currency: "CNY",
    },
    {
      asset_id: "ast_usd_eq",
      name: "美股指数 ETF",
      asset_class: "equity",
      liquidity: "T+1",
      market_value_minor: 14400000,
      cost_minor: 12000000,
      valuation_source: "market",
      valuation_at: "2026-10-01",
      stale_after_days: 30,
      stale_days: 58,
      valuation_status: "stale",
      goal_id: null,
      auto_inflow_minor: null,
      currency: "USD",
      original_value_minor: 2000000,
    },
  ];

  const liabilities: Liability[] = [
    {
      liability_id: "liab_mortgage",
      name: "工行公积金房贷",
      type: "mortgage",
      link_status: "manual",
      balance_minor: 85000000,
      billed_minor: null,
      unbilled_minor: null,
      unbilled_known: true,
      short_term_minor: 4800000,
      annual_rate: 0.0285,
      apr: 0.0285,
      installment: null,
      due_on: "2026-12-10",
      note: "每月10号扣款",
      currency: "CNY",
    },
    {
      liability_id: "liab_unlinked_card",
      name: "某信用卡",
      type: "credit_card",
      link_status: "unlinked",
      balance_minor: null,
      billed_minor: null,
      unbilled_minor: null,
      unbilled_known: false,
      short_term_minor: null,
      annual_rate: null,
      apr: null,
      installment: null,
      due_on: null,
      note: "",
      currency: "CNY",
    },
  ];

  const entries: EntryRow[] = [
    makeEntry({
      entry_id: "ent_pending_ev",
      merchant_name: "盒马鲜生",
      amount_minor: 12800,
      status: "pending",
      currency: "CNY",
    }),
    makeEntry({
      entry_id: "ent_usd_unsettled",
      merchant_name: "Cursor",
      amount_minor: 2000,
      status: "confirmed",
      currency: "USD",
    }),
    makeEntry({
      entry_id: "ent_usd_settled",
      merchant_name: "Apple Store",
      amount_minor: 9900,
      status: "confirmed",
      currency: "USD",
      settlement_currency: "CNY",
      settlement_amount_minor: 71800,
    }),
  ];

  const goals: Goal[] = [
    {
      goal_id: "goal_kyoto",
      name: "京都秋枫旅行",
      short_name: "秋游",
      kind: "goal",
      category: "travel",
      currency: "CNY",
      priority_rank: 1,
      target_date: "2027-10-01",
      funds_needed_by: "2027-09-01",
      lead_reason: "预算 2 万",
      date_flexibility: "flexible",
      max_delay_months: 0,
      target_amount_minor: 2000000,
      price_minor: null,
      down_ratio: null,
      extra_costs: [],
      loan_plan: [],
      pace: { v_minor: 100000, source: "manual" },
      progress: {
        saved_minor: 500000,
        paid_minor: 0,
        total_minor: 2000000,
        need_minor: 1500000,
        remain_minor: 1500000,
        pct: 25,
        auto_inflow_minor: 0,
      },
      required_monthly: { n: 10, pmt_minor: 150000, pmt_r2_minor: 150000 },
      projected_date: "2027-09-01",
      late_months: null,
      required_return: null,
      urgency: null,
      feasibility: {
        tier: "feasible",
        label: "可行",
        reasons: [],
        levers: [],
        capacity_done: null,
        buy_date: null,
        avg_ratio: null,
        required_return_capacity: null,
        bucket: "active",
      },
      post_purchase_health: null,
    },
  ];

  const entrySummaries: Record<string, EntityAttachmentSummary> = {
    ent_pending_ev: {
      entity_id: "ent_pending_ev",
      count: 2,
      first_link_id: "lnk_e1",
      first_thumb_link_id: "lnk_e1",
      has_image: true,
    },
  };
  const assetSummaries: Record<string, EntityAttachmentSummary> = {
    ast_cash_cmb: {
      entity_id: "ast_cash_cmb",
      count: 1,
      first_link_id: "lnk_a1",
      first_thumb_link_id: "lnk_a1",
      has_image: true,
    },
  };
  const goalSummaries: Record<string, EntityAttachmentSummary> = {
    goal_kyoto: {
      entity_id: "goal_kyoto",
      count: 1,
      first_link_id: "lnk_g1",
      first_thumb_link_id: "lnk_g1",
      has_image: true,
    },
  };

  const indexedItems: SearchItem[] = [
    ...buildAssetSearchItems(assets, assetSummaries),
    ...buildLiabilitySearchItems(liabilities),
    ...buildEntrySearchItems(entries, entrySummaries),
    ...buildGoalSearchItems(goals, goalSummaries),
  ];

  test("registers ! flag scope in SEARCH_SCOPES", () => {
    expect(SEARCH_SCOPES.some((s) => s.id === "flag" && s.prefix === "!")).toBe(true);
  });

  test("builds asset and liability items routed to /balance with attachment summaries", () => {
    const assetItem = indexedItems.find((x) => x.id === "asset:ast_cash_cmb");
    expect(Boolean(assetItem)).toBe(true);
    expect(assetItem!.kind).toBe("asset");
    expect(assetItem!.route).toBe("/balance");
    expect(assetItem!.attachmentCount).toBe(1);
    expect(assetItem!.firstThumbLinkId).toBe("lnk_a1");

    const liabItem = indexedItems.find((x) => x.id === "liability:liab_mortgage");
    expect(Boolean(liabItem)).toBe(true);
    expect(liabItem!.kind).toBe("liability");
    expect(liabItem!.route).toBe("/balance");
    expect(liabItem!.statusLabel).toBe("房贷");

    const byName = searchGroupedItems(indexedItems, "公积金房贷");
    expect(byName.some((g) => g.kind === "liability" && g.items[0]!.id === "liability:liab_mortgage")).toBe(true);

    const staleAsset = indexedItems.find((x) => x.id === "asset:ast_usd_eq");
    expect(staleAsset!.statusLabel).toBe("估值过期");
    const unlinkedLiab = indexedItems.find((x) => x.id === "liability:liab_unlinked_card");
    expect(unlinkedLiab!.statusLabel).toBe("未接入");
  });

  test("parses and filters !pending / !待确认", () => {
    const p1 = parseSearchPredicates("!pending");
    expect(p1.scopePrefix).toBe("flag");
    expect(p1.statusFilter).toBe("pending");
    expect(parseSearchPredicates("!待确认").statusFilter).toBe("pending");

    const groups = searchGroupedItems(indexedItems, "!pending");
    const ids = groups.flatMap((g) => g.items.map((x) => x.id));
    expect(ids).toEqual(["entry:ent_pending_ev"]);
  });

  test("parses and filters !evidence / !凭证 / !has:evidence across entity types", () => {
    for (const q of ["!evidence", "!凭证", "!has:evidence"]) {
      const pred = parseSearchPredicates(q);
      expect(pred.scopePrefix).toBe("flag");
      expect(pred.hasEvidenceOnly).toBe(true);
    }

    const ids = searchGroupedItems(indexedItems, "!evidence")
      .flatMap((g) => g.items.map((x) => x.id))
      .sort();
    expect(ids).toEqual(["asset:ast_cash_cmb", "entry:ent_pending_ev", "goal:goal_kyoto"]);
    expect(ids.includes("entry:ent_usd_unsettled")).toBe(false);
    expect(ids.includes("liability:liab_mortgage")).toBe(false);
  });

  test("parses and filters !unsettled / !待结算 excluding settled FX and non-entry USD assets", () => {
    expect(parseSearchPredicates("!unsettled").unsettledOnly).toBe(true);
    expect(parseSearchPredicates("!待结算").unsettledOnly).toBe(true);

    const ids = searchGroupedItems(indexedItems, "!unsettled").flatMap((g) =>
      g.items.map((x) => x.id),
    );
    expect(ids).toEqual(["entry:ent_usd_unsettled"]);
    expect(ids.includes("entry:ent_usd_settled")).toBe(false);
    expect(ids.includes("asset:ast_usd_eq")).toBe(false);
  });

  test("handles unknown !flag token negatively without returning false positives", () => {
    const groups = searchGroupedItems(indexedItems, "!nonexistentflag");
    expect(groups).toEqual([]);
  });
});

test("ranks equally relevant entries by instant before truncating, including sub-millisecond ties", () => {
  const stamps = ["2026-11-15T02:00:00.000000001Z", "2026-11-15T10:00:00.000000003+08:00", "2026-11-14T21:00:00.000000002-05:00"];
  const index = buildEntrySearchItems(stamps.map((occurred_at, i) => makeEntry({ occurred_at, entry_id: String(i) })));
  const [group] = searchGroupedItems(index, "星巴克", { maxEntries: 2 });
  expect(group!.totalMatches).toBe(3);
  expect(group!.items.map((item) => item.id)).toEqual(["entry:1", "entry:2"]);
});

test("keeps exact group totals and the best matches when later batches outrank early hits", () => {
  const items = Array.from({ length: 101 }, (_, i) => makeEntry({
    entry_id: String(i), merchant_name: i % 3 ? "咖啡店" : "咖啡",
    occurred_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
  }));
  const index = buildEntrySearchItems(items);
  const [group] = searchGroupedItems(index, "咖啡", { maxEntries: 4 });
  expect(group!.totalMatches).toBe(101);
  expect(group!.items.map((x) => x.id)).toEqual(["entry:99", "entry:96", "entry:93", "entry:90"]);
});


test("ledger candidates use bounded filters and only report exact server counts", () => {
  for (const q of ["", "@招行", "#餐饮", ">切换"]) expect(ledgerSearchPlan(q, "all")).toBe(null);
  expect(ledgerSearchPlan("待确认 2024-02", "all")).toEqual({
    query: { page_size: 100, status: "pending", from: "2024-02-01", to: "2024-02-29" }, exactTotal: true,
  });
  expect(ledgerSearchPlan("!evidence", "all")?.query.has_evidence).toBe(true);
  expect(ledgerSearchPlan("!unsettled", "all")?.exactTotal).toBe(false);
  expect(ledgerSearchPlan(">500", "all")).toEqual({ query: { page_size: 100, sort: "amount_minor", desc: true }, exactTotal: false });
  expect(ledgerSearchPlan("星巴克", "all")?.query.keyword).toBe("星巴克");
  expect(ledgerSearchPlan("missing_evidence", "entry")?.query.keyword).toBe(undefined);
});

describe("v2.2 Agent-First search pages, commands & view style", () => {
  test("indexes /agents page and cmd:open-agents while retiring venture/reimbursement entries", () => {
    const pages = buildPageSearchItems();
    const agentsPage = pages.find((p) => p.route === "/agents");
    expect(Boolean(agentsPage)).toBe(true);
    expect(agentsPage!.title).toBe("Agent 与连接");
    expect(SEARCH_PAGES.some((p) => p.route === "/ventures")).toBe(false);
    expect(pages.map((p) => [p.route, p.pageIcon])).toEqual([
      ["/overview", "LayoutGrid"],
      ["/ledger", "ReceiptText"],
      ["/accounts", "Wallet"],
      ["/investments", "TrendingUp"],
      ["/recurring", "CalendarSync"],
      ["/planning", "Compass"],
      ["/agents", "Bot"],
      ["/settings", "Settings"],
    ]);
    expect(new Set(pages.map((p) => p.pageIcon)).size).toBe(8);

    const commands = buildCommandSearchItems();
    const openAgents = commands.find((c) => c.id === "cmd:open-agents");
    expect(Boolean(openAgents)).toBe(true);
    expect(openAgents!.route).toBe("/agents");
    expect(SEARCH_COMMANDS.some((c) => c.id === "cmd:create-agent-key")).toBe(true);

    const hits = searchGroupedItems([...pages, ...commands], "mcp");
    const ids = hits.flatMap((g) => g.items.map((x) => x.id));
    expect(ids.includes("page:/agents")).toBe(true);
    expect(ids.includes("cmd:open-agents")).toBe(true);
  });

  test("persists list / cards view style preference safely", () => {
    expect(readSearchViewStyle()).toBe("list");
    expect(writeSearchViewStyle("cards")).toBe("cards");
    expect(writeSearchViewStyle("list")).toBe("list");
  });

  test("ledgerFastSearchPlan translates FTS5 query, amount bounds, status, month, evidence, and entry IDs", () => {
    expect(ledgerFastSearchPlan("", "all")).toBe(null);
    expect(ledgerFastSearchPlan(">agent", "all")).toBe(null);
    expect(ledgerFastSearchPlan("@招行", "all")).toBe(null);
    expect(ledgerFastSearchPlan("星巴克", "all")).toEqual({
      request: { limit: 60, query: "星巴克" },
      entryId: undefined,
      exactTotal: true,
    });
    expect(ledgerFastSearchPlan(">500", "all")).toEqual({
      request: { limit: 60, min_minor: 50000 },
      entryId: undefined,
      exactTotal: true,
    });
    expect(ledgerFastSearchPlan("待确认", "all")).toEqual({
      request: { limit: 60, status: "pending" },
      entryId: undefined,
      exactTotal: true,
    });
    expect(ledgerFastSearchPlan("!凭证 2026-11", "all")).toEqual({
      request: { limit: 60, has_evidence: true, month: "2026-11" },
      entryId: undefined,
      exactTotal: true,
    });
    expect(ledgerFastSearchPlan("2026-11-28", "all")?.request).toEqual({
      limit: 60,
      from: "2026-11-28",
      to: "2026-11-28",
    });
    expect(ledgerFastSearchPlan("led_demo_001", "all")?.entryId).toBe("led_demo_001");
  });
});
