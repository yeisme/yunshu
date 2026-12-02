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
  ArrowRightLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  CircleCheck,
  Clock,
  FileText,
  Paperclip,
  PenLine,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ScanText,
  ShieldAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  FX,
  Importer,
  type AttachmentItem,
  type EntryRow,
  type EntrySettlementInput,
  type FXDateRateResult,
  type ReceiptOCRResult,
  type WriteRequest,
  type WriteResult,
} from "@/mygo";
import { useWorkspace } from "@/lib/go";
import {
  computeEffectiveRateLabel,
  convertMinorBigInt,
  currencyExponent,
  currencySymbol,
  ENTRY_CURRENCY_OPTIONS,
  formatCurrencyAmount,
  formatCurrencyTyping,
  formatRate,
  hasCnySettlement,
  parseDecimalRate,
  parseMinorAmount,
} from "@/lib/fx";
import {
  categoryCompatibleWithDirection,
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
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import {
  attachEntityEvidence,
  EMPTY_MEMO_DRAFT,
  EntityMemoFields,
  EvidenceGallery,
  EvidencePasteDropzone,
  evidenceRoleLabel,
  fileToBase64,
  formatEvidenceError,
  formatEvidenceSize,
  getEntityMemo,
  isMemoDraftEmpty,
  listEntityEvidence,
  memoToDraft,
  normalizeEntityMemoInput,
  normalizeMimeType,
  upsertEntityMemo,
  validateEvidenceFile,
  type EntityMemoDraft,
  type QueuedEvidenceFile,
  type QueuedEvidenceInput,
} from "@/components/yunshu/evidence";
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
  generateIdempotencyKey,
  getPreviewEntryMeta,
  isValidYmd,
  parseEntryApiError,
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
  /** 可选预填：全局 ⌘⇧V 快捷粘贴带入的截图/凭证文件 */
  initialPastedFile?: File | null;
  /** 无文件但需自动展开并高亮凭证粘贴区（提示「按 ⌘V 直接粘贴截图」） */
  autoFocusEvidence?: boolean;
}

type SettlementChoice = "actual_billed" | "fx_snapshot" | "skip";

interface FieldErrors {
  amount?: string;
  businessDate?: string;
  merchant?: string;
  direction?: string;
  account?: string;
  settlementCny?: string;
  settlementDate?: string;
  settlementRate?: string;
  settlementRateRef?: string;
  general?: string;
}

interface DiffItem {
  label: string;
  before: string;
  after: string;
}

interface FormSnapshot {
  amountInput: string;
  currency: string;
  direction: EntryDirection;
  businessDate: string;
  merchant: string;
  categoryValue: string;
  accountValue: string;
  note: string;
  sourceNote: string;
  settlementChoice: SettlementChoice;
  settlementCnyInput: string;
  settlementDateInput: string;
  settlementNoteInput: string;
  settlementRateInput: string;
  settlementRateRefInput: string;
}

const DEFAULT_ACCOUNT_STORAGE_KEY = "yunshu.default_account_id";

