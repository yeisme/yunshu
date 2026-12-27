import { useEffect, useId, useRef, useState } from "react";
import { Clock, Ban } from "@/lib/ink-icons";
import { PauseCircle } from "lucide-react";
import type { SubscriptionSnapshot, SubscriptionWriteResult } from "@/mygo";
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
  extractDateOnly,
  generateDomainIdempotencyKey,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import {
  billingPeriodLabel,
  cancelSubscription,
  pauseSubscription,
} from "./subscription-service";

export interface SubscriptionActionDialogProps {
  open: boolean;
  action: "pause" | "cancel";
  subscription: SubscriptionSnapshot | null;
  onClose: () => void;
  onDone: (result: SubscriptionWriteResult, summaryText: string) => void;
  onRefreshRequested?: () => void;
}

/**
 * 订阅暂停 / 退订二次确认弹窗（遵循 LAYOUT-SYSTEM-V1：size="sm" 384px + preventOutsideClose）。
 * 明示「状态变更，记录保留」，绝不物理删除。
 */
export function SubscriptionActionDialog({
  open,
  action,
  subscription,
  onClose,
  onDone,
  onRefreshRequested,
}: SubscriptionActionDialogProps) {
  const { info } = useWorkspace();
  const idPrefix = useId();
  const idempotencyKeyRef = useRef("");
  const busyRef = useRef(false);

  const [pendingEnd, setPendingEnd] = useState(false);
  const [reason, setReason] = useState("");
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  const isCancel = action === "cancel";

  useEffect(() => {
    if (open && subscription) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("sub", action);
      setPendingEnd(false);
      setReason("");
      setApiError(null);
      setBusy(false);
      busyRef.current = false;
    }
  }, [open, action, subscription]);

  const handleConfirm = async () => {
    if (!subscription || busyRef.current || busy) return;
    setApiError(null);
    setBusy(true);
    busyRef.current = true;
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("sub", action);
    }

    try {
      const trimmedReason = reason.trim();
      if (action === "pause") {
        const res = await pauseSubscription(
          subscription.subscription_id,
          {
            idempotency_key: idempotencyKeyRef.current,
            expected_revision: subscription.revision,
            reason: trimmedReason || "手动确认暂停订阅",
          },
          { dataset: info?.dataset, currentSnapshot: subscription },
        );
        onDone(
          res,
          `已暂停订阅「${subscription.merchant_name}」（状态变更，记录保留 · 审计 ${res.audit_id}）`,
        );
      } else {
        const res = await cancelSubscription(
          subscription.subscription_id,
          {
            idempotency_key: idempotencyKeyRef.current,
            expected_revision: subscription.revision,
            pending_end: pendingEnd,
            reason: trimmedReason || (pendingEnd ? "手动退订（本周期末生效）" : "手动确认退订"),
          },
          { dataset: info?.dataset, currentSnapshot: subscription },
        );
        onDone(
          res,
          `已退订「${subscription.merchant_name}」（${pendingEnd ? "本周期末生效" : "已结束"} · 状态变更，记录保留 · 审计 ${res.audit_id}）`,
        );
      }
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
    <Dialog open={open && subscription != null} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="sm"
        preventOutsideClose
        data-testid={isCancel ? "sub-cancel-dialog" : "sub-pause-dialog"}
        onEscapeKeyDown={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            {isCancel ? (
              <Ban className="size-4 text-negative" aria-hidden="true" />
            ) : (
              <PauseCircle className="size-4 text-warning" aria-hidden="true" />
            )}
            {isCancel ? "确认退订这项订阅？" : "确认暂停这项订阅？"}
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            {isCancel
              ? "状态变更，记录保留。退订仅将订阅状态变更为已结束或待到期结束，不会物理删除，历史扣费与审计日志均完整留存。"
              : "状态变更，记录保留。暂停后状态将变更为「已暂停 / 停扣」，不再计入未来 30 天预计扣费与事业成本，历史记录与审计日志完整保留，之后可随时通过编辑恢复。"}
          </DialogDescription>
        </DialogHeader>

        {subscription && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirm();
            }}
            noValidate
            className="flex flex-col gap-4"
          >
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-border bg-muted/25 p-3 text-xs">
              <dt className="text-muted-foreground">商户</dt>
              <dd className="truncate text-right font-medium text-foreground">
                {subscription.merchant_name}
              </dd>
              <dt className="text-muted-foreground">金额</dt>
              <dd className="num text-right font-semibold text-foreground">
                {subscription.price_minor != null
                  ? money(subscription.price_minor, subscription.currency)
                  : "—"}
              </dd>
              <dt className="text-muted-foreground">计费周期</dt>
              <dd className="text-right text-muted-foreground">
                {billingPeriodLabel(subscription.billing_period)}
              </dd>
              <dt className="text-muted-foreground">下次扣费日</dt>
              <dd className="num text-right text-muted-foreground">
                {extractDateOnly(subscription.next_renewal_at) || "—"}
              </dd>
              <dt className="text-muted-foreground">版本</dt>
              <dd className="num text-right text-muted-foreground">第 {subscription.revision} 版</dd>
            </dl>

            {isCancel && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">退订生效方式</span>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="退订生效方式">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!pendingEnd}
                    disabled={busy}
                    data-testid="sub-cancel-mode-immediate"
                    onClick={() => {
                      setPendingEnd(false);
                      idempotencyKeyRef.current = generateDomainIdempotencyKey("sub", "cancel");
                    }}
                    className={cn(
                      "rounded-lg border px-2.5 py-2 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11",
                      !pendingEnd
                        ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-background text-muted-foreground hover:bg-muted/60",
                    )}
                  >
                    <div>立即结束</div>
                    <div className="mt-0.5 text-2xs font-normal text-muted-foreground">停止后续预计扣费</div>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={pendingEnd}
                    disabled={busy}
                    data-testid="sub-cancel-mode-pending-end"
                    onClick={() => {
                      setPendingEnd(true);
                      idempotencyKeyRef.current = generateDomainIdempotencyKey("sub", "cancel");
                    }}
                    className={cn(
                      "rounded-lg border px-2.5 py-2 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11",
                      pendingEnd
                        ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-background text-muted-foreground hover:bg-muted/60",
                    )}
                  >
                    <div>周期末结束</div>
                    <div className="mt-0.5 text-2xs font-normal text-muted-foreground">已付期内仍有效</div>
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                {isCancel ? "退订原因（可选，写入审计记录）" : "暂停原因（可选，写入审计记录）"}
              </label>
              <Input
                id={reasonId}
                value={reason}
                disabled={busy}
                placeholder={isCancel ? "例如：已改用替代服务、涨价退订" : "例如：近期暂不使用，先暂停扣费"}
                data-testid="sub-action-reason-input"
                className="h-9 text-sm max-md:text-base max-sm:h-11"
                onChange={(e) => {
                  setReason(e.target.value);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("sub", action);
                }}
              />
            </div>

            <DomainApiErrorAlert
              error={apiError}
              testId="sub-action-api-error"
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
                variant={isCancel ? "destructive" : "default"}
                size="sm"
                className="max-sm:h-11"
                disabled={busy}
                aria-busy={busy}
                data-testid={isCancel ? "sub-cancel-confirm-btn" : "sub-pause-confirm-btn"}
              >
                {busy && <Clock className="size-3.5" aria-hidden="true" />}
                {busy ? (isCancel ? "正在退订…" : "正在暂停…") : isCancel ? "确认退订" : "确认暂停"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
