import { ChevronRight, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { isPreview } from "@/lib/mygo-preview";
import { cn } from "@/lib/utils";
import { Budgets, type BudgetProgress, type BudgetStatusReport } from "@/mygo";

// Older browser snapshots do not include these bindings. Keep real read failures visible.
export async function budgetPreviewRead<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (isPreview() && String(error).includes("was not recorded")) return null;
    throw error;
  }
}

export function readBudgetStatus(month: string) {
  return budgetPreviewRead(() => Budgets.budgetStatus(month));
}

const statuses = {
  ok: { label: "正常", bar: "bg-positive", pill: "bg-positive/10 text-positive" },
  warning: { label: "接近上限", bar: "bg-warning", pill: "bg-warning/10 text-warning" },
  exceeded: { label: "已超支", bar: "bg-negative", pill: "bg-negative/10 text-negative" },
};

export function budgetStatusStyle(status: string) {
  if (status === "ok" || status === "warning" || status === "exceeded") return statuses[status];
  return { label: "状态未知", bar: "bg-muted-foreground", pill: "bg-muted text-muted-foreground" };
}

export function BudgetUsage({ progress }: { progress: BudgetProgress }) {
  const pct = progress.usage_bp / 100;
  const bounded = Math.min(100, Math.max(0, pct));
  const { bar } = budgetStatusStyle(progress.status);
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs text-muted-foreground">
        <span>已用 <MoneyCell minor={progress.spent_minor} className="font-medium text-foreground" /> / <MoneyCell minor={progress.limit_minor} /></span>
        <span className="num">{pct}%</span>
      </div>
      <div role="progressbar" aria-label={progress.category_name || "总预算使用率"} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={bounded} aria-valuetext={pct + "%"} className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full", bar)} style={{ width: bounded + "%" }} />
      </div>
    </div>
  );
}

export function BudgetProgressStrip({ report, onConfigure }: { report: BudgetStatusReport | null; onConfigure: () => void }) {
  const overall = report?.overall;
  const configure = (
    <Button variant="ghost" size="sm" className="w-fit max-w-full gap-1.5 text-muted-foreground" onClick={onConfigure}>
      <Wallet aria-hidden="true" />设置本月预算<ChevronRight aria-hidden="true" />
    </Button>
  );
  if (!report || (!overall && !report.exceeded_count && !report.warning_count)) return configure;
  return (
    <section aria-label="本月预算" className="grid min-w-0 gap-2 rounded-lg border border-border bg-card px-4 py-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Wallet className="size-4" aria-hidden="true" />{overall ? "本月总预算" : "本月分类预算"}</h2>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {report.exceeded_count > 0 && <span className="rounded-full bg-negative-bg px-2 py-0.5 text-negative">超支 {report.exceeded_count} 项</span>}
          {report.warning_count > 0 && <span className="rounded-full bg-warning-bg px-2 py-0.5 text-warning">预警 {report.warning_count} 项</span>}
          {report.exceeded_count === 0 && report.warning_count === 0 && <span className="rounded-full bg-positive/10 px-2 py-0.5 text-positive">正常</span>}
          {configure}
        </div>
      </header>
      {overall && <>
        <span className="text-xs text-muted-foreground">剩余日均 <MoneyCell minor={overall.daily_remaining_minor} className="text-foreground" /></span>
        <BudgetUsage progress={overall} />
      </>}
    </section>
  );
}
