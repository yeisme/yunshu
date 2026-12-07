import { useSyncExternalStore } from "react";
import {
  FX,
  Ledger,
  type AccountSnapshot,
  type EntryRow,
  type EntrySettlement,
  type EntrySettlementInput,
  type EntrySettlementWriteRequest,
  type EntrySettlementWriteResult,
  type EntrySnapshot,
  type FXRateSnapshot,
  type WriteRequest,
  type WriteResult,
} from "@/mygo";
import { isPreview } from "@/lib/mygo-preview";
import {
  computeEffectiveRational,
  convertMinorBigInt,
  formatMinorDecimal,
} from "@/lib/fx";
import { ICONS } from "@/lib/icons";
import { normalizeNumericInput } from "@/lib/ime";
import {
  resolveManagedCategoryName,
  useCategoryProjectedRows,
} from "@/lib/categories";
import type { LucideIcon } from "lucide-react";

export type EntryDirection = "expense" | "income" | "refund" | "transfer";

export interface CategoryOption {
  id: string;
  name: string;
  kind: "expense" | "income" | "transfer";
  icon: LucideIcon;
}

/** 系统内置分类（对齐 internal/ledger/dataset.go 与 spec/domain-model.md §4） */
export const SYSTEM_CATEGORIES: CategoryOption[] = [
  { id: "cat_housing", name: "居住", kind: "expense", icon: ICONS.category.housing },
  { id: "cat_food", name: "餐饮", kind: "expense", icon: ICONS.category.food },
  { id: "cat_transport", name: "交通", kind: "expense", icon: ICONS.category.transport },
  { id: "cat_subscription", name: "订阅", kind: "expense", icon: ICONS.category.subscription },
  { id: "cat_cloud", name: "云服务", kind: "expense", icon: ICONS.category.cloud },
  { id: "cat_software", name: "软件", kind: "expense", icon: ICONS.category.software },
  { id: "cat_shopping", name: "购物", kind: "expense", icon: ICONS.category.shopping },
  { id: "cat_health", name: "健康", kind: "expense", icon: ICONS.category.health },
  { id: "cat_family", name: "家庭", kind: "expense", icon: ICONS.category.family },
  { id: "cat_other", name: "其他", kind: "expense", icon: ICONS.category.other },
];

export const UNCATEGORIZED_VALUE = "__uncategorized__";

export const DIRECTION_OPTIONS: { value: EntryDirection; label: string }[] = [
  { value: "expense", label: "支出" },
  { value: "income", label: "收入" },
  { value: "refund", label: "退款" },
  { value: "transfer", label: "转账" },
];

export interface AccountOption {
  id: string;
  name: string;
  currency: string;
}

const KNOWN_ACCOUNTS_BY_NAME: Record<string, string> = {
  招商银行储蓄卡: "acct_cmb_debit",
  招商银行信用卡: "acct_cmb_card",
  支付宝: "acct_alipay",
  微信支付: "acct_wechat",
  腾讯云账户: "acct_cloud",
  "手工记账账户 (CNY)": "acct_manual_cny",
};

export const DEFAULT_MANUAL_ACCOUNT: AccountOption = {
  id: "",
  name: "手工记账账户（默认 CNY）",
  currency: "CNY",
};

/** 从当前流水推导可选账户列表，始终保留默认手工记账账户。 */
export function deriveAccountOptions(rows: EntryRow[]): AccountOption[] {
  const seen = new Map<string, AccountOption>();
  seen.set(DEFAULT_MANUAL_ACCOUNT.id, DEFAULT_MANUAL_ACCOUNT);
  for (const r of rows) {
    const label = (r.account_name || "").trim();
    if (!label) continue;
    const mappedId = KNOWN_ACCOUNTS_BY_NAME[label];
    if (mappedId && !seen.has(mappedId)) {
      seen.set(mappedId, { id: mappedId, name: label, currency: r.currency || "CNY" });
    }
  }
  return [...seen.values()];
}

export function resolveAccountIdFromName(accountName: string): string {
  const trimmed = (accountName || "").trim();
  return KNOWN_ACCOUNTS_BY_NAME[trimmed] ?? "";
}

export function resolveAccountNameFromId(
  accountId: string,
  options: AccountOption[],
  accounts?: AccountSnapshot[],
  currency = "CNY",
): string {
  if (!accountId) return `手工记账账户 (${(currency || "CNY").toUpperCase()})`;
  const fromAccounts = accounts?.find((a) => a.account_id === accountId)?.name;
  if (fromAccounts) return fromAccounts;
  return options.find((o) => o.id === accountId)?.name ?? accountId;
}

export function categoryNameById(categoryId: string | null | undefined): string {
  if (!categoryId) return "未归类";
  const liveName = resolveManagedCategoryName(categoryId);
  if (liveName !== "未归类") return liveName;
  return SYSTEM_CATEGORIES.find((c) => c.id === categoryId)?.name ?? "未归类";
}

export function directionLabel(direction: string): string {
  return DIRECTION_OPTIONS.find((d) => d.value === direction)?.label ?? direction;
}

/** 从历史账目按出现频次取 Top N 商户，用于 datalist 自动补全。 */
export function deriveTopMerchants(rows: EntryRow[], limit = 20): string[] {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const name = (r.merchant_name ?? "").trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0], "zh-CN")))
    .slice(0, limit)
    .map(([name]) => name);
}

