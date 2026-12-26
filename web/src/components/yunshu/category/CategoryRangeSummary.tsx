import { addDays, money, percent } from "@/lib/format";
import { buildCashFlowSankey, flowCurrency } from "@/lib/cashflow-sankey";
import type { CategoryAnalyticsSuite } from "@/lib/derive/category-analytics";
import type { CashflowMonthlyCenter, EntryRow } from "@/mygo";

type Statement = Pick<CashflowMonthlyCenter, "month" | "currency" | "total_income_minor"
  | "fixed_expense_minor" | "discretionary_expense_minor">;

// 月结按整月、结算币种、扣退款统计。只有两侧都能对上原币流水时，才复用上方月结。
export function matchingStatementCount(
  suite: CategoryAnalyticsSuite,
  entries: readonly EntryRow[],
  statement: Statement | null,
): number | null {
  if (!statement || suite.rangeKey !== "mtd" || suite.from !== statement.month + "-01"
    || suite.to.slice(0, 7) !== statement.month || addDays(suite.to, 1).slice(8) !== "01"
    || suite.currency !== statement.currency || statement.total_income_minor == null
    || statement.fixed_expense_minor == null || statement.discretionary_expense_minor == null) return null;

  let income = 0;
  let expense = 0;
  let count = 0;
  for (const row of entries) {
    if (row.status !== "confirmed") continue;
    if (row.direction === "refund") return null;
    if (row.direction !== "expense" && row.direction !== "income") continue;
    if (flowCurrency(row) !== suite.currency || row.settlement_currency || row.settlement_amount_minor != null
      || row.amount_minor <= 0 || !Number.isSafeInteger(row.amount_minor)) return null;
    if (row.direction === "expense") expense += row.amount_minor;
    else income += row.amount_minor;
    count++;
  }
  return count > 0 && income === statement.total_income_minor
    && expense === statement.fixed_expense_minor + statement.discretionary_expense_minor
    && (suite.direction === "expense" ? expense : income) === suite.totalConfirmedMinor ? count : null;
}

/** 当期留存和缺口是流向图的两条推算边，只有同口径且可精确对账时才解释月结余。 */
export function reconcileMonthlyFlow(
  suite: CategoryAnalyticsSuite,
  entries: readonly EntryRow[],
  statement: (Statement & Pick<CashflowMonthlyCenter, "net_savings_minor">) | null,
  masked: boolean,
) {
  const sharedCount = matchingStatementCount(suite, entries, statement);
  const net = statement?.net_savings_minor;
  const withoutEquation = { sharedCount, equation: null };
  if (masked || sharedCount == null || net == null || !Number.isSafeInteger(net)) return withoutEquation;

  const flow = buildCashFlowSankey(entries, { currency: suite.currency });
  const surplus = flow.nodes.find(node => node.id === "surplus")?.valueMinor;
  const deficit = flow.nodes.find(node => node.id === "deficit")?.valueMinor;
  if (surplus == null || deficit == null || surplus <= 0 || deficit <= 0
    || !Number.isSafeInteger(surplus) || !Number.isSafeInteger(deficit)
    || flow.entryCount !== sharedCount || surplus - deficit !== net) return withoutEquation;

  const amount = (minor: number) => money(minor, suite.currency);
  return {
    sharedCount,
    equation: "当期留存 " + amount(surplus) + " − 缺口 " + amount(deficit) + " = 月结余 " + amount(net),
  };
}

export function CategoryRangeSummary({ suite, masked, onDrill }: {
  suite: CategoryAnalyticsSuite;
  masked: boolean;
  onDrill: (categoryId: string) => void;
}) {
  const top = suite.breakdown.find(item => item.amountMinor > 0);
  const side = suite.direction === "expense" ? "支出" : "收入";
  return (
    <div
      id="cat-overview"
      data-testid="category-range-summary"
      className="flex min-w-0 scroll-mt-28 flex-wrap items-center gap-x-5 gap-y-1 border-b border-border pb-2 text-xs text-muted-foreground max-md:scroll-mt-24"
    >
      {!masked && top && (
        <button
          type="button"
          onClick={() => onDrill(top.categoryId)}
          className="inline-flex min-h-8 min-w-0 items-baseline gap-2 rounded-sm py-1.5 text-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9"
        >
          <span className="shrink-0 text-xs">最大分类</span>
          <strong className="truncate font-medium text-foreground">{top.name}</strong>
          <span className="num font-semibold text-info-text">{percent(top.share, 1)}</span>
          <span className="sr-only">查看明细</span>
        </button>
      )}
      <span className="num font-medium text-foreground">已确认{side} {suite.confirmedCount} 笔</span>
      {!masked && suite.activeCategoryCount > 3 && suite.top3Share != null && (
        <span className="num">前三类占比 {percent(suite.top3Share, 1)}</span>
      )}
      {suite.uncategorizedCount > 0 && <span className="num">其中 {suite.uncategorizedCount} 笔待归类</span>}
      {suite.pendingCount > 0 && <span className="num">另有 {suite.pendingCount} 笔{side}待核对，未计入</span>}
      {masked && <span>已隐藏金额与占比</span>}
    </div>
  );
}
