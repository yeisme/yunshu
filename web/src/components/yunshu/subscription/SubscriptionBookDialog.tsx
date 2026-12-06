import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, Repeat } from "lucide-react";
import { AccountSelect } from "@/components/yunshu/account";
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
import { parseDisplayAmountToMinor } from "@/components/yunshu/balance/balance-service";

export interface SubscriptionBookDialogProps {
  open: boolean;
  subscriptionId: string;
  subscriptionName: string;
  defaultPriceMinor: number | null;
  currency: string;
  defaultAccountId?: string;
  defaultCycleKey?: string;
  asOfDate?: string;
  onClose: () => void;
  onSuccess: (summary: string) => void;
}

/**
 * M2 订阅一键「记为已扣」闭环弹窗（对齐 spec/CONTRACT-V2.md §2.2 Subscriptions.BookCharge）
 * - 自动生成已确认 expense 流水、联动扣减所选账户余额、推进下次扣费日期，并以 (subscription_id, billing_cycle_key) 幂等防重复扣款。
 */
export function SubscriptionBookDialog({
  open,
  subscriptionId,
  subscriptionName,
  defaultPriceMinor,
  currency,
  defaultAccountId = "",
  defaultCycleKey,
  asOfDate,
  onClose,
  onSuccess,
}: SubscriptionBookDialogProps) {
  const idPrefix = useId();
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const today = asOfDate || new Date().toISOString().slice(0, 10);
  const [amountStr, setAmountStr] = useState("");
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [businessDate, setBusinessDate] = useState(today);
  const [cycleKey, setCycleKey] = useState(defaultCycleKey || today.slice(0, 7));
  const [note, setNote] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    idempotencyKeyRef.current = generateDomainIdempotencyKey("subscription", "book");
    setAmountStr(
      defaultPriceMinor != null && defaultPriceMinor > 0
        ? (defaultPriceMinor / 100).toFixed(2)
        : "",
    );
    setAccountId(defaultAccountId);
    setBusinessDate(today);
    setCycleKey(defaultCycleKey || today.slice(0, 7));
    setNote("");
    setFormErr(null);
    setApiError(null);
    setBusy(false);
    busyRef.current = false;
  }, [open, subscriptionId, defaultPriceMinor, defaultAccountId, defaultCycleKey, today]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;

    const parsed = parseDisplayAmountToMinor(amountStr, currency, {
      allowZero: false,
      optional: false,
      fieldLabel: "本次扣款金额",
    });
    if (!parsed.ok || parsed.minor == null || parsed.minor <= 0) {
      setFormErr(parsed.ok ? "请填写本次实际扣款金额" : parsed.error);
      return;
    }
    if (!accountId) {
      setFormErr("请选择实际扣款账户");
      return;
    }

    setFormErr(null);
    setApiError(null);
    busyRef.current = true;
    setBusy(true);

    try {
      const mod = (await import("@/mygo")) as unknown as {
        Subscriptions?: {
          bookCharge?: (req: Record<string, unknown>) => Promise<unknown>;
        };
      };
      if (!mod.Subscriptions?.bookCharge) {
        throw new Error("当前版本尚未连接 Subscriptions.BookCharge 服务，请等待 M2 后端绑定同步");
      }
      await mod.Subscriptions.bookCharge({
        idempotency_key: idempotencyKeyRef.current,
        subscription_id: subscriptionId,
        billing_cycle_key: cycleKey.trim() || businessDate.slice(0, 7),
        account_id: accountId,
        amount_minor: parsed.minor,
        business_date: businessDate || today,
        note: note.trim() || undefined,
      });
      onSuccess(`已将「${subscriptionName}」(${cycleKey}) 记为已扣并同步扣减账户余额`);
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
      <DialogContent size="sm" data-testid="subscription-book-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Repeat className="size-4 text-primary" aria-hidden="true" />
            记为已扣 · {subscriptionName}
          </DialogTitle>
          <DialogDescription className="text-xs">
            自动生成一笔已确认支出流水、联动更新账户余额，并顺延下次扣费日期。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <SpatialAmountInput
            id={`${idPrefix}-amt`}
            label="本次扣款金额"
            value={amountStr}
            onChange={(v) => {
              setAmountStr(v);
              if (formErr) setFormErr(null);
            }}
            currency={currency}
            disabled={busy}
            data-testid="sub-book-amount-input"
          />

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">扣款账户</label>
            <AccountSelect
              value={accountId}
              onValueChange={setAccountId}
              placeholder="选择扣款账户"
              data-testid="sub-book-account"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-date`} className="text-xs text-muted-foreground">
                扣款日期
              </label>
              <Input
                id={`${idPrefix}-date`}
                type="date"
                value={businessDate}
                onChange={(e) => {
                  setBusinessDate(e.target.value);
                  if (e.target.value.length >= 7) setCycleKey(e.target.value.slice(0, 7));
                }}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-cycle`} className="text-xs text-muted-foreground">
                账期标识（防重）
              </label>
              <Input
                id={`${idPrefix}-cycle`}
                value={cycleKey}
                onChange={(e) => setCycleKey(e.target.value)}
                placeholder="2026-12"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${idPrefix}-note`} className="text-xs text-muted-foreground">
              备注（可选）
            </label>
            <Input
              id={`${idPrefix}-note`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="如 App Store 自动续费"
            />
          </div>

          {formErr && (
            <p className="text-xs font-medium text-destructive" role="alert">
              {formErr}
            </p>
          )}
          {apiError && <DomainApiErrorAlert error={apiError} />}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy} data-testid="sub-book-submit-btn">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              {busy ? "记账中…" : "确认记为已扣"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
