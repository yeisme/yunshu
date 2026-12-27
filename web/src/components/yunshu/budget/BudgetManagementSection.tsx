import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Plus, Wallet, X } from "@/lib/ink-icons";
import { Button } from "@/components/ui/button";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { Section } from "@/components/yunshu/Section";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { SvgStackedRatioBar, type SvgStackedSegment } from "@/components/yunshu/charts/InteractiveSvgPrimitives";
import type { ManagedCategory } from "@/lib/categories";
import { money } from "@/lib/format";
import { useGo } from "@/lib/go";
import { isPreview } from "@/lib/go-rpc";
import { cn } from "@/lib/utils";
import { Budgets, type BudgetItem, type BudgetProgress } from "@/mygo";
import { BudgetEnvelopeDeck } from "./BudgetEnvelopeCard";
import { BudgetFormDialog } from "./BudgetFormDialog";
import { budgetPreviewRead, readBudgetStatus } from "./BudgetProgressStrip";

type BudgetFilter = "all" | "alert" | "disabled";

const CHART_VARS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const;

export function previousMonth(month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month === "0000-01") return "";
  const year = month.slice(0, 4);
  const number = Number(month.slice(5));
  if (number === 1) return String(Number(year) - 1).padStart(4, "0") + "-12";
  return year + "-" + String(number - 1).padStart(2, "0");
}

export function BudgetRolloverDetails({ item, progress }: {
  item: Pick<BudgetItem, "rollover_mode" | "limit_minor" | "currency">;
  progress?: BudgetProgress;
}) {
  const hasCarryover = progress && progress.carryover_minor > 0;
  if (item.rollover_mode !== "carry_surplus" && !hasCarryover) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {item.rollover_mode === "carry_surplus" && <span className="rounded-full bg-muted px-2 py-0.5">结余滚入</span>}
      {hasCarryover && <>
        <span>月度限额 <MoneyCell minor={item.limit_minor} currency={item.currency} /></span>
        <span>含上月结转 <MoneyCell minor={progress.carryover_minor} currency={progress.currency} signed /></span>
        <span>本月有效限额 <MoneyCell minor={progress.effective_limit_minor} currency={progress.currency} /></span>
      </>}
    </div>
  );
}

