import type { EntryRow, EnvelopeLedgerTodayPayload, FXConversionReport, FXRateSnapshot } from "@/mygo";

export interface FxCurrencyOption {
  code: string;
  label: string;
  exponent: number;
}

/** 与 internal/model/fx.go currencyMinorExponents 对齐的支持币种清单 */
export const SUPPORTED_FX_CURRENCIES: readonly FxCurrencyOption[] = [
  { code: "CNY", label: "人民币 (CNY)", exponent: 2 },
  { code: "USD", label: "美元 (USD)", exponent: 2 },
  { code: "HKD", label: "港币 (HKD)", exponent: 2 },
  { code: "EUR", label: "欧元 (EUR)", exponent: 2 },
  { code: "JPY", label: "日元 (JPY)", exponent: 0 },
  { code: "GBP", label: "英镑 (GBP)", exponent: 2 },
  { code: "SGD", label: "新加坡元 (SGD)", exponent: 2 },
  { code: "AUD", label: "澳元 (AUD)", exponent: 2 },
  { code: "CAD", label: "加元 (CAD)", exponent: 2 },
  { code: "CHF", label: "瑞士法郎 (CHF)", exponent: 2 },
  { code: "KRW", label: "韩元 (KRW)", exponent: 0 },
  { code: "KWD", label: "科威特第纳尔 (KWD)", exponent: 3 },
  { code: "BHD", label: "巴林第纳尔 (BHD)", exponent: 3 },
  { code: "OMR", label: "阿曼里亚尔 (OMR)", exponent: 3 },
] as const;

const EXPONENT_BY_CODE = new Map(SUPPORTED_FX_CURRENCIES.map((c) => [c.code, c.exponent]));
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function currencyExponent(code: string): number | null {
  const exp = EXPONENT_BY_CODE.get(code.trim().toUpperCase());
  return exp === undefined ? null : exp;
}

export function isValidFxCurrency(code: string): boolean {
  return EXPONENT_BY_CODE.has(code.trim());
}

/** 检测任意错误文本、Error 或信封错误对象是否包含 YUNSHU_CURRENCY_MIXED。 */
export function isCurrencyMixedError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "string") {
    return error.includes("YUNSHU_CURRENCY_MIXED");
  }
  if (error instanceof Error) {
    return error.message.includes("YUNSHU_CURRENCY_MIXED");
  }
  if (typeof error === "object") {
    const obj = error as { code?: unknown; message?: unknown };
    if (typeof obj.code === "string" && obj.code.includes("YUNSHU_CURRENCY_MIXED")) return true;
    if (typeof obj.message === "string" && obj.message.includes("YUNSHU_CURRENCY_MIXED")) return true;
  }
  return false;
}

/** 判断今日账本信封是否因多币种混算被拒而应触发 FX 折算视图。 */
export function isTodayCurrencyMixed(
  screen: Pick<EnvelopeLedgerTodayPayload, "state" | "error"> | null | undefined,
  transportError?: unknown,
): boolean {
  if (isCurrencyMixedError(transportError)) return true;
  if (!screen || screen.state !== "error") return false;
  return isCurrencyMixedError(screen.error);
}

export type ParseDecimalRateResult =
  | { ok: true; rateNum: number; rateDen: number }
  | { ok: false; error: string };

/**
 * 纯字符串 + BigInt 确定性汇率解析（禁止浮点运算）。
 * 例如 `"7.25"` -> `{ ok: true, rateNum: 725, rateDen: 100 }`，
 * `"7.2500"` -> `{ ok: true, rateNum: 725, rateDen: 100 }`，
 * `"150"` -> `{ ok: true, rateNum: 150, rateDen: 1 }`。
 */
