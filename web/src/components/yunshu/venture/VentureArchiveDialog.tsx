import { useEffect, useId, useRef, useState } from "react";
import { Archive, Clock } from "lucide-react";
import type { VentureWriteResult } from "@/mygo";
import { money } from "@/lib/format";
import { VENTURE_KIND_LABEL, type Venture } from "@/lib/ventures";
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
import {
  generateDomainIdempotencyKey,
  isValidYmd,
  parseDomainApiError,
  todayInShanghai,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { archiveVentureRecord } from "./venture-service";

export interface VentureArchiveDialogProps {
  open: boolean;
  venture: Venture | null;
  isReal: boolean;
  onClose: () => void;
  onArchived: (result: VentureWriteResult, summaryText: string) => void | Promise<void>;
  onRefreshRequested?: () => void;
}

/**
 * 归档事业二次确认弹窗（遵循 LAYOUT-SYSTEM-V1：size="sm" 384px + preventOutsideClose）。
 * 明示「状态变更，记录保留」，绝不物理删除事业及其历史挂载关联。
 */
export function VentureArchiveDialog({
  open,
  venture,
  isReal,
  onClose,
  onArchived,
  onRefreshRequested,
}: VentureArchiveDialogProps) {
  const idPrefix = useId();
  const idempotencyKeyRef = useRef("");
  const busyRef = useRef(false);

  const [endedOn, setEndedOn] = useState("");
  const [reason, setReason] = useState("");
  const [dateError, setDateError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && venture) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "archive");
      const today = todayInShanghai();
      setEndedOn(venture.ended_on ?? (today < venture.started_on ? venture.started_on : today));
      setReason("");
      setDateError(null);
      setApiError(null);
      setBusy(false);
      busyRef.current = false;
    }
  }, [open, venture]);

  const handleConfirm = async () => {
    if (!venture || busyRef.current || busy) return;
    setDateError(null);
    setApiError(null);

    const trimmedEnd = endedOn.trim();
    if (trimmedEnd && !isValidYmd(trimmedEnd)) {
      setDateError("结束日期格式须为 YYYY-MM-DD");
      return;
    }
    if (trimmedEnd && trimmedEnd < venture.started_on) {
      setDateError(`结束日期不能早于开始日期（${venture.started_on}）`);
      return;
    }

    setBusy(true);
    busyRef.current = true;
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "archive");
    }

    try {
      const res = await archiveVentureRecord(
        venture.venture_id,
        {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: venture.revision ?? 1,
          ...(trimmedEnd ? { ended_on: trimmedEnd } : {}),
          reason: reason.trim() || "手动确认归档事业",
        },
        { isReal },
      );
      await onArchived(
        res,
        `已归档事业「${venture.name}」（状态变更，记录保留 · 审计 ${res.audit_id}）`,
      );
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const endId = `${idPrefix}-ended`;
  const endErrId = `${idPrefix}-ended-err`;
  const reasonId = `${idPrefix}-reason`;

  return (
    <Dialog open={open && venture != null} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="sm"
        preventOutsideClose
        data-testid="venture-archive-dialog"
        onEscapeKeyDown={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Archive className="size-4 text-negative" aria-hidden="true" />
            确认归档这项事业？
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            状态变更，记录保留。归档后事业状态将转为「已结束」并记录结束日期，所有历史收支、分摊关联与审计日志均完整保留，不会物理删除。
          </DialogDescription>
        </DialogHeader>

        {venture && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirm();
            }}
            noValidate
            className="flex flex-col gap-3"
          >
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-border bg-muted/25 p-3 text-xs">
              <dt className="text-muted-foreground">事业名称</dt>
              <dd className="truncate text-right font-medium text-foreground">{venture.name}</dd>
              <dt className="text-muted-foreground">类型与开始日</dt>
              <dd className="num text-right text-muted-foreground">
                {VENTURE_KIND_LABEL[venture.kind]} · {venture.started_on}
              </dd>
              <dt className="text-muted-foreground">目标收入</dt>
              <dd className="num text-right text-foreground">
                {venture.revenue_target_minor != null ? money(venture.revenue_target_minor) : "—"}
              </dd>
              <dt className="text-muted-foreground">版本</dt>
              <dd className="num text-right text-muted-foreground">第 {venture.revision ?? 1} 版</dd>
            </dl>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={endId} className="text-xs font-medium text-foreground">
                结束日期（可选）
              </label>
              <Input
                id={endId}
                type="date"
                value={endedOn}
                disabled={busy}
                aria-invalid={Boolean(dateError)}
                aria-describedby={dateError ? endErrId : undefined}
                data-testid="venture-archive-date-input"
                className="num h-9 max-sm:h-11 text-sm max-md:text-base"
                onChange={(e) => {
                  setEndedOn(e.target.value);
                  setDateError(null);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "archive");
                }}
              />
              {dateError && (
                <p id={endErrId} role="alert" className="text-xs text-negative">
                  {dateError}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                归档原因（可选，写入审计记录）
              </label>
              <Input
                id={reasonId}
                value={reason}
                disabled={busy}
                placeholder="例如：项目结项、转向其他方向"
                data-testid="venture-archive-reason-input"
                className="h-9 max-sm:h-11 text-sm max-md:text-base"
                onChange={(e) => {
                  setReason(e.target.value);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "archive");
                }}
              />
            </div>

            <DomainApiErrorAlert
              error={apiError}
              testId="venture-archive-api-error"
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
                data-testid="venture-archive-confirm-btn"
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
