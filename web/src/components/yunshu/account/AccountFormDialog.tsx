import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Clock, Landmark, PenLine } from "@/lib/ink-icons";
import type { AccountSnapshot, AccountWriteRequest, AccountWriteResult } from "@/mygo";
import { useWorkspace } from "@/lib/go";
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
  generateDomainIdempotencyKey,
  isValidCurrencyCode,
  isValidYmd,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import {
  AuditEditNotice,
  DomainApiErrorAlert,
  EditDiffPreview,
  type DiffRow,
} from "@/components/yunshu/shared/FormFeedback";
import {
  ACCOUNT_TYPE_OPTIONS,
  accountTypeLabel,
  createAccount,
  updateAccount,
  type AccountTypeValue,
} from "./account-service";
import {
  appearanceToDraft,
  DEFAULT_APPEARANCE_DRAFT,
  getAppearance,
  getCachedAppearance,
  upsertAppearance,
  type AppearanceDraft,
} from "@/lib/appearance-service";
import {
  CARD_NETWORK_OPTIONS,
  cardNetworkLabel,
  suggestCardNetwork,
} from "@/lib/card-networks";
import { EntityIconPicker } from "@/components/yunshu/EntityIconPicker";
import { BankCardPreview } from "./BankCardPreview";
import { InstitutionCombobox } from "./InstitutionCombobox";

export interface AccountFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  account?: AccountSnapshot | null;
  existingAccounts: AccountSnapshot[];
  onClose: () => void;
  onSuccess: (result: AccountWriteResult, summaryText: string) => void;
  onRefreshRequested?: () => void;
}

interface FieldErrors {
  name?: string;
  accountType?: string;
  currency?: string;
  last4?: string;
  openedOn?: string;
  general?: string;
}

interface FormBaseline {
  name: string;
  accountType: AccountTypeValue;
  institution: string;
  cardNetwork: string;
  currency: string;
  last4: string;
  openedOn: string;
  reason: string;
  appearance: AppearanceDraft;
}

/**
 * 新建 / 编辑账户居中弹窗（遵循 LAYOUT-SYSTEM-V1：size="md" 448px）。
 * - 校验错误行内展示，文案具体
 * - 编辑已确认账户顶部提示「会留下审计记录」+ 实时修改前后对比
 * - 携带固定 idempotency_key 与 expected_revision，防重复提交
 * - Enter 提交、Esc 取消、关闭精确归还焦点
 */