export function parseDecimalRate(raw: string): ParseDecimalRateResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入汇率数值，例如 7.25" };
  }
  if (trimmed.startsWith("-")) {
    return { ok: false, error: "汇率必须为大于 0 的正数" };
  }
  if (/[eE]/.test(trimmed)) {
    return { ok: false, error: "请使用十进制小数输入汇率（不支持科学计数法）" };
  }
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return { ok: false, error: "汇率格式不正确，请输入正整数或小数（例如 7.25）" };
  }

  const [intRaw = "0", fracRaw = ""] = trimmed.split(".");
  const intStr = intRaw.replace(/^0+(?=\d)/, "") || "0";
  const fracStr = fracRaw.replace(/0+$/, "");

  if (fracStr.length > 8) {
    return { ok: false, error: "汇率小数位最多支持 8 位" };
  }

  try {
    const rateDen = 10n ** BigInt(fracStr.length);
    const rateNum = BigInt(intStr) * rateDen + BigInt(fracStr || "0");
    if (rateNum <= 0n) {
      return { ok: false, error: "汇率必须大于 0" };
    }
    if (rateNum > MAX_SAFE_BIGINT || rateDen > MAX_SAFE_BIGINT) {
      return { ok: false, error: "汇率数值超出可表示的安全整数范围" };
    }
    return {
      ok: true,
      rateNum: Number(rateNum),
      rateDen: Number(rateDen),
    };
  } catch {
    return { ok: false, error: "汇率格式不正确" };
  }
}

/**
 * 使用 BigInt 长除法将有理数汇率格式化为十进制字符串（零浮点误差）。
 */
export function formatRationalDecimal(
  rateNum: number,
  rateDen: number,
  maxDecimals = 8,
): { text: string; exact: boolean } {
  if (!Number.isSafeInteger(rateNum) || !Number.isSafeInteger(rateDen) || rateNum <= 0 || rateDen <= 0) {
    return { text: "—", exact: true };
  }
  const num = BigInt(rateNum);
  const den = BigInt(rateDen);
  const intPart = num / den;
  let rem = num % den;
  if (rem === 0n) {
    return { text: intPart.toString(), exact: true };
  }

  let digits = "";
  for (let i = 0; i < maxDecimals && rem !== 0n; i++) {
    rem *= 10n;
    const d = rem / den;
    rem = rem % den;
    digits += d.toString();
  }
  const exact = rem === 0n;
  const trimmed = digits.replace(/0+$/, "");
  if (!trimmed) {
    return { text: intPart.toString(), exact };
  }
  return { text: `${intPart.toString()}.${trimmed}`, exact };
}

/** 格式化单条汇率表达，例如 `1 USD = 7.25 CNY`。 */
export function formatRate(
  baseCurrency: string,
  quoteCurrency: string,
  rateNum: number,
  rateDen: number,
): string {
  const { text, exact } = formatRationalDecimal(rateNum, rateDen);
  if (text === "—") return "—";
  return `1 ${baseCurrency} ${exact ? "=" : "≈"} ${text} ${quoteCurrency}`;
}

/**
 * 使用 BigInt 进行精确分值换算（round_half_away_from_zero），与 Go `model.ConvertMinor` 对齐。
 * 仅用于浏览器预览模式与前端单测对账；正式数据由 Go 后端直接计算。
 */
export function convertMinorBigInt(
  sourceMinor: number,
  baseCurrency: string,
  quoteCurrency: string,
  rateNum: number,
  rateDen: number,
): number | null {
  if (!Number.isSafeInteger(sourceMinor) || !Number.isSafeInteger(rateNum) || !Number.isSafeInteger(rateDen)) {
    return null;
  }
  if (rateNum <= 0 || rateDen <= 0) return null;
  const baseExp = currencyExponent(baseCurrency);
  const quoteExp = currencyExponent(quoteCurrency);
  if (baseExp == null || quoteExp == null) return null;
  if (sourceMinor === 0) return 0;

  const negative = sourceMinor < 0;
  const absSource = BigInt(Math.abs(sourceMinor));
  const num = absSource * BigInt(rateNum) * (10n ** BigInt(quoteExp));
  const den = BigInt(rateDen) * (10n ** BigInt(baseExp));
  let quo = num / den;
  const rem = num % den;
  if (rem * 2n >= den) {
    quo += 1n;
  }
  if (negative) quo = -quo;
  if (quo > MAX_SAFE_BIGINT || quo < -MAX_SAFE_BIGINT) {
    return null;
  }
  return Number(quo);
}

