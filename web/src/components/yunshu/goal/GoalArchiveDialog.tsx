import { useEffect, useId, useRef, useState } from "react";
import { Archive, Clock } from "lucide-react";
import type { GoalSnapshot, GoalWriteResult } from "@/mygo";
import { useWorkspace } from "@/lib/go";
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
import { cn } from "@/lib/utils";
import {
  generateDomainIdempotencyKey,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import {
  archiveGoal,
  GOAL_ARCHIVE_OPTIONS,
  goalStatusLabel,
  type GoalArchiveStatus,
} from "./goal-service";

export interface GoalArchiveDialogProps {
  open: boolean;
  goal: GoalSnapshot | null;
  allGoals: GoalSnapshot[];
  onClose: () => void;
  onArchived: (result: GoalWriteResult, summaryText: string) => void;
  onRefreshRequested?: () => void;
}

/**
 * 归档目标二次确认弹窗（遵循 LAYOUT-SYSTEM-V1：size="sm" 384px + preventOutsideClose）。
 * 明示「状态变更，记录保留」，绝不物理删除，同时释放活跃优先级槽位。
 */
export function GoalArchiveDialog({
  open,
  goal,
  allGoals,
  onClose,
  onArchived,
  onRefreshRequested,
}: GoalArchiveDialogProps) {
  const { info } = useWorkspace();
  const idPrefix = useId();
  const idempotencyKeyRef = useRef("");
  const busyRef = useRef(false);

  const [targetStatus, setTargetStatus] = useState<GoalArchiveStatus>("cancelled");
  const [reason, setReason] = useState("");
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && goal) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("goal", "archive");
      setTargetStatus("cancelled");
      setReason("");
      setApiError(null);
      setBusy(false);
      busyRef.current = false;
    }
  }, [open, goal]);

  const handleConfirm = async () => {
    if (!goal || busyRef.current || busy) return;
    setApiError(null);
    setBusy(true);
    busyRef.current = true;
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("goal", "archive");
    }

    try {
      const res = await archiveGoal(
        goal.goal_id,
        {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: goal.revision,
          status: targetStatus,
          reason: reason.trim() || `手动归档目标（${goalStatusLabel(targetStatus)}）`,
        },
        {
          dataset: info?.dataset,
          currentSnapshot: goal,
          allSnapshots: allGoals,
        },
      );
      onArchived(
        res,
        `已归档目标「${goal.name}」（${goalStatusLabel(targetStatus)} · 状态变更，记录保留 · 审计 ${res.audit_id}）`,
      );
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const reasonId = `${idPrefix}-reason`;

  return (
    <Dialog open={open && goal != null} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="sm"
        preventOutsideClose
        data-testid="goal-archive-dialog"
        onEscapeKeyDown={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Archive className="size-4 text-negative" aria-hidden="true" />
            确认归档这个目标？
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            状态变更，记录保留。归档不会物理删除目标，历史记录与审计日志均完整留存，同时释放优先级 #{goal?.priority_rank ?? "—"} 槽位供其他进行中目标使用。
          </DialogDescription>
        </DialogHeader>

        {goal && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirm();
            }}
            noValidate
            className="flex flex-col gap-3"
          >
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-border bg-muted/25 p-3 text-xs">
              <dt className="text-muted-foreground">目标名称</dt>
              <dd className="truncate text-right font-medium text-foreground">{goal.name}</dd>
              <dt className="text-muted-foreground">目标金额</dt>
              <dd className="num text-right font-semibold text-foreground">
                {goal.target_amount_minor != null ? money(goal.target_amount_minor, goal.currency) : "—"}
              </dd>
              <dt className="text-muted-foreground">目标死线</dt>
              <dd className="num text-right text-muted-foreground">{goal.target_date}</dd>
              <dt className="text-muted-foreground">当前优先级</dt>
              <dd className="num text-right text-muted-foreground">#{goal.priority_rank} · 第 {goal.revision} 版</dd>
            </dl>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">归档结果</span>
              <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="归档结果">
                {GOAL_ARCHIVE_OPTIONS.map((opt) => {
                  const active = targetStatus === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={busy}
                      data-testid={`goal-archive-status-${opt.value}`}
                      onClick={() => {
                        setTargetStatus(opt.value);
                        idempotencyKeyRef.current = generateDomainIdempotencyKey("goal", "archive");
                      }}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-sm:min-h-12 max-sm:flex-wrap",
                        active
                          ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-muted/60",
                      )}
                    >
                      <span>{opt.label}</span>
                      <span className="text-[11px] font-normal text-muted-foreground">{opt.hint}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                归档原因（可选，写入审计记录）
              </label>
              <Input
                id={reasonId}
                value={reason}
                disabled={busy}
                placeholder="例如：计划取消、已完成购置"
                data-testid="goal-archive-reason-input"
                className="h-9 max-sm:h-11 md:text-sm max-md:text-base"
                onChange={(e) => {
                  setReason(e.target.value);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("goal", "archive");
                }}
              />
            </div>

            <DomainApiErrorAlert
              error={apiError}
              testId="goal-archive-api-error"
              onRefresh={
                onRefreshRequested
                  ? () => {
                      onRefreshRequested();
                      onClose();
                    }
                  : undefined
              }
            />

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" className="max-sm:h-11" disabled={busy} onClick={onClose}>
                取消
              </Button>
              <Button
                type="submit"
                variant="destructive"
                size="sm"
                className="max-sm:h-11"
                disabled={busy}
                aria-busy={busy}
                data-testid="goal-archive-confirm-btn"
              >
                {busy && <Clock className="size-3.5" aria-hidden="true" />}
                {busy ? "正在归档…" : "确认归档"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
