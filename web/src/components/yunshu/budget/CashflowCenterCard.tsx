import { AlertTriangle, ArrowDownRight, ArrowUpRight, Sparkles, TrendingUp } from "lucide-react";
import { SpatialCard } from "@/components/yunshu/spatial";
import { money, percent } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface CashflowAnomaly {
  category_id: string;
  category_name: string;
  current_minor: number;
  rolling_avg_minor: number;
  deviation_ratio: number;
}

export interface CashflowMonthlyCenterData {
  month: string;
  currency: string;
  income_minor: number;
  fixed_expense_minor: number;
  discretionary_expense_minor: number;
  total_expense_minor: number;
  net_savings_minor: number;
  savings_rate: number | null;
  anomalies?: CashflowAnomaly[];
}

/**
 * M2 统一月度现金流与瀑布流摘要卡（收入 → 固定支出 → 弹性支出 → 净结余 + 异常波动提醒）
 */
export function CashflowCenterCard({
  data,
  className,
}: {
  data: CashflowMonthlyCenterData;
  className?: string;
}) {
  const cur = data.currency || "CNY";
  const maxBar = Math.max(1, data.income_minor, data.total_expense_minor);
  const bars = [
    { label: "月度总收入", minor: data.income_minor, tone: "bg-positive" },
    { label: "固定 / 订阅支出", minor: data.fixed_expense_minor, tone: "bg-chart-1" },
    { label: "弹性日常消费", minor: data.discretionary_expense_minor, tone: "bg-chart-3" },
    {
      label: data.net_savings_minor >= 0 ? "本月净结余" : "本月净超支",
      minor: Math.abs(data.net_savings_minor),
      tone: data.net_savings_minor >= 0 ? "bg-primary" : "bg-negative",
    },
  ];

  return (
    <SpatialCard variant="hero" padding="hero" className={cn("flex flex-col gap-5", className)} data-testid="cashflow-center-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <TrendingUp className="size-3.5 text-primary" aria-hidden="true" />
            {data.month} 月度现金流瀑布
          </span>
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="num text-3xl leading-none font-semibold tracking-tight text-foreground">
              {money(data.net_savings_minor, cur, { sign: true })}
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
            <span className="num font-semibold text-positive">{money(data.income_minor, cur)}</span>
          </div>
          <div>
            <span className="block text-muted-foreground">总支出</span>
            <span className="num font-semibold text-foreground">{money(data.total_expense_minor, cur)}</span>
          </div>
        </div>
      </div>

      {/* 瀑布流横条 */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {bars.map((b) => {
          const pct = Math.min(100, Math.max(4, Math.round((b.minor / maxBar) * 100)));
          return (
            <div key={b.label} className="ys-spatial-well flex flex-col gap-2 rounded-xl p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">{b.label}</span>
                <span className="num font-semibold text-foreground">{money(b.minor, cur)}</span>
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
          {data.anomalies.slice(0, 3).map((a) => (
            <span
              key={a.category_id}
              className="num inline-flex items-center gap-1 rounded-full border border-warning/35 bg-warning-bg px-2.5 py-0.5 text-warning"
            >
              <Sparkles className="size-3" aria-hidden="true" />
              {a.category_name} {money(a.current_minor, cur)}（较均值 {percent(a.deviation_ratio, 0, true)}）
            </span>
          ))}
        </div>
      )}
    </SpatialCard>
  );
}