/** 将后端返回的 `fx_missing:*` / `fx_stale:*` 告警编码转为自然中文说明。 */
export function formatFxWarning(warning: string): string {
  const raw = warning.trim();
  if (raw.startsWith("fx_missing:")) {
    const pair = raw.slice("fx_missing:".length).trim();
    const [base, quote] = pair.split("/");
    if (base && quote) {
      return `缺少 ${base} → ${quote} 汇率快照，相关账目暂未折算`;
    }
    return pair ? `缺少 ${pair} 汇率快照，相关账目暂未折算` : "缺少有效汇率快照，相关账目暂未折算";
  }
  if (raw.startsWith("fx_stale:")) {
    const snapshotId = raw.slice("fx_stale:".length).trim();
    return snapshotId
      ? `汇率快照（${snapshotId}）已超过有效期，请录入最新汇率`
      : "当前汇率快照已超过有效期，请录入最新汇率";
  }
  if (raw === "YUNSHU_AMOUNT_OVERFLOW") {
    return "部分外币金额折算后超出安全整数范围，未纳入合计";
  }
  return raw || "汇率折算提示";
}

export interface MissingCurrencyPair {
  baseCurrency: string;
  quoteCurrency: string;
}

/** 从折算报告中提取缺失汇率的币种对（去重并保持出现顺序）。 */
export function extractMissingCurrencyPairs(report: FXConversionReport | null | undefined): MissingCurrencyPair[] {
  if (!report) return [];
  const seen = new Set<string>();
  const pairs: MissingCurrencyPair[] = [];

  const pushPair = (base: string, quote: string) => {
    const b = base.trim().toUpperCase();
    const q = quote.trim().toUpperCase();
    if (!b || !q || b === q) return;
    const key = `${b}/${q}`;
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push({ baseCurrency: b, quoteCurrency: q });
  };

  for (const warning of report.warnings ?? []) {
    if (warning.startsWith("fx_missing:")) {
      const [b, q] = warning.slice("fx_missing:".length).split("/");
      if (b && q) pushPair(b, q);
    }
  }
  for (const item of report.items ?? []) {
    if (item.warning?.startsWith("fx_missing:")) {
      const [b, q] = item.warning.slice("fx_missing:".length).split("/");
      if (b && q) pushPair(b, q);
    } else if (!item.converted && !item.warning?.startsWith("fx_stale:") && item.source_currency !== item.target_currency) {
      pushPair(item.source_currency, item.target_currency);
    }
  }
  return pairs;
}

/** 从折算报告中提取已过期的快照 ID（去重）。 */
export function extractStaleSnapshotIds(report: FXConversionReport | null | undefined): string[] {
  if (!report) return [];
  const seen = new Set<string>();
  const ids: string[] = [];

  const pushId = (raw: string) => {
    const id = raw.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };

  for (const warning of report.warnings ?? []) {
    if (warning.startsWith("fx_stale:")) {
      pushId(warning.slice("fx_stale:".length));
    }
  }
  for (const item of report.items ?? []) {
    if (item.warning?.startsWith("fx_stale:")) {
      pushId(item.warning.slice("fx_stale:".length));
    }
  }
  return ids;
}

export function formatStaleWindow(seconds: number): string {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return "—";
  if (seconds === 86400) return "24 小时";
  if (seconds > 86400 && seconds % 86400 === 0) return `${seconds / 86400} 天`;
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
  if (seconds % 60 === 0) return `${seconds / 60} 分钟`;
  return `${seconds} 秒`;
}

export function isSnapshotStale(
  snapshot: Pick<FXRateSnapshot, "rate_timestamp" | "stale_after_seconds">,
  referenceMs = Date.now(),
): boolean {
  const ts = Date.parse(snapshot.rate_timestamp);
  if (!Number.isFinite(ts) || !Number.isFinite(referenceMs) || snapshot.stale_after_seconds <= 0) {
    return false;
  }
  return referenceMs - ts > snapshot.stale_after_seconds * 1000;
}

