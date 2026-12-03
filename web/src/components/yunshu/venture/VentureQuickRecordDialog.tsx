import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { ArrowDownRight, ArrowUpRight, Clock, PlusCircle } from "lucide-react";
import { Ledger, type VentureLinkWriteResult, type WriteRequest, type WriteResult } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import {
  categoryCompatibleWithDirection,
  syncCategoriesFromBackend,
  useCategories,
  type ManagedCategory,
} from "@/lib/categories";
import { money } from "@/lib/format";
import {
  invalidateRealVenturesCache,
  VENTURE_KIND_LABEL,
  type Venture,
  type VentureAttribution,
} from "@/lib/ventures";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import {
  formatMinorForInput,
  formatYuanTyping,
  generateDomainIdempotencyKey,
  isValidYmd,
  parseDomainApiError,
  parseOptionalYuanToMinor,
  todayInShanghai,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { cn } from "@/lib/utils";
import { linkVentureSubject, resolveVentureRevision } from "./venture-service";

const SUPPORTED_CURRENCIES = ["CNY", "USD", "HKD", "EUR", "GBP", "JPY"] as const;
type QuickCurrency = (typeof SUPPORTED_CURRENCIES)[number];
export type QuickDirection = "income" | "expense";

export const NO_ACCOUNT_VALUE = "__none__";
export const NO_CATEGORY_VALUE = "__none__";
const QUICK_SHARE_PRESETS = [100, 80, 60, 50, 30, 20] as const;

export interface QuickRecordPreset {
  id: string;
  label: string;
  categoryId?: string;
  defaultSource: string;
  defaultNote?: string;
}

export const EXPENSE_QUICK_PRESETS: readonly QuickRecordPreset[] = [
  {
    id: "cloud",
    label: "云服务",
    categoryId: "cat_cloud",
    defaultSource: "云服务器 / 算力",
    defaultNote: "按事业归属分摊云资源成本",
  },
  {
    id: "software",
    label: "工具软件",
    categoryId: "cat_software",
    defaultSource: "效率与开发软件",
    defaultNote: "软件授权或效率工具支出",
  },
  {
    id: "subscription",
    label: "订阅会员",
    categoryId: "cat_subscription",
    defaultSource: "会员订阅服务",
    defaultNote: "按事业使用比例分摊订阅成本",
  },
  {
    id: "transport",
    label: "差旅交通",
    categoryId: "cat_transport",
    defaultSource: "差旅交通费",
    defaultNote: "项目外出差旅或通勤",
  },
  {
    id: "other",
    label: "其他支出",
    categoryId: "cat_other",
    defaultSource: "物料 / 杂项支出",
    defaultNote: "项目一次性成本",
  },
] as const;

export const INCOME_QUICK_PRESETS: readonly QuickRecordPreset[] = [
  { id: "sponsor", label: "商单合作", defaultSource: "品牌商单合作" },
  { id: "creator", label: "创作激励", defaultSource: "平台创作激励" },
  { id: "consulting", label: "咨询服务", defaultSource: "技术 / 顾问咨询" },
  { id: "license", label: "产品授权", defaultSource: "产品授权 / 订阅收入" },
] as const;

export interface VentureQuickRecordDialogProps {
  open: boolean;
  isReal: boolean;
  ventures: Venture[];
  defaultVentureId?: string | null;
  defaultDate?: string;
  defaultDirection?: QuickDirection;
  onClose: () => void;
  onSuccess: (summaryText: string) => void | Promise<void>;
}

interface FieldErrors {
  ventureId?: string;
  amount?: string;
  date?: string;
  source?: string;
  sharePct?: string;
}

export function computeShareAttribution(shareBp: number): VentureAttribution {
  return shareBp < 10000 ? "allocated" : "direct";
}

export function computeAllocatedPreviewMinor(amountMinor: number, shareBp: number): number {
  return Math.round((amountMinor * shareBp) / 10000);
}

export function resolveCompatibleCategoryId(
  selectedCategoryId: string | null | undefined,
  direction: QuickDirection,
  activeCategories: readonly Pick<ManagedCategory, "category_id" | "kind" | "status">[],
): string | undefined {
  if (!selectedCategoryId || selectedCategoryId === NO_CATEGORY_VALUE) return undefined;
  const matched = activeCategories.find(
    (c) =>
      c.category_id === selectedCategoryId &&
      c.status === "active" &&
      categoryCompatibleWithDirection(c.kind, direction),
  );
  return matched?.category_id;
}

export interface ExecuteQuickRecordParams {
  isReal: boolean;
  isPreviewMode: boolean;
  venture: Venture;
  direction: QuickDirection;
  amountMinor: number;
  currency: QuickCurrency;
  date: string;
  accountId?: string;
  categoryId?: string;
  activeCategories: readonly Pick<ManagedCategory, "category_id" | "kind" | "status">[];
  source: string;
  sharePct: number;
  note?: string;
}

export interface ExecuteQuickRecordDeps {
  createEntry: (req: WriteRequest) => Promise<WriteResult>;
  confirmEntries: (entryIds: string[], req: WriteRequest) => Promise<WriteResult[]>;
  resolveRevision: (ventureId: string, fallbackRevision?: number) => Promise<number>;
  linkSubject: typeof linkVentureSubject;
  invalidateCache: () => void;
}

const DEFAULT_EXEC_DEPS: ExecuteQuickRecordDeps = {
  createEntry: (req) => Ledger.createEntry(req),
  confirmEntries: (entryIds, req) => Ledger.confirmEntries(entryIds, req),
  resolveRevision: (ventureId, fallbackRevision) => resolveVentureRevision(ventureId, fallbackRevision),
  linkSubject: linkVentureSubject,
  invalidateCache: invalidateRealVenturesCache,
};

export async function executeVentureQuickRecord(
  params: ExecuteQuickRecordParams,
  deps: ExecuteQuickRecordDeps = DEFAULT_EXEC_DEPS,
): Promise<{ summary: string; linkResult: VentureLinkWriteResult; resolvedCategoryId?: string }> {
  const {
    isReal,
    isPreviewMode,
    venture,
    direction,
    amountMinor,
    currency,
    date,
    accountId,
    categoryId,
    activeCategories,
    source,
    sharePct,
    note,
  } = params;

  const shareBp = sharePct * 100;
  const attribution = computeShareAttribution(shareBp);
  const role = direction === "income" ? "revenue" : "cost";
  const trimmedNote = (note ?? "").trim();
  const trimmedDate = date.trim();
  const trimmedSource = source.trim();
  const resolvedCategoryId = resolveCompatibleCategoryId(categoryId, direction, activeCategories);
  const selectedAccountId = accountId && accountId !== NO_ACCOUNT_VALUE ? accountId : undefined;

  let linkResult: VentureLinkWriteResult;
  if (isReal && !isPreviewMode) {
    const entryKey = generateDomainIdempotencyKey("venture", "quick-entry");
    const entryRes = await deps.createEntry({
      idempotency_key: entryKey,
      occurred_at: `${trimmedDate}T12:00:00+08:00`,
      amount_minor: amountMinor,
      currency,
      direction,
      ...(selectedAccountId ? { account_id: selectedAccountId } : {}),
      ...(resolvedCategoryId ? { category_id: resolvedCategoryId } : {}),
      merchant_name: trimmedSource,
      ...(trimmedNote ? { note: trimmedNote } : {}),
      status: "pending",
      reason: `事业快捷记账 · ${venture.name}`,
    });

    await deps.confirmEntries([entryRes.entry_id], {
      idempotency_key: generateDomainIdempotencyKey("venture", "quick-confirm"),
      expected_revisions: { [entryRes.entry_id]: entryRes.revision },
      reason: `事业快捷记账确认 · ${venture.name}`,
    });

    const expectedRev = await deps.resolveRevision(venture.venture_id, venture.revision);
    linkResult = await deps.linkSubject(
      venture.venture_id,
      {
        idempotency_key: generateDomainIdempotencyKey("venture", "link"),
        expected_revision: expectedRev,
        subject_kind: "entry",
        subject_id: entryRes.entry_id,
        role,
        share_bp: shareBp,
        attribution,
        ...(trimmedNote ? { note: trimmedNote } : {}),
        reason: `事业快捷记账 · ${trimmedSource}`,
      },
      { isReal: true },
    );
    deps.invalidateCache();
  } else {
    const expectedRev = await deps.resolveRevision(venture.venture_id, venture.revision);
    const demoEntryId = `ent_vquick_${Date.now().toString(36)}`;
    linkResult = await deps.linkSubject(
      venture.venture_id,
      {
        idempotency_key: generateDomainIdempotencyKey("venture", "link"),
        expected_revision: expectedRev,
        subject_kind: "entry",
        subject_id: demoEntryId,
        role,
        share_bp: shareBp,
        attribution,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      },
      {
        isReal: false,
        demoPayload: {
          subject_label: trimmedSource,
          category_id: resolvedCategoryId ?? null,
          cost_bucket: direction === "income" ? null : "one_time",
          revenue_source: direction === "income" ? trimmedSource : null,
          amount_minor: amountMinor,
          business_date: trimmedDate,
        },
      },
    );
  }

  const dirLabel = direction === "income" ? "收入" : "支出";
  const allocatedMinorVal = computeAllocatedPreviewMinor(amountMinor, shareBp);
  const sharePart =
    sharePct < 100
      ? `${sharePct}% 归属，计入 ${money(allocatedMinorVal, currency)}`
      : `${sharePct}% 归属`;
  const summary = `已记入「${venture.name}」${dirLabel} ${money(amountMinor, currency)}（${trimmedSource} · ${sharePart}）`;
  return { summary, linkResult, resolvedCategoryId };
}

export interface VentureQuickRecordFormProps {
  open: boolean;
  isReal: boolean;
  ventures: Venture[];
  defaultVentureId?: string | null;
  defaultDate?: string;
  defaultDirection?: QuickDirection;
  onClose: () => void;
  onSuccess: (summaryText: string) => void | Promise<void>;
  onDirectionChange?: (dir: QuickDirection) => void;
  onBusyChange?: (busy: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function VentureQuickRecordForm({
  open,
  isReal,
  ventures,
  defaultVentureId,
  defaultDate,
  defaultDirection,
  onClose,
  onSuccess,
  onDirectionChange,
  onBusyChange,
  onDirtyChange,
}: VentureQuickRecordFormProps) {
  const idPrefix = useId();
  const amountRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const presetFilledSourceRef = useRef<string | null>(null);
  const presetFilledNoteRef = useRef<string | null>(null);

  const { info, version } = useWorkspace();
  const { activeAccounts } = useAccounts(info?.dataset, version);
  const { activeCategories } = useCategories(info?.dataset);

  const selectableVentures = useMemo(() => {
    const nonEnded = ventures.filter((v) => v.status !== "ended");
    return nonEnded.length > 0 ? nonEnded : ventures;
  }, [ventures]);

  const [ventureId, setVentureId] = useState(() =>
    (defaultVentureId && selectableVentures.some((v) => v.venture_id === defaultVentureId)
      ? defaultVentureId
      : selectableVentures[0]?.venture_id) ?? "",
  );
  const [direction, setDirection] = useState<QuickDirection>(defaultDirection ?? "income");
  const [amountInput, setAmountInput] = useState("");
  const [currency, setCurrency] = useState<QuickCurrency>("CNY");
  const [date, setDate] = useState(() => defaultDate || todayInShanghai());
  const [accountValue, setAccountValue] = useState<string>(NO_ACCOUNT_VALUE);
  const [categoryValue, setCategoryValue] = useState<string>(NO_CATEGORY_VALUE);
  const [source, setSource] = useState("");
  const [sharePctInput, setSharePctInput] = useState("100");
  const [note, setNote] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    onDirectionChange?.(direction);
  }, [direction, onDirectionChange]);

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  useEffect(() => {
    if (open && isReal && !isPreview()) {
      void syncCategoriesFromBackend(info?.dataset);
    }
  }, [open, isReal, info?.dataset]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const initialVenture =
        (defaultVentureId && selectableVentures.some((v) => v.venture_id === defaultVentureId)
          ? defaultVentureId
          : selectableVentures[0]?.venture_id) ?? "";
      setVentureId(initialVenture);
      setDirection(defaultDirection ?? "income");
      setAmountInput("");
      setCurrency("CNY");
      setDate(defaultDate || todayInShanghai());
      setAccountValue(NO_ACCOUNT_VALUE);
      setCategoryValue(NO_CATEGORY_VALUE);
      setSource("");
      setSharePctInput("100");
      setNote("");
      presetFilledSourceRef.current = null;
      presetFilledNoteRef.current = null;
      setFieldErrors({});
      setApiError(null);
      setBusy(false);
      busyRef.current = false;
      setTimeout(() => amountRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, defaultVentureId, defaultDate, defaultDirection, selectableVentures]);

  const compatibleCategories = useMemo(
    () => activeCategories.filter((c) => categoryCompatibleWithDirection(c.kind, direction)),
    [activeCategories, direction],
  );

  // 切换收支方向或分类变更时，若当前选中分类不兼容新方向则自动重置为不指定
  useEffect(() => {
    if (categoryValue === NO_CATEGORY_VALUE) return;
    if (!compatibleCategories.some((c) => c.category_id === categoryValue)) {
      setCategoryValue(NO_CATEGORY_VALUE);
    }
  }, [compatibleCategories, categoryValue]);

  const parsedAmount = useMemo(
    () => parseOptionalYuanToMinor(amountInput, { fieldLabel: "金额" }),
    [amountInput],
  );

  const parsedSharePct = useMemo(() => {
    const trimmed = sharePctInput.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    if (!Number.isInteger(n) || n < 1 || n > 100) return null;
    return n;
  }, [sharePctInput]);

  const shareBp = parsedSharePct != null ? parsedSharePct * 100 : null;
  const allocatedPreviewMinor =
    parsedAmount.ok && parsedAmount.minor != null && shareBp != null
      ? computeAllocatedPreviewMinor(parsedAmount.minor, shareBp)
      : null;

  const isDirty = amountInput.trim() !== "" || source.trim() !== "" || note.trim() !== "";
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleDirectionChange = (nextDir: QuickDirection) => {
    if (busy || nextDir === direction) return;
    setDirection(nextDir);
    if (!resolveCompatibleCategoryId(categoryValue, nextDir, activeCategories)) {
      setCategoryValue(NO_CATEGORY_VALUE);
    }
    if (fieldErrors.source) {
      setFieldErrors((p) => ({ ...p, source: undefined }));
    }
  };

  const handleApplyPreset = (preset: QuickRecordPreset) => {
    if (busy) return;
    if (preset.categoryId) {
      const resolved = resolveCompatibleCategoryId(preset.categoryId, direction, activeCategories);
      setCategoryValue(resolved ?? NO_CATEGORY_VALUE);
    }
    const curSource = source.trim();
    if (!curSource || curSource === presetFilledSourceRef.current) {
      setSource(preset.defaultSource);
      presetFilledSourceRef.current = preset.defaultSource;
      if (fieldErrors.source) setFieldErrors((p) => ({ ...p, source: undefined }));
    }
    const curNote = note.trim();
    if (preset.defaultNote && (!curNote || curNote === presetFilledNoteRef.current)) {
      setNote(preset.defaultNote);
      presetFilledNoteRef.current = preset.defaultNote;
    }
  };

  const validate = ():
    | { ok: true; venture: Venture; amountMinor: number; sharePct: number; source: string }
    | { ok: false; errors: FieldErrors } => {
    const errors: FieldErrors = {};
    const venture = selectableVentures.find((v) => v.venture_id === ventureId);
    if (!venture) {
      errors.ventureId = "请选择要记账的事业";
    }

    const amtCheck = parseOptionalYuanToMinor(amountInput, { fieldLabel: "金额" });
    if (!amtCheck.ok) {
      errors.amount = amtCheck.error;
    } else if (amtCheck.minor == null || amtCheck.minor <= 0) {
      errors.amount = "请输入大于 0 的金额";
    }

    const trimmedDate = date.trim();
    if (!trimmedDate || !isValidYmd(trimmedDate)) {
      errors.date = "请输入有效日期（YYYY-MM-DD）";
    }

    const trimmedSource = source.trim();
    if (!trimmedSource) {
      errors.source = direction === "income" ? "请填写收入来源或客户名称" : "请填写支出商户或用途";
    }

    if (parsedSharePct == null) {
      errors.sharePct = "归属比例须为 1–100 的整数百分比";
    }

    if (
      Object.keys(errors).length > 0 ||
      !venture ||
      !amtCheck.ok ||
      amtCheck.minor == null ||
      parsedSharePct == null
    ) {
      return { ok: false, errors };
    }
    return {
      ok: true,
      venture,
      amountMinor: amtCheck.minor,
      sharePct: parsedSharePct,
      source: trimmedSource,
    };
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

    try {
      const { summary } = await executeVentureQuickRecord({
        isReal,
        isPreviewMode: isPreview(),
        venture: check.venture,
        direction,
        amountMinor: check.amountMinor,
        currency,
        date,
        accountId: accountValue,
        categoryId: categoryValue,
        activeCategories,
        source: check.source,
        sharePct: check.sharePct,
        note,
      });
      await onSuccess(summary);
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
    void submit();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  };

  const ventureSelectId = `${idPrefix}-venture`;
  const amountId = `${idPrefix}-amount`;
  const currencyId = `${idPrefix}-currency`;
  const dateId = `${idPrefix}-date`;
  const accountId = `${idPrefix}-account`;
  const categoryId = `${idPrefix}-category`;
  const sourceId = `${idPrefix}-source`;
  const shareId = `${idPrefix}-share`;
  const noteId = `${idPrefix}-note`;

  const activePresets = direction === "expense" ? EXPENSE_QUICK_PRESETS : INCOME_QUICK_PRESETS;

  return (
    <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} noValidate className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4">
        <DomainApiErrorAlert error={apiError} testId="venture-quick-api-error" />

        {/* 归属事业 + 收支方向 */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.3fr_1fr]">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={ventureSelectId} className="text-xs font-medium text-foreground">
              归属事业<span className="text-negative" aria-hidden="true"> *</span>
            </label>
            <Select
              value={ventureId}
              disabled={busy}
              onValueChange={(v) => {
                setVentureId(v);
                if (fieldErrors.ventureId) setFieldErrors((p) => ({ ...p, ventureId: undefined }));
              }}
            >
              <SelectTrigger
                id={ventureSelectId}
                size="sm"
                className={cn("h-9 w-full text-sm max-sm:data-[size=sm]:h-11", fieldErrors.ventureId && "border-negative")}
                data-testid="venture-quick-venture-select"
              >
                <SelectValue placeholder="选择事业" />
              </SelectTrigger>
              <SelectContent>
                {selectableVentures.map((v) => (
                  <SelectItem key={v.venture_id} value={v.venture_id}>
                    {v.name} · {VENTURE_KIND_LABEL[v.kind]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldErrors.ventureId && (
              <p role="alert" className="text-xs text-negative">{fieldErrors.ventureId}</p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">收支方向</span>
            <div
              role="group"
              aria-label="收支方向"
              className="grid h-9 grid-cols-2 gap-1 rounded-lg border border-border bg-muted/40 p-0.5 max-sm:h-11"
            >
              <button
                type="button"
                disabled={busy}
                aria-pressed={direction === "income"}
                data-testid="venture-quick-dir-income"
                onClick={() => handleDirectionChange("income")}
                className={cn(
                  "inline-flex h-8 items-center justify-center gap-1 rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-10",
                  direction === "income"
                    ? "bg-positive-bg text-positive shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
                收入
              </button>
              <button
                type="button"
                disabled={busy}
                aria-pressed={direction === "expense"}
                data-testid="venture-quick-dir-expense"
                onClick={() => handleDirectionChange("expense")}
                className={cn(
                  "inline-flex h-8 items-center justify-center gap-1 rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-10",
                  direction === "expense"
                    ? "bg-negative-bg text-negative shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <ArrowDownRight className="size-3.5" aria-hidden="true" />
                支出
              </button>
            </div>
          </div>
        </div>

        {/* 快捷预设模板 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            {direction === "expense" ? "常见支出预设（点按自动填充用途与兼容分类）" : "常见收入来源"}
          </span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="快捷用途预设">
            {activePresets.map((preset) => {
              const presetResolvedCat = preset.categoryId
                ? resolveCompatibleCategoryId(preset.categoryId, direction, activeCategories)
                : undefined;
              const isActivePreset =
                source.trim() === preset.defaultSource &&
                (!preset.categoryId || !presetResolvedCat || categoryValue === presetResolvedCat);
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={busy}
                  aria-pressed={isActivePreset}
                  data-testid={`venture-quick-preset-${preset.id}`}
                  onClick={() => handleApplyPreset(preset)}
                  className={cn(
                    "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-9",
                    isActivePreset
                      ? direction === "expense"
                        ? "border-negative/40 bg-negative-bg text-negative"
                        : "border-positive/40 bg-positive-bg text-positive"
                      : "border-border bg-muted/30 text-foreground hover:bg-muted/60",
                  )}
                >
                  {presetResolvedCat && (
                    <CategoryIconBadge categoryId={presetResolvedCat} size="xs" />
                  )}
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 金额 + 币种 */}
        <div className="grid grid-cols-[1.4fr_0.9fr] gap-3">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={amountId} className="text-xs font-medium text-foreground">
                金额<span className="text-negative" aria-hidden="true"> *</span>
              </label>
              <span className="num text-[11px] text-muted-foreground">
                {parsedAmount.ok && parsedAmount.minor != null ? `${parsedAmount.minor} 分` : "精确到分"}
              </span>
            </div>
            <Input
              ref={amountRef}
              id={amountId}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={amountInput}
              disabled={busy}
              placeholder="0.00"
              aria-required="true"
              aria-invalid={Boolean(fieldErrors.amount)}
              data-testid="venture-quick-amount-input"
              className={cn(
                "num h-9 max-sm:h-11 text-right text-sm max-md:text-base focus-visible:ring-2 focus-visible:ring-ring",
                fieldErrors.amount && "border-negative",
              )}
              onChange={(e) => {
                setAmountInput(formatYuanTyping(e.target.value));
                if (fieldErrors.amount) setFieldErrors((p) => ({ ...p, amount: undefined }));
              }}
              onBlur={() => {
                if (parsedAmount.ok && parsedAmount.minor != null) {
                  setAmountInput(formatMinorForInput(parsedAmount.minor));
                }
              }}
            />
            {fieldErrors.amount && (
              <p role="alert" data-testid="venture-quick-amount-error" className="text-xs text-negative">
                {fieldErrors.amount}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={currencyId} className="text-xs font-medium text-foreground">
              币种
            </label>
            <Select value={currency} disabled={busy} onValueChange={(v) => setCurrency(v as QuickCurrency)}>
              <SelectTrigger
                id={currencyId}
                size="sm"
                className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11"
                data-testid="venture-quick-currency-select"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SUPPORTED_CURRENCIES.map((cur) => (
                  <SelectItem key={cur} value={cur}>
                    {cur}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* 日期 + 账户 */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={dateId} className="text-xs font-medium text-foreground">
              发生日期<span className="text-negative" aria-hidden="true"> *</span>
            </label>
            <Input
              id={dateId}
              type="date"
              value={date}
              disabled={busy}
              aria-required="true"
              aria-invalid={Boolean(fieldErrors.date)}
              data-testid="venture-quick-date-input"
              className={cn(
                "num h-9 max-sm:h-11 text-sm max-md:text-base focus-visible:ring-2 focus-visible:ring-ring",
                fieldErrors.date && "border-negative",
              )}
              onChange={(e) => {
                setDate(e.target.value);
                if (fieldErrors.date) setFieldErrors((p) => ({ ...p, date: undefined }));
              }}
            />
            {fieldErrors.date && (
              <p role="alert" className="text-xs text-negative">{fieldErrors.date}</p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={accountId} className="text-xs font-medium text-foreground">
              入账 / 付款账户（可选）
            </label>
            <AccountSelect
              id={accountId}
              value={accountValue}
              accounts={activeAccounts}
              noneValue={NO_ACCOUNT_VALUE}
              noneLabel="不指定账户"
              placeholder="不指定账户"
              disabled={busy}
              portal={false}
              data-testid="venture-quick-account-select"
              onValueChange={setAccountValue}
            />
          </div>
        </div>

        {/* 账本分类（按方向动态过滤兼容分类） */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={categoryId} className="text-xs font-medium text-foreground">
              账本分类（可选）
            </label>
            <span className="text-[11px] text-muted-foreground" data-testid="venture-quick-category-hint">
              {compatibleCategories.length > 0
                ? `已过滤 ${compatibleCategories.length} 个${direction === "income" ? "收入" : "支出"}分类`
                : `当前无启用中的${direction === "income" ? "收入" : "支出"}分类，将不指定分类入账`}
            </span>
          </div>
          <Select
            value={categoryValue}
            disabled={busy || compatibleCategories.length === 0}
            onValueChange={setCategoryValue}
          >
            <SelectTrigger
              id={categoryId}
              size="sm"
              className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11"
              data-testid="venture-quick-category-select"
            >
              <SelectValue placeholder="不指定分类（未归类）" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_CATEGORY_VALUE}>不指定分类（未归类）</SelectItem>
              {compatibleCategories.map((cat) => (
                <SelectItem key={cat.category_id} value={cat.category_id}>
                  {cat.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* 来源/商户 + 归属比例 */}
        <div className="grid grid-cols-[1.5fr_0.8fr] gap-3 max-sm:grid-cols-1">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={sourceId} className="text-xs font-medium text-foreground">
              {direction === "income" ? "收入来源 / 客户" : "支出商户 / 用途"}
              <span className="text-negative" aria-hidden="true"> *</span>
            </label>
            <Input
              id={sourceId}
              type="text"
              value={source}
              disabled={busy}
              maxLength={100}
              placeholder={
                direction === "income"
                  ? "例如：B站创作激励、商单客户、授权收入"
                  : "例如：云主机续费、封面约稿、素材购买"
              }
              aria-required="true"
              aria-invalid={Boolean(fieldErrors.source)}
              data-testid="venture-quick-source-input"
              className={cn(
                "h-9 max-sm:h-11 text-sm max-md:text-base focus-visible:ring-2 focus-visible:ring-ring",
                fieldErrors.source && "border-negative",
              )}
              onChange={(e) => {
                setSource(e.target.value);
                if (fieldErrors.source) setFieldErrors((p) => ({ ...p, source: undefined }));
              }}
            />
            {fieldErrors.source && (
              <p role="alert" data-testid="venture-quick-source-error" className="text-xs text-negative">
                {fieldErrors.source}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={shareId} className="text-xs font-medium text-foreground">
              归属比例 (%)
            </label>
            <Input
              id={shareId}
              type="text"
              inputMode="numeric"
              value={sharePctInput}
              disabled={busy}
              placeholder="100"
              aria-invalid={Boolean(fieldErrors.sharePct)}
              data-testid="venture-quick-share-input"
              className={cn(
                "num h-9 max-sm:h-11 text-right text-sm max-md:text-base focus-visible:ring-2 focus-visible:ring-ring",
                fieldErrors.sharePct && "border-negative",
              )}
              onChange={(e) => {
                setSharePctInput(e.target.value.replace(/[^\d]/g, "").slice(0, 3));
                if (fieldErrors.sharePct) setFieldErrors((p) => ({ ...p, sharePct: undefined }));
              }}
            />
            {fieldErrors.sharePct && (
              <p role="alert" className="text-xs text-negative">{fieldErrors.sharePct}</p>
            )}
          </div>
        </div>

        {/* 快捷比例切换 + 实时折算预览 */}
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/25 p-2.5">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="快捷归属比例">
            {QUICK_SHARE_PRESETS.map((pct) => {
              const active = parsedSharePct === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  disabled={busy}
                  aria-pressed={active}
                  data-testid={`venture-quick-share-${pct}`}
                  onClick={() => {
                    setSharePctInput(String(pct));
                    if (fieldErrors.sharePct) setFieldErrors((p) => ({ ...p, sharePct: undefined }));
                  }}
                  className={cn(
                    "num inline-flex min-h-8 items-center rounded-md border px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-9",
                    active
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  {pct}%
                </button>
              );
            })}
          </div>
          <div
            data-testid="venture-quick-allocated-preview"
            className="num flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <span className="text-muted-foreground">
              {shareBp != null && shareBp < 10000
                ? `按 ${parsedSharePct}% 分摊（allocated）`
                : shareBp === 10000
                  ? "全额直归项目（direct · 100%）"
                  : "请输入 1–100 整数比例"}
            </span>
            <span
              className={cn(
                "font-semibold",
                direction === "income" ? "text-positive" : "text-negative",
              )}
            >
              {allocatedPreviewMinor != null
                ? `计入项目 ${direction === "income" ? "+" : "−"}${money(allocatedPreviewMinor, currency)}`
                : "分摊后计入：—"}
            </span>
          </div>
        </div>

        {/* 备注 */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={noteId} className="text-xs font-medium text-foreground">
            备注（可选）
          </label>
          <Textarea
            id={noteId}
            rows={2}
            value={note}
            disabled={busy}
            placeholder="补充结算周期、合同单号或分摊依据"
            data-testid="venture-quick-note-input"
            className="text-sm max-md:text-base"
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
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
          data-testid="venture-quick-submit"
        >
          {busy && <Clock className="size-3.5" aria-hidden="true" />}
          {busy ? "正在入账…" : direction === "income" ? "确认记收入" : "确认记支出"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * 事业快捷记一笔弹窗（支持收入 / 支出对称录入）：
 * - 真实模式：一次性完成「创建账本流水 → 确认入账 → 按显式 share_bp 挂载到选定事业」
 * - 演示模式：直接写入本地演示事业分摊 store，实时刷新图表与卡片
 */
export function VentureQuickRecordDialog({
  open,
  isReal,
  ventures,
  defaultVentureId,
  defaultDate,
  defaultDirection,
  onClose,
  onSuccess,
}: VentureQuickRecordDialogProps) {
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const [direction, setDirection] = useState<QuickDirection>(defaultDirection ?? "income");
  const [busy, setBusy] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setDirection(defaultDirection ?? "income");
    }
    wasOpenRef.current = open;
  }, [open, defaultDirection]);

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy || isDirty}
        data-testid="venture-quick-record-dialog"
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
            <PlusCircle
              className={cn("size-4", direction === "income" ? "text-positive" : "text-negative")}
              aria-hidden="true"
            />
            记事业收支
          </DialogTitle>
          <DialogDescription className="text-xs">
            一步记录事业收入或支出并按显式比例归属到指定项目，兼容全部账本分类。
          </DialogDescription>
        </DialogHeader>

        <VentureQuickRecordForm
          open={open}
          isReal={isReal}
          ventures={ventures}
          defaultVentureId={defaultVentureId}
          defaultDate={defaultDate}
          defaultDirection={defaultDirection}
          onClose={onClose}
          onSuccess={onSuccess}
          onDirectionChange={setDirection}
          onBusyChange={setBusy}
          onDirtyChange={setIsDirty}
        />
      </DialogContent>
    </Dialog>
  );
}
