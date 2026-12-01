import type {
  AssetValuation,
  CurrencyExposureItem,
  Liability,
  NetWorthChange,
  NetWorthPoint,
  WealthBridge,
} from "@/mygo";
import { currencyExponent } from "@/lib/fx";

export type NetWorthWindowMode = "3M" | "6M" | "1Y" | "ALL";

export interface NetWorthBasisOptions {
  excludeSelfUse: boolean;
  excludeLocked: boolean;
}

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  note?: string;
}

export const ASSET_CLASS_OPTIONS: readonly SelectOption[] = [
  { value: "cash", label: "现金类", note: "活期、货币基金" },
  { value: "fixed_income", label: "固收", note: "定期、短债" },
  { value: "equity", label: "权益", note: "指数基金、股票" },
  { value: "mixed", label: "混合", note: "偏股或平衡型组合" },
  { value: "locked", label: "锁定", note: "公积金、养老金等" },
  { value: "self_use", label: "自用", note: "房产、车辆等自用资产" },
] as const;

export const ASSET_TYPE_OPTIONS: readonly SelectOption[] = [
  { value: "cash", label: "现金/存款" },
  { value: "security", label: "金融证券" },
  { value: "property", label: "实物资产" },
  { value: "other", label: "其他" },
] as const;

export const LIQUIDITY_PRESETS: readonly string[] = [
  "T+0",
  "T+1",
  "T+7",
  "T+30",
  "定期/锁定",
  "长期自用",
] as const;

export const VALUATION_SOURCE_OPTIONS: readonly SelectOption[] = [
  { value: "statement", label: "对账单" },
  { value: "nav", label: "基金净值" },
  { value: "market", label: "行情报价" },
  { value: "manual_checkin", label: "手工盘点" },
  { value: "self_estimate", label: "自估" },
  { value: "broker_quote", label: "中介报价" },
  { value: "appraisal", label: "评估报告" },
  { value: "amortized", label: "摊销余额" },
] as const;

export const LIABILITY_TYPE_OPTIONS: readonly SelectOption[] = [
  { value: "credit_card", label: "信用卡" },
  { value: "bnpl", label: "先买后付" },
  { value: "consumer_loan", label: "消费贷" },
  { value: "mortgage", label: "房贷" },
  { value: "auto_loan", label: "车贷" },
  { value: "other", label: "其他" },
] as const;

export const LINK_STATUS_OPTIONS: readonly SelectOption[] = [
  { value: "manual", label: "手工维护" },
  { value: "linked", label: "已接入" },
  { value: "unlinked", label: "未接入（余额未知 ≠ 0）" },
] as const;

export const ASSET_CLASS_LABEL: Record<string, string> = Object.fromEntries(
  ASSET_CLASS_OPTIONS.map((o) => [o.value, o.label]),
);

export const VALUATION_SOURCE_LABEL: Record<string, string> = {
  statement: "对账单",
  nav: "基金净值",
  amortized: "摊销余额（不是二手价）",
  market: "行情",
  manual_checkin: "手工盘点",
  self_estimate: "自估",
  broker_quote: "中介报价",
  appraisal: "评估报告",
};

export const LIABILITY_TYPE_LABEL: Record<string, string> = {
  ...Object.fromEntries(LIABILITY_TYPE_OPTIONS.map((o) => [o.value, o.label])),
  student_loan: "助学贷款",
};

export const LINK_STATUS_LABEL: Record<string, string> = {
  linked: "已接入",
  manual: "手工维护",
  unlinked: "未接入（不知道 ≠ 0）",
};

export function defaultAssetTypeForClass(assetClass: string): string {
  switch (assetClass) {
    case "cash":
      return "cash";
    case "equity":
    case "fixed_income":
    case "mixed":
      return "security";
    case "self_use":
      return "property";
    default:
      return "other";
  }
}

export function defaultLiquidityForClass(assetClass: string): string {
  switch (assetClass) {
    case "cash":
      return "T+0";
    case "fixed_income":
    case "equity":
    case "mixed":
      return "T+1";
    case "locked":
      return "定期/锁定";
    case "self_use":
      return "长期自用";
    default:
      return "T+1";
  }
}

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export type ParseBalanceAmountResult =
  | { ok: true; minor: number | null }
  | { ok: false; error: string };

