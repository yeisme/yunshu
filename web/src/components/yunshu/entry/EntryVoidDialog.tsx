import { useEffect, useId, useRef, useState } from "react";
import { Clock, RefreshCw, AlertCircle, Ban } from "@/lib/ink-icons";
import type { EntryRow, WriteResult } from "@/mygo";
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
import {
  generateIdempotencyKey,
  parseEntryApiError,
  voidEntry,
  type ParsedEntryError,
} from "./entry-service";

export interface EntryVoidDialogProps {
  open: boolean;
  entry: EntryRow | null;
  allRows: EntryRow[];
  onClose: () => void;
  onVoided: (result: WriteResult, summaryText: string) => void;
  onRefreshRequested?: () => void;
}

/**
 * 作废账目二次确认弹窗（严格遵循 LAYOUT-SYSTEM-V1：size="sm" 384px + preventOutsideClose）。
 * 作废仅为状态变更（status="voided" + voided_at），绝不物理删除。
 */
export function EntryVoidDialog({
  open,
  entry,
  allRows,
  onClose,
  onVoided,
  onRefreshRequested,
}: EntryVoidDialogProps) {
  const { info } = useWorkspace();
  const reasonId = useId();
  const idempotencyKeyRef = useRef<string>("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<ParsedEntryError | null>(null);

  useEffect(() => {
    if (open && entry) {
      idempotencyKeyRef.current = generateIdempotencyKey("void");
      setReason("");
      setApiError(null);
      setBusy(false);
    }
  }, [open, entry]);

  const handleConfirmVoid = async () => {
    if (!entry || busy) return;
    setBusy(true);
    setApiError(null);
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateIdempotencyKey("void");
    }
    try {
      const res = await voidEntry(
        entry.entry_id,
        {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: entry.revision,
          reason: reason.trim() || "手动确认作废",
        },
        {
          dataset: info?.dataset,
          currentRow: entry,
          allRows,
        },
      );
      const label = entry.merchant_name ?? "未知商户";
      const summary = `已作废 ${label}（${money(entry.amount_minor, entry.currency)}），记录保留在审计日志中`;
      onVoided(res, summary);
      onClose();
    } catch (err) {
      setApiError(parseEntryApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open && entry != null} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="sm"
        preventOutsideClose
        data-testid="entry-void-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Ban className="size-4 text-negative" aria-hidden="true" />
            确认作废这笔账目？
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            作废后仍可在审计记录里查到，不会物理删除；作废账目不再计入任何支出与趋势统计。
          </DialogDescription>
        </DialogHeader>

        {entry && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirmVoid();
            }}
            className="flex flex-col gap-3"
          >
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-border bg-muted/25 p-3 text-xs">
              <dt className="text-muted-foreground">商户</dt>
              <dd className="truncate text-right font-medium text-foreground">
                {entry.merchant_name ?? "未知商户"}
              </dd>
              <dt className="text-muted-foreground">金额</dt>
              <dd className="num text-right font-semibold text-foreground">
                {money(entry.amount_minor, entry.currency)}
              </dd>
              <dt className="text-muted-foreground">业务日期</dt>
              <dd className="num text-right text-muted-foreground">{entry.business_date}</dd>
              <dt className="text-muted-foreground">版本</dt>
              <dd className="num text-right text-muted-foreground">第 {entry.revision} 版</dd>
            </dl>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                作废原因（可选，写入审计记录）
              </label>
              <Input
                id={reasonId}
                type="text"
                placeholder="例如：重复录入、已取消交易"
                value={reason}
                disabled={busy}
                data-testid="entry-void-reason-input"
                className="h-9 text-sm max-md:h-11"
                onChange={(e) => {
                  setReason(e.target.value);
                  idempotencyKeyRef.current = generateIdempotencyKey("void");
                }}
              />
            </div>

            {apiError && (
              <div
                role="alert"
                data-testid="entry-void-api-error"
                className="flex flex-col gap-2 rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{apiError.message}</span>
                </div>
                {apiError.isRevisionConflict && onRefreshRequested && (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="max-md:h-10"
                      onClick={() => {
                        onRefreshRequested();
                        onClose();
                      }}
                    >
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      刷新最新数据
                    </Button>
                  </div>
                )}
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" className="max-md:h-11" disabled={busy} onClick={onClose}>
                取消
              </Button>
              <Button
                type="submit"
                variant="destructive"
                size="sm"
                className="max-md:h-11"
                disabled={busy}
                aria-busy={busy}
                data-testid="entry-void-confirm-btn"
              >
                {busy && <Clock className="size-3.5" aria-hidden="true" />}
                {busy ? "正在作废…" : "确认作废"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
