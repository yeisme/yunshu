import { ChevronRight, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { TicketSplitBar } from "@/components/yunshu/motion";
import { ThemeProvider } from "@/lib/theme";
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

  const bar = (
    <TicketSplitBar size="sm" role="progressbar"
      ariaLabel={progress.category_name || "总预算使用率"}
      progress={{ now: bounded, text: pct + "%" }}
      doneMinor={progress.spent_minor} restMinor={Math.max(0, progress.remaining_minor)}
      overMinor={Math.max(0, -progress.remaining_minor)} currency={progress.currency}
      tone={progress.status === "exceeded" ? "negative" : progress.status === "warning" ? "warning" : "accent"}
      labels={{ done: "已用", rest: "剩余" }}
      marker={elapsedPct === null ? null : { at: elapsedPct / 100, label: "今", "data-testid": "budget-pace-marker" }}
    />
  );

  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>
          本月限额 <MoneyCell minor={progress.limit_minor} currency={progress.currency} />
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
      <div>
        {elapsedPct !== null && <div className="relative h-4" aria-hidden="true">
          <span className="absolute -translate-x-1/2 text-[11px] leading-none text-(--seal-ink)" style={{ left: elapsedPct + "%" }}>今</span>
        </div>}
        {/* Standalone static reports have no app shell to provide the motion theme. */}
        {typeof document === "undefined" ? <ThemeProvider>{bar}</ThemeProvider> : bar}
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
        <span className="text-xs text-muted-foreground">剩余日均 <MoneyCell minor={overall.daily_remaining_minor} currency={overall.currency} className="text-foreground" /></span>
        <BudgetUsage
          progress={overall}
          daysElapsed={report.days_elapsed}
          daysInMonth={report.days_in_month}
        />
      </>}
    </section>
  );
}
