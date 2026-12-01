import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AlertCircle,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  Lock,
  ShieldCheck,
} from "lucide-react";
import {
  FX,
  type EntryRow,
  type EntrySettlementWriteRequest,
  type EntrySettlementWriteResult,
  type FXDateRateResult,
} from "@/mygo";
import { useWorkspace } from "@/lib/go";
import {
  computeEffectiveRateLabel,
  convertMinorBigInt,
  formatCurrencyAmount,
  formatCurrencyTyping,
  formatRate,
  hasCnySettlement,
  parseDecimalRate,
  parseMinorAmount,
} from "@/lib/fx";
import { cn } from "@/lib/utils";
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
  formatMinorForInput,
  generateIdempotencyKey,
  isValidYmd,
  parseEntryApiError,
  recordEntrySettlement,
  type ParsedEntryError,
} from "./entry-service";

export interface EntrySettlementDialogProps {
  open: boolean;
  entry: EntryRow | null;
  allRows: EntryRow[];
  onClose: () => void;
  onSettled: (result: EntrySettlementWriteResult, summaryText: string) => void;
}

type SettlementModeTab = "actual_billed" | "fx_snapshot";

interface FieldErrors {
  cnyAmount?: string;
  settlementDate?: string;
  rate?: string;
  rateRef?: string;
}

/**
 * 补录 / 更新单笔外币账目的人民币结算弹窗：
 * - 支持「填实付人民币（银行入账实付）」与「按当天汇率算（查询或补录当日 FX 快照）」
 * - 纯 BigInt 金额与汇率换算，零浮点误差
 * - 演示数据模式明确只读提示并阻断写入
 */
