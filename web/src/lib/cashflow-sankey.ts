import type { EntryRow } from "@/mygo";

export type SankeyFlowMode = "income_to_expense" | "account_to_category" | "empty";
export type FlowColumn = "source" | "account" | "destination";
export type FlowDirection = "income" | "expense";

export interface SankeyNodeItem {
  id: string;
  name: string;
  column: FlowColumn;
  layer: FlowDirection | "reserve" | "account";
  categoryId?: string | null;
  /** Accounts have two real totals. Their maximum is for layout only. */
  valueMinor: number;
  inflow: number;
  outflow: number;
  count: number;
}

export interface SankeyLinkItem {
  id: string;
  source: string;
  target: string;
  valueMinor: number;
  rows: EntryRow[];
  estimated: boolean;
}

export interface CashFlowSankeyModel {
  mode: SankeyFlowMode;
  currency: string;
  nodes: SankeyNodeItem[];
  links: SankeyLinkItem[];
  totalIncomeMinor: number;
  totalExpenseMinor: number;
  entryCount: number;
}

const eligible = (e: EntryRow) => e.status === "confirmed" && Number.isSafeInteger(e.amount_minor) &&
  e.amount_minor > 0 && (e.direction === "expense" || e.direction === "income");
export const flowCurrency = (e: EntryRow) => e.currency?.trim().toUpperCase() || "未标币种";

export function cashFlowCurrencies(entries: readonly EntryRow[]) {
  return [...new Set(entries.filter(eligible).map(flowCurrency))]
    .sort((a, b) => Number(b === "CNY") - Number(a === "CNY") || a.localeCompare(b));
}

// An uncategorised deposit can still have an explicit payer on the ledger.
// Keep that name without assigning a category or guessing at the source.
function incomePayer(row: EntryRow) {
  const category = row.category_name?.trim();
  return row.direction === "income" && (!category || category === "未归类" || category === "未分类")
    ? row.merchant_name?.trim() || null : null;
}

function categoryKey(row: EntryRow) {
  return JSON.stringify([row.direction, row.category_id, row.category_name?.trim() || "", incomePayer(row)]);
}

function rankedKeys(rows: EntryRow[], limit: number, masked: boolean) {
  const sums = new Map<string, number>();
  for (const row of rows) {
    const key = categoryKey(row);
    sums.set(key, (sums.get(key) ?? 0) + (masked ? 1 : row.amount_minor));
  }
  return new Set([...sums].sort(([a, av], [b, bv]) => bv - av || a.localeCompare(b)).slice(0, limit).map(([key]) => key));
}

/** Always partition by the original currency before adding integer minor units.
 * Each observed band represents one leg. No income-to-purchase matching is inferred. */
export function buildCashFlowSankey(
  entries: readonly EntryRow[],
  opts: { topN?: number; currency?: string; masked?: boolean } = {},
): CashFlowSankeyModel {
  const currency = opts.currency ?? cashFlowCurrencies(entries)[0] ?? "CNY";
  const rows = entries.filter(e => eligible(e) && flowCurrency(e) === currency);
  const income = rows.filter(r => r.direction === "income");
  const expense = rows.filter(r => r.direction === "expense");
  const masked = !!opts.masked;
  const top = {
    income: rankedKeys(income, 6, masked),
    expense: rankedKeys(expense, Math.max(1, opts.topN ?? 8), masked),
  };
  const nodes = new Map<string, SankeyNodeItem>();
  const links = new Map<string, SankeyLinkItem>();
  function node(id: string, name: string, column: FlowColumn, layer: SankeyNodeItem["layer"], categoryId?: string | null) {
    const found = nodes.get(id);
    if (found) return found;
    const item: SankeyNodeItem = { id, name, column, layer, categoryId, valueMinor: 0, inflow: 0, outflow: 0, count: 0 };
    nodes.set(id, item);
    return item;
  }
  function connect(from: SankeyNodeItem, to: SankeyNodeItem, minor: number, row?: EntryRow) {
    const id = JSON.stringify(["band", from.id, to.id]);
    let band = links.get(id);
    if (!band) {
      band = { id, source: from.id, target: to.id, rows: [], valueMinor: 0, estimated: !row };
      links.set(id, band);
    }
    band.valueMinor += minor;
    if (row) {
      band.rows.push(row);
      from.count++;
      to.count++;
      from.outflow += minor;
      to.inflow += minor;
    }
    if (from.layer !== "account") from.valueMinor += minor;
    if (to.layer !== "account") to.valueMinor += minor;
  }

  for (const row of rows) {
    const direction = row.direction as FlowDirection;
    const incoming = direction === "income";
    const key = categoryKey(row);
    const named = top[direction].has(key);
    const payer = incomePayer(row);
    const label = payer || row.category_name?.trim() || (incoming ? "其他收入" : "未归类");
    const cat = node(named ? key : "rest-" + direction,
      named ? label : incoming ? "其余收入" : "其余支出",
      incoming ? "source" : "destination", direction, named && !payer ? row.category_id : null);
    // The ledger exposes account_name only. Distinguish missing from a real
    // account literally named “未标账户”, without using display text as an ID.
    const name = row.account_name?.trim() || "";
    const account = node(JSON.stringify(["account", name]), name || "未标账户", "account", "account");
    if (incoming) connect(cat, account, row.amount_minor, row);
    else connect(account, cat, row.amount_minor, row);
  }

  for (const account of nodes.values()) {
    if (account.layer !== "account") continue;
    account.valueMinor = Math.max(account.inflow, account.outflow);
    // Showing an estimated band even at a fixed width would disclose the sign.
    if (!income.length || masked) continue;
    const net = account.inflow - account.outflow;
    if (net < 0) connect(node("deficit", "支出缺口", "source", "reserve"), account, -net);
    if (net > 0) connect(account, node("surplus", "当期留存", "destination", "reserve"), net);
  }

  return {
    mode: !rows.length ? "empty" : income.length ? "income_to_expense" : "account_to_category",
    currency, nodes: Array.from(nodes.values()), links: Array.from(links.values()),
    totalIncomeMinor: income.reduce((s, r) => s + r.amount_minor, 0),
    totalExpenseMinor: expense.reduce((s, r) => s + r.amount_minor, 0),
    entryCount: rows.length,
  };
}

