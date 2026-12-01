import type { EnvelopeLedgerTodayPayload, FXConversionReport, FXRateSnapshot } from "@/mygo";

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
