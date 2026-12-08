import { formatMinorForInput, formatYuanTyping, isValidYmd, parseYuanToMinor, todayInShanghai } from "@/components/yunshu/entry/entry-service";
import { normalizeNumericInput } from "@/lib/ime";

export { formatMinorForInput, formatYuanTyping, isValidYmd, parseYuanToMinor, todayInShanghai };

export type ParseOptionalYuanResult =
  | { ok: true; minor: number | null }
  | { ok: false; error: string };

const MAX_MINOR_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * 纯字符串 + BigInt 可选金额解析（元 → 整数分，null = 未知，绝不强转为 0）。
 * - 空字符串返回 `{ ok: true, minor: null }`
 * - 拒绝负数、科学计数法、超过两位小数及非法字符
 * - 默认要求正数（> 0）；传入 `allowZero: true` 时允许 0
 */
export function parseOptionalYuanToMinor(
  raw: string,
  opts?: { allowZero?: boolean; fieldLabel?: string },
): ParseOptionalYuanResult {
  const label = opts?.fieldLabel ?? "金额";
  const trimmed = normalizeNumericInput(raw).trim();
  if (!trimmed) {
    return { ok: true, minor: null };
  }
  const withoutSymbol = trimmed.replace(/^[¥￥]\s*/, "").replace(/\s+/g, "");
  if (withoutSymbol.startsWith("-")) {
    return { ok: false, error: `${label}不能为负数（未知请留空）` };
  }
  const unsigned = withoutSymbol.startsWith("+") ? withoutSymbol.slice(1) : withoutSymbol;
  const stripped = unsigned.replace(/,/g, "");

  if (!/^\d+(?:\.\d*)?$/.test(stripped) || stripped === ".") {
    return { ok: false, error: `${label}格式不正确，请输入有效数字（例如 88.00 或 1,280.50）` };
  }

  const parts = stripped.split(".");
  const intStr = (parts[0] || "0").replace(/^0+(?=\d)/, "") || "0";
  const fracRaw = parts[1] ?? "";
  if (fracRaw.length > 2) {
    return { ok: false, error: `${label}最多保留两位小数（精确到分）` };
  }
  const fracStr = fracRaw.padEnd(2, "0");

  try {
    const cents = BigInt(intStr) * 100n + BigInt(fracStr);
    if (!opts?.allowZero && cents <= 0n) {
      return { ok: false, error: `${label}必须大于 0（未知请留空）` };
    }
    if (cents > MAX_MINOR_BIGINT) {
      return { ok: false, error: `${label}超出可存储上限` };
    }
    return { ok: true, minor: Number(cents) };
  } catch {
    return { ok: false, error: `${label}格式不正确` };
  }
}

export type DomainKeyPrefix = "sub" | "goal" | "venture" | "account";

/** 生成 16–200 可见 ASCII 字符的幂等键（符合 spec/BACKEND-V18.md §4.3）。 */
export function generateDomainIdempotencyKey(domain: DomainKeyPrefix, action: string): string {
  const ts = Date.now().toString(36);
  let rand = "";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint8Array(8);
    crypto.getRandomValues(buf);
    rand = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  } else {
    rand = Math.random().toString(16).slice(2, 18).padEnd(16, "0");
  }
  return `ui_${domain}_${action}_${ts}_${rand}`;
}

export interface ParsedDomainError {
  code: string | null;
  message: string;
  isRevisionConflict: boolean;
  isPermissionDenied: boolean;
  isShareExceeded: boolean;
  retryable: boolean;
}

