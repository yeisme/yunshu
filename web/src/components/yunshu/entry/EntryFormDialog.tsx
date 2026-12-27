import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  CircleCheck,
  Clock,
  FileText,
  PenLine,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  X,
  AlertCircle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowRightLeft,
  Paperclip,
  ShieldAlert,
} from "@/lib/ink-icons";
import { ScanText, type LucideIcon } from "lucide-react";
import {
  FX, Importer, type AttachmentItem, type EntryRow, type EntrySettlementInput,
  type FXDateRateResult, type ReceiptOCRResult, type WriteRequest, type WriteResult,
} from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/go-rpc";
import {
  computeEffectiveRateLabel, convertMinorBigInt, currencyExponent, currencySymbol,
  ENTRY_CURRENCY_OPTIONS, formatCurrencyAmount, formatCurrencyTyping, formatRate,
  hasCnySettlement, parseDecimalRate, parseMinorAmount,
} from "@/lib/fx";
import { categoryCompatibleWithDirection, useCategories } from "@/lib/categories";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import {
  attachEntityEvidence, EMPTY_MEMO_DRAFT, EntityMemoFields, EvidenceGallery, EvidencePasteDropzone,
  evidenceRoleLabel, fileToBase64, formatEvidenceError, formatEvidenceSize, getEntityMemo,
  isMemoDraftEmpty, listEntityEvidence, memoToDraft, normalizeEntityMemoInput, normalizeMimeType,
  upsertEntityMemo, validateEvidenceFile, type EntityMemoDraft, type QueuedEvidenceFile, type QueuedEvidenceInput,
} from "@/components/yunshu/evidence";
import { cn } from "@/lib/utils";
import { readDesktopConfirmOnSave, writeDesktopConfirmOnSave } from "@/lib/quick-entry-prefs";
import {
  categoryNameById, createEntry, createEntryConfirmed, DEFAULT_MANUAL_ACCOUNT, deriveAccountOptions, deriveTopMerchants,
  DIRECTION_OPTIONS, directionLabel, formatMinorForInput, generateIdempotencyKey,
  isValidYmd, parseEntryApiError, resolveAccountIdFromName, resolveAccountNameFromId,
  todayInShanghai, UNCATEGORIZED_VALUE, updateEntry, type EntryDirection, type ParsedEntryError,
} from "./entry-service";

export interface EntryFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  onClose: () => void;
  entry?: EntryRow | null;
  existingRows: EntryRow[];
  onSuccess: (result: WriteResult, summaryText: string) => void;
  onRefreshRequested?: () => void;
  initialMerchant?: string;
  initialDate?: string;
  initialCategoryId?: string | null;
  initialPastedFile?: File | null;
  autoFocusEvidence?: boolean;
}

type SettlementChoice = "actual_billed" | "fx_snapshot" | "skip";
type FieldErrorKey =
  | "amount" | "businessDate" | "merchant" | "direction" | "account"
  | "settlementCny" | "settlementDate" | "settlementRate" | "settlementRateRef" | "general";
type FieldErrors = Partial<Record<FieldErrorKey, string>>;

