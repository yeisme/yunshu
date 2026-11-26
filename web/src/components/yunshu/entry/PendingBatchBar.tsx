import { useId, useState } from "react";
import { Ban, CheckCircle2, Clock, Tag, X } from "lucide-react";
import type { EntryRow } from "@/mygo";
import { money } from "@/lib/format";
import { ICONS } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useWorkspace } from "@/lib/go";
import { resolveCategoryIcon, useCategories } from "@/lib/categories";
import { UNCATEGORIZED_VALUE } from "./entry-service";

export interface PendingBatchBarProps {
  selectedRows: EntryRow[];
  busyAction: "confirm" | "reclassify" | "exclude" | null;
  progressText?: string;
  onBatchConfirm: () => void;
  onBatchReclassify: (categoryId: string | null) => void;
  onBatchExclude: () => void;
  onClearSelection: () => void;
}

/**
 * 待确认队列底部浮动批量操作条：
 * - 固定视口底部（fixed bottom-4），调用页配合底部留白不遮挡列表
 * - 按钮统一 size="sm"（LAYOUT-SYSTEM-V1 §4）
 * - 批量排除走 size="sm" + preventOutsideClose 二次确认弹窗
 * - 手机（< 768px）：贴在底部标签栏上沿（bottom = --mobile-tabbar-h + 8px），摘要独占一行，
 *   四个按钮压成一行 40px 高（次要按钮去图标 / 去「批量」前缀，取消收成 ✕），360 屏也放得下
 */
export function PendingBatchBar({
  selectedRows,
  busyAction,
  progressText,
  onBatchConfirm,
  onBatchReclassify,
  onBatchExclude,
  onClearSelection,
}: PendingBatchBarProps) {
  const { info } = useWorkspace();
  const { activeCategories } = useCategories(info?.dataset);
  const expenseCategories = activeCategories.filter((c) => c.kind === "expense");
  const [catOpen, setCatOpen] = useState(false);
  const [catValue, setCatValue] = useState(expenseCategories[1]?.category_id ?? "cat_food");
  const [excludeOpen, setExcludeOpen] = useState(false);
  const catSelectId = useId();

  if (selectedRows.length === 0) return null;

  const totalMinor = selectedRows.reduce((sum, r) => sum + r.amount_minor, 0);
  const busy = busyAction != null;

  return (
    <>
      <div
        role="region"
        aria-label="待确认批量操作"
        data-testid="pending-batch-bar"
        className="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] left-[max(1rem,env(safe-area-inset-left))] z-40 mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-popover p-4 shadow-lg max-md:right-3 max-md:bottom-[calc(var(--mobile-tabbar-h)+0.5rem)] max-md:left-3 max-md:gap-2 max-md:p-3"
      >
        <div className="flex min-w-0 items-center gap-3 max-md:w-full max-md:flex-wrap max-md:gap-x-3 max-md:gap-y-0.5">
          <span className="num text-sm font-semibold text-foreground" data-testid="pending-batch-summary">
            已选 {selectedRows.length} 笔 · 合计 {money(totalMinor)}
          </span>
          {progressText && (
            <span className="inline-flex items-center gap-1 text-xs text-info-text" aria-live="polite">
              <Clock className="size-3.5" aria-hidden="true" />
              {progressText}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 max-md:w-full max-md:flex-nowrap">
          <Button
            type="button"
            size="sm"
            className="max-md:h-10 max-md:grow"
            disabled={busy}
            aria-busy={busyAction === "confirm"}
            data-testid="batch-confirm-btn"
            onClick={onBatchConfirm}
          >
            {busyAction === "confirm" ? (
              <Clock className="size-3.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
            )}
            {busyAction === "confirm" ? "正在确认…" : "批量确认"}
          </Button>

          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10 max-md:grow"
            disabled={busy}
            aria-busy={busyAction === "reclassify"}
            data-testid="batch-reclassify-btn"
            onClick={() => setCatOpen(true)}
          >
            <Tag className="size-3.5 max-md:hidden" aria-hidden="true" />
            <span>
              <span className="max-md:hidden">批量</span>
              改分类
            </span>
          </Button>

          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10 max-md:grow"
            disabled={busy}
            aria-busy={busyAction === "exclude"}
            data-testid="batch-exclude-btn"
            onClick={() => setExcludeOpen(true)}
          >
            <Ban className="size-3.5 max-md:hidden" aria-hidden="true" />
            <span>
              <span className="max-md:hidden">批量</span>
              排除
            </span>
          </Button>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="max-md:size-10 max-md:shrink-0 max-md:px-0"
            disabled={busy}
            aria-label="取消全部选择"
            data-testid="batch-clear-btn"
            onClick={onClearSelection}
          >
            <X className="size-3.5 max-md:size-4" aria-hidden="true" />
            <span className="max-md:hidden">取消</span>
          </Button>
        </div>
      </div>

      {/* 批量改分类弹窗（只改分类与版本，不自动确认） */}
      <Dialog open={catOpen} onOpenChange={(next) => !next && !busy && setCatOpen(false)}>
        <DialogContent size="sm" preventOutsideClose data-testid="batch-reclassify-dialog">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">批量修改分类</DialogTitle>
            <DialogDescription className="text-xs">
              为已选的 {selectedRows.length} 笔待确认账目统一设置分类。改分类不会自动确认入账，仍留在待确认队列。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={catSelectId} className="text-xs font-medium text-foreground">
              目标分类
            </label>
            <Select value={catValue} onValueChange={setCatValue}>
              <SelectTrigger id={catSelectId} aria-label="目标分类" className="h-9 w-full bg-card text-sm max-md:h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCATEGORIZED_VALUE} className="text-sm">
                  <span className="inline-flex items-center gap-2">
                    <ICONS.category.uncategorized className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span>未归类</span>
                  </span>
                </SelectItem>
                {expenseCategories.map((c) => {
                  const Icon = resolveCategoryIcon(c.category_id, c.icon_key);
                  return (
                    <SelectItem key={c.category_id} value={c.category_id} className="text-sm">
                      <span className="inline-flex items-center gap-2">
                        <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
                        <span>{c.name}</span>
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" size="sm" variant="outline" className="max-md:h-10" onClick={() => setCatOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              className="max-md:h-10"
              data-testid="batch-reclassify-apply-btn"
              onClick={() => {
                setCatOpen(false);
                onBatchReclassify(catValue === UNCATEGORIZED_VALUE ? null : catValue);
              }}
            >
              应用到 {selectedRows.length} 笔
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 批量排除（作废）二次确认弹窗 */}
      <Dialog open={excludeOpen} onOpenChange={(next) => !next && !busy && setExcludeOpen(false)}>
        <DialogContent size="sm" preventOutsideClose data-testid="batch-exclude-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <Ban className="size-4 text-negative" aria-hidden="true" />
              确认批量排除（作废）{selectedRows.length} 笔账目？
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              合计 {money(totalMinor)} 将标记为作废，不再计入统计；作废后仍可在审计记录里查到，不会物理删除。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" size="sm" variant="outline" className="max-md:h-10" onClick={() => setExcludeOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="max-md:h-10"
              data-testid="batch-exclude-confirm-btn"
              onClick={() => {
                setExcludeOpen(false);
                onBatchExclude();
              }}
            >
              确认批量排除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