/**
 * 纯字符串 + BigInt 将用户输入的主币种金额转为整数分（或币种最小单位），严禁浮点乘除。
 */
export function parseDisplayAmountToMinor(
  raw: string,
  currency = "CNY",
  opts?: { allowZero?: boolean; optional?: boolean; fieldLabel?: string },
): ParseBalanceAmountResult {
  const label = opts?.fieldLabel ?? "金额";
  const allowZero = opts?.allowZero ?? true;
  const optional = opts?.optional ?? false;
  const trimmed = raw.trim();
  if (!trimmed) {
    if (optional) {
      return { ok: true, minor: null };
    }
    return { ok: false, error: `请输入${label}` };
  }

  const code = currency.trim().toUpperCase() || "CNY";
  const exp = currencyExponent(code) ?? 2;

  const withoutSymbol = trimmed
    .replace(/^(?:CNY|USD|HKD|EUR|JPY|GBP|SGD|AUD|CAD|CHF|KRW|KWD|BHD|OMR)\s+/i, "")
    .replace(/^[¥￥$€£₩]\s*/, "")
    .replace(/\s+/g, "");

  if (withoutSymbol.startsWith("-")) {
    return { ok: false, error: `${label}不能为负数` };
  }
  const unsigned = withoutSymbol.startsWith("+") ? withoutSymbol.slice(1) : withoutSymbol;
  const stripped = unsigned.replace(/,/g, "");

  if (/[eE]/.test(stripped)) {
    return { ok: false, error: `${label}不支持科学计数法` };
  }
  if (!/^\d+(?:\.\d*)?$/.test(stripped) || stripped === ".") {
    return { ok: false, error: `${label}格式不正确，请输入合法数字（例如 12500.50）` };
  }

  const [intRaw = "0", fracRaw = ""] = stripped.split(".");
  if (exp === 0 && fracRaw.length > 0 && !/^0+$/.test(fracRaw)) {
    return { ok: false, error: `${code} 为零小数币种，不支持小数位` };
  }
  if (fracRaw.length > exp) {
    return { ok: false, error: `${label}最多保留 ${exp} 位小数` };
  }

  const intStr = intRaw.replace(/^0+(?=\d)/, "") || "0";
  const fracStr = exp > 0 ? fracRaw.slice(0, exp).padEnd(exp, "0") : "";

  try {
    const scale = 10n ** BigInt(exp);
    const minor = BigInt(intStr) * scale + (fracStr ? BigInt(fracStr) : 0n);
    if (!allowZero && minor <= 0n) {
      return { ok: false, error: `${label}必须大于 0` };
    }
    if (minor > MAX_SAFE_BIGINT) {
      return { ok: false, error: `${label}超出可存储的安全整数范围` };
    }
    return { ok: true, minor: Number(minor) };
  } catch {
    return { ok: false, error: `${label}格式不正确` };
  }
}

/**
 * 纯 BigInt 将整数分（最小单位）格式化为表单输入字符串，避免浮点误差。
 */
export function formatMinorForBalanceInput(
  minor: number | null | undefined,
  currency = "CNY",
): string {
  if (minor == null || !Number.isSafeInteger(minor)) return "";
  const code = currency.trim().toUpperCase() || "CNY";
  const exp = currencyExponent(code) ?? 2;
  const val = BigInt(minor);
  const neg = val < 0n;
  const abs = neg ? -val : val;
  if (exp === 0) {
    return `${neg ? "-" : ""}${abs.toString()}`;
  }
  const scale = 10n ** BigInt(exp);
  const intPart = abs / scale;
  const fracPart = (abs % scale).toString().padStart(exp, "0");
  return `${neg ? "-" : ""}${intPart.toString()}.${fracPart}`;
}

export type ParsePercentBpsResult =
  | { ok: true; bps: number | null }
  | { ok: false; error: string };

/**
 * 将百分比输入（如 "4.25" 表示 4.25%）纯字符串 + BigInt 转为基点 bps（425）。
 */