interface FormState {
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

const FORM_KEYS: readonly (keyof FormState)[] = [
  "amountInput", "currency", "direction", "businessDate", "merchant", "categoryValue", "accountValue",
  "note", "sourceNote", "settlementChoice", "settlementCnyInput", "settlementDateInput",
  "settlementNoteInput", "settlementRateInput", "settlementRateRefInput",
];

function makeFormState(overrides: Partial<FormState> = {}): FormState {
  return {
    amountInput: "", currency: "CNY", direction: "expense", businessDate: todayInShanghai(),
    merchant: "", categoryValue: UNCATEGORIZED_VALUE, accountValue: "", note: "", sourceNote: "",
    settlementChoice: "actual_billed", settlementCnyInput: "", settlementDateInput: "",
    settlementNoteInput: "", settlementRateInput: "", settlementRateRefInput: "",
    ...overrides,
  };
}

const DEFAULT_ACCOUNT_STORAGE_KEY = "yunshu.default_account_id";
const DIRECTION_ITEMS: readonly { value: EntryDirection; label: string; icon: LucideIcon; activeIconClass: string }[] = [
  { value: "expense", label: "支出", icon: ArrowUpRight, activeIconClass: "text-foreground" },
  { value: "income", label: "收入", icon: ArrowDownLeft, activeIconClass: "text-positive" },
  { value: "refund", label: "退款", icon: RotateCcw, activeIconClass: "text-info-text" },
  { value: "transfer", label: "转账", icon: ArrowLeftRight, activeIconClass: "text-foreground" },
];
const SETTLEMENT_TABS: readonly { value: SettlementChoice; label: string; badge: string | null }[] = [
  { value: "actual_billed", label: "填实付人民币", badge: "推荐" },
  { value: "fx_snapshot", label: "按当天汇率算", badge: null },
  { value: "skip", label: "暂跳过（待出账后补录）", badge: null },
];

function readDefaultAccountPreference(): string {
  try {
    return localStorage.getItem(DEFAULT_ACCOUNT_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function buildMerchantCategoryMap(rows: EntryRow[], validCategoryIds: Set<string>): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const name = (row.merchant_name ?? "").trim();
    if (!name || !row.category_id || !validCategoryIds.has(row.category_id)) continue;
    let bucket = counts.get(name);
    if (!bucket) counts.set(name, (bucket = new Map<string, number>()));
    bucket.set(row.category_id, (bucket.get(row.category_id) ?? 0) + 1);
  }
  const topMap = new Map<string, string>();
  for (const [name, bucket] of counts) {
    let bestCat = "";
    let bestCount = 0;
    for (const [catId, count] of bucket) {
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
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function moveRovingIndex(idx: number, total: number, key: string): number {
  if (total <= 0) return -1;
  if (key === "ArrowRight" || key === "ArrowDown") return (idx + 1) % total;
  if (key === "ArrowLeft" || key === "ArrowUp") return (idx - 1 + total) % total;
  if (key === "Home") return 0;
  return key === "End" ? total - 1 : -1;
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
export function isOcrRecognizableImage(item: Pick<QueuedEvidenceFile, "mimeType" | "file">): boolean {
  if (item.mimeType === "application/pdf") return false;
  return item.mimeType.startsWith("image/") || /\.(png|jpe?g|webp|heic|heif)$/i.test(item.file.name || "");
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
  const exp = currencyExponent(currency.trim().toUpperCase() || "CNY") ?? 2;
  const bi = BigInt(amountMinor);
  if (exp === 0) return bi.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const base = 10n ** BigInt(exp);
  return `${(bi / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${(bi % base).toString().padStart(exp, "0")}`;
}

/** 严格「仅填空白」预填规则：绝不覆盖用户已输入或手动修改的字段。 */
export function applyReceiptOcrBlankOnly(current: ReceiptOcrFormState, ocr: ReceiptOCRResult): ReceiptOcrPrefillPatch {
  const filledFields: ReceiptOcrFieldLabel[] = [];
  const skippedFields: ReceiptOcrFieldLabel[] = [];
  if (!ocr.supported) return { filledFields, skippedFields };

  let nextCurrency: string | undefined;
  const ocrCur = (ocr.currency ?? "").trim().toUpperCase();
  const isSupportedCur = ocrCur !== "" && ENTRY_CURRENCY_OPTIONS.some((opt) => opt.code === ocrCur);
  if (isSupportedCur && ocrCur !== current.currency) {
    if (!current.currencyManualOverride) {
      nextCurrency = ocrCur;
      filledFields.push("币种");
    } else skippedFields.push("币种");
  }

  let nextAmountInput: string | undefined;
  if (ocr.amount_minor != null && Number.isSafeInteger(ocr.amount_minor) && ocr.amount_minor > 0) {
    if (!current.amountInput.trim()) {
      const formatted = formatReceiptMinorForInput(ocr.amount_minor, isSupportedCur ? ocrCur : (nextCurrency ?? current.currency));
      if (formatted) {
        nextAmountInput = formatted;
        filledFields.push("金额");
      }
    } else skippedFields.push("金额");
  }

  let nextMerchant: string | undefined;
  const ocrMerchant = (ocr.merchant_name ?? "").trim();
  if (ocrMerchant) {
    if (!current.merchant.trim()) {
      nextMerchant = ocrMerchant;
      filledFields.push("商户");
    } else skippedFields.push("商户");
  }

  let nextBusinessDate: string | undefined;
  const ocrDate = (ocr.occurred_date ?? "").trim();
  if (ocrDate && isValidYmd(ocrDate) && ocrDate !== current.businessDate) {
    const canFill = !current.businessDate.trim() || !current.dateManuallyEdited;
    if (canFill) {
      nextBusinessDate = ocrDate;
      filledFields.push("日期");
    } else skippedFields.push("日期");
  }

  return { nextCurrency, nextAmountInput, nextMerchant, nextBusinessDate, filledFields, skippedFields };
}

function buildMemoPayload(entityId: string, draft: EntityMemoDraft) {
  return {
    entity_type: "entry" as const,
    entity_id: entityId,
    tags: draft.tags,
    order_no: draft.order_no,
    warranty_until: draft.warranty_until || undefined,
    companion: draft.companion,
    location: draft.location,
    external_url: draft.external_url,
    memo_markdown: draft.memo_markdown,
  };
}

function buildSettlementInput(
  form: FormState,
  trimmedDate: string,
  hasFreshLookupSnapshot: boolean,
  dateRateResult: FXDateRateResult | null,
): EntrySettlementInput | undefined {
  if (form.currency === "CNY") return undefined;
  if (form.settlementChoice === "actual_billed") {
    const cnyParsed = parseMinorAmount(form.settlementCnyInput, "CNY");
    if (!cnyParsed.ok) return undefined;
    return {
      settlement_mode: "actual_billed",
      settlement_currency: "CNY",
      settlement_amount_minor: cnyParsed.minor,
      settlement_date: form.settlementDateInput.trim() || trimmedDate,
      rate_ref: form.settlementNoteInput.trim() || "银行入账实付",
    };
  }
  if (form.settlementChoice === "fx_snapshot") {
    if (hasFreshLookupSnapshot && dateRateResult?.snapshot) {
      return {
        settlement_mode: "fx_snapshot",
        settlement_currency: "CNY",
        fx_snapshot_id: dateRateResult.snapshot.snapshot_id,
        settlement_date: trimmedDate,
        business_date: trimmedDate,
      };
    }
    const rateParsed = parseDecimalRate(form.settlementRateInput);
    if (!rateParsed.ok) return undefined;
    return {
      settlement_mode: "fx_snapshot",
      settlement_currency: "CNY",
      settlement_date: trimmedDate,
      business_date: trimmedDate,
      rate_num: rateParsed.rateNum,
      rate_den: rateParsed.rateDen,
      rate_ref: form.settlementRateRefInput.trim(),
      rate_timestamp: `${trimmedDate}T12:00:00+08:00`,
      stale_after_seconds: 86400,
    };
  }
  return undefined;
}

function FieldError({ id, testId, message }: { id: string; testId?: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" data-testid={testId} className="text-xs text-negative">
      {message}
    </p>
  );
}

interface OcrState {
  auto: boolean;
  dismissed: boolean;
  busy: boolean;
  result: ReceiptOCRResult | null;
  error: string | null;
  summary: string;
}
const INITIAL_OCR: OcrState = { auto: true, dismissed: false, busy: false, result: null, error: null, summary: "" };

/**
 * 记一笔 / 编辑账目居中弹窗（size="lg" 640px）。
 * 纯整数分提交、统一 Spatial 中文 DatePicker、防重复幂等键与离线 Apple Vision 票据识别。
 */
export function EntryFormDialog({
  mode, open, onClose, entry, existingRows, onSuccess, onRefreshRequested,
  initialMerchant, initialDate, initialCategoryId, initialPastedFile = null, autoFocusEvidence = false,
}: EntryFormDialogProps) {
  const { info, version } = useWorkspace();
  const { items: allAccounts, reload: reloadAccounts } = useAccounts(info?.dataset, version);
  const { activeCategories, categories: allManagedCategories } = useCategories(info?.dataset);
  const idPrefix = useId();
  const id = (k: string) => `${idPrefix}-${k}`;

  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const evidenceSectionRef = useRef<HTMLDivElement | null>(null);
  const consumedInitialFileRef = useRef<File | null>(null);
  const idempotencyKeyRef = useRef("");
  const directionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const categoryRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const defaultUntouchedDateRef = useRef("");
  const ocrRequestSeqRef = useRef(0);
  const ocrProcessedTempIdsRef = useRef<Set<string>>(new Set());
  const isOpenRef = useRef(open);
  isOpenRef.current = open;

  const validCategoryIds = useMemo(() => new Set(activeCategories.map((c) => c.category_id)), [activeCategories]);
  const accountOptions = useMemo(() => deriveAccountOptions(existingRows), [existingRows]);
  const topMerchants = useMemo(() => deriveTopMerchants(existingRows, 20), [existingRows]);
  const quickMerchants = useMemo(() => topMerchants.slice(0, 5), [topMerchants]);
  const merchantCategoryMap = useMemo(() => buildMerchantCategoryMap(existingRows, validCategoryIds), [existingRows, validCategoryIds]);

  const preview = isPreview();
  const clockYmd = todayInShanghai();
  const infoAsOfYmd = info?.as_of && isValidYmd(info.as_of.slice(0, 10)) ? info.as_of.slice(0, 10) : "";
  const effectiveTodayYmd = infoAsOfYmd && (preview || infoAsOfYmd < clockYmd)
    ? infoAsOfYmd
    : clockYmd;
  const todayYmd = effectiveTodayYmd;
  const yesterdayYmd = offsetYmd(todayYmd, -1);

  const [form, setForm] = useState<FormState>(() => makeFormState({ businessDate: todayYmd }));
  const [baseline, setBaseline] = useState<FormState>(() => makeFormState({ businessDate: todayYmd }));
  const [flags, setFlags] = useState({
    currencyOverride: false, dateEdited: false, catPicked: false, catSuggested: false,
    showSource: false, showEvidence: false, evidenceHighlight: false,
  });
  const [accountSwitchHint, setAccountSwitchHint] = useState("");
  const [initialEvidenceError, setInitialEvidenceError] = useState<string | null>(null);
  const [queuedFiles, setQueuedFiles] = useState<QueuedEvidenceFile[]>([]);
  const [ocr, setOcr] = useState<OcrState>(INITIAL_OCR);
  const [editAttachments, setEditAttachments] = useState<AttachmentItem[]>([]);
  const [memoDraft, setMemoDraft] = useState<EntityMemoDraft>(() => ({ ...EMPTY_MEMO_DRAFT, tags: [] }));
  const [memoBaseline, setMemoBaseline] = useState<EntityMemoDraft>(() => ({ ...EMPTY_MEMO_DRAFT, tags: [] }));
  const [fxLookup, setFxLookup] = useState<{ loading: boolean; result: FXDateRateResult | null; error: string | null }>({
    loading: false, result: null, error: null,
  });
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedEntryError | null>(null);
  const [busyIntent, setBusyIntent] = useState<"primary" | "continue" | null>(null);
  const [savedState, setSavedState] = useState({ banner: "", count: 0 });
  const [confirmOnSave, setConfirmOnSave] = useState(false);

  const busy = busyIntent !== null;
  const isEdit = mode === "edit";
  const isConfirmedEdit = isEdit && entry?.status === "confirmed";
  useEffect(() => {
    if (open && !isEdit) setConfirmOnSave(readDesktopConfirmOnSave());
  }, [open, isEdit]);
  const initialEditNote = (entry as { note?: string | null } | undefined)?.note ?? "";

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateIdempotencyKey(isEdit ? "edit" : "create");
  };

  const patchForm = (patch: Partial<FormState>, clearErrors?: readonly FieldErrorKey[]) => {
    setForm((prev) => ({ ...prev, ...patch }));
    resetIdempotency();
    if (clearErrors?.length) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const k of clearErrors) if (next[k] !== undefined) { next[k] = undefined; changed = true; }
        return changed ? next : prev;
      });
    }
  };

  const clearQueuedFiles = () => {
    setQueuedFiles((prev) => {
      for (const q of prev) if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
      return [];
    });
  };

  const resetOcrState = () => {
    ocrRequestSeqRef.current += 1;
    ocrProcessedTempIdsRef.current.clear();
    setOcr((prev) => ({ ...INITIAL_OCR, auto: prev.auto }));
  };

  const eligibleCategories = useMemo(
    () => activeCategories.filter((c) => categoryCompatibleWithDirection(c.kind, form.direction)),
    [activeCategories, form.direction],
  );
  const categoryGridItems = useMemo(
    () => [
      { id: UNCATEGORIZED_VALUE, name: "未归类", badgeCategoryId: "uncategorized", iconKey: null },
      ...eligibleCategories.map((c) => ({ id: c.category_id, name: c.name, badgeCategoryId: c.category_id, iconKey: c.icon_key })),
    ],
    [eligibleCategories],
  );
  const isCategoryDisabled = eligibleCategories.length === 0;

  const latestOcrRef = useRef<{
    formState: ReceiptOcrFormState;
    allAccounts: typeof allAccounts;
    resolvedAccountId: string;
    catPicked: boolean;
    eligibleCount: number;
    merchantCategoryMap: Map<string, string>;
  }>(null!);
  latestOcrRef.current = {
    formState: {
      amountInput: form.amountInput,
      currency: form.currency,
      currencyManualOverride: flags.currencyOverride,
      merchant: form.merchant,
      businessDate: form.businessDate,
      dateManuallyEdited: flags.dateEdited,
      defaultUntouchedDate: defaultUntouchedDateRef.current,
    },
    allAccounts,
    resolvedAccountId: form.accountValue.trim(),
    catPicked: flags.catPicked,
    eligibleCount: eligibleCategories.length,
    merchantCategoryMap,
  };

  const runReceiptOcr = async (target: QueuedEvidenceFile) => {
    if (isEdit || !isOcrRecognizableImage(target)) return;
    ocrProcessedTempIdsRef.current.add(target.tempId);
    const seq = ++ocrRequestSeqRef.current;
    setOcr((prev) => ({ ...prev, dismissed: false, busy: true, error: null, summary: "" }));
    try {
      const res = await Importer.recognizeReceiptBase64(await receiptFileToDataUrl(target.file));
      if (seq !== ocrRequestSeqRef.current || !isOpenRef.current) return;
      if (!res.supported) return setOcr((prev) => ({ ...prev, result: res }));

      const live = latestOcrRef.current;
      const patch = applyReceiptOcrBlankOnly(live.formState, res);
      const updates: Partial<FormState> = {};
      const clearErrs: FieldErrorKey[] = [];

      if (patch.nextCurrency) {
        updates.currency = patch.nextCurrency;
        const curAcct = live.resolvedAccountId ? live.allAccounts.find((a) => a.account_id === live.resolvedAccountId) : undefined;
        if (curAcct && curAcct.currency.toUpperCase() !== patch.nextCurrency) {
          updates.accountValue = "";
          setAccountSwitchHint(`已自动切换为 ${patch.nextCurrency} 默认手工账户（原账户币种为 ${curAcct.currency}）`);
        }
      }
      if (patch.nextAmountInput) {
        updates.amountInput = patch.nextAmountInput;
        clearErrs.push("amount", "general");
      }
      if (patch.nextMerchant) {
        updates.merchant = patch.nextMerchant;
        clearErrs.push("merchant", "general");
        if (!live.catPicked && live.eligibleCount > 0) {
          const suggested = live.merchantCategoryMap.get(patch.nextMerchant);
          if (suggested) {
            updates.categoryValue = suggested;
            setFlags((f) => ({ ...f, catSuggested: true }));
          }
        }
      }
      if (patch.nextBusinessDate) {
        updates.businessDate = patch.nextBusinessDate;
        clearErrs.push("businessDate", "general");
      }
      if (Object.keys(updates).length > 0) patchForm(updates, clearErrs);

      const summary =
        patch.filledFields.length > 0 && patch.skippedFields.length > 0
          ? `已填入空白字段：${patch.filledFields.join("、")}（保留已填：${patch.skippedFields.join("、")}）`
          : patch.filledFields.length > 0
            ? `已填入空白字段：${patch.filledFields.join("、")}`
            : patch.skippedFields.length > 0
              ? `已有手工内容未覆盖（${patch.skippedFields.join("、")}）`
              : "未提取到可填充的空白字段，可继续手动录入";
      setOcr((prev) => ({ ...prev, result: res, summary }));
    } catch (err) {
      if (seq !== ocrRequestSeqRef.current || !isOpenRef.current) return;
      setOcr((prev) => ({
        ...prev,
        result: null,
        error: err instanceof Error && err.message ? err.message.replace(/^YUNSHU_[A-Z_]+:\s*/, "") : "本地识别失败，请手动核对录入",
      }));
    } finally {
      if (seq === ocrRequestSeqRef.current) setOcr((prev) => ({ ...prev, busy: false }));
    }
  };

  const enqueueInitialFile = (file: File) => {
    if (consumedInitialFileRef.current === file) return;
    consumedInitialFileRef.current = file;
    setFlags((f) => ({ ...f, showEvidence: true, evidenceHighlight: false }));
    const check = validateEvidenceFile(file);
    if (!check.ok) return setInitialEvidenceError(`${file.name || "剪贴板文件"}：${check.error}`);
    setInitialEvidenceError(null);
    const previewUrl = check.mimeType !== "application/pdf" ? URL.createObjectURL(file) : null;
    setQueuedFiles((prev) => [
      ...prev,
      { tempId: `q_init_${Date.now()}_${prev.length}`, file, mimeType: check.mimeType, role: "receipt", caption: "", previewUrl },
    ]);
  };

  useEffect(() => {
    if (!open && wasOpenRef.current) {
      clearQueuedFiles();
      resetOcrState();
      setFlags((f) => ({ ...f, evidenceHighlight: false }));
      setInitialEvidenceError(null);
      consumedInitialFileRef.current = null;
      wasOpenRef.current = false;
      return;
    }
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      idempotencyKeyRef.current = generateIdempotencyKey(isEdit ? "edit" : "create");
      consumedInitialFileRef.current = null;
      setFieldErrors({});
      setApiError(null);
      setBusyIntent(null);
      setInitialEvidenceError(null);
      clearQueuedFiles();
      resetOcrState();
      setEditAttachments([]);
      setMemoDraft({ ...EMPTY_MEMO_DRAFT, tags: [] });
      setMemoBaseline({ ...EMPTY_MEMO_DRAFT, tags: [] });
      setSavedState({ banner: "", count: 0 });
      setAccountSwitchHint("");
      setFxLookup({ loading: false, result: null, error: null });

      if (isEdit && entry) {
        const entryCur = (entry.currency || "CNY").toUpperCase();
        const dir = (entry.direction as EntryDirection) || "expense";
        const matchedAcct = allAccounts.find((a) => a.name === entry.account_name || a.account_id === entry.account_name);
        const next = makeFormState({
          amountInput: formatMinorForInput(entry.amount_minor, entryCur),
          currency: entryCur,
          direction: DIRECTION_OPTIONS.some((d) => d.value === dir) ? dir : "expense",
          businessDate: entry.business_date || effectiveTodayYmd,
          merchant: entry.merchant_name ?? "",
          categoryValue: entry.category_id ?? UNCATEGORIZED_VALUE,
          accountValue: matchedAcct?.account_id ?? resolveAccountIdFromName(entry.account_name),
          note: initialEditNote,
        });
        setForm(next);
        setBaseline(next);
        defaultUntouchedDateRef.current = "";
        setFlags({ currencyOverride: true, dateEdited: true, catPicked: true, catSuggested: false, showSource: false, showEvidence: false, evidenceHighlight: false });
      } else {
        const hasInitialDate = Boolean(initialDate && isValidYmd(initialDate.trim()));
        const prefillDate = hasInitialDate ? initialDate!.trim() : effectiveTodayYmd;
        const prefillMerchant = initialMerchant?.trim() ?? "";
        let prefillCat = UNCATEGORIZED_VALUE;
        let catPicked = false;
        let catSuggested = false;
        if (initialCategoryId !== undefined) {
          prefillCat = initialCategoryId && validCategoryIds.has(initialCategoryId) ? initialCategoryId : UNCATEGORIZED_VALUE;
          catPicked = true;
        } else if (prefillMerchant) {
          const inferred = merchantCategoryMap.get(prefillMerchant);
          if (inferred) {
            prefillCat = inferred;
            catSuggested = true;
          }
        }
        const storedDefaultId = readDefaultAccountPreference();
        const defaultAcct = storedDefaultId ? allAccounts.find((a) => a.account_id === storedDefaultId && a.status === "active") : undefined;
        const initialCur = defaultAcct && ENTRY_CURRENCY_OPTIONS.some((c) => c.code === defaultAcct.currency) ? defaultAcct.currency : "CNY";
        const next = makeFormState({
          currency: initialCur,
          businessDate: prefillDate,
          merchant: prefillMerchant,
          categoryValue: prefillCat,
          accountValue: defaultAcct ? defaultAcct.account_id : storedDefaultId,
        });
        setForm(next);
        setBaseline(next);
        defaultUntouchedDateRef.current = hasInitialDate ? "" : prefillDate;
        setFlags({
          currencyOverride: false, dateEdited: hasInitialDate, catPicked, catSuggested,
          showSource: false, showEvidence: Boolean(initialPastedFile || autoFocusEvidence),
          evidenceHighlight: Boolean(!initialPastedFile && autoFocusEvidence),
        });
        if (initialPastedFile) enqueueInitialFile(initialPastedFile);
      }
      if (!isEdit && !initialPastedFile && autoFocusEvidence) {
        setTimeout(() => {
          evidenceSectionRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
          evidenceSectionRef.current?.querySelector<HTMLElement>('[data-testid="evidence-paste-dropzone"]')?.focus();
        }, 50);
      } else {
        setTimeout(() => amountInputRef.current?.focus(), 40);
      }
    }
    wasOpenRef.current = open;
  }, [open, isEdit, entry, info?.dataset, info?.as_of, effectiveTodayYmd, initialMerchant, initialDate, initialCategoryId, initialPastedFile, autoFocusEvidence, merchantCategoryMap, validCategoryIds, allAccounts]);

