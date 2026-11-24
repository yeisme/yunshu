import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCircle, ArrowRight, Clock, Info, RefreshCw, ShieldAlert } from "lucide-react";
import type { EntryRow, WriteRequest, WriteResult } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { money } from "@/lib/format";
import { ICONS } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
  categoryNameById,
  createEntry,
  DEFAULT_MANUAL_ACCOUNT,
  deriveAccountOptions,
  deriveTopMerchants,
  DIRECTION_OPTIONS,
  directionLabel,
  formatMinorForInput,
  formatYuanTyping,
  generateIdempotencyKey,
  getPreviewEntryMeta,
  isValidYmd,
  parseEntryApiError,
  parseYuanToMinor,
  resolveAccountIdFromName,
  resolveAccountNameFromId,
  SYSTEM_CATEGORIES,
  todayInShanghai,
  UNCATEGORIZED_VALUE,
  updateEntry,
  type EntryDirection,
  type ParsedEntryError,
} from "./entry-service";

export interface EntryFormSheetProps {
  mode: "create" | "edit";
  open: boolean;
  onClose: () => void;
  /** 编辑模式必填：待编辑的原始账目行 */
  entry?: EntryRow | null;
  /** 用于派生历史 Top 20 商户补全与账户选项 */
  existingRows: EntryRow[];
  /** 写操作成功后回调（用于刷新列表与 aria-live 播报） */
  onSuccess: (result: WriteResult, summaryText: string) => void;
  /** 遭遇版本冲突时触发列表刷新 */
  onRefreshRequested?: () => void;
}

interface FieldErrors {
  amount?: string;
  businessDate?: string;
  merchant?: string;
  direction?: string;
  general?: string;
}

interface DiffItem {
  label: string;
  before: string;
  after: string;
}

const DEFAULT_ACCOUNT_SELECT = "__default_manual__";
const KEEP_CURRENT_ACCOUNT_SELECT = "__keep_current__";

/**
 * 记一笔 / 编辑账目右侧抽屉（严格遵循 LAYOUT-SYSTEM-V1 宽度 md = 448px）。
 * - 纯整数分提交，零浮点运算
 * - 校验错误行内展示，不弹 alert
 * - 提交中 disabled + 静态忙碌态（禁用转圈动画）
 * - 防重复提交：单次意图固定 idempotency_key，编辑字段后自动刷新
 */
