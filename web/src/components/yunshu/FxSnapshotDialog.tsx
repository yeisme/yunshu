import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ArrowRightLeft, Lock, ShieldCheck } from "lucide-react";
import { FX, type FXSnapshotWriteResult } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import {
  formatRate,
  formatStaleWindow,
  isValidFxCurrency,
  parseDecimalRate,
  SUPPORTED_FX_CURRENCIES,
} from "@/lib/fx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { parseDomainApiError, type ParsedDomainError } from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";

export interface FxSnapshotDialogProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (result: FXSnapshotWriteResult, summaryText: string) => void;
  initialBaseCurrency?: string;
  initialQuoteCurrency?: string;
}

interface FieldErrors {
  currencies?: string;
  rate?: string;
  rateRef?: string;
  staleAfterSeconds?: string;
}

const STALE_PRESETS = [
  { seconds: 3600, label: "1 小时" },
  { seconds: 86400, label: "24 小时" },
  { seconds: 604800, label: "7 天" },
  { seconds: 2592000, label: "30 天" },
] as const;

function generateFxIdempotencyKey(): string {
  const ts = Date.now().toString(36);
  let rand = "";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint8Array(8);
    crypto.getRandomValues(buf);
    rand = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  } else {
    rand = Math.random().toString(16).slice(2, 18).padEnd(16, "0");
  }
  return `ui_fx_record_${ts}_${rand}`;
}

function parsePositiveIntSeconds(raw: string): { ok: true; seconds: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请填写有效时长（秒），默认 86400" };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: "有效时长必须为正整数（单位：秒）" };
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n <= 0) {
    return { ok: false, error: "有效时长必须大于 0 秒" };
  }
  return { ok: true, seconds: n };
}

/**
 * 录入不可变汇率快照弹窗：
 * - 使用纯字符串 + BigInt 解析汇率，不经由浮点运算
 * - 演示数据模式下明确阻断写入并提示切换至真实账本
 * - 携带固定 idempotency_key 防止重复提交
 */
