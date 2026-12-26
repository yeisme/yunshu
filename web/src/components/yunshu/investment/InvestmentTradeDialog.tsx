import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, Coins, ArrowDownLeft } from "@/lib/ink-icons";
import { Investments } from "@/mygo";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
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

export type InvestmentTradeKind = "buy" | "sell" | "dividend";

export interface InvestmentTradeDialogProps {
  open: boolean;
  instrumentId: string;
  instrumentName: string;
  symbol: string;
  currency: string;
  asOfDate?: string;
  onClose: () => void;
  onSuccess: (summary: string) => void;
}

/**
 * M3 投资交易录入弹窗（买入 / 卖出 / 分红，对齐 spec/CONTRACT-V2.md §3.3 Investments.RecordTrade）
 * - 份额用精确十进制字符串提交，金额与手续费均用整型 minor units。
 */
export function InvestmentTradeDialog({
  open,
  instrumentId,
  instrumentName,
  symbol,
  currency,
  asOfDate,
  onClose,
  onSuccess,
}: InvestmentTradeDialogProps) {
  const idPrefix = useId();
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [tradeType, setTradeType] = useState<InvestmentTradeKind>("buy");
  const [tradeDate, setTradeDate] = useState(asOfDate || new Date().toISOString().slice(0, 10));
  const [quantityStr, setQuantityStr] = useState("");
  const [amountStr, setAmountStr] = useState("");
  const [feeStr, setFeeStr] = useState("");
  const [note, setNote] = useState("");
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    idempotencyKeyRef.current = generateDomainIdempotencyKey("account", "invest_trade");
    setTradeType("buy");
    setTradeDate(asOfDate || new Date().toISOString().slice(0, 10));
    setQuantityStr("");
    setAmountStr("");
    setFeeStr("");
    setNote("");
    setErrMsg(null);
    setApiError(null);
    setBusy(false);
    busyRef.current = false;
  }, [open, instrumentId, asOfDate]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;

    const parsedAmt = parseDisplayAmountToMinor(amountStr, currency, {
      allowZero: false,
      optional: false,
      fieldLabel: "成交金额",
    });
    if (!parsedAmt.ok || parsedAmt.minor == null || parsedAmt.minor <= 0) {
      setErrMsg(parsedAmt.ok ? "请输入大于 0 的成交金额" : parsedAmt.error);
      return;
    }

    const qtyClean = quantityStr.trim() || (tradeType === "dividend" ? "0" : "");
    if (tradeType !== "dividend" && (!/^\d+(?:\.\d{1,8})?$/.test(qtyClean) || Number(qtyClean) <= 0)) {
      setErrMsg("请输入大于 0 的份额/股数（最多 8 位小数）");
      return;
    }

    let feeMinor = 0;
    if (feeStr.trim()) {
      const parsedFee = parseDisplayAmountToMinor(feeStr, currency, {
        allowZero: true,
        optional: true,
        fieldLabel: "手续费",
      });
      if (!parsedFee.ok) {
        setErrMsg(parsedFee.error);
        return;
      }
      feeMinor = parsedFee.minor ?? 0;
    }

    setErrMsg(null);
    setApiError(null);
    busyRef.current = true;
    setBusy(true);

    try {
      const qtyNum = Number(qtyClean);
      const unitPriceMinor =
        tradeType !== "dividend" && Number.isFinite(qtyNum) && qtyNum > 0
          ? Math.round(parsedAmt.minor / qtyNum)
          : null;
      await Investments.recordTrade({
        idempotency_key: idempotencyKeyRef.current,
        instrument_id: instrumentId,
        trade_type: tradeType,
        trade_date: tradeDate,
        quantity_decimal: qtyClean || "0",
        unit_price_minor: unitPriceMinor,
        amount_minor: parsedAmt.minor,
        fee_minor: feeMinor,
        currency,
        note: note.trim(),
      });
      const label = tradeType === "buy" ? "买入" : tradeType === "sell" ? "卖出" : "分红";
      onSuccess(`已记录「${instrumentName}」${label}`);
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
      <DialogContent size="sm" data-testid="investment-trade-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Coins className="size-4 text-primary" aria-hidden="true" />
            记一笔交易 · {instrumentName}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs">{symbol}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="ys-spatial-segment grid grid-cols-3" role="tablist" aria-label="交易方向">
            {[
              { value: "buy" as const, label: "买入", icon: ArrowDownLeft },
              { value: "sell" as const, label: "卖出", icon: ArrowUpRight },
              { value: "dividend" as const, label: "分红", icon: Coins },
            ].map((t) => {
              const Icon = t.icon;
              const active = tradeType === t.value;
              return (
                <button
                  key={t.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active={active ? "true" : "false"}
                  onClick={() => setTradeType(t.value)}
                  className="ys-spatial-segment-btn cursor-pointer"
                >
                  <Icon className="size-3.5" aria-hidden="true" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <SpatialAmountInput
            id={`${idPrefix}-amt`}
            label={tradeType === "dividend" ? "分红到账金额" : "成交总金额"}
            value={amountStr}
            onChange={setAmountStr}
            currency={currency}
            disabled={busy}
          />

          <div className="grid grid-cols-2 gap-2.5">
            {tradeType !== "dividend" && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${idPrefix}-qty`} className="text-xs text-muted-foreground">
                  成交股数 / 份额
                </label>
                <Input
                  id={`${idPrefix}-qty`}
                  type="text"
                  inputMode="decimal"
                  value={quantityStr}
                  onChange={(e) => setQuantityStr(e.target.value)}
                  placeholder="如 1000"
                />
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-date`} className="text-xs text-muted-foreground">
                交易日期
              </label>
              <DatePicker
                id={`${idPrefix}-date`}
                value={tradeDate}
                disabled={busy}
                placeholder="选择交易日期"
                aria-label="交易日期"
                data-testid="investment-trade-date-input"
                className="w-full"
                onValueChange={setTradeDate}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-fee`} className="text-xs text-muted-foreground">
                佣金 / 印花税（可选）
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
              备注（可选）
            </label>
            <Input
              id={`${idPrefix}-note`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="如 定投加仓 / 季度分红"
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
            <Button type="submit" disabled={busy}>
              {busy ? "保存中…" : "确认记录"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