export function BudgetManagementSection({ month, categories, onSelectCategory }: {
  month: string;
  categories: ManagedCategory[];
  dataset?: string;
  onSelectCategory?: (categoryId: string) => void;
}) {
  const [editing, setEditing] = useState<BudgetItem | "new" | null>(() => sessionStorage.getItem("yunshu.openBudget") ? "new" : null);
  useEffect(() => { sessionStorage.removeItem("yunshu.openBudget"); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [statusFilter, setStatusFilter] = useState<BudgetFilter>("all");
  const [selectedBudgetId, setSelectedBudgetId] = useState<string | null>(null);
  const [deckExpanded, setDeckExpanded] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    try {
      const raw = window.localStorage.getItem("yunshu:budgets-deck-expanded");
      if (raw === "0") return false;
      if (raw === "1") return true;
    } catch {
      // ignore storage errors
    }
    return true;
  });
  const toggleDeckExpanded = (next: boolean) => {
    setDeckExpanded(next);
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem("yunshu:budgets-deck-expanded", next ? "1" : "0");
      }
    } catch {
      // ignore storage errors
    }
  };
  const budgets = useGo(async () => {
    const [items, report] = await Promise.all([budgetPreviewRead(() => Budgets.listBudgets()), readBudgetStatus(month)]);
    return { items: items ?? [], report };
  }, [month]);
  const items = budgets.data?.items ?? [];
  const report = budgets.data?.report;
  const progress = new Map<string, BudgetProgress>();
  for (const row of report?.categories ?? []) progress.set(row.budget_id, row);
  if (report?.overall) progress.set(report.overall.budget_id, report.overall);
  const chartBudget = selectedBudgetId ? progress.get(selectedBudgetId) : report?.overall;

  const allocationSegments = useMemo<SvgStackedSegment[]>(() => {
    const enabledCategories = items.filter((i) => i.enabled && i.scope === "category" && i.limit_minor > 0);
    if (enabledCategories.length >= 2) {
      const sorted = [...enabledCategories].sort((a, b) => b.limit_minor - a.limit_minor);
      const top = sorted.slice(0, 5);
      const restMinor = sorted.slice(5).reduce((sum, i) => sum + i.limit_minor, 0);
      const segs: SvgStackedSegment[] = top.map((item, idx) => {
        const row = progress.get(item.budget_id);
        const label = row?.category_name || categories.find((c) => c.category_id === item.category_id)?.name || item.category_id;
        return {
          id: item.budget_id,
          label,
          value: item.limit_minor,
          displayValue: Number.isSafeInteger(item.limit_minor) ? money(item.limit_minor, "CNY", { whole: true }) : "—",
          color: CHART_VARS[idx % CHART_VARS.length]!,
        };
      });
      if (restMinor > 0 && Number.isSafeInteger(restMinor)) {
        segs.push({
          id: "__other__",
          label: "其余分类",
          value: restMinor,
          displayValue: money(restMinor, "CNY", { whole: true }),
          color: "var(--muted-foreground)",
        });
      }
      return segs;
    }
    if (report?.overall && report.overall.limit_minor > 0) {
      const spent = Math.max(0, report.overall.spent_minor);
      const remaining = Math.max(0, (report.overall.effective_limit_minor ?? report.overall.limit_minor) - spent);
      const segs: SvgStackedSegment[] = [];
      if (spent > 0 && Number.isSafeInteger(spent)) {
        segs.push({
          id: report.overall.budget_id,
          label: "本月已用",
          value: spent,
          displayValue: money(spent, "CNY", { whole: true }),
          color:
            report.overall.status === "exceeded"
              ? "var(--state-negative)"
              : report.overall.status === "warning"
                ? "var(--state-warning)"
                : "var(--primary)",
        });
      }
      if (remaining > 0 && Number.isSafeInteger(remaining)) {
        segs.push({
          id: "__remaining__",
          label: "剩余额度",
          value: remaining,
          displayValue: money(remaining, "CNY", { whole: true }),
          color: "var(--state-positive)",
        });
      }
      return segs;
    }
    return [];
  }, [items, categories, report, progress]);

  const filterCounts = useMemo(() => {
    let alertCount = 0;
    let disabledCount = 0;
    for (const item of items) {
      if (!item.enabled) {
        disabledCount += 1;
        continue;
      }
      const row = progress.get(item.budget_id);
      if (row?.status === "warning" || row?.status === "exceeded") {
        alertCount += 1;
      }
    }
    return { all: items.length, alert: alertCount, disabled: disabledCount };
  }, [items, progress]);

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (statusFilter === "disabled") return !item.enabled;
      if (statusFilter === "alert") {
        if (!item.enabled) return false;
        const row = progress.get(item.budget_id);
        return row?.status === "warning" || row?.status === "exceeded";
      }
      return true;
    });
  }, [items, statusFilter, progress]);

  const readOnlyReason = isPreview() ? "请在桌面端的真实账本中保存预算。" : "";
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
  const calendarPacePct =
    report && report.days_in_month > 0
      ? Math.min(100, Math.max(0, Math.round((report.days_elapsed / report.days_in_month) * 100)))
      : null;

  const resolveBudgetName = (item: BudgetItem) => {
    const row = progress.get(item.budget_id);
    return item.scope === "overall"
      ? "总预算"
      : row?.category_name || categories.find((c) => c.category_id === item.category_id)?.name || item.category_id;
  };

  return (
    <Section anchorId="cat-budgets" title="月度预算" icon={Wallet} size="sm"
      description={month + " 预算信封 · 指定月份优先于每月通用设置"}
      action={items.length > 0 ? <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="max-md:h-9" disabled={busy || budgets.loading || !budgets.data} onClick={() => openForm("new")}><Plus aria-hidden="true" />设置预算</Button>
        <Button size="sm" variant="outline" className="max-md:h-9" disabled={busy || budgets.loading || !budgets.data || !!readOnlyReason || !prevMonth} onClick={() => void copyFromPrev()}>复制上月预算</Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-testid="budgets-deck-toggle"
          aria-expanded={deckExpanded}
          onClick={() => toggleDeckExpanded(!deckExpanded)}
          className="text-muted-foreground hover:text-foreground"
        >
          {deckExpanded ? "收起信封" : "展开信封"}
          {deckExpanded ? (
            <ChevronUp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
        </Button>
      </div> : undefined}>
      {budgets.loading ? <p role="status" className="text-xs text-muted-foreground">正在读取预算…</p>
        : budgets.error ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-negative">
          {formatUserError(budgets.error, "读取预算").title}<Button size="xs" variant="outline" className="max-md:min-h-9" onClick={budgets.reload}>重试</Button>
        </div>
        : items.length === 0 ? (
          <div
            data-testid="budget-empty-strip"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-hairline bg-muted/20 px-4 py-3.5"
          >
            <div className="flex min-w-0 items-center gap-3">
              <span
                aria-hidden="true"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-border-hairline bg-card text-muted-foreground"
              >
                <Wallet className="size-4" strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">还没有设置预算</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {readOnlyReason || "为总支出或常用分类设定月度限额，随时追踪消耗进度与日均余量。"}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                className="max-md:h-9"
                disabled={busy || budgets.loading || !budgets.data}
                onClick={() => openForm("new")}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                设置预算
              </Button>
              {prevMonth && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="max-md:h-9"
                  disabled={busy || budgets.loading || !budgets.data || !!readOnlyReason}
                  onClick={() => void copyFromPrev()}
                >
                  复制上月预算
                </Button>
              )}
            </div>
          </div>
        )
        : !deckExpanded ? (
          <div
            data-testid="budgets-deck-collapsed-bar"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-hairline bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground"
          >
            <span className="num">
              已收起 {items.length} 项月度预算信封
              {filterCounts.alert > 0 ? ` · ${filterCounts.alert} 项接近或超出上限` : " · 进度平稳"}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => toggleDeckExpanded(true)}
            >
              展开信封
            </Button>
          </div>
        )
        : <div className="space-y-4">
          {allocationSegments.length > 0 && (
            <div className="rounded-lg border border-border bg-muted/25 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground">预算分配与消耗节奏</span>
                {calendarPacePct !== null && report && (
                  <span className="num text-2xs text-muted-foreground">
                    本月第 {report.days_elapsed}/{report.days_in_month} 天（日历 {calendarPacePct}%）
                  </span>
                )}
              </div>
              <SvgStackedRatioBar
                segments={allocationSegments}
                height={10}
                ariaLabel="本月预算分配比例"
                selectedId={selectedBudgetId}
                onSelectSegment={(seg) =>
                  setSelectedBudgetId((prev) => (prev === seg.id ? null : seg.id))
                }
              />
              {chartBudget && chartBudget.rollover_mode === "carry_surplus" && (
                <div className="mt-2 flex flex-wrap items-baseline gap-2 text-xs">
                  <span>{chartBudget.category_name || "总预算"}</span>
                  <BudgetRolloverDetails item={chartBudget} progress={chartBudget} />
                </div>
              )}
            </div>
          )}

          <div
            role="group"
            aria-label="按预算状态筛选"
            className="flex flex-wrap items-center gap-1.5"
          >
            {(
              [
                { id: "all", label: "全部", count: filterCounts.all },
                { id: "alert", label: "预警或超支", count: filterCounts.alert },
                { id: "disabled", label: "已停用", count: filterCounts.disabled },
              ] as const
            ).map((opt) => {
              const active = statusFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  data-testid={`budget-filter-${opt.id}`}
                  onClick={() => setStatusFilter(opt.id)}
                  className={cn(
                    "inline-flex min-h-6 max-md:min-h-9 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    active
                      ? "border-primary/40 bg-info-bg text-info-text"
                      : "border-border bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{opt.label}</span>
                  <span className="num text-2xs opacity-80">{opt.count}</span>
                </button>
              );
            })}
          </div>

          {filteredItems.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
              <span>当前筛选条件下没有匹配预算</span>
              <Button type="button" size="xs" variant="outline" className="max-md:min-h-9" onClick={() => setStatusFilter("all")}>
                显示全部
              </Button>
            </div>
          ) : (
            <BudgetEnvelopeDeck
              items={filteredItems}
              progressMap={progress}
              resolveName={resolveBudgetName}
              daysElapsed={report?.days_elapsed}
              daysInMonth={report?.days_in_month}
              selectedBudgetId={selectedBudgetId}
              busy={busy}
              readOnlyReason={readOnlyReason}
              onEdit={(item) => openForm(item)}
              onDisable={(item) => void disable(item)}
              onInspectCategory={onSelectCategory}
              renderRollover={(item, row) => <BudgetRolloverDetails item={item} progress={row} />}
            />
          )}
        </div>}
      {error && <p role="alert" className="mt-2 text-xs text-negative">{error}</p>}
      {message && (
        <div role="status" className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{message}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setMessage("")}
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}
      {editing && budgets.data && !budgets.loading && <BudgetFormDialog item={editing === "new" ? undefined : editing} month={month}
        categories={categories} existing={items} readOnlyReason={readOnlyReason} onClose={() => setEditing(null)} onSaved={() => {
          setEditing(null);
          budgets.reload();
          setMessage("预算已保存");
        }} />}
    </Section>
  );
}