const ENTRY_CURRENCY_CODES = ["CNY", "USD", "HKD", "EUR", "JPY", "GBP", "SGD", "AUD", "CAD", "CHF"] as const;

export const ENTRY_CURRENCY_OPTIONS: readonly FxCurrencyOption[] = SUPPORTED_FX_CURRENCIES.filter((c) =>
  (ENTRY_CURRENCY_CODES as readonly string[]).includes(c.code),
);

const CURRENCY_SYMBOL_BY_CODE: Record<string, string> = {
  CNY: "¥",
  USD: "$",
  HKD: "HK$",
  EUR: "€",
  JPY: "¥",
  GBP: "£",
  SGD: "S$",
  AUD: "A$",
  CAD: "C$",
  CHF: "CHF ",
  KRW: "₩",
};

export function currencySymbol(code: string): string {
  const upper = code.trim().toUpperCase();
  return CURRENCY_SYMBOL_BY_CODE[upper] ?? `${upper} `;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

/**
 * 纯 BigInt 计算实付隐含汇率有理数（rateNum / rateDen），与 Go `model.ComputeEffectiveRational` 对齐。
 * rate = (targetMinor / 10^e_target) / (sourceMinor / 10^e_source)
 */
export function computeEffectiveRational(
  sourceMinor: number,
  sourceCurrency: string,
  targetMinor: number,
  targetCurrency: string,
): { rateNum: number; rateDen: number } | null {
  if (!Number.isSafeInteger(sourceMinor) || !Number.isSafeInteger(targetMinor)) return null;
  if (sourceMinor <= 0 || targetMinor <= 0) return null;
  const sourceExp = currencyExponent(sourceCurrency);
  const targetExp = currencyExponent(targetCurrency);
  if (sourceExp == null || targetExp == null) return null;

  const rawNum = BigInt(targetMinor) * (10n ** BigInt(sourceExp));
  const rawDen = BigInt(sourceMinor) * (10n ** BigInt(targetExp));
  const g = gcdBigInt(rawNum, rawDen);
  const num = rawNum / g;
  const den = rawDen / g;
  if (num <= 0n || den <= 0n || num > MAX_SAFE_BIGINT || den > MAX_SAFE_BIGINT) {
    return null;
  }
  return { rateNum: Number(num), rateDen: Number(den) };
}

/**
 * 使用纯 BigInt 对正有理数做四舍五入（half_away_from_zero）并输出不带尾随零的十进制字符串。
 */
export function formatRationalRounded(
  rateNum: number,
  rateDen: number,
  maxDecimals = 4,
): string {
  if (!Number.isSafeInteger(rateNum) || !Number.isSafeInteger(rateDen) || rateNum <= 0 || rateDen <= 0) {
    return "—";
  }
  const decimals = Math.max(0, Math.min(8, Math.trunc(maxDecimals)));
  const scale = 10n ** BigInt(decimals);
  const num = BigInt(rateNum);
  const den = BigInt(rateDen);
  const scaled = num * scale;
  let quo = scaled / den;
  const rem = scaled % den;
  if (rem * 2n >= den) {
    quo += 1n;
  }
  if (decimals === 0) {
    return quo.toString();
  }
  const intPart = quo / scale;
  const fracRaw = (quo % scale).toString().padStart(decimals, "0");
  const fracTrimmed = fracRaw.replace(/0+$/, "");
  return fracTrimmed ? `${intPart.toString()}.${fracTrimmed}` : intPart.toString();
}

/**
 * 纯 BigInt 计算并格式化有效汇率（例如 `9900 USD` & `71824 CNY` -> `"7.2549"`）。
 */
export function computeEffectiveRateLabel(
  sourceMinor: number,
  sourceCurrency: string,
  targetMinor: number,
  targetCurrency: string,
  maxDecimals = 4,
): string {
  const rat = computeEffectiveRational(sourceMinor, sourceCurrency, targetMinor, targetCurrency);
  if (!rat) return "—";
  return formatRationalRounded(rat.rateNum, rat.rateDen, maxDecimals);
}

export type SettlementRowLike = Pick<
  EntryRow,
  | "currency"
  | "settlement_currency"
  | "settlement_amount_minor"
  | "settlement_mode"
  | "settlement_date"
  | "effective_rate_num"
  | "effective_rate_den"
>;

/** 判断外币账目是否已有有效的人民币（CNY）结算记录。 */
export function hasCnySettlement(row: Pick<EntryRow, "currency" | "settlement_currency" | "settlement_amount_minor"> | null | undefined): boolean {
  if (!row) return false;
  const srcCur = (row.currency || "CNY").trim().toUpperCase();
  if (srcCur === "CNY") return false;
  const stlCur = (row.settlement_currency ?? "").trim().toUpperCase();
  return (
    stlCur === "CNY" &&
    row.settlement_amount_minor != null &&
    Number.isSafeInteger(row.settlement_amount_minor) &&
    row.settlement_amount_minor > 0
  );
}

/** 判断是否为尚未录入人民币结算的外币账目。 */
export function isForeignUnsettled(row: Pick<EntryRow, "currency" | "settlement_currency" | "settlement_amount_minor"> | null | undefined): boolean {
  if (!row) return false;
  const srcCur = (row.currency || "CNY").trim().toUpperCase();
  return srcCur !== "CNY" && !hasCnySettlement(row);
}

/** 纯 BigInt 将整数最小单位格式化为十进制数字字符串（按 ISO 4217 小数位）。 */
export function formatMinorDecimal(
  minor: number,
  currency = "CNY",
  withGrouping = true,
): string {
  if (!Number.isSafeInteger(minor)) return "—";
  const exp = currencyExponent(currency) ?? 2;
  const bi = BigInt(minor);
  const abs = bi < 0n ? -bi : bi;
  const sign = bi < 0n ? "−" : "";
  if (exp === 0) {
    const intFormatted = withGrouping ? abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",") : abs.toString();
    return `${sign}${intFormatted}`;
  }
  const base = 10n ** BigInt(exp);
  const intPart = abs / base;
  const fracPart = (abs % base).toString().padStart(exp, "0");
  const intFormatted = withGrouping
    ? intPart.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    : intPart.toString();
  return `${sign}${intFormatted}.${fracPart}`;
}

