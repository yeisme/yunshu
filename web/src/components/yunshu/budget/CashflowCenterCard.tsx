import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { TrendingUp, ReceiptText, Wallet } from "@/lib/ink-icons";
import type { CashflowMonthlyCenter } from "@/mygo";
import { money, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import "@/styles/statement.css";

const FALLBACK_CATEGORY_LABELS: Record<string, string> = {
  cat_food: "餐饮",
  cat_dining: "餐饮",
  cat_housing: "居住",
  cat_transport: "交通",
  cat_subscription: "订阅",
  cat_cloud: "云服务",
  cat_software: "软件",
  cat_shopping: "购物",
  cat_health: "健康",
  cat_family: "家庭",
  cat_entertainment: "娱乐",
  cat_other: "其他",
};

/**
 * M2 统一月度现金流与瀑布流摘要卡（直连 @/mygo CashflowMonthlyCenter）
 * - 展示月度总收入 → 固定/订阅支出 → 弹性支出 → 净结余 & 结余率；
 * - 较近 3 月均值偏离 >= 30% 的分类异常醒目提示；未知数据保持 "—"（unknown ≠ 0）。
 */
export function CashflowCenterCard({
  data,
  categoryLabels,
  className,
}: {
  data: CashflowMonthlyCenter;
  categoryLabels?: ReadonlyMap<string, string>;
  className?: string;
}) {
  const cur = data.currency || "CNY";
  const totalIncome = data.total_income_minor;
  const fixedExp = data.fixed_expense_minor;
  const discExp = data.discretionary_expense_minor;
  const totalExp = fixedExp == null || discExp == null ? null : fixedExp + discExp;
  const netSavings = data.net_savings_minor;
  const { masked } = usePrivacy();
  const amount = (n: number | null, sign = false) => n == null ? "—" : masked ? PRIVACY_MASK_TEXT : money(n, cur, { sign });
  const parts = [
    { label: "固定与订阅", minor: fixedExp },
    { label: "日常消费", minor: discExp },
  ];
  const split = !masked && totalExp && totalExp > 0 && fixedExp != null && fixedExp >= 0 && fixedExp <= totalExp
    ? fixedExp / totalExp : null;
  return (
    <section className={cn("ys-statement", className)} data-testid="cashflow-center-card" aria-label="月度收支概览">
      <div className="ys-statement-main">
        <div className="ys-statement-balance">
          <h2><TrendingUp size={20} aria-hidden />{Number(data.month.slice(0, 4))} 年 {Number(data.month.slice(5))} 月 · 收支结余</h2>
          <strong className="num">{amount(netSavings, true)}</strong>
          {!masked && <p>{data.savings_rate == null ? "暂无结余率" : "结余率 " + percent(data.savings_rate, 1)}</p>}
          <i aria-hidden className="ys-sketch ys-sketch-book" />
        </div>
        <dl className="ys-statement-totals">
          <div><dt><Wallet size={18} aria-hidden />总收入</dt><dd className="num">{amount(totalIncome)}</dd></div>
          <div><dt><ReceiptText size={18} aria-hidden />总支出</dt><dd className="num">{amount(totalExp)}</dd></div>
        </dl>
        <div className="ys-statement-expenses">
          <dl>{parts.map(({ label, minor }) => <div key={label}><dt>{label}</dt><dd className="num">{amount(minor)}</dd></div>)}</dl>
          {split != null && <div className="ys-expense-paper" aria-hidden><i style={{ width: split * 100 + "%" }} /></div>}
        </div>
      </div>
      {!masked && !!data.anomalies?.length && <footer>
        <span>较近 3 月均值</span>
        {data.anomalies.slice(0, 3).map(a => {
          const change = a.average_minor > 0 ? (a.current_minor - a.average_minor) / a.average_minor : null;
          const name = categoryLabels?.get(a.category_id) ?? FALLBACK_CATEGORY_LABELS[a.category_id] ?? a.category_id;
          return <span className="num" key={a.category_id}>
            {name} {amount(a.current_minor)} {change != null && <b>{percent(change, 0, true)}</b>}
          </span>;
        })}
      </footer>}
    </section>
  );
}