export function EntrySettlementDialog({
  open,
  entry,
  allRows,
  onClose,
  onSettled,
}: EntrySettlementDialogProps) {
  const { info } = useWorkspace();
  const isDemo = info?.dataset === "demo";
  const idPrefix = useId();
  const cnyInputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [modeTab, setModeTab] = useState<SettlementModeTab>("actual_billed");
  const [cnyInput, setCnyInput] = useState("");
  const [settlementDate, setSettlementDate] = useState("");
  const [rateNote, setRateNote] = useState("");
  const [rateInput, setRateInput] = useState("");
  const [rateRefInput, setRateRefInput] = useState("");
  const [dateRateResult, setDateRateResult] = useState<FXDateRateResult | null>(null);
  const [dateRateLoading, setDateRateLoading] = useState(false);
  const [dateRateError, setDateRateError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedEntryError | null>(null);
  const [busy, setBusy] = useState(false);

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateIdempotencyKey("settle");
  };

  useEffect(() => {
    if (open && entry && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      idempotencyKeyRef.current = generateIdempotencyKey("settle");
      const initialMode: SettlementModeTab =
        entry.settlement_mode === "fx_snapshot" ? "fx_snapshot" : "actual_billed";
      setModeTab(initialMode);
      setCnyInput(
        hasCnySettlement(entry) && entry.settlement_amount_minor != null
          ? formatMinorForInput(entry.settlement_amount_minor, "CNY")
          : "",
      );
      setSettlementDate(entry.settlement_date || entry.business_date || "");
      setRateNote(entry.settlement_mode === "actual_billed" ? (entry.settlement_rate_ref ?? "") : "");
      setRateInput("");
      setRateRefInput("");
      setDateRateResult(null);
      setDateRateError(null);
      setFieldErrors({});
      setApiError(null);
      setBusy(false);
      requestAnimationFrame(() => {
        cnyInputRef.current?.focus();
      });
    } else if (!open && wasOpenRef.current) {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener.isConnected) {
        requestAnimationFrame(() => opener.focus({ preventScroll: true }));
      }
    }
    wasOpenRef.current = open;
  }, [open, entry]);

  const entryCurrency = (entry?.currency || "USD").toUpperCase();
  const entryDate = entry?.business_date || "";

  useEffect(() => {
    if (!open || !entry || modeTab !== "fx_snapshot" || entryCurrency === "CNY" || !isValidYmd(entryDate)) {
      setDateRateLoading(false);
      return;
    }
    let alive = true;
    setDateRateLoading(true);
    setDateRateError(null);
    FX.lookupDateRate(entryCurrency, "CNY", entryDate).then(
      (res) => {
        if (!alive) return;
        setDateRateResult(res);
        setDateRateLoading(false);
      },
      (err: unknown) => {
        if (!alive) return;
        setDateRateResult(null);
        setDateRateError(parseEntryApiError(err).message);
        setDateRateLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [open, entry, modeTab, entryCurrency, entryDate]);

  const parsedCny = useMemo(() => parseMinorAmount(cnyInput, "CNY"), [cnyInput]);
  const parsedRate = useMemo(() => parseDecimalRate(rateInput), [rateInput]);

  const impliedRateLabel = useMemo(() => {
    if (!entry || !parsedCny.ok || entryCurrency === "CNY") return null;
    const label = computeEffectiveRateLabel(entry.amount_minor, entryCurrency, parsedCny.minor, "CNY", 4);
    return label === "—" ? null : label;
  }, [entry, entryCurrency, parsedCny]);

  const hasFreshSnapshot = Boolean(
    dateRateResult?.found && !dateRateResult.stale && dateRateResult.snapshot,
  );

  const fxPreviewMinor = useMemo(() => {
    if (!entry || entryCurrency === "CNY") return null;
    if (hasFreshSnapshot && dateRateResult?.snapshot) {
      return convertMinorBigInt(
        entry.amount_minor,
        entryCurrency,
        "CNY",
        dateRateResult.snapshot.rate_num,
        dateRateResult.snapshot.rate_den,
      );
    }
    if (parsedRate.ok) {
      return convertMinorBigInt(
        entry.amount_minor,
        entryCurrency,
        "CNY",
        parsedRate.rateNum,
        parsedRate.rateDen,
      );
    }
    return null;
  }, [entry, entryCurrency, hasFreshSnapshot, dateRateResult, parsedRate]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!entry || busy || isDemo) return;

    const nextErrors: FieldErrors = {};
    if (modeTab === "actual_billed") {
      const cnyCheck = parseMinorAmount(cnyInput, "CNY");
      if (!cnyCheck.ok) {
        nextErrors.cnyAmount = cnyCheck.error;
      }
      const trimmedDate = settlementDate.trim();
      if (trimmedDate && !isValidYmd(trimmedDate)) {
        nextErrors.settlementDate = "结算日期格式须为 YYYY-MM-DD";
      }
    } else if (!hasFreshSnapshot) {
      const rateCheck = parseDecimalRate(rateInput);
      if (!rateCheck.ok) {
        nextErrors.rate = rateCheck.error;
      }
      if (!rateRefInput.trim()) {
        nextErrors.rateRef = "请填写汇率来源说明（例如：中国银行现汇卖出价）";
      }
    }

    setFieldErrors(nextErrors);
    setApiError(null);
    if (Object.keys(nextErrors).length > 0) return;

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateIdempotencyKey("settle");
    }

    let req: EntrySettlementWriteRequest;
    if (modeTab === "actual_billed") {
      if (!parsedCny.ok) return;
      req = {
        idempotency_key: idempotencyKeyRef.current,
        settlement_mode: "actual_billed",
        settlement_currency: "CNY",
        settlement_amount_minor: parsedCny.minor,
        settlement_date: settlementDate.trim() || entry.business_date,
        rate_ref: rateNote.trim() || "银行入账实付",
        reason: "账目详情补充或更新实付人民币结算",
      };
    } else if (hasFreshSnapshot && dateRateResult?.snapshot) {
      req = {
        idempotency_key: idempotencyKeyRef.current,
        settlement_mode: "fx_snapshot",
        settlement_currency: "CNY",
        fx_snapshot_id: dateRateResult.snapshot.snapshot_id,
        settlement_date: entry.business_date,
        business_date: entry.business_date,
        reason: "账目详情按当日汇率快照结算",
      };
    } else {
      if (!parsedRate.ok) return;
      req = {
        idempotency_key: idempotencyKeyRef.current,
        settlement_mode: "fx_snapshot",
        settlement_currency: "CNY",
        settlement_date: entry.business_date,
        business_date: entry.business_date,
        rate_num: parsedRate.rateNum,
        rate_den: parsedRate.rateDen,
        rate_ref: rateRefInput.trim(),
        rate_timestamp: `${entry.business_date}T12:00:00+08:00`,
        stale_after_seconds: 86400,
        reason: "账目详情补录当日汇率并结算",
      };
    }

    setBusy(true);
    try {
      const res = await recordEntrySettlement(entry.entry_id, req, {
        dataset: info?.dataset,
        currentRow: entry,
        allRows,
      });
      const settledLabel = formatCurrencyAmount(res.settlement.settlement_amount_minor, "CNY");
      const origLabel = formatCurrencyAmount(entry.amount_minor, entry.currency, { symbol: true });
      const label = entry.merchant_name ?? "未知商户";
      const summary = `已为「${label}」（${origLabel}）锁定人民币结算 ${settledLabel}`;
      onSettled(res, summary);
      onClose();
    } catch (err) {
      setApiError(parseEntryApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const cnyId = `${idPrefix}-cny`;
  const cnyErrId = `${idPrefix}-cny-err`;
  const dateId = `${idPrefix}-date`;
  const dateErrId = `${idPrefix}-date-err`;
  const noteId = `${idPrefix}-note`;
  const rateId = `${idPrefix}-rate`;
  const rateErrId = `${idPrefix}-rate-err`;
  const rateRefId = `${idPrefix}-rate-ref`;
  const rateRefErrId = `${idPrefix}-rate-ref-err`;
  const alreadySettled = hasCnySettlement(entry);

  return (
    <Dialog open={open && entry != null} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy}
        data-testid="entry-settlement-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <ArrowRightLeft className="size-4 text-muted-foreground" aria-hidden="true" />
            {alreadySettled ? "更新人民币结算" : "补录人民币结算"}
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            原始外币金额保持不变；结算记录不可变追加，更新时会自动替代旧结算并保留审计轨迹。
          </DialogDescription>
        </DialogHeader>

        {entry && (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3.5" noValidate>
            {isDemo && (
              <div
                role="status"
                data-testid="entry-settlement-demo-guard"
                className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs text-warning"
              >
                <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="leading-relaxed">
                  当前为演示数据模式（只读），不可保存正式人民币结算；请切换到真实账本后再执行写入。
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
                  推荐填写银行/卡账单实际入账的人民币金额；若暂未出账，也可按发生日汇率快照折算锁定。
                </span>
              </div>
            )}

            {apiError && (
              <div
                role="alert"
                data-testid="entry-settlement-api-error"
                className="flex items-start gap-2 rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="leading-relaxed">{apiError.message}</span>
              </div>
            )}

            {/* 原币账目只读核对卡 */}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-border bg-muted/25 p-3 text-xs">
              <dt className="text-muted-foreground">商户</dt>
              <dd className="truncate text-right font-medium text-foreground">
                {entry.merchant_name ?? "未知商户"}
              </dd>
              <dt className="text-muted-foreground">原币金额</dt>
              <dd className="num text-right font-semibold text-foreground">
                {formatCurrencyAmount(entry.amount_minor, entry.currency, { symbol: true })} ({entryCurrency})
              </dd>
              <dt className="text-muted-foreground">发生日期</dt>
              <dd className="num text-right text-muted-foreground">{entry.business_date}</dd>
              {alreadySettled && (
                <>
                  <dt className="text-muted-foreground">当前已结算</dt>
                  <dd className="num text-right font-medium text-foreground">
                    {formatCurrencyAmount(entry.settlement_amount_minor, "CNY")}
                  </dd>
                </>
              )}
            </dl>

            {/* 结算模式切换 */}
            <div
              role="radiogroup"
              aria-label="结算方式"
              className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/40 p-1"
            >
              {(
                [
                  { value: "actual_billed" as const, label: "填实付人民币" },
                  { value: "fx_snapshot" as const, label: "按当天汇率算" },
                ] as const
              ).map((tab) => {
                const active = modeTab === tab.value;
                return (
                  <button
                    key={tab.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={busy}
                    data-testid={`settlement-dialog-mode-${tab.value}`}
                    onClick={() => {
                      setModeTab(tab.value);
                      resetIdempotency();
                      setFieldErrors({});
                      setApiError(null);
                    }}
                    className={cn(
                      "flex h-8 items-center justify-center rounded-md px-2 text-xs transition-colors max-md:h-10",
                      active
                        ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-border"
                        : "text-muted-foreground hover:bg-background/50 hover:text-foreground",
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {modeTab === "actual_billed" ? (
              <div className="flex flex-col gap-3" data-testid="settlement-dialog-actual-panel">
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <label htmlFor={cnyId} className="text-xs font-medium text-foreground">
                      实付人民币（元）<span className="text-negative" aria-hidden="true"> *</span>
                    </label>
                    <span className="num text-[11px] text-muted-foreground" data-testid="settlement-dialog-implied-rate">
                      {impliedRateLabel
                        ? `隐含汇率：1 ${entryCurrency} ≈ ${impliedRateLabel} CNY`
                        : "填写后自动反推有效汇率"}
                    </span>
                  </div>
                  <div className="relative">
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-medium text-muted-foreground"
                    >
                      ¥
                    </span>
                    <Input
                      ref={cnyInputRef}
                      id={cnyId}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="例如：718.24"
                      value={cnyInput}
                      disabled={busy}
                      aria-invalid={Boolean(fieldErrors.cnyAmount)}
                      aria-describedby={fieldErrors.cnyAmount ? cnyErrId : undefined}
                      data-testid="settlement-dialog-cny-input"
                      className={cn(
                        "num h-10 pl-7 text-right text-base font-semibold max-md:h-11",
                        fieldErrors.cnyAmount && "border-negative",
                      )}
                      onChange={(e) => {
                        setCnyInput(formatCurrencyTyping(e.target.value, "CNY"));
                        resetIdempotency();
                        if (fieldErrors.cnyAmount) {
                          setFieldErrors((prev) => ({ ...prev, cnyAmount: undefined }));
                        }
                      }}
                      onBlur={() => {
                        const check = parseMinorAmount(cnyInput, "CNY");
                        if (check.ok) {
                          setCnyInput(formatMinorForInput(check.minor, "CNY"));
                        }
                      }}
                    />
                  </div>
                  {fieldErrors.cnyAmount && (
                    <p id={cnyErrId} role="alert" className="text-xs text-negative">
                      {fieldErrors.cnyAmount}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor={dateId} className="text-xs font-medium text-foreground">
                      结算 / 入账日期
                    </label>
                    <Input
                      id={dateId}
                      type="date"
                      value={settlementDate}
                      disabled={busy}
                      aria-invalid={Boolean(fieldErrors.settlementDate)}
                      aria-describedby={fieldErrors.settlementDate ? dateErrId : undefined}
                      data-testid="settlement-dialog-date-input"
                      className={cn("num h-9 text-xs max-md:h-11", fieldErrors.settlementDate && "border-negative")}
                      onChange={(e) => {
                        setSettlementDate(e.target.value);
                        resetIdempotency();
                        if (fieldErrors.settlementDate) {
                          setFieldErrors((prev) => ({ ...prev, settlementDate: undefined }));
                        }
                      }}
                    />
                    {fieldErrors.settlementDate && (
                      <p id={dateErrId} role="alert" className="text-xs text-negative">
                        {fieldErrors.settlementDate}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={noteId} className="text-xs font-medium text-foreground">
                      来源说明（可选）
                    </label>
                    <Input
                      id={noteId}
                      type="text"
                      placeholder="银行入账实付"
                      value={rateNote}
                      disabled={busy}
                      data-testid="settlement-dialog-note-input"
                      className="h-9 text-xs max-md:h-11"
                      onChange={(e) => {
                        setRateNote(e.target.value);
                        resetIdempotency();
                      }}
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-3" data-testid="settlement-dialog-fx-panel">
                {dateRateLoading ? (
                  <p className="text-xs text-muted-foreground">
                    正在查询 {entry.business_date} 的 {entryCurrency} → CNY 汇率快照…
                  </p>
                ) : dateRateError ? (
                  <div role="alert" className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative">
                    {dateRateError}
                  </div>
                ) : hasFreshSnapshot && dateRateResult?.snapshot ? (
                  <div className="flex flex-col gap-1.5 rounded-lg border border-positive/35 bg-positive-bg px-3 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-medium text-positive">
                        <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          {formatRate(
                            entryCurrency,
                            "CNY",
                            dateRateResult.snapshot.rate_num,
                            dateRateResult.snapshot.rate_den,
                          )}
                        </span>
                      </span>
                      <span className="num text-[11px] text-muted-foreground">
                        {dateRateResult.snapshot.rate_ref}
                      </span>
                    </div>
                    <p className="num text-xs font-medium text-foreground" data-testid="settlement-dialog-fx-preview">
                      {fxPreviewMinor != null
                        ? `按该日快照预计结算：${formatCurrencyAmount(fxPreviewMinor, "CNY")}`
                        : "无法计算折算金额"}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    <div className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
                      {dateRateResult?.stale && dateRateResult.snapshot
                        ? `已有快照（${formatRate(entryCurrency, "CNY", dateRateResult.snapshot.rate_num, dateRateResult.snapshot.rate_den)}）在 ${entry.business_date} 已超过有效期，请补录当日汇率`
                        : `暂未记录 ${entry.business_date} 的 ${entryCurrency} → CNY 汇率，录入后将自动建立当日快照并结算`}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor={rateId} className="text-xs font-medium text-foreground">
                        当日汇率（1 {entryCurrency} = ? CNY）<span className="text-negative" aria-hidden="true"> *</span>
                      </label>
                      <Input
                        id={rateId}
                        type="text"
                        inputMode="decimal"
                        placeholder="例如：7.25"
                        value={rateInput}
                        disabled={busy}
                        aria-invalid={Boolean(fieldErrors.rate)}
                        aria-describedby={fieldErrors.rate ? rateErrId : undefined}
                        data-testid="settlement-dialog-rate-input"
                        className={cn("num h-9 text-sm max-md:h-11", fieldErrors.rate && "border-negative")}
                        onChange={(e) => {
                          setRateInput(e.target.value);
                          resetIdempotency();
                          if (fieldErrors.rate) {
                            setFieldErrors((prev) => ({ ...prev, rate: undefined }));
                          }
                        }}
                      />
                      {fieldErrors.rate && (
                        <p id={rateErrId} role="alert" className="text-xs text-negative">
                          {fieldErrors.rate}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor={rateRefId} className="text-xs font-medium text-foreground">
                        汇率来源说明<span className="text-negative" aria-hidden="true"> *</span>
                      </label>
                      <Input
                        id={rateRefId}
                        type="text"
                        placeholder="例如：中国银行现汇卖出价"
                        value={rateRefInput}
                        disabled={busy}
                        aria-invalid={Boolean(fieldErrors.rateRef)}
                        aria-describedby={fieldErrors.rateRef ? rateRefErrId : undefined}
                        data-testid="settlement-dialog-rate-ref-input"
                        className={cn("h-9 text-sm max-md:h-11", fieldErrors.rateRef && "border-negative")}
                        onChange={(e) => {
                          setRateRefInput(e.target.value);
                          resetIdempotency();
                          if (fieldErrors.rateRef) {
                            setFieldErrors((prev) => ({ ...prev, rateRef: undefined }));
                          }
                        }}
                      />
                      {fieldErrors.rateRef && (
                        <p id={rateRefErrId} role="alert" className="text-xs text-negative">
                          {fieldErrors.rateRef}
                        </p>
                      )}
                    </div>
                    <p className="num text-xs text-muted-foreground" data-testid="settlement-dialog-fx-preview">
                      {fxPreviewMinor != null
                        ? `按所填汇率预计结算：${formatCurrencyAmount(fxPreviewMinor, "CNY")}`
                        : "输入当日汇率后可预览结算人民币金额"}
                    </p>
                  </div>
                )}
              </div>
            )}

            <DialogFooter className="gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="max-md:h-11 max-md:flex-1"
                disabled={busy}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                className="max-md:h-11 max-md:flex-1"
                disabled={busy || isDemo || (modeTab === "fx_snapshot" && dateRateLoading)}
                aria-busy={busy}
                data-testid="settlement-dialog-submit"
              >
                {busy && <Clock className="size-3.5" aria-hidden="true" />}
                {busy ? "正在保存…" : alreadySettled ? "更新人民币结算" : "保存人民币结算"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