export function parsePercentToBps(
  raw: string,
  opts?: { fieldLabel?: string },
): ParsePercentBpsResult {
  const label = opts?.fieldLabel ?? "利率";
  const trimmed = raw.trim().replace(/%$/, "").trim();
  if (!trimmed) {
    return { ok: true, bps: null };
  }
  if (trimmed.startsWith("-")) {
    return { ok: false, error: `${label}不能为负数` };
  }
  if (!/^\d+(?:\.\d*)?$/.test(trimmed) || trimmed === ".") {
    return { ok: false, error: `${label}格式不正确，请输入百分比数字（例如 4.25）` };
  }
  const [intRaw = "0", fracRaw = ""] = trimmed.split(".");
  if (fracRaw.length > 2) {
    return { ok: false, error: `${label}最多保留 2 位小数（精确到 1 bps）` };
  }
  const intStr = intRaw.replace(/^0+(?=\d)/, "") || "0";
  const fracStr = fracRaw.padEnd(2, "0");
  const bps = BigInt(intStr) * 100n + BigInt(fracStr);
  if (bps > 100000n) {
    return { ok: false, error: `${label}不能超过 1000%` };
  }
  return { ok: true, bps: Number(bps) };
}

/**
 * 将后端返回的年化小数比率（如 0.0425）转为表单输入字符串（"4.25"）。
 */
export function formatRatioToPercentInput(ratio: number | null | undefined): string {
  if (ratio == null || !Number.isFinite(ratio) || ratio < 0) return "";
  const bps = Math.round(ratio * 10000);
  if (!Number.isSafeInteger(bps)) return "";
  const b = BigInt(bps);
  const intPart = b / 100n;
  const fracPart = (b % 100n).toString().padStart(2, "0");
  return `${intPart.toString()}.${fracPart}`;
}

/**
 * 将 YYYY-MM-DD（或 YYYY-MM）日期字符串解析为纯整数月序号 `year * 12 + month`。
 */
export function parseYearMonthIndex(dateStr: string): number | null {
  const match = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isSafeInteger(year) || !Number.isSafeInteger(month) || month < 1 || month > 12) {
    return null;
  }
  return year * 12 + month;
}

/**
 * 根据自然日历月窗口截取净值序列（相对于最新点的 YYYY-MM-DD，纯整数 year*12+month 算术）：
 * - 3M：最近 3 个自然月（含最新点所在月）
 * - 6M：最近 6 个自然月
 * - 1Y：最近 12 个自然月
 * - ALL：全部点
 * 同月存在多次估值盘点时不会截断为仅最近 N 个数据点。
 */
export function filterNetWorthSeriesByWindow(
  points: readonly NetWorthPoint[],
  windowMode: NetWorthWindowMode,
): NetWorthPoint[] {
  if (points.length === 0 || windowMode === "ALL") {
    return [...points];
  }
  const span = windowMode === "3M" ? 3 : windowMode === "6M" ? 6 : 12;
  let latestMonth: number | null = null;
  for (const p of points) {
    const idx = parseYearMonthIndex(p.d);
    if (idx != null && (latestMonth == null || idx > latestMonth)) {
      latestMonth = idx;
    }
  }
  if (latestMonth == null) {
    return points.length <= span ? [...points] : points.slice(points.length - span);
  }
  const minMonth = latestMonth - (span - 1);
  return points.filter((p) => {
    const idx = parseYearMonthIndex(p.d);
    return idx != null && idx >= minMonth && idx <= latestMonth;
  });
}

function toSafeInt(v: bigint): number {
  if (v > MAX_SAFE_BIGINT) return Number.MAX_SAFE_INTEGER;
  if (v < -MAX_SAFE_BIGINT) return Number.MIN_SAFE_INTEGER;
  return Number(v);
}

/**
 * 使用纯整数 BigInt 计算切换口径后的净值序列（扣除自用资产 / 不含锁定资产）。
 */
