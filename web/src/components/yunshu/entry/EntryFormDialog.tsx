import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  CircleCheck,
  Clock,
  PenLine,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { EntryRow, WriteRequest, WriteResult } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { money } from "@/lib/format";
import { ICONS } from "@/lib/icons";
import {
  categoryCompatibleWithDirection,
  resolveCategoryIcon,
  useCategories,
} from "@/lib/categories";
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
  todayInShanghai,
  UNCATEGORIZED_VALUE,
  updateEntry,
  type EntryDirection,
  type ParsedEntryError,
} from "./entry-service";

export interface EntryFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  onClose: () => void;
  /** 编辑模式必填：待编辑的原始账目行 */
  entry?: EntryRow | null;
  /** 用于派生历史 Top 20 商户补全、商户常用分类推断与账户选项 */
  existingRows: EntryRow[];
  /** 写操作成功后回调（用于刷新列表与 aria-live 播报） */
  onSuccess: (result: WriteResult, summaryText: string) => void;
  /** 遭遇版本冲突时触发列表刷新 */
  onRefreshRequested?: () => void;
  /** 可选预填：商户名称（如从商户下钻点击「记一笔」） */
  initialMerchant?: string;
  /** 可选预填：业务日期 YYYY-MM-DD（如从日期下钻点击「记一笔」） */
  initialDate?: string;
  /** 可选预填：分类 ID */
  initialCategoryId?: string | null;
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

interface FormSnapshot {
  amountInput: string;
  direction: EntryDirection;
  businessDate: string;
  merchant: string;
  categoryValue: string;
  accountValue: string;
  note: string;
  sourceNote: string;
}

const DEFAULT_ACCOUNT_SELECT = "__default_manual__";
const KEEP_CURRENT_ACCOUNT_SELECT = "__keep_current__";

const DIRECTION_ITEMS: {
  value: EntryDirection;
  label: string;
  icon: LucideIcon;
  activeIconClass: string;
}[] = [
  { value: "expense", label: "支出", icon: ArrowUpRight, activeIconClass: "text-foreground" },
  { value: "income", label: "收入", icon: ArrowDownLeft, activeIconClass: "text-positive" },
  { value: "refund", label: "退款", icon: RotateCcw, activeIconClass: "text-info-text" },
  { value: "transfer", label: "转账", icon: ArrowLeftRight, activeIconClass: "text-foreground" },
];

function buildMerchantCategoryMap(rows: EntryRow[], validCategoryIds: Set<string>): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const name = (row.merchant_name ?? "").trim();
    const catId = row.category_id;
    if (!name || !catId || !validCategoryIds.has(catId)) continue;
    let bucket = counts.get(name);
    if (!bucket) {
      bucket = new Map<string, number>();
      counts.set(name, bucket);
    }
    bucket.set(catId, (bucket.get(catId) ?? 0) + 1);
  }
  const topMap = new Map<string, string>();
  for (const [name, bucket] of counts.entries()) {
    let bestCat = "";
    let bestCount = 0;
    for (const [catId, count] of bucket.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestCat = catId;
      }
    }
    if (bestCat) topMap.set(name, bestCat);
  }
  return topMap;
}

