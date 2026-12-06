import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowRight, ArrowRightLeft, CreditCard, Landmark } from "lucide-react";
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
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
import {
  SpatialAmountInput,
  SpatialCollapsibleSection,
} from "@/components/yunshu/spatial";
import {
  generateDomainIdempotencyKey,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { parseDisplayAmountToMinor } from "./balance-service";
import { useWorkspace } from "@/lib/go";
import { cn } from "@/lib/utils";

export type TransferKind = "transfer" | "credit_card_repayment" | "loan_repayment";

export interface TransferDialogProps {
  open: boolean;
  initialFromAccountId?: string;
  initialToAccountId?: string;
  initialAmountMinor?: number | null;
  initialKind?: TransferKind;
  asOfDate?: string;
  onClose: () => void;
  onSuccess: (summary: string) => void;
}

const KIND_TABS: readonly { value: TransferKind; label: string; icon: typeof ArrowRightLeft }[] = [
  { value: "transfer", label: "账户互转", icon: ArrowRightLeft },
  { value: "credit_card_repayment", label: "信用卡还款", icon: CreditCard },
  { value: "loan_repayment", label: "偿还借贷", icon: Landmark },
];

/**
 * M2 成对转账与信用卡一键还款抽屉（对齐 spec/CONTRACT-V2.md §2.2 Transfers.CreateTransfer）
 * - 原子写入流出+流入双侧 `direction="transfer"` 流水，不虚增月度收支；
 * - 跨币种转账自动展开到账金额框；可选手续费支出。
 */
export function TransferDialog({
  open,
  initialFromAccountId = "",
  initialToAccountId = "",
  initialAmountMinor = null,
  initialKind = "transfer",
  asOfDate,
  onClose,
  onSuccess,
}: TransferDialogProps) {
  const idPrefix = useId();
  const { info, version } = useWorkspace();
  const { items: accounts } = useAccounts(info?.dataset, version);
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [kind, setKind] = useState<TransferKind>(initialKind);
  const [fromAccountId, setFromAccountId] = useState(initialFromAccountId);
  const [toAccountId, setToAccountId] = useState(initialToAccountId);
  const [amountStr, setAmountStr] = useState("");
  const [toAmountStr, setToAmountStr] = useState("");
  const [feeStr, setFeeStr] = useState("");
  const [businessDate, setBusinessDate] = useState("");
  const [note, setNote] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  const fromAcct = accounts.find((a) => a.account_id === fromAccountId);
  const toAcct = accounts.find((a) => a.account_id === toAccountId);
  const fromCurrency = (fromAcct?.currency || "CNY").toUpperCase();
  const toCurrency = (toAcct?.currency || fromCurrency).toUpperCase();
  const isCrossCurrency = Boolean(fromAcct && toAcct && fromCurrency !== toCurrency);

  useEffect(() => {
    if (!open) return;
    idempotencyKeyRef.current = generateDomainIdempotencyKey("account", "transfer");
    setKind(initialKind);
    setFromAccountId(initialFromAccountId);
    setToAccountId(initialToAccountId);
    setAmountStr(
      initialAmountMinor != null && initialAmountMinor > 0
        ? (initialAmountMinor / 100).toFixed(2)
        : "",
    );
    setToAmountStr("");
    setFeeStr("");
    setBusinessDate(asOfDate || new Date().toISOString().slice(0, 10));
    setNote("");
    setFormErr(null);
    setApiError(null);
    setBusy(false);
    busyRef.current = false;
  }, [open, initialFromAccountId, initialToAccountId, initialAmountMinor, initialKind, asOfDate]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;

    if (!fromAccountId || !toAccountId) {
      setFormErr("请先选择转出账户和转入账户");
      return;
    }
    if (fromAccountId === toAccountId) {
      setFormErr("转出账户和转入账户不能相同");
      return;
    }
    const parsedAmt = parseDisplayAmountToMinor(amountStr, fromCurrency, {
      allowZero: false,
      optional: false,
      fieldLabel: "转账金额",
    });
    if (!parsedAmt.ok || parsedAmt.minor == null || parsedAmt.minor <= 0) {
      setFormErr(parsedAmt.ok ? "请输入大于 0 的转账金额" : parsedAmt.error);
      return;
    }

    let toMinor: number | undefined;
    if (isCrossCurrency) {
      const parsedTo = parseDisplayAmountToMinor(toAmountStr, toCurrency, {
        allowZero: false,
        optional: false,
        fieldLabel: "实际到账金额",
      });
      if (!parsedTo.ok || parsedTo.minor == null || parsedTo.minor <= 0) {
        setFormErr(parsedTo.ok ? "跨币种转账需填写实际到账金额" : parsedTo.error);
        return;
      }
      toMinor = parsedTo.minor;
    }

    let feeMinor: number | undefined;
    if (feeStr.trim()) {
      const parsedFee = parseDisplayAmountToMinor(feeStr, fromCurrency, {
        allowZero: true,
        optional: true,
        fieldLabel: "手续费",
      });
      if (!parsedFee.ok) {
        setFormErr(parsedFee.error);
        return;
      }
      if (parsedFee.minor && parsedFee.minor > 0) feeMinor = parsedFee.minor;
    }

    setFormErr(null);
    setApiError(null);
    busyRef.current = true;
    setBusy(true);

    try {
      const mod = (await import("@/mygo")) as unknown as {
        Transfers?: {
          createTransfer: (req: Record<string, unknown>) => Promise<unknown>;
        };
      };
      if (!mod.Transfers?.createTransfer) {
        throw new Error("当前版本尚未连接 Transfers 服务，请等待 M2 后端绑定同步");
      }
      await mod.Transfers.createTransfer({
        idempotency_key: idempotencyKeyRef.current,
        from_account_id: fromAccountId,
        to_account_id: toAccountId,
        amount_minor: parsedAmt.minor,
        currency: fromCurrency,
        to_amount_minor: toMinor,
        to_currency: isCrossCurrency ? toCurrency : undefined,
        business_date: businessDate || new Date().toISOString().slice(0, 10),
        kind,
        fee_minor: feeMinor,
        note: note.trim() || undefined,
      });

      const actionLabel =
        kind === "credit_card_repayment"
          ? "信用卡还款"
          : kind === "loan_repayment"
            ? "借贷还款"
            : "账户转账";
      onSuccess(
        `已完成${actionLabel}：${fromAcct?.name ?? "转出账户"} → ${toAcct?.name ?? "转入账户"}`,
      );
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
      <DialogContent size="md" data-testid="transfer-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <ArrowRightLeft className="size-4 text-primary" aria-hidden="true" />
            账户转账与还款
          </DialogTitle>
          <DialogDescription className="text-xs">
            成对记录转出与转入流水，实时联动双方余额，不重复计入月度收支。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="ys-spatial-segment grid grid-cols-3" role="tablist" aria-label="转账类型">
            {KIND_TABS.map((t) => {
              const Icon = t.icon;
              const active = kind === t.value;
              return (
                <button
                  key={t.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active={active ? "true" : "false"}
                  onClick={() => setKind(t.value)}
                  className="ys-spatial-segment-btn cursor-pointer"
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          <SpatialAmountInput
            id={`${idPrefix}-amt`}
            label={kind === "credit_card_repayment" ? "本次还款金额" : "转出金额"}
            value={amountStr}
            onChange={(v) => {
              setAmountStr(v);
              if (formErr) setFormErr(null);
            }}
            currency={fromCurrency}
            disabled={busy}
            data-testid="transfer-amount-input"
          />

          {/* 直观转出 → 转入双卡流向 */}
          <div className="ys-spatial-well grid grid-cols-1 items-end gap-2.5 rounded-xl p-3 sm:grid-cols-[1fr_auto_1fr]">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {kind === "credit_card_repayment" ? "付款账户" : "转出账户"}
              </label>
              <AccountSelect
                value={fromAccountId}
                onValueChange={setFromAccountId}
                placeholder="选择转出账户"
                data-testid="transfer-from-account"
              />
            </div>

            <div className="flex h-10 items-center justify-center text-muted-foreground max-sm:hidden">
              <ArrowRight className="size-4" aria-hidden="true" />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {kind === "credit_card_repayment" ? "还款信用卡" : "转入账户"}
              </label>
              <AccountSelect
                value={toAccountId}
                onValueChange={setToAccountId}
                placeholder="选择转入账户"
                data-testid="transfer-to-account"
              />
            </div>
          </div>

          {isCrossCurrency && (
            <SpatialAmountInput
              id={`${idPrefix}-to-amt`}
              label={`实际到账金额（跨币种 ${fromCurrency} → ${toCurrency}）`}
              value={toAmountStr}
              onChange={setToAmountStr}
              currency={toCurrency}
              disabled={busy}
            />
          )}

          <SpatialCollapsibleSection
            title="日期、手续费与备注"
            summary={businessDate || "今天"}
          >
            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${idPrefix}-date`} className="text-xs text-muted-foreground">
                  业务日期
                </label>
                <Input
                  id={`${idPrefix}-date`}
                  type="date"
                  value={businessDate}
                  onChange={(e) => setBusinessDate(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${idPrefix}-fee`} className="text-xs text-muted-foreground">
                  手续费（可选，单独记支出）
                </label>
                <Input
                  id={`${idPrefix}-fee`}
                  type="text"
                  inputMode="decimal"
                  value={feeStr}
                  onChange={(e) => setFeeStr(e.target.value)}
                  placeholder="0.00"
                />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-note`} className="text-xs text-muted-foreground">
                备注
              </label>
              <Input
                id={`${idPrefix}-note`}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="如 11 月账单全额还清"
              />
            </div>
          </SpatialCollapsibleSection>

          {formErr && (
            <p className={cn("text-xs font-medium text-destructive")} role="alert">
              {formErr}
            </p>
          )}
          {apiError && <DomainApiErrorAlert error={apiError} />}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy} data-testid="transfer-submit-btn">
              {busy ? "提交中…" : "确认转账"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
