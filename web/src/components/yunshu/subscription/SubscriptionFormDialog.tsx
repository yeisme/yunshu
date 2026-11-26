import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Clock, PenLine, Repeat } from "lucide-react";
import type {
  SubscriptionSnapshot,
  SubscriptionWriteRequest,
  SubscriptionWriteResult,
} from "@/mygo";
import { useWorkspace } from "@/lib/go";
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
import { useAccounts } from "@/components/yunshu/account/account-service";
import {
  CURRENCY_OPTIONS,
  extractDateOnly,
  formatMinorForInput,
  formatYuanTyping,
  generateDomainIdempotencyKey,
  isValidCurrencyCode,
  isValidYmd,
  parseDomainApiError,
  parseOptionalYuanToMinor,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import {
  AuditEditNotice,
  DomainApiErrorAlert,
  EditDiffPreview,
  type DiffRow,
} from "@/components/yunshu/shared/FormFeedback";
import {
  BILLING_PERIOD_OPTIONS,
  billingPeriodLabel,
  createSubscription,
  subscriptionLifecycleLabel,
  updateSubscription,
  type SubBillingPeriod,
  type SubLifecycleStatus,
} from "./subscription-service";

export interface SubscriptionFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  subscription?: SubscriptionSnapshot | null;
  onClose: () => void;
  onSuccess: (result: SubscriptionWriteResult, summaryText: string) => void;
  onRefreshRequested?: () => void;
}

interface FieldErrors {
  merchantName?: string;
  price?: string;
  billingPeriod?: string;
  nextRenewalAt?: string;
  accountId?: string;
  currency?: string;
  general?: string;
}

interface FormBaseline {
  merchantName: string;
  planName: string;
  priceInput: string;
  currency: string;
  billingPeriod: SubBillingPeriod;
  nextRenewalAt: string;
  accountValue: string;
  lifecycleStatus: SubLifecycleStatus;
  reason: string;
}

const NO_ACCOUNT_VALUE = "__none__";

/**
 * 新增 / 编辑订阅居中弹窗（遵循 LAYOUT-SYSTEM-V1：size="md" 448px）。
 * - 字段覆盖：商户、套餐、金额（int64 分，留空 = 未知显示 `—` 不显示 0）、周期、扣费日、扣费账户、状态、审计备注
 * - 编辑已确认订阅顶部明确提示「会留下审计记录」+ 实时原值 → 新值对比
 * - 校验错误行内具体展示；提交中 disabled 防重复；Enter 提交、Esc 取消
 */
