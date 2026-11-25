import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertCircle, AlertTriangle, ArrowRight, Clock, GitMerge } from "lucide-react";
import type { EntryRow } from "@/mygo";
import {
  CATEGORY_KIND_LABEL,
  generateCategoryIdempotencyKey,
  mergeCategory,
  resolveCategoryIcon,
  type CategoryWriteReceipt,
  type ManagedCategory,
} from "@/lib/categories";
import { parseEntryApiError } from "@/components/yunshu/entry/entry-service";
import { money } from "@/lib/format";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface CategoryMergeDialogProps {
  open: boolean;
  source: ManagedCategory | null;
  categories: ManagedCategory[];
  allRows: EntryRow[];
  dataset?: string;
  onClose: () => void;
  onMerged: (receipt: CategoryWriteReceipt, message: string) => void;
}

/**
 * 分类合并与账目迁移二次确认弹窗（严格遵循 LAYOUT-SYSTEM-V1 size="sm" = 384px + preventOutsideClose）：
 * - 只能合并至同方向且处于启用状态的另一分类
 * - 明确预览受影响的已确认与待确认笔数/金额
 * - 涉及已确认账目时必须明确勾选审计确认
 */
export function CategoryMergeDialog({
  open,
  source,
  categories,
  allRows,
  dataset,
  onClose,
  onMerged,
}: CategoryMergeDialogProps) {
  const selectId = useId();
  const idempotencyKeyRef = useRef("");
  const [targetId, setTargetId] = useState("");
  const [ackConfirmed, setAckConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const candidates = useMemo(() => {
    if (!source) return [];
    return categories.filter(
      (c) =>
        c.category_id !== source.category_id &&
        c.kind === source.kind &&
        c.status === "active",
    );
  }, [source, categories]);

  const impact = useMemo(() => {
    if (!source) {
      return { totalCount: 0, confirmedCount: 0, confirmedMinor: 0, pendingCount: 0, pendingMinor: 0 };
    }
    const matched = allRows.filter((r) => r.status !== "voided" && r.category_id === source.category_id);
    const confirmed = matched.filter((r) => r.status === "confirmed");
    const pending = matched.filter((r) => r.status === "pending");
    return {
      totalCount: matched.length,
      confirmedCount: confirmed.length,
      confirmedMinor: confirmed.reduce((s, r) => s + Math.trunc(r.amount_minor), 0),
      pendingCount: pending.length,
      pendingMinor: pending.reduce((s, r) => s + Math.trunc(r.amount_minor), 0),
    };
  }, [source, allRows]);

  useEffect(() => {
    if (open && source) {
      idempotencyKeyRef.current = generateCategoryIdempotencyKey("merge");
      setTargetId(candidates[0]?.category_id ?? "");
      setAckConfirmed(false);
      setApiError(null);
      setBusy(false);
    }
  }, [open, source, candidates]);

  const targetCat = candidates.find((c) => c.category_id === targetId) ?? null;
  const requiresAck = impact.confirmedCount > 0;
  const canSubmit = Boolean(source && targetCat && !busy && (!requiresAck || ackConfirmed));

  const handleConfirmMerge = async () => {
    if (!source || !targetCat || !canSubmit) return;
    setBusy(true);
    setApiError(null);
    try {
      const receipt = await mergeCategory(
        source.category_id,
        {
          idempotency_key: idempotencyKeyRef.current || generateCategoryIdempotencyKey("merge"),
          expected_revision: source.revision,
          target_category_id: targetCat.category_id,
          reason: `分类合并迁移至「${targetCat.name}」`,
        },
        { dataset, allRows },
      );
      onMerged(
        receipt,
        `已将「${source.name}」的 ${receipt.migrated_entry_count} 笔账目（含 ${receipt.migrated_confirmed_count} 笔已确认）迁移至「${targetCat.name}」· 审计 ${receipt.audit_id}`,
      );
      onClose();
    } catch (err) {
      setApiError(parseEntryApiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      {/* 窄屏：面板底部内边距让给吸底操作条（操作条自带 24px + 安全区），否则按钮下方会多出一条空白 */}
      <DialogContent size="sm" preventOutsideClose data-testid="category-merge-dialog" className="max-sm:pb-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <GitMerge className="size-4 text-warning" aria-hidden="true" />
            合并分类并迁移账目
          </DialogTitle>
          <DialogDescription className="text-xs leading-5">
            将源分类下全部未作废账目原子迁移至目标分类；历史已确认账目逐笔写入审计日志，绝不物理删除。
          </DialogDescription>
        </DialogHeader>

        {source && (
          <div className="flex flex-col gap-3">
            {apiError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{apiError}</span>
              </div>
            )}

            {/* 源 → 目标视觉提示 */}
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2.5 text-xs">
              <span className="truncate font-semibold text-foreground">{source.name}</span>
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate font-semibold text-primary">
                {targetCat?.name ?? "请选择目标分类"}
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={selectId} className="text-xs font-medium text-foreground">
                目标分类（仅限同方向「{CATEGORY_KIND_LABEL[source.kind]}」启用分类）
              </label>
              <Select
                value={targetId}
                onValueChange={(v) => {
                  setTargetId(v);
                  idempotencyKeyRef.current = generateCategoryIdempotencyKey("merge");
                }}
              >
                <SelectTrigger id={selectId} aria-label="目标分类" className="h-9 w-full bg-card text-sm">
                  <SelectValue placeholder="选择迁入目标分类" />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((c) => {
                    const Icon = resolveCategoryIcon(c.category_id, c.icon_key);
                    return (
                      <SelectItem key={c.category_id} value={c.category_id} className="text-sm">
                        <span className="inline-flex items-center gap-2">
                          <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                          <span>{c.name}</span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            {/* 精确影响预览 */}
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-border p-3 text-xs">
              <dt className="text-muted-foreground">将迁移已确认</dt>
              <dd className="num text-right font-medium text-foreground">
                {impact.confirmedCount} 笔 · {money(impact.confirmedMinor)}
              </dd>
              <dt className="text-muted-foreground">将迁移待确认</dt>
              <dd className="num text-right text-muted-foreground">
                {impact.pendingCount} 笔 · {money(impact.pendingMinor)}
              </dd>
              <dt className="text-muted-foreground">源分类后续状态</dt>
              <dd className="text-right font-medium text-foreground">
                {source.is_system ? "系统内置（保留启用，清空归属）" : "自动归档（不物理删除）"}
              </dd>
            </dl>

            {requiresAck && (
              <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs">
                <div className="flex items-start gap-2 text-warning">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    本次迁移将修改 {impact.confirmedCount} 笔已确认账目的分类并逐笔留存 C 级审计哈希链记录。
                  </span>
                </div>
                <label className="flex cursor-pointer items-start gap-2 text-foreground">
                  <input
                    type="checkbox"
                    checked={ackConfirmed}
                    onChange={(e) => setAckConfirmed(e.target.checked)}
                    data-testid="merge-ack-checkbox"
                    className="mt-0.5 size-4 rounded border-input accent-[var(--series-accent)]"
                  />
                  <span>确认修改已确认账目分类并写入审计日志</span>
                </label>
              </div>
            )}
          </div>
        )}

        {/* 窄屏：面板内容超高时整体滚动，操作条吸底、左右铺满面板边缘（抵消 p-6），取消在左、确认在右 */}
        <DialogFooter className="max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:-mx-6 max-sm:flex-row max-sm:border-t max-sm:border-border max-sm:bg-popover max-sm:px-6 max-sm:pt-3 max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onClose}
            className="max-sm:h-10 max-sm:flex-1"
          >
            取消
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canSubmit}
            aria-busy={busy}
            data-testid="category-merge-confirm-btn"
            className="max-sm:h-10 max-sm:flex-1"
            onClick={() => void handleConfirmMerge()}
          >
            {busy ? (
              <>
                <Clock className="size-3.5" aria-hidden="true" />
                正在迁移…
              </>
            ) : (
              "确认合并迁移"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
