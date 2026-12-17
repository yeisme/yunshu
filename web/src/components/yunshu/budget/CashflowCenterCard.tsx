import { AlertTriangle, ArrowDownRight, ArrowUpRight, Activity, TrendingUp } from "lucide-react";
import type { CashflowMonthlyCenter } from "@/mygo";
import { SpatialCard } from "@/components/yunshu/spatial";
import { money, percent } from "@/lib/format";
import { cn } from "@/lib/utils";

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
  const totalExp =
    fixedExp != null || discExp != null ? (fixedExp ?? 0) + (discExp ?? 0) : null;
  const netSavings = data.net_savings_minor;

  const maxBar = Math.max(1, totalIncome ?? 0, totalExp ?? 0, Math.abs(netSavings ?? 0));
  const bars = [
    { label: "月度总收入", minor: totalIncome, tone: "bg-positive" },
    { label: "固定 / 订阅支出", minor: fixedExp, tone: "bg-chart-1" },
    { label: "弹性日常消费", minor: discExp, tone: "bg-chart-3" },
    {
      label: netSavings != null && netSavings < 0 ? "本月净超支" : "本月净结余",
      minor: netSavings != null ? Math.abs(netSavings) : null,
      tone: netSavings != null && netSavings < 0 ? "bg-negative" : "bg-primary",
    },
  ];

  return (
    <SpatialCard
      variant="hero"
      padding="hero"
      className={cn("flex flex-col gap-5", className)}
      data-testid="cashflow-center-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <TrendingUp className="size-3.5 text-primary" aria-hidden="true" />
            {data.month} 月度收支概览
          </span>
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="num text-3xl leading-none font-semibold tracking-tight text-foreground">
              {netSavings != null ? money(netSavings, cur, { sign: true }) : "—"}
            </span>
            {data.savings_rate != null ? (
              <span
                className={cn(
                  "num inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold",
                  data.savings_rate >= 0
                    ? "bg-positive-bg text-positive"
                    : "bg-negative-bg text-negative",
                )}
              >
                {data.savings_rate >= 0 ? (
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                ) : (
                  <ArrowDownRight className="size-3.5" aria-hidden="true" />
                )}
                结余率 {percent(data.savings_rate, 1)}
              </span>
            ) : (
              <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
                暂无收入基准 · 结余率未知
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-4 text-xs">
          <div>
            <span className="block text-muted-foreground">总收入</span>
            <span className="num font-semibold text-positive">
              {totalIncome != null ? money(totalIncome, cur) : "—"}
            </span>
          </div>
          <div>
            <span className="block text-muted-foreground">总支出</span>
            <span className="num font-semibold text-foreground">
              {totalExp != null ? money(totalExp, cur) : "—"}
            </span>
          </div>
        </div>
      </div>

      {/* 收支结构进度条（平铺无嵌套卡片） */}
      <div className="grid gap-x-5 gap-y-3 border-t border-border-hairline pt-3 sm:grid-cols-2 lg:grid-cols-4">
        {bars.map((b) => {
          const pct =
            b.minor != null ? Math.min(100, Math.max(4, Math.round((b.minor / maxBar) * 100))) : 0;
          return (
            <div key={b.label} className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">{b.label}</span>
                <span className="num font-semibold text-foreground">
                  {b.minor != null ? money(b.minor, cur) : "—"}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full", b.tone)} style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>

      {/* 较近 3 月均值偏离 >= 30% 的异常提醒 */}
      {data.anomalies && data.anomalies.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border-hairline pt-3 text-xs">
          <span className="flex items-center gap-1 font-medium text-warning">
            <AlertTriangle className="size-3.5" aria-hidden="true" />
            消费偏离提醒
          </span>
          {data.anomalies.slice(0, 3).map((a) => {
            const devRatio =
              a.average_minor > 0 ? (a.current_minor - a.average_minor) / a.average_minor : null;
            const catLabel =
              categoryLabels?.get(a.category_id) ??
              FALLBACK_CATEGORY_LABELS[a.category_id] ??
              a.category_id;
            return (
              <span
                key={a.category_id}
                className="num inline-flex items-center gap-1 rounded-full border border-warning/35 bg-warning-bg px-2.5 py-0.5 text-warning"
              >
                <Activity className="size-3" aria-hidden="true" />
                {catLabel} {money(a.current_minor, cur)}
                {devRatio != null ? `（较均值 ${percent(devRatio, 0, true)}）` : ""}
              </span>
            );
          })}
        </div>
      )}
    </SpatialCard>
  );
}
