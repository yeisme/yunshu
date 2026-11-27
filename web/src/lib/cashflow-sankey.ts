import type { EntryRow } from "@/mygo";

export type SankeyFlowMode = "income_to_expense" | "account_to_category" | "empty";

export interface SankeyNodeItem {
  name: string;
  layer: "income" | "reserve" | "account" | "expense";
  valueMinor: number;
  categoryId?: string | null;
}

export interface SankeyLinkItem {
  source: string;
  target: string;
  valueMinor: number;
}

export interface CashFlowSankeyModel {
  mode: SankeyFlowMode;
  nodes: SankeyNodeItem[];
  links: SankeyLinkItem[];
  totalIncomeMinor: number;
  totalExpenseMinor: number;
  entryCount: number;
}

/**
 * 构建整数分精度资金流向桑基图模型（严格诚实：仅使用 confirmed 账目；无收入时降级为「账户 → 支出分类」，不伪造收入）。
 */
export function buildCashFlowSankey(
  entries: readonly EntryRow[],
  opts: { topN?: number } = {},
): CashFlowSankeyModel {
  const topN = opts.topN ?? 8;
  const confirmed = entries.filter(
    (e) => e.status === "confirmed" && e.amount_minor > 0 && (e.direction === "expense" || e.direction === "income"),
  );

  const expenses = confirmed.filter((e) => e.direction === "expense");
  const incomes = confirmed.filter((e) => e.direction === "income");
  const totalIncomeMinor = incomes.reduce((s, e) => s + e.amount_minor, 0);
  const totalExpenseMinor = expenses.reduce((s, e) => s + e.amount_minor, 0);

  if (expenses.length === 0 && incomes.length === 0) {
    return { mode: "empty", nodes: [], links: [], totalIncomeMinor: 0, totalExpenseMinor: 0, entryCount: 0 };
  }

  // 汇总顶部支出分类，超出 topN 折叠为「其他分类」
  const expenseCatTotals = new Map<string, { minor: number; categoryId: string | null }>();
  for (const e of expenses) {
    const label = e.category_name?.trim() || "未归类";
    const cur = expenseCatTotals.get(label);
    if (cur) {
      cur.minor += e.amount_minor;
    } else {
      expenseCatTotals.set(label, { minor: e.amount_minor, categoryId: e.category_id });
    }
  }
  const topExpenseCats = new Set(
    Array.from(expenseCatTotals.entries())
      .sort((a, b) => b[1].minor - a[1].minor)
      .slice(0, topN)
      .map(([name]) => name),
  );

  // 汇总顶部收入来源（如有）
  const incomeCatTotals = new Map<string, { minor: number; categoryId: string | null }>();
  for (const e of incomes) {
    const label = e.category_name?.trim() || "其他收入";
    const cur = incomeCatTotals.get(label);
    if (cur) {
      cur.minor += e.amount_minor;
    } else {
      incomeCatTotals.set(label, { minor: e.amount_minor, categoryId: e.category_id });
    }
  }
  const topIncomeCats = new Set(
    Array.from(incomeCatTotals.entries())
      .sort((a, b) => b[1].minor - a[1].minor)
      .slice(0, 6)
      .map(([name]) => name),
  );

  const linkMap = new Map<string, SankeyLinkItem>();
  const addLink = (source: string, target: string, minor: number) => {
    if (minor <= 0 || source === target) return;
    const key = `${source}>>>${target}`;
    const existing = linkMap.get(key);
    if (existing) {
      existing.valueMinor += minor;
    } else {
      linkMap.set(key, { source, target, valueMinor: minor });
    }
  };

  const nodeMap = new Map<string, SankeyNodeItem>();
  const touchNode = (name: string, layer: SankeyNodeItem["layer"], addMinor: number, categoryId?: string | null) => {
    const existing = nodeMap.get(name);
    if (existing) {
      existing.valueMinor += addMinor;
    } else {
      nodeMap.set(name, { name, layer, valueMinor: addMinor, categoryId });
    }
  };

  const acctInflow = new Map<string, number>();
  const acctOutflow = new Map<string, number>();

  for (const e of incomes) {
    const rawCat = e.category_name?.trim() || "其他收入";
    const cat = topIncomeCats.has(rawCat) ? rawCat : "其余收入";
    const acct = e.account_name?.trim() || "默认账户";
    const srcName = `收入 · ${cat}`;
    const acctName = `账户 · ${acct}`;
    touchNode(srcName, "income", e.amount_minor, topIncomeCats.has(rawCat) ? e.category_id : null);
    touchNode(acctName, "account", 0);
    addLink(srcName, acctName, e.amount_minor);
    acctInflow.set(acctName, (acctInflow.get(acctName) ?? 0) + e.amount_minor);
  }

  for (const e of expenses) {
    const rawCat = e.category_name?.trim() || "未归类";
    const cat = topExpenseCats.has(rawCat) ? rawCat : "其他分类";
    const acct = e.account_name?.trim() || "默认账户";
    const acctName = `账户 · ${acct}`;
    const dstName = `支出 · ${cat}`;
    touchNode(acctName, "account", 0);
    touchNode(dstName, "expense", e.amount_minor, topExpenseCats.has(rawCat) ? e.category_id : null);
    addLink(acctName, dstName, e.amount_minor);
    acctOutflow.set(acctName, (acctOutflow.get(acctName) ?? 0) + e.amount_minor);
  }

  const mode: SankeyFlowMode = totalIncomeMinor > 0 ? "income_to_expense" : "account_to_category";

  // 平衡每个账户节点的流量（仅当存在收入流向时，如支出 > 当期收入则显式标注「存量资金补充」；反之标注「当期留存」）
  for (const [acctName, node] of nodeMap.entries()) {
    if (node.layer !== "account") continue;
    const inflow = acctInflow.get(acctName) ?? 0;
    const outflow = acctOutflow.get(acctName) ?? 0;
    node.valueMinor = Math.max(inflow, outflow);
    if (mode === "income_to_expense") {
      if (outflow > inflow) {
        const diff = outflow - inflow;
        const reserveName = "存量余额补充";
        touchNode(reserveName, "reserve", diff);
        addLink(reserveName, acctName, diff);
      } else if (inflow > outflow) {
        const diff = inflow - outflow;
        const surplusName = "当期账户留存";
        touchNode(surplusName, "reserve", diff);
        addLink(acctName, surplusName, diff);
      }
    }
  }

  return {
    mode,
    nodes: Array.from(nodeMap.values()),
    links: Array.from(linkMap.values()),
    totalIncomeMinor,
    totalExpenseMinor,
    entryCount: confirmed.length,
  };
}
