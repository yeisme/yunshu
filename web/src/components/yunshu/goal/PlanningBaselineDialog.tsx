import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Clock, RotateCcw, SlidersHorizontal } from "lucide-react";
import {
  Planner,
  type PlanningBaseline,
  type Profile,
  type SavePlanningBaselineRequest,
} from "@/mygo";
import { money } from "@/lib/format";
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
import { cn } from "@/lib/utils";
import {
  CURRENCY_OPTIONS,
  formatMinorForInput,
  formatYuanTyping,
  generateDomainIdempotencyKey,
  isValidCurrencyCode,
  parseDomainApiError,
  parseOptionalYuanToMinor,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";

export interface PlanningBaselineFormInput {
  income: string;
  expense: string;
  debtService: string;
  currency: string;
  note: string;
}

export interface PlanningBaselineFieldErrors {
  income?: string;
  expense?: string;
  debtService?: string;
  currency?: string;
}

export type ParsePlanningBaselineResult =
  | {
      ok: true;
      request: Omit<SavePlanningBaselineRequest, "idempotency_key">;
      surplusMinor: number;
    }
  | { ok: false; errors: PlanningBaselineFieldErrors };

/**
 * 纯整数定点数校验与转换（元字符串 → 整数分，零浮点漂移）：
 * - 月收入基线必填且必须 > 0；
 * - 月支出、月供基线可选（留空为 null，填 0 为 0，拒绝负数与超过两位小数）；
 * - 币种默认 CNY，须为 3 位字母代码。
 */
export function parsePlanningBaselineInput(
  input: PlanningBaselineFormInput,
): ParsePlanningBaselineResult {
  const errors: PlanningBaselineFieldErrors = {};

  let incomeMinor: number | null = null;
  if (!input.income.trim()) {
    errors.income = "请填写月收入基线（须大于 0）";
  } else {
    const incRes = parseOptionalYuanToMinor(input.income, {
      allowZero: false,
      fieldLabel: "月收入基线",
    });
    if (!incRes.ok) {
      errors.income = incRes.error;
    } else if (incRes.minor == null || !Number.isSafeInteger(incRes.minor) || incRes.minor <= 0) {
      errors.income = "月收入基线必须大于 0";
    } else {
      incomeMinor = incRes.minor;
    }
  }

  let expenseMinor: number | null = null;
  const expRes = parseOptionalYuanToMinor(input.expense, {
    allowZero: true,
    fieldLabel: "月支出基线",
  });
  if (!expRes.ok) {
    errors.expense = expRes.error;
  } else if (expRes.minor != null && (!Number.isSafeInteger(expRes.minor) || expRes.minor < 0)) {
    errors.expense = "月支出基线不能为负数";
  } else {
    expenseMinor = expRes.minor;
  }

  let debtMinor: number | null = null;
  const debtRes = parseOptionalYuanToMinor(input.debtService, {
    allowZero: true,
    fieldLabel: "月供基线",
  });
  if (!debtRes.ok) {
    errors.debtService = debtRes.error;
  } else if (debtRes.minor != null && (!Number.isSafeInteger(debtRes.minor) || debtRes.minor < 0)) {
    errors.debtService = "月供基线不能为负数";
  } else {
    debtMinor = debtRes.minor;
  }

  const currency = (input.currency || "CNY").trim().toUpperCase();
  if (!isValidCurrencyCode(currency)) {
    errors.currency = "请选择有效的 3 位币种代码";
  }

  if (Object.keys(errors).length > 0 || incomeMinor == null) {
    return { ok: false, errors };
  }

  const surplusMinor = incomeMinor - (expenseMinor ?? 0) - (debtMinor ?? 0);
  if (!Number.isSafeInteger(surplusMinor)) {
    return {
      ok: false,
      errors: { income: "输入金额超出安全整数范围" },
    };
  }

  const note = input.note.trim();
  return {
    ok: true,
    surplusMinor,
    request: {
      monthly_income_minor: incomeMinor,
      monthly_expense_minor: expenseMinor,
      monthly_debt_service_minor: debtMinor,
      currency,
      ...(note ? { note } : {}),
    },
  };
}

export interface PlanningBaselineDialogProps {
  open: boolean;
  profile?: Profile | null;
  onClose: () => void;
  onSaved: (summaryText: string) => void;
}

interface BaselineSnapshot {
  income: string;
  expense: string;
  debtService: string;
  currency: string;
  note: string;
}

const EMPTY_BASELINE_SNAPSHOT: BaselineSnapshot = {
  income: "",
  expense: "",
  debtService: "",
  currency: "CNY",
  note: "",
};

/**
 * 真实账本「规划收支基线」弹窗（遵循 LAYOUT-SYSTEM-V1：size="md" 448px）：
 * - 当近 6 个月暂无足够已确认收入流水，或用户希望按预期薪资/预算口径统筹时，手动设定月收入、月支出与月供基线；
 * - 若已设置手动基线，支持一键「恢复按真实流水自动推导」。
 */
export function PlanningBaselineDialog({
  open,
  profile,
  onClose,
  onSaved,
}: PlanningBaselineDialogProps) {
  const idPrefix = useId();
  const incomeInputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [loadingBaseline, setLoadingBaseline] = useState(false);
  const [hasSavedManual, setHasSavedManual] = useState(false);
  const [incomeInput, setIncomeInput] = useState("");
  const [expenseInput, setExpenseInput] = useState("");
  const [debtInput, setDebtInput] = useState("");
  const [currency, setCurrency] = useState("CNY");
  const [note, setNote] = useState("");
  const [baselineSnap, setBaselineSnap] = useState<BaselineSnapshot>(EMPTY_BASELINE_SNAPSHOT);
  const [fieldErrors, setFieldErrors] = useState<PlanningBaselineFieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateDomainIdempotencyKey("goal", "baseline");
  };

  useEffect(() => {
    let active = true;
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      resetIdempotency();
      setFieldErrors({});
      setApiError(null);
      setBusy(false);
      busyRef.current = false;
      setLoadingBaseline(true);
      setHasSavedManual(Boolean(profile?.has_manual_baseline));

      void Planner.getPlanningBaseline()
        .then((res: PlanningBaseline) => {
          if (!active) return;
          const isSet = Boolean(res.baseline_id) && res.monthly_income_minor != null;
          const nextSnap: BaselineSnapshot = isSet
            ? {
                income: res.monthly_income_minor != null ? formatMinorForInput(res.monthly_income_minor) : "",
                expense: res.monthly_expense_minor != null ? formatMinorForInput(res.monthly_expense_minor) : "",
                debtService:
                  res.monthly_debt_service_minor != null ? formatMinorForInput(res.monthly_debt_service_minor) : "",
                currency: (res.currency || "CNY").toUpperCase(),
                note: res.note || "",
              }
            : {
                income: "",
                expense: "",
                debtService: "",
                currency: (res.currency || "CNY").toUpperCase(),
                note: "",
              };
          setIncomeInput(nextSnap.income);
          setExpenseInput(nextSnap.expense);
          setDebtInput(nextSnap.debtService);
          setCurrency(nextSnap.currency);
          setNote(nextSnap.note);
          setBaselineSnap(nextSnap);
          setHasSavedManual(isSet || Boolean(profile?.has_manual_baseline));
        })
        .catch((err: unknown) => {
          if (!active) return;
          setApiError(parseDomainApiError(err));
        })
        .finally(() => {
          if (!active) return;
          setLoadingBaseline(false);
          setTimeout(() => incomeInputRef.current?.focus(), 40);
        });
    }
    wasOpenRef.current = open;
    return () => {
      active = false;
    };
  }, [open, profile?.has_manual_baseline]);

  const parsedPreview = useMemo(
    () =>
      parsePlanningBaselineInput({
        income: incomeInput,
        expense: expenseInput,
        debtService: debtInput,
        currency,
        note,
      }),
    [incomeInput, expenseInput, debtInput, currency, note],
  );

  const isDirty =
    incomeInput !== baselineSnap.income ||
    expenseInput !== baselineSnap.expense ||
    debtInput !== baselineSnap.debtService ||
    currency !== baselineSnap.currency ||
    note !== baselineSnap.note;

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleSave = async () => {
    if (busyRef.current || busy || loadingBaseline) return;
    setApiError(null);
    if (!parsedPreview.ok) {
      setFieldErrors(parsedPreview.errors);
      return;
    }
    setFieldErrors({});
    setBusy(true);
    busyRef.current = true;
    if (!idempotencyKeyRef.current) {
      resetIdempotency();
    }

    try {
      const saved = await Planner.savePlanningBaseline({
        idempotency_key: idempotencyKeyRef.current,
        ...parsedPreview.request,
      });
      const incMinor = saved.monthly_income_minor ?? parsedPreview.request.monthly_income_minor ?? 0;
      const expMinor = saved.monthly_expense_minor ?? 0;
      const debtMinor = saved.monthly_debt_service_minor ?? 0;
      const nextSurplus = incMinor - expMinor - debtMinor;
      const cur = (saved.currency || parsedPreview.request.currency || "CNY").toUpperCase();
      onSaved(
        `已保存手动规划基线（月收入 ${money(incMinor, cur, { whole: true })} · 预计月结余 ${money(nextSurplus, cur, { whole: true })}）`,
      );
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (busyRef.current || busy || loadingBaseline) return;
    setApiError(null);
    setFieldErrors({});
    setBusy(true);
    busyRef.current = true;
    try {
      await Planner.clearPlanningBaseline();
      onSaved("已恢复按真实流水自动推导规划基线");
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void handleSave();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void handleSave();
    }
  };

  const incomeId = `${idPrefix}-income`;
  const incomeErrId = `${idPrefix}-income-err`;
  const expenseId = `${idPrefix}-expense`;
  const expenseErrId = `${idPrefix}-expense-err`;
  const debtId = `${idPrefix}-debt`;
  const debtErrId = `${idPrefix}-debt-err`;
  const currencyId = `${idPrefix}-currency`;
  const noteId = `${idPrefix}-note`;

  const incomePreviewMinor = useMemo(() => {
    const res = parseOptionalYuanToMinor(incomeInput, { allowZero: false, fieldLabel: "月收入基线" });
    return res.ok ? res.minor : null;
  }, [incomeInput]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy || isDirty}
        data-testid="planning-baseline-dialog"
        className="flex max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden p-0 max-sm:pb-[env(safe-area-inset-bottom)]"
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = openerRef.current;
          setTimeout(() => {
            if (target?.isConnected) target.focus();
            else document.getElementById("main")?.focus();
          }, 0);
        }}
      >
        <DialogHeader className="shrink-0 border-b px-6 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden="true" />
            设置规划收支基线
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            仅用于目标进度与资金池测算，不会修改账本真实流水；未设置时优先按近 6 个月已确认收支自动推导。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-6 py-4">
            <DomainApiErrorAlert error={apiError} testId="planning-baseline-api-error" />

            {profile && (
              <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {profile.baseline_source === "observed" ? (
                  <p>
                    当前自动推导口径（{profile.income_basis}）：月收入{" "}
                    <span className="num font-medium text-foreground">
                      {money(profile.income_minor, "CNY", { whole: true })}
                    </span>{" "}
                    · 支出{" "}
                    <span className="num font-medium text-foreground">
                      {money(profile.expense_minor, "CNY", { whole: true })}
                    </span>{" "}
                    · 月供{" "}
                    <span className="num font-medium text-foreground">
                      {money(profile.debt_service_minor, "CNY", { whole: true })}
                    </span>
                  </p>
                ) : profile.baseline_source === "manual" ? (
                  <p>当前已启用手动规划基线；修改后将即时重算全部目标的可达日期与月度分配。</p>
                ) : (
                  <p>近 6 个月暂无足够已确认收入流水，设置月收入基线后即可立刻测算所有目标进度。</p>
                )}
              </div>
            )}

            {/* 月收入 + 币种 */}
            <div className="grid grid-cols-[1.35fr_1fr] gap-3 max-sm:grid-cols-1">
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <label htmlFor={incomeId} className="text-xs font-medium text-foreground">
                    月收入基线（元）<span className="text-negative" aria-hidden="true"> *</span>
                  </label>
                  <span className="num text-[11px] whitespace-nowrap text-muted-foreground">
                    {incomePreviewMinor != null ? `${incomePreviewMinor} 分` : "精确到分"}
                  </span>
                </div>
                <Input
                  ref={incomeInputRef}
                  id={incomeId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={incomeInput}
                  disabled={busy || loadingBaseline}
                  placeholder="例如：18000"
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.income)}
                  aria-describedby={fieldErrors.income ? incomeErrId : undefined}
                  data-testid="planning-baseline-income-input"
                  className={cn("num h-9 max-sm:h-11 text-right md:text-sm max-md:text-base", fieldErrors.income && "border-negative")}
                  onChange={(e) => {
                    setIncomeInput(formatYuanTyping(e.target.value));
                    resetIdempotency();
                    if (fieldErrors.income) setFieldErrors((p) => ({ ...p, income: undefined }));
                  }}
                  onBlur={() => {
                    if (incomePreviewMinor != null) {
                      setIncomeInput(formatMinorForInput(incomePreviewMinor));
                    }
                  }}
                />
                {fieldErrors.income && (
                  <p id={incomeErrId} role="alert" data-testid="planning-baseline-income-error" className="text-xs text-negative">
                    {fieldErrors.income}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={currencyId} className="text-xs font-medium text-foreground">
                  币种
                </label>
                <Select
                  value={currency}
                  disabled={busy || loadingBaseline}
                  onValueChange={(v) => {
                    setCurrency(v);
                    resetIdempotency();
                    if (fieldErrors.currency) setFieldErrors((p) => ({ ...p, currency: undefined }));
                  }}
                >
                  <SelectTrigger
                    id={currencyId}
                    size="sm"
                    className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11"
                    data-testid="planning-baseline-currency-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CURRENCY_OPTIONS.map((c) => (
                      <SelectItem key={c.value} value={c.value}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 月支出 + 月供 */}
            <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={expenseId} className="text-xs font-medium text-foreground">
                  月支出基线（元，可选）
                </label>
                <Input
                  id={expenseId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={expenseInput}
                  disabled={busy || loadingBaseline}
                  placeholder="留空按 0 计"
                  aria-invalid={Boolean(fieldErrors.expense)}
                  aria-describedby={fieldErrors.expense ? expenseErrId : undefined}
                  data-testid="planning-baseline-expense-input"
                  className={cn("num h-9 max-sm:h-11 text-right md:text-sm max-md:text-base", fieldErrors.expense && "border-negative")}
                  onChange={(e) => {
                    setExpenseInput(formatYuanTyping(e.target.value));
                    resetIdempotency();
                    if (fieldErrors.expense) setFieldErrors((p) => ({ ...p, expense: undefined }));
                  }}
                  onBlur={() => {
                    const res = parseOptionalYuanToMinor(expenseInput, { allowZero: true, fieldLabel: "月支出基线" });
                    if (res.ok && res.minor != null) setExpenseInput(formatMinorForInput(res.minor));
                  }}
                />
                {fieldErrors.expense && (
                  <p id={expenseErrId} role="alert" data-testid="planning-baseline-expense-error" className="text-xs text-negative">
                    {fieldErrors.expense}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={debtId} className="text-xs font-medium text-foreground">
                  月供基线（元，可选）
                </label>
                <Input
                  id={debtId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={debtInput}
                  disabled={busy || loadingBaseline}
                  placeholder="留空按 0 计"
                  aria-invalid={Boolean(fieldErrors.debtService)}
                  aria-describedby={fieldErrors.debtService ? debtErrId : undefined}
                  data-testid="planning-baseline-debt-input"
                  className={cn("num h-9 max-sm:h-11 text-right md:text-sm max-md:text-base", fieldErrors.debtService && "border-negative")}
                  onChange={(e) => {
                    setDebtInput(formatYuanTyping(e.target.value));
                    resetIdempotency();
                    if (fieldErrors.debtService) setFieldErrors((p) => ({ ...p, debtService: undefined }));
                  }}
                  onBlur={() => {
                    const res = parseOptionalYuanToMinor(debtInput, { allowZero: true, fieldLabel: "月供基线" });
                    if (res.ok && res.minor != null) setDebtInput(formatMinorForInput(res.minor));
                  }}
                />
                {fieldErrors.debtService && (
                  <p id={debtErrId} role="alert" data-testid="planning-baseline-debt-error" className="text-xs text-negative">
                    {fieldErrors.debtService}
                  </p>
                )}
              </div>
            </div>

            {/* 备注 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={noteId} className="text-xs font-medium text-foreground">
                基线说明（可选）
              </label>
              <Input
                id={noteId}
                value={note}
                maxLength={200}
                disabled={busy || loadingBaseline}
                placeholder="例如：税后固定薪资 + 房租与日常开支预算"
                data-testid="planning-baseline-note-input"
                className="h-9 max-sm:h-11 md:text-sm max-md:text-base"
                onChange={(e) => {
                  setNote(e.target.value);
                  resetIdempotency();
                }}
              />
            </div>

            {/* 实时可支配结余预览 */}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
              <span className="text-muted-foreground">预计每月可支配结余</span>
              {parsedPreview.ok ? (
                <span
                  data-testid="planning-baseline-surplus-preview"
                  className={cn(
                    "num text-sm font-semibold",
                    parsedPreview.surplusMinor < 0
                      ? "text-negative"
                      : parsedPreview.surplusMinor > 0
                        ? "text-positive"
                        : "text-foreground",
                  )}
                >
                  {money(parsedPreview.surplusMinor, parsedPreview.request.currency || "CNY")}
                </span>
              ) : (
                <span className="text-muted-foreground">填写大于 0 的月收入后计算</span>
              )}
            </div>
          </div>

          <DialogFooter className="shrink-0 flex-wrap gap-2 border-t bg-popover px-6 py-3 sm:justify-between">
            {hasSavedManual ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="max-sm:h-11"
                disabled={busy || loadingBaseline}
                onClick={() => void handleClear()}
                data-testid="planning-baseline-clear-btn"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                恢复按真实流水自动推导
              </Button>
            ) : (
              <span className="hidden sm:block" />
            )}

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="max-sm:h-11"
                disabled={busy}
                onClick={handleClose}
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                className="max-sm:h-11"
                disabled={busy || loadingBaseline}
                aria-busy={busy}
                data-testid="planning-baseline-submit-btn"
              >
                {busy && <Clock className="size-3.5" aria-hidden="true" />}
                {busy ? "正在保存…" : "保存规划基线"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
