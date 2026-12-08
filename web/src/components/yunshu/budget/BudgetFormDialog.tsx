import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatUserError } from "@/components/yunshu/EmptyState";
import type { ManagedCategory } from "@/lib/categories";
import { formatMinorDecimal, parseMinorAmount } from "@/lib/fx";
import { Budgets, type BudgetItem, type BudgetUpsertRequest } from "@/mygo";

export interface BudgetDraft {
  scope: string;
  category: string;
  month: string;
  amount: string;
  threshold: string;
  rolloverMode?: string;
  enabled: boolean;
}

export function buildBudgetRequest(draft: BudgetDraft): BudgetUpsertRequest {
  const amount = draft.amount.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount)) throw new Error("请输入人民币金额，最多保留两位小数");
  const parsed = parseMinorAmount(amount, "CNY");
  if (!parsed.ok) throw new Error(parsed.error);
  if (draft.scope !== "overall" && draft.scope !== "category") throw new Error("请选择预算范围");
  if (draft.scope === "category" && !draft.category) throw new Error("请选择支出分类");
  if (draft.month !== "default" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(draft.month)) throw new Error("请选择有效月份");
  const warnPct = Number(draft.threshold);
  if (!/^\d+$/.test(draft.threshold) || warnPct < 50 || warnPct > 100) throw new Error("提醒阈值须为 50 到 100 的整数");
  const mode = draft.rolloverMode || "none";
  if (mode !== "none" && mode !== "carry_surplus") throw new Error("请选择有效的结转策略");
  return { scope: draft.scope, category_id: draft.scope === "category" ? draft.category : "", month: draft.month,
    currency: "CNY", rollover_mode: mode, limit_minor: parsed.minor, warn_pct: warnPct, enabled: draft.enabled };
}

const selectClass = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-base md:text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

export function BudgetFormDialog({ item, month, categories, existing, readOnlyReason, onClose, onSaved }: {
  item?: BudgetItem;
  month: string;
  categories: ManagedCategory[];
  existing: BudgetItem[];
  readOnlyReason: string;
  onClose: () => void;
  onSaved: (item: BudgetItem) => void;
}) {
  const [draft, setDraft] = useState<BudgetDraft>({ scope: item?.scope ?? "overall", category: item?.category_id ?? "",
    month: item?.month ?? month, amount: item ? formatMinorDecimal(item.limit_minor, "CNY", false) : "",
    threshold: String(item?.warn_pct ?? 80), rolloverMode: item?.rollover_mode ?? "none", enabled: item?.enabled ?? true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const update = (changes: Partial<BudgetDraft>) => { setDraft({ ...draft, ...changes }); setError(""); };
  const choices = categories.filter((c) => c.kind === "expense" && c.status === "active" || item?.category_id === c.category_id);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || readOnlyReason) return;
    let request: BudgetUpsertRequest;
    try {
      request = buildBudgetRequest(draft);
    } catch (cause) {
      setError((cause as Error).message);
      return;
    }
    if (!item && existing.some((row) => row.scope === request.scope && row.category_id === request.category_id && row.month === request.month)) {
      setError("该时段已有此项预算，请在列表中编辑");
      return;
    }
    setBusy(true);
    try {
      onSaved(await Budgets.upsertBudget(request));
    } catch (cause) {
      setError(formatUserError(cause, "保存预算").inlineText);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent size="md" className="max-h-[85svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{item ? "编辑预算" : "设置预算"}</DialogTitle>
          <DialogDescription>{readOnlyReason || "指定月份的设置优先于每月通用预算。"}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <fieldset disabled={busy} className="grid min-w-0 gap-3">
            <label className="grid gap-1">预算范围
              <select className={selectClass} value={draft.scope} disabled={!!item} onChange={(e) => update({ scope: e.target.value })}>
                <option value="overall">总预算</option><option value="category">分类预算</option>
              </select>
            </label>
            {draft.scope === "category" && <label className="grid gap-1">支出分类
              <select required className={selectClass} value={draft.category} disabled={!!item} onChange={(e) => update({ category: e.target.value })}>
                <option value="">选择分类</option>
                {item && !choices.some((c) => c.category_id === item.category_id) && <option value={item.category_id}>{item.category_id}</option>}
                {choices.map((c) => <option key={c.category_id} value={c.category_id}>{c.name}</option>)}
              </select>
            </label>}
            <label className="grid gap-1">适用时段
              <select className={selectClass} value={draft.month === "default" ? "default" : "specific"} disabled={!!item}
                onChange={(e) => update({ month: e.target.value === "default" ? "default" : month })}>
                <option value="default">每月通用</option><option value="specific">指定月份</option>
              </select>
            </label>
            {draft.month !== "default" && <label className="grid min-w-0 gap-1">月份
              <Input type="month" required disabled={!!item} className="focus-visible:ring-2 focus-visible:ring-ring" value={draft.month} onChange={(e) => update({ month: e.target.value })} />
            </label>}
            <div className="grid min-w-0 grid-cols-2 gap-3">
              <label className="grid min-w-0 gap-1">预算限额（元）
                <Input required inputMode="decimal" placeholder="0.00" className="num focus-visible:ring-2 focus-visible:ring-ring" value={draft.amount} onChange={(e) => update({ amount: e.target.value })} />
              </label>
              <label className="grid min-w-0 gap-1">提醒阈值（%）
                <Input type="number" min={50} max={100} step={1} required className="num focus-visible:ring-2 focus-visible:ring-ring" value={draft.threshold} onChange={(e) => update({ threshold: e.target.value })} />
              </label>
            </div>
            <label className="grid gap-1">结转策略
              <select className={selectClass} value={draft.rolloverMode} onChange={(e) => update({ rolloverMode: e.target.value })}>
                <option value="none">按月清零（不结转）</option>
                <option value="carry_surplus">结余滚入下月</option>
              </select>
            </label>
            <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-primary focus-visible:ring-2 focus-visible:ring-ring" checked={draft.enabled} onChange={(e) => update({ enabled: e.target.checked })} />启用预算</label>
          </fieldset>
          {error && <p role="alert" className="text-xs text-negative">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
            <Button type="submit" disabled={busy || !!readOnlyReason}>{busy ? "正在保存…" : "保存预算"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
