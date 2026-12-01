// 账户消费分析纯整数分推导层：
// - 所有金额严格以整数分（minor）及 BigInt 计算，绝不出现浮点金额误差
// - 只统计 status === "confirmed" 且 direction === "expense" 的已确认支出
// - 外币流水必须按人民币结算口径（effective_cny_minor / settlement_amount_minor）折算，
//   未结算外币流水绝不混合原始外币最小单位，而是单独计数 unsettledForeignCount 显式告警
import type { AccountSnapshot, EntryRow } from "@/mygo";
import { hasCnySettlement } from "@/lib/fx";
import { monthLabel } from "@/lib/format";

export type AnalyticsEntryRow = EntryRow & {
  effective_cny_minor?: number | null;
};

const KNOWN_ACCOUNTS_BY_NAME: Record<string, string> = {
  招商银行储蓄卡: "acct_cmb_debit",
  招商银行信用卡: "acct_cmb_card",
  支付宝: "acct_alipay",
  微信支付: "acct_wechat",
  腾讯云账户: "acct_cloud",
  "手工记账账户 (CNY)": "acct_manual_cny",
};

export interface AccountSpendItem {
  account_id: string;
  name: string;
  account_type: string;
  institution: string | null;
  currency: string;
  status: string;
  settledCnyMinor: number;
  entryCount: number;
  settledEntryCount: number;
  unsettledForeignCount: number;
  /** 占已匹配账户人民币总支出的万分比（0..10000） */
  shareBps: number;
}

export interface AccountMonthlyPoint {
  /** YYYY-MM */
  month: string;
  /** e.g. "11 月" */
  label: string;
  totalCnyMinor: number;
  byAccountMinor: Record<string, number>;
}

export interface AccountCurrencyBucket {
  currency: string;
  count: number;
  shareBps: number;
}

export interface AccountTypeBucket {
  account_type: string;
  count: number;
  shareBps: number;
}

export interface AccountStructureSummary {
  totalAccounts: number;
  activeCount: number;
  archivedCount: number;
  byCurrency: AccountCurrencyBucket[];
  byType: AccountTypeBucket[];
}

export interface AccountAnalyticsResult {
  asOfMonth: string;
  months: string[];
  totalSettledCnyMinor: number;
  totalConfirmedCount: number;
  totalUnsettledForeignCount: number;
  matchedAccountCount: number;
  accountsBySpend: AccountSpendItem[];
  topAccounts: AccountSpendItem[];
  perAccountMap: Record<string, AccountSpendItem>;
  monthlySeries: AccountMonthlyPoint[];
  structure: AccountStructureSummary;
  hasConfirmedExpenses: boolean;
}

export interface DeriveAccountAnalyticsOptions {
  accounts: readonly AccountSnapshot[];
  rows: readonly AnalyticsEntryRow[];
  asOf?: string | null;
  monthsCount?: number;
  topAccountsLimit?: number;
  resolveAccountId?: (accountName: string) => string;
}

const YM_RE = /^\d{4}-\d{2}/;

function shiftYearMonth(ym: string, deltaMonths: number): string {
  const y = Number.parseInt(ym.slice(0, 4), 10);
  const m = Number.parseInt(ym.slice(5, 7), 10);
  const total = y * 12 + (m - 1) + deltaMonths;
  const ny = Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}`;
}

function resolveAsOfMonth(asOf: string | null | undefined, rows: readonly AnalyticsEntryRow[]): string {
  if (asOf && YM_RE.test(asOf.trim())) {
    return asOf.trim().slice(0, 7);
  }
  let latest = "";
  for (const r of rows) {
    if (r.business_date && YM_RE.test(r.business_date)) {
      const ym = r.business_date.slice(0, 7);
      if (ym > latest) latest = ym;
    }
  }
  if (latest) return latest;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${y}-${m}`;
}

function safeBigIntToNumber(value: bigint): number {
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (value > max) return Number.MAX_SAFE_INTEGER;
  if (value < -max) return -Number.MAX_SAFE_INTEGER;
  return Number(value);
}

/** 纯 BigInt 计算万分比（0..10000，half-up 舍入，零浮点）。 */
export function computeShareBpsBigInt(part: bigint, total: bigint): number {
  if (total <= 0n || part <= 0n) return 0;
  const raw = (part * 10000n + total / 2n) / total;
  if (raw <= 0n) return 0;
  if (raw >= 10000n) return 10000;
  return Number(raw);
}

