// 金额一律整数分传输、元显示（ui-contract §7）；非 CNY 打 ISO 代码，不猜汇率（aggregation §1）。

const yuanFmt = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });

export interface MoneyOptions {
  /** 显示正负号（差值用） */
  sign?: boolean;
  /** 只显示到元 */
  whole?: boolean;
}

export function money(minor: number | null | undefined, currency = "CNY", opts: MoneyOptions = {}): string {
  if (minor == null || Number.isNaN(minor)) return "—";
  const v = Math.abs(minor) / 100;
  const body = opts.whole ? intFmt.format(Math.round(v)) : yuanFmt.format(v);
  const unit = currency === "CNY" ? "¥" : `${currency} `;
  const sign = minor < 0 ? "−" : opts.sign && minor > 0 ? "+" : "";
  return `${sign}${unit}${body}`;
}

/** 图上标签：整元时省掉 .00，有分就显示到分（图表数值精度到分）。 */
export function moneyLabel(minor: number | null | undefined, currency = "CNY"): string {
  if (minor == null) return "—";
  return money(minor, currency, { whole: minor % 100 === 0 });
}

/** 窄图柱顶标签：≥ 1 万元缩成「¥1.16万」，否则取整元。精确到分的数仍在悬停提示里。 */
export function moneyCompact(minor: number): string {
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
