import { currencyExponent, formatCurrencyAmount } from "./fx";

// 按币种最小单位显示。人民币以分计，外币保留 ISO 代码和各自的小数位。

const yuanFmt = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });

export const currencyScale = (currency: string) => 10 ** (currencyExponent(currency) ?? 2);
export const currencyUnit = (currency: string) => currency === "CNY" ? "元" : currency;

export interface MoneyOptions {
  /** 显示正负号（差值用） */
  sign?: boolean;
  /** 只显示到元 */
  whole?: boolean;
}

export function money(minor: number | null | undefined, currency = "CNY", opts: MoneyOptions = {}): string {
  if (minor == null || !Number.isFinite(minor)) return "—";
  const digits = currency === "CNY" ? 2 : currencyExponent(currency) ?? 2;
  if (!opts.whole && digits !== 2) return formatCurrencyAmount(minor, currency, opts);
  const v = Math.abs(minor) / (10 ** digits);
  const body = opts.whole ? intFmt.format(Math.round(v)) : yuanFmt.format(v);
  const unit = currency === "CNY" ? "¥" : `${currency} `;
  const sign = minor < 0 ? "−" : opts.sign && minor > 0 ? "+" : "";
  return `${sign}${unit}${body}`;
}

/** 图上标签：整元时省掉 .00，有分就显示到分（图表数值精度到分）。 */
export function moneyLabel(minor: number | null | undefined, currency = "CNY"): string {
  if (minor == null) return "—";
  return money(minor, currency, { whole: minor % (10 ** (currencyExponent(currency) ?? 2)) === 0 });
}

/** 窄图柱顶标签：≥ 1 万元缩成「¥1.16万」，否则取整元。精确到分的数仍在悬停提示里。 */
export function moneyCompact(minor: number, currency = "CNY"): string {
  if (currency !== "CNY") {
    const v = Math.abs(minor) / currencyScale(currency);
    if (v < 10000) return moneyLabel(minor, currency);
    return (minor < 0 ? "−" : "") + currency + " " + (v / 10000).toFixed(2) + "万";
  }
  const v = Math.abs(minor) / 100;
  const sign = minor < 0 ? "−" : "";
  return v >= 10000 ? `${sign}¥${(v / 10000).toFixed(2)}万` : `${sign}¥${intFmt.format(Math.round(v))}`;
}

/** 轴刻度用：万元起缩写，保留一位小数。 */
export function moneyAxis(minor: number): string {
  const v = minor / 100;
  if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(Math.abs(v) >= 100000 ? 0 : 1)}万`;
  return `¥${intFmt.format(v)}`;
}

export function percent(ratio: number | null | undefined, digits = 1, sign = false): string {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  const p = (ratio * 100).toFixed(digits);
  return `${ratio < 0 ? "−" : sign && ratio > 0 ? "+" : ""}${p.replace("-", "")}%`;
}

export const mmdd = (date: string) => date.slice(5, 10);
export const monthLabel = (ym: string) => `${Number(ym.slice(5, 7))} 月`;

/** 日差（自然日，北京时间业务日字符串比较）。 */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86400000);
}

export function timeHM(rfc3339: string | null | undefined): string {
  if (!rfc3339) return "—";
  return rfc3339.slice(11, 16);
}

export const PENDING_REASON: Record<string, string> = {
  missing_evidence: "缺凭据",
  amount_inferred: "金额推断",
  source_conflict: "来源不一致",
  duplicate_candidate: "疑似重复",
  invalid_mapping: "归类冲突",
};

/** 业务日加减天数（YYYY-MM-DD，按日历日，不受时区影响）。 */
export function addDays(ymd: string, n: number): string {
  const t = Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/** 业务日加减月份，日号超出目标月就落在月末（1-31 + 1 月 = 2-28/29）。 */
export function addMonths(ymd: string, k: number, day = +ymd.slice(8, 10)): string {
  const y = +ymd.slice(0, 4);
  const m = +ymd.slice(5, 7) - 1 + k;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
}

/** 「今天 / 明天 / 3 天后 / 2 天前」。 */
export function relDays(n: number): string {
  if (n === 0) return "今天";
  if (n === 1) return "明天";
  if (n === -1) return "昨天";
  return n > 0 ? `${n} 天后` : `${-n} 天前`;
}

/** RFC 3339 → 业务日（北京时间写入的时间戳前 10 位就是业务日）。 */
export const ymdOf = (rfc3339: string) => rfc3339.slice(0, 10);