export function applyNetWorthBasis(
  points: readonly NetWorthPoint[],
  basis: NetWorthBasisOptions,
): NetWorthPoint[] {
  if (!basis.excludeSelfUse && !basis.excludeLocked) {
    return [...points];
  }
  return points.map((p) => {
    const selfUse = basis.excludeSelfUse ? BigInt(Math.trunc(p.self_use_minor)) : 0n;
    const locked = basis.excludeLocked ? BigInt(Math.trunc(p.locked_minor)) : 0n;
    const deduct = selfUse + locked;
    const nextAssets = BigInt(Math.trunc(p.assets_minor)) - deduct;
    const nextNw = BigInt(Math.trunc(p.nw_minor)) - deduct;
    return {
      ...p,
      assets_minor: toSafeInt(nextAssets < 0n ? 0n : nextAssets),
      nw_minor: toSafeInt(nextNw),
      self_use_minor: basis.excludeSelfUse ? 0 : p.self_use_minor,
      locked_minor: basis.excludeLocked ? 0 : p.locked_minor,
    };
  });
}

/**
 * 当旧版或演示快照未返回 currency_exposure 时，基于资产与负债列表纯整数推导出按币种敞口汇总。
 */
export function deriveCurrencyExposureFallback(
  assets: readonly AssetValuation[],
  liabilities: readonly Liability[],
): CurrencyExposureItem[] {
  interface Acc {
    currency: string;
    assetCount: number;
    liabilityCount: number;
    origAssets: bigint;
    origLiab: bigint;
    cnyAssets: bigint;
    cnyLiab: bigint;
    fxRateNum?: number;
    fxRateDen?: number;
    fxMissing: boolean;
  }

  const map = new Map<string, Acc>();
  const ensure = (rawCur: string | undefined): Acc => {
    const currency = (rawCur || "CNY").trim().toUpperCase() || "CNY";
    let acc = map.get(currency);
    if (!acc) {
      acc = {
        currency,
        assetCount: 0,
        liabilityCount: 0,
        origAssets: 0n,
        origLiab: 0n,
        cnyAssets: 0n,
        cnyLiab: 0n,
        fxMissing: false,
      };
      map.set(currency, acc);
    }
    return acc;
  };

  let totalCnyAssets = 0n;

  for (const a of assets) {
    const acc = ensure(a.currency);
    acc.assetCount += 1;
    const orig = a.original_value_minor ?? a.market_value_minor;
    if (Number.isSafeInteger(orig)) {
      acc.origAssets += BigInt(orig);
    }
    if (a.fx_rate_num && a.fx_rate_den && !acc.fxRateNum) {
      acc.fxRateNum = a.fx_rate_num;
      acc.fxRateDen = a.fx_rate_den;
    }
    if (acc.currency !== "CNY" && (a.valuation_status === "unavailable" || !a.fx_rate_num || !a.fx_rate_den)) {
      acc.fxMissing = true;
    } else if (Number.isSafeInteger(a.market_value_minor)) {
      const cnyVal = BigInt(a.market_value_minor);
      acc.cnyAssets += cnyVal;
      totalCnyAssets += cnyVal;
    }
  }

  for (const l of liabilities) {
    const acc = ensure(l.currency);
    acc.liabilityCount += 1;
    if (l.link_status === "unlinked") continue;
    const orig = l.original_balance_minor ?? l.balance_minor;
    if (orig != null && Number.isSafeInteger(orig)) {
      acc.origLiab += BigInt(orig);
    }
    if (l.fx_rate_num && l.fx_rate_den && !acc.fxRateNum) {
      acc.fxRateNum = l.fx_rate_num;
      acc.fxRateDen = l.fx_rate_den;
    }
    if (acc.currency !== "CNY" && (!l.fx_rate_num || !l.fx_rate_den) && l.balance_minor == null) {
      acc.fxMissing = true;
    } else if (l.balance_minor != null && Number.isSafeInteger(l.balance_minor)) {
      acc.cnyLiab += BigInt(l.balance_minor);
    }
  }

  const out: CurrencyExposureItem[] = [];
  for (const acc of map.values()) {
    const net = acc.cnyAssets - acc.cnyLiab;
    const shareRatio =
      totalCnyAssets > 0n && !acc.fxMissing
        ? Number((acc.cnyAssets * 10000n) / totalCnyAssets) / 10000
        : undefined;
    out.push({
      currency: acc.currency,
      asset_count: acc.assetCount,
      liability_count: acc.liabilityCount,
      original_assets_minor: toSafeInt(acc.origAssets),
      original_liabilities_minor: toSafeInt(acc.origLiab),
      cny_assets_minor: toSafeInt(acc.cnyAssets),
      cny_liabilities_minor: toSafeInt(acc.cnyLiab),
      cny_net_minor: toSafeInt(net),
      ...(acc.fxRateNum ? { fx_rate_num: acc.fxRateNum } : {}),
      ...(acc.fxRateDen ? { fx_rate_den: acc.fxRateDen } : {}),
      fx_missing: acc.fxMissing,
      ...(shareRatio !== undefined ? { share_ratio: shareRatio } : {}),
    });
  }

  out.sort((a, b) => {
    if (a.currency === "CNY") return -1;
    if (b.currency === "CNY") return 1;
    return a.currency.localeCompare(b.currency);
  });
  return out;
}