export function AccountFormDialog({
  mode,
  open,
  account,
  existingAccounts,
  onClose,
  onSuccess,
  onRefreshRequested,
}: AccountFormDialogProps) {
  const { info } = useWorkspace();
  const idPrefix = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [name, setName] = useState("");
  const [accountType, setAccountType] = useState<AccountTypeValue>("bank");
  const [institution, setInstitution] = useState("");
  const [cardNetwork, setCardNetwork] = useState("unionpay");
  const [cardNetworkTouched, setCardNetworkTouched] = useState(false);
  const [currency, setCurrency] = useState("CNY");
  const [last4, setLast4] = useState("");
  const [openedOn, setOpenedOn] = useState("");
  const [reason, setReason] = useState("");
  const [appearance, setAppearance] = useState<AppearanceDraft>({ ...DEFAULT_APPEARANCE_DRAFT });
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);
  const [baseline, setBaseline] = useState<FormBaseline>({
    name: "",
    accountType: "bank",
    institution: "",
    cardNetwork: "unionpay",
    currency: "CNY",
    last4: "",
    openedOn: "",
    reason: "",
    appearance: { ...DEFAULT_APPEARANCE_DRAFT },
  });

  const isEdit = mode === "edit";

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateDomainIdempotencyKey("account", isEdit ? "edit" : "create");
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      idempotencyKeyRef.current = generateDomainIdempotencyKey("account", mode === "edit" ? "edit" : "create");
      setFieldErrors({});
      setApiError(null);
      setBusy(false);
      busyRef.current = false;

      if (mode === "edit" && account) {
        const nextType = ACCOUNT_TYPE_OPTIONS.some((o) => o.value === account.account_type)
          ? (account.account_type as AccountTypeValue)
          : "other";
        const cachedApp = appearanceToDraft(getCachedAppearance("account", account.account_id));
        const nextSnap: FormBaseline = {
          name: account.name,
          accountType: nextType,
          institution: account.institution ?? "",
          cardNetwork: account.card_network ?? "",
          currency: account.currency || "CNY",
          last4: account.last4 ?? "",
          openedOn: account.opened_on ?? "",
          reason: "",
          appearance: cachedApp,
        };
        setName(nextSnap.name);
        setAccountType(nextSnap.accountType);
        setInstitution(nextSnap.institution);
        setCardNetwork(nextSnap.cardNetwork);
        setCardNetworkTouched(true);
        setCurrency(nextSnap.currency);
        setLast4(nextSnap.last4);
        setOpenedOn(nextSnap.openedOn);
        setReason("");
        setAppearance(cachedApp);
        setBaseline(nextSnap);
        void getAppearance("account", account.account_id)
          .then((loaded) => {
            if (!loaded) return;
            const draft = appearanceToDraft(loaded);
            setAppearance(draft);
            setBaseline((prev) => ({ ...prev, appearance: draft }));
          })
          .catch(() => {});
      } else {
        const defaultNet = suggestCardNetwork("bank", "CNY");
        const nextSnap: FormBaseline = {
          name: "",
          accountType: "bank",
          institution: "",
          cardNetwork: defaultNet,
          currency: "CNY",
          last4: "",
          openedOn: "",
          reason: "",
          appearance: { ...DEFAULT_APPEARANCE_DRAFT },
        };
        setName("");
        setAccountType("bank");
        setInstitution("");
        setCardNetwork(defaultNet);
        setCardNetworkTouched(false);
        setCurrency("CNY");
        setLast4("");
        setOpenedOn("");
        setReason("");
        setAppearance({ ...DEFAULT_APPEARANCE_DRAFT });
        setBaseline(nextSnap);
      }
      setTimeout(() => nameInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, mode, account]);

  const appearanceDirty =
    appearance.icon_mode !== baseline.appearance.icon_mode ||
    appearance.icon_value !== baseline.appearance.icon_value ||
    appearance.card_style !== baseline.appearance.card_style;

  const isDirty =
    name !== baseline.name ||
    accountType !== baseline.accountType ||
    institution !== baseline.institution ||
    cardNetwork !== baseline.cardNetwork ||
    currency !== baseline.currency ||
    last4 !== baseline.last4 ||
    openedOn !== baseline.openedOn ||
    reason !== baseline.reason ||
    appearanceDirty;

  const diffs = useMemo<DiffRow[]>(() => {
    if (!isEdit || !account) return [];
    const out: DiffRow[] = [];
    if (name.trim() !== account.name) {
      out.push({ label: "账户名称", before: account.name, after: name.trim() || "—" });
    }
    if (accountType !== account.account_type) {
      out.push({
        label: "账户类型",
        before: accountTypeLabel(account.account_type),
        after: accountTypeLabel(accountType),
      });
    }
    if (institution.trim() !== (account.institution ?? "")) {
      out.push({
        label: "所属机构",
        before: account.institution ?? "—",
        after: institution.trim() || "—",
      });
    }
    if (cardNetwork.trim() !== (account.card_network ?? "")) {
      out.push({
        label: "卡组织",
        before: cardNetworkLabel(account.card_network),
        after: cardNetworkLabel(cardNetwork),
      });
    }
    if (currency.trim().toUpperCase() !== account.currency) {
      out.push({
        label: "币种",
        before: account.currency,
        after: currency.trim().toUpperCase(),
      });
    }
    if (last4.trim() !== (account.last4 ?? "")) {
      out.push({
        label: "卡号尾号",
        before: account.last4 ? `•••• ${account.last4}` : "—",
        after: last4.trim() ? `•••• ${last4.trim()}` : "—",
      });
    }
    if (openedOn.trim() !== (account.opened_on ?? "")) {
      out.push({
        label: "开户日期",
        before: account.opened_on ?? "—",
        after: openedOn.trim() || "—",
      });
    }
    return out;
  }, [isEdit, account, name, accountType, institution, cardNetwork, currency, last4, openedOn]);

  const validate = (): FieldErrors => {
    const errors: FieldErrors = {};
    const trimmedName = name.trim();
    if (!trimmedName) {
      errors.name = "请填写账户名称，例如「招商银行储蓄卡」或「支付宝」";
    } else if (Array.from(trimmedName).length > 120) {
      errors.name = "账户名称不能超过 120 个字符";
    } else {
      const dup = existingAccounts.find(
        (a) =>
          a.name.trim() === trimmedName &&
          (!isEdit || a.account_id !== account?.account_id),
      );
      if (dup) {
        errors.name = `已存在同名账户「${dup.name}」，请换一个易于区分的名称`;
      }
    }

    if (!ACCOUNT_TYPE_OPTIONS.some((o) => o.value === accountType)) {
      errors.accountType = "请选择有效的账户类型";
    }

    const cur = currency.trim().toUpperCase();
    if (!isValidCurrencyCode(cur)) {
      errors.currency = "请选择有效的 3 位币种代码（如 CNY、USD）";
    }

    const trimmedLast4 = last4.trim();
    if (trimmedLast4 && !/^\d{4}$/.test(trimmedLast4)) {
      errors.last4 = "卡号尾号必须为 4 位纯数字（如 6218），无尾号请留空";
    }

    const trimmedOpened = openedOn.trim();
    if (trimmedOpened && !isValidYmd(trimmedOpened)) {
      errors.openedOn = "开户日期格式须为 YYYY-MM-DD";
    }

    if (isEdit && account && diffs.length === 0 && !appearanceDirty && Object.keys(errors).length === 0) {
      errors.general = "尚未修改任何字段，请调整至少一项后再保存";
    }
    return errors;
  };

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const submit = async () => {
    if (busyRef.current || busy) return;
    setApiError(null);
    const errors = validate();
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    setBusy(true);
    busyRef.current = true;

    if (!idempotencyKeyRef.current) {
      resetIdempotency();
    }

    try {
      const trimmedName = name.trim();
      const trimmedInst = institution.trim();
      const trimmedNet = cardNetwork.trim();
      const trimmedLast4 = last4.trim();
      const trimmedOpened = openedOn.trim();
      const trimmedReason = reason.trim();
      const upperCurrency = currency.trim().toUpperCase();

      const hasCustomAppearance =
        appearance.icon_mode !== "auto" ||
        Boolean(appearance.icon_value.trim()) ||
        appearance.card_style !== "auto";

      if (!isEdit) {
        const req: AccountWriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          name: trimmedName,
          account_type: accountType,
          currency: upperCurrency,
          ...(trimmedInst ? { institution: trimmedInst } : {}),
          ...(trimmedNet ? { card_network: trimmedNet } : {}),
          ...(trimmedLast4 ? { last4: trimmedLast4 } : {}),
          ...(trimmedOpened ? { opened_on: trimmedOpened } : {}),
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        };
        const res = await createAccount(req, info?.dataset);
        if (hasCustomAppearance) {
          await upsertAppearance({
            entity_type: "account",
            entity_id: res.account.account_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
        }
        onSuccess(
          res,
          `已新建账户「${res.account.name}」（${accountTypeLabel(res.account.account_type)} · ${res.account.currency} · 审计 ${res.audit_id}）`,
        );
        onClose();
      } else if (account) {
        if (diffs.length === 0 && appearanceDirty) {
          await upsertAppearance({
            entity_type: "account",
            entity_id: account.account_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
          onSuccess(
            {
              account_id: account.account_id,
              status: account.status,
              revision: account.revision,
              audit_id: "",
              after_hash: "",
              event_hash: "",
              change_id: "",
              change_seq: 0,
              occurred_at: new Date().toISOString(),
              idempotent_replay: false,
              account,
            },
            `已更新账户「${account.name}」的图标与卡面外观`,
          );
          onClose();
          return;
        }
        const req: AccountWriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: account.revision,
          ...(trimmedName !== account.name ? { name: trimmedName } : {}),
          ...(accountType !== account.account_type ? { account_type: accountType } : {}),
          ...(upperCurrency !== account.currency ? { currency: upperCurrency } : {}),
          ...(trimmedInst !== (account.institution ?? "")
            ? trimmedInst
              ? { institution: trimmedInst }
              : { clear_institution: true }
            : {}),
          ...(trimmedNet !== (account.card_network ?? "")
            ? trimmedNet
              ? { card_network: trimmedNet }
              : { clear_card_network: true }
            : {}),
          ...(trimmedLast4 !== (account.last4 ?? "")
            ? trimmedLast4
              ? { last4: trimmedLast4 }
              : { clear_last4: true }
            : {}),
          ...(trimmedOpened !== (account.opened_on ?? "")
            ? trimmedOpened
              ? { opened_on: trimmedOpened }
              : { clear_opened_on: true }
            : {}),
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        };
        const res = await updateAccount(account.account_id, req, info?.dataset);
        if (appearanceDirty) {
          await upsertAppearance({
            entity_type: "account",
            entity_id: account.account_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
        }
        onSuccess(
          res,
          `已更新账户「${res.account.name}」（第 ${res.revision} 版 · 审计 ${res.audit_id}）`,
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

  const nameId = `${idPrefix}-name`;
  const nameErrId = `${idPrefix}-name-err`;
  const typeId = `${idPrefix}-type`;
  const instId = `${idPrefix}-inst`;
  const networkId = `${idPrefix}-network`;
  const currencyId = `${idPrefix}-currency`;
  const last4Id = `${idPrefix}-last4`;
  const last4ErrId = `${idPrefix}-last4-err`;
  const openedId = `${idPrefix}-opened`;
  const openedErrId = `${idPrefix}-opened-err`;
  const reasonId = `${idPrefix}-reason`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy || isDirty}
        data-testid={isEdit ? "account-edit-dialog" : "account-create-dialog"}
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
            {isEdit ? (
              <PenLine className="size-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Landmark className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {isEdit ? `编辑账户 · ${account?.name ?? ""}` : "新建账户"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isEdit
              ? "修改账户名称、机构、卡组织或外观后将同步到账本与订阅下拉选项，并写入审计日志。"
              : "新增后即可用于记账与订阅扣费绑定，同步写入本地账本与审计链。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4">
            {isEdit && account && (
              <AuditEditNotice
                entityLabel="账户"
                revision={account.revision}
                testId="account-edit-audit-notice"
              />
            )}

            <DomainApiErrorAlert
              error={apiError}
              testId="account-form-api-error"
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
                data-testid="account-form-general-error"
                className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
              >
                {fieldErrors.general}
              </p>
            )}

            {/* 实时银行卡 / 账户卡面预览 */}
            <BankCardPreview
              name={name}
              institution={institution}
              accountType={accountType}
              currency={currency}
              last4={last4}
              cardNetwork={cardNetwork}
              appearance={appearance}
              disabled={busy}
              onCardStyleChange={(nextStyle) => {
                setAppearance((prev) => ({ ...prev, card_style: nextStyle }));
                if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
              }}
            />

            {/* 账户名称 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={nameId} className="text-xs font-medium text-foreground">
                账户名称<span className="text-negative" aria-hidden="true"> *</span>
              </label>
              <Input
                ref={nameInputRef}
                id={nameId}
                value={name}
                maxLength={120}
                disabled={busy}
                placeholder="例如：招商银行储蓄卡、工商银行信用卡"
                aria-required="true"
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? nameErrId : undefined}
                data-testid="account-name-input"
                className={cn("h-9 text-sm max-sm:h-11", fieldErrors.name && "border-negative")}
                onChange={(e) => {
                  setName(e.target.value);
                  resetIdempotency();
                  if (fieldErrors.name || fieldErrors.general) {
                    setFieldErrors((p) => ({ ...p, name: undefined, general: undefined }));
                  }
                }}
              />
              {fieldErrors.name && (
                <p id={nameErrId} role="alert" data-testid="account-name-error" className="text-xs text-negative">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            {/* 账户类型 + 币种 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={typeId} className="text-xs font-medium text-foreground">
                  账户类型<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Select
                  value={accountType}
                  disabled={busy}
                  onValueChange={(v) => {
                    const nextType = v as AccountTypeValue;
                    setAccountType(nextType);
                    if (!isEdit && !cardNetworkTouched) {
                      setCardNetwork(suggestCardNetwork(nextType, currency));
                    }
                    resetIdempotency();
                    if (fieldErrors.accountType || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, accountType: undefined, general: undefined }));
                    }
                  }}
                >
                  <SelectTrigger id={typeId} size="sm" className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11" data-testid="account-type-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ACCOUNT_TYPE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={currencyId} className="text-xs font-medium text-foreground">
                  币种<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Select
                  value={currency}
                  disabled={busy}
                  onValueChange={(v) => {
                    setCurrency(v);
                    if (!isEdit && !cardNetworkTouched) {
                      setCardNetwork(suggestCardNetwork(accountType, v));
                    }
                    resetIdempotency();
                    if (fieldErrors.currency || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, currency: undefined, general: undefined }));
                    }
                  }}
                >
                  <SelectTrigger id={currencyId} size="sm" className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11" data-testid="account-currency-select">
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

            {/* 所属机构（可搜索组合框） + 卡组织 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={instId} className="text-xs font-medium text-foreground">
                  所属机构（可选）
                </label>
                <InstitutionCombobox
                  id={instId}
                  value={institution}
                  disabled={busy}
                  data-testid="account-institution-input"
                  onChange={(next) => {
                    setInstitution(next);
                    resetIdempotency();
                    if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
                  }}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={networkId} className="text-xs font-medium text-foreground">
                  卡组织（可选）
                </label>
                <Select
                  value={cardNetwork || "__none__"}
                  disabled={busy}
                  onValueChange={(v) => {
                    setCardNetwork(v === "__none__" ? "" : v);
                    setCardNetworkTouched(true);
                    resetIdempotency();
                    if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
                  }}
                >
                  <SelectTrigger
                    id={networkId}
                    size="sm"
                    className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11"
                    data-testid="account-card-network-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CARD_NETWORK_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value || "__none__"} value={opt.value || "__none__"}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 卡号尾号 + 开户日期 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={last4Id} className="text-xs font-medium text-foreground">
                  卡号尾号 4 位（可选）
                </label>
                <Input
                  id={last4Id}
                  inputMode="numeric"
                  maxLength={4}
                  value={last4}
                  disabled={busy}
                  placeholder="例如：6218"
                  aria-invalid={Boolean(fieldErrors.last4)}
                  aria-describedby={fieldErrors.last4 ? last4ErrId : undefined}
                  data-testid="account-last4-input"
                  className={cn("num h-9 text-sm max-sm:h-11", fieldErrors.last4 && "border-negative")}
                  onChange={(e) => {
                    setLast4(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.last4 || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, last4: undefined, general: undefined }));
                    }
                  }}
                />
                {fieldErrors.last4 && (
                  <p id={last4ErrId} role="alert" data-testid="account-last4-error" className="text-xs text-negative">
                    {fieldErrors.last4}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={openedId} className="text-xs font-medium text-foreground">
                  开户日期（可选）
                </label>
                <Input
                  id={openedId}
                  type="date"
                  value={openedOn}
                  disabled={busy}
                  aria-invalid={Boolean(fieldErrors.openedOn)}
                  aria-describedby={fieldErrors.openedOn ? openedErrId : undefined}
                  data-testid="account-opened-input"
                  className={cn("num h-9 text-sm max-sm:h-11", fieldErrors.openedOn && "border-negative")}
                  onChange={(e) => {
                    setOpenedOn(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.openedOn || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, openedOn: undefined, general: undefined }));
                    }
                  }}
                />
                {fieldErrors.openedOn && (
                  <p id={openedErrId} role="alert" className="text-xs text-negative">
                    {fieldErrors.openedOn}
                  </p>
                )}
              </div>
            </div>

            {/* 折叠式图标外观定制器 */}
            <EntityIconPicker
              entityType="account"
              entityId={account?.account_id}
              value={appearance}
              previewName={institution.trim() ? `${institution.trim()} ${name.trim()}` : name.trim()}
              fallbackIcon={Landmark}
              preferredCategory="finance"
              collapsible
              disabled={busy}
              onChange={(next) => {
                setAppearance(next);
                if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
              }}
            />

            {/* 审计备注 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                审计备注（可选）
              </label>
              <Input
                id={reasonId}
                value={reason}
                disabled={busy}
                placeholder="例如：补充工资卡尾号"
                data-testid="account-reason-input"
                className="h-9 text-sm max-sm:h-11"
                onChange={(e) => {
                  setReason(e.target.value);
                  resetIdempotency();
                }}
              />
            </div>

            {isEdit && account && <EditDiffPreview diffs={diffs} testId="account-edit-diff" />}
          </div>

          <DialogFooter className="shrink-0 border-t bg-popover px-6 py-3">
            <Button type="button" variant="outline" size="sm" className="max-sm:h-11" disabled={busy} onClick={handleClose}>
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              className="max-sm:h-11"
              disabled={busy}
              aria-busy={busy}
              data-testid="account-form-submit"
            >
              {busy && <Clock className="size-3.5" aria-hidden="true" />}
              {busy ? "正在保存…" : isEdit ? "保存修改" : "创建账户"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