/** 纯 BigInt 格式化带币种标识的金额（支持紧凑符号如 `$99.00` 或 ISO 代码如 `USD 99.00`）。 */
export function formatCurrencyAmount(
  minor: number | null | undefined,
  currency = "CNY",
  opts: { symbol?: boolean; sign?: boolean } = {},
): string {
  if (minor == null || !Number.isSafeInteger(minor)) return "—";
  const upper = currency.trim().toUpperCase() || "CNY";
  const absMinor = minor < 0 ? -minor : minor;
  const body = formatMinorDecimal(absMinor, upper, true);
  const prefix = minor < 0 ? "−" : opts.sign && minor > 0 ? "+" : "";
  const unit = upper === "CNY" ? "¥" : opts.symbol ? currencySymbol(upper) : `${upper} `;
  return `${prefix}${unit}${body}`;
}

export type ParseMinorAmountResult = { ok: true; minor: number } | { ok: false; error: string };

/**
 * 纯字符串 + BigInt 金额解析（主币种金额 → 最小整数单位），零浮点运算，兼容各币种小数位（如 JPY=0, USD/CNY=2）。
 */
export function parseMinorAmount(raw: string, currency = "CNY"): ParseMinorAmountResult {
  const upper = currency.trim().toUpperCase() || "CNY";
  const exp = currencyExponent(upper) ?? 2;
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入金额" };
  }
  const withoutSymbol = trimmed
    .replace(/^(?:CNY|USD|HKD|EUR|JPY|GBP|SGD|AUD|CAD|CHF|KRW|HK\$|US\$|S\$|A\$|C\$|[¥￥$€£₩])\s*/i, "")
    .replace(/\s+/g, "");
  if (withoutSymbol.startsWith("-")) {
    return { ok: false, error: "金额必须大于 0（退款请切换方向为「退款」，不要输入负号）" };
  }
  const unsigned = withoutSymbol.startsWith("+") ? withoutSymbol.slice(1) : withoutSymbol;
  const stripped = unsigned.replace(/,/g, "");

  if (!/^\d+(?:\.\d*)?$/.test(stripped) || stripped === ".") {
    return {
      ok: false,
      error: exp === 0 ? "金额格式不正确，请输入正整数（例如 1500）" : "金额格式不正确，请输入正数（例如 88.00 或 1,280.50）",
    };
  }

  const [intRaw = "0", fracRaw = ""] = stripped.split(".");
  const intStr = intRaw.replace(/^0+(?=\d)/, "") || "0";

  if (exp === 0) {
    if (fracRaw.length > 0 && /[1-9]/.test(fracRaw)) {
      return { ok: false, error: `${upper} 最小单位为 1，不支持小数位` };
    }
    if (stripped.includes(".")) {
      return { ok: false, error: `${upper} 请直接输入整数金额（例如 1500）` };
    }
  } else if (fracRaw.length > exp) {
    return { ok: false, error: `${upper} 金额最多保留 ${exp} 位小数` };
  }

  const fracStr = exp === 0 ? "" : fracRaw.padEnd(exp, "0");

  try {
    const scale = 10n ** BigInt(exp);
    const minor = BigInt(intStr) * scale + (fracStr ? BigInt(fracStr) : 0n);
    if (minor <= 0n) {
      return { ok: false, error: "金额必须大于 0" };
    }
    if (minor > MAX_SAFE_BIGINT) {
      return { ok: false, error: "金额超出可存储上限" };
    }
    return { ok: true, minor: Number(minor) };
  } catch {
    return { ok: false, error: "金额格式不正确" };
  }
}