/** 返回 Asia/Shanghai 当前业务日 YYYY-MM-DD。 */
export function todayInShanghai(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "11";
  const d = parts.find((p) => p.type === "day")?.value ?? "24";
  return `${y}-${m}-${d}`;
}

export function isValidYmd(ymd: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const MAX_MINOR_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export type ParseYuanResult = { ok: true; minor: number } | { ok: false; error: string };

/**
 * 纯字符串 + BigInt 金额解析（元 → 整数分），零浮点运算。
 * - 支持千分位逗号与前导 ¥/￥
 * - 强制正数（> 0）
 * - 最多两位小数
 */
export function parseYuanToMinor(raw: string): ParseYuanResult {
  const trimmed = normalizeNumericInput(raw).trim();
  if (!trimmed) {
    return { ok: false, error: "请输入金额" };
  }
  const withoutSymbol = trimmed.replace(/^[¥￥]\s*/, "").replace(/\s+/g, "");
  if (withoutSymbol.startsWith("-")) {
    return { ok: false, error: "金额必须大于 0（退款请切换方向为「退款」，不要输入负号）" };
  }
  const unsigned = withoutSymbol.startsWith("+") ? withoutSymbol.slice(1) : withoutSymbol;
  const stripped = unsigned.replace(/,/g, "");

  if (!/^\d+(?:\.\d*)?$/.test(stripped) || stripped === ".") {
    return { ok: false, error: "金额格式不正确，请输入正数（例如 88.00 或 1,280.50）" };
  }

  const parts = stripped.split(".");
  const intStr = (parts[0] || "0").replace(/^0+(?=\d)/, "") || "0";
  const fracRaw = parts[1] ?? "";
  if (fracRaw.length > 2) {
    return { ok: false, error: "金额最多保留两位小数（精确到分）" };
  }
  const fracStr = fracRaw.padEnd(2, "0");

  try {
    const cents = BigInt(intStr) * 100n + BigInt(fracStr);
    if (cents <= 0n) {
      return { ok: false, error: "金额必须大于 0" };
    }
    if (cents > MAX_MINOR_BIGINT) {
      return { ok: false, error: "金额超出可存储上限" };
    }
    return { ok: true, minor: Number(cents) };
  } catch {
    return { ok: false, error: "金额格式不正确" };
  }
}

/** 整数分 → 纯整数无千分位元字符串（零浮点运算，供搜索过滤等使用）。 */
export function formatMinorPlain(minor: number): string {
  const safe = Number.isFinite(minor) ? Math.trunc(minor) : 0;
  const bi = BigInt(safe);
  const abs = bi < 0n ? -bi : bi;
  const yuanInt = abs / 100n;
  const fen = abs % 100n;
  return `${yuanInt.toString()}.${fen.toString().padStart(2, "0")}`;
}

/** 整数最小单位 → 适合输入框显示的千分位字符串（纯 BigInt 整数运算，无浮点）。 */
export function formatMinorForInput(minor: number, currency = "CNY"): string {
  const safe = Number.isFinite(minor) ? Math.trunc(minor) : 0;
  return formatMinorDecimal(safe, currency, true);
}

/** 输入时即时千分位格式化（保留用户输入中的小数点与尾部数字，不破坏正常输入）。 */
export function formatYuanTyping(raw: string): string {
  const normalizedInput = normalizeNumericInput(raw);
  const cleaned = normalizedInput.replace(/[¥￥,\s]/g, "");
  if (!cleaned) return "";
  // 允许用户先输错以便触发明确校验提示（如负号或非数字），仅对合法数字前缀加千分位
  if (!/^\d*(?:\.\d*)?$/.test(cleaned)) return normalizedInput;
  const dotIdx = cleaned.indexOf(".");
  if (dotIdx === -1) {
    const normalized = cleaned.replace(/^0+(?=\d)/, "");
    return normalized.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  const intRaw = cleaned.slice(0, dotIdx);
  const fracRaw = cleaned.slice(dotIdx + 1);
  const intNormalized = intRaw ? intRaw.replace(/^0+(?=\d)/, "") : "0";
  const intFormatted = intNormalized.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${intFormatted}.${fracRaw}`;
}

/** 生成 16–200 可见 ASCII 字符的幂等键（符合 spec/BACKEND-V18.md §4.3）。 */
export function generateIdempotencyKey(
  action: "create" | "edit" | "void" | "confirm" | "batch_cat" | "batch_void" | "settle",
): string {
  const ts = Date.now().toString(36);
  let rand = "";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint8Array(8);
    crypto.getRandomValues(buf);
    rand = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  } else {
    rand = Math.random().toString(16).slice(2, 18).padEnd(16, "0");
  }
  return `ui_${action}_${ts}_${rand}`;
}

export interface ParsedEntryError {
  code: string | null;
  message: string;
  isRevisionConflict: boolean;
  isPermissionDenied: boolean;
  retryable: boolean;
}

const KNOWN_ERROR_GUIDANCE: Record<string, { message: string; retryable: boolean }> = {
  YUNSHU_REVISION_CONFLICT: {
    message: "这笔账已被其他操作修改，请刷新后重试",
    retryable: false,
  },
  YUNSHU_IDEMPOTENCY_CONFLICT: {
    message: "相同的请求幂等键已绑定到另一笔不同输入，请重新发起提交",
    retryable: false,
  },
  YUNSHU_PERMISSION_DENIED: {
    message: "演示数据模式为只读，请切换到真实数据后再执行写入操作",
    retryable: false,
  },
  YUNSHU_NOT_FOUND: {
    message: "找不到该账目或关联的账户/分类，请刷新后核对",
    retryable: false,
  },
  YUNSHU_INVALID_ARGUMENT: {
    message: "输入参数不符合后端校验要求，请检查金额、日期与字段值",
    retryable: false,
  },
  YUNSHU_DUPLICATE: {
    message: "同来源已存在相同流水号的账目，请核对是否重复录入",
    retryable: false,
  },
  YUNSHU_STORAGE_BUSY: {
    message: "本地账本数据库暂时繁忙，请保留原表单直接重试",
    retryable: true,
  },
  YUNSHU_STORAGE_UNAVAILABLE: {
    message: "暂时无法访问本地账本数据库，请稍后重试",
    retryable: true,
  },
  YUNSHU_AUDIT_WRITE_FAILED: {
    message: "审计记录写入失败，业务变更已全部回滚，未写入脏数据",
    retryable: false,
  },
  YUNSHU_PHYSICAL_DELETE_FORBIDDEN: {
    message: "系统禁止物理删除账目，请使用作废状态变更",
    retryable: false,
  },
};

/**
 * 解析后端错误，始终保留真实 `YUNSHU_*` 错误码，严禁吞错。
 */
export function parseEntryApiError(err: unknown): ParsedEntryError {
  const raw = err instanceof Error ? err.message : String(err ?? "未知错误");
  const codeMatch = raw.match(/YUNSHU_[A-Z0-9_]+/);
  const code = codeMatch ? codeMatch[0] : null;
  const known = code ? KNOWN_ERROR_GUIDANCE[code] : undefined;

  if (code && known) {
    return {
      code,
      message: `${known.message}（${code}）`,
      isRevisionConflict: code === "YUNSHU_REVISION_CONFLICT",
      isPermissionDenied: code === "YUNSHU_PERMISSION_DENIED",
      retryable: known.retryable,
    };
  }
  if (code) {
    const cleaned = raw.replace(new RegExp(`^${code}:?\\s*`), "").trim();
    return {
      code,
      message: cleaned ? `${cleaned}（${code}）` : `操作失败（${code}）`,
      isRevisionConflict: false,
      isPermissionDenied: false,
      retryable: false,
    };
  }
  return {
    code: null,
    message: raw.trim() || "提交失败，请稍后重试",
    isRevisionConflict: false,
    isPermissionDenied: false,
    retryable: true,
  };
}

// ---------------------------------------------------------------------------
// 浏览器预览模式会话态镜像（严格仅在 isPreview() 时启用；MyGo 真桌面环境直连 Go 绑定）
// ---------------------------------------------------------------------------

type DatasetKey = "demo" | "real";

interface EntryNoteMeta {
  note: string | null;
  voided_at: string | null;
  void_reason: string | null;
}

interface PreviewBucket {
  created: EntryRow[];
  overrides: Record<string, EntryRow>;
  meta: Record<string, EntryNoteMeta>;
  settlements: Record<string, EntrySettlement[]>;
  idempotency: Record<string, { fingerprint: string; result: unknown }>;
  auditSeq: number;
  lastEventHash: string;
}

function emptyBucket(): PreviewBucket {
  return {
    created: [],
    overrides: {},
    meta: {},
    settlements: {},
    idempotency: {},
    auditSeq: 0,
    lastEventHash: "",
  };
}

const previewBuckets: Record<DatasetKey, PreviewBucket> = {
  demo: emptyBucket(),
  real: emptyBucket(),
};

let previewSnapshotVersion = 0;
const previewListeners = new Set<() => void>();

function emitPreviewChange() {
  previewSnapshotVersion += 1;
  for (const listener of previewListeners) listener();
}

function subscribePreview(listener: () => void) {
  previewListeners.add(listener);
  return () => previewListeners.delete(listener);
}

function getPreviewVersion() {
  return previewSnapshotVersion;
}

function simpleHexHash(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const partA = (h1 >>> 0).toString(16).padStart(8, "0");
  const partB = (h2 >>> 0).toString(16).padStart(8, "0");
  return `sha256:${partA}${partB}${partA}${partB}`;
}

function toDatasetKey(dataset: string | undefined): DatasetKey {
  return dataset === "real" ? "real" : "demo";
}

/**
 * 订阅浏览器预览模式下的会话写变更版本，并将新增/编辑/作废/确认合并到基础行列表。
 * 在真实 MyGo 环境下直接原样返回 baseRows（权威数据来自 SQLite）。
 */
export function mergeSessionEntryRows(baseRows: EntryRow[], dataset: string | undefined): EntryRow[] {
  const bucket = previewBuckets[toDatasetKey(dataset)];
  if (!bucket.created.length && !Object.keys(bucket.overrides).length) return baseRows;
  const merged = baseRows.map((row) => bucket.overrides[row.entry_id] ?? row);
  const ids = new Set(merged.map((row) => row.entry_id));
  return [...bucket.created.filter((row) => !ids.has(row.entry_id)).map((row) => bucket.overrides[row.entry_id] ?? row), ...merged];
}

export function useMergedEntryRows(baseRows: EntryRow[], dataset: string | undefined): EntryRow[] {
  useSyncExternalStore(subscribePreview, getPreviewVersion, getPreviewVersion);
  const merged = isPreview() ? mergeSessionEntryRows(baseRows, dataset) : baseRows;
  return useCategoryProjectedRows(merged, dataset);
}

/** 读取浏览器预览会话中已新建的账目（真实 MyGo 环境始终返回空数组）。 */
export function usePreviewCreatedEntries(dataset: string | undefined): EntryRow[] {
  const version = useSyncExternalStore(subscribePreview, getPreviewVersion, getPreviewVersion);
  void version;
  if (!isPreview()) return [];
  const bucket = previewBuckets[toDatasetKey(dataset)];
  return bucket.created.map((r) => bucket.overrides[r.entry_id] ?? r);
}

/** 读取浏览器预览会话中已记录的备注或作废元数据（用于编辑抽屉回显）。 */
export function getPreviewEntryMeta(entryId: string, dataset: string | undefined): EntryNoteMeta | null {
  if (!isPreview()) return null;
  return previewBuckets[toDatasetKey(dataset)].meta[entryId] ?? null;
}

function buildSnapshot(row: EntryRow, meta: EntryNoteMeta | undefined, nowIso: string): EntrySnapshot {
  const sourceId = `src_manual_${row.business_date}`;
  return {
    entry_id: row.entry_id,
    occurred_at: row.occurred_at,
    business_date: row.business_date,
    amount_minor: row.amount_minor,
    currency: row.currency,
    direction: row.direction,
    account_id: resolveAccountIdFromName(row.account_name) || "acct_manual_cny",
    category_id: row.category_id,
    merchant_name: row.merchant_name,
    note: meta?.note ?? null,
    status: row.status,
    pending_reason: row.pending_reason,
    confirmed_at: row.status === "confirmed" ? nowIso : null,
    excluded_reason: row.status === "excluded" ? "user_excluded" : null,
    voided_at: meta?.voided_at ?? null,
    void_reason: meta?.void_reason ?? null,
    dedupe_key: simpleHexHash(`${sourceId}|${row.entry_id}`),
    import_batch_id: null,
    lineage_id: `lin_${row.entry_id.replace(/^led_/, "")}`,
    external_ref: null,
    source_id: sourceId,
    revision: row.revision,
    source_refs: [sourceId],
    updated_at: nowIso,
    ...(row.settlement_currency ? { settlement_currency: row.settlement_currency } : {}),
    ...(row.settlement_amount_minor != null ? { settlement_amount_minor: row.settlement_amount_minor } : {}),
    ...(row.settlement_mode ? { settlement_mode: row.settlement_mode } : {}),
    ...(row.settlement_date ? { settlement_date: row.settlement_date } : {}),
    ...(row.effective_rate_num != null ? { effective_rate_num: row.effective_rate_num } : {}),
    ...(row.effective_rate_den != null ? { effective_rate_den: row.effective_rate_den } : {}),
    ...(row.fx_snapshot_id ? { fx_snapshot_id: row.fx_snapshot_id } : {}),
    ...(row.settlement_rate_ref ? { settlement_rate_ref: row.settlement_rate_ref } : {}),
  };
}

function nextPreviewWriteResult(
  bucket: PreviewBucket,
  action: string,
  before: EntrySnapshot | null,
  after: EntrySnapshot,
  nowIso: string,
): WriteResult {
  bucket.auditSeq += 1;
  const seq = bucket.auditSeq;
  const auditId = `aud_prev_${seq.toString().padStart(4, "0")}`;
  const changeId = `chg_prev_${seq.toString().padStart(4, "0")}`;
  const beforeHash = before ? simpleHexHash(JSON.stringify(before)) : "";
  const afterHash = simpleHexHash(JSON.stringify(after));
  const prevEventHash = bucket.lastEventHash;
  const eventHash = simpleHexHash(`${auditId}|${prevEventHash}|${action}|${beforeHash}|${afterHash}|${nowIso}`);
  bucket.lastEventHash = eventHash;

  return {
    entry_id: after.entry_id,
    status: after.status,
    revision: after.revision,
    audit_id: auditId,
    before_hash: beforeHash || undefined,
    after_hash: afterHash,
    prev_event_hash: prevEventHash || undefined,
    event_hash: eventHash,
    change_id: changeId,
    change_seq: seq,
    occurred_at: nowIso,
    idempotent_replay: false,
    entry: after,
  };
}

// ---------------------------------------------------------------------------
// 四大写接口统一入口（真实 MyGo 直连 Ledger.*；浏览器预览走会话态镜像）
// ---------------------------------------------------------------------------

export interface WriteCallContext {
  dataset: string | undefined;
  accountOptions?: AccountOption[];
  accounts?: AccountSnapshot[];
  currentRow?: EntryRow;
  allRows?: EntryRow[];
}

async function applyPreviewSettlementToBucket(
  bucket: PreviewBucket,
  dataset: string | undefined,
  entryId: string,
  entryAmountMinor: number,
  entryCurrency: string,
  entryBusinessDate: string,
  input: EntrySettlementInput,
  nowIso: string,
): Promise<{ settlement: EntrySettlement; snapshot?: FXRateSnapshot; rowFields: Partial<EntryRow> }> {
  const mode = (input.settlement_mode || "").trim().toLowerCase();
  if (mode !== "actual_billed" && mode !== "fx_snapshot") {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的 settlement_mode "${input.settlement_mode}"`);
  }
  const settlementCurrency = (input.settlement_currency || "CNY").trim().toUpperCase() || "CNY";
  const settlementDate = (input.settlement_date || "").trim() || entryBusinessDate;
  const lookupDate = (input.business_date || "").trim() || settlementDate;
  const settlementId = `stl_ui_${Date.now().toString(36)}_${(bucket.auditSeq + 1).toString(36)}`;
  const auditId = `aud_stl_${(bucket.auditSeq + 1).toString().padStart(4, "0")}`;

  let settledAmount = 0;
  let effNum = 1;
  let effDen = 1;
  let fxSnapshotId: string | undefined;
  let rateRef = input.rate_ref?.trim() || undefined;
  let createdSnap: FXRateSnapshot | undefined;

  if (mode === "actual_billed") {
    const amt = Number(input.settlement_amount_minor);
    if (!Number.isSafeInteger(amt) || amt <= 0) {
      throw new Error("YUNSHU_INVALID_ARGUMENT: actual_billed 模式必须提供正整数 settlement_amount_minor");
    }
    const rat = computeEffectiveRational(entryAmountMinor, entryCurrency, amt, settlementCurrency);
    if (!rat) {
      throw new Error("YUNSHU_INVALID_ARGUMENT: 无法计算有效汇率");
    }
    settledAmount = amt;
    effNum = rat.rateNum;
    effDen = rat.rateDen;
    rateRef = rateRef ?? "银行入账实付";
  } else {
    if (entryCurrency === settlementCurrency) {
      throw new Error("YUNSHU_INVALID_ARGUMENT: fx_snapshot 模式要求结算币种与原账目币种不同");
    }
    let snapMatch: FXRateSnapshot | undefined;
    if (input.fx_snapshot_id) {
      const list = await FX.listSnapshots(entryCurrency, settlementCurrency);
      snapMatch = list.find((s) => s.snapshot_id === input.fx_snapshot_id);
      if (!snapMatch) {
        const dr = await FX.lookupDateRate(entryCurrency, settlementCurrency, lookupDate);
        if (dr.snapshot?.snapshot_id === input.fx_snapshot_id) {
          snapMatch = dr.snapshot;
        }
      }
      if (!snapMatch) {
        throw new Error(`YUNSHU_NOT_FOUND: 找不到汇率快照 ${input.fx_snapshot_id}`);
      }
    } else if (input.rate_num && input.rate_den) {
      if (!Number.isSafeInteger(input.rate_num) || !Number.isSafeInteger(input.rate_den) || input.rate_num <= 0 || input.rate_den <= 0) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: rate_num 与 rate_den 必须同为正整数");
      }
      if (!rateRef) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 内联汇率快照必须提供 rate_ref");
      }
      if (dataset === "real") {
        const fxRes = await FX.recordSnapshot({
          idempotency_key: generateIdempotencyKey("settle"),
          base_currency: entryCurrency,
          quote_currency: settlementCurrency,
          rate_num: input.rate_num,
          rate_den: input.rate_den,
          rate_ref: rateRef,
          rate_timestamp: input.rate_timestamp?.trim() || `${lookupDate}T12:00:00+08:00`,
          stale_after_seconds: input.stale_after_seconds && input.stale_after_seconds > 0 ? input.stale_after_seconds : 86400,
        });
        snapMatch = fxRes.snapshot;
        createdSnap = fxRes.snapshot;
      } else {
        snapMatch = {
          snapshot_id: `fx_ui_${Date.now().toString(36)}`,
          base_currency: entryCurrency,
          quote_currency: settlementCurrency,
          rate_num: input.rate_num,
          rate_den: input.rate_den,
          rate_ref: rateRef,
          rate_timestamp: input.rate_timestamp?.trim() || `${lookupDate}T12:00:00+08:00`,
          stale_after_seconds: input.stale_after_seconds && input.stale_after_seconds > 0 ? input.stale_after_seconds : 86400,
          rounding_mode: "half_away_from_zero",
          confirmed_by: "preview-user",
          audit_id: auditId,
          created_at: nowIso,
        };
        createdSnap = snapMatch;
      }
    } else {
      const dr = await FX.lookupDateRate(entryCurrency, settlementCurrency, lookupDate);
      if (!dr.found || dr.stale || !dr.snapshot) {
        throw new Error(`YUNSHU_NOT_FOUND: ${dr.warning ?? `fx_missing:${entryCurrency}/${settlementCurrency}`}`);
      }
      snapMatch = dr.snapshot;
    }

    const converted = convertMinorBigInt(entryAmountMinor, entryCurrency, settlementCurrency, snapMatch.rate_num, snapMatch.rate_den);
    if (converted == null || converted <= 0) {
      throw new Error("YUNSHU_AMOUNT_OVERFLOW: 折算金额无效或溢出");
    }
    settledAmount = converted;
    effNum = snapMatch.rate_num;
    effDen = snapMatch.rate_den;
    fxSnapshotId = snapMatch.snapshot_id;
    rateRef = rateRef ?? snapMatch.rate_ref;
  }

  const prevList = bucket.settlements[entryId] ?? [];
  const supersededList = prevList.map((item) =>
    item.settlement_currency === settlementCurrency && !item.superseded_at
      ? { ...item, superseded_at: nowIso, superseded_by: settlementId }
      : item,
  );
  const settlement: EntrySettlement = {
    settlement_id: settlementId,
    entry_id: entryId,
    settlement_currency: settlementCurrency,
    settlement_amount_minor: settledAmount,
    settlement_mode: mode,
    settlement_date: settlementDate,
    ...(fxSnapshotId ? { fx_snapshot_id: fxSnapshotId } : {}),
    effective_rate_num: effNum,
    effective_rate_den: effDen,
    ...(rateRef ? { rate_ref: rateRef } : {}),
    ...(input.source_ref ? { source_ref: input.source_ref } : {}),
    audit_id: auditId,
    created_at: nowIso,
  };
  bucket.settlements[entryId] = [settlement, ...supersededList];

  const rowFields: Partial<EntryRow> = {
    settlement_currency: settlement.settlement_currency,
    settlement_amount_minor: settlement.settlement_amount_minor,
    settlement_mode: settlement.settlement_mode,
    settlement_date: settlement.settlement_date,
    effective_rate_num: settlement.effective_rate_num,
    effective_rate_den: settlement.effective_rate_den,
    ...(settlement.fx_snapshot_id ? { fx_snapshot_id: settlement.fx_snapshot_id } : {}),
    ...(settlement.rate_ref ? { settlement_rate_ref: settlement.rate_ref } : {}),
  };
  return { settlement, ...(createdSnap ? { snapshot: createdSnap } : {}), rowFields };
}