export function EntryFormSheet({
  mode,
  open,
  onClose,
  entry,
  existingRows,
  onSuccess,
  onRefreshRequested,
}: EntryFormSheetProps) {
  const { info } = useWorkspace();
  const idPrefix = useId();
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const idempotencyKeyRef = useRef<string>("");

  const accountOptions = useMemo(() => deriveAccountOptions(existingRows), [existingRows]);
  const topMerchants = useMemo(() => deriveTopMerchants(existingRows, 20), [existingRows]);

  const [amountInput, setAmountInput] = useState("");
  const [direction, setDirection] = useState<EntryDirection>("expense");
  const [businessDate, setBusinessDate] = useState(() => todayInShanghai());
  const [merchant, setMerchant] = useState("");
  const [categoryValue, setCategoryValue] = useState(UNCATEGORIZED_VALUE);
  const [accountValue, setAccountValue] = useState(DEFAULT_ACCOUNT_SELECT);
  const [note, setNote] = useState("");
  const [sourceNote, setSourceNote] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedEntryError | null>(null);
  const [busy, setBusy] = useState(false);

  const initialEditNote = useMemo(() => {
    if (mode !== "edit" || !entry) return "";
    return getPreviewEntryMeta(entry.entry_id, info?.dataset)?.note ?? "";
  }, [mode, entry, info?.dataset]);

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateIdempotencyKey(mode === "edit" ? "edit" : "create");
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      idempotencyKeyRef.current = generateIdempotencyKey(mode === "edit" ? "edit" : "create");
      setFieldErrors({});
      setApiError(null);
      setBusy(false);

      if (mode === "edit" && entry) {
        setAmountInput(formatMinorForInput(entry.amount_minor));
        const dir = (entry.direction as EntryDirection) || "expense";
        setDirection(DIRECTION_OPTIONS.some((d) => d.value === dir) ? dir : "expense");
        setBusinessDate(entry.business_date || todayInShanghai());
        setMerchant(entry.merchant_name ?? "");
        setCategoryValue(entry.category_id ?? UNCATEGORIZED_VALUE);
        const mappedAcct = resolveAccountIdFromName(entry.account_name);
        if (mappedAcct) {
          setAccountValue(mappedAcct);
        } else if (entry.account_name?.trim()) {
          setAccountValue(KEEP_CURRENT_ACCOUNT_SELECT);
        } else {
          setAccountValue(DEFAULT_ACCOUNT_SELECT);
        }
        setNote(getPreviewEntryMeta(entry.entry_id, info?.dataset)?.note ?? "");
        setSourceNote("");
      } else {
        setAmountInput("");
        setDirection("expense");
        setBusinessDate(todayInShanghai());
        setMerchant("");
        setCategoryValue(UNCATEGORIZED_VALUE);
        setAccountValue(DEFAULT_ACCOUNT_SELECT);
        setNote("");
        setSourceNote("");
      }
      setTimeout(() => amountInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, mode, entry, info?.dataset]);

  const resolvedCategoryId = categoryValue === UNCATEGORIZED_VALUE ? null : categoryValue;
  const resolvedAccountId =
    accountValue === DEFAULT_ACCOUNT_SELECT || accountValue === KEEP_CURRENT_ACCOUNT_SELECT ? "" : accountValue;
  const hasCustomCurrentAccount =
    mode === "edit" && Boolean(entry?.account_name?.trim()) && !resolveAccountIdFromName(entry?.account_name ?? "");

  const parsedAmount = useMemo(() => parseYuanToMinor(amountInput), [amountInput]);

  // 编辑模式实时「原值 → 新值」对比
  const diffs = useMemo<DiffItem[]>(() => {
    if (mode !== "edit" || !entry) return [];
    const out: DiffItem[] = [];
    if (parsedAmount.ok && parsedAmount.minor !== entry.amount_minor) {
      out.push({
        label: "金额",
        before: money(entry.amount_minor, entry.currency),
        after: money(parsedAmount.minor, entry.currency),
      });
    }
    if (direction !== entry.direction) {
      out.push({
        label: "方向",
        before: directionLabel(entry.direction),
        after: directionLabel(direction),
      });
    }
    if (businessDate !== entry.business_date) {
      out.push({
        label: "业务日期",
        before: entry.business_date,
        after: businessDate || "—",
      });
    }
    const origMerchant = (entry.merchant_name ?? "").trim();
    const nextMerchant = merchant.trim();
    if (nextMerchant !== origMerchant) {
      out.push({
        label: "商户",
        before: origMerchant || "未知商户",
        after: nextMerchant || "未知商户",
      });
    }
    const origCat = entry.category_id ?? null;
    if (resolvedCategoryId !== origCat) {
      out.push({
        label: "分类",
        before: entry.category_name || "未归类",
        after: categoryNameById(resolvedCategoryId),
      });
    }
    const origAcctId = resolveAccountIdFromName(entry.account_name);
    if (resolvedAccountId !== origAcctId && resolvedAccountId !== "") {
      out.push({
        label: "账户",
        before: entry.account_name || DEFAULT_MANUAL_ACCOUNT.name,
        after: resolveAccountNameFromId(resolvedAccountId, accountOptions),
      });
    }
    if (note.trim() !== initialEditNote.trim()) {
      out.push({
        label: "备注",
        before: initialEditNote.trim() || "—",
        after: note.trim() || "—",
      });
    }
    return out;
  }, [
    mode,
    entry,
    parsedAmount,
    direction,
    businessDate,
    merchant,
    resolvedCategoryId,
    resolvedAccountId,
    accountOptions,
    note,
    initialEditNote,
  ]);

  const validateForm = (): { ok: true; minor: number } | { ok: false; errors: FieldErrors } => {
    const errors: FieldErrors = {};
    const amt = parseYuanToMinor(amountInput);
    if (!amt.ok) {
      errors.amount = amt.error;
    }
    if (!businessDate.trim()) {
      errors.businessDate = "请选择业务日期";
    } else if (!isValidYmd(businessDate.trim())) {
      errors.businessDate = "业务日期格式须为 YYYY-MM-DD";
    }
    if (!merchant.trim()) {
      errors.merchant = "请填写商户名称";
    } else if (merchant.trim().length > 120) {
      errors.merchant = "商户名称不能超过 120 个字符";
    }
    if (resolvedCategoryId && direction !== "expense" && direction !== "refund") {
      const cat = SYSTEM_CATEGORIES.find((c) => c.id === resolvedCategoryId);
      if (cat && cat.kind !== direction) {
        errors.direction = `当前所选分类「${cat.name}」属于支出类，请清空分类或调整交易方向`;
      }
    }
    if (mode === "edit" && entry && diffs.length === 0 && Object.keys(errors).length === 0) {
      errors.general = "尚未修改任何字段，请调整至少一项后再保存";
    }
    if (Object.keys(errors).length > 0 || !amt.ok) {
      return { ok: false, errors };
    }
    return { ok: true, minor: amt.minor };
  };

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    setApiError(null);

    const check = validateForm();
    if (!check.ok) {
      setFieldErrors(check.errors);
      return;
    }
    setFieldErrors({});
    setBusy(true);

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateIdempotencyKey(mode === "edit" ? "edit" : "create");
    }

    try {
      const trimmedMerchant = merchant.trim();
      const trimmedNote = note.trim();
      const trimmedSource = sourceNote.trim();

      if (mode === "create") {
        const req: WriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          occurred_at: `${businessDate.trim()}T12:00:00+08:00`,
          amount_minor: check.minor,
          currency: "CNY",
          direction,
          is_refund: direction === "refund",
          merchant_name: trimmedMerchant,
          status: "pending",
          pending_reason: "missing_evidence",
          ...(resolvedAccountId ? { account_id: resolvedAccountId } : {}),
          ...(resolvedCategoryId ? { category_id: resolvedCategoryId } : {}),
          ...(trimmedNote ? { note: trimmedNote } : {}),
          ...(trimmedSource ? { reason: trimmedSource, evidence_refs: [`manual:${trimmedSource}`] } : {}),
        };
        const res = await createEntry(req, {
          dataset: info?.dataset,
          accountOptions,
          allRows: existingRows,
        });
        const formatted = money(check.minor, "CNY");
        const summary = `已记一笔 ${formatted} ${trimmedMerchant}（已加入待确认，确认后才计入合计）`;
        onSuccess(res, summary);
        onClose();
      } else if (entry) {
        const req: WriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: entry.revision,
          amount_minor: check.minor,
          direction,
          occurred_at: businessDate.trim() !== entry.business_date ? `${businessDate.trim()}T12:00:00+08:00` : undefined,
          merchant_name: trimmedMerchant,
          category_id: resolvedCategoryId ?? "",
          note: trimmedNote,
          ...(resolvedAccountId ? { account_id: resolvedAccountId } : {}),
          ...(trimmedSource ? { reason: trimmedSource } : {}),
        };
        const res = await updateEntry(entry.entry_id, req, {
          dataset: info?.dataset,
          accountOptions,
          currentRow: entry,
          allRows: existingRows,
        });
        const summary = `已更新 ${trimmedMerchant}（${money(check.minor, entry.currency)} · 第 ${res.revision} 版）`;
        onSuccess(res, summary);
        onClose();
      }
    } catch (err) {
      setApiError(parseEntryApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const amountId = `${idPrefix}-amount`;
  const amountErrId = `${idPrefix}-amount-err`;
  const dirId = `${idPrefix}-direction`;
  const dirErrId = `${idPrefix}-direction-err`;
  const dateId = `${idPrefix}-date`;
  const dateErrId = `${idPrefix}-date-err`;
  const merchantId = `${idPrefix}-merchant`;
  const merchantErrId = `${idPrefix}-merchant-err`;
  const merchantDatalistId = `${idPrefix}-merchant-list`;
  const catId = `${idPrefix}-category`;
  const acctId = `${idPrefix}-account`;
  const noteId = `${idPrefix}-note`;
  const sourceId = `${idPrefix}-source`;

  const isConfirmedEdit = mode === "edit" && entry?.status === "confirmed";
  const isEdit = mode === "edit";

  return (
    <Sheet open={open} onOpenChange={(next) => !next && handleClose()}>
      <SheetContent
        side="right"
        size="md"
        preventOutsideClose={busy}
        className="gap-0"
        data-testid={isEdit ? "entry-edit-sheet" : "entry-create-sheet"}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = openerRef.current;
          setTimeout(() => {
            if (target?.isConnected) target.focus();
            else document.getElementById("main")?.focus();
          }, 0);
        }}
      >
        <SheetHeader className="shrink-0 border-b p-6 pr-12">
          <SheetTitle className="text-base font-semibold">
            {isEdit ? "编辑账目" : "记一笔"}
          </SheetTitle>
          <SheetDescription className="text-xs">
            {isEdit && entry
              ? `${entry.entry_id} · 当前第 ${entry.revision} 版 · 提交校验 expected_revision 并写入审计链`
              : "手动补录一条账目；新账初始为待确认（pending），确认后才计入合计。"}
          </SheetDescription>
        </SheetHeader>

        <form
          id={`${idPrefix}-form`}
          onSubmit={(e) => void handleSubmit(e)}
          noValidate
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-6">
            {/* 已确认账目编辑顶部审计警告 */}
            {isConfirmedEdit && (
              <div
                role="status"
                data-testid="edit-confirmed-warning"
                className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs text-warning"
              >
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>这笔已确认，修改会留下审计记录（系统自动保存修改前后的快照哈希与版本号）。</span>
              </div>
            )}

            {/* 后端真实错误提示（保留 YUNSHU_* 错误码，绝不吞错） */}
            {apiError && (
              <div
                role="alert"
                data-testid="entry-form-api-error"
                className="flex flex-col gap-2 rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span className="leading-relaxed">{apiError.message}</span>
                </div>
                {apiError.isRevisionConflict && onRefreshRequested && (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onRefreshRequested();
                        onClose();
                      }}
                    >
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      刷新最新数据
                    </Button>
                  </div>
                )}
              </div>
            )}

            {fieldErrors.general && (
              <div
                role="alert"
                data-testid="entry-form-general-error"
                className="flex items-start gap-2 rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{fieldErrors.general}</span>
              </div>
            )}

            {/* 1. 金额（千分位输入，单位元，纯整数转分提交） */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor={amountId} className="text-xs font-medium text-foreground">
                  金额（元）<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <span className="num text-[11px] text-muted-foreground">
                  {parsedAmount.ok ? `将以 ${parsedAmount.minor} 分提交` : "正数，最多两位小数"}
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
                  ref={amountInputRef}
                  id={amountId}
                  name="amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={amountInput}
                  disabled={busy}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.amount)}
                  aria-describedby={fieldErrors.amount ? amountErrId : undefined}
                  data-testid="entry-amount-input"
                  className={cn(
                    "num h-10 pl-7 text-right text-base font-semibold",
                    fieldErrors.amount && "border-negative focus-visible:ring-negative/40",
                  )}
                  onChange={(e) => {
                    setAmountInput(formatYuanTyping(e.target.value));
                    resetIdempotency();
                    if (fieldErrors.amount) setFieldErrors((prev) => ({ ...prev, amount: undefined }));
                  }}
                  onBlur={() => {
                    const check = parseYuanToMinor(amountInput);
                    if (check.ok) {
                      setAmountInput(formatMinorForInput(check.minor));
                    }
                  }}
                />
              </div>
              {fieldErrors.amount && (
                <p id={amountErrId} role="alert" data-testid="entry-amount-error" className="text-xs text-negative">
                  {fieldErrors.amount}
                </p>
              )}
            </div>

            {/* 2. 收支方向 + 业务日期（并排省首屏） */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={dirId} className="text-xs font-medium text-foreground">
                  交易方向
                </label>
                <Select
                  value={direction}
                  disabled={busy}
                  onValueChange={(v) => {
                    const nextDir = v as EntryDirection;
                    setDirection(nextDir);
                    resetIdempotency();
                    if (nextDir !== "expense" && nextDir !== "refund" && resolvedCategoryId) {
                      setCategoryValue(UNCATEGORIZED_VALUE);
                    }
                    if (fieldErrors.direction) setFieldErrors((prev) => ({ ...prev, direction: undefined }));
                  }}
                >
                  <SelectTrigger
                    id={dirId}
                    aria-label="交易方向"
                    aria-invalid={Boolean(fieldErrors.direction)}
                    aria-describedby={fieldErrors.direction ? dirErrId : undefined}
                    data-testid="entry-direction-select"
                    className="h-9 w-full bg-card text-sm"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DIRECTION_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="text-sm">
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldErrors.direction && (
                  <p id={dirErrId} role="alert" className="text-xs text-negative">
                    {fieldErrors.direction}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={dateId} className="text-xs font-medium text-foreground">
                  业务日期（北京时间）<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Input
                  id={dateId}
                  name="business_date"
                  type="date"
                  value={businessDate}
                  disabled={busy}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.businessDate)}
                  aria-describedby={fieldErrors.businessDate ? dateErrId : undefined}
                  data-testid="entry-date-input"
                  className={cn("num h-9 text-sm", fieldErrors.businessDate && "border-negative")}
                  onChange={(e) => {
                    setBusinessDate(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.businessDate) setFieldErrors((prev) => ({ ...prev, businessDate: undefined }));
                  }}
                />
                {fieldErrors.businessDate && (
                  <p id={dateErrId} role="alert" data-testid="entry-date-error" className="text-xs text-negative">
                    {fieldErrors.businessDate}
                  </p>
                )}
              </div>
            </div>

            {/* 3. 商户（带历史 Top 20 商户 datalist 自动补全） */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor={merchantId} className="text-xs font-medium text-foreground">
                  商户 / 交易对方<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                {topMerchants.length > 0 && (
                  <span className="text-[11px] text-muted-foreground">
                    支持历史 Top {topMerchants.length} 商户补全
                  </span>
                )}
              </div>
              <Input
                id={merchantId}
                name="merchant"
                type="text"
                list={merchantDatalistId}
                placeholder="例如：腾讯云、星巴克、盒马鲜生"
                value={merchant}
                disabled={busy}
                aria-required="true"
                aria-invalid={Boolean(fieldErrors.merchant)}
                aria-describedby={fieldErrors.merchant ? merchantErrId : undefined}
                data-testid="entry-merchant-input"
                className={cn("h-9 text-sm", fieldErrors.merchant && "border-negative")}
                onChange={(e) => {
                  setMerchant(e.target.value);
                  resetIdempotency();
                  if (fieldErrors.merchant) setFieldErrors((prev) => ({ ...prev, merchant: undefined }));
                }}
              />
              <datalist id={merchantDatalistId} data-testid="entry-merchant-datalist">
                {topMerchants.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              {fieldErrors.merchant && (
                <p id={merchantErrId} role="alert" data-testid="entry-merchant-error" className="text-xs text-negative">
                  {fieldErrors.merchant}
                </p>
              )}
            </div>

            {/* 4. 分类（下拉，图标 + 名称） */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={catId} className="text-xs font-medium text-foreground">
                分类
              </label>
              <Select
                value={categoryValue}
                disabled={busy}
                onValueChange={(v) => {
                  setCategoryValue(v);
                  resetIdempotency();
                  if (fieldErrors.direction) setFieldErrors((prev) => ({ ...prev, direction: undefined }));
                }}
              >
                <SelectTrigger
                  id={catId}
                  aria-label="分类"
                  data-testid="entry-category-select"
                  className="h-9 w-full bg-card text-sm"
                >
                  <SelectValue placeholder="选择分类" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNCATEGORIZED_VALUE} className="text-sm">
                    <span className="inline-flex items-center gap-2">
                      <ICONS.category.uncategorized className="size-4 text-muted-foreground" aria-hidden="true" />
                      <span>未归类</span>
                    </span>
                  </SelectItem>
                  {SYSTEM_CATEGORIES.map((cat) => {
                    const Icon = cat.icon;
                    return (
                      <SelectItem key={cat.id} value={cat.id} className="text-sm">
                        <span className="inline-flex items-center gap-2">
                          <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
                          <span>{cat.name}</span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            {/* 5. 账户（下拉） */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={acctId} className="text-xs font-medium text-foreground">
                账户
              </label>
              <Select
                value={accountValue}
                disabled={busy}
                onValueChange={(v) => {
                  setAccountValue(v);
                  resetIdempotency();
                }}
              >
                <SelectTrigger
                  id={acctId}
                  aria-label="账户"
                  data-testid="entry-account-select"
                  className="h-9 w-full bg-card text-sm"
                >
                  <SelectValue placeholder="选择账户" />
                </SelectTrigger>
                <SelectContent>
                  {hasCustomCurrentAccount && entry?.account_name && (
                    <SelectItem value={KEEP_CURRENT_ACCOUNT_SELECT} className="text-sm">
                      {entry.account_name}（保持原账户）
                    </SelectItem>
                  )}
                  {accountOptions.map((acct) => (
                    <SelectItem
                      key={acct.id || DEFAULT_ACCOUNT_SELECT}
                      value={acct.id || DEFAULT_ACCOUNT_SELECT}
                      className="text-sm"
                    >
                      {acct.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* 6. 备注（多行，可选） */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={noteId} className="text-xs font-medium text-foreground">
                备注（可选）
              </label>
              <Textarea
                id={noteId}
                name="note"
                rows={2}
                placeholder="补充消费场景、商品明细或核对说明"
                value={note}
                disabled={busy}
                data-testid="entry-note-input"
                className="min-h-16 resize-none text-sm"
                onChange={(e) => {
                  setNote(e.target.value);
                  resetIdempotency();
                }}
              />
            </div>

            {/* 7. 来源说明（新增）或修改原因（编辑） */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={sourceId} className="text-xs font-medium text-foreground">
                {isEdit ? "修改原因（可选，写入审计记录）" : "来源说明（可选）"}
              </label>
              <Input
                id={sourceId}
                name="source_note"
                type="text"
                placeholder={isEdit ? "例如：核对纸质小票修正金额" : "手动录入时可留空，或填票据/单据号"}
                value={sourceNote}
                disabled={busy}
                data-testid="entry-source-input"
                className="h-9 text-sm"
                onChange={(e) => {
                  setSourceNote(e.target.value);
                  resetIdempotency();
                }}
              />
            </div>

            {/* 编辑模式：原值 → 新值实时对比面板 */}
            {isEdit && entry && (
              <section
                aria-label="修改对比"
                data-testid="entry-edit-diff"
                className="rounded-lg border border-border bg-muted/25 p-3"
              >
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">原值 → 新值对比</span>
                  <span className="num text-[11px] text-muted-foreground">
                    {diffs.length > 0 ? `共 ${diffs.length} 项变更` : "暂无变更"}
                  </span>
                </div>
                {diffs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">调整上方任意字段后，这里会实时展示修改前后对比。</p>
                ) : (
                  <ul className="divide-y divide-border/70 text-xs">
                    {diffs.map((d) => (
                      <li key={d.label} className="flex items-center justify-between gap-2 py-1.5">
                        <span className="shrink-0 text-muted-foreground">{d.label}</span>
                        <span className="num flex min-w-0 items-center gap-1.5 text-right">
                          <span className="truncate text-muted-foreground line-through">{d.before}</span>
                          <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="truncate font-medium text-foreground">{d.after}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* 新增模式：待确认语义提示 */}
            {!isEdit && (
              <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
                <Info className="mt-0.5 size-4 shrink-0 text-info-text" aria-hidden="true" />
                <span>新记账目会以「待确认」状态入账，需在待确认队列确认后才计入本月支出与近 30 天合计。</span>
              </div>
            )}
          </div>

          <SheetFooter className="shrink-0 flex-row items-center justify-end gap-2 border-t bg-background p-4">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={handleClose}>
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={busy}
              aria-busy={busy}
              data-testid="entry-form-submit"
            >
              {busy && <Clock className="size-3.5" aria-hidden="true" />}
              {busy ? "正在提交…" : isEdit ? "保存修改" : "记一笔（入待确认）"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
