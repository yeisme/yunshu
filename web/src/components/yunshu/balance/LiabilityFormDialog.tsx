import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Archive, ChevronDown, Info, PenLine, TriangleAlert, Plug } from "@/lib/ink-icons";
import { Building2 } from "lucide-react";
import {
  BalanceSheet,
  type Liability,
  type LiabilityCreateRequest,
  type LiabilityUpdateRequest,
} from "@/mygo";
import { SUPPORTED_FX_CURRENCIES } from "@/lib/fx";
import { isPreview } from "@/lib/go-rpc";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AccountSelect } from "@/components/yunshu/account";
import { EntityIconPicker } from "@/components/yunshu/EntityIconPicker";
import {
  appearanceToDraft,
  DEFAULT_APPEARANCE_DRAFT,
  getAppearance,
  getCachedAppearance,
  upsertAppearance,
  type AppearanceDraft,
} from "@/lib/appearance-service";
import {
  generateDomainIdempotencyKey,
  isValidYmd,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { AuditEditNotice, DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { cn } from "@/lib/utils";
import {
  LIABILITY_TYPE_OPTIONS,
  LINK_STATUS_OPTIONS,
  formatMinorForBalanceInput,
  formatRatioToPercentInput,
  getBalanceWriteNotice,
  parseDisplayAmountToMinor,
  parsePercentToBps,
} from "./balance-service";
import { formatChineseMagnitudeHint } from "./asset-presets";

export interface LiabilityFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  liability?: Liability | null;
  dataset?: string | null;
  onClose: () => void;
  onSuccess: (summaryText: string) => void;
}

interface LiabilityFieldErrors {
  name?: string;
  principal?: string;
  billed?: string;
  unbilled?: string;
  shortTerm?: string;
  annualRate?: string;
  apr?: string;
  dueOn?: string;
}

export function LiabilityFormDialog({
  mode,
  open,
  liability,
  dataset,
  onClose,
  onSuccess,
}: LiabilityFormDialogProps) {
  const idPrefix = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const isEdit = mode === "edit";
  const previewMode = isPreview();
  const writeNotice = getBalanceWriteNotice(dataset, previewMode);
  const writeBlocked = Boolean(writeNotice?.readOnly);

  const [advancedOpen, setAdvancedOpen] = useState(true);
  const [name, setName] = useState("");
  const [liabilityType, setLiabilityType] = useState("credit_card");
  const [linkStatus, setLinkStatus] = useState("manual");
  const [currency, setCurrency] = useState("CNY");
  const [accountId, setAccountId] = useState("");
  const [principalStr, setPrincipalStr] = useState("");
  const [billedStr, setBilledStr] = useState("");
  const [unbilledKnown, setUnbilledKnown] = useState(true);
  const [unbilledStr, setUnbilledStr] = useState("");
  const [shortTermStr, setShortTermStr] = useState("");
  const [annualRateStr, setAnnualRateStr] = useState("");
  const [aprStr, setAprStr] = useState("");
  const [dueOn, setDueOn] = useState("");
  const [note, setNote] = useState("");
  const [appearance, setAppearance] = useState<AppearanceDraft>({ ...DEFAULT_APPEARANCE_DRAFT });
  const [appearanceTouched, setAppearanceTouched] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<LiabilityFieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [liveStatus, setLiveStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateDomainIdempotencyKey("account", isEdit ? "liab_edit" : "liab_create");
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      resetIdempotency();
      setFieldErrors({});
      setApiError(null);
      setLiveStatus("");
      setBusy(false);
      busyRef.current = false;
      setConfirmArchive(false);
      setAdvancedOpen(true);

      if (mode === "edit" && liability) {
        const cur = (liability.currency || "CNY").toUpperCase();
        const rawBalance =
          cur !== "CNY" && liability.original_balance_minor != null
            ? liability.original_balance_minor
            : liability.balance_minor;
        const rawShortTerm =
          cur !== "CNY" && liability.original_short_term_minor != null
            ? liability.original_short_term_minor
            : liability.short_term_minor;
        const hasBilled = liability.billed_minor != null;
        setName(liability.name);
        setLiabilityType(liability.type || "other");
        setLinkStatus(liability.link_status || "manual");
        setCurrency(cur);
        setAccountId(liability.account_id ?? "");
        setPrincipalStr(
          hasBilled || liability.link_status === "unlinked"
            ? ""
            : formatMinorForBalanceInput(rawBalance, cur),
        );
        setBilledStr(formatMinorForBalanceInput(liability.billed_minor, cur));
        setUnbilledKnown(liability.unbilled_known);
        setUnbilledStr(formatMinorForBalanceInput(liability.unbilled_minor, cur));
        setShortTermStr(formatMinorForBalanceInput(rawShortTerm, cur));
        setAnnualRateStr(formatRatioToPercentInput(liability.annual_rate));
        setAprStr(formatRatioToPercentInput(liability.apr));
        setDueOn(liability.due_on ?? "");
        setNote(liability.note ?? "");
        const cachedApp = appearanceToDraft(getCachedAppearance("liability", liability.liability_id));
        setAppearance(cachedApp);
        setAppearanceTouched(false);
        void getAppearance("liability", liability.liability_id)
          .then((loaded) => {
            if (loaded) setAppearance(appearanceToDraft(loaded));
          })
          .catch(() => {});
      } else {
        setName("");
        setLiabilityType("credit_card");
        setLinkStatus("manual");
        setCurrency("CNY");
        setAccountId("");
        setPrincipalStr("");
        setBilledStr("");
        setUnbilledKnown(true);
        setUnbilledStr("");
        setShortTermStr("");
        setAnnualRateStr("");
        setAprStr("");
        setDueOn("");
        setNote("");
        setAppearance({ ...DEFAULT_APPEARANCE_DRAFT });
        setAppearanceTouched(false);
      }
      setTimeout(() => nameInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, mode, liability]);

  const magnitudeHint = formatChineseMagnitudeHint(principalStr, currency);
  const isUnlinked = linkStatus === "unlinked";
  const isRevolvingCard = liabilityType === "credit_card" || liabilityType === "bnpl";

  const validate = () => {
    const errs: LiabilityFieldErrors = {};
    const trimmedName = name.trim();
    if (!trimmedName || [...trimmedName].length > 120) {
      errs.name = "请输入 1 到 120 个字符的负债名称";
    }

    let principalMinor: number | null = null;
    let billedMinor: number | null = null;
    let unbilledMinor: number | null = null;
    let shortTermMinor: number | null = null;

    if (!isUnlinked) {
      const pRes = parseDisplayAmountToMinor(principalStr, currency, {
        allowZero: true,
        optional: true,
        fieldLabel: "本金/当前余额",
      });
      if (!pRes.ok) errs.principal = pRes.error;
      else principalMinor = pRes.minor;

      const bRes = parseDisplayAmountToMinor(billedStr, currency, {
        allowZero: true,
        optional: true,
        fieldLabel: "已出账金额",
      });
      if (!bRes.ok) errs.billed = bRes.error;
      else billedMinor = bRes.minor;

      if (unbilledKnown) {
        const uRes = parseDisplayAmountToMinor(unbilledStr, currency, {
          allowZero: true,
          optional: true,
          fieldLabel: "未出账金额",
        });
        if (!uRes.ok) errs.unbilled = uRes.error;
        else unbilledMinor = uRes.minor;
      }

      const sRes = parseDisplayAmountToMinor(shortTermStr, currency, {
        allowZero: true,
        optional: true,
        fieldLabel: "一年内到期金额",
      });
      if (!sRes.ok) errs.shortTerm = sRes.error;
      else shortTermMinor = sRes.minor;
    }

    const annRes = parsePercentToBps(annualRateStr, { fieldLabel: "名义年利率" });
    if (!annRes.ok) errs.annualRate = annRes.error;

    const aprRes = parsePercentToBps(aprStr, { fieldLabel: "实际年化 (APR)" });
    if (!aprRes.ok) errs.apr = aprRes.error;

    const trimmedDue = dueOn.trim();
    if (trimmedDue && !isValidYmd(trimmedDue)) {
      errs.dueOn = "请填写合法的日期（YYYY-MM-DD）";
    }

    setFieldErrors(errs);
    if (errs.annualRate || errs.apr || errs.dueOn) setAdvancedOpen(true);
    if (Object.keys(errs).length > 0 || !annRes.ok || !aprRes.ok) {
      setLiveStatus("表单存在校验错误，请检查提示");
      return { ok: false as const };
    }
    return {
      ok: true as const,
      principalMinor,
      billedMinor,
      unbilledMinor,
      shortTermMinor,
      annualRateBps: annRes.bps,
      aprBps: aprRes.bps,
      dueOn: trimmedDue,
    };
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current || writeBlocked) return;
    setApiError(null);
    const v = validate();
    if (!v.ok) return;

    busyRef.current = true;
    setBusy(true);
    setLiveStatus(isEdit ? "正在保存负债修改…" : "正在创建负债…");
    try {
      if (isEdit && liability) {
        const clearFields: string[] = [];
        if (annualRateStr.trim() === "" && liability.annual_rate != null) {
          clearFields.push("annual_rate_bps");
        }
        if (aprStr.trim() === "" && liability.apr != null) {
          clearFields.push("apr_bps");
        }
        if (
          !isUnlinked &&
          shortTermStr.trim() === "" &&
          (liability.short_term_minor != null || liability.original_short_term_minor != null)
        ) {
          clearFields.push("short_term_minor");
        }
        const req: LiabilityUpdateRequest = {
          liability_id: liability.liability_id,
          idempotency_key: idempotencyKeyRef.current,
          name: name.trim(),
          type: liabilityType,
          link_status: linkStatus,
          currency,
          note: note.trim(),
          ...(accountId ? { account_id: accountId } : liability.account_id ? { account_id: "" } : {}),
          ...(!isUnlinked
            ? {
                ...(v.principalMinor != null ? { principal_minor: v.principalMinor } : {}),
                ...(v.billedMinor != null ? { billed_minor: v.billedMinor } : {}),
                unbilled_known: unbilledKnown,
                ...(unbilledKnown && v.unbilledMinor != null ? { unbilled_minor: v.unbilledMinor } : {}),
                ...(v.shortTermMinor != null ? { short_term_minor: v.shortTermMinor } : {}),
              }
            : { unbilled_known: false }),
          ...(v.annualRateBps != null ? { annual_rate_bps: v.annualRateBps } : {}),
          ...(v.aprBps != null ? { apr_bps: v.aprBps } : {}),
          ...(v.dueOn ? { due_on: v.dueOn } : liability.due_on ? { clear_due_on: true } : {}),
          ...(clearFields.length > 0 ? { clear_fields: clearFields } : {}),
        };
        const res = await BalanceSheet.updateLiability(req);
        if (appearanceTouched) {
          await upsertAppearance({
            entity_type: "liability",
            entity_id: res.liability.liability_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
        }
        const msg = `已更新负债「${res.liability.name}」`;
        setLiveStatus(msg);
        onSuccess(msg);
        onClose();
      } else {
        const req: LiabilityCreateRequest = {
          idempotency_key: idempotencyKeyRef.current,
          name: name.trim(),
          type: liabilityType,
          link_status: linkStatus,
          currency,
          note: note.trim(),
          ...(accountId ? { account_id: accountId } : {}),
          ...(!isUnlinked
            ? {
                ...(v.principalMinor != null ? { principal_minor: v.principalMinor } : {}),
                ...(v.billedMinor != null ? { billed_minor: v.billedMinor } : {}),
                unbilled_known: unbilledKnown,
                ...(unbilledKnown && v.unbilledMinor != null ? { unbilled_minor: v.unbilledMinor } : {}),
                ...(v.shortTermMinor != null ? { short_term_minor: v.shortTermMinor } : {}),
              }
            : { unbilled_known: false }),
          ...(v.annualRateBps != null ? { annual_rate_bps: v.annualRateBps } : {}),
          ...(v.aprBps != null ? { apr_bps: v.aprBps } : {}),
          ...(v.dueOn ? { due_on: v.dueOn } : {}),
        };
        const res = await BalanceSheet.createLiability(req);
        if (appearanceTouched && (appearance.icon_mode !== "auto" || appearance.icon_value)) {
          await upsertAppearance({
            entity_type: "liability",
            entity_id: res.liability.liability_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
        }
        const msg = `已新建负债「${res.liability.name}」`;
        setLiveStatus(msg);
        onSuccess(msg);
        onClose();
      }
    } catch (err) {
      const parsed = parseDomainApiError(err);
      setApiError(parsed);
      setLiveStatus(parsed.message);
      if (!parsed.retryable) resetIdempotency();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleArchive = async () => {
    if (!isEdit || !liability || busyRef.current || writeBlocked) return;
    busyRef.current = true;
    setBusy(true);
    setApiError(null);
    setLiveStatus("正在归档负债…");
    try {
      await BalanceSheet.archiveLiability(liability.liability_id);
      const msg = `已归档负债「${liability.name}」`;
      setLiveStatus(msg);
      onSuccess(msg);
      onClose();
    } catch (err) {
      const parsed = parseDomainApiError(err);
      setApiError(parsed);
      setLiveStatus(parsed.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const nameId = `${idPrefix}-liab-name`;
  const typeId = `${idPrefix}-liab-type`;
  const linkId = `${idPrefix}-liab-link`;
  const currencyId = `${idPrefix}-liab-currency`;
  const accountFieldId = `${idPrefix}-liab-account`;
  const principalId = `${idPrefix}-liab-principal`;
  const billedId = `${idPrefix}-liab-billed`;
  const unbilledKnownId = `${idPrefix}-liab-unbilled-known`;
  const unbilledId = `${idPrefix}-liab-unbilled`;
  const shortTermId = `${idPrefix}-liab-short-term`;
  const annualRateId = `${idPrefix}-liab-annual-rate`;
  const aprId = `${idPrefix}-liab-apr`;
  const dueOnId = `${idPrefix}-liab-due`;
  const noteId = `${idPrefix}-liab-note`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy}
        data-testid="liability-form-dialog"
        className="max-sm:max-h-[92svh]"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            {isEdit ? (
              <PenLine className="size-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Building2 className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {isEdit ? `编辑负债 · ${liability?.name ?? ""}` : "新建负债"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isEdit
              ? "更新负债接入状态、本金/账单余额、实际年化与到期日；未接入不会伪装成 0。"
              : "登记信用卡、花呗/白条、房贷车贷或消费贷，系统将纳入净值与偿债健康指标。"}
          </DialogDescription>
        </DialogHeader>

        <div aria-live="polite" aria-atomic="true" className="sr-only">
          {liveStatus}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
          <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto pr-1 max-sm:max-h-none max-sm:overflow-visible max-sm:pr-0">
            {writeNotice && (
              <div
                role="status"
                data-testid="liability-form-mode-notice"
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
                  writeNotice.readOnly
                    ? "border-warning/50 bg-warning-bg text-warning"
                    : "border-border bg-muted/40 text-muted-foreground",
                )}
              >
                {writeNotice.readOnly ? (
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                )}
                <span>{writeNotice.message}</span>
              </div>
            )}

            {isEdit && !writeNotice?.readOnly && <AuditEditNotice entityLabel="负债" />}
            <DomainApiErrorAlert error={apiError} />

            {/* 负债名称 */}
            <div className="flex flex-col gap-1">
              <label htmlFor={nameId} className="text-xs font-medium text-foreground">
                负债名称 <span className="text-negative">*</span>
              </label>
              <Input
                ref={nameInputRef}
                id={nameId}
                type="text"
                value={name}
                disabled={busy || writeBlocked}
                placeholder="如 招行信用卡、公积金房贷、花呗"
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? `${nameId}-err` : undefined}
                data-testid="liability-form-name"
                className="h-11 text-base sm:h-9 sm:text-xs"
                onChange={(e) => {
                  setName(e.target.value);
                  resetIdempotency();
                }}
              />
              {fieldErrors.name && (
                <p id={`${nameId}-err`} className="text-xs text-negative">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            {/* 负债类型 + 接入状态 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={typeId} className="text-xs font-medium text-foreground">
                  负债类型
                </label>
                <Select
                  value={liabilityType}
                  onValueChange={(val) => {
                    setLiabilityType(val);
                    resetIdempotency();
                  }}
                  disabled={busy || writeBlocked}
                >
                  <SelectTrigger
                    id={typeId}
                    data-testid="liability-form-type"
                    className="h-11 w-full text-base sm:h-9 sm:text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LIABILITY_TYPE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="text-xs">
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor={linkId} className="text-xs font-medium text-foreground">
                  接入状态
                </label>
                <Select
                  value={linkStatus}
                  onValueChange={(val) => {
                    setLinkStatus(val);
                    resetIdempotency();
                  }}
                  disabled={busy || writeBlocked}
                >
                  <SelectTrigger
                    id={linkId}
                    data-testid="liability-form-link-status"
                    className="h-11 w-full text-base sm:h-9 sm:text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LINK_STATUS_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="text-xs">
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 币种 + 关联账户 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={currencyId} className="text-xs font-medium text-foreground">
                  币种
                </label>
                <Select
                  value={currency}
                  onValueChange={(val) => {
                    setCurrency(val);
                    resetIdempotency();
                  }}
                  disabled={busy || writeBlocked}
                >
                  <SelectTrigger
                    id={currencyId}
                    data-testid="liability-form-currency"
                    className="h-11 w-full text-base sm:h-9 sm:text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUPPORTED_FX_CURRENCIES.map((c) => (
                      <SelectItem key={c.code} value={c.code} className="text-xs">
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor={accountFieldId} className="text-xs font-medium text-foreground">
                  关联账户（可选）
                </label>
                <AccountSelect
                  id={accountFieldId}
                  value={accountId}
                  onValueChange={(next) => {
                    setAccountId(next);
                    resetIdempotency();
                  }}
                  noneValue=""
                  noneLabel="不关联账户"
                  disabled={busy || writeBlocked}
                  data-testid="liability-form-account"
                  className="h-11 text-base sm:h-9 sm:text-xs"
                />
              </div>
            </div>

            {isUnlinked ? (
              <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
                <Plug className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>当前标记为「未接入」：云枢会将余额留空并在页面提醒「不知道 ≠ 0」，不会计作 0 元。</span>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor={principalId} className="text-xs font-medium text-foreground">
                      {isRevolvingCard ? `总本金覆盖值（可选 · ${currency}）` : `剩余本金 / 余额（${currency}）`}
                    </label>
                    <Input
                      id={principalId}
                      type="text"
                      inputMode="decimal"
                      value={principalStr}
                      disabled={busy || writeBlocked}
                      placeholder={isRevolvingCard ? "留空则按已出账+未出账合计" : "如 120000.00"}
                      aria-invalid={Boolean(fieldErrors.principal)}
                      aria-describedby={fieldErrors.principal ? `${principalId}-err` : magnitudeHint ? `${principalId}-hint` : undefined}
                      data-testid="liability-form-principal"
                      className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                      onChange={(e) => {
                        setPrincipalStr(e.target.value);
                        resetIdempotency();
                      }}
                    />
                    {magnitudeHint && (
                      <p id={`${principalId}-hint`} data-testid="liability-amount-magnitude-hint" className="num text-xs text-muted-foreground">
                        {magnitudeHint}
                      </p>
                    )}
                    {fieldErrors.principal && (
                      <p id={`${principalId}-err`} className="text-xs text-negative">
                        {fieldErrors.principal}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={shortTermId} className="text-xs font-medium text-foreground">
                      一年内到期金额（可选 · {currency}）
                    </label>
                    <Input
                      id={shortTermId}
                      type="text"
                      inputMode="decimal"
                      value={shortTermStr}
                      disabled={busy || writeBlocked}
                      placeholder="留空按非房贷余额自动估算"
                      aria-invalid={Boolean(fieldErrors.shortTerm)}
                      aria-describedby={fieldErrors.shortTerm ? `${shortTermId}-err` : undefined}
                      data-testid="liability-form-short-term"
                      className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                      onChange={(e) => {
                        setShortTermStr(e.target.value);
                        resetIdempotency();
                      }}
                    />
                    {fieldErrors.shortTerm && (
                      <p id={`${shortTermId}-err`} className="text-xs text-negative">
                        {fieldErrors.shortTerm}
                      </p>
                    )}
                  </div>
                </div>

                {/* 账单与未出账 */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor={billedId} className="text-xs font-medium text-foreground">
                      已出账单（可选 · {currency}）
                    </label>
                    <Input
                      id={billedId}
                      type="text"
                      inputMode="decimal"
                      value={billedStr}
                      disabled={busy || writeBlocked}
                      placeholder="如 4320.00"
                      aria-invalid={Boolean(fieldErrors.billed)}
                      aria-describedby={fieldErrors.billed ? `${billedId}-err` : undefined}
                      data-testid="liability-form-billed"
                      className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                      onChange={(e) => {
                        setBilledStr(e.target.value);
                        resetIdempotency();
                      }}
                    />
                    {fieldErrors.billed && (
                      <p id={`${billedId}-err`} className="text-xs text-negative">
                        {fieldErrors.billed}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={unbilledId} className="text-xs font-medium text-foreground">
                      未出账单（可选 · {currency}）
                    </label>
                    <Input
                      id={unbilledId}
                      type="text"
                      inputMode="decimal"
                      value={unbilledKnown ? unbilledStr : ""}
                      disabled={busy || writeBlocked || !unbilledKnown}
                      placeholder={unbilledKnown ? "如 2180.00" : "未勾选已知未出账"}
                      aria-invalid={Boolean(fieldErrors.unbilled)}
                      aria-describedby={fieldErrors.unbilled ? `${unbilledId}-err` : undefined}
                      data-testid="liability-form-unbilled"
                      className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                      onChange={(e) => {
                        setUnbilledStr(e.target.value);
                        resetIdempotency();
                      }}
                    />
                    {fieldErrors.unbilled && (
                      <p id={`${unbilledId}-err`} className="text-xs text-negative">
                        {fieldErrors.unbilled}
                      </p>
                    )}
                  </div>
                </div>

                <label
                  htmlFor={unbilledKnownId}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs text-foreground sm:min-h-9"
                >
                  <input
                    id={unbilledKnownId}
                    type="checkbox"
                    checked={unbilledKnown}
                    disabled={busy || writeBlocked}
                    data-testid="liability-form-unbilled-known"
                    className="size-4 accent-[var(--primary)]"
                    onChange={(e) => {
                      setUnbilledKnown(e.target.checked);
                      resetIdempotency();
                    }}
                  />
                  <span>已核对未出账金额（取消勾选时将标示「不含未出账」）</span>
                </label>
              </>
            )}

            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-auto min-h-8 w-full justify-start whitespace-normal py-1.5 text-left text-xs"
              aria-expanded={advancedOpen}
              aria-controls={`${idPrefix}-advanced`}
              data-testid="liability-form-advanced-toggle"
              onClick={() => setAdvancedOpen(!advancedOpen)}
            >
              <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0", advancedOpen && "rotate-180")} />
              更多选项（利率 / 到期日 / 图标 / 备注）
            </Button>
            {advancedOpen && (
              <div id={`${idPrefix}-advanced`} className="flex min-w-0 flex-col gap-3">
                {/* 利率 + 到期日 */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="flex flex-col gap-1">
                    <label htmlFor={annualRateId} className="text-xs font-medium text-foreground">
                      名义年利率 (%)
                    </label>
                    <Input
                      id={annualRateId}
                      type="text"
                      inputMode="decimal"
                      value={annualRateStr}
                      disabled={busy || writeBlocked}
                      placeholder="如 3.20"
                      aria-invalid={Boolean(fieldErrors.annualRate)}
                      aria-describedby={fieldErrors.annualRate ? `${annualRateId}-err` : undefined}
                      data-testid="liability-form-annual-rate"
                      className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                      onChange={(e) => {
                        setAnnualRateStr(e.target.value);
                        resetIdempotency();
                      }}
                    />
                    {fieldErrors.annualRate && (
                      <p id={`${annualRateId}-err`} className="text-xs text-negative">
                        {fieldErrors.annualRate}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={aprId} className="text-xs font-medium text-foreground">
                      实际年化 APR (%)
                    </label>
                    <Input
                      id={aprId}
                      type="text"
                      inputMode="decimal"
                      value={aprStr}
                      disabled={busy || writeBlocked}
                      placeholder="如 14.50"
                      aria-invalid={Boolean(fieldErrors.apr)}
                      aria-describedby={fieldErrors.apr ? `${aprId}-err` : undefined}
                      data-testid="liability-form-apr"
                      className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                      onChange={(e) => {
                        setAprStr(e.target.value);
                        resetIdempotency();
                      }}
                    />
                    {fieldErrors.apr && (
                      <p id={`${aprId}-err`} className="text-xs text-negative">
                        {fieldErrors.apr}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={dueOnId} className="text-xs font-medium text-foreground">
                      还款日（可选）
                    </label>
                    <Input
                      id={dueOnId}
                      type="date"
                      value={dueOn}
                      disabled={busy || writeBlocked}
                      aria-invalid={Boolean(fieldErrors.dueOn)}
                      aria-describedby={fieldErrors.dueOn ? `${dueOnId}-err` : undefined}
                      data-testid="liability-form-due-on"
                      className="num h-11 text-base sm:h-9 sm:text-xs"
                      onChange={(e) => {
                        setDueOn(e.target.value);
                        resetIdempotency();
                      }}
                    />
                    {fieldErrors.dueOn && (
                      <p id={`${dueOnId}-err`} className="text-xs text-negative">
                        {fieldErrors.dueOn}
                      </p>
                    )}
                  </div>
                </div>

                {/* 自定义负债图标 */}
                <EntityIconPicker
                  entityType="liability"
                  entityId={liability?.liability_id}
                  value={appearance}
                  previewName={name}
                  fallbackIcon={Building2}
                  preferredCategory="finance"
                  collapsible
                  disabled={busy || writeBlocked}
                  onChange={(next) => {
                    setAppearance(next);
                    setAppearanceTouched(true);
                  }}
                />

                {/* 备注 */}
                <div className="flex flex-col gap-1">
                  <label htmlFor={noteId} className="text-xs font-medium text-foreground">
                    备注说明（可选）
                  </label>
                  <textarea
                    id={noteId}
                    rows={2}
                    value={note}
                    disabled={busy || writeBlocked}
                    placeholder="如 每月 8 日自动全额还款 · 免息"
                    data-testid="liability-form-note"
                    className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:text-xs"
                    onChange={(e) => {
                      setNote(e.target.value);
                      resetIdempotency();
                    }}
                  />
                </div>
              </div>
            )}

            {/* 编辑模式软归档 */}
            {isEdit && liability && (
              <div className="rounded-lg border border-border bg-muted/20 p-3">
                {!confirmArchive ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">归档该负债</p>
                      <p className="text-xs text-muted-foreground">
                        还清或不再追踪时可软归档，保留历史负债记录与审计日志。
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy || writeBlocked}
                      onClick={() => setConfirmArchive(true)}
                      data-testid="liability-form-archive-btn"
                      className="min-h-11 text-negative hover:bg-negative-bg hover:text-negative sm:min-h-8"
                    >
                      <Archive className="size-3.5" aria-hidden="true" />
                      归档负债
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <p className="text-xs font-medium text-negative">
                      确认归档「{liability.name}」？归档后不再计入当前总负债。
                    </p>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setConfirmArchive(false)}
                        className="min-h-11 sm:min-h-8"
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={busy || writeBlocked}
                        onClick={() => void handleArchive()}
                        data-testid="liability-form-archive-confirm"
                        className="min-h-11 sm:min-h-8"
                      >
                        {busy ? "归档中…" : "确认归档"}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 pt-2 sm:justify-between">
            <Button
              type="button"
              size="default"
              variant="ghost"
              disabled={busy}
              onClick={onClose}
              className="min-h-11 sm:min-h-9"
            >
              取消
            </Button>
            <Button
              size="default"
              type="submit"
              disabled={busy || writeBlocked}
              data-testid="liability-form-submit"
              className="min-h-11 sm:min-h-9"
            >
              {busy ? "保存中…" : isEdit ? "保存修改" : "确认新建负债"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