const DOMAIN_ERROR_GUIDANCE: Record<string, { message: string; retryable: boolean; keepDetail?: boolean }> = {
  YUNSHU_REVISION_CONFLICT: {
    message: "这条已被其他操作修改，请刷新后重试",
    retryable: false,
  },
  YUNSHU_VENTURE_SHARE_EXCEEDED: {
    message: "跨事业分摊比例之和超过 100% 上限，请调低分摊比例后重试",
    retryable: false,
    keepDetail: true,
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
    message: "找不到对应记录或关联对象，请刷新后核对",
    retryable: false,
    keepDetail: true,
  },
  YUNSHU_INVALID_ARGUMENT: {
    message: "输入参数不符合后端校验要求，请检查各字段取值",
    retryable: false,
    keepDetail: true,
  },
  YUNSHU_DUPLICATE: {
    message: "存在重复记录，请检查名称、套餐或优先级是否冲突",
    retryable: false,
    keepDetail: true,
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
    message: "系统禁止物理删除数据，请改用状态变更以保留记录",
    retryable: false,
  },
};

function extractRawErrorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const obj = err as { code?: unknown; message?: unknown };
    const code = typeof obj.code === "string" ? obj.code.trim() : "";
    const msg = typeof obj.message === "string" ? obj.message.trim() : "";
    if (code && msg) return msg.includes(code) ? msg : `${code}: ${msg}`;
    if (code) return code;
    if (msg) return msg;
  }
  return String(err ?? "未知错误");
}

/**
 * 解析后端写操作错误，绝不吞掉真实 `YUNSHU_*` 错误码。
 * 版本冲突统一提示「这条已被其他操作修改，请刷新后重试（YUNSHU_REVISION_CONFLICT）」。
 */
export function parseDomainApiError(err: unknown): ParsedDomainError {
  const raw = extractRawErrorText(err);
  const codeMatch = raw.match(/YUNSHU_[A-Z0-9_]+/);
  const code = codeMatch ? codeMatch[0] : null;
  const known = code ? DOMAIN_ERROR_GUIDANCE[code] : undefined;

  if (code && known) {
    const cleanedDetail = raw
      .replace(new RegExp(`^.*?${code}:?\\s*`), "")
      .replace(/（YUNSHU_[A-Z0-9_]+）$/, "")
      .trim();
    const body =
      known.keepDetail && cleanedDetail && cleanedDetail !== code
        ? cleanedDetail
        : known.message;
    return {
      code,
      message: `${body}（${code}）`,
      isRevisionConflict: code === "YUNSHU_REVISION_CONFLICT",
      isPermissionDenied: code === "YUNSHU_PERMISSION_DENIED",
      isShareExceeded: code === "YUNSHU_VENTURE_SHARE_EXCEEDED",
      retryable: known.retryable,
    };
  }
  if (code) {
    const cleaned = raw.replace(new RegExp(`^.*?${code}:?\\s*`), "").trim();
    return {
      code,
      message: cleaned ? `${cleaned}（${code}）` : `操作失败（${code}）`,
      isRevisionConflict: code === "YUNSHU_REVISION_CONFLICT",
      isPermissionDenied: code === "YUNSHU_PERMISSION_DENIED",
      isShareExceeded: code === "YUNSHU_VENTURE_SHARE_EXCEEDED",
      retryable: false,
    };
  }
  return {
    code: null,
    message: raw.trim() || "提交失败，请稍后重试",
    isRevisionConflict: false,
    isPermissionDenied: false,
    isShareExceeded: false,
    retryable: true,
  };
}

/** 轻量确定性哈希，仅用于浏览器预览模式构造模拟审计链编号与哈希字段。 */
export function simplePreviewHash(input: string): string {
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

export const CURRENCY_OPTIONS = [
  { value: "CNY", label: "人民币 (CNY)" },
  { value: "USD", label: "美元 (USD)" },
  { value: "HKD", label: "港币 (HKD)" },
  { value: "EUR", label: "欧元 (EUR)" },
  { value: "JPY", label: "日元 (JPY)" },
] as const;

export function isValidCurrencyCode(code: string): boolean {
  return /^[A-Z]{3}$/.test(code.trim().toUpperCase());
}

export function extractDateOnly(ts: string | null | undefined): string {
  if (!ts) return "";
  const m = ts.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m?.[1] ?? "";
}
