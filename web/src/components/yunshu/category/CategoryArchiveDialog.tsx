import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertCircle, Clock, EyeOff, RotateCcw, ShieldCheck } from "lucide-react";
import type { EntryRow } from "@/mygo";
import {
  archiveCategory,
  CATEGORY_KIND_LABEL,
  generateCategoryIdempotencyKey,
  resolveCategoryIcon,
  type CategoryWriteReceipt,
  type ManagedCategory,
} from "@/lib/categories";
import { parseEntryApiError } from "@/components/yunshu/entry/entry-service";
import { money } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface CategoryArchiveDialogProps {
  open: boolean;
  category: ManagedCategory | null;
  allRows: EntryRow[];
  dataset?: string;
  onClose: () => void;
  onArchived: (receipt: CategoryWriteReceipt, message: string) => void;
}

/**
 * 停用并归档分类二次确认弹窗（严格遵循 LAYOUT-SYSTEM-V1 size="sm" = 384px + preventOutsideClose）：
 * - 清晰告知用户「停用归档 ≠ 删除」，彻底消除纯图标归档按钮的语义歧义
 * - 预览该分类历史关联已确认/待确认笔数与金额，支持选填审计备注并写入哈希链审计日志
 */
export function CategoryArchiveDialog({
  open,
  category,
  allRows,
  dataset,
  onClose,
  onArchived,
}: CategoryArchiveDialogProps) {
  const reasonId = useId();
  const idempotencyKeyRef = useRef("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  useEffect(() => {
    if (open && category) {
      idempotencyKeyRef.current = generateCategoryIdempotencyKey("archive");
      setReason("");
      setApiError(null);
      setBusy(false);
    }
  }, [open, category]);

  const impact = useMemo(() => {
    if (!category) {
      return { confirmedCount: 0, confirmedMinor: 0, pendingCount: 0 };
    }
    const matched = allRows.filter((r) => r.status !== "voided" && r.category_id === category.category_id);
    const confirmed = matched.filter((r) => r.status === "confirmed");
    const pending = matched.filter((r) => r.status === "pending");
    return {
      confirmedCount: confirmed.length,
      confirmedMinor: confirmed.reduce((s, r) => s + Math.trunc(r.amount_minor), 0),
      pendingCount: pending.length,
    };
  }, [category, allRows]);

  const handleConfirm = async () => {
    if (!category || busy) return;
    setBusy(true);
    setApiError(null);
    try {
      const receipt = await archiveCategory(
        category.category_id,
        {
          idempotency_key: idempotencyKeyRef.current || generateCategoryIdempotencyKey("archive"),
          expected_revision: category.revision,
          reason: reason.trim() || "分类管理面板停用归档",
        },
        { dataset },
      );
      onArchived(
        receipt,
        `已停用并归档分类「${category.name}」（历史账目完整保留，随时可重新启用 · 审计 ${receipt.audit_id}）`,
      );
      onClose();
    } catch (err) {
      setApiError(parseEntryApiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const Icon = resolveCategoryIcon(category?.category_id, category?.icon_key);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      {/* 窄屏：面板底部内边距让给吸底操作条（操作条自带 24px + 安全区），否则按钮下方会多出一条空白 */}
      <DialogContent size="sm" preventOutsideClose data-testid="category-archive-dialog" className="max-sm:pb-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <EyeOff className="size-4 text-warning" aria-hidden="true" />
            停用并归档分类
          </DialogTitle>
          <DialogDescription className="text-xs leading-5">
            归档不会物理删除分类或历史账目；停用后不再出现在新记账选项中，可随时重新启用。
          </DialogDescription>
        </DialogHeader>

        {category && (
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

            {/* 分类概要 */}
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2.5">
              <span className="flex min-w-0 items-center gap-2">
                <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-card text-foreground">
                  <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-foreground">{category.name}</span>
                  <span className="num block text-[11px] text-muted-foreground">
                    {CATEGORY_KIND_LABEL[category.kind]} · 第 {category.revision} 版
                  </span>
                </span>
              </span>
              <span className="num shrink-0 text-right text-xs text-muted-foreground">
                {impact.confirmedCount > 0 ? `${impact.confirmedCount} 笔 · ${money(impact.confirmedMinor)}` : "暂无历史账目"}
              </span>
            </div>

            {/* 三条清晰后果说明 */}
            <ul className="flex flex-col gap-1.5 rounded-lg border border-border p-3 text-xs text-muted-foreground">
              <li className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-positive" aria-hidden="true" />
                <span>
                  <strong className="font-medium text-foreground">历史账目不受影响：</strong>
                  原有 {impact.confirmedCount} 笔已确认
                  {impact.pendingCount > 0 ? `与 ${impact.pendingCount} 笔待确认` : ""}继续按「{category.name}」统计显示。
                </span>
              </li>
              <li className="flex items-start gap-2">
                <EyeOff className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>
                  <strong className="font-medium text-foreground">停止新增归入：</strong>
                  新建记账与批量归类下拉列表将自动隐藏此分类。
                </span>
              </li>
              <li className="flex items-start gap-2">
                <RotateCcw className="mt-0.5 size-3.5 shrink-0 text-info-text" aria-hidden="true" />
                <span>
                  <strong className="font-medium text-foreground">随时可恢复：</strong>
                  在分类管理打开「含已归档」即可一键重新启用，变更全程记入审计链。
                </span>
              </li>
            </ul>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                归档备注（选填）
              </label>
              <Input
                id={reasonId}
                value={reason}
                placeholder="例如：该专项消费已结束，暂不再记账"
                onChange={(e) => {
                  setReason(e.target.value);
                  idempotencyKeyRef.current = generateCategoryIdempotencyKey("archive");
                }}
              />
            </div>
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
            disabled={!category || busy}
            aria-busy={busy}
            data-testid="category-archive-confirm-btn"
            className="max-sm:h-10 max-sm:flex-1"
            onClick={() => void handleConfirm()}
          >
            {busy ? (
              <>
                <Clock className="size-3.5" aria-hidden="true" />
                正在归档…
              </>
            ) : (
              "确认停用归档"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