export async function createEntry(req: WriteRequest, ctx: WriteCallContext): Promise<WriteResult> {
  if (!isPreview()) {
    return Ledger.createEntry(req);
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.amount_minor || req.amount_minor <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 金额必须为正整数（分）");
  }
  if (req.status && req.status !== "pending") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 新增账目初始状态必须为 pending，不能直接写入 confirmed");
  }

  const fp = simpleHexHash(JSON.stringify({ op: "create", req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`create:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    }
    return { ...(hit.result as WriteResult), idempotent_replay: true };
  }

  const nowIso = new Date().toISOString();
  const businessDate = (req.occurred_at || todayInShanghai()).slice(0, 10);
  const occurredAt = req.occurred_at && req.occurred_at.includes("T") ? req.occurred_at : `${businessDate}T12:00:00+08:00`;
  const entryId = `led_ui_${Date.now().toString(36)}_${(bucket.auditSeq + 1).toString(36)}`;
  const direction = req.direction || (req.is_refund ? "refund" : "expense");
  const currency = (req.currency || "CNY").toUpperCase();
  const accountName = resolveAccountNameFromId(req.account_id ?? "", ctx.accountOptions ?? [], ctx.accounts, currency);
  const categoryId = req.category_id && req.category_id.trim() ? req.category_id.trim() : null;

  let settlementRowFields: Partial<EntryRow> = {};
  if (req.settlement) {
    const applied = await applyPreviewSettlementToBucket(
      bucket,
      ctx.dataset,
      entryId,
      req.amount_minor,
      currency,
      businessDate,
      req.settlement,
      nowIso,
    );
    settlementRowFields = applied.rowFields;
  }

  const newRow: EntryRow = {
    entry_id: entryId,
    business_date: businessDate,
    occurred_at: occurredAt,
    merchant_name: req.merchant_name?.trim() || null,
    category_id: categoryId,
    category_name: categoryNameById(categoryId),
    account_name: accountName,
    amount_minor: req.amount_minor,
    currency,
    direction,
    status: "pending",
    pending_reason: req.pending_reason || "missing_evidence",
    source_ref_count: 1 + (req.evidence_refs?.length ?? 0),
    revision: 1,
    ...settlementRowFields,
  };

  const meta: EntryNoteMeta = {
    note: req.note?.trim() || null,
    voided_at: null,
    void_reason: null,
  };
  bucket.created.unshift(newRow);
  bucket.meta[entryId] = meta;

  const snap = buildSnapshot(newRow, meta, nowIso);
  const res = nextPreviewWriteResult(bucket, "entry.record", null, snap, nowIso);
  bucket.idempotency[`create:${key}`] = { fingerprint: fp, result: res };
  emitPreviewChange();
  return res;
}

export async function updateEntry(entryId: string, req: WriteRequest, ctx: WriteCallContext): Promise<WriteResult> {
  if (!isPreview()) {
    return Ledger.updateEntry(entryId, req);
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 编辑账目必须提供正整数 expected_revision");
  }
  if (req.amount_minor != null && req.amount_minor < 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 金额必须为正整数（分）");
  }

  const fp = simpleHexHash(JSON.stringify({ op: "edit", entryId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`edit:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    }
    return { ...(hit.result as WriteResult), idempotent_replay: true };
  }

  const baseRow =
    bucket.overrides[entryId] ??
    bucket.created.find((r) => r.entry_id === entryId) ??
    ctx.allRows?.find((r) => r.entry_id === entryId) ??
    ctx.currentRow;
  if (!baseRow) throw new Error(`YUNSHU_NOT_FOUND: 找不到账目 ${entryId}`);
  if (baseRow.status === "voided") throw new Error("YUNSHU_INVALID_ARGUMENT: 已作废账目不可编辑");
  if (baseRow.revision !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${baseRow.revision}`);
  }

  const nowIso = new Date().toISOString();
  const prevMeta = bucket.meta[entryId] ?? { note: null, voided_at: null, void_reason: null };
  const beforeSnap = buildSnapshot(baseRow, prevMeta, nowIso);

  const nextCategoryId =
    req.category_id !== undefined ? (req.category_id.trim() || null) : baseRow.category_id;
  const nextBusinessDate = req.occurred_at ? req.occurred_at.slice(0, 10) : baseRow.business_date;
  const nextOccurredAt = req.occurred_at
    ? req.occurred_at.includes("T")
      ? req.occurred_at
      : `${nextBusinessDate}T12:00:00+08:00`
    : baseRow.occurred_at;
  const nextAccountName =
    req.account_id !== undefined && req.account_id !== ""
      ? resolveAccountNameFromId(req.account_id, ctx.accountOptions ?? [], ctx.accounts)
      : baseRow.account_name;

  const updatedRow: EntryRow = {
    ...baseRow,
    business_date: nextBusinessDate,
    occurred_at: nextOccurredAt,
    amount_minor: req.amount_minor && req.amount_minor > 0 ? req.amount_minor : baseRow.amount_minor,
    direction: req.direction || baseRow.direction,
    merchant_name: req.merchant_name !== undefined ? req.merchant_name.trim() || null : baseRow.merchant_name,
    category_id: nextCategoryId,
    category_name: categoryNameById(nextCategoryId),
    account_name: nextAccountName,
    revision: baseRow.revision + 1,
  };
  const nextMeta: EntryNoteMeta = {
    ...prevMeta,
    note: req.note !== undefined ? req.note.trim() || null : prevMeta.note,
  };

  bucket.overrides[entryId] = updatedRow;
  bucket.meta[entryId] = nextMeta;

  const afterSnap = buildSnapshot(updatedRow, nextMeta, nowIso);
  const res = nextPreviewWriteResult(bucket, "entry.edit", beforeSnap, afterSnap, nowIso);
  bucket.idempotency[`edit:${key}`] = { fingerprint: fp, result: res };
  emitPreviewChange();
  return res;
}

export async function voidEntry(entryId: string, req: WriteRequest, ctx: WriteCallContext): Promise<WriteResult> {
  if (!isPreview()) {
    return Ledger.voidEntry(entryId, req);
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 作废账目必须提供正整数 expected_revision");
  }

  const fp = simpleHexHash(JSON.stringify({ op: "void", entryId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`void:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    }
    return { ...(hit.result as WriteResult), idempotent_replay: true };
  }

  const baseRow =
    bucket.overrides[entryId] ??
    bucket.created.find((r) => r.entry_id === entryId) ??
    ctx.allRows?.find((r) => r.entry_id === entryId) ??
    ctx.currentRow;
  if (!baseRow) throw new Error(`YUNSHU_NOT_FOUND: 找不到账目 ${entryId}`);
  if (baseRow.revision !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${baseRow.revision}`);
  }
  if (baseRow.status === "voided") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 账目已处于作废状态");
  }

  const nowIso = new Date().toISOString();
  const prevMeta = bucket.meta[entryId] ?? { note: null, voided_at: null, void_reason: null };
  const beforeSnap = buildSnapshot(baseRow, prevMeta, nowIso);

  const voidedRow: EntryRow = {
    ...baseRow,
    status: "voided",
    pending_reason: null,
    revision: baseRow.revision + 1,
  };
  const nextMeta: EntryNoteMeta = {
    ...prevMeta,
    voided_at: nowIso,
    void_reason: req.reason?.trim() || null,
  };
  bucket.overrides[entryId] = voidedRow;
  bucket.meta[entryId] = nextMeta;

  const afterSnap = buildSnapshot(voidedRow, nextMeta, nowIso);
  const res = nextPreviewWriteResult(bucket, "entry.void", beforeSnap, afterSnap, nowIso);
  bucket.idempotency[`void:${key}`] = { fingerprint: fp, result: res };
  emitPreviewChange();
  return res;
}

export async function confirmEntries(
  entryIds: string[],
  req: WriteRequest,
  ctx: WriteCallContext,
): Promise<WriteResult[]> {
  if (!isPreview()) {
    return Ledger.confirmEntries(entryIds, req);
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (entryIds.length === 0) throw new Error("YUNSHU_INVALID_ARGUMENT: 批量确认至少需要 1 条账目 ID");

  const fp = simpleHexHash(JSON.stringify({ op: "confirm", entryIds, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`confirm:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    }
    return (hit.result as WriteResult[]).map((r) => ({ ...r, idempotent_replay: true }));
  }

  // All-or-nothing 预检（镜像后端单事务语义）
  const targets: EntryRow[] = [];
  for (const id of entryIds) {
    const row =
      bucket.overrides[id] ??
      bucket.created.find((r) => r.entry_id === id) ??
      ctx.allRows?.find((r) => r.entry_id === id);
    if (!row) throw new Error(`YUNSHU_NOT_FOUND: 找不到账目 ${id}`);
    if (row.status !== "pending") {
      if (row.status === "confirmed") {
        throw new Error(`YUNSHU_REVISION_CONFLICT: 账目 ${id} 已确认，无法重复确认`);
      }
      throw new Error(`YUNSHU_INVALID_ARGUMENT: 账目 ${id} 当前状态为 ${row.status}，仅待确认账目可确认`);
    }
    const wantRev = req.expected_revisions?.[id] ?? (req.expected_revision || 0);
    if (wantRev > 0 && row.revision !== wantRev) {
      throw new Error(`YUNSHU_REVISION_CONFLICT: 账目 ${id} 版本冲突：期望 ${wantRev}，当前 ${row.revision}`);
    }
    targets.push(row);
  }

  const nowIso = new Date().toISOString();
  const results: WriteResult[] = [];
  for (const baseRow of targets) {
    const prevMeta = bucket.meta[baseRow.entry_id] ?? { note: null, voided_at: null, void_reason: null };
    const beforeSnap = buildSnapshot(baseRow, prevMeta, nowIso);
    const confirmedRow: EntryRow = {
      ...baseRow,
      status: "confirmed",
      pending_reason: null,
      revision: baseRow.revision + 1,
    };
    bucket.overrides[baseRow.entry_id] = confirmedRow;
    const afterSnap = buildSnapshot(confirmedRow, prevMeta, nowIso);
    results.push(nextPreviewWriteResult(bucket, "entry.confirm", beforeSnap, afterSnap, nowIso));
  }

  bucket.idempotency[`confirm:${key}`] = { fingerprint: fp, result: results };
  emitPreviewChange();
  return results;
}