export const accountDifference = (node: SankeyNodeItem) => node.inflow - node.outflow;

/** A selected source or destination highlights only observed neighbours.
 * Transitive highlighting would claim that a particular salary paid a bill. */
export function flowSelection(model: CashFlowSankeyModel, id: string | null) {
  const node = model.nodes.find(n => n.id === id);
  const links = model.links.filter(l => l.id === id || l.source === id || l.target === id);
  const adjacent = new Set(links.flatMap(l => [l.source, l.target, l.id]));
  return { node, links, adjacent };
}

export interface FlowTicket {
  node: SankeyNodeItem;
  x: number;
  y: number;
  width: number;
}

export interface PaperBand {
  link: SankeyLinkItem;
  from: SankeyNodeItem;
  to: SankeyNodeItem;
  path: string;
  width: number;
  midX: number;
  midY: number;
}

/** Allocate paper slots by rank. Centres are kept in the same coordinate space
 * as the HTML tickets so a resized chart has no detached tape or clipped text. */
export function paperFlowLayout(model: CashFlowSankeyModel, width: number, minHeight: number, masked: boolean) {
  const columns: FlowColumn[] = model.mode === "income_to_expense"
    ? ["source", "account", "destination"] : ["account", "destination"];
  const ranks = columns.map(col => model.nodes.filter(n => n.column === col).sort((a, b) =>
    (masked ? b.count - a.count : b.valueMinor - a.valueMinor) || a.id.localeCompare(b.id)));
  const height = Math.max(minHeight, 200, ...ranks.map(r => r.length * 65),
    (ranks[columns.indexOf("account")]?.length ?? 0) * 94);
  const side = Math.min(230, Math.round(width * (columns.length === 3 ? .225 : .34)));
  const middle = Math.min(264, Math.round(width * (columns.length === 3 ? .27 : .4)));
  const tickets = ranks.flatMap((items, i) => items.map((node, j) => ({
    node,
    x: i === 0 ? 0 : i === columns.length - 1 ? width - side : (width - middle) / 2,
    y: Math.round(height * (j + .5) / items.length),
    width: node.layer === "account" ? middle : side,
  })));
  const byId = new Map(tickets.map(t => [t.node.id, t]));
  const peak = model.nodes.reduce((peak, n) => Math.max(peak, n.valueMinor), 1);
  const thickness = (l: SankeyLinkItem) => masked ? 5 : Math.max(2.25, 33 * l.valueMinor / peak);
  const anchors = new Map<string, { start: number; end: number }>();
  // Partition each end once. A large ledger must not rescan every band for
  // every account on each change in the panel width.
  const incoming = new Map<string, SankeyLinkItem[]>(), outgoing = new Map<string, SankeyLinkItem[]>();
  function attach(index: Map<string, SankeyLinkItem[]>, id: string, link: SankeyLinkItem) {
    const group = index.get(id);
    if (group) group.push(link);
    else index.set(id, [link]);
  }
  for (const link of model.links) {
    attach(incoming, link.target, link);
    attach(outgoing, link.source, link);
  }
  for (const t of tickets) {
    for (const outbound of [true, false]) {
      const group = (outbound ? outgoing : incoming).get(t.node.id);
      if (!group) continue;
      const far = outbound ? "target" : "source";
      group.sort((a, b) => byId.get(a[far])!.y - byId.get(b[far])!.y);
      const extent = group.reduce((s, l) => s + thickness(l) + 2, 0);
      const squeeze = Math.min(1, (t.node.layer === "account" ? 60 : 41) / (extent || 1));
      let offset = -extent / 2;
      for (const link of group) {
        const slot = thickness(link) + 2;
        const prev = anchors.get(link.id) ?? { start: 0, end: 0 };
        prev[outbound ? "start" : "end"] = t.y + (offset + slot / 2) * squeeze;
        anchors.set(link.id, prev);
        offset += slot;
      }
    }
  }
  const bands: PaperBand[] = model.links.map(link => {
    const a = byId.get(link.source)!, b = byId.get(link.target)!;
    const { start, end } = anchors.get(link.id)!;
    const x = a.x + a.width - 6, x2 = b.x + 6;
    const midX = (x + x2) / 2;
    return { link, from: a.node, to: b.node, width: thickness(link),
      path: ["M", x, start, "C", midX, start, midX, end, x2, end].join(" "), midX, midY: (start + end) / 2 };
  });
  return { columns, tickets, bands, height };
}