/** 纯 BigInt 将万分比（0..10000）格式化为百分比标签。 */
export function formatShareBps(bps: number): string {
  if (!Number.isSafeInteger(bps) || bps <= 0) return "0%";
  if (bps >= 10000) return "100%";
  const bi = BigInt(bps);
  const tenths = (bi + 5n) / 10n;
  if (tenths === 0n) return "<0.1%";
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return frac === 0n ? `${whole}%` : `${whole}.${frac}%`;
}

/**
 * 解析单笔流水的已结算人民币最小单位（分）。
 * - 若为 CNY 流水，优先使用 effective_cny_minor，否则使用 amount_minor。
 * - 若为外币流水，优先使用正整数 effective_cny_minor，其次检查 CNY 结算记录 settlement_amount_minor。
 * - 未结算的外币流水返回 null，绝不将外币原值混入人民币统计。
 */
export function resolveSettledCnyMinor(row: AnalyticsEntryRow): number | null {
  const cur = (row.currency || "CNY").trim().toUpperCase();
  if (cur === "CNY") {
    if (row.effective_cny_minor != null && Number.isSafeInteger(row.effective_cny_minor)) {
      return row.effective_cny_minor;
    }
    return Number.isSafeInteger(row.amount_minor) ? row.amount_minor : 0;
  }
  if (row.effective_cny_minor != null && Number.isSafeInteger(row.effective_cny_minor) && row.effective_cny_minor > 0) {
    return row.effective_cny_minor;
  }
  if (hasCnySettlement(row)) {
    return row.settlement_amount_minor!;
  }
  return null;
}