function offsetYmd(baseYmd: string, deltaDays: number): string {
  const [y, m, d] = baseYmd.split("-").map(Number);
  if (!y || !m || !d) return baseYmd;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * 记一笔 / 编辑账目居中弹窗（严格遵循 LAYOUT-SYSTEM-V1：size="lg" 640px）。
 * - 纯整数分提交，零浮点运算
 * - 校验错误行内展示，不弹 alert
 * - 提交中 disabled + 静态忙碌态（禁用转圈动画）
 * - 防重复提交：单次意图固定 idempotency_key，编辑字段后自动刷新
 * - 未录入时点击遮罩可直接关闭，已修改或提交中禁止误触关闭
 */
export function EntryFormDialog({
  mode,
  open,
  onClose,
  entry,
  existingRows,
  onSuccess,
  onRefreshRequested,
  initialMerchant,
  initialDate,
  initialCategoryId,
}: EntryFormDialogProps) {
  const { info } = useWorkspace();
  const { activeCategories, categories: allManagedCategories } = useCategories(info?.dataset);
  const idPrefix = useId();
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const idempotencyKeyRef = useRef<string>("");
  const directionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const categoryRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const validCategoryIds = useMemo(
    () => new Set(activeCategories.map((c) => c.category_id)),
    [activeCategories],
  );
  const accountOptions = useMemo(() => deriveAccountOptions(existingRows), [existingRows]);
  const topMerchants = useMemo(() => deriveTopMerchants(existingRows, 20), [existingRows]);
  const quickMerchants = useMemo(() => topMerchants.slice(0, 5), [topMerchants]);
  const merchantCategoryMap = useMemo(
    () => buildMerchantCategoryMap(existingRows, validCategoryIds),
    [existingRows, validCategoryIds],
  );

  const todayYmd = todayInShanghai();
  const yesterdayYmd = offsetYmd(todayYmd, -1);

  const [amountInput, setAmountInput] = useState("");
  const [direction, setDirection] = useState<EntryDirection>("expense");
  const [businessDate, setBusinessDate] = useState(() => todayInShanghai());
  const [merchant, setMerchant] = useState("");
  const [categoryValue, setCategoryValue] = useState(UNCATEGORIZED_VALUE);
  const [accountValue, setAccountValue] = useState(DEFAULT_ACCOUNT_SELECT);
  const [note, setNote] = useState("");
  const [sourceNote, setSourceNote] = useState("");
  const [showSourceDisclosure, setShowSourceDisclosure] = useState(false);
  const [categoryManuallyPicked, setCategoryManuallyPicked] = useState(false);
  const [categoryAutoSuggested, setCategoryAutoSuggested] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedEntryError | null>(null);
  const [busyIntent, setBusyIntent] = useState<"primary" | "continue" | null>(null);
  const [savedBanner, setSavedBanner] = useState("");
  const [sessionSavedCount, setSessionSavedCount] = useState(0);
  const [baseline, setBaseline] = useState<FormSnapshot>({
    amountInput: "",
    direction: "expense",
    businessDate: todayYmd,
    merchant: "",
    categoryValue: UNCATEGORIZED_VALUE,
    accountValue: DEFAULT_ACCOUNT_SELECT,
    note: "",
    sourceNote: "",
  });

  const busy = busyIntent !== null;
  const isEdit = mode === "edit";
  const isConfirmedEdit = isEdit && entry?.status === "confirmed";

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
      setBusyIntent(null);
      setShowSourceDisclosure(false);
      setSavedBanner("");
      setSessionSavedCount(0);

      if (mode === "edit" && entry) {
        const nextAmount = formatMinorForInput(entry.amount_minor);
        const dir = (entry.direction as EntryDirection) || "expense";
        const nextDir: EntryDirection = DIRECTION_OPTIONS.some((d) => d.value === dir) ? dir : "expense";
        const nextDate = entry.business_date || todayInShanghai();
        const nextMerchant = entry.merchant_name ?? "";
        const nextCat = entry.category_id ?? UNCATEGORIZED_VALUE;
        const mappedAcct = resolveAccountIdFromName(entry.account_name);
        const nextAcct = mappedAcct
          ? mappedAcct
          : entry.account_name?.trim()
            ? KEEP_CURRENT_ACCOUNT_SELECT
            : DEFAULT_ACCOUNT_SELECT;
        const nextNote = getPreviewEntryMeta(entry.entry_id, info?.dataset)?.note ?? "";

        setAmountInput(nextAmount);
        setDirection(nextDir);
        setBusinessDate(nextDate);
        setMerchant(nextMerchant);
        setCategoryValue(nextCat);
        setAccountValue(nextAcct);
        setNote(nextNote);
        setSourceNote("");
        setCategoryManuallyPicked(true);
        setCategoryAutoSuggested(false);
        setBaseline({
          amountInput: nextAmount,
          direction: nextDir,
          businessDate: nextDate,
          merchant: nextMerchant,
          categoryValue: nextCat,
          accountValue: nextAcct,
          note: nextNote,
          sourceNote: "",
        });
      } else {
        const prefillDate =
          initialDate && isValidYmd(initialDate.trim()) ? initialDate.trim() : todayInShanghai();
        const prefillMerchant = initialMerchant?.trim() ?? "";
        let prefillCat = UNCATEGORIZED_VALUE;
        let picked = false;
        let suggested = false;

        if (initialCategoryId !== undefined) {
          prefillCat =
            initialCategoryId && validCategoryIds.has(initialCategoryId)
              ? initialCategoryId
              : UNCATEGORIZED_VALUE;
          picked = true;
        } else if (prefillMerchant) {
          const inferred = merchantCategoryMap.get(prefillMerchant);
          if (inferred) {
            prefillCat = inferred;
            suggested = true;
          }
        }

        setAmountInput("");
        setDirection("expense");
        setBusinessDate(prefillDate);
        setMerchant(prefillMerchant);
        setCategoryValue(prefillCat);
        setAccountValue(DEFAULT_ACCOUNT_SELECT);
        setNote("");
        setSourceNote("");
        setCategoryManuallyPicked(picked);
        setCategoryAutoSuggested(suggested);
        setBaseline({
          amountInput: "",
          direction: "expense",
          businessDate: prefillDate,
          merchant: prefillMerchant,
          categoryValue: prefillCat,
          accountValue: DEFAULT_ACCOUNT_SELECT,
          note: "",
          sourceNote: "",
        });
      }
      setTimeout(() => amountInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [
    open,
    mode,
    entry,
    info?.dataset,
    initialMerchant,
    initialDate,
    initialCategoryId,
    merchantCategoryMap,
    validCategoryIds,
  ]);

  const resolvedCategoryId = categoryValue === UNCATEGORIZED_VALUE ? null : categoryValue;
  const resolvedAccountId =
    accountValue === DEFAULT_ACCOUNT_SELECT || accountValue === KEEP_CURRENT_ACCOUNT_SELECT ? "" : accountValue;
  const hasCustomCurrentAccount =
    mode === "edit" && Boolean(entry?.account_name?.trim()) && !resolveAccountIdFromName(entry?.account_name ?? "");

  const eligibleCategories = useMemo(
    () => activeCategories.filter((c) => categoryCompatibleWithDirection(c.kind, direction)),
    [activeCategories, direction],
  );
  const categoryGridItems = useMemo(
    () => [
      { id: UNCATEGORIZED_VALUE, name: "未归类", icon: ICONS.category.uncategorized },
      ...eligibleCategories.map((cat) => ({
        id: cat.category_id,
        name: cat.name,
        icon: resolveCategoryIcon(cat.category_id, cat.icon_key),
      })),
    ],
    [eligibleCategories],
  );
  const isCategoryDisabled = eligibleCategories.length === 0;

  const parsedAmount = useMemo(() => parseYuanToMinor(amountInput), [amountInput]);

  const isDirty =
    amountInput !== baseline.amountInput ||
    direction !== baseline.direction ||
    businessDate !== baseline.businessDate ||
    merchant !== baseline.merchant ||
    categoryValue !== baseline.categoryValue ||
    accountValue !== baseline.accountValue ||
    note !== baseline.note ||
    sourceNote !== baseline.sourceNote;

  // 编辑模式实时「修改前后对比」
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
    if (resolvedCategoryId) {
      const cat = allManagedCategories.find((c) => c.category_id === resolvedCategoryId);
      if (cat && !categoryCompatibleWithDirection(cat.kind, direction)) {
        errors.direction = `当前所选分类「${cat.name}」与「${directionLabel(direction)}」方向不匹配，请清空分类或调整交易方向`;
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

  const selectDirection = (nextDir: EntryDirection) => {
    setDirection(nextDir);
    resetIdempotency();
    if (categoryValue !== UNCATEGORIZED_VALUE) {
      const curCat = allManagedCategories.find((c) => c.category_id === categoryValue);
      if (!curCat || !categoryCompatibleWithDirection(curCat.kind, nextDir)) {
        setCategoryValue(UNCATEGORIZED_VALUE);
        setCategoryAutoSuggested(false);
      }
    }
    if (fieldErrors.direction || fieldErrors.general) {
      setFieldErrors((prev) => ({ ...prev, direction: undefined, general: undefined }));
    }
  };

  const handleDirectionKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
    if (busy) return;
    let nextIdx = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIdx = (idx + 1) % DIRECTION_ITEMS.length;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIdx = (idx - 1 + DIRECTION_ITEMS.length) % DIRECTION_ITEMS.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = DIRECTION_ITEMS.length - 1;
    }
    if (nextIdx !== -1) {
      const target = DIRECTION_ITEMS[nextIdx];
      if (!target) return;
      e.preventDefault();
      selectDirection(target.value);
      directionRefs.current[nextIdx]?.focus();
    }
  };

  const selectCategory = (nextCat: string) => {
    if (busy || isCategoryDisabled) return;
    setCategoryValue(nextCat);
    setCategoryManuallyPicked(true);
    setCategoryAutoSuggested(false);
    resetIdempotency();
    if (fieldErrors.direction || fieldErrors.general) {
      setFieldErrors((prev) => ({ ...prev, direction: undefined, general: undefined }));
    }
  };

  const handleCategoryKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
    if (busy || isCategoryDisabled) return;
    const total = categoryGridItems.length;
    let nextIdx = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIdx = (idx + 1) % total;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIdx = (idx - 1 + total) % total;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = total - 1;
    }
    if (nextIdx !== -1) {
      const target = categoryGridItems[nextIdx];
      if (!target) return;
      e.preventDefault();
      selectCategory(target.id);
      categoryRefs.current[nextIdx]?.focus();
    }
  };

  const handlePickMerchantChip = (chipName: string) => {
    if (busy) return;
    setMerchant(chipName);
    resetIdempotency();
    if (fieldErrors.merchant || fieldErrors.general) {
      setFieldErrors((prev) => ({ ...prev, merchant: undefined, general: undefined }));
    }
    if (!categoryManuallyPicked && !isCategoryDisabled) {
      const suggested = merchantCategoryMap.get(chipName);
      if (suggested) {
        setCategoryValue(suggested);
        setCategoryAutoSuggested(true);
      }
    }
  };

  const submitEntry = async (keepOpen: boolean) => {
    if (busy) return;
    setApiError(null);

    const check = validateForm();
    if (!check.ok) {
      setFieldErrors(check.errors);
      return;
    }
    setFieldErrors({});
    setBusyIntent(keepOpen ? "continue" : "primary");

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

        if (keepOpen) {
          setSessionSavedCount((c) => c + 1);
          setSavedBanner(`已加入待确认：${formatted} · ${trimmedMerchant}`);
          setAmountInput("");
          setMerchant("");
          setCategoryValue(UNCATEGORIZED_VALUE);
          setNote("");
          setSourceNote("");
          setCategoryManuallyPicked(false);
          setCategoryAutoSuggested(false);
          setFieldErrors({});
          setApiError(null);
          idempotencyKeyRef.current = generateIdempotencyKey("create");
          setBaseline({
            amountInput: "",
            direction,
            businessDate,
            merchant: "",
            categoryValue: UNCATEGORIZED_VALUE,
            accountValue,
            note: "",
            sourceNote: "",
          });
          setTimeout(() => amountInputRef.current?.focus(), 20);
        } else {
          onClose();
        }
      } else if (entry) {
        const req: WriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: entry.revision,
          amount_minor: check.minor,
          direction,
          occurred_at:
            businessDate.trim() !== entry.business_date ? `${businessDate.trim()}T12:00:00+08:00` : undefined,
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
      setBusyIntent(null);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitEntry(false);
  };

  const handleFormKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      if (!busy) {
        void submitEntry(false);
      }
    }
  };

  const amountId = `${idPrefix}-amount`;
  const amountErrId = `${idPrefix}-amount-err`;
  const dirLabelId = `${idPrefix}-direction-label`;
  const dirErrId = `${idPrefix}-direction-err`;
  const dateId = `${idPrefix}-date`;
  const dateErrId = `${idPrefix}-date-err`;
  const merchantId = `${idPrefix}-merchant`;
  const merchantErrId = `${idPrefix}-merchant-err`;
  const merchantDatalistId = `${idPrefix}-merchant-list`;
  const catLabelId = `${idPrefix}-category-label`;
  const acctId = `${idPrefix}-account`;
  const noteId = `${idPrefix}-note`;
  const sourceId = `${idPrefix}-source`;
  const sourcePanelId = `${idPrefix}-source-panel`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="lg"
        preventOutsideClose={busy || isDirty}
        data-testid={isEdit ? "entry-edit-dialog" : "entry-create-dialog"}
        className="flex max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden p-0 max-sm:pb-0"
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
        <DialogHeader className="shrink-0 flex-row items-center gap-3 border-b px-6 py-4 pr-12 max-md:pl-4">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/40 text-foreground">
            {isEdit ? (
              <PenLine className="size-4" aria-hidden="true" />
            ) : (
              <ReceiptText className="size-4" aria-hidden="true" />
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle className="text-base font-semibold text-foreground">
              {isEdit ? "编辑账目" : "记一笔"}
            </DialogTitle>
            <DialogDescription className="truncate text-xs text-muted-foreground max-md:line-clamp-2 max-md:text-balance max-md:whitespace-normal">
              {isEdit && entry
                ? `修改「${entry.merchant_name?.trim() || "未知商户"}」的记录；系统会自动保留修改历史`
                : "手动记账会先进入待确认清单，核对后再计入本月合计"}
            </DialogDescription>
          </div>
        </DialogHeader>

        <form
          id={`${idPrefix}-form`}
          onSubmit={handleSubmit}
          onKeyDown={handleFormKeyDown}
          noValidate
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4 max-md:overscroll-contain max-md:px-4">
            {/* 连续记账成功内联播报区（常驻 aria-live 容器，无内容时不占 flex gap） */}
            <div aria-live="polite" aria-atomic="true" className={savedBanner ? undefined : "sr-only"}>
              {savedBanner && (
                <div
                  role="status"
                  data-testid="entry-continue-feedback"
                  className="flex items-center justify-between gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{savedBanner}</span>
                  </span>
                  {sessionSavedCount > 0 && (
                    <span className="num shrink-0 text-[11px] font-medium">已连续记 {sessionSavedCount} 笔</span>
                  )}
                </div>
              )}
            </div>

            {/* 已确认账目编辑提示 */}
            {isConfirmedEdit && (
              <div
                role="status"
                data-testid="edit-confirmed-warning"
                className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs text-warning"
              >
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>这笔账已确认计入统计，保存修改后系统会自动留存变更记录</span>
              </div>
            )}

            {/* 后端错误提示（保留真实 YUNSHU_* 错误码） */}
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

            {/* Row 1 · 交易方向分段切换 */}
            <div className="flex flex-col gap-1.5">
              <span id={dirLabelId} className="text-xs font-medium text-foreground">
                交易方向
              </span>
              <div
                role="radiogroup"
                aria-labelledby={dirLabelId}
                aria-invalid={Boolean(fieldErrors.direction)}
                aria-describedby={fieldErrors.direction ? dirErrId : undefined}
                data-testid="entry-direction-select"
                className="grid grid-cols-4 gap-1 rounded-lg border border-border bg-muted/40 p-1"
              >
                {DIRECTION_ITEMS.map((opt, idx) => {
                  const Icon = opt.icon;
                  const active = direction === opt.value;
                  return (
                    <button
                      key={opt.value}
                      ref={(el) => {
                        directionRefs.current[idx] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={active ? 0 : -1}
                      disabled={busy}
                      data-testid={`entry-direction-${opt.value}`}
                      onClick={() => selectDirection(opt.value)}
                      onKeyDown={(e) => handleDirectionKeyDown(idx, e)}
                      className={cn(
                        "flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-sm transition-colors disabled:pointer-events-none disabled:opacity-50 max-md:h-10",
                        active
                          ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-border"
                          : "text-muted-foreground hover:bg-background/50 hover:text-foreground",
                      )}
                    >
                      <Icon
                        className={cn("size-3.5 shrink-0", active ? opt.activeIconClass : "text-muted-foreground")}
                        aria-hidden="true"
                      />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
              {fieldErrors.direction && (
                <p id={dirErrId} role="alert" className="text-xs text-negative">
                  {fieldErrors.direction}
                </p>
              )}
            </div>

            {/* Row 2 · Hero 金额输入区 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor={amountId} className="text-xs font-medium text-foreground">
                  金额（元）<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <span className="text-[11px] text-muted-foreground">
                  {parsedAmount.ok ? "精确到分 · 整数存储" : "正数，最多两位小数"}
                </span>
              </div>
              <div className="relative">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-xl font-medium text-muted-foreground select-none"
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
                    "num h-14 rounded-xl bg-muted/20 pr-4 pl-10 text-right text-3xl font-semibold md:text-3xl",
                    fieldErrors.amount && "border-negative focus-visible:border-negative focus-visible:ring-negative/30",
                  )}
                  onChange={(e) => {
                    setAmountInput(formatYuanTyping(e.target.value));
                    resetIdempotency();
                    if (fieldErrors.amount || fieldErrors.general) {
                      setFieldErrors((prev) => ({ ...prev, amount: undefined, general: undefined }));
                    }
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

            {/* Row 3 · 商户 + 业务日期 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.35fr_1fr]">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={merchantId} className="text-xs font-medium text-foreground">
                  商户 / 交易对方<span className="text-negative" aria-hidden="true"> *</span>
                </label>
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
                  className={cn("h-9 text-sm max-md:h-11", fieldErrors.merchant && "border-negative")}
                  onChange={(e) => {
                    setMerchant(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.merchant || fieldErrors.general) {
                      setFieldErrors((prev) => ({ ...prev, merchant: undefined, general: undefined }));
                    }
                  }}
                />
                <datalist id={merchantDatalistId} data-testid="entry-merchant-datalist">
                  {topMerchants.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                {!isEdit && quickMerchants.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5" aria-label="常用商户快捷填入">
                    {quickMerchants.map((name) => {
                      const active = merchant.trim() === name;
                      return (
                        <button
                          key={name}
                          type="button"
                          disabled={busy}
                          onClick={() => handlePickMerchantChip(name)}
                          className={cn(
                            "rounded-md border px-2 py-1 text-xs transition-colors disabled:pointer-events-none disabled:opacity-50 max-md:min-h-8 max-md:px-3",
                            active
                              ? "border-ring bg-muted/60 font-medium text-foreground"
                              : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                          )}
                        >
                          {name}
                        </button>
                      );
                    })}
                  </div>
                )}
                {fieldErrors.merchant && (
                  <p id={merchantErrId} role="alert" data-testid="entry-merchant-error" className="text-xs text-negative">
                    {fieldErrors.merchant}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={dateId} className="text-xs font-medium text-foreground">
                    业务日期<span className="text-negative" aria-hidden="true"> *</span>
                  </label>
                  {!isEdit && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setBusinessDate(todayYmd);
                          resetIdempotency();
                          if (fieldErrors.businessDate) {
                            setFieldErrors((prev) => ({ ...prev, businessDate: undefined }));
                          }
                        }}
                        className={cn(
                          "rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 max-md:min-h-8 max-md:px-3",
                          businessDate === todayYmd
                            ? "bg-muted text-foreground"
                            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                        )}
                      >
                        今天
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setBusinessDate(yesterdayYmd);
                          resetIdempotency();
                          if (fieldErrors.businessDate) {
                            setFieldErrors((prev) => ({ ...prev, businessDate: undefined }));
                          }
                        }}
                        className={cn(
                          "rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 max-md:min-h-8 max-md:px-3",
                          businessDate === yesterdayYmd
                            ? "bg-muted text-foreground"
                            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                        )}
                      >
                        昨天
                      </button>
                    </div>
                  )}
                </div>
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
                  className={cn("num h-9 text-sm max-md:h-11", fieldErrors.businessDate && "border-negative")}
                  onChange={(e) => {
                    setBusinessDate(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.businessDate || fieldErrors.general) {
                      setFieldErrors((prev) => ({ ...prev, businessDate: undefined, general: undefined }));
                    }
                  }}
                />
                {fieldErrors.businessDate && (
                  <p id={dateErrId} role="alert" data-testid="entry-date-error" className="text-xs text-negative">
                    {fieldErrors.businessDate}
                  </p>
                )}
              </div>
            </div>

            {/* Row 4 · 分类可视化图标选择区 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span id={catLabelId} className="text-xs font-medium text-foreground">
                  分类
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {isCategoryDisabled
                    ? `暂无${directionLabel(direction)}类分类，可在「分类 → 分类管理」新建`
                    : categoryAutoSuggested
                      ? "已按常用商户自动推荐"
                      : "点选或方向键切换"}
                </span>
              </div>
              <div
                role="radiogroup"
                aria-labelledby={catLabelId}
                aria-disabled={isCategoryDisabled}
                data-testid="entry-category-grid"
                className={cn(
                  "grid grid-cols-3 gap-2 sm:grid-cols-6",
                  isCategoryDisabled && "opacity-55",
                )}
              >
                {categoryGridItems.map((cat, idx) => {
                  const Icon = cat.icon;
                  const selected = categoryValue === cat.id;
                  return (
                    <button
                      key={cat.id}
                      ref={(el) => {
                        categoryRefs.current[idx] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={!isCategoryDisabled && selected ? 0 : -1}
                      disabled={busy || isCategoryDisabled}
                      data-testid={`entry-category-option-${cat.id}`}
                      onClick={() => selectCategory(cat.id)}
                      onKeyDown={(e) => handleCategoryKeyDown(idx, e)}
                      className={cn(
                        "flex h-8 items-center justify-center gap-1 rounded-lg border px-2 text-xs transition-colors disabled:cursor-not-allowed max-md:h-10",
                        selected
                          ? "border-ring bg-muted/50 font-medium text-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-muted/30 hover:text-foreground",
                      )}
                    >
                      <Icon
                        className={cn("size-3.5 shrink-0", selected ? "text-foreground" : "text-muted-foreground")}
                        aria-hidden="true"
                      />
                      <span className="truncate">{cat.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Row 5 · 账户 + 备注 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                    if (fieldErrors.general) {
                      setFieldErrors((prev) => ({ ...prev, general: undefined }));
                    }
                  }}
                >
                  <SelectTrigger
                    id={acctId}
                    aria-label="账户"
                    data-testid="entry-account-select"
                    className="h-9 w-full bg-card text-sm max-md:h-11"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Wallet className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="truncate">
                        <SelectValue placeholder="选择账户" />
                      </span>
                    </span>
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

              <div className="flex flex-col gap-1.5">
                <label htmlFor={noteId} className="text-xs font-medium text-foreground">
                  备注（可选）
                </label>
                <Input
                  id={noteId}
                  name="note"
                  type="text"
                  placeholder="补充消费场景、商品明细或核对说明"
                  value={note}
                  disabled={busy}
                  data-testid="entry-note-input"
                  className="h-9 text-sm max-md:h-11"
                  onChange={(e) => {
                    setNote(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.general) {
                      setFieldErrors((prev) => ({ ...prev, general: undefined }));
                    }
                  }}
                />
              </div>
            </div>

            {/* 折叠扩展：补充来源说明 / 修改原因 */}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                aria-expanded={showSourceDisclosure}
                aria-controls={sourcePanelId}
                data-testid="entry-source-toggle"
                onClick={() => setShowSourceDisclosure((v) => !v)}
                className="inline-flex w-fit items-center gap-1 rounded-md py-1 text-xs text-muted-foreground transition-colors hover:text-foreground max-md:min-h-10"
              >
                <ChevronDown
                  className={cn("size-3.5 transition-transform", showSourceDisclosure && "rotate-180")}
                  aria-hidden="true"
                />
                <span>{isEdit ? "补充修改原因" : "补充来源说明"}</span>
                {sourceNote.trim() && (
                  <span className="text-[11px] text-foreground">（已填写）</span>
                )}
              </button>
              {showSourceDisclosure && (
                <div id={sourcePanelId} className="flex flex-col gap-1.5">
                  <label htmlFor={sourceId} className="text-xs font-medium text-foreground">
                    {isEdit ? "修改原因（可选，留存历史说明）" : "来源说明（可选）"}
                  </label>
                  <Input
                    id={sourceId}
                    name="source_note"
                    type="text"
                    placeholder={isEdit ? "例如：核对纸质小票修正金额" : "可留空，或填写票据号、单据说明"}
                    value={sourceNote}
                    disabled={busy}
                    data-testid="entry-source-input"
                    className="h-9 text-sm max-md:h-11"
                    onChange={(e) => {
                      setSourceNote(e.target.value);
                      resetIdempotency();
                    }}
                  />
                </div>
              )}
            </div>

            {/* 编辑模式：修改前后对比面板 */}
            {isEdit && entry && (
              <section
                aria-label="修改前后对比"
                data-testid="entry-edit-diff"
                className="rounded-lg border border-border bg-muted/25 p-3"
              >
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">修改前后对比</span>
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
          </div>

          <DialogFooter className="shrink-0 flex-row items-center justify-between gap-2 border-t bg-background px-6 py-3 max-md:px-4 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:justify-between">
            <span className="hidden items-center gap-1.5 text-[11px] text-muted-foreground sm:inline-flex">
              <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
                ⌘↵
              </kbd>
              <span>快速保存</span>
            </span>

            {/* 手机：按钮等分铺满一行（取消 / 保存并继续 / 记一笔，主操作在最后），44px 高；
                横向内边距收到 6px：360 宽三等分约 104px，忙碌态「图标 + 正在保存…」也放得下 */}
            <div className="flex items-center gap-2 max-md:w-full">
              <Button type="button" variant="outline" size="sm" className="max-md:h-11 max-md:min-w-0 max-md:flex-1 max-md:px-1.5" disabled={busy} onClick={handleClose}>
                取消
              </Button>
              {!isEdit && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="max-md:h-11 max-md:min-w-0 max-md:flex-1 max-md:px-1.5"
                  disabled={busy}
                  aria-busy={busyIntent === "continue"}
                  data-testid="entry-form-submit-continue"
                  onClick={() => void submitEntry(true)}
                >
                  {busyIntent === "continue" && <Clock className="size-3.5" aria-hidden="true" />}
                  {busyIntent === "continue" ? "正在保存…" : "保存并继续"}
                </Button>
              )}
              <Button
                type="submit"
                size="sm"
                className="max-md:h-11 max-md:min-w-0 max-md:flex-1 max-md:px-1.5"
                disabled={busy}
                aria-busy={busyIntent === "primary"}
                data-testid="entry-form-submit"
              >
                {busyIntent === "primary" && <Clock className="size-3.5" aria-hidden="true" />}
                {busyIntent === "primary" ? "正在保存…" : isEdit ? "保存修改" : "记一笔"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
