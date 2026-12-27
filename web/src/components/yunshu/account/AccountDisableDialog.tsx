import { useEffect, useId, useRef, useState } from "react";
import { Clock, Ban } from "@/lib/ink-icons";
import type { AccountSnapshot, AccountWriteResult } from "@/mygo";
import { useWorkspace } from "@/lib/go";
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
import { accountTypeLabel, disableAccount } from "./account-service";

export interface AccountDisableDialogProps {
  open: boolean;
  account: AccountSnapshot | null;
  onClose: () => void;
  onDisabled: (result: AccountWriteResult, summaryText: string) => void;
  onRefreshRequested?: () => void;
}

/**
 * 停用账户二次确认弹窗（遵循 LAYOUT-SYSTEM-V1：size="sm" 384px + preventOutsideClose）。
 * 明示「状态变更，记录保留」，停用转为 archived，绝不物理删除。
 */
export function AccountDisableDialog({
  open,
  account,
  onClose,
  onDisabled,
  onRefreshRequested,
}: AccountDisableDialogProps) {
  const { info } = useWorkspace();
  const idPrefix = useId();
  const idempotencyKeyRef = useRef("");
  const busyRef = useRef(false);

  const [closedOn, setClosedOn] = useState("");
  const [reason, setReason] = useState("");
  const [dateError, setDateError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && account) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("account", "disable");
      const fallbackDate =
        account.opened_on && account.opened_on > todayInShanghai()
          ? account.opened_on
          : todayInShanghai();
      setClosedOn(account.closed_on ?? fallbackDate);
      setReason("");
      setDateError(null);
      setApiError(null);
      setBusy(false);
      busyRef.current = false;
    }
  }, [open, account]);

  const handleConfirm = async () => {
    if (!account || busyRef.current || busy) return;
    setDateError(null);
    setApiError(null);

    const trimmedClosed = closedOn.trim();
    if (trimmedClosed && !isValidYmd(trimmedClosed)) {
      setDateError("停用日期格式须为 YYYY-MM-DD");
      return;
    }
    if (trimmedClosed && account.opened_on && trimmedClosed < account.opened_on) {
      setDateError(`停用日期不能早于开户日期（${account.opened_on}）`);
      return;
    }

    setBusy(true);
    busyRef.current = true;
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("account", "disable");
    }

    try {
      const res = await disableAccount(
        account.account_id,
        {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: account.revision,
          ...(trimmedClosed ? { closed_on: trimmedClosed } : {}),
          reason: reason.trim() || "手动确认停用账户",
        },
        info?.dataset,
      );
      onDisabled(
        res,
        `已停用账户「${account.name}」（状态变更，记录保留 · 审计 ${res.audit_id}）`,
      );
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const closedId = `${idPrefix}-closed`;
  const closedErrId = `${idPrefix}-closed-err`;
  const reasonId = `${idPrefix}-reason`;

  return (
    <Dialog open={open && account != null} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="sm"
        preventOutsideClose
        data-testid="account-disable-dialog"
        onEscapeKeyDown={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Ban className="size-4 text-negative" aria-hidden="true" />
            确认停用这个账户？
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            状态变更，记录保留。停用后账户转为「已停用」状态，历史账目与外键关联完整保留，不会物理删除；停用后不再允许该账户新记账或绑定新订阅。
          </DialogDescription>
        </DialogHeader>

        {account && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirm();
            }}
            noValidate
            className="flex flex-col gap-3"
          >
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-border bg-muted/25 p-3 text-xs">
              <dt className="text-muted-foreground">账户名称</dt>
              <dd className="truncate text-right font-medium text-foreground">{account.name}</dd>
              <dt className="text-muted-foreground">类型与币种</dt>
              <dd className="num text-right text-muted-foreground">
                {accountTypeLabel(account.account_type)} · {account.currency}
              </dd>
              <dt className="text-muted-foreground">机构与尾号</dt>
              <dd className="num text-right text-muted-foreground">
                {account.institution ?? "—"}
                {account.last4 ? ` · •••• ${account.last4}` : ""}
              </dd>
              <dt className="text-muted-foreground">版本</dt>
              <dd className="num text-right text-muted-foreground">第 {account.revision} 版</dd>
            </dl>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={closedId} className="text-xs font-medium text-foreground">
                停用日期（可选）
              </label>
              <Input
                id={closedId}
                type="date"
                value={closedOn}
                disabled={busy}
                aria-invalid={Boolean(dateError)}
                aria-describedby={dateError ? closedErrId : undefined}
                data-testid="account-disable-date-input"
                className="num h-9 text-sm max-sm:h-11"
                onChange={(e) => {
                  setClosedOn(e.target.value);
                  setDateError(null);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("account", "disable");
                }}
              />
              {dateError && (
                <p id={closedErrId} role="alert" className="text-xs text-negative">
                  {dateError}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                停用原因（可选，写入审计记录）
              </label>
              <Input
                id={reasonId}
                value={reason}
                disabled={busy}
                placeholder="例如：银行卡已注销、不再使用"
                data-testid="account-disable-reason-input"
                className="h-9 text-sm max-sm:h-11"
                onChange={(e) => {
                  setReason(e.target.value);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("account", "disable");
                }}
              />
            </div>

            <DomainApiErrorAlert
              error={apiError}
              testId="account-disable-api-error"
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
                data-testid="account-disable-confirm-btn"
              >
                {busy && <Clock className="size-3.5" aria-hidden="true" />}
                {busy ? "正在停用…" : "确认停用"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