export function deriveAccountAnalytics({
  accounts,
  rows,
  asOf,
  monthsCount = 6,
  topAccountsLimit = 6,
  resolveAccountId,
}: DeriveAccountAnalyticsOptions): AccountAnalyticsResult {
  const countMonths = Math.max(1, monthsCount);
  const asOfMonth = resolveAsOfMonth(asOf, rows);
  const months = Array.from({ length: countMonths }, (_, idx) =>
    shiftYearMonth(asOfMonth, idx - (countMonths - 1)),
  );
  const monthSet = new Set(months);

  // 1. 账户结构摘要（仅统计启用中账户，已停用账户不计入启用构成）
  const activeAccounts = accounts.filter((a) => a.status === "active");
  const archivedCount = accounts.length - activeAccounts.length;

  const currencyCounts = new Map<string, number>();
  const typeCounts = new Map<string, number>();
  for (const a of activeAccounts) {
    const cur = (a.currency || "CNY").trim().toUpperCase();
    currencyCounts.set(cur, (currencyCounts.get(cur) ?? 0) + 1);
    const typ = (a.account_type || "other").trim();
    typeCounts.set(typ, (typeCounts.get(typ) ?? 0) + 1);
  }

  const activeTotalBi = BigInt(activeAccounts.length);
  const byCurrency: AccountCurrencyBucket[] = [...currencyCounts.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .map(([currency, count]) => ({
      currency,
      count,
      shareBps: computeShareBpsBigInt(BigInt(count), activeTotalBi),
    }));

  const byType: AccountTypeBucket[] = [...typeCounts.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .map(([account_type, count]) => ({
      account_type,
      count,
      shareBps: computeShareBpsBigInt(BigInt(count), activeTotalBi),
    }));

  // 2. 构建账户索引并聚合已确认支出
  const byExactName = new Map<string, AccountSnapshot>();
  const byId = new Map<string, AccountSnapshot>();
  for (const a of accounts) {
    byExactName.set(a.name, a);
    byExactName.set(a.name.trim(), a);
    byId.set(a.account_id, a);
  }

  const matchAccount = (accountName: string): AccountSnapshot | null => {
    const raw = accountName || "";
    const trimmed = raw.trim();
    const direct = byExactName.get(raw) ?? byExactName.get(trimmed) ?? byId.get(trimmed);
    if (direct) return direct;
    const resolvedId = resolveAccountId?.(raw) || KNOWN_ACCOUNTS_BY_NAME[trimmed] || "";
    if (resolvedId) return byId.get(resolvedId) ?? null;
    return null;
  };

  interface AccAccumulator {
    account: AccountSnapshot;
    settledCnyMinor: bigint;
    entryCount: number;
    settledEntryCount: number;
    unsettledForeignCount: number;
  }

  const accMap = new Map<string, AccAccumulator>();
  for (const a of accounts) {
    accMap.set(a.account_id, {
      account: a,
      settledCnyMinor: 0n,
      entryCount: 0,
      settledEntryCount: 0,
      unsettledForeignCount: 0,
    });
  }

  const monthlyByAccount = new Map<string, Map<string, bigint>>();
  const monthlyTotals = new Map<string, bigint>();
  for (const ym of months) {
    monthlyByAccount.set(ym, new Map());
    monthlyTotals.set(ym, 0n);
  }

  let totalSettledCnyBi = 0n;
  let totalConfirmedCount = 0;
  let totalUnsettledForeignCount = 0;

  for (const r of rows) {
    if (r.status !== "confirmed" || r.direction !== "expense") continue;
    const acct = matchAccount(r.account_name);
    if (!acct) continue;
    const bucket = accMap.get(acct.account_id);
    if (!bucket) continue;

    bucket.entryCount += 1;
    totalConfirmedCount += 1;

    const settledMinor = resolveSettledCnyMinor(r);
    if (settledMinor == null) {
      bucket.unsettledForeignCount += 1;
      totalUnsettledForeignCount += 1;
      continue;
    }

    const minorBi = BigInt(settledMinor);
    bucket.settledCnyMinor += minorBi;
    bucket.settledEntryCount += 1;
    totalSettledCnyBi += minorBi;

    const ym = r.business_date?.slice(0, 7) ?? "";
    if (monthSet.has(ym)) {
      const mMap = monthlyByAccount.get(ym)!;
      mMap.set(acct.account_id, (mMap.get(acct.account_id) ?? 0n) + minorBi);
      monthlyTotals.set(ym, (monthlyTotals.get(ym) ?? 0n) + minorBi);
    }
  }

  const perAccountMap: Record<string, AccountSpendItem> = {};
  const allItems: AccountSpendItem[] = [];
  for (const acc of accMap.values()) {
    const item: AccountSpendItem = {
      account_id: acc.account.account_id,
      name: acc.account.name,
      account_type: acc.account.account_type,
      institution: acc.account.institution,
      currency: acc.account.currency,
      status: acc.account.status,
      settledCnyMinor: safeBigIntToNumber(acc.settledCnyMinor),
      entryCount: acc.entryCount,
      settledEntryCount: acc.settledEntryCount,
      unsettledForeignCount: acc.unsettledForeignCount,
      shareBps: computeShareBpsBigInt(acc.settledCnyMinor, totalSettledCnyBi),
    };
    perAccountMap[acc.account.account_id] = item;
    if (item.settledCnyMinor > 0 || item.unsettledForeignCount > 0) {
      allItems.push(item);
    }
  }

  allItems.sort((a, b) => {
    if (b.settledCnyMinor !== a.settledCnyMinor) return b.settledCnyMinor - a.settledCnyMinor;
    if (b.unsettledForeignCount !== a.unsettledForeignCount) return b.unsettledForeignCount - a.unsettledForeignCount;
    return a.name.localeCompare(b.name, "zh-CN");
  });

  const limit = Math.max(1, topAccountsLimit);
  const topAccounts = allItems.slice(0, limit);
  const topIds = topAccounts.map((a) => a.account_id);

  const monthlySeries: AccountMonthlyPoint[] = months.map((ym) => {
    const mMap = monthlyByAccount.get(ym)!;
    const byAccountMinor: Record<string, number> = {};
    for (const id of topIds) {
      byAccountMinor[id] = safeBigIntToNumber(mMap.get(id) ?? 0n);
    }
    return {
      month: ym,
      label: monthLabel(ym),
      totalCnyMinor: safeBigIntToNumber(monthlyTotals.get(ym) ?? 0n),
      byAccountMinor,
    };
  });

  return {
    asOfMonth,
    months,
    totalSettledCnyMinor: safeBigIntToNumber(totalSettledCnyBi),
    totalConfirmedCount,
    totalUnsettledForeignCount,
    matchedAccountCount: allItems.length,
    accountsBySpend: allItems,
    topAccounts,
    perAccountMap,
    monthlySeries,
    structure: {
      totalAccounts: accounts.length,
      activeCount: activeAccounts.length,
      archivedCount,
      byCurrency,
      byType,
    },
    hasConfirmedExpenses: totalSettledCnyBi > 0n || totalUnsettledForeignCount > 0,
  };
}
