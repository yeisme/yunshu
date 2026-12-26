import { describe, expect, test } from "bun:test";
import type { EntryRow } from "@/mygo";
import { buildCashFlowSankey, cashFlowCurrencies, flowSelection, paperFlowLayout } from "./cashflow-sankey";

function makeEntry(overrides: Partial<EntryRow>): EntryRow {
  return {
    entry_id: "led_test",
    business_date: "2026-11-15",
    occurred_at: "2026-11-15T10:00:00+08:00",
    merchant_name: "测试商户",
    category_id: "cat_food",
    category_name: "餐饮",
    account_name: "招商银行",
    amount_minor: 10000,
    currency: "CNY",
    direction: "expense",
    status: "confirmed",
    pending_reason: null,
    source_ref_count: 1,
    revision: 1,
    ...overrides,
  };
}

describe("buildCashFlowSankey", () => {
  test("builds 3-layer income -> account -> expense DAG and excludes pending entries", () => {
    const entries: EntryRow[] = [
      makeEntry({ entry_id: "1", direction: "income", category_name: "工资薪金", account_name: "招商银行", amount_minor: 2000000 }),
      makeEntry({ entry_id: "2", direction: "expense", category_name: "餐饮", account_name: "招商银行", amount_minor: 35000 }),
      makeEntry({ entry_id: "3", direction: "expense", category_name: "居住", account_name: "招商银行", amount_minor: 500000 }),
      makeEntry({ entry_id: "4", direction: "expense", status: "pending", category_name: "未确认", account_name: "招商银行", amount_minor: 99999 }),
    ];
    const model = buildCashFlowSankey(entries);
    expect(model.mode).toBe("income_to_expense");
    expect(model.totalIncomeMinor).toBe(2000000);
    expect(model.totalExpenseMinor).toBe(535000);
    expect(model.entryCount).toBe(3);

    const surplusLink = model.links.find((l) => l.target === "surplus");
    expect(surplusLink?.valueMinor).toBe(1465000);
  });

  test("honestly falls back to account -> category when no confirmed income exists", () => {
    const entries: EntryRow[] = [
      makeEntry({ entry_id: "1", direction: "expense", category_name: "咖啡", account_name: "微信零钱", amount_minor: 3200 }),
      makeEntry({ entry_id: "2", direction: "expense", category_name: "交通", account_name: "微信零钱", amount_minor: 1500 }),
    ];
    const model = buildCashFlowSankey(entries);
    expect(model.mode).toBe("account_to_category");
    expect(model.totalIncomeMinor).toBe(0);
    expect(model.totalExpenseMinor).toBe(4700);
    expect(model.links.length).toBe(2);
    expect(model.nodes.some((n) => n.layer === "income")).toBe(false);
  });

  test("returns empty mode when no confirmed entries exist", () => {
    const model = buildCashFlowSankey([]);
    expect(model.mode).toBe("empty");
    expect(model.nodes).toEqual([]);
    expect(model.links).toEqual([]);
  });
});

test("同名分类按 ID 分开，标签与账户、其余分组同名时也不串线", () => {
  const model = buildCashFlowSankey([
    makeEntry({ category_id: "a", category_name: "其他", account_name: "其他" }),
    makeEntry({ category_id: "b", category_name: "其他", account_name: "其他" }),
    makeEntry({ category_id: "c", category_name: "其余支出", account_name: "其他" }),
    makeEntry({ category_id: "d", category_name: "其他", account_name: "其他", direction: "income" }),
  ]);
  expect(model.nodes.filter(n => n.name === "其他").length).toBe(4);
  expect(new Set(model.nodes.map(n => n.id)).size).toBe(model.nodes.length);
  expect(model.links.every(l => l.source !== l.target)).toBe(true);
  expect(model.links.filter(l => !l.estimated).length).toBe(4);
  expect(model.nodes.find(n => n.categoryId === "a")?.count).toBe(1);
});

const bankRows = [
  makeEntry({ entry_id: "salary", account_name: "A", direction: "income", amount_minor: 2400000 }),
  makeEntry({ entry_id: "shopping", account_name: "A", amount_minor: 467430 }),
  makeEntry({ entry_id: "card", account_name: "B", amount_minor: 178343 }),
  makeEntry({ entry_id: "alipay", account_name: "C", amount_minor: 107138 }),
  makeEntry({ entry_id: "wechat", account_name: "D", amount_minor: 19960 }),
];

