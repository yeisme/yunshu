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

export function BudgetUsage({
  progress,
  daysElapsed,
  daysInMonth,
}: {
  progress: BudgetProgress;
  daysElapsed?: number;
  daysInMonth?: number;
}) {
  const pct = progress.usage_bp / 100;
  const bounded = Math.min(100, Math.max(0, pct));
  const { bar } = budgetStatusStyle(progress.status);
  const hasCalendarPace =
    daysInMonth !== undefined &&
    daysInMonth > 0 &&
    daysElapsed !== undefined &&
    Number.isFinite(daysElapsed) &&
    Number.isFinite(daysInMonth);
  const elapsedPct = hasCalendarPace
    ? Math.min(100, Math.max(0, (daysElapsed / daysInMonth) * 100))
    : null;
  const paceFast =
    elapsedPct !== null &&
    progress.spent_minor > 0 &&
    (pct > elapsedPct || progress.status === "exceeded");

  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>
          已用 <MoneyCell minor={progress.spent_minor} className="font-medium text-foreground" /> /{" "}
          <MoneyCell minor={progress.limit_minor} />
        </span>
        <span className="flex items-center gap-1.5">
          {elapsedPct !== null && (
            <span
              data-testid="budget-pace-badge"
              className={cn(
                "rounded-full px-2 py-0.5 text-[11px] font-medium",
                paceFast
                  ? progress.status === "exceeded"
                    ? "bg-negative-bg text-negative"
                    : "bg-warning-bg text-warning"
                  : "bg-positive-bg text-positive",
              )}
            >
              {paceFast ? "节奏偏快" : "节奏平稳"} · 日历 {Math.round(elapsedPct)}%
            </span>
          )}
          <span className="num">{pct}%</span>
        </span>
      </div>
      <div className="relative">
        <div
          role="progressbar"
          aria-label={progress.category_name || "总预算使用率"}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={bounded}
          aria-valuetext={pct + "%"}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div className={cn("h-full rounded-full", bar)} style={{ width: bounded + "%" }} />
        </div>
        {elapsedPct !== null && (
          <span
            aria-hidden="true"
            data-testid="budget-pace-marker"
            className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-0.5 rounded-full bg-foreground/70"
            style={{ left: `calc(${elapsedPct}% - 1px)` }}
          />
        )}
      </div>
    </div>
  );
}

export function BudgetProgressStrip({ report, onConfigure }: { report: BudgetStatusReport | null; onConfigure: () => void }) {
  const overall = report?.overall;
  const configure = (
    <Button variant="ghost" size="sm" className="w-fit max-w-full gap-1.5 text-muted-foreground max-md:h-9" onClick={onConfigure}>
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
        <BudgetUsage
          progress={overall}
          daysElapsed={report.days_elapsed}
          daysInMonth={report.days_in_month}
        />
      </>}
    </section>
  );
}