export function FxSnapshotDialog({
  open,
  onClose,
  onSuccess,
  initialBaseCurrency = "USD",
  initialQuoteCurrency = "CNY",
}: FxSnapshotDialogProps) {
  const { info } = useWorkspace();
  const isDemo = info?.dataset === "demo";
  const idPrefix = useId();
  const rateInputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [baseCurrency, setBaseCurrency] = useState("USD");
  const [quoteCurrency, setQuoteCurrency] = useState("CNY");
  const [rateText, setRateText] = useState("");
  const [rateRef, setRateRef] = useState("");
  const [staleSecondsText, setStaleSecondsText] = useState("86400");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateFxIdempotencyKey();
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const safeBase = isValidFxCurrency(initialBaseCurrency) ? initialBaseCurrency : "USD";
      const safeQuote =
        isValidFxCurrency(initialQuoteCurrency) && initialQuoteCurrency !== safeBase
          ? initialQuoteCurrency
          : safeBase === "CNY"
            ? "USD"
            : "CNY";
      setBaseCurrency(safeBase);
      setQuoteCurrency(safeQuote);
      setRateText("");
      setRateRef("");
      setStaleSecondsText("86400");
      setFieldErrors({});
      setApiError(null);
      setBusy(false);
      busyRef.current = false;
      idempotencyKeyRef.current = generateFxIdempotencyKey();
      requestAnimationFrame(() => {
        rateInputRef.current?.focus();
      });
    } else if (!open && wasOpenRef.current) {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener.isConnected) {
        requestAnimationFrame(() => opener.focus({ preventScroll: true }));
      }
    }
    wasOpenRef.current = open;
  }, [open, initialBaseCurrency, initialQuoteCurrency]);

  const parsedRatePreview = useMemo(() => parseDecimalRate(rateText), [rateText]);
  const parsedStalePreview = useMemo(() => parsePositiveIntSeconds(staleSecondsText), [staleSecondsText]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current || busy || isDemo) return;

    const nextErrors: FieldErrors = {};
    if (!isValidFxCurrency(baseCurrency) || !isValidFxCurrency(quoteCurrency)) {
      nextErrors.currencies = "请选择有效的 ISO 4217 币种代码";
    } else if (baseCurrency === quoteCurrency) {
      nextErrors.currencies = "源币种与目标币种不能相同";
    }

    const parsedRate = parseDecimalRate(rateText);
    if (!parsedRate.ok) {
      nextErrors.rate = parsedRate.error;
    }

    const trimmedRef = rateRef.trim();
    if (!trimmedRef) {
      nextErrors.rateRef = "请填写汇率来源说明（例如：中国银行现汇卖出价）";
    }

    const parsedStale = parsePositiveIntSeconds(staleSecondsText);
    if (!parsedStale.ok) {
      nextErrors.staleAfterSeconds = parsedStale.error;
    }

    setFieldErrors(nextErrors);
    setApiError(null);
    if (Object.keys(nextErrors).length > 0 || !parsedRate.ok || !parsedStale.ok) {
      return;
    }

    setBusy(true);
    busyRef.current = true;
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateFxIdempotencyKey();
    }

    try {
      const result = await FX.recordSnapshot({
        idempotency_key: idempotencyKeyRef.current,
        base_currency: baseCurrency,
        quote_currency: quoteCurrency,
        rate_num: parsedRate.rateNum,
        rate_den: parsedRate.rateDen,
        rate_ref: trimmedRef,
        rate_timestamp: new Date().toISOString(),
        stale_after_seconds: parsedStale.seconds,
      });
      const rateSummary = formatRate(
        result.snapshot.base_currency,
        result.snapshot.quote_currency,
        result.snapshot.rate_num,
        result.snapshot.rate_den,
      );
      onSuccess(result, `已确认汇率快照：${rateSummary}（${result.snapshot.rate_ref}）`);
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const baseId = `${idPrefix}-base`;
  const quoteId = `${idPrefix}-quote`;
  const rateId = `${idPrefix}-rate`;
  const rateErrId = `${idPrefix}-rate-err`;
  const refId = `${idPrefix}-ref`;
  const refErrId = `${idPrefix}-ref-err`;
  const staleId = `${idPrefix}-stale`;
  const staleErrId = `${idPrefix}-stale-err`;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent
        size="md"
        preventOutsideClose={busy}
        data-testid="fx-snapshot-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <ArrowRightLeft className="size-4 text-muted-foreground" aria-hidden="true" />
            录入汇率快照
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            快照一经确认即为不可变审计记录，用于多币种折算展示；原账目币种与原始金额始终保持不变。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4" noValidate>
          {isDemo && (
            <div
              role="status"
              data-testid="fx-dialog-demo-guard"
              className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs text-warning"
            >
              <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="leading-relaxed">
                当前为演示数据模式（只读），不可录入正式汇率快照；请切换到真实账本后再执行写入。
              </span>
            </div>
          )}

          {!isDemo && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-border bg-muted/35 p-2.5 text-xs text-muted-foreground"
            >
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-foreground" aria-hidden="true" />
              <span className="leading-relaxed">
                确认提交后会写入审计链，并按精确有理数分子/分母存储，避免浮点误差。
              </span>
            </div>
          )}

          <DomainApiErrorAlert error={apiError} testId="fx-dialog-api-error" />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={baseId} className="text-xs font-medium text-foreground">
                源币种（1 单位）
              </label>
              <Select
                value={baseCurrency}
                onValueChange={(val) => {
                  setBaseCurrency(val);
                  setFieldErrors((prev) => ({ ...prev, currencies: undefined }));
                  resetIdempotency();
                }}
              >
                <SelectTrigger id={baseId} className="w-full" data-testid="fx-base-select">
                  <SelectValue placeholder="选择源币种" />
                </SelectTrigger>
                <SelectContent>
                  {SUPPORTED_FX_CURRENCIES.map((c) => (
                    <SelectItem key={c.code} value={c.code}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={quoteId} className="text-xs font-medium text-foreground">
                目标折算币种
              </label>
              <Select
                value={quoteCurrency}
                onValueChange={(val) => {
                  setQuoteCurrency(val);
                  setFieldErrors((prev) => ({ ...prev, currencies: undefined }));
                  resetIdempotency();
                }}
              >
                <SelectTrigger id={quoteId} className="w-full" data-testid="fx-quote-select">
                  <SelectValue placeholder="选择目标币种" />
                </SelectTrigger>
                <SelectContent>
                  {SUPPORTED_FX_CURRENCIES.map((c) => (
                    <SelectItem key={c.code} value={c.code}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {fieldErrors.currencies && (
            <p role="alert" className="-mt-2 text-xs text-negative">
              {fieldErrors.currencies}
            </p>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor={rateId} className="text-xs font-medium text-foreground">
              汇率（1 {baseCurrency} 可兑换多少 {quoteCurrency}）
            </label>
            <Input
              ref={rateInputRef}
              id={rateId}
              data-testid="fx-rate-input"
              type="text"
              inputMode="decimal"
              placeholder="例如 7.25"
              value={rateText}
              aria-invalid={Boolean(fieldErrors.rate)}
              aria-describedby={fieldErrors.rate ? rateErrId : undefined}
              onChange={(e) => {
                setRateText(e.target.value);
                setFieldErrors((prev) => ({ ...prev, rate: undefined }));
                resetIdempotency();
              }}
            />
            {fieldErrors.rate ? (
              <p id={rateErrId} role="alert" className="text-xs text-negative">
                {fieldErrors.rate}
              </p>
            ) : (
              <p className="num text-xs text-muted-foreground" data-testid="fx-rate-preview">
                {parsedRatePreview.ok
                  ? `预览：${formatRate(baseCurrency, quoteCurrency, parsedRatePreview.rateNum, parsedRatePreview.rateDen)}（精确有理数 ${parsedRatePreview.rateNum}/${parsedRatePreview.rateDen}）`
                  : `请输入十进制正数，例如 7.25（将自动转为整数分子/分母）`}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={refId} className="text-xs font-medium text-foreground">
              汇率来源说明
            </label>
            <Input
              id={refId}
              data-testid="fx-ref-input"
              type="text"
              placeholder="例如：中国银行现汇卖出价 / 信用卡入账汇率"
              value={rateRef}
              aria-invalid={Boolean(fieldErrors.rateRef)}
              aria-describedby={fieldErrors.rateRef ? refErrId : undefined}
              onChange={(e) => {
                setRateRef(e.target.value);
                setFieldErrors((prev) => ({ ...prev, rateRef: undefined }));
                resetIdempotency();
              }}
            />
            {fieldErrors.rateRef && (
              <p id={refErrId} role="alert" className="text-xs text-negative">
                {fieldErrors.rateRef}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={staleId} className="text-xs font-medium text-foreground">
                有效期（秒）
              </label>
              <div className="flex flex-wrap items-center gap-1">
                {STALE_PRESETS.map((preset) => (
                  <button
                    key={preset.seconds}
                    type="button"
                    onClick={() => {
                      setStaleSecondsText(String(preset.seconds));
                      setFieldErrors((prev) => ({ ...prev, staleAfterSeconds: undefined }));
                      resetIdempotency();
                    }}
                    className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <Input
              id={staleId}
              data-testid="fx-stale-input"
              type="text"
              inputMode="numeric"
              value={staleSecondsText}
              aria-invalid={Boolean(fieldErrors.staleAfterSeconds)}
              aria-describedby={fieldErrors.staleAfterSeconds ? staleErrId : undefined}
              onChange={(e) => {
                setStaleSecondsText(e.target.value);
                setFieldErrors((prev) => ({ ...prev, staleAfterSeconds: undefined }));
                resetIdempotency();
              }}
            />
            {fieldErrors.staleAfterSeconds ? (
              <p id={staleErrId} role="alert" className="text-xs text-negative">
                {fieldErrors.staleAfterSeconds}
              </p>
            ) : (
              <p className="num text-xs text-muted-foreground">
                {parsedStalePreview.ok
                  ? `当前设置为 ${formatStaleWindow(parsedStalePreview.seconds)}（${parsedStalePreview.seconds} 秒）后标记为过期`
                  : "默认 86400 秒（24 小时）"}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={busy || isDemo}
              data-testid="fx-snapshot-submit-btn"
            >
              {busy ? "正在保存…" : "确认并保存快照"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