test("账户差额逐户计算，补充在左、留存在右，金额与笔数不计推算，不把工资连到其他账户", () => {
  const model = buildCashFlowSankey(bankRows);
  expect(model.totalIncomeMinor).toBe(2400000);
  expect(model.totalExpenseMinor).toBe(772871);
  expect(model.entryCount).toBe(5);
  const deficit = model.nodes.find(n => n.id === "deficit")!;
  const surplus = model.nodes.find(n => n.id === "surplus")!;
  expect(deficit.column).toBe("source");
  expect(deficit.valueMinor).toBe(305441);
  expect(surplus.column).toBe("destination");
  expect(surplus.valueMinor).toBe(1932570);
  expect(deficit.count + surplus.count).toBe(0);
  expect(surplus.valueMinor - deficit.valueMinor).toBe(1627129);
  for (const account of model.nodes.filter(n => n.layer === "account")) {
    const ins = model.links.filter(l => l.target === account.id).reduce((s, l) => s + l.valueMinor, 0);
    const outs = model.links.filter(l => l.source === account.id).reduce((s, l) => s + l.valueMinor, 0);
    expect(ins).toBe(outs);
  }
  const source = model.nodes.find(n => n.layer === "income")!;
  const selected = flowSelection(model, source.id);
  expect(selected.links.length).toBe(1);
  expect(selected.adjacent.has(model.nodes.find(n => n.name === "B")!.id)).toBe(false);
  expect(selected.adjacent.has(model.nodes.find(n => n.layer === "expense")!.id)).toBe(false);
  const band = selected.links[0]!;
  expect(flowSelection(model, band.id).adjacent.size).toBe(3);
  expect(band.rows.map(r => r.entry_id)).toEqual(["salary"]);
});

test("按原币切换，已折算金额不二次计入，退款、转账、负额、零值及未确认记录不进图", () => {
  const rows = [
    makeEntry({ currency: "USD", amount_minor: 671, settlement_currency: "CNY", settlement_amount_minor: 4921 }),
    makeEntry({ currency: "jpy", amount_minor: 2000 }),
    makeEntry({ currency: "CNY", amount_minor: 174 }),
    ...["refund", "transfer"].map(direction => makeEntry({ direction })),
    ...["pending", "voided", "excluded"].map(status => makeEntry({ status, currency: "EUR" })),
    ...[0, -100, 1.1, NaN, Infinity].map(amount_minor => makeEntry({ amount_minor })),
  ];
  expect(cashFlowCurrencies(rows)).toEqual(["CNY", "JPY", "USD"]);
  expect(buildCashFlowSankey(rows).totalExpenseMinor).toBe(174);
  expect(buildCashFlowSankey(rows, { currency: "JPY" }).totalExpenseMinor).toBe(2000);
  expect(buildCashFlowSankey(rows, { currency: "USD" }).totalExpenseMinor).toBe(671);
  expect(buildCashFlowSankey(rows, { currency: "EUR" }).mode).toBe("empty");
});

test("隐私模式不出现收支差额，连线、位置、分组不随金额变化", () => {
  const shape = (rows: EntryRow[]) => {
    const model = buildCashFlowSankey(rows, { masked: true, topN: 2 });
    expect(model.links.some(l => l.estimated)).toBe(false);
    const layout = paperFlowLayout(model, 975, 180, true);
    expect(new Set(layout.bands.map(b => b.width)).size).toBe(1);
    return {
      nodes: layout.tickets.map(t => [t.node.id, t.x, t.y]),
      bands: layout.bands.map(b => [b.path, b.width]),
    };
  };
  const rows = bankRows.map(r => ({ ...r, category_id: r.entry_id }));
  expect(shape(rows)).toEqual(shape(rows.map((r, i) => ({ ...r, amount_minor: (i + 1) * 200 }))));
});

test("可缩放纸带两端挂在相邻票签上，保留小额、高额与其余分组的逐笔来源", () => {
  const rows = Array.from({ length: 133 }, (_, i) => makeEntry({
    entry_id: "e" + i, account_name: "账户" + i % 7, amount_minor: i + 1,
    category_id: "c" + i % 13, category_name: "类" + i % 13,
  }));
  const model = buildCashFlowSankey(rows, { topN: 3 });
  expect(model.nodes.filter(n => n.layer === "expense").length).toBe(4);
  expect(model.nodes.find(n => n.id === "rest-expense")?.categoryId).toBe(null);
  expect(model.links.flatMap(l => l.rows).length).toBe(133);
  for (const width of [740, 1024, 1576]) {
    const layout = paperFlowLayout(model, width, 280, false);
    expect(layout.columns).toEqual(["account", "destination"]);
    for (const band of layout.bands) {
      expect(band.width > 0 && !/NaN|Infinity/.test(band.path)).toBe(true);
      expect(band.midX > 0 && band.midX < width).toBe(true);
      expect(band.midY > 0 && band.midY < layout.height).toBe(true);
    }
    expect(layout.tickets.every(t => t.x + t.width <= width)).toBe(true);
  }
});

test("未归类收入沿用账目中注明的付款方，仍按真实分类和消费方向分组", () => {
  const rows = ["工资入账", "利息", "利息"].map((merchant_name, i) => makeEntry({
    entry_id: String(i), direction: "income", category_name: "未归类", category_id: null, merchant_name,
  }));
  const { nodes, links } = buildCashFlowSankey([...rows, makeEntry({ category_name: "未归类", merchant_name: "午饭" })]);
  expect(nodes.filter(n => n.layer === "income").map(n => [n.name, n.count, n.categoryId])).toEqual([
    ["工资入账", 1, null], ["利息", 2, null],
  ]);
  expect(nodes.find(n => n.layer === "expense")?.name).toBe("未归类");
  expect(links.flatMap(l => l.rows).length).toBe(4);
});