function readDefaultAccountPreference(): string {
  try {
    return localStorage.getItem(DEFAULT_ACCOUNT_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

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

export interface ReceiptOcrFormState {
  amountInput: string;
  currency: string;
  currencyManualOverride: boolean;
  merchant: string;
  businessDate: string;
  dateManuallyEdited: boolean;
  defaultUntouchedDate: string;
}

export type ReceiptOcrFieldLabel = "币种" | "金额" | "商户" | "日期";

export interface ReceiptOcrPrefillPatch {
  nextCurrency?: string;
  nextAmountInput?: string;
  nextMerchant?: string;
  nextBusinessDate?: string;
  filledFields: ReceiptOcrFieldLabel[];
  skippedFields: ReceiptOcrFieldLabel[];
}

/** 仅允许对 PNG / JPEG / WebP / HEIC 等图片凭证触发离线 OCR（跳过 PDF）。 */
export function isOcrRecognizableImage(
  item: Pick<QueuedEvidenceFile, "mimeType" | "file">,
): boolean {
  if (item.mimeType === "application/pdf") return false;
  if (item.mimeType.startsWith("image/")) return true;
  return /\.(png|jpe?g|webp|heic|heif)$/i.test(item.file.name || "");
}

/** 将本地凭证图片转换为 Data URL，供离线 Apple Vision OCR 使用（不出本机）。 */
export async function receiptFileToDataUrl(file: File): Promise<string> {
  const base64 = await fileToBase64(file);
  const mime = normalizeMimeType(file.type, file.name) || file.type || "image/png";
  return `data:${mime};base64,${base64}`;
}

/** 纯整数 BigInt 格式化收据识别到的最小单位金额（兼容 JPY 零小数与 CNY/USD 两位小数）。 */
export function formatReceiptMinorForInput(amountMinor: number, currency = "CNY"): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return "";
  const upper = currency.trim().toUpperCase() || "CNY";
  const exp = currencyExponent(upper) ?? 2;
  const bi = BigInt(amountMinor);
  if (exp === 0) {
    return bi.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  const base = 10n ** BigInt(exp);
  const intPart = bi / base;
  const fracPart = (bi % base).toString().padStart(exp, "0");
  const intFormatted = intPart.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${intFormatted}.${fracPart}`;
}

/**
 * 严格「仅填空白」预填规则：
 * - 绝不覆盖用户已输入或手动修改的金额、币种、商户、业务日期
 * - 绝不自动提交或跳过待确认队列
 */
export function applyReceiptOcrBlankOnly(
  current: ReceiptOcrFormState,
  ocr: ReceiptOCRResult,
): ReceiptOcrPrefillPatch {
  const filledFields: ReceiptOcrFieldLabel[] = [];
  const skippedFields: ReceiptOcrFieldLabel[] = [];
  if (!ocr.supported) {
    return { filledFields, skippedFields };
  }

  let nextCurrency: string | undefined;
  const ocrCur = (ocr.currency ?? "").trim().toUpperCase();
  const isSupportedCur =
    ocrCur !== "" && ENTRY_CURRENCY_OPTIONS.some((opt) => opt.code === ocrCur);
  if (isSupportedCur) {
    if (!current.currencyManualOverride) {
      if (ocrCur !== current.currency) {
        nextCurrency = ocrCur;
        filledFields.push("币种");
      }
    } else if (ocrCur !== current.currency) {
      skippedFields.push("币种");
    }
  }

  let nextAmountInput: string | undefined;
  if (
    ocr.amount_minor != null &&
    Number.isSafeInteger(ocr.amount_minor) &&
    ocr.amount_minor > 0
  ) {
    if (!current.amountInput.trim()) {
      const amountCurrency = isSupportedCur ? ocrCur : (nextCurrency ?? current.currency);
      const formatted = formatReceiptMinorForInput(ocr.amount_minor, amountCurrency);
      if (formatted) {
        nextAmountInput = formatted;
        filledFields.push("金额");
      }
    } else {
      skippedFields.push("金额");
    }
  }

  let nextMerchant: string | undefined;
  const ocrMerchant = (ocr.merchant_name ?? "").trim();
  if (ocrMerchant) {
    if (!current.merchant.trim()) {
      nextMerchant = ocrMerchant;
      filledFields.push("商户");
    } else {
      skippedFields.push("商户");
    }
  }

  let nextBusinessDate: string | undefined;
  const ocrDate = (ocr.occurred_date ?? "").trim();
  if (ocrDate && isValidYmd(ocrDate)) {
    const canFillDate =
      !current.businessDate.trim() ||
      !current.dateManuallyEdited ||
      (current.defaultUntouchedDate !== "" &&
        !current.dateManuallyEdited &&
        current.businessDate === current.defaultUntouchedDate);
    if (canFillDate) {
      if (ocrDate !== current.businessDate) {
        nextBusinessDate = ocrDate;
        filledFields.push("日期");
      }
    } else if (ocrDate !== current.businessDate) {
      skippedFields.push("日期");
    }
  }

  return {
    nextCurrency,
    nextAmountInput,
    nextMerchant,
    nextBusinessDate,
    filledFields,
    skippedFields,
  };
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
  initialPastedFile = null,
  autoFocusEvidence = false,
}: EntryFormDialogProps) {
  const { info, version } = useWorkspace();
  const { items: allAccounts, reload: reloadAccounts } = useAccounts(info?.dataset, version);
  const { activeCategories, categories: allManagedCategories } = useCategories(info?.dataset);
  const idPrefix = useId();
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const evidenceSectionRef = useRef<HTMLDivElement | null>(null);
  const consumedInitialFileRef = useRef<File | null>(null);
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
  const [currency, setCurrency] = useState("CNY");
  const [currencyManualOverride, setCurrencyManualOverride] = useState(false);
  const [dateManuallyEdited, setDateManuallyEdited] = useState(false);
  const [direction, setDirection] = useState<EntryDirection>("expense");
  const [businessDate, setBusinessDate] = useState(() => todayInShanghai());
  const [merchant, setMerchant] = useState("");
  const [categoryValue, setCategoryValue] = useState(UNCATEGORIZED_VALUE);
  const [accountValue, setAccountValue] = useState("");
  const [accountSwitchHint, setAccountSwitchHint] = useState("");
  const [note, setNote] = useState("");
  const [sourceNote, setSourceNote] = useState("");
  const [showSourceDisclosure, setShowSourceDisclosure] = useState(false);
  const [showEvidenceSection, setShowEvidenceSection] = useState(false);
  const [evidenceAutoHighlight, setEvidenceAutoHighlight] = useState(false);
  const [initialEvidenceError, setInitialEvidenceError] = useState<string | null>(null);
  const [queuedFiles, setQueuedFiles] = useState<QueuedEvidenceFile[]>([]);
  const [ocrAutoEnabled, setOcrAutoEnabled] = useState(true);
  const [ocrDismissed, setOcrDismissed] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrResult, setOcrResult] = useState<ReceiptOCRResult | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [ocrSummaryNote, setOcrSummaryNote] = useState("");
  const defaultUntouchedDateRef = useRef<string>(todayYmd);
  const ocrRequestSeqRef = useRef(0);
  const ocrProcessedTempIdsRef = useRef<Set<string>>(new Set());
  const isOpenRef = useRef(open);
  isOpenRef.current = open;
  const [editAttachments, setEditAttachments] = useState<AttachmentItem[]>([]);
  const [memoDraft, setMemoDraft] = useState<EntityMemoDraft>(() => ({ ...EMPTY_MEMO_DRAFT, tags: [] }));
  const [memoBaseline, setMemoBaseline] = useState<EntityMemoDraft>(() => ({ ...EMPTY_MEMO_DRAFT, tags: [] }));
  const [categoryManuallyPicked, setCategoryManuallyPicked] = useState(false);
  const [categoryAutoSuggested, setCategoryAutoSuggested] = useState(false);

  // 多币种人民币结算面板状态（仅非 CNY 记账时显示）
  const [settlementChoice, setSettlementChoice] = useState<SettlementChoice>("actual_billed");
  const [settlementCnyInput, setSettlementCnyInput] = useState("");
  const [settlementDateInput, setSettlementDateInput] = useState("");
  const [settlementNoteInput, setSettlementNoteInput] = useState("");
  const [settlementRateInput, setSettlementRateInput] = useState("");
  const [settlementRateRefInput, setSettlementRateRefInput] = useState("");
  const [dateRateResult, setDateRateResult] = useState<FXDateRateResult | null>(null);
  const [dateRateLoading, setDateRateLoading] = useState(false);
  const [dateRateError, setDateRateError] = useState<string | null>(null);

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedEntryError | null>(null);
  const [busyIntent, setBusyIntent] = useState<"primary" | "continue" | null>(null);
  const [savedBanner, setSavedBanner] = useState("");
  const [sessionSavedCount, setSessionSavedCount] = useState(0);
  const [baseline, setBaseline] = useState<FormSnapshot>({
    amountInput: "",
    currency: "CNY",
    direction: "expense",
    businessDate: todayYmd,
    merchant: "",
    categoryValue: UNCATEGORIZED_VALUE,
    accountValue: "",
    note: "",
    sourceNote: "",
    settlementChoice: "actual_billed",
    settlementCnyInput: "",
    settlementDateInput: "",
    settlementNoteInput: "",
    settlementRateInput: "",
    settlementRateRefInput: "",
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

  const clearQueuedFiles = () => {
    setQueuedFiles((prev) => {
      for (const q of prev) {
        if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
      }
      return [];
    });
  };

  const resetOcrState = () => {
    ocrRequestSeqRef.current += 1;
    ocrProcessedTempIdsRef.current.clear();
    setOcrBusy(false);
    setOcrResult(null);
    setOcrError(null);
    setOcrSummaryNote("");
    setOcrDismissed(false);
  };

  const latestOcrContextRef = useRef({
    formState: {
      amountInput,
      currency,
      currencyManualOverride,
      merchant,
      businessDate,
      dateManuallyEdited,
      defaultUntouchedDate: defaultUntouchedDateRef.current,
    } satisfies ReceiptOcrFormState,
    allAccounts,
    resolvedAccountId: accountValue.trim(),
    categoryManuallyPicked,
    eligibleCategoriesCount: 0,
    merchantCategoryMap,
  });
  latestOcrContextRef.current = {
    formState: {
      amountInput,
      currency,
      currencyManualOverride,
      merchant,
      businessDate,
      dateManuallyEdited,
      defaultUntouchedDate: defaultUntouchedDateRef.current,
    },
    allAccounts,
    resolvedAccountId: accountValue.trim(),
    categoryManuallyPicked,
    eligibleCategoriesCount: activeCategories.filter((c) => categoryCompatibleWithDirection(c.kind, direction)).length,
    merchantCategoryMap,
  };

  const runReceiptOcr = async (target: QueuedEvidenceFile) => {
    if (isEdit || !isOcrRecognizableImage(target)) return;
    ocrProcessedTempIdsRef.current.add(target.tempId);
    const seq = ++ocrRequestSeqRef.current;
    setOcrDismissed(false);
    setOcrBusy(true);
    setOcrError(null);
    setOcrSummaryNote("");
    try {
      const dataUrl = await receiptFileToDataUrl(target.file);
      const res = await Importer.recognizeReceiptBase64(dataUrl);
      if (seq !== ocrRequestSeqRef.current || !isOpenRef.current) return;
      setOcrResult(res);
      if (!res.supported) {
        setOcrSummaryNote("");
        return;
      }

      const live = latestOcrContextRef.current;
      const patch = applyReceiptOcrBlankOnly(live.formState, res);

      if (patch.nextCurrency) {
        setCurrency(patch.nextCurrency);
        if (live.resolvedAccountId) {
          const curAcct = live.allAccounts.find((a) => a.account_id === live.resolvedAccountId);
          if (curAcct && curAcct.currency.toUpperCase() !== patch.nextCurrency) {
            setAccountValue("");
            setAccountSwitchHint(
              `已自动切换为 ${patch.nextCurrency} 默认手工账户（原账户币种为 ${curAcct.currency}）`,
            );
          }
        }
      }
      if (patch.nextAmountInput) {
        setAmountInput(patch.nextAmountInput);
        setFieldErrors((prev) => ({ ...prev, amount: undefined, general: undefined }));
      }
      if (patch.nextMerchant) {
        setMerchant(patch.nextMerchant);
        setFieldErrors((prev) => ({ ...prev, merchant: undefined, general: undefined }));
        if (!live.categoryManuallyPicked && live.eligibleCategoriesCount > 0) {
          const suggested = live.merchantCategoryMap.get(patch.nextMerchant);
          if (suggested) {
            setCategoryValue(suggested);
            setCategoryAutoSuggested(true);
          }
        }
      }
      if (patch.nextBusinessDate) {
        setBusinessDate(patch.nextBusinessDate);
        setFieldErrors((prev) => ({ ...prev, businessDate: undefined, general: undefined }));
      }
      if (patch.filledFields.length > 0) {
        resetIdempotency();
      }

      if (patch.filledFields.length > 0 && patch.skippedFields.length > 0) {
        setOcrSummaryNote(
          `已填入空白字段：${patch.filledFields.join("、")}（保留已填：${patch.skippedFields.join("、")}）`,
        );
      } else if (patch.filledFields.length > 0) {
        setOcrSummaryNote(`已填入空白字段：${patch.filledFields.join("、")}`);
      } else if (patch.skippedFields.length > 0) {
        setOcrSummaryNote(`已有手工内容未覆盖（${patch.skippedFields.join("、")}）`);
      } else {
        setOcrSummaryNote("未提取到可填充的空白字段，可继续手动录入");
      }
    } catch (err) {
      if (seq !== ocrRequestSeqRef.current || !isOpenRef.current) return;
      setOcrResult(null);
      setOcrError(
        err instanceof Error && err.message
          ? err.message.replace(/^YUNSHU_[A-Z_]+:\s*/, "")
          : "本地识别失败，请手动核对录入",
      );
    } finally {
      if (seq === ocrRequestSeqRef.current) {
        setOcrBusy(false);
      }
    }
  };

  const enqueueInitialFile = (file: File) => {
    if (consumedInitialFileRef.current === file) return;
    consumedInitialFileRef.current = file;
    setShowEvidenceSection(true);
    setEvidenceAutoHighlight(false);
    const check = validateEvidenceFile(file);
    if (!check.ok) {
      setInitialEvidenceError(`${file.name || "剪贴板文件"}：${check.error}`);
      return;
    }
    setInitialEvidenceError(null);
    const previewUrl = check.mimeType !== "application/pdf" ? URL.createObjectURL(file) : null;
    setQueuedFiles((prev) => [
      ...prev,
      {
        tempId: `q_init_${Date.now()}_${prev.length}`,
        file,
        mimeType: check.mimeType,
        role: "receipt",
        caption: "",
        previewUrl,
      },
    ]);
  };

  useEffect(() => {
    if (!open && wasOpenRef.current) {
      clearQueuedFiles();
      resetOcrState();
      setEvidenceAutoHighlight(false);
      setInitialEvidenceError(null);
      consumedInitialFileRef.current = null;
      wasOpenRef.current = false;
      return;
    }
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      idempotencyKeyRef.current = generateIdempotencyKey(mode === "edit" ? "edit" : "create");
      consumedInitialFileRef.current = null;
      setFieldErrors({});
      setApiError(null);
      setBusyIntent(null);
      setShowSourceDisclosure(false);
      setShowEvidenceSection(false);
      setEvidenceAutoHighlight(false);
      setInitialEvidenceError(null);
      clearQueuedFiles();
      resetOcrState();
      setEditAttachments([]);
      setMemoDraft({ ...EMPTY_MEMO_DRAFT, tags: [] });
      setMemoBaseline({ ...EMPTY_MEMO_DRAFT, tags: [] });
      setSavedBanner("");
      setSessionSavedCount(0);
      setAccountSwitchHint("");
      setDateRateResult(null);
      setDateRateError(null);

      if (mode === "edit" && entry) {
        const entryCur = (entry.currency || "CNY").toUpperCase();
        const nextAmount = formatMinorForInput(entry.amount_minor, entryCur);
        const dir = (entry.direction as EntryDirection) || "expense";
        const nextDir: EntryDirection = DIRECTION_OPTIONS.some((d) => d.value === dir) ? dir : "expense";
        const nextDate = entry.business_date || todayInShanghai();
        const nextMerchant = entry.merchant_name ?? "";
        const nextCat = entry.category_id ?? UNCATEGORIZED_VALUE;
        const matchedAcct = allAccounts.find(
          (a) => a.name === entry.account_name || a.account_id === entry.account_name,
        );
        const mappedAcct = matchedAcct?.account_id ?? resolveAccountIdFromName(entry.account_name);
        const nextNote = getPreviewEntryMeta(entry.entry_id, info?.dataset)?.note ?? "";

        setAmountInput(nextAmount);
        setCurrency(entryCur);
        setCurrencyManualOverride(true);
        setDateManuallyEdited(true);
        defaultUntouchedDateRef.current = "";
        setDirection(nextDir);
        setBusinessDate(nextDate);
        setMerchant(nextMerchant);
        setCategoryValue(nextCat);
        setAccountValue(mappedAcct);
        setNote(nextNote);
        setSourceNote("");
        setSettlementChoice("actual_billed");
        setSettlementCnyInput("");
        setSettlementDateInput("");
        setSettlementNoteInput("");
        setSettlementRateInput("");
        setSettlementRateRefInput("");
        setCategoryManuallyPicked(true);
        setCategoryAutoSuggested(false);
        setBaseline({
          amountInput: nextAmount,
          currency: entryCur,
          direction: nextDir,
          businessDate: nextDate,
          merchant: nextMerchant,
          categoryValue: nextCat,
          accountValue: mappedAcct,
          note: nextNote,
          sourceNote: "",
          settlementChoice: "actual_billed",
          settlementCnyInput: "",
          settlementDateInput: "",
          settlementNoteInput: "",
          settlementRateInput: "",
          settlementRateRefInput: "",
        });
      } else {
        const hasInitialDate = Boolean(initialDate && isValidYmd(initialDate.trim()));
        const prefillDate = hasInitialDate ? initialDate!.trim() : todayInShanghai();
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

        const storedDefaultId = readDefaultAccountPreference();
        const defaultAcct = storedDefaultId
          ? allAccounts.find((a) => a.account_id === storedDefaultId && a.status === "active")
          : undefined;
        const initialAcctId = defaultAcct ? defaultAcct.account_id : storedDefaultId;
        const initialCur =
          defaultAcct && ENTRY_CURRENCY_OPTIONS.some((c) => c.code === defaultAcct.currency)
            ? defaultAcct.currency
            : "CNY";

        setAmountInput("");
        setCurrency(initialCur);
        setCurrencyManualOverride(false);
        setDateManuallyEdited(hasInitialDate);
        defaultUntouchedDateRef.current = hasInitialDate ? "" : prefillDate;
        setDirection("expense");
        setBusinessDate(prefillDate);
        setMerchant(prefillMerchant);
        setCategoryValue(prefillCat);
        setAccountValue(initialAcctId);
        setNote("");
        setSourceNote("");
        setSettlementChoice("actual_billed");
        setSettlementCnyInput("");
        setSettlementDateInput("");
        setSettlementNoteInput("");
        setSettlementRateInput("");
        setSettlementRateRefInput("");
        setCategoryManuallyPicked(picked);
        setCategoryAutoSuggested(suggested);
        setBaseline({
          amountInput: "",
          currency: initialCur,
          direction: "expense",
          businessDate: prefillDate,
          merchant: prefillMerchant,
          categoryValue: prefillCat,
          accountValue: initialAcctId,
          note: "",
          sourceNote: "",
          settlementChoice: "actual_billed",
          settlementCnyInput: "",
          settlementDateInput: "",
          settlementNoteInput: "",
          settlementRateInput: "",
          settlementRateRefInput: "",
        });
        if (initialPastedFile) {
          enqueueInitialFile(initialPastedFile);
        } else if (autoFocusEvidence) {
          setShowEvidenceSection(true);
          setEvidenceAutoHighlight(true);
        }
      }
      if (mode === "create" && !initialPastedFile && autoFocusEvidence) {
        setTimeout(() => {
          evidenceSectionRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
          evidenceSectionRef.current
            ?.querySelector<HTMLElement>('[data-testid="evidence-paste-dropzone"]')
            ?.focus();
        }, 50);
      } else {
        setTimeout(() => amountInputRef.current?.focus(), 40);
      }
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
    initialPastedFile,
    autoFocusEvidence,
    merchantCategoryMap,
    validCategoryIds,
    allAccounts,
  ]);

  // 弹窗已打开时若再次通过 ⌘⇧V 传入新粘贴文件或请求聚焦凭证区，同步响应
  useEffect(() => {
    if (!open || mode !== "create") return;
    if (initialPastedFile) {
      enqueueInitialFile(initialPastedFile);
      return;
    }
    if (autoFocusEvidence && queuedFiles.length === 0) {
      setShowEvidenceSection(true);
      setEvidenceAutoHighlight(true);
      setTimeout(() => {
        evidenceSectionRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }, 40);
    }
  }, [open, mode, initialPastedFile, autoFocusEvidence, queuedFiles.length]);

  // 新建模式下，新粘贴/附加的收据图片自动触发一次纯本地 Apple Vision 识别（可关闭自动识别）
  useEffect(() => {
    if (!open || isEdit || !ocrAutoEnabled || ocrDismissed) return;
    const nextImage = queuedFiles.find(
      (q) => isOcrRecognizableImage(q) && !ocrProcessedTempIdsRef.current.has(q.tempId),
    );
    if (!nextImage) return;
    void runReceiptOcr(nextImage);
  }, [open, isEdit, ocrAutoEnabled, ocrDismissed, queuedFiles]);

  // 编辑模式加载已有凭证与结构化备注
  useEffect(() => {
    if (!open || !isEdit || !entry) return;
    let alive = true;
    Promise.all([
      listEntityEvidence("entry", entry.entry_id, info?.dataset).catch(() => []),
      getEntityMemo("entry", entry.entry_id, info?.dataset).catch(() => null),
    ]).then(([atts, memo]) => {
      if (!alive) return;
      setEditAttachments(atts);
      const nextMemo = memoToDraft(memo);
      setMemoDraft(nextMemo);
      setMemoBaseline(nextMemo);
      if (atts.length > 0 || !isMemoDraftEmpty(nextMemo)) {
        setShowEvidenceSection(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [open, isEdit, entry?.entry_id, info?.dataset]);

  // 若默认账户在弹窗刚挂载时异步加载完成，且用户尚未手动改过币种，则自动同步该账户的币种
  useEffect(() => {
    if (!open || isEdit || currencyManualOverride || !accountValue) return;
    const acct = allAccounts.find((a) => a.account_id === accountValue);
    if (!acct) return;
    if (acct.status === "archived") {
      setAccountValue("");
      return;
    }
    if (acct.currency && acct.currency !== currency && ENTRY_CURRENCY_OPTIONS.some((c) => c.code === acct.currency)) {
      setCurrency(acct.currency);
    }
  }, [open, isEdit, currencyManualOverride, accountValue, allAccounts, currency]);

  // 外币记账选择「按当天汇率算」时，自动查询业务日对应的汇率快照
  useEffect(() => {
    if (!open || isEdit || currency === "CNY" || settlementChoice !== "fx_snapshot" || !isValidYmd(businessDate.trim())) {
      setDateRateLoading(false);
      return;
    }
    let alive = true;
    setDateRateLoading(true);
    setDateRateError(null);
    FX.lookupDateRate(currency, "CNY", businessDate.trim()).then(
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
  }, [open, isEdit, currency, settlementChoice, businessDate]);

  const resolvedCategoryId = categoryValue === UNCATEGORIZED_VALUE ? null : categoryValue;
  const resolvedAccountId = accountValue.trim();
  const selectedAccount = useMemo(
    () => (resolvedAccountId ? allAccounts.find((a) => a.account_id === resolvedAccountId) ?? null : null),
    [allAccounts, resolvedAccountId],
  );
  const editCustomNoneLabel =
    isEdit && entry?.account_name?.trim() && !selectedAccount
      ? `${entry.account_name}（保持原账户）`
      : `手工记账账户（默认 ${currency}）`;

  const eligibleCategories = useMemo(
    () => activeCategories.filter((c) => categoryCompatibleWithDirection(c.kind, direction)),
    [activeCategories, direction],
  );
  const categoryGridItems = useMemo(
    () => [
      // 徽章认 "uncategorized" 哨兵 id（未归类图标 + 警示配色），与表单值 UNCATEGORIZED_VALUE 不同
      { id: UNCATEGORIZED_VALUE, name: "未归类", badgeCategoryId: "uncategorized", iconKey: null },
      ...eligibleCategories.map((cat) => ({
        id: cat.category_id,
        name: cat.name,
        badgeCategoryId: cat.category_id,
        iconKey: cat.icon_key,
      })),
    ],
    [eligibleCategories],
  );
  const isCategoryDisabled = eligibleCategories.length === 0;

  const parsedAmount = useMemo(() => parseMinorAmount(amountInput, currency), [amountInput, currency]);
  const parsedSettlementCny = useMemo(() => parseMinorAmount(settlementCnyInput, "CNY"), [settlementCnyInput]);
  const parsedInlineRate = useMemo(() => parseDecimalRate(settlementRateInput), [settlementRateInput]);

  const effectiveImpliedRate = useMemo(() => {
    if (!parsedAmount.ok || !parsedSettlementCny.ok || currency === "CNY") return null;
    const label = computeEffectiveRateLabel(parsedAmount.minor, currency, parsedSettlementCny.minor, "CNY", 4);
    return label === "—" ? null : label;
  }, [parsedAmount, parsedSettlementCny, currency]);

  const hasFreshLookupSnapshot = Boolean(
    dateRateResult?.found && !dateRateResult.stale && dateRateResult.snapshot,
  );

  const fxPreviewCnyMinor = useMemo(() => {
    if (!parsedAmount.ok || currency === "CNY") return null;
    if (hasFreshLookupSnapshot && dateRateResult?.snapshot) {
      return convertMinorBigInt(
        parsedAmount.minor,
        currency,
        "CNY",
        dateRateResult.snapshot.rate_num,
        dateRateResult.snapshot.rate_den,
      );
    }
    if (parsedInlineRate.ok) {
      return convertMinorBigInt(
        parsedAmount.minor,
        currency,
        "CNY",
        parsedInlineRate.rateNum,
        parsedInlineRate.rateDen,
      );
    }
    return null;
  }, [parsedAmount, currency, hasFreshLookupSnapshot, dateRateResult, parsedInlineRate]);

  const memoDirty = useMemo(
    () => JSON.stringify(memoDraft) !== JSON.stringify(memoBaseline),
    [memoDraft, memoBaseline],
  );

  const isDirty =
    amountInput !== baseline.amountInput ||
    currency !== baseline.currency ||
    direction !== baseline.direction ||
    businessDate !== baseline.businessDate ||
    merchant !== baseline.merchant ||
    categoryValue !== baseline.categoryValue ||
    accountValue !== baseline.accountValue ||
    note !== baseline.note ||
    sourceNote !== baseline.sourceNote ||
    settlementChoice !== baseline.settlementChoice ||
    settlementCnyInput !== baseline.settlementCnyInput ||
    settlementDateInput !== baseline.settlementDateInput ||
    settlementNoteInput !== baseline.settlementNoteInput ||
    settlementRateInput !== baseline.settlementRateInput ||
    settlementRateRefInput !== baseline.settlementRateRefInput ||
    queuedFiles.length > 0 ||
    memoDirty;

  // 编辑模式实时「修改前后对比」
  const diffs = useMemo<DiffItem[]>(() => {
    if (mode !== "edit" || !entry) return [];
    const out: DiffItem[] = [];
    if (currency !== (entry.currency || "CNY").toUpperCase()) {
      out.push({
        label: "币种",
        before: entry.currency || "CNY",
        after: currency,
      });
    }
    if (parsedAmount.ok && parsedAmount.minor !== entry.amount_minor) {
      out.push({
        label: "金额",
        before: formatCurrencyAmount(entry.amount_minor, entry.currency),
        after: formatCurrencyAmount(parsedAmount.minor, currency),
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
    const origAcctId =
      allAccounts.find((a) => a.name === entry.account_name || a.account_id === entry.account_name)?.account_id ??
      resolveAccountIdFromName(entry.account_name);
    if (resolvedAccountId !== origAcctId && resolvedAccountId !== "") {
      out.push({
        label: "账户",
        before: entry.account_name || DEFAULT_MANUAL_ACCOUNT.name,
        after: resolveAccountNameFromId(resolvedAccountId, accountOptions, allAccounts),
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
    currency,
    parsedAmount,
    direction,
    businessDate,
    merchant,
    resolvedCategoryId,
    resolvedAccountId,
    accountOptions,
    allAccounts,
    note,
    initialEditNote,
  ]);

  const validateForm = (): { ok: true; minor: number } | { ok: false; errors: FieldErrors } => {
    const errors: FieldErrors = {};
    const amt = parseMinorAmount(amountInput, currency);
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
    if (selectedAccount) {
      if (selectedAccount.status !== "active" && (!isEdit || selectedAccount.name !== entry?.account_name)) {
        errors.account = `账户「${selectedAccount.name}」已停用，请选择其他启用中的账户`;
      } else if (selectedAccount.currency.toUpperCase() !== currency) {
        errors.account = `账户「${selectedAccount.name}」币种为 ${selectedAccount.currency}，与当前记账币种 ${currency} 不一致`;
      }
    }
    if (!isEdit && currency !== "CNY") {
      if (settlementChoice === "actual_billed") {
        const cny = parseMinorAmount(settlementCnyInput, "CNY");
        if (!cny.ok) {
          errors.settlementCny = cny.error;
        }
        const trimmedStlDate = settlementDateInput.trim();
        if (trimmedStlDate && !isValidYmd(trimmedStlDate)) {
          errors.settlementDate = "结算日期格式须为 YYYY-MM-DD";
        }
      } else if (settlementChoice === "fx_snapshot" && !hasFreshLookupSnapshot) {
        const rateCheck = parseDecimalRate(settlementRateInput);
        if (!rateCheck.ok) {
          errors.settlementRate = rateCheck.error;
        }
        if (!settlementRateRefInput.trim()) {
          errors.settlementRateRef = "请填写汇率来源说明（例如：中国银行现汇卖出价）";
        }
      }
    }
    if (mode === "edit" && entry && diffs.length === 0 && !memoDirty && Object.keys(errors).length === 0) {
      errors.general = "尚未修改任何字段，请调整至少一项后再保存";
    }
    if (!isMemoDraftEmpty(memoDraft) || memoDirty) {
      const memoCheck = normalizeEntityMemoInput({
        entity_type: "entry",
        entity_id: entry?.entry_id || "pending",
        tags: memoDraft.tags,
        order_no: memoDraft.order_no,
        warranty_until: memoDraft.warranty_until || undefined,
        companion: memoDraft.companion,
        location: memoDraft.location,
        external_url: memoDraft.external_url,
        memo_markdown: memoDraft.memo_markdown,
      });
      if (!memoCheck.ok) {
        errors.general = memoCheck.error;
      }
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

  const handleCurrencyChange = (nextCur: string) => {
    setCurrency(nextCur);
    setCurrencyManualOverride(true);
    setAccountSwitchHint("");
    resetIdempotency();
    if (resolvedAccountId) {
      const curAcct = allAccounts.find((a) => a.account_id === resolvedAccountId);
      if (curAcct && curAcct.currency.toUpperCase() !== nextCur) {
        setAccountValue("");
        setAccountSwitchHint(`已自动切换为 ${nextCur} 默认手工账户（原账户币种为 ${curAcct.currency}）`);
      }
    }
    if (currencyExponent(nextCur) === 0 && amountInput.includes(".")) {
      setAmountInput(amountInput.split(".")[0] ?? "");
    }
    setFieldErrors((prev) => ({
      ...prev,
      amount: undefined,
      account: undefined,
      settlementCny: undefined,
      settlementRate: undefined,
      settlementRateRef: undefined,
      general: undefined,
    }));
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
      const trimmedDate = businessDate.trim();

      if (mode === "create") {
        let settlement: EntrySettlementInput | undefined;
        if (currency !== "CNY" && settlementChoice === "actual_billed") {
          const cnyParsed = parseMinorAmount(settlementCnyInput, "CNY");
          if (cnyParsed.ok) {
            settlement = {
              settlement_mode: "actual_billed",
              settlement_currency: "CNY",
              settlement_amount_minor: cnyParsed.minor,
              settlement_date: settlementDateInput.trim() || trimmedDate,
              rate_ref: settlementNoteInput.trim() || "银行入账实付",
            };
          }
        } else if (currency !== "CNY" && settlementChoice === "fx_snapshot") {
          if (hasFreshLookupSnapshot && dateRateResult?.snapshot) {
            settlement = {
              settlement_mode: "fx_snapshot",
              settlement_currency: "CNY",
              fx_snapshot_id: dateRateResult.snapshot.snapshot_id,
              settlement_date: trimmedDate,
              business_date: trimmedDate,
            };
          } else {
            const rateParsed = parseDecimalRate(settlementRateInput);
            if (rateParsed.ok) {
              settlement = {
                settlement_mode: "fx_snapshot",
                settlement_currency: "CNY",
                settlement_date: trimmedDate,
                business_date: trimmedDate,
                rate_num: rateParsed.rateNum,
                rate_den: rateParsed.rateDen,
                rate_ref: settlementRateRefInput.trim(),
                rate_timestamp: `${trimmedDate}T12:00:00+08:00`,
                stale_after_seconds: 86400,
              };
            }
          }
        }

        const req: WriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          occurred_at: `${trimmedDate}T12:00:00+08:00`,
          amount_minor: check.minor,
          currency,
          direction,
          is_refund: direction === "refund",
          merchant_name: trimmedMerchant,
          status: "pending",
          pending_reason: "missing_evidence",
          ...(resolvedAccountId ? { account_id: resolvedAccountId } : {}),
          ...(resolvedCategoryId ? { category_id: resolvedCategoryId } : {}),
          ...(trimmedNote ? { note: trimmedNote } : {}),
          ...(trimmedSource ? { reason: trimmedSource, evidence_refs: [`manual:${trimmedSource}`] } : {}),
          ...(settlement ? { settlement } : {}),
        };
        const res = await createEntry(req, {
          dataset: info?.dataset,
          accountOptions,
          accounts: allAccounts,
          allRows: existingRows,
        });
        let attachedCount = 0;
        let vaultWarning = "";
        for (let i = 0; i < queuedFiles.length; i += 1) {
          const q = queuedFiles[i]!;
          try {
            const b64 = await fileToBase64(q.file);
            await attachEntityEvidence(
              {
                entity_type: "entry",
                entity_id: res.entry_id,
                role: q.role,
                caption: q.caption || undefined,
                sort_order: i,
                orig_filename: q.file.name || undefined,
                mime_type: q.mimeType,
                data_base64: b64,
              },
              info?.dataset,
            );
            attachedCount += 1;
          } catch (attachErr) {
            vaultWarning = formatEvidenceError(attachErr, "上传凭证");
          }
        }
        if (!isMemoDraftEmpty(memoDraft)) {
          try {
            await upsertEntityMemo(
              {
                entity_type: "entry",
                entity_id: res.entry_id,
                tags: memoDraft.tags,
                order_no: memoDraft.order_no,
                warranty_until: memoDraft.warranty_until || undefined,
                companion: memoDraft.companion,
                location: memoDraft.location,
                external_url: memoDraft.external_url,
                memo_markdown: memoDraft.memo_markdown,
              },
              info?.dataset,
            );
          } catch (memoErr) {
            vaultWarning = vaultWarning || formatEvidenceError(memoErr, "保存备注");
          }
        }
        const formatted = formatCurrencyAmount(check.minor, currency, { symbol: true });
        const stlSuffix = settlement ? "，已同步锁定人民币结算" : "";
        const attSuffix = attachedCount > 0 ? `，已归档 ${attachedCount} 份凭证` : "";
        const warnSuffix = vaultWarning ? `（凭证/备注提示：${vaultWarning}）` : "";
        const summary = `已记一笔 ${formatted} ${trimmedMerchant}（已加入待确认，确认后才计入合计${stlSuffix}${attSuffix}）${warnSuffix}`;
        onSuccess(res, summary);

        if (keepOpen) {
          setSessionSavedCount((c) => c + 1);
          setSavedBanner(`已加入待确认：${formatted} · ${trimmedMerchant}`);
          setAmountInput("");
          setMerchant("");
          setCategoryValue(UNCATEGORIZED_VALUE);
          setNote("");
          setSourceNote("");
          clearQueuedFiles();
          resetOcrState();
          setDateManuallyEdited(false);
          defaultUntouchedDateRef.current = businessDate;
          setEvidenceAutoHighlight(false);
          setInitialEvidenceError(null);
          setMemoDraft({ ...EMPTY_MEMO_DRAFT, tags: [] });
          setMemoBaseline({ ...EMPTY_MEMO_DRAFT, tags: [] });
          setSettlementCnyInput("");
          setSettlementDateInput("");
          setSettlementNoteInput("");
          setSettlementRateInput("");
          setSettlementRateRefInput("");
          setCategoryManuallyPicked(false);
          setCategoryAutoSuggested(false);
          setFieldErrors({});
          setApiError(null);
          idempotencyKeyRef.current = generateIdempotencyKey("create");
          setBaseline({
            amountInput: "",
            currency,
            direction,
            businessDate,
            merchant: "",
            categoryValue: UNCATEGORIZED_VALUE,
            accountValue,
            note: "",
            sourceNote: "",
            settlementChoice,
            settlementCnyInput: "",
            settlementDateInput: "",
            settlementNoteInput: "",
            settlementRateInput: "",
            settlementRateRefInput: "",
          });
          setTimeout(() => amountInputRef.current?.focus(), 20);
        } else {
          clearQueuedFiles();
          resetOcrState();
          setDateManuallyEdited(false);
          defaultUntouchedDateRef.current = businessDate;
          setEvidenceAutoHighlight(false);
          setInitialEvidenceError(null);
          onClose();
        }
      } else if (entry) {
        let res: WriteResult | null = null;
        if (diffs.length > 0) {
          const req: WriteRequest = {
            idempotency_key: idempotencyKeyRef.current,
            expected_revision: entry.revision,
            amount_minor: check.minor,
            ...(currency !== (entry.currency || "CNY").toUpperCase() ? { currency } : {}),
            direction,
            occurred_at:
              trimmedDate !== entry.business_date ? `${trimmedDate}T12:00:00+08:00` : undefined,
            merchant_name: trimmedMerchant,
            category_id: resolvedCategoryId ?? "",
            note: trimmedNote,
            ...(resolvedAccountId ? { account_id: resolvedAccountId } : {}),
            ...(trimmedSource ? { reason: trimmedSource } : {}),
          };
          res = await updateEntry(entry.entry_id, req, {
            dataset: info?.dataset,
            accountOptions,
            accounts: allAccounts,
            currentRow: entry,
            allRows: existingRows,
          });
        }
        if (memoDirty) {
          await upsertEntityMemo(
            {
              entity_type: "entry",
              entity_id: entry.entry_id,
              tags: memoDraft.tags,
              order_no: memoDraft.order_no,
              warranty_until: memoDraft.warranty_until || undefined,
              companion: memoDraft.companion,
              location: memoDraft.location,
              external_url: memoDraft.external_url,
              memo_markdown: memoDraft.memo_markdown,
            },
            info?.dataset,
          );
        }
        if (res) {
          const summary = `已更新 ${trimmedMerchant}（${formatCurrencyAmount(check.minor, currency, { symbol: true })} · 第 ${res.revision} 版）`;
          onSuccess(res, summary);
        } else {
          onRefreshRequested?.();
        }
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
  const currencyId = `${idPrefix}-currency`;
  const dirLabelId = `${idPrefix}-direction-label`;
  const dirErrId = `${idPrefix}-direction-err`;
  const dateId = `${idPrefix}-date`;
  const dateErrId = `${idPrefix}-date-err`;
  const merchantId = `${idPrefix}-merchant`;
  const merchantErrId = `${idPrefix}-merchant-err`;
  const merchantDatalistId = `${idPrefix}-merchant-list`;
  const catLabelId = `${idPrefix}-category-label`;
  const acctId = `${idPrefix}-account`;
  const acctErrId = `${idPrefix}-account-err`;
  const noteId = `${idPrefix}-note`;
  const sourceId = `${idPrefix}-source`;
  const sourcePanelId = `${idPrefix}-source-panel`;
  const evidencePanelId = `${idPrefix}-evidence-panel`;
  const stlCnyId = `${idPrefix}-stl-cny`;
  const stlCnyErrId = `${idPrefix}-stl-cny-err`;
  const stlDateId = `${idPrefix}-stl-date`;
  const stlDateErrId = `${idPrefix}-stl-date-err`;
  const stlNoteId = `${idPrefix}-stl-note`;
  const stlRateId = `${idPrefix}-stl-rate`;
  const stlRateErrId = `${idPrefix}-stl-rate-err`;
  const stlRateRefId = `${idPrefix}-stl-rate-ref`;
  const stlRateRefErrId = `${idPrefix}-stl-rate-ref-err`;
  const amountPrefix = currencySymbol(currency);
  const amountExp = currencyExponent(currency) ?? 2;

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

            {/* Row 2 · Hero 金额输入区 + 币种选择 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={amountId} className="text-xs font-medium text-foreground">
                  {currency === "CNY" ? "金额（元）" : `金额（${currency}）`}
                  <span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-muted-foreground">
                    {parsedAmount.ok
                      ? amountExp === 0
                        ? "零小数 · 整数存储"
                        : "精确到分 · 整数存储"
                      : amountExp === 0
                        ? "正整数"
                        : "正数，最多两位小数"}
                  </span>
                  <Select value={currency} disabled={busy} onValueChange={handleCurrencyChange}>
                    <SelectTrigger
                      id={currencyId}
                      size="sm"
                      aria-label="记账币种"
                      data-testid="entry-currency-select"
                      className="h-7 min-w-[5.5rem] bg-card px-2 font-mono text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ENTRY_CURRENCY_OPTIONS.map((opt) => (
                        <SelectItem key={opt.code} value={opt.code} className="text-xs">
                          <span className="font-mono font-medium">{opt.code}</span>
                          <span className="ml-1.5 text-muted-foreground">{opt.label.split(" ")[0]}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="relative">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-xl font-medium text-muted-foreground select-none"
                >
                  {amountPrefix}
                </span>
                <Input
                  ref={amountInputRef}
                  id={amountId}
                  name="amount"
                  type="text"
                  inputMode={amountExp === 0 ? "numeric" : "decimal"}
                  autoComplete="off"
                  placeholder={amountExp === 0 ? "0" : "0.00"}
                  value={amountInput}
                  disabled={busy}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.amount)}
                  aria-describedby={fieldErrors.amount ? amountErrId : undefined}
                  data-testid="entry-amount-input"
                  className={cn(
                    "num h-14 rounded-xl bg-muted/20 pr-4 text-right text-3xl font-semibold md:text-3xl",
                    amountPrefix.trim().length >= 3 ? "pl-16" : amountPrefix.trim().length >= 2 ? "pl-14" : "pl-10",
                    fieldErrors.amount && "border-negative focus-visible:border-negative focus-visible:ring-negative/30",
                  )}
                  onChange={(e) => {
                    setAmountInput(formatCurrencyTyping(e.target.value, currency));
                    resetIdempotency();
                    if (fieldErrors.amount || fieldErrors.general) {
                      setFieldErrors((prev) => ({ ...prev, amount: undefined, general: undefined }));
                    }
                  }}
                  onBlur={() => {
                    const check = parseMinorAmount(amountInput, currency);
                    if (check.ok) {
                      setAmountInput(formatMinorForInput(check.minor, currency));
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
                          setDateManuallyEdited(true);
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
                          setDateManuallyEdited(true);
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
                    setDateManuallyEdited(true);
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

            {/* Row 3.5 · 外币账目内联「人民币结算」面板 */}
            {!isEdit && currency !== "CNY" && (
              <section
                aria-label="人民币结算"
                data-testid="entry-settlement-card"
                className="flex flex-col gap-3 rounded-xl border border-border bg-muted/25 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <ArrowRightLeft className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span className="text-xs font-semibold text-foreground">人民币结算</span>
                    <span className="rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                      {currency} → CNY
                    </span>
                  </div>
                  <span className="text-[11px] text-muted-foreground">原币金额保持不变，同步锁定人民币统计口径</span>
                </div>

                <div
                  role="radiogroup"
                  aria-label="人民币结算方式"
                  className="grid grid-cols-1 gap-1 rounded-lg border border-border bg-background/70 p-1 sm:grid-cols-3"
                >
                  {(
                    [
                      { value: "actual_billed" as const, label: "填实付人民币", badge: "推荐" },
                      { value: "fx_snapshot" as const, label: "按当天汇率算", badge: null },
                      { value: "skip" as const, label: "暂跳过（待出账后补录）", badge: null },
                    ] as const
                  ).map((tab) => {
                    const active = settlementChoice === tab.value;
                    return (
                      <button
                        key={tab.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={busy}
                        data-testid={`entry-settlement-mode-${tab.value}`}
                        onClick={() => {
                          setSettlementChoice(tab.value);
                          resetIdempotency();
                          setFieldErrors((prev) => ({
                            ...prev,
                            settlementCny: undefined,
                            settlementDate: undefined,
                            settlementRate: undefined,
                            settlementRateRef: undefined,
                          }));
                        }}
                        className={cn(
                          "flex min-h-8 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs transition-colors max-md:min-h-9",
                          active
                            ? "bg-muted font-medium text-foreground ring-1 ring-border"
                            : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                        )}
                      >
                        <span className="truncate">{tab.label}</span>
                        {tab.badge && (
                          <span className="rounded bg-positive-bg px-1 py-0.5 text-[10px] font-medium text-positive">
                            {tab.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {settlementChoice === "actual_billed" && (
                  <div className="flex flex-col gap-2.5" data-testid="entry-settlement-actual-panel">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <label htmlFor={stlCnyId} className="text-xs font-medium text-foreground">
                          实付人民币（元）<span className="text-negative" aria-hidden="true"> *</span>
                        </label>
                        <span className="num text-[11px] text-muted-foreground" data-testid="entry-settlement-implied-rate">
                          {effectiveImpliedRate
                            ? `隐含汇率：1 ${currency} ≈ ${effectiveImpliedRate} CNY`
                            : "输入原币与实付人民币后自动反推汇率"}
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
                          id={stlCnyId}
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="例如：718.24"
                          value={settlementCnyInput}
                          disabled={busy}
                          aria-invalid={Boolean(fieldErrors.settlementCny)}
                          aria-describedby={fieldErrors.settlementCny ? stlCnyErrId : undefined}
                          data-testid="entry-settlement-cny-input"
                          className={cn(
                            "num h-9 bg-background pl-7 text-right text-sm font-medium max-md:h-11",
                            fieldErrors.settlementCny && "border-negative",
                          )}
                          onChange={(e) => {
                            setSettlementCnyInput(formatCurrencyTyping(e.target.value, "CNY"));
                            resetIdempotency();
                            if (fieldErrors.settlementCny) {
                              setFieldErrors((prev) => ({ ...prev, settlementCny: undefined }));
                            }
                          }}
                          onBlur={() => {
                            const check = parseMinorAmount(settlementCnyInput, "CNY");
                            if (check.ok) {
                              setSettlementCnyInput(formatMinorForInput(check.minor, "CNY"));
                            }
                          }}
                        />
                      </div>
                      {fieldErrors.settlementCny && (
                        <p id={stlCnyErrId} role="alert" className="text-xs text-negative">
                          {fieldErrors.settlementCny}
                        </p>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="flex flex-col gap-1">
                        <label htmlFor={stlDateId} className="text-[11px] font-medium text-muted-foreground">
                          入账/结算日期（默认同业务日期）
                        </label>
                        <Input
                          id={stlDateId}
                          type="date"
                          value={settlementDateInput || businessDate}
                          disabled={busy}
                          aria-invalid={Boolean(fieldErrors.settlementDate)}
                          aria-describedby={fieldErrors.settlementDate ? stlDateErrId : undefined}
                          data-testid="entry-settlement-date-input"
                          className={cn("num h-8 bg-background text-xs max-md:h-10", fieldErrors.settlementDate && "border-negative")}
                          onChange={(e) => {
                            setSettlementDateInput(e.target.value);
                            resetIdempotency();
                            if (fieldErrors.settlementDate) {
                              setFieldErrors((prev) => ({ ...prev, settlementDate: undefined }));
                            }
                          }}
                        />
                        {fieldErrors.settlementDate && (
                          <p id={stlDateErrId} role="alert" className="text-xs text-negative">
                            {fieldErrors.settlementDate}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-col gap-1">
                        <label htmlFor={stlNoteId} className="text-[11px] font-medium text-muted-foreground">
                          结算说明（可选）
                        </label>
                        <Input
                          id={stlNoteId}
                          type="text"
                          placeholder="银行入账实付"
                          value={settlementNoteInput}
                          disabled={busy}
                          data-testid="entry-settlement-note-input"
                          className="h-8 bg-background text-xs max-md:h-10"
                          onChange={(e) => {
                            setSettlementNoteInput(e.target.value);
                            resetIdempotency();
                          }}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {settlementChoice === "fx_snapshot" && (
                  <div className="flex flex-col gap-2.5" data-testid="entry-settlement-fx-panel">
                    {dateRateLoading ? (
                      <p className="text-xs text-muted-foreground">
                        正在查询 {businessDate} 的 {currency} → CNY 汇率快照…
                      </p>
                    ) : dateRateError ? (
                      <div role="alert" className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative">
                        {dateRateError}
                      </div>
                    ) : hasFreshLookupSnapshot && dateRateResult?.snapshot ? (
                      <div className="flex flex-col gap-1.5 rounded-lg border border-positive/35 bg-positive-bg px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-medium text-positive">
                            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              {formatRate(
                                currency,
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
                        <p className="num text-xs text-foreground" data-testid="entry-settlement-fx-preview">
                          {fxPreviewCnyMinor != null
                            ? `预计锁定人民币结算：${formatCurrencyAmount(fxPreviewCnyMinor, "CNY")}`
                            : "输入原币金额后显示预计人民币结算金额"}
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2.5">
                        <div className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
                          {dateRateResult?.stale && dateRateResult.snapshot
                            ? `已有快照（${formatRate(currency, "CNY", dateRateResult.snapshot.rate_num, dateRateResult.snapshot.rate_den)}）在 ${businessDate} 已过有效期，请补录当日汇率`
                            : `暂未记录 ${businessDate} 的 ${currency} → CNY 汇率，录入后将自动建立快照并完成结算`}
                        </div>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <div className="flex flex-col gap-1">
                            <label htmlFor={stlRateId} className="text-xs font-medium text-foreground">
                              当日汇率（1 {currency} = ? CNY）<span className="text-negative" aria-hidden="true"> *</span>
                            </label>
                            <Input
                              id={stlRateId}
                              type="text"
                              inputMode="decimal"
                              placeholder="例如：7.25"
                              value={settlementRateInput}
                              disabled={busy}
                              aria-invalid={Boolean(fieldErrors.settlementRate)}
                              aria-describedby={fieldErrors.settlementRate ? stlRateErrId : undefined}
                              data-testid="entry-settlement-rate-input"
                              className={cn("num h-8 bg-background text-xs max-md:h-10", fieldErrors.settlementRate && "border-negative")}
                              onChange={(e) => {
                                setSettlementRateInput(e.target.value);
                                resetIdempotency();
                                if (fieldErrors.settlementRate) {
                                  setFieldErrors((prev) => ({ ...prev, settlementRate: undefined }));
                                }
                              }}
                            />
                            {fieldErrors.settlementRate && (
                              <p id={stlRateErrId} role="alert" className="text-xs text-negative">
                                {fieldErrors.settlementRate}
                              </p>
                            )}
                          </div>
                          <div className="flex flex-col gap-1">
                            <label htmlFor={stlRateRefId} className="text-xs font-medium text-foreground">
                              汇率来源说明<span className="text-negative" aria-hidden="true"> *</span>
                            </label>
                            <Input
                              id={stlRateRefId}
                              type="text"
                              placeholder="例如：中国银行现汇卖出价"
                              value={settlementRateRefInput}
                              disabled={busy}
                              aria-invalid={Boolean(fieldErrors.settlementRateRef)}
                              aria-describedby={fieldErrors.settlementRateRef ? stlRateRefErrId : undefined}
                              data-testid="entry-settlement-rate-ref-input"
                              className={cn("h-8 bg-background text-xs max-md:h-10", fieldErrors.settlementRateRef && "border-negative")}
                              onChange={(e) => {
                                setSettlementRateRefInput(e.target.value);
                                resetIdempotency();
                                if (fieldErrors.settlementRateRef) {
                                  setFieldErrors((prev) => ({ ...prev, settlementRateRef: undefined }));
                                }
                              }}
                            />
                            {fieldErrors.settlementRateRef && (
                              <p id={stlRateRefErrId} role="alert" className="text-xs text-negative">
                                {fieldErrors.settlementRateRef}
                              </p>
                            )}
                          </div>
                        </div>
                        <p className="num text-xs text-muted-foreground" data-testid="entry-settlement-fx-preview">
                          {fxPreviewCnyMinor != null
                            ? `按所填汇率预计结算：${formatCurrencyAmount(fxPreviewCnyMinor, "CNY")}`
                            : "输入原币金额与当日汇率后显示预计人民币金额"}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {settlementChoice === "skip" && (
                  <p className="text-xs leading-relaxed text-muted-foreground" data-testid="entry-settlement-skip-hint">
                    将以原币（{currency}）记入待确认清单，出账后可在账目详情侧边栏随时补录实付人民币金额或锁定当日汇率。
                  </p>
                )}
              </section>
            )}

            {isEdit && entry && hasCnySettlement(entry) && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
                <span className="text-muted-foreground">当前人民币结算</span>
                <span className="num font-medium text-foreground">
                  {formatCurrencyAmount(entry.settlement_amount_minor, "CNY")}（调整结算请在详情侧边栏操作）
                </span>
              </div>
            )}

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
                      <CategoryIconBadge categoryId={cat.badgeCategoryId} iconKey={cat.iconKey} size="xs" />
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
                <AccountSelect
                  id={acctId}
                  value={accountValue}
                  accounts={allAccounts}
                  noneValue=""
                  noneLabel={editCustomNoneLabel}
                  placeholder="选择账户"
                  includeArchived={isEdit}
                  disabled={busy}
                  aria-label="账户"
                  aria-invalid={Boolean(fieldErrors.account)}
                  aria-describedby={fieldErrors.account ? acctErrId : undefined}
                  data-testid="entry-account-select"
                  onValueChange={(nextId) => {
                    setAccountValue(nextId);
                    setAccountSwitchHint("");
                    resetIdempotency();
                    const picked = nextId ? allAccounts.find((a) => a.account_id === nextId) : undefined;
                    if (picked && picked.currency) {
                      const acctCur = picked.currency.toUpperCase();
                      if (acctCur !== currency && ENTRY_CURRENCY_OPTIONS.some((c) => c.code === acctCur)) {
                        setCurrency(acctCur);
                        setCurrencyManualOverride(false);
                        if (currencyExponent(acctCur) === 0 && amountInput.includes(".")) {
                          setAmountInput(amountInput.split(".")[0] ?? "");
                        }
                      }
                    }
                    if (fieldErrors.account || fieldErrors.general) {
                      setFieldErrors((prev) => ({ ...prev, account: undefined, general: undefined }));
                    }
                  }}
                  onCreateSuccess={(created) => {
                    reloadAccounts();
                    const createdCur = created.currency.toUpperCase();
                    if (createdCur !== currency && ENTRY_CURRENCY_OPTIONS.some((c) => c.code === createdCur)) {
                      setCurrency(createdCur);
                      setCurrencyManualOverride(false);
                    }
                  }}
                />
                {accountSwitchHint && (
                  <p className="text-[11px] text-muted-foreground">{accountSwitchHint}</p>
                )}
                {fieldErrors.account && (
                  <p id={acctErrId} role="alert" data-testid="entry-account-error" className="text-xs text-negative">
                    {fieldErrors.account}
                  </p>
                )}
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

            {/* 折叠扩展：凭证截图与结构化备注 */}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                aria-expanded={showEvidenceSection}
                aria-controls={evidencePanelId}
                data-testid="entry-evidence-toggle"
                onClick={() => setShowEvidenceSection((v) => !v)}
                className="inline-flex w-fit items-center gap-1.5 rounded-md py-1 text-xs text-muted-foreground transition-colors hover:text-foreground max-md:min-h-10"
              >
                <ChevronDown
                  className={cn("size-3.5 transition-transform", showEvidenceSection && "rotate-180")}
                  aria-hidden="true"
                />
                <Paperclip className="size-3.5" aria-hidden="true" />
                <span>凭证截图与备注</span>
                {(queuedFiles.length > 0 || editAttachments.length > 0 || !isMemoDraftEmpty(memoDraft)) && (
                  <span className="num rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                    {isEdit
                      ? `${editAttachments.length} 份凭证`
                      : `${queuedFiles.length} 份待归档`}
                  </span>
                )}
              </button>

              {showEvidenceSection && (
                <div
                  ref={evidenceSectionRef}
                  id={evidencePanelId}
                  data-testid="entry-evidence-section"
                  className={cn(
                    "flex flex-col gap-3 rounded-lg border bg-muted/20 p-3 transition-colors",
                    evidenceAutoHighlight && queuedFiles.length === 0
                      ? "border-primary/60 ring-2 ring-ring/60"
                      : "border-border",
                  )}
                >
                  {isEdit && entry ? (
                    <>
                      <EvidenceGallery
                        items={editAttachments}
                        dataset={info?.dataset}
                        compact
                        onRemoved={(removed) =>
                          setEditAttachments((prev) =>
                            prev.filter((item) => item.link_id !== removed.link_id),
                          )
                        }
                      />
                      <EvidencePasteDropzone
                        entityType="entry"
                        entityID={entry.entry_id}
                        dataset={info?.dataset}
                        listenWindowPaste={open}
                        disabled={busy}
                        compact
                        onAttached={(item) => setEditAttachments((prev) => [...prev, item])}
                      />
                    </>
                  ) : (
                    <>
                      {evidenceAutoHighlight && queuedFiles.length === 0 && (
                        <p
                          data-testid="entry-evidence-paste-hint"
                          className="flex items-center gap-1.5 rounded-md border border-primary/25 bg-accent/50 px-2.5 py-1.5 text-xs font-medium text-foreground"
                        >
                          <Paperclip className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                          <span>按 ⌘V 直接粘贴截图</span>
                        </p>
                      )}
                      {initialEvidenceError && (
                        <p
                          role="alert"
                          data-testid="entry-evidence-initial-error"
                          className="flex items-center gap-1.5 rounded-md border border-negative/40 bg-negative-bg px-2.5 py-1.5 text-xs text-negative"
                        >
                          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>{initialEvidenceError}</span>
                        </p>
                      )}
                      <EvidencePasteDropzone
                        dataset={info?.dataset}
                        listenWindowPaste={open}
                        disabled={busy}
                        compact
                        className={
                          evidenceAutoHighlight && queuedFiles.length === 0
                            ? "border-primary bg-accent/40"
                            : undefined
                        }
                        onQueueFiles={(files: QueuedEvidenceInput[]) => {
                          setEvidenceAutoHighlight(false);
                          setInitialEvidenceError(null);
                          setQueuedFiles((prev) => [
                            ...prev,
                            ...files.map((item, idx) => ({
                              tempId: `q_${Date.now()}_${prev.length + idx}`,
                              file: item.file,
                              mimeType: item.mimeType,
                              role: item.role,
                              caption: item.caption,
                              previewUrl:
                                item.mimeType !== "application/pdf"
                                  ? URL.createObjectURL(item.file)
                                  : null,
                            })),
                          ]);
                        }}
                      />
                      {queuedFiles.length > 0 && (
                        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="entry-queued-evidence-list">
                          {queuedFiles.map((q) => (
                            <li
                              key={q.tempId}
                              className="flex items-center gap-2.5 rounded-lg border border-border bg-card p-2"
                            >
                              {q.previewUrl ? (
                                <img
                                  src={q.previewUrl}
                                  alt={q.caption || q.file.name}
                                  className="size-10 shrink-0 rounded border border-border object-cover"
                                />
                              ) : (
                                <span className="grid size-10 shrink-0 place-items-center rounded border border-border bg-muted text-foreground">
                                  <FileText className="size-4" aria-hidden="true" />
                                </span>
                              )}
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-medium text-foreground">
                                  {q.caption || q.file.name}
                                </p>
                                <p className="num truncate text-[11px] text-muted-foreground">
                                  {evidenceRoleLabel(q.role)} · {formatEvidenceSize(q.file.size)}
                                </p>
                              </div>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                disabled={busy}
                                aria-label={`移除待归档凭证 ${q.file.name}`}
                                onClick={() =>
                                  setQueuedFiles((prev) => {
                                    const target = prev.find((x) => x.tempId === q.tempId);
                                    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
                                    const remaining = prev.filter((x) => x.tempId !== q.tempId);
                                    if (!remaining.some(isOcrRecognizableImage)) {
                                      resetOcrState();
                                    }
                                    return remaining;
                                  })
                                }
                              >
                                <X className="size-3.5" aria-hidden="true" />
                              </Button>
                            </li>
                          ))}
                        </ul>
                      )}

                      {queuedFiles.some(isOcrRecognizableImage) && (
                        <div
                          data-testid="entry-ocr-panel"
                          className="flex flex-col gap-2 rounded-lg border border-border bg-card p-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                              <ScanText
                                className={cn("size-3.5 shrink-0 text-info-text", ocrBusy && "animate-pulse")}
                                aria-hidden="true"
                              />
                              <span>纯本地 Apple Vision 识别 · 仅填充空白字段</span>
                            </span>
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                disabled={busy}
                                data-testid="entry-ocr-auto-toggle"
                                onClick={() => setOcrAutoEnabled((v) => !v)}
                                className="text-[11px] text-muted-foreground"
                              >
                                {ocrAutoEnabled ? "自动识别：开" : "自动识别：关"}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy || ocrBusy}
                                aria-busy={ocrBusy}
                                data-testid="entry-ocr-run-btn"
                                className="max-md:h-10"
                                onClick={() => {
                                  const images = queuedFiles.filter(isOcrRecognizableImage);
                                  const latestImage = images[images.length - 1];
                                  if (latestImage) void runReceiptOcr(latestImage);
                                }}
                              >
                                <ScanText
                                  className={cn("size-3.5", ocrBusy && "animate-pulse")}
                                  aria-hidden="true"
                                />
                                <span>{ocrBusy ? "本地识别中…" : "本地 Vision 识别"}</span>
                              </Button>
                            </div>
                          </div>

                          <div aria-live="polite" aria-atomic="true">
                            {ocrBusy && (
                              <p
                                data-testid="entry-ocr-banner"
                                className="rounded-md border border-info/35 bg-info-bg px-2.5 py-1.5 text-xs text-info-text animate-pulse"
                              >
                                正在调用本机 Apple Vision 离线识别票据（不出本机），可继续手动填写上方字段…
                              </p>
                            )}

                            {!ocrBusy && ocrError && !ocrDismissed && (
                              <div
                                role="status"
                                data-testid="entry-ocr-banner"
                                className="flex items-start justify-between gap-2 rounded-md border border-warning/40 bg-warning-bg px-2.5 py-1.5 text-xs text-warning"
                              >
                                <span className="leading-relaxed">{ocrError}</span>
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label="收起识别提示"
                                  onClick={() => setOcrDismissed(true)}
                                >
                                  <X className="size-3" aria-hidden="true" />
                                </Button>
                              </div>
                            )}

                            {!ocrBusy && !ocrError && ocrResult && !ocrDismissed && (
                              <div
                                role="status"
                                data-testid="entry-ocr-banner"
                                className={cn(
                                  "flex flex-col gap-1 rounded-md border px-2.5 py-2 text-xs",
                                  ocrResult.supported
                                    ? "border-border bg-muted/35 text-foreground"
                                    : "border-warning/40 bg-warning-bg text-foreground",
                                )}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                    {ocrResult.supported ? (
                                      <>
                                        <span className="num truncate font-medium text-foreground">
                                          {[
                                            ocrResult.merchant_name || null,
                                            ocrResult.amount_minor != null && ocrResult.amount_minor > 0
                                              ? formatCurrencyAmount(
                                                  ocrResult.amount_minor,
                                                  ocrResult.currency || currency,
                                                  { symbol: true },
                                                )
                                              : null,
                                            ocrResult.occurred_date || null,
                                          ]
                                            .filter(Boolean)
                                            .join(" · ") || "已完成离线文本识别"}
                                        </span>
                                        {ocrSummaryNote && (
                                          <span className="text-[11px] text-muted-foreground">
                                            {ocrSummaryNote}
                                          </span>
                                        )}
                                      </>
                                    ) : (
                                      <span className="leading-relaxed text-warning">
                                        {ocrResult.warnings[0] ||
                                          "当前环境暂不支持本机 Apple Vision OCR，请手动录入。"}
                                      </span>
                                    )}
                                    {ocrResult.supported && ocrResult.warnings.length > 0 && (
                                      <span className="text-[11px] text-warning">
                                        {ocrResult.warnings.join("；")}
                                      </span>
                                    )}
                                  </div>
                                  <Button
                                    type="button"
                                    size="icon-xs"
                                    variant="ghost"
                                    aria-label="收起识别结果"
                                    onClick={() => setOcrDismissed(true)}
                                  >
                                    <X className="size-3" aria-hidden="true" />
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  <div className="border-t border-border/70 pt-2.5">
                    <EntityMemoFields
                      value={memoDraft}
                      onChange={setMemoDraft}
                      disabled={busy}
                      compact
                    />
                  </div>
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

          <DialogFooter className="shrink-0 flex-row items-center justify-between gap-2 border-t bg-popover px-6 py-3 max-md:px-4 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:justify-between">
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
