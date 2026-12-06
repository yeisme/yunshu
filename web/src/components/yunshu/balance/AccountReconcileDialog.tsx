import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Scale } from "lucide-react";
import { Accounts } from "@/mygo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SpatialAmountInput } from "@/components/yunshu/spatial";
import {
  generateDomainIdempotencyKey,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { money } from "@/lib/format";
import { parseDisplayAmountToMinor } from "./balance-service";
import { cn } from "@/lib/utils";

export interface AccountReconcileDialogProps {
  open: boolean;
  accountId: string;
  accountName: string;
  currency: string;
  currentComputedMinor: number | null;
  asOfDate?: string;
  onClose: () => void;
  onSuccess: (summary: string) => void;
}

/**
 * M2 账户余额一键校准弹窗（对齐 spec/CONTRACT-V2.md §2.2 Accounts.ReconcileBalance）
 * - 支持“仅记录新锚点快照（不生成流水）”与“自动生成差额校准流水”两种模式；
 * - 实时展示与当前账面余额的差额预览。
 */
export function AccountReconcileDialog({
  open,
  accountId,
  accountName,
  currency,
  currentComputedMinor,
  asOfDate,
  onClose,
  onSuccess,
}: AccountReconcileDialogProps) {
  const idPrefix = useId();
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [actualStr, setActualStr] = useState("");
  const [mode, setMode] = useState<"snapshot_only" | "adjustment_entry">("snapshot_only");
  const [note, setNote] = useState("");
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    idempotencyKeyRef.current = generateDomainIdempotencyKey("account", "reconcile");
    setActualStr(currentComputedMinor != null ? (currentComputedMinor / 100).toFixed(2) : "");
    setMode("snapshot_only");
    setNote("");
    setErrMsg(null);
    setApiError(null);
    setBusy(false);
    busyRef.current = false;
  }, [open, accountId, currentComputedMinor]);

  const parsedPreview = parseDisplayAmountToMinor(actualStr, currency, {
    allowZero: true,
    optional: true,
    fieldLabel: "真实余额",
  });
  const deltaMinor =
    parsedPreview.ok && parsedPreview.minor != null && currentComputedMinor != null
      ? parsedPreview.minor - currentComputedMinor
      : null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;

    const parsed = parseDisplayAmountToMinor(actualStr, currency, {
      allowZero: true,
      optional: false,
      fieldLabel: "真实余额",
    });
    if (!parsed.ok || parsed.minor == null) {
      setErrMsg(parsed.ok ? "请输入当前真实余额" : parsed.error);
      return;
    }

    setErrMsg(null);
    setApiError(null);
    busyRef.current = true;
    setBusy(true);

    try {
      const svc = Accounts as unknown as {
        reconcileBalance?: (req: Record<string, unknown>) => Promise<unknown>;
      };
      if (!svc.reconcileBalance) {
        throw new Error("当前版本尚未连接余额校准服务，请等待 M2 后端绑定同步");
      }
      await svc.reconcileBalance({
        idempotency_key: idempotencyKeyRef.current,
        account_id: accountId,
        actual_balance_minor: parsed.minor,
        as_of_date: asOfDate || new Date().toISOString().slice(0, 10),
        mode,
        note: note.trim() || undefined,
      });
      onSuccess(`已校准「${accountName}」余额为 ${money(parsed.minor, currency)}`);
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="sm" data-testid="account-reconcile-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Scale className="size-4 text-primary" aria-hidden="true" />
            校准余额 · {accountName}
          </DialogTitle>
          <DialogDescription className="text-xs">
            当前账面余额：{currentComputedMinor != null ? money(currentComputedMinor, currency) : "尚未锚定（未知）"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <SpatialAmountInput
            id={`${idPrefix}-actual`}
            label="核对后的当前真实余额"
            value={actualStr}
            onChange={(v) => {
              setActualStr(v);
              if (errMsg) setErrMsg(null);
            }}
            currency={currency}
            disabled={busy}
            autoFocus
            data-testid="reconcile-actual-input"
          />

          {deltaMinor != null && (
            <div className="ys-spatial-well flex items-center justify-between rounded-xl px-3.5 py-2.5 text-xs">
              <span className="text-muted-foreground">与当前账面差额</span>
              <span
                className={cn(
                  "num font-semibold",
                  deltaMinor === 0
                    ? "text-muted-foreground"
                    : deltaMinor > 0
                      ? "text-positive"
                      : "text-negative",
                )}
              >
                {money(deltaMinor, currency, { sign: true })}
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="校准方式">
            <button
              type="button"
              role="radio"
              aria-checked={mode === "snapshot_only"}
              onClick={() => setMode("snapshot_only")}
              className={cn(
                "flex cursor-pointer flex-col gap-0.5 rounded-xl border p-3 text-left transition-all",
                mode === "snapshot_only"
                  ? "border-primary bg-primary/8 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="text-xs font-semibold">仅更新余额锚点</span>
              <span className="text-[11px] text-muted-foreground">不新增收支流水，推荐</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === "adjustment_entry"}
              onClick={() => setMode("adjustment_entry")}
              className={cn(
                "flex cursor-pointer flex-col gap-0.5 rounded-xl border p-3 text-left transition-all",
                mode === "adjustment_entry"
                  ? "border-primary bg-primary/8 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="text-xs font-semibold">补记差额流水</span>
              <span className="text-[11px] text-muted-foreground">把差额记入一笔校准账目</span>
            </button>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${idPrefix}-note`} className="text-xs text-muted-foreground">
              说明（可选）
            </label>
            <Input
              id={`${idPrefix}-note`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="如 对照招行 App 核对余额"
            />
          </div>

          {errMsg && (
            <p className="text-xs font-medium text-destructive" role="alert">
              {errMsg}
            </p>
          )}
          {apiError && <DomainApiErrorAlert error={apiError} />}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy} data-testid="reconcile-submit-btn">
              {busy ? "校准中…" : "确认校准"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