/** 输入时即时千分位格式化（保留用户输入中的小数点与尾部数字，兼容零小数币种）。 */
export function formatCurrencyTyping(raw: string, currency = "CNY"): string {
  const exp = currencyExponent(currency) ?? 2;
  const cleaned = raw.replace(/[¥￥$€£₩,\s]/g, "");
  if (!cleaned) return "";
  if (exp === 0) {
    if (!/^\d*$/.test(cleaned)) return raw;
    const normalized = cleaned.replace(/^0+(?=\d)/, "");
    return normalized.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  if (!/^\d*(?:\.\d*)?$/.test(cleaned)) return raw;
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

export function settlementModeLabel(mode: string | null | undefined): string {
  if (mode === "actual_billed") return "银行实付";
  if (mode === "fx_snapshot") return "当日汇率锁定";
  return "已结算";
}

/** 格式化单笔账目的结算摘要（用于详情抽屉、无障碍标签与单测验证）。 */
export function formatSettlementSummary(
  row: Pick<
    EntryRow,
    | "amount_minor"
    | "currency"
    | "settlement_currency"
    | "settlement_amount_minor"
    | "settlement_mode"
    | "settlement_date"
    | "effective_rate_num"
    | "effective_rate_den"
  >,
): string {
  const srcCur = (row.currency || "CNY").trim().toUpperCase();
  if (srcCur === "CNY") {
    return `人民币记账 ${formatCurrencyAmount(row.amount_minor, "CNY")}`;
  }
  const origLabel = formatCurrencyAmount(row.amount_minor, srcCur, { symbol: true });
  if (!hasCnySettlement(row)) {
    return `待人民币结算（原币 ${origLabel}）`;
  }
  const cnyLabel = formatCurrencyAmount(row.settlement_amount_minor, "CNY");
  const modeText = settlementModeLabel(row.settlement_mode);
  const rateText =
    row.effective_rate_num && row.effective_rate_den
      ? formatRationalRounded(row.effective_rate_num, row.effective_rate_den, 4)
      : computeEffectiveRateLabel(row.amount_minor, srcCur, row.settlement_amount_minor!, "CNY", 4);
  const datePart = row.settlement_date ? ` · ${row.settlement_date}` : "";
  return `${modeText} ${cnyLabel}（原币 ${origLabel} · 汇率 ${rateText}${datePart}）`;
}