export async function listEntrySettlements(
  entryId: string,
  dataset: string | undefined,
): Promise<EntrySettlement[]> {
  if (!isPreview()) {
    return Ledger.listEntrySettlements(entryId);
  }
  const bucket = previewBuckets[toDatasetKey(dataset)];
  const local = bucket.settlements[entryId];
  if (local && local.length > 0) {
    return local.map((item) => ({ ...item }));
  }
  return Ledger.listEntrySettlements(entryId).catch(() => []);
}

export async function recordEntrySettlement(
  entryId: string,
  req: EntrySettlementWriteRequest,
  ctx: WriteCallContext,
): Promise<EntrySettlementWriteResult> {
  if (!isPreview()) {
    return Ledger.recordEntrySettlement(entryId, req);
  }
  if (toDatasetKey(ctx.dataset) === "demo") {
    throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，请切换到真实数据后再录入人民币结算");
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");

  const fp = simpleHexHash(JSON.stringify({ op: "settle", entryId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`settle:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    }
    return { ...(hit.result as EntrySettlementWriteResult), idempotent_replay: true };
  }

  const baseRow =
    bucket.overrides[entryId] ??
    bucket.created.find((r) => r.entry_id === entryId) ??
    ctx.allRows?.find((r) => r.entry_id === entryId) ??
    ctx.currentRow;
  if (!baseRow) throw new Error(`YUNSHU_NOT_FOUND: 找不到账目 ${entryId}`);
  if (baseRow.status === "voided") throw new Error("YUNSHU_INVALID_ARGUMENT: 已作废账目不能登记结算");

  const nowIso = new Date().toISOString();
  const prevMeta = bucket.meta[entryId] ?? { note: null, voided_at: null, void_reason: null };
  const beforeSnap = buildSnapshot(baseRow, prevMeta, nowIso);
  const applied = await applyPreviewSettlementToBucket(
    bucket,
    ctx.dataset,
    entryId,
    baseRow.amount_minor,
    baseRow.currency,
    baseRow.business_date,
    req,
    nowIso,
  );
  const updatedRow: EntryRow = {
    ...baseRow,
    ...applied.rowFields,
  };
  bucket.overrides[entryId] = updatedRow;
  const afterSnap = buildSnapshot(updatedRow, prevMeta, nowIso);
  const writeRes = nextPreviewWriteResult(bucket, "entry.settlement_record", beforeSnap, afterSnap, nowIso);
  const result: EntrySettlementWriteResult = {
    settlement_id: applied.settlement.settlement_id,
    entry_id: entryId,
    audit_id: writeRes.audit_id,
    before_hash: writeRes.before_hash,
    after_hash: writeRes.after_hash,
    prev_event_hash: writeRes.prev_event_hash,
    event_hash: writeRes.event_hash,
    change_id: writeRes.change_id,
    change_seq: writeRes.change_seq,
    occurred_at: nowIso,
    idempotent_replay: false,
    settlement: applied.settlement,
    ...(applied.snapshot ? { snapshot: applied.snapshot } : {}),
  };
  bucket.idempotency[`settle:${key}`] = { fingerprint: fp, result };
  emitPreviewChange();
  return result;
}
