
import {

  Ledger,
  type RecordConfirmResult,
  type AccountSnapshot,
  type EntryRow,
  type EntrySettlement,

  type EntrySettlementWriteRequest,
  type EntrySettlementWriteResult,

  type WriteRequest,
  type WriteResult
} from "@/mygo";

import {

  formatMinorDecimal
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
    message: "当前操作缺少写入权限。",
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

export function useMergedEntryRows(baseRows: EntryRow[], dataset?: string): EntryRow[] {
  return useCategoryProjectedRows(baseRows, dataset);
}

export interface WriteCallContext {
  dataset: string | undefined;
  accountOptions?: AccountOption[];
  accounts?: AccountSnapshot[];
  currentRow?: EntryRow;
  allRows?: EntryRow[];
}

export async function createEntry(req: WriteRequest, _ctx: WriteCallContext): Promise<WriteResult> {
  return Ledger.createEntry(req);
}

export async function createEntryConfirmed(req: WriteRequest, _ctx: WriteCallContext): Promise<RecordConfirmResult> {
  return Ledger.createEntryConfirmed(req);
}

export async function updateEntry(entryId: string, req: WriteRequest, _ctx: WriteCallContext): Promise<WriteResult> {
  return Ledger.updateEntry(entryId, req);
}

export async function voidEntry(entryId: string, req: WriteRequest, _ctx: WriteCallContext): Promise<WriteResult> {
  return Ledger.voidEntry(entryId, req);
}

export async function confirmEntries(
  entryIds: string[],
  req: WriteRequest,
  _ctx: WriteCallContext,
): Promise<WriteResult[]> {
  return Ledger.confirmEntries(entryIds, req);
}

export async function listEntrySettlements(
  entryId: string,
  _dataset: string | undefined,
): Promise<EntrySettlement[]> {
  return Ledger.listEntrySettlements(entryId);
}

export async function recordEntrySettlement(
  entryId: string,
  req: EntrySettlementWriteRequest,
  _ctx: WriteCallContext,
): Promise<EntrySettlementWriteResult> {
  return Ledger.recordEntrySettlement(entryId, req);
}