  useEffect(() => {
    if (!open || isEdit) return;
    if (initialPastedFile) return enqueueInitialFile(initialPastedFile);
    if (autoFocusEvidence && queuedFiles.length === 0) {
      setFlags((f) => ({ ...f, showEvidence: true, evidenceHighlight: true }));
      setTimeout(() => evidenceSectionRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 40);
    }
  }, [open, isEdit, initialPastedFile, autoFocusEvidence, queuedFiles.length]);

  useEffect(() => {
    if (!open || isEdit || !ocr.auto || ocr.dismissed) return;
    const nextImage = queuedFiles.find((q) => isOcrRecognizableImage(q) && !ocrProcessedTempIdsRef.current.has(q.tempId));
    if (nextImage) void runReceiptOcr(nextImage);
  }, [open, isEdit, ocr.auto, ocr.dismissed, queuedFiles]);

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
      if (atts.length > 0 || !isMemoDraftEmpty(nextMemo)) setFlags((f) => ({ ...f, showEvidence: true }));
    });
    return () => {
      alive = false;
    };
  }, [open, isEdit, entry?.entry_id, info?.dataset]);

  useEffect(() => {
    if (!open || isEdit || flags.currencyOverride || !form.accountValue) return;
    const acct = allAccounts.find((a) => a.account_id === form.accountValue);
    if (!acct) return;
    if (acct.status === "archived") return setForm((prev) => ({ ...prev, accountValue: "" }));
    if (acct.currency && acct.currency !== form.currency && ENTRY_CURRENCY_OPTIONS.some((c) => c.code === acct.currency)) {
      setForm((prev) => ({ ...prev, currency: acct.currency }));
    }
  }, [open, isEdit, flags.currencyOverride, form.accountValue, form.currency, allAccounts]);

  useEffect(() => {
    if (!open || isEdit || form.currency === "CNY" || form.settlementChoice !== "fx_snapshot" || !isValidYmd(form.businessDate.trim())) {
      setFxLookup((prev) => (prev.loading ? { ...prev, loading: false } : prev));
      return;
    }
    let alive = true;
    setFxLookup((prev) => ({ ...prev, loading: true, error: null }));
    FX.lookupDateRate(form.currency, "CNY", form.businessDate.trim()).then(
      (res) => alive && setFxLookup({ loading: false, result: res, error: null }),
      (err: unknown) => alive && setFxLookup({ loading: false, result: null, error: parseEntryApiError(err).message }),
    );
    return () => {
      alive = false;
    };
  }, [open, isEdit, form.currency, form.settlementChoice, form.businessDate]);

  const resolvedCategoryId = form.categoryValue === UNCATEGORIZED_VALUE ? null : form.categoryValue;
  const resolvedAccountId = form.accountValue.trim();
  const selectedAccount = useMemo(
    () => (resolvedAccountId ? allAccounts.find((a) => a.account_id === resolvedAccountId) ?? null : null),
    [allAccounts, resolvedAccountId],
  );
  const editCustomNoneLabel =
    isEdit && entry?.account_name?.trim() && !selectedAccount
      ? `${entry.account_name}（保持原账户）`
      : `手工记账账户（默认 ${form.currency}）`;

  const parsedAmount = useMemo(() => parseMinorAmount(form.amountInput, form.currency), [form.amountInput, form.currency]);
  const parsedSettlementCny = useMemo(() => parseMinorAmount(form.settlementCnyInput, "CNY"), [form.settlementCnyInput]);
  const parsedInlineRate = useMemo(() => parseDecimalRate(form.settlementRateInput), [form.settlementRateInput]);
  const effectiveImpliedRate = useMemo(() => {
    if (!parsedAmount.ok || !parsedSettlementCny.ok || form.currency === "CNY") return null;
    const label = computeEffectiveRateLabel(parsedAmount.minor, form.currency, parsedSettlementCny.minor, "CNY", 4);
    return label === "—" ? null : label;
  }, [parsedAmount, parsedSettlementCny, form.currency]);

  const hasFreshLookupSnapshot = Boolean(fxLookup.result?.found && !fxLookup.result.stale && fxLookup.result.snapshot);
  const hasExplicitFxSettlement =
    (form.settlementChoice === "actual_billed" && parsedSettlementCny.ok) ||
    (form.settlementChoice === "fx_snapshot" && (hasFreshLookupSnapshot || parsedInlineRate.ok));
  const confirmFxUnavailable = !isEdit && form.currency !== "CNY" && !hasExplicitFxSettlement;
  useEffect(() => {
    if (confirmFxUnavailable && confirmOnSave) setConfirmOnSave(false);
  }, [confirmFxUnavailable, confirmOnSave]);
  const fxPreviewCnyMinor = useMemo(() => {
    if (!parsedAmount.ok || form.currency === "CNY") return null;
    if (hasFreshLookupSnapshot && fxLookup.result?.snapshot) {
      return convertMinorBigInt(parsedAmount.minor, form.currency, "CNY", fxLookup.result.snapshot.rate_num, fxLookup.result.snapshot.rate_den);
    }
    return parsedInlineRate.ok ? convertMinorBigInt(parsedAmount.minor, form.currency, "CNY", parsedInlineRate.rateNum, parsedInlineRate.rateDen) : null;
  }, [parsedAmount, form.currency, hasFreshLookupSnapshot, fxLookup.result, parsedInlineRate]);

  const memoDirty = useMemo(() => JSON.stringify(memoDraft) !== JSON.stringify(memoBaseline), [memoDraft, memoBaseline]);
  const isDirty = FORM_KEYS.some((k) => form[k] !== baseline[k]) || queuedFiles.length > 0 || memoDirty;

  const diffs = useMemo(() => {
    if (!isEdit || !entry) return [];
    const out: Array<{ label: string; before: string; after: string }> = [];
    if (form.currency !== (entry.currency || "CNY").toUpperCase()) out.push({ label: "币种", before: entry.currency || "CNY", after: form.currency });
    if (parsedAmount.ok && parsedAmount.minor !== entry.amount_minor) {
      out.push({ label: "金额", before: formatCurrencyAmount(entry.amount_minor, entry.currency), after: formatCurrencyAmount(parsedAmount.minor, form.currency) });
    }
    if (form.direction !== entry.direction) out.push({ label: "方向", before: directionLabel(entry.direction), after: directionLabel(form.direction) });
    if (form.businessDate !== entry.business_date) out.push({ label: "业务日期", before: entry.business_date, after: form.businessDate || "—" });
    const origM = (entry.merchant_name ?? "").trim();
    const nextM = form.merchant.trim();
    if (nextM !== origM) out.push({ label: "商户", before: origM || "未知商户", after: nextM || "未知商户" });
    if (resolvedCategoryId !== (entry.category_id ?? null)) out.push({ label: "分类", before: entry.category_name || "未归类", after: categoryNameById(resolvedCategoryId) });
    const origAcctId =
      allAccounts.find((a) => a.name === entry.account_name || a.account_id === entry.account_name)?.account_id ??
      resolveAccountIdFromName(entry.account_name);
    if (resolvedAccountId !== origAcctId && resolvedAccountId !== "") {
      out.push({ label: "账户", before: entry.account_name || DEFAULT_MANUAL_ACCOUNT.name, after: resolveAccountNameFromId(resolvedAccountId, accountOptions, allAccounts) });
    }
    if (form.note.trim() !== initialEditNote.trim()) out.push({ label: "备注", before: initialEditNote.trim() || "—", after: form.note.trim() || "—" });
    return out;
  }, [isEdit, entry, form, parsedAmount, resolvedCategoryId, resolvedAccountId, accountOptions, allAccounts, initialEditNote]);

  const validateForm = (): { ok: true; minor: number } | { ok: false; errors: FieldErrors } => {
    const errors: FieldErrors = {};
    const amt = parseMinorAmount(form.amountInput, form.currency);
    if (!amt.ok) errors.amount = amt.error;
    if (!form.businessDate.trim()) errors.businessDate = "请选择业务日期";
    else if (!isValidYmd(form.businessDate.trim())) errors.businessDate = "业务日期格式须为 YYYY-MM-DD";
    if (!form.merchant.trim()) errors.merchant = "请填写商户名称";
    else if (form.merchant.trim().length > 120) errors.merchant = "商户名称不能超过 120 个字符";
    if (resolvedCategoryId) {
      const cat = allManagedCategories.find((c) => c.category_id === resolvedCategoryId);
      if (cat && !categoryCompatibleWithDirection(cat.kind, form.direction)) {
        errors.direction = `当前所选分类「${cat.name}」与「${directionLabel(form.direction)}」方向不匹配，请清空分类或调整交易方向`;
      }
    }
    if (selectedAccount) {
      if (selectedAccount.status !== "active" && (!isEdit || selectedAccount.name !== entry?.account_name)) {
        errors.account = `账户「${selectedAccount.name}」已停用，请选择其他启用中的账户`;
      } else if (selectedAccount.currency.toUpperCase() !== form.currency) {
        errors.account = `账户「${selectedAccount.name}」币种为 ${selectedAccount.currency}，与当前记账币种 ${form.currency} 不一致`;
      }
    }
    if (!isEdit && form.currency !== "CNY") {
      if (form.settlementChoice === "actual_billed") {
        const cny = parseMinorAmount(form.settlementCnyInput, "CNY");
        if (!cny.ok) errors.settlementCny = cny.error;
        if (form.settlementDateInput.trim() && !isValidYmd(form.settlementDateInput.trim())) errors.settlementDate = "结算日期格式须为 YYYY-MM-DD";
      } else if (form.settlementChoice === "fx_snapshot" && !hasFreshLookupSnapshot) {
        const rateCheck = parseDecimalRate(form.settlementRateInput);
        if (!rateCheck.ok) errors.settlementRate = rateCheck.error;
        if (!form.settlementRateRefInput.trim()) errors.settlementRateRef = "请填写汇率来源说明（例如：中国银行现汇卖出价）";
      }
    }
    if (isEdit && entry && diffs.length === 0 && !memoDirty && Object.keys(errors).length === 0) {
      errors.general = "尚未修改任何字段，请调整至少一项后再保存";
    }
    if (!isMemoDraftEmpty(memoDraft) || memoDirty) {
      const memoCheck = normalizeEntityMemoInput(buildMemoPayload(entry?.entry_id || "pending", memoDraft));
      if (!memoCheck.ok) errors.general = memoCheck.error;
    }
    return Object.keys(errors).length > 0 || !amt.ok ? { ok: false, errors } : { ok: true, minor: amt.minor };
  };

  const handleClose = () => {
    if (!busy) onClose();
  };

  const selectDirection = (nextDir: EntryDirection) => {
    const patch: Partial<FormState> = { direction: nextDir };
    if (form.categoryValue !== UNCATEGORIZED_VALUE) {
      const curCat = allManagedCategories.find((c) => c.category_id === form.categoryValue);
      if (!curCat || !categoryCompatibleWithDirection(curCat.kind, nextDir)) {
        patch.categoryValue = UNCATEGORIZED_VALUE;
        setFlags((f) => ({ ...f, catSuggested: false }));
      }
    }
    patchForm(patch, ["direction", "general"]);
  };

  const selectCategory = (nextCat: string) => {
    if (busy || isCategoryDisabled) return;
    setFlags((f) => ({ ...f, catPicked: true, catSuggested: false }));
    patchForm({ categoryValue: nextCat }, ["direction", "general"]);
  };

  const handlePickMerchantChip = (chipName: string) => {
    if (busy) return;
    const patch: Partial<FormState> = { merchant: chipName };
    if (!flags.catPicked && !isCategoryDisabled) {
      const suggested = merchantCategoryMap.get(chipName);
      if (suggested) {
        patch.categoryValue = suggested;
        setFlags((f) => ({ ...f, catSuggested: true }));
      }
    }
    patchForm(patch, ["merchant", "general"]);
  };

  const handleCurrencyChange = (nextCur: string) => {
    setFlags((f) => ({ ...f, currencyOverride: true }));
    setAccountSwitchHint("");
    const patch: Partial<FormState> = { currency: nextCur };
    if (resolvedAccountId) {
      const curAcct = allAccounts.find((a) => a.account_id === resolvedAccountId);
      if (curAcct && curAcct.currency.toUpperCase() !== nextCur) {
        patch.accountValue = "";
        setAccountSwitchHint(`已自动切换为 ${nextCur} 默认手工账户（原账户币种为 ${curAcct.currency}）`);
      }
    }
    if (currencyExponent(nextCur) === 0 && form.amountInput.includes(".")) patch.amountInput = form.amountInput.split(".")[0] ?? "";
    patchForm(patch, ["amount", "account", "settlementCny", "settlementRate", "settlementRateRef", "general"]);
  };

  const submitEntry = async (keepOpen: boolean) => {
    if (busy) return;
    setApiError(null);
    const check = validateForm();
    if (!check.ok) return setFieldErrors(check.errors);
    setFieldErrors({});
    setBusyIntent(keepOpen ? "continue" : "primary");
    if (!idempotencyKeyRef.current) idempotencyKeyRef.current = generateIdempotencyKey(isEdit ? "edit" : "create");

    try {
      const trimmedMerchant = form.merchant.trim();
      const trimmedNote = form.note.trim();
      const trimmedSource = form.sourceNote.trim();
      const trimmedDate = form.businessDate.trim();

      if (!isEdit) {
        const settlement = buildSettlementInput(form, trimmedDate, hasFreshLookupSnapshot, fxLookup.result);
        const req: WriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          occurred_at: `${trimmedDate}T12:00:00+08:00`,
          amount_minor: check.minor,
          currency: form.currency,
          direction: form.direction,
          is_refund: form.direction === "refund",
          merchant_name: trimmedMerchant,
          ...(confirmOnSave
            ? { status: "confirmed" }
            : { status: "pending", pending_reason: "missing_evidence" }),
          ...(resolvedAccountId ? { account_id: resolvedAccountId } : {}),
          ...(resolvedCategoryId ? { category_id: resolvedCategoryId } : {}),
          ...(trimmedNote ? { note: trimmedNote } : {}),
          ...(trimmedSource ? { reason: trimmedSource, evidence_refs: [`manual:${trimmedSource}`] } : {}),
          ...(settlement ? { settlement } : {}),
        };
        const res = await (confirmOnSave
          ? createEntryConfirmed(req, { dataset: info?.dataset, accountOptions, accounts: allAccounts, allRows: existingRows })
          : createEntry(req, { dataset: info?.dataset, accountOptions, accounts: allAccounts, allRows: existingRows }));
        writeDesktopConfirmOnSave(confirmOnSave);
        let attachedCount = 0;
        let vaultWarning = "";
        for (let i = 0; i < queuedFiles.length; i += 1) {
          const q = queuedFiles[i]!;
          try {
            await attachEntityEvidence(
              { entity_type: "entry", entity_id: res.entry_id, role: q.role, caption: q.caption || undefined, sort_order: i, orig_filename: q.file.name || undefined, mime_type: q.mimeType, data_base64: await fileToBase64(q.file) },
              info?.dataset,
            );
            attachedCount += 1;
          } catch (e) {
            vaultWarning = formatEvidenceError(e, "上传凭证");
          }
        }
        if (!isMemoDraftEmpty(memoDraft)) {
          try {
            await upsertEntityMemo(buildMemoPayload(res.entry_id, memoDraft), info?.dataset);
          } catch (e) {
            vaultWarning = vaultWarning || formatEvidenceError(e, "保存备注");
          }
        }

        const formatted = formatCurrencyAmount(check.minor, form.currency, { symbol: true });
        const statusSummary = confirmOnSave ? "已直接确认入账并计入统计" : "已加入待确认，确认后才计入合计";
        onSuccess(
          res as WriteResult,
          `已记一笔 ${formatted} ${trimmedMerchant}（${statusSummary}${settlement ? "，已同步锁定人民币结算" : ""}${attachedCount > 0 ? `，已归档 ${attachedCount} 份凭证` : ""}）${vaultWarning ? `（凭证/备注提示：${vaultWarning}）` : ""}`,
        );

        clearQueuedFiles();
        resetOcrState();
        defaultUntouchedDateRef.current = form.businessDate;
        setInitialEvidenceError(null);
        setFlags((f) => ({ ...f, dateEdited: false, evidenceHighlight: false, catPicked: false, catSuggested: false }));

        if (keepOpen) {
          const kept = makeFormState({ currency: form.currency, direction: form.direction, businessDate: effectiveTodayYmd, accountValue: form.accountValue, settlementChoice: form.settlementChoice });
          setSavedState((s) => ({ banner: `已加入待确认：${formatted} · ${trimmedMerchant}`, count: s.count + 1 }));
          setForm(kept);
          setBaseline(kept);
          setMemoDraft({ ...EMPTY_MEMO_DRAFT, tags: [] });
          setMemoBaseline({ ...EMPTY_MEMO_DRAFT, tags: [] });
          setFieldErrors({});
          setApiError(null);
          idempotencyKeyRef.current = generateIdempotencyKey("create");
          setTimeout(() => amountInputRef.current?.focus(), 20);
        } else {
          onClose();
        }
      } else if (entry) {
        let res: WriteResult | null = null;
        if (diffs.length > 0) {
          const req: WriteRequest = {
            idempotency_key: idempotencyKeyRef.current,
            expected_revision: entry.revision,
            amount_minor: check.minor,
            ...(form.currency !== (entry.currency || "CNY").toUpperCase() ? { currency: form.currency } : {}),
            direction: form.direction,
            occurred_at: trimmedDate !== entry.business_date ? `${trimmedDate}T12:00:00+08:00` : undefined,
            merchant_name: trimmedMerchant,
            category_id: resolvedCategoryId ?? "",
            note: trimmedNote,
            ...(resolvedAccountId ? { account_id: resolvedAccountId } : {}),
            ...(trimmedSource ? { reason: trimmedSource } : {}),
          };
          res = await updateEntry(entry.entry_id, req, { dataset: info?.dataset, accountOptions, accounts: allAccounts, currentRow: entry, allRows: existingRows });
        }
        if (memoDirty) await upsertEntityMemo(buildMemoPayload(entry.entry_id, memoDraft), info?.dataset);
        if (res) onSuccess(res, `已更新 ${trimmedMerchant}（${formatCurrencyAmount(check.minor, form.currency, { symbol: true })} · 第 ${res.revision} 版）`);
        else onRefreshRequested?.();
        onClose();
      }
    } catch (err) {
      setApiError(parseEntryApiError(err));
    } finally {
      setBusyIntent(null);
    }
  };

  const amountPrefix = currencySymbol(form.currency);
  const amountExp = currencyExponent(form.currency) ?? 2;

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
          setTimeout(() => (target?.isConnected ? target.focus() : document.getElementById("main")?.focus()), 0);
        }}
      >
        <DialogHeader className="shrink-0 flex-row items-center gap-3 border-b px-6 py-4 pr-12 max-md:pl-4">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/40 text-foreground">
            {isEdit ? <PenLine className="size-4" aria-hidden="true" /> : <ReceiptText className="size-4" aria-hidden="true" />}
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle className="text-base font-semibold text-foreground">{isEdit ? "编辑账目" : "记一笔"}</DialogTitle>
            <DialogDescription className="truncate text-xs text-muted-foreground max-md:line-clamp-2 max-md:text-balance max-md:whitespace-normal">
              {isEdit && entry
                ? `修改「${entry.merchant_name?.trim() || "未知商户"}」的记录；系统会自动保留修改历史`
                : "手动记账会先进入待确认清单，核对后再计入本月合计"}
            </DialogDescription>
          </div>
        </DialogHeader>

        <form
          id={id("form")}
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            void submitEntry(false);
          }}
          onKeyDown={(e: KeyboardEvent<HTMLFormElement>) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              if (!busy) void submitEntry(false);
            }
          }}
          noValidate
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4 max-md:overscroll-contain max-md:px-4">
            <div aria-live="polite" aria-atomic="true" className={savedState.banner ? undefined : "sr-only"}>
              {savedState.banner && (
                <div key={savedState.count} role="status" data-testid="entry-continue-feedback" className="ys-feedback-success flex items-center justify-between gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive">
                  <span className="flex min-w-0 items-center gap-2">
                    <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{savedState.banner}</span>
                  </span>
                  {savedState.count > 0 && <span className="num shrink-0 text-2xs font-medium">已连续记 {savedState.count} 笔</span>}
                </div>
              )}
            </div>

            {isConfirmedEdit && (
              <div role="status" data-testid="edit-confirmed-warning" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs text-warning">
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>这笔账已确认计入统计，保存修改后系统会自动留存变更记录</span>
              </div>
            )}

            {apiError && (
              <div role="alert" data-testid="entry-form-api-error" className="flex flex-col gap-2 rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span className="leading-relaxed">{apiError.message}</span>
                </div>
                {apiError.isRevisionConflict && onRefreshRequested && (
                  <div className="flex justify-end">
                    <Button type="button" size="sm" variant="outline" onClick={() => { onRefreshRequested(); onClose(); }}>
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      刷新最新数据
                    </Button>
                  </div>
                )}
              </div>
            )}

            {fieldErrors.general && (
              <div role="alert" data-testid="entry-form-general-error" className="flex items-start gap-2 rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative">
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{fieldErrors.general}</span>
              </div>
            )}

            {/* Row 1 · 交易方向分段切换 */}
            <div className="flex flex-col gap-1.5">
              <span id={id("direction-label")} className="text-xs font-medium text-foreground">交易方向</span>
              <div
                role="radiogroup"
                aria-labelledby={id("direction-label")}
                aria-invalid={Boolean(fieldErrors.direction)}
                aria-describedby={fieldErrors.direction ? id("direction-err") : undefined}
                data-testid="entry-direction-select"
                className="grid grid-cols-4 gap-1 rounded-lg border border-border bg-muted/40 p-1"
              >
                {DIRECTION_ITEMS.map((opt, idx) => {
                  const Icon = opt.icon;
                  const active = form.direction === opt.value;
                  return (
                    <button
                      key={opt.value}
                      ref={(el) => { directionRefs.current[idx] = el; }}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={active ? 0 : -1}
                      disabled={busy}
                      data-testid={`entry-direction-${opt.value}`}
                      onClick={() => selectDirection(opt.value)}
                      onKeyDown={(e) => {
                        if (busy) return;
                        const nextIdx = moveRovingIndex(idx, DIRECTION_ITEMS.length, e.key);
                        if (nextIdx !== -1 && DIRECTION_ITEMS[nextIdx]) {
                          e.preventDefault();
                          selectDirection(DIRECTION_ITEMS[nextIdx]!.value);
                          directionRefs.current[nextIdx]?.focus();
                        }
                      }}
                      className={cn(
                        "flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-sm transition-colors disabled:pointer-events-none disabled:opacity-50 max-md:h-10",
                        active ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-border" : "text-muted-foreground hover:bg-background/50 hover:text-foreground",
                      )}
                    >
                      <Icon className={cn("size-3.5 shrink-0", active ? opt.activeIconClass : "text-muted-foreground")} aria-hidden="true" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
              <FieldError id={id("direction-err")} message={fieldErrors.direction} />
            </div>

            {/* Row 2 · Hero 金额输入区 + 币种选择 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={id("amount")} className="text-xs font-medium text-foreground">
                  {form.currency === "CNY" ? "金额（元）" : `金额（${form.currency}）`}
                  <span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-2xs text-muted-foreground">
                    {parsedAmount.ok ? (amountExp === 0 ? "零小数 · 整数存储" : "精确到分 · 整数存储") : amountExp === 0 ? "正整数" : "正数，最多两位小数"}
                  </span>
                  <Select value={form.currency} disabled={busy} onValueChange={handleCurrencyChange}>
                    <SelectTrigger id={id("currency")} size="sm" aria-label="记账币种" data-testid="entry-currency-select" className="h-7 min-w-[5.5rem] bg-card px-2 font-mono text-xs">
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
                <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-xl font-medium text-muted-foreground select-none">
                  {amountPrefix}
                </span>
                <Input
                  ref={amountInputRef}
                  id={id("amount")}
                  name="amount"
                  type="text"
                  inputMode={amountExp === 0 ? "numeric" : "decimal"}
                  autoComplete="off"
                  placeholder={amountExp === 0 ? "0" : "0.00"}
                  value={form.amountInput}
                  disabled={busy}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.amount)}
                  aria-describedby={fieldErrors.amount ? id("amount-err") : undefined}
                  data-testid="entry-amount-input"
                  className={cn(
                    "num h-14 rounded-xl bg-muted/20 pr-4 text-right text-3xl font-semibold md:text-3xl",
                    amountPrefix.trim().length >= 3 ? "pl-16" : amountPrefix.trim().length >= 2 ? "pl-14" : "pl-10",
                    fieldErrors.amount && "border-negative focus-visible:border-negative focus-visible:ring-negative/30",
                  )}
                  onChange={(e) => patchForm({ amountInput: formatCurrencyTyping(e.target.value, form.currency) }, ["amount", "general"])}
                  onBlur={() => {
                    const check = parseMinorAmount(form.amountInput, form.currency);
                    if (check.ok) setForm((prev) => ({ ...prev, amountInput: formatMinorForInput(check.minor, prev.currency) }));
                  }}
                />
              </div>
              <FieldError id={id("amount-err")} testId="entry-amount-error" message={fieldErrors.amount} />
            </div>

            {/* Row 3 · 商户 + 业务日期（统一 Spatial 中文 DatePicker） */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.35fr_1fr]">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={id("merchant")} className="text-xs font-medium text-foreground">
                  商户 / 交易对方<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Input
                  id={id("merchant")}
                  name="merchant"
                  type="text"
                  list={id("merchant-list")}
                  placeholder="例如：腾讯云、星巴克、盒马鲜生"
                  value={form.merchant}
                  disabled={busy}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.merchant)}
                  aria-describedby={fieldErrors.merchant ? id("merchant-err") : undefined}
                  data-testid="entry-merchant-input"
                  className={cn("h-9 text-sm max-md:h-11", fieldErrors.merchant && "border-negative")}
                  onChange={(e) => patchForm({ merchant: e.target.value }, ["merchant", "general"])}
                />
                <datalist id={id("merchant-list")} data-testid="entry-merchant-datalist">
                  {topMerchants.map((name) => <option key={name} value={name} />)}
                </datalist>
                {!isEdit && quickMerchants.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5" aria-label="常用商户快捷填入">
                    {quickMerchants.map((name) => (
                      <button
                        key={name}
                        type="button"
                        disabled={busy}
                        onClick={() => handlePickMerchantChip(name)}
                        className={cn(
                          "rounded-md border px-2 py-1 text-xs transition-colors disabled:pointer-events-none disabled:opacity-50 max-md:min-h-8 max-md:px-3",
                          form.merchant.trim() === name ? "border-ring bg-muted/60 font-medium text-foreground" : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                )}
                <FieldError id={id("merchant-err")} testId="entry-merchant-error" message={fieldErrors.merchant} />
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={id("date")} className="text-xs font-medium text-foreground">
                    业务日期<span className="text-negative" aria-hidden="true"> *</span>
                  </label>
                  {!isEdit && (
                    <div className="flex items-center gap-1">
                      {[{ label: "今天", ymd: todayYmd }, { label: "昨天", ymd: yesterdayYmd }].map((q) => (
                        <button
                          key={q.label}
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setFlags((f) => ({ ...f, dateEdited: true }));
                            patchForm({ businessDate: q.ymd }, ["businessDate", "general"]);
                          }}
                          className={cn(
                            "rounded-md px-1.5 py-0.5 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 max-md:min-h-8 max-md:px-3",
                            form.businessDate === q.ymd ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                          )}
                        >
                          {q.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <DatePicker
                  id={id("date")}
                  today={todayYmd}
                  value={form.businessDate}
                  disabled={busy}
                  aria-label="业务日期"
                  aria-invalid={Boolean(fieldErrors.businessDate)}
                  data-testid="entry-date-input"
                  className={cn("w-full max-md:[&>button]:h-11", fieldErrors.businessDate && "[&>button]:border-negative")}
                  onValueChange={(nextIso) => {
                    setFlags((f) => ({ ...f, dateEdited: true }));
                    patchForm({ businessDate: nextIso }, ["businessDate", "general"]);
                  }}
                />
                {!preview && form.businessDate.trim() > todayInShanghai() && (
                  <p className="text-xs text-muted-foreground">业务日期晚于今天，保存后可在待确认队列查看</p>
                )}
                <FieldError id={id("date-err")} testId="entry-date-error" message={fieldErrors.businessDate} />
              </div>
            </div>

            {/* Row 3.5 · 外币账目内联「人民币结算」面板 */}
            {!isEdit && form.currency !== "CNY" && (
              <section aria-label="人民币结算" data-testid="entry-settlement-card" className="flex flex-col gap-3 rounded-xl border border-border bg-muted/25 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <ArrowRightLeft className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span className="text-xs font-semibold text-foreground">人民币结算</span>
                    <span className="rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">{form.currency} → CNY</span>
                  </div>
                  <span className="text-2xs text-muted-foreground">原币金额保持不变，同步锁定人民币统计口径</span>
                </div>

                <div role="radiogroup" aria-label="人民币结算方式" className="grid grid-cols-1 gap-1 rounded-lg border border-border bg-background/70 p-1 sm:grid-cols-3">
                  {SETTLEMENT_TABS.map((tab) => {
                    const active = form.settlementChoice === tab.value;
                    return (
                      <button
                        key={tab.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={busy}
                        data-testid={`entry-settlement-mode-${tab.value}`}
                        onClick={() => patchForm({ settlementChoice: tab.value }, ["settlementCny", "settlementDate", "settlementRate", "settlementRateRef"])}
                        className={cn(
                          "flex min-h-8 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs transition-colors max-md:min-h-9",
                          active ? "bg-muted font-medium text-foreground ring-1 ring-border" : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                        )}
                      >
                        <span className="truncate">{tab.label}</span>
                        {tab.badge && <span className="rounded bg-positive-bg px-1 py-0.5 text-2xs font-medium text-positive">{tab.badge}</span>}
                      </button>
                    );
                  })}
                </div>

                {form.settlementChoice === "actual_billed" && (
                  <div className="flex flex-col gap-2.5" data-testid="entry-settlement-actual-panel">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <label htmlFor={id("stl-cny")} className="text-xs font-medium text-foreground">
                          实付人民币（元）<span className="text-negative" aria-hidden="true"> *</span>
                        </label>
                        <span className="num text-2xs text-muted-foreground" data-testid="entry-settlement-implied-rate">
                          {effectiveImpliedRate ? `隐含汇率：1 ${form.currency} ≈ ${effectiveImpliedRate} CNY` : "输入原币与实付人民币后自动反推汇率"}
                        </span>
                      </div>
                      <div className="relative">
                        <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-medium text-muted-foreground">¥</span>
                        <Input
                          id={id("stl-cny")}
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="例如：718.24"
                          value={form.settlementCnyInput}
                          disabled={busy}
                          aria-invalid={Boolean(fieldErrors.settlementCny)}
                          aria-describedby={fieldErrors.settlementCny ? id("stl-cny-err") : undefined}
                          data-testid="entry-settlement-cny-input"
                          className={cn("num h-9 bg-background pl-7 text-right text-sm font-medium max-md:h-11", fieldErrors.settlementCny && "border-negative")}
                          onChange={(e) => patchForm({ settlementCnyInput: formatCurrencyTyping(e.target.value, "CNY") }, ["settlementCny"])}
                          onBlur={() => {
                            const check = parseMinorAmount(form.settlementCnyInput, "CNY");
                            if (check.ok) patchForm({ settlementCnyInput: formatMinorForInput(check.minor, "CNY") });
                          }}
                        />
                      </div>
                      <FieldError id={id("stl-cny-err")} message={fieldErrors.settlementCny} />
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="flex flex-col gap-1">
                        <label htmlFor={id("stl-date")} className="text-2xs font-medium text-muted-foreground">入账/结算日期（默认同业务日期）</label>
                        <DatePicker
                          id={id("stl-date")}
                          size="sm"
                          today={todayYmd}
                          value={form.settlementDateInput || form.businessDate}
                          disabled={busy}
                          aria-label="入账或结算日期"
                          aria-invalid={Boolean(fieldErrors.settlementDate)}
                          data-testid="entry-settlement-date-input"
                          className={cn("w-full [&>button]:bg-background max-md:[&>button]:h-10", fieldErrors.settlementDate && "[&>button]:border-negative")}
                          onValueChange={(nextIso) => patchForm({ settlementDateInput: nextIso }, ["settlementDate"])}
                        />
                        <FieldError id={id("stl-date-err")} message={fieldErrors.settlementDate} />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label htmlFor={id("stl-note")} className="text-2xs font-medium text-muted-foreground">结算说明（可选）</label>
                        <Input
                          id={id("stl-note")}
                          type="text"
                          placeholder="银行入账实付"
                          value={form.settlementNoteInput}
                          disabled={busy}
                          data-testid="entry-settlement-note-input"
                          className="h-8 bg-background text-xs max-md:h-10"
                          onChange={(e) => patchForm({ settlementNoteInput: e.target.value })}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {form.settlementChoice === "fx_snapshot" && (
                  <div className="flex flex-col gap-2.5" data-testid="entry-settlement-fx-panel">
                    {fxLookup.loading ? (
                      <p className="text-xs text-muted-foreground">正在查询 {form.businessDate} 的 {form.currency} → CNY 汇率快照…</p>
                    ) : fxLookup.error ? (
                      <div role="alert" className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative">{fxLookup.error}</div>
                    ) : hasFreshLookupSnapshot && fxLookup.result?.snapshot ? (
                      <div className="flex flex-col gap-1.5 rounded-lg border border-positive/35 bg-positive-bg px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-medium text-positive">
                            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                            <span>{formatRate(form.currency, "CNY", fxLookup.result.snapshot.rate_num, fxLookup.result.snapshot.rate_den)}</span>
                          </span>
                          <span className="num text-2xs text-muted-foreground">{fxLookup.result.snapshot.rate_ref}</span>
                        </div>
                        <p className="num text-xs text-foreground" data-testid="entry-settlement-fx-preview">
                          {fxPreviewCnyMinor != null ? `预计锁定人民币结算：${formatCurrencyAmount(fxPreviewCnyMinor, "CNY")}` : "输入原币金额后显示预计人民币结算金额"}
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2.5">
                        <div className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
                          {fxLookup.result?.stale && fxLookup.result.snapshot
                            ? `已有快照（${formatRate(form.currency, "CNY", fxLookup.result.snapshot.rate_num, fxLookup.result.snapshot.rate_den)}）在 ${form.businessDate} 已过有效期，请补录当日汇率`
                            : `暂未记录 ${form.businessDate} 的 ${form.currency} → CNY 汇率，录入后将自动建立快照并完成结算`}
                        </div>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <div className="flex flex-col gap-1">
                            <label htmlFor={id("stl-rate")} className="text-xs font-medium text-foreground">
                              当日汇率（1 {form.currency} = ? CNY）<span className="text-negative" aria-hidden="true"> *</span>
                            </label>
                            <Input
                              id={id("stl-rate")}
                              type="text"
                              inputMode="decimal"
                              placeholder="例如：7.25"
                              value={form.settlementRateInput}
                              disabled={busy}
                              aria-invalid={Boolean(fieldErrors.settlementRate)}
                              aria-describedby={fieldErrors.settlementRate ? id("stl-rate-err") : undefined}
                              data-testid="entry-settlement-rate-input"
                              className={cn("num h-8 bg-background text-xs max-md:h-10", fieldErrors.settlementRate && "border-negative")}
                              onChange={(e) => patchForm({ settlementRateInput: e.target.value }, ["settlementRate"])}
                            />
                            <FieldError id={id("stl-rate-err")} message={fieldErrors.settlementRate} />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label htmlFor={id("stl-rate-ref")} className="text-xs font-medium text-foreground">
                              汇率来源说明<span className="text-negative" aria-hidden="true"> *</span>
                            </label>
                            <Input
                              id={id("stl-rate-ref")}
                              type="text"
                              placeholder="例如：中国银行现汇卖出价"
                              value={form.settlementRateRefInput}
                              disabled={busy}
                              aria-invalid={Boolean(fieldErrors.settlementRateRef)}
                              aria-describedby={fieldErrors.settlementRateRef ? id("stl-rate-ref-err") : undefined}
                              data-testid="entry-settlement-rate-ref-input"
                              className={cn("h-8 bg-background text-xs max-md:h-10", fieldErrors.settlementRateRef && "border-negative")}
                              onChange={(e) => patchForm({ settlementRateRefInput: e.target.value }, ["settlementRateRef"])}
                            />
                            <FieldError id={id("stl-rate-ref-err")} message={fieldErrors.settlementRateRef} />
                          </div>
                        </div>
                        <p className="num text-xs text-muted-foreground" data-testid="entry-settlement-fx-preview">
                          {fxPreviewCnyMinor != null ? `按所填汇率预计结算：${formatCurrencyAmount(fxPreviewCnyMinor, "CNY")}` : "输入原币金额与当日汇率后显示预计人民币金额"}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {form.settlementChoice === "skip" && (
                  <p className="text-xs leading-relaxed text-muted-foreground" data-testid="entry-settlement-skip-hint">
                    将以原币（{form.currency}）记入待确认清单，出账后可在账目详情侧边栏随时补录实付人民币金额或锁定当日汇率。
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
                <span id={id("category-label")} className="text-xs font-medium text-foreground">分类</span>
                <span className="text-2xs text-muted-foreground">
                  {isCategoryDisabled ? `暂无${directionLabel(form.direction)}类分类，可在「分类 → 分类管理」新建` : flags.catSuggested ? "已按常用商户自动推荐" : "点选或方向键切换"}
                </span>
              </div>
              <div role="radiogroup" aria-labelledby={id("category-label")} aria-disabled={isCategoryDisabled} data-testid="entry-category-grid" className={cn("grid grid-cols-3 gap-2 sm:grid-cols-6", isCategoryDisabled && "opacity-55")}>
                {categoryGridItems.map((cat, idx) => {
                  const selected = form.categoryValue === cat.id;
                  return (
                    <button
                      key={cat.id}
                      ref={(el) => { categoryRefs.current[idx] = el; }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={!isCategoryDisabled && selected ? 0 : -1}
                      disabled={busy || isCategoryDisabled}
                      data-testid={`entry-category-option-${cat.id}`}
                      onClick={() => selectCategory(cat.id)}
                      onKeyDown={(e) => {
                        if (busy || isCategoryDisabled) return;
                        const nextIdx = moveRovingIndex(idx, categoryGridItems.length, e.key);
                        if (nextIdx !== -1 && categoryGridItems[nextIdx]) {
                          e.preventDefault();
                          selectCategory(categoryGridItems[nextIdx]!.id);
                          categoryRefs.current[nextIdx]?.focus();
                        }
                      }}
                      className={cn(
                        "flex h-8 items-center justify-center gap-1 rounded-lg border px-2 text-xs transition-colors disabled:cursor-not-allowed max-md:h-10",
                        selected ? "border-ring bg-muted/50 font-medium text-foreground" : "border-border bg-background text-muted-foreground hover:bg-muted/30 hover:text-foreground",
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
                <label htmlFor={id("account")} className="text-xs font-medium text-foreground">账户</label>
                <AccountSelect
                  id={id("account")}
                  value={form.accountValue}
                  accounts={allAccounts}
                  noneValue=""
                  noneLabel={editCustomNoneLabel}
                  placeholder="选择账户"
                  includeArchived={isEdit}
                  disabled={busy}
                  aria-label="账户"
                  aria-invalid={Boolean(fieldErrors.account)}
                  aria-describedby={fieldErrors.account ? id("account-err") : undefined}
                  data-testid="entry-account-select"
                  onValueChange={(nextId) => {
                    setAccountSwitchHint("");
                    const patch: Partial<FormState> = { accountValue: nextId };
                    const picked = nextId ? allAccounts.find((a) => a.account_id === nextId) : undefined;
                    if (picked?.currency) {
                      const acctCur = picked.currency.toUpperCase();
                      if (acctCur !== form.currency && ENTRY_CURRENCY_OPTIONS.some((c) => c.code === acctCur)) {
                        patch.currency = acctCur;
                        setFlags((f) => ({ ...f, currencyOverride: false }));
                        if (currencyExponent(acctCur) === 0 && form.amountInput.includes(".")) patch.amountInput = form.amountInput.split(".")[0] ?? "";
                      }
                    }
                    patchForm(patch, ["account", "general"]);
                  }}
                  onCreateSuccess={(created) => {
                    reloadAccounts();
                    const createdCur = created.currency.toUpperCase();
                    if (createdCur !== form.currency && ENTRY_CURRENCY_OPTIONS.some((c) => c.code === createdCur)) {
                      setForm((prev) => ({ ...prev, currency: createdCur }));
                      setFlags((f) => ({ ...f, currencyOverride: false }));
                    }
                  }}
                />
                {accountSwitchHint && <p className="text-2xs text-muted-foreground">{accountSwitchHint}</p>}
                <FieldError id={id("account-err")} testId="entry-account-error" message={fieldErrors.account} />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={id("note")} className="text-xs font-medium text-foreground">备注（可选）</label>
                <Input
                  id={id("note")}
                  name="note"
                  type="text"
                  placeholder="补充消费场景、商品明细或核对说明"
                  value={form.note}
                  disabled={busy}
                  data-testid="entry-note-input"
                  className="h-9 text-sm max-md:h-11"
                  onChange={(e) => patchForm({ note: e.target.value }, ["general"])}
                />
              </div>
            </div>

            {/* 折叠扩展：补充来源说明 / 修改原因 */}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                aria-expanded={flags.showSource}
                aria-controls={id("source-panel")}
                data-testid="entry-source-toggle"
                onClick={() => setFlags((f) => ({ ...f, showSource: !f.showSource }))}
                className="inline-flex w-fit items-center gap-1 rounded-md py-1 text-xs text-muted-foreground transition-colors hover:text-foreground max-md:min-h-10"
              >
                <ChevronDown className={cn("size-3.5 transition-transform", flags.showSource && "rotate-180")} aria-hidden="true" />
                <span>{isEdit ? "补充修改原因" : "补充来源说明"}</span>
                {form.sourceNote.trim() && <span className="text-2xs text-foreground">（已填写）</span>}
              </button>
              {flags.showSource && (
                <div id={id("source-panel")} className="flex flex-col gap-1.5">
                  <label htmlFor={id("source")} className="text-xs font-medium text-foreground">
                    {isEdit ? "修改原因（可选，留存历史说明）" : "来源说明（可选）"}
                  </label>
                  <Input
                    id={id("source")}
                    name="source_note"
                    type="text"
                    placeholder={isEdit ? "例如：核对纸质小票修正金额" : "可留空，或填写票据号、单据说明"}
                    value={form.sourceNote}
                    disabled={busy}
                    data-testid="entry-source-input"
                    className="h-9 text-sm max-md:h-11"
                    onChange={(e) => patchForm({ sourceNote: e.target.value })}
                  />
                </div>
              )}
            </div>

            {/* 折叠扩展：凭证截图与结构化备注 */}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                aria-expanded={flags.showEvidence}
                aria-controls={id("evidence-panel")}
                data-testid="entry-evidence-toggle"
                onClick={() => setFlags((f) => ({ ...f, showEvidence: !f.showEvidence }))}
                className="inline-flex w-fit items-center gap-1.5 rounded-md py-1 text-xs text-muted-foreground transition-colors hover:text-foreground max-md:min-h-10"
              >
                <ChevronDown className={cn("size-3.5 transition-transform", flags.showEvidence && "rotate-180")} aria-hidden="true" />
                <Paperclip className="size-3.5" aria-hidden="true" />
                <span>凭证截图与备注</span>
                {(queuedFiles.length > 0 || editAttachments.length > 0 || !isMemoDraftEmpty(memoDraft)) && (
                  <span className="num rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-foreground">
                    {isEdit ? `${editAttachments.length} 份凭证` : `${queuedFiles.length} 份待归档`}
                  </span>
                )}
              </button>

              {flags.showEvidence && (
                <div
                  ref={evidenceSectionRef}
                  id={id("evidence-panel")}
                  data-testid="entry-evidence-section"
                  className={cn(
                    "flex flex-col gap-3 rounded-lg border bg-muted/20 p-3 transition-colors",
                    flags.evidenceHighlight && queuedFiles.length === 0 ? "border-primary/60 ring-2 ring-ring/60" : "border-border",
                  )}
                >
                  {isEdit && entry ? (
                    <>
                      <EvidenceGallery
                        items={editAttachments}
                        dataset={info?.dataset}
                        compact
                        onRemoved={(removed) => setEditAttachments((prev) => prev.filter((item) => item.link_id !== removed.link_id))}
                        onUpdated={(updated) => setEditAttachments((prev) => prev.map((item) => (item.link_id === updated.link_id ? updated : item)))}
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
                      {flags.evidenceHighlight && queuedFiles.length === 0 && (
                        <p data-testid="entry-evidence-paste-hint" className="flex items-center gap-1.5 rounded-md border border-primary/25 bg-accent/50 px-2.5 py-1.5 text-xs font-medium text-foreground">
                          <Paperclip className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                          <span>按 ⌘V 直接粘贴截图</span>
                        </p>
                      )}
                      {initialEvidenceError && (
                        <p role="alert" data-testid="entry-evidence-initial-error" className="flex items-center gap-1.5 rounded-md border border-negative/40 bg-negative-bg px-2.5 py-1.5 text-xs text-negative">
                          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>{initialEvidenceError}</span>
                        </p>
                      )}
                      <EvidencePasteDropzone
                        dataset={info?.dataset}
                        listenWindowPaste={open}
                        disabled={busy}
                        compact
                        className={flags.evidenceHighlight && queuedFiles.length === 0 ? "border-primary bg-accent/40" : undefined}
                        onQueueFiles={(files: QueuedEvidenceInput[]) => {
                          setFlags((f) => ({ ...f, evidenceHighlight: false }));
                          setInitialEvidenceError(null);
                          setQueuedFiles((prev) => [
                            ...prev,
                            ...files.map((item, idx) => ({
                              tempId: `q_${Date.now()}_${prev.length + idx}`,
                              file: item.file,
                              mimeType: item.mimeType,
                              role: item.role,
                              caption: item.caption,
                              previewUrl: item.mimeType !== "application/pdf" ? URL.createObjectURL(item.file) : null,
                            })),
                          ]);
                        }}
                      />
                      {queuedFiles.length > 0 && (
                        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="entry-queued-evidence-list">
                          {queuedFiles.map((q) => (
                            <li key={q.tempId} className="flex items-center gap-2.5 rounded-lg border border-border bg-card p-2">
                              {q.previewUrl ? (
                                <img src={q.previewUrl} alt={q.caption || q.file.name} className="size-10 shrink-0 rounded border border-border object-cover" />
                              ) : (
                                <span className="grid size-10 shrink-0 place-items-center rounded border border-border bg-muted text-foreground">
                                  <FileText className="size-4" aria-hidden="true" />
                                </span>
                              )}
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-medium text-foreground">{q.caption || q.file.name}</p>
                                <p className="num truncate text-2xs text-muted-foreground">{evidenceRoleLabel(q.role)} · {formatEvidenceSize(q.file.size)}</p>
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
                                    if (!remaining.some(isOcrRecognizableImage)) resetOcrState();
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
                        <div data-testid="entry-ocr-panel" className="flex flex-col gap-2 rounded-lg border border-border bg-card p-2.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
                              <ScanText className={cn("size-3.5 shrink-0 text-info-text", ocr.busy && "animate-pulse")} aria-hidden="true" />
                              <span>纯本地 Apple Vision 识别 · 仅填充空白字段</span>
                            </span>
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                disabled={busy}
                                data-testid="entry-ocr-auto-toggle"
                                onClick={() => setOcr((p) => ({ ...p, auto: !p.auto }))}
                                className="text-2xs text-muted-foreground"
                              >
                                {ocr.auto ? "自动识别：开" : "自动识别：关"}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy || ocr.busy}
                                aria-busy={ocr.busy}
                                data-testid="entry-ocr-run-btn"
                                className="max-md:h-10"
                                onClick={() => {
                                  const imgs = queuedFiles.filter(isOcrRecognizableImage);
                                  if (imgs.length > 0) void runReceiptOcr(imgs[imgs.length - 1]!);
                                }}
                              >
                                <ScanText className={cn("size-3.5", ocr.busy && "animate-pulse")} aria-hidden="true" />
                                <span>{ocr.busy ? "本地识别中…" : "本地 Vision 识别"}</span>
                              </Button>
                            </div>
                          </div>
                          <div aria-live="polite" aria-atomic="true">
                            {ocr.busy && (
                              <p data-testid="entry-ocr-banner" className="animate-pulse rounded-md border border-info/35 bg-info-bg px-2.5 py-1.5 text-xs text-info-text">
                                正在调用本机 Apple Vision 离线识别票据（不出本机），可继续手动填写上方字段…
                              </p>
                            )}
                            {!ocr.busy && ocr.error && !ocr.dismissed && (
                              <div role="status" data-testid="entry-ocr-banner" className="flex items-start justify-between gap-2 rounded-md border border-warning/40 bg-warning-bg px-2.5 py-1.5 text-xs text-warning">
                                <span className="leading-relaxed">{ocr.error}</span>
                                <Button type="button" size="icon-xs" variant="ghost" aria-label="收起识别提示" onClick={() => setOcr((p) => ({ ...p, dismissed: true }))}>
                                  <X className="size-3" aria-hidden="true" />
                                </Button>
                              </div>
                            )}
                            {!ocr.busy && !ocr.error && ocr.result && !ocr.dismissed && (
                              <div
                                role="status"
                                data-testid="entry-ocr-banner"
                                className={cn(
                                  "flex items-start justify-between gap-2 rounded-md border px-2.5 py-2 text-xs",
                                  ocr.result.supported ? "border-border bg-muted/35 text-foreground" : "border-warning/40 bg-warning-bg text-foreground",
                                )}
                              >
                                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                  {ocr.result.supported ? (
                                    <>
                                      <span className="num truncate font-medium text-foreground">
                                        {[
                                          ocr.result.merchant_name || null,
                                          ocr.result.amount_minor != null && ocr.result.amount_minor > 0
                                            ? formatCurrencyAmount(ocr.result.amount_minor, ocr.result.currency || form.currency, { symbol: true })
                                            : null,
                                          ocr.result.occurred_date || null,
                                        ].filter(Boolean).join(" · ") || "已完成离线文本识别"}
                                      </span>
                                      {ocr.summary && <span className="text-2xs text-muted-foreground">{ocr.summary}</span>}
                                    </>
                                  ) : (
                                    <span className="leading-relaxed text-warning">
                                      {ocr.result.warnings[0] || "当前环境暂不支持本机 Apple Vision OCR，请手动录入。"}
                                    </span>
                                  )}
                                  {ocr.result.supported && ocr.result.warnings.length > 0 && (
                                    <span className="text-2xs text-warning">{ocr.result.warnings.join("；")}</span>
                                  )}
                                </div>
                                <Button type="button" size="icon-xs" variant="ghost" aria-label="收起识别结果" onClick={() => setOcr((p) => ({ ...p, dismissed: true }))}>
                                  <X className="size-3" aria-hidden="true" />
                                </Button>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  <div className="border-t border-border/70 pt-2.5">
                    <EntityMemoFields value={memoDraft} onChange={setMemoDraft} disabled={busy} compact />
                  </div>
                </div>
              )}
            </div>

            {isEdit && entry && (
              <section aria-label="修改前后对比" data-testid="entry-edit-diff" className="rounded-lg border border-border bg-muted/25 p-3">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">修改前后对比</span>
                  <span className="num text-2xs text-muted-foreground">{diffs.length > 0 ? `共 ${diffs.length} 项变更` : "暂无变更"}</span>
                </div>
                {diffs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">调整任意字段后显示变更对比。</p>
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

          <DialogFooter className="shrink-0 flex-col gap-2.5 border-t bg-popover px-6 py-3 max-md:px-4 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-col">
            {!isEdit && (
              <div className="flex w-full flex-wrap items-center justify-between gap-2">
                <label className="flex min-h-8 items-center gap-2 text-xs text-foreground">
                  <span>保存并直接确认入账</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={confirmOnSave}
                    disabled={confirmFxUnavailable}
                    data-testid="entry-confirm-on-save"
                    onClick={() => setConfirmOnSave((v) => !v)}
                    className={cn(
                      "inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border p-0.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      confirmOnSave ? "justify-end bg-primary" : "justify-start bg-muted",
                      confirmFxUnavailable && "opacity-50",
                    )}
                  >
                    <span className="block size-4 rounded-full bg-background" aria-hidden="true" />
                    <span className="sr-only">切换保存并直接确认入账</span>
                  </button>
                </label>
                {confirmFxUnavailable && (
                  <span data-testid="entry-fx-hint" className="text-xs text-warning">
                    暂无可用汇率，确认入账已关闭
                  </span>
                )}
              </div>
            )}
            <div className="flex w-full items-center justify-between gap-2">
              <span className="hidden items-center gap-1.5 text-2xs text-muted-foreground sm:inline-flex">
                <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-2xs text-foreground">⌘↵</kbd>
                <span>快速保存</span>
              </span>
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
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
