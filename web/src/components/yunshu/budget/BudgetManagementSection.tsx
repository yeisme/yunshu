import { useEffect, useState } from "react";
import { Plus, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { Section } from "@/components/yunshu/Section";
import { formatUserError } from "@/components/yunshu/EmptyState";
import type { ManagedCategory } from "@/lib/categories";
import { useGo } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { cn } from "@/lib/utils";
import { Budgets, type BudgetItem, type BudgetProgress } from "@/mygo";
import { BudgetFormDialog } from "./BudgetFormDialog";
import { BudgetUsage, budgetPreviewRead, budgetStatusStyle, readBudgetStatus } from "./BudgetProgressStrip";

export function previousMonth(month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month === "0000-01") return "";
  const year = month.slice(0, 4);
  const number = Number(month.slice(5));
  if (number === 1) return String(Number(year) - 1).padStart(4, "0") + "-12";
  return year + "-" + String(number - 1).padStart(2, "0");
}

export function BudgetManagementSection({ month, categories, dataset }: {
  month: string;
  categories: ManagedCategory[];
  dataset?: string;
}) {
  const [editing, setEditing] = useState<BudgetItem | "new" | null>(() => sessionStorage.getItem("yunshu.openBudget") ? "new" : null);
  useEffect(() => { sessionStorage.removeItem("yunshu.openBudget"); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const budgets = useGo(async () => {
    const [items, report] = await Promise.all([budgetPreviewRead(() => Budgets.listBudgets()), readBudgetStatus(month)]);
    return { items: items ?? [], report };
  }, [month]);
  const items = budgets.data?.items ?? [];
  const report = budgets.data?.report;
  const progress = new Map<string, BudgetProgress>();
  for (const row of report?.categories ?? []) progress.set(row.budget_id, row);
  if (report?.overall) progress.set(report.overall.budget_id, report.overall);
  const readOnlyReason = isPreview() ? "请在桌面端的真实账本中保存预算。" : dataset === "demo" ? "切换至真实账本后即可保存预算。" : "";
  const prevMonth = previousMonth(month);
  const copyFromPrev = async () => {
    if (busy || budgets.loading || !budgets.data || readOnlyReason || !prevMonth) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await Budgets.copyMonthBudgets({ from_month: prevMonth, to_month: month, overwrite: false });
      budgets.reload();
      if (res.copied_count === 0 && res.skipped_count === 0) {
        setMessage(`${prevMonth} 暂无可复制的预算`);
      } else {
        const skipped = res.skipped_count > 0 ? `，跳过 ${res.skipped_count} 项已有预算` : "";
        setMessage(`已从 ${prevMonth} 复制 ${res.copied_count} 项预算${skipped}`);
      }
    } catch (cause) {
      setError(formatUserError(cause, "复制上月预算").inlineText);
    } finally {
      setBusy(false);
    }
  };
  const openForm = (value: BudgetItem | "new") => { setError(""); setMessage(""); setEditing(value); };
  const disable = async (item: BudgetItem) => {
    if (busy || readOnlyReason) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await Budgets.disableBudget(item.budget_id);
      budgets.reload();
      setMessage("预算已停用");
    } catch (cause) {
      setError(formatUserError(cause, "停用预算").inlineText);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section anchorId="cat-budgets" title="月度预算" icon={Wallet} size="sm"
      description={month + " 支出进度 · 指定月份优先于每月通用设置"}
      action={<div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={busy || budgets.loading || !budgets.data} onClick={() => openForm("new")}><Plus aria-hidden="true" />设置预算</Button>
        <Button size="sm" variant="outline" disabled={busy || budgets.loading || !budgets.data || !!readOnlyReason || !prevMonth} onClick={() => void copyFromPrev()}>复制上月预算</Button>
      </div>}>
      {budgets.loading ? <p role="status" className="text-xs text-muted-foreground">正在读取预算…</p>
        : budgets.error ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-negative">
          {formatUserError(budgets.error, "读取预算").title}<Button size="xs" variant="outline" onClick={budgets.reload}>重试</Button>
        </div>
        : items.length === 0 ? <p className="text-sm text-muted-foreground">{readOnlyReason || "还没有设置预算"}</p>
        : <ul className="divide-y divide-border">
          {items.map((item) => {
            const row = progress.get(item.budget_id);
            const name = item.scope === "overall" ? "总预算" : row?.category_name || categories.find((c) => c.category_id === item.category_id)?.name || item.category_id;
            const style = row ? budgetStatusStyle(row.status) : null;
            const inactive = !item.enabled ? "已停用" : item.month === "default" ? "本月已单独设置" : "其他月份";
            return (
              <li key={item.budget_id} className="grid min-w-0 gap-2 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                    <span className="break-all text-sm font-medium">{name}</span>
                    <span className="num text-xs text-muted-foreground">{item.month === "default" ? "每月通用" : item.month}</span>
                    <span className={cn("rounded-full px-2 py-0.5 text-xs", style?.pill ?? "bg-muted text-muted-foreground")}>{style?.label ?? inactive}</span>
                  </div>
                  <div className="flex gap-1">
                    <Button size="xs" variant="outline" disabled={busy} onClick={() => openForm(item)}>编辑</Button>
                    {item.enabled && <Button size="xs" variant="ghost" disabled={busy || !!readOnlyReason} onClick={() => void disable(item)}>停用</Button>}
                  </div>
                </div>
                {row ? <BudgetUsage progress={row} /> : <p className="text-xs text-muted-foreground">限额 <MoneyCell minor={item.limit_minor} /></p>}
              </li>
            );
          })}
        </ul>}
      {error && <p role="alert" className="mt-2 text-xs text-negative">{error}</p>}
      {message && <p role="status" className="mt-2 text-xs text-muted-foreground">{message}</p>}
      {editing && budgets.data && !budgets.loading && <BudgetFormDialog item={editing === "new" ? undefined : editing} month={month}
        categories={categories} existing={items} readOnlyReason={readOnlyReason} onClose={() => setEditing(null)} onSaved={() => {
          setEditing(null);
          budgets.reload();
          setMessage("预算已保存");
        }} />}
    </Section>
  );
}