/**
 * 当演示或旧版快照缺少 wealth_bridge 时，使用纯 BigInt 从 net_worth_series 与 net_worth_change 构造瀑布桥接数据。
 */
export function deriveWealthBridgeFallback(
  series: readonly NetWorthPoint[],
  change?: NetWorthChange | null,
): WealthBridge | null {
  if (series.length === 0) return null;
  const first = series[0]!;
  const last = series[series.length - 1]!;
  if (series.length === 1) {
    return {
      start_date: first.d,
      end_date: last.d,
      opening_minor: first.nw_minor,
      savings_minor: 0,
      market_delta_minor: 0,
      depreciation_minor: 0,
      liabilities_delta_minor: 0,
      closing_minor: last.nw_minor,
      delta_minor: 0,
      basis_note: "首期净值快照基准",
    };
  }

  const opening = BigInt(first.nw_minor);
  const closing = BigInt(last.nw_minor);
  const delta = closing - opening;

  if (change) {
    const savings = BigInt(change.savings_minor);
    const market = BigInt(change.market_minor);
    const dep = BigInt(change.depreciation_minor);
    // 确保 opening + savings + market - dep - liabilities_delta === closing
    const liabDelta = savings + market - dep - delta;
    return {
      start_date: first.d,
      end_date: last.d,
      opening_minor: toSafeInt(opening),
      savings_minor: toSafeInt(savings),
      market_delta_minor: toSafeInt(market),
      depreciation_minor: toSafeInt(dep),
      liabilities_delta_minor: toSafeInt(liabDelta),
      closing_minor: toSafeInt(closing),
      delta_minor: toSafeInt(delta),
      basis_note: "期初至期末净值归因：结余储蓄、市场估值波动、折旧与负债变动",
    };
  }

  const cashDelta = BigInt(last.cash_minor) - BigInt(first.cash_minor);
  const assetsDelta = BigInt(last.assets_minor) - BigInt(first.assets_minor);
  const marketDelta = assetsDelta - cashDelta;
  const liabDelta = BigInt(last.liabilities_minor) - BigInt(first.liabilities_minor);
  return {
    start_date: first.d,
    end_date: last.d,
    opening_minor: toSafeInt(opening),
    savings_minor: toSafeInt(cashDelta),
    market_delta_minor: toSafeInt(marketDelta),
    depreciation_minor: 0,
    liabilities_delta_minor: toSafeInt(liabDelta),
    closing_minor: toSafeInt(closing),
    delta_minor: toSafeInt(delta),
    basis_note: "期初至期末净值变化归因",
  };
}

export function isRealBalanceDataset(dataset?: string | null): boolean {
  return dataset === "real";
}

export function canMutateBalanceDataset(
  dataset: string | null | undefined,
  previewRuntime: boolean,
): boolean {
  return isRealBalanceDataset(dataset) || previewRuntime;
}

export function getBalanceWriteNotice(
  dataset: string | null | undefined,
  previewRuntime: boolean,
): { readOnly: boolean; message: string } | null {
  if (isRealBalanceDataset(dataset)) return null;
  if (previewRuntime) {
    return {
      readOnly: false,
      message: "当前为浏览器演示预览：变更仅写入本地预览内存，真实桌面版会在「真实账本」中持久化至 SQLite 并记入审计链。",
    };
  }
  return {
    readOnly: true,
    message: "当前为演示数据模式（只读），不可写入；请先切换到「真实账本」后再录入或修改资产负债。",
  };
}