export function SubscriptionFormDialog({
  mode,
  open,
  subscription,
  onClose,
  onSuccess,
  onRefreshRequested,
}: SubscriptionFormDialogProps) {
  const { info, version } = useWorkspace();
  const { activeAccounts, items: allAccounts } = useAccounts(info?.dataset, version);
  const idPrefix = useId();
  const merchantInputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [merchantName, setMerchantName] = useState("");
  const [planName, setPlanName] = useState("");
  const [priceInput, setPriceInput] = useState("");
  const [currency, setCurrency] = useState("CNY");
  const [billingPeriod, setBillingPeriod] = useState<SubBillingPeriod>("monthly");
  const [nextRenewalAt, setNextRenewalAt] = useState("");
  const [accountValue, setAccountValue] = useState(NO_ACCOUNT_VALUE);
  const [lifecycleStatus, setLifecycleStatus] = useState<SubLifecycleStatus>("active");
  const [reason, setReason] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);
  const [baseline, setBaseline] = useState<FormBaseline>({
    merchantName: "",
    planName: "",
    priceInput: "",
    currency: "CNY",
    billingPeriod: "monthly",
    nextRenewalAt: "",
    accountValue: NO_ACCOUNT_VALUE,
    lifecycleStatus: "active",
    reason: "",
  });

  const isEdit = mode === "edit";

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateDomainIdempotencyKey("sub", isEdit ? "edit" : "create");
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      idempotencyKeyRef.current = generateDomainIdempotencyKey("sub", mode === "edit" ? "edit" : "create");
      setFieldErrors({});
      setApiError(null);
      setBusy(false);
      busyRef.current = false;

      if (mode === "edit" && subscription) {
        const nextPeriod = BILLING_PERIOD_OPTIONS.some((o) => o.value === subscription.billing_period)
          ? (subscription.billing_period as SubBillingPeriod)
          : "unknown";
        const nextStatus = (
          ["trial", "active", "cancelled_pending_end", "suspected_stopped", "ended"].includes(
            subscription.lifecycle_status,
          )
            ? subscription.lifecycle_status
            : "active"
        ) as SubLifecycleStatus;
        const snap: FormBaseline = {
          merchantName: subscription.merchant_name,
          planName: subscription.plan_name ?? "",
          priceInput: subscription.price_minor != null ? formatMinorForInput(subscription.price_minor) : "",
          currency: subscription.currency || "CNY",
          billingPeriod: nextPeriod,
          nextRenewalAt: extractDateOnly(subscription.next_renewal_at),
          accountValue: subscription.account_id ?? NO_ACCOUNT_VALUE,
          lifecycleStatus: nextStatus,
          reason: "",
        };
        setMerchantName(snap.merchantName);
        setPlanName(snap.planName);
        setPriceInput(snap.priceInput);
        setCurrency(snap.currency);
        setBillingPeriod(snap.billingPeriod);
        setNextRenewalAt(snap.nextRenewalAt);
        setAccountValue(snap.accountValue);
        setLifecycleStatus(snap.lifecycleStatus);
        setReason("");
        setBaseline(snap);
      } else {
        const snap: FormBaseline = {
          merchantName: "",
          planName: "",
          priceInput: "",
          currency: "CNY",
          billingPeriod: "monthly",
          nextRenewalAt: "",
          accountValue: NO_ACCOUNT_VALUE,
          lifecycleStatus: "active",
          reason: "",
        };
        setMerchantName("");
        setPlanName("");
        setPriceInput("");
        setCurrency("CNY");
        setBillingPeriod("monthly");
        setNextRenewalAt("");
        setAccountValue(NO_ACCOUNT_VALUE);
        setLifecycleStatus("active");
        setReason("");
        setBaseline(snap);
      }
      setTimeout(() => merchantInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, mode, subscription]);

  const parsedPrice = useMemo(
    () => parseOptionalYuanToMinor(priceInput, { fieldLabel: "订阅金额" }),
    [priceInput],
  );
  const resolvedAccountId = accountValue === NO_ACCOUNT_VALUE ? null : accountValue;
  const accountNameOf = (id: string | null) => {
    if (!id) return "未绑定账户";
    return allAccounts.find((a) => a.account_id === id)?.name ?? id;
  };

  const isDirty =
    merchantName !== baseline.merchantName ||
    planName !== baseline.planName ||
    priceInput !== baseline.priceInput ||
    currency !== baseline.currency ||
    billingPeriod !== baseline.billingPeriod ||
    nextRenewalAt !== baseline.nextRenewalAt ||
    accountValue !== baseline.accountValue ||
    lifecycleStatus !== baseline.lifecycleStatus ||
    reason !== baseline.reason;

  const diffs = useMemo<DiffRow[]>(() => {
    if (!isEdit || !subscription) return [];
    const out: DiffRow[] = [];
    if (merchantName.trim() !== subscription.merchant_name) {
      out.push({ label: "商户", before: subscription.merchant_name, after: merchantName.trim() || "—" });
    }
    if (planName.trim() !== (subscription.plan_name ?? "")) {
      out.push({ label: "套餐", before: subscription.plan_name ?? "—", after: planName.trim() || "—" });
    }
    if (parsedPrice.ok && parsedPrice.minor !== subscription.price_minor) {
      out.push({
        label: "金额",
        before: subscription.price_minor != null ? money(subscription.price_minor, subscription.currency) : "—（未知）",
        after: parsedPrice.minor != null ? money(parsedPrice.minor, currency) : "—（未知）",
      });
    }
    if (currency.trim().toUpperCase() !== subscription.currency) {
      out.push({ label: "币种", before: subscription.currency, after: currency.trim().toUpperCase() });
    }
    if (billingPeriod !== subscription.billing_period) {
      out.push({
        label: "计费周期",
        before: billingPeriodLabel(subscription.billing_period),
        after: billingPeriodLabel(billingPeriod),
      });
    }
    const origRenewal = extractDateOnly(subscription.next_renewal_at);
    if (nextRenewalAt.trim() !== origRenewal) {
      out.push({ label: "下次扣费日", before: origRenewal || "—", after: nextRenewalAt.trim() || "—" });
    }
    if (resolvedAccountId !== (subscription.account_id ?? null)) {
      out.push({
        label: "扣费账户",
        before: accountNameOf(subscription.account_id),
        after: accountNameOf(resolvedAccountId),
      });
    }
    if (lifecycleStatus !== subscription.lifecycle_status) {
      out.push({
        label: "状态",
        before: subscriptionLifecycleLabel(subscription.lifecycle_status),
        after: subscriptionLifecycleLabel(lifecycleStatus),
      });
    }
    return out;
  }, [
    isEdit,
    subscription,
    merchantName,
    planName,
    parsedPrice,
    currency,
    billingPeriod,
    nextRenewalAt,
    resolvedAccountId,
    lifecycleStatus,
    allAccounts,
  ]);

  const validate = (): { ok: true; priceMinor: number | null } | { ok: false; errors: FieldErrors } => {
    const errors: FieldErrors = {};
    const trimmedMerchant = merchantName.trim();
    if (!trimmedMerchant) {
      errors.merchantName = "请填写商户名称，例如「iCloud+」「JetBrains」「B站大会员」";
    } else if (Array.from(trimmedMerchant).length > 120) {
      errors.merchantName = "商户名称不能超过 120 个字符";
    }

    const priceCheck = parseOptionalYuanToMinor(priceInput, { fieldLabel: "订阅金额" });
    if (!priceCheck.ok) {
      errors.price = priceCheck.error;
    }

    const upperCur = currency.trim().toUpperCase();
    if (!isValidCurrencyCode(upperCur)) {
      errors.currency = "请选择有效的 3 位币种代码";
    }

    const trimmedDate = nextRenewalAt.trim();
    if (trimmedDate && !isValidYmd(trimmedDate)) {
      errors.nextRenewalAt = "扣费日格式须为 YYYY-MM-DD";
    }

    if (resolvedAccountId) {
      const acct = allAccounts.find((a) => a.account_id === resolvedAccountId);
      if (acct && acct.status !== "active") {
        errors.accountId = `账户「${acct.name}」已停用，请选择其他启用中的扣费账户`;
      } else if (acct && acct.currency !== upperCur) {
        errors.accountId = `账户「${acct.name}」币种为 ${acct.currency}，与订阅币种 ${upperCur} 不一致`;
      }
    }

    if (isEdit && subscription && diffs.length === 0 && Object.keys(errors).length === 0) {
      errors.general = "尚未修改任何字段，请调整至少一项后再保存";
    }

    if (Object.keys(errors).length > 0 || !priceCheck.ok) {
      return { ok: false, errors };
    }
    return { ok: true, priceMinor: priceCheck.minor };
  };

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const submit = async () => {
    if (busyRef.current || busy) return;
    setApiError(null);
    const check = validate();
    if (!check.ok) {
      setFieldErrors(check.errors);
      return;
    }
    setFieldErrors({});
    setBusy(true);
    busyRef.current = true;

    if (!idempotencyKeyRef.current) {
      resetIdempotency();
    }

    try {
      const trimmedMerchant = merchantName.trim();
      const trimmedPlan = planName.trim();
      const trimmedRenewal = nextRenewalAt.trim();
      const trimmedReason = reason.trim();
      const upperCur = currency.trim().toUpperCase();

      if (!isEdit) {
        const req: SubscriptionWriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          merchant_name: trimmedMerchant,
          billing_period: billingPeriod,
          currency: upperCur,
          lifecycle_status: lifecycleStatus === "trial" ? "trial" : "active",
          ...(trimmedPlan ? { plan_name: trimmedPlan } : {}),
          ...(check.priceMinor != null ? { price_minor: check.priceMinor } : {}),
          ...(trimmedRenewal ? { next_renewal_at: trimmedRenewal } : {}),
          ...(resolvedAccountId ? { account_id: resolvedAccountId } : {}),
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        };
        const res = await createSubscription(req, { dataset: info?.dataset });
        const priceLabel = res.subscription.price_minor != null ? money(res.subscription.price_minor, res.subscription.currency) : "金额未知（—）";
        onSuccess(
          res,
          `已新增订阅「${res.subscription.merchant_name}」（${priceLabel} · ${billingPeriodLabel(res.subscription.billing_period)} · 审计 ${res.audit_id}）`,
        );
        onClose();
      } else if (subscription) {
        const origRenewal = extractDateOnly(subscription.next_renewal_at);
        const req: SubscriptionWriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: subscription.revision,
          ...(trimmedMerchant !== subscription.merchant_name ? { merchant_name: trimmedMerchant } : {}),
          ...(trimmedPlan !== (subscription.plan_name ?? "")
            ? trimmedPlan
              ? { plan_name: trimmedPlan }
              : { clear_plan_name: true }
            : {}),
          ...(check.priceMinor !== subscription.price_minor
            ? check.priceMinor != null
              ? { price_minor: check.priceMinor }
              : { clear_price_minor: true }
            : {}),
          ...(upperCur !== subscription.currency ? { currency: upperCur } : {}),
          ...(billingPeriod !== subscription.billing_period ? { billing_period: billingPeriod } : {}),
          ...(trimmedRenewal !== origRenewal
            ? trimmedRenewal
              ? { next_renewal_at: trimmedRenewal }
              : { clear_next_renewal_at: true }
            : {}),
          ...(resolvedAccountId !== (subscription.account_id ?? null)
            ? resolvedAccountId
              ? { account_id: resolvedAccountId }
              : { clear_account_id: true }
            : {}),
          ...(lifecycleStatus !== subscription.lifecycle_status ? { lifecycle_status: lifecycleStatus } : {}),
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        };
        const res = await updateSubscription(subscription.subscription_id, req, {
          dataset: info?.dataset,
          currentSnapshot: subscription,
        });
        onSuccess(
          res,
          `已更新订阅「${res.subscription.merchant_name}」（第 ${res.revision} 版 · 审计 ${res.audit_id}）`,
        );
        onClose();
      }
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submit();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  };

  const merchantId = `${idPrefix}-merchant`;
  const merchantErrId = `${idPrefix}-merchant-err`;
  const planId = `${idPrefix}-plan`;
  const priceId = `${idPrefix}-price`;
  const priceErrId = `${idPrefix}-price-err`;
  const currencyId = `${idPrefix}-currency`;
  const periodId = `${idPrefix}-period`;
  const renewalId = `${idPrefix}-renewal`;
  const renewalErrId = `${idPrefix}-renewal-err`;
  const acctId = `${idPrefix}-acct`;
  const acctErrId = `${idPrefix}-acct-err`;
  const statusId = `${idPrefix}-status`;
  const reasonId = `${idPrefix}-reason`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy || isDirty}
        data-testid={isEdit ? "sub-edit-dialog" : "sub-create-dialog"}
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
        <DialogHeader className="shrink-0 border-b px-6 py-4 pr-12 max-sm:pl-4">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            {isEdit ? (
              <PenLine className="size-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Repeat className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {isEdit ? `编辑订阅 · ${subscription?.merchant_name ?? ""}` : "新建订阅"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isEdit
              ? "修改商户、金额、周期、下次扣费日或扣费账户；未知金额请留空（显示 —，不填 0）。"
              : "录入商户、金额、周期、下次扣费日与扣费账户；金额未知可留空（显示 —，不填 0）。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4 max-sm:px-4">
            {isEdit && subscription && (
              <AuditEditNotice
                entityLabel="订阅"
                revision={subscription.revision}
                testId="sub-edit-audit-notice"
              />
            )}

            <DomainApiErrorAlert
              error={apiError}
              testId="sub-form-api-error"
              onRefresh={
                onRefreshRequested
                  ? () => {
                      onRefreshRequested();
                      onClose();
                    }
                  : undefined
              }
            />

            {fieldErrors.general && (
              <p
                role="alert"
                data-testid="sub-form-general-error"
                className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
              >
                {fieldErrors.general}
              </p>
            )}

            {/* 商户 + 套餐 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.25fr_1fr]">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={merchantId} className="text-xs font-medium text-foreground">
                  商户名称<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Input
                  ref={merchantInputRef}
                  id={merchantId}
                  value={merchantName}
                  maxLength={120}
                  disabled={busy}
                  placeholder="例如：iCloud+、JetBrains、Netflix"
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.merchantName)}
                  aria-describedby={fieldErrors.merchantName ? merchantErrId : undefined}
                  data-testid="sub-merchant-input"
                  className={cn("h-9 text-sm max-sm:h-11", fieldErrors.merchantName && "border-negative")}
                  onChange={(e) => {
                    setMerchantName(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.merchantName || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, merchantName: undefined, general: undefined }));
                    }
                  }}
                />
                {fieldErrors.merchantName && (
                  <p id={merchantErrId} role="alert" data-testid="sub-merchant-error" className="text-xs text-negative">
                    {fieldErrors.merchantName}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={planId} className="text-xs font-medium text-foreground">
                  套餐名称（可选）
                </label>
                <Input
                  id={planId}
                  value={planName}
                  disabled={busy}
                  placeholder="例如：200GB 家庭、标准版"
                  data-testid="sub-plan-input"
                  className="h-9 text-sm max-sm:h-11"
                  onChange={(e) => {
                    setPlanName(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
                  }}
                />
              </div>
            </div>

            {/* 金额（int64 分）+ 币种 */}
            <div className="grid grid-cols-[1.35fr_1fr] gap-3 max-sm:grid-cols-1">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor={priceId} className="text-xs font-medium text-foreground">
                    每期金额（元，留空为未知）
                  </label>
                  <span className="num shrink-0 text-[11px] whitespace-nowrap text-muted-foreground">
                    {priceInput.trim() === ""
                      ? "显示 —"
                      : parsedPrice.ok && parsedPrice.minor != null
                        ? `${parsedPrice.minor} 分`
                        : "精确到分"}
                  </span>
                </div>
                <Input
                  id={priceId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={priceInput}
                  disabled={busy}
                  placeholder="留空表示未知（—）"
                  aria-invalid={Boolean(fieldErrors.price)}
                  aria-describedby={fieldErrors.price ? priceErrId : undefined}
                  data-testid="sub-price-input"
                  className={cn("num h-9 text-right text-sm max-sm:h-11", fieldErrors.price && "border-negative")}
                  onChange={(e) => {
                    setPriceInput(formatYuanTyping(e.target.value));
                    resetIdempotency();
                    if (fieldErrors.price || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, price: undefined, general: undefined }));
                    }
                  }}
                  onBlur={() => {
                    if (parsedPrice.ok && parsedPrice.minor != null) {
                      setPriceInput(formatMinorForInput(parsedPrice.minor));
                    }
                  }}
                />
                {fieldErrors.price && (
                  <p id={priceErrId} role="alert" data-testid="sub-price-error" className="text-xs text-negative">
                    {fieldErrors.price}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={currencyId} className="text-xs font-medium text-foreground">
                  币种
                </label>
                <Select
                  value={currency}
                  disabled={busy}
                  onValueChange={(v) => {
                    setCurrency(v);
                    resetIdempotency();
                    if (fieldErrors.currency || fieldErrors.accountId || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, currency: undefined, accountId: undefined, general: undefined }));
                    }
                  }}
                >
                  <SelectTrigger id={currencyId} size="sm" className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11" data-testid="sub-currency-select">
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

            {/* 计费周期 + 下次扣费日 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={periodId} className="text-xs font-medium text-foreground">
                  计费周期<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Select
                  value={billingPeriod}
                  disabled={busy}
                  onValueChange={(v) => {
                    setBillingPeriod(v as SubBillingPeriod);
                    resetIdempotency();
                    if (fieldErrors.billingPeriod || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, billingPeriod: undefined, general: undefined }));
                    }
                  }}
                >
                  <SelectTrigger id={periodId} size="sm" className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11" data-testid="sub-period-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BILLING_PERIOD_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={renewalId} className="text-xs font-medium text-foreground">
                  下次扣费日（可选）
                </label>
                <Input
                  id={renewalId}
                  type="date"
                  value={nextRenewalAt}
                  disabled={busy}
                  aria-invalid={Boolean(fieldErrors.nextRenewalAt)}
                  aria-describedby={fieldErrors.nextRenewalAt ? renewalErrId : undefined}
                  data-testid="sub-renewal-input"
                  className={cn("num h-9 text-sm max-sm:h-11", fieldErrors.nextRenewalAt && "border-negative")}
                  onChange={(e) => {
                    setNextRenewalAt(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.nextRenewalAt || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, nextRenewalAt: undefined, general: undefined }));
                    }
                  }}
                />
                {fieldErrors.nextRenewalAt && (
                  <p id={renewalErrId} role="alert" data-testid="sub-renewal-error" className="text-xs text-negative">
                    {fieldErrors.nextRenewalAt}
                  </p>
                )}
              </div>
            </div>

            {/* 扣费账户 + 状态 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={acctId} className="text-xs font-medium text-foreground">
                  扣费账户（可选）
                </label>
                <Select
                  value={accountValue}
                  disabled={busy}
                  onValueChange={(v) => {
                    setAccountValue(v);
                    resetIdempotency();
                    if (fieldErrors.accountId || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, accountId: undefined, general: undefined }));
                    }
                  }}
                >
                  <SelectTrigger
                    id={acctId}
                    size="sm"
                    aria-invalid={Boolean(fieldErrors.accountId)}
                    aria-describedby={fieldErrors.accountId ? acctErrId : undefined}
                    data-testid="sub-account-select"
                    className={cn("h-9 w-full text-sm max-sm:data-[size=sm]:h-11", fieldErrors.accountId && "border-negative")}
                  >
                    <SelectValue placeholder="不指定账户" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_ACCOUNT_VALUE}>不指定账户</SelectItem>
                    {activeAccounts.map((a) => (
                      <SelectItem key={a.account_id} value={a.account_id}>
                        {a.name}（{a.currency}）
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldErrors.accountId && (
                  <p id={acctErrId} role="alert" data-testid="sub-account-error" className="text-xs text-negative">
                    {fieldErrors.accountId}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={statusId} className="text-xs font-medium text-foreground">
                  生命周期状态
                </label>
                <Select
                  value={lifecycleStatus}
                  disabled={busy}
                  onValueChange={(v) => {
                    setLifecycleStatus(v as SubLifecycleStatus);
                    resetIdempotency();
                    if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
                  }}
                >
                  <SelectTrigger id={statusId} size="sm" className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11" data-testid="sub-status-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">生效中</SelectItem>
                    <SelectItem value="trial">试用中</SelectItem>
                    {isEdit && <SelectItem value="suspected_stopped">已暂停 / 疑似停扣</SelectItem>}
                    {isEdit && <SelectItem value="cancelled_pending_end">待到期退订</SelectItem>}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 审计备注 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                审计备注（可选）
              </label>
              <Input
                id={reasonId}
                value={reason}
                disabled={busy}
                placeholder={isEdit ? "例如：续费涨价同步调整金额" : "例如：年付自动续费，60% 归视频创作"}
                data-testid="sub-reason-input"
                className="h-9 text-sm max-sm:h-11"
                onChange={(e) => {
                  setReason(e.target.value);
                  resetIdempotency();
                }}
              />
            </div>

            {isEdit && subscription && <EditDiffPreview diffs={diffs} testId="sub-edit-diff" />}
          </div>

          <DialogFooter className="shrink-0 border-t bg-background px-6 py-3 max-sm:px-4">
            <Button type="button" variant="outline" size="sm" className="max-sm:h-11" disabled={busy} onClick={handleClose}>
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              className="max-sm:h-11"
              disabled={busy}
              aria-busy={busy}
              data-testid="sub-form-submit"
            >
              {busy && <Clock className="size-3.5" aria-hidden="true" />}
              {busy ? "正在保存…" : isEdit ? "保存修改" : "新增订阅"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
