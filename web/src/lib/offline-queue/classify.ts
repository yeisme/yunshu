import type { QueueState } from "./types";

/**
 * 错误码 → 队列状态的精确映射（§4.2.3）。
 *
 * 关键点：分类依据是错误 `code`，**不是** HTTP 状态码。
 * `IDEMPOTENCY_IN_PROGRESS` 与幂等冲突同为 409，但前者是「另一请求正在写入」，
 * 必须回到 `retry_wait` 等待，只有 `YUNSHU_IDEMPOTENCY_CONFLICT` 才进 `conflict`。
 */

/** 可重试 / 需鉴权 / 需人工处理 / 永久拒绝。 */
export type FailureState = Extract<QueueState, "retry_wait" | "blocked_auth" | "conflict" | "rejected">;

export interface FailureInput {
  code?: string | undefined;
  status?: number | undefined;
  /** 服务端 `Retry-After` 换算出的毫秒数。 */
  retryAfterMs?: number | undefined;
}

export interface FailureDecision {
  state: FailureState;
  code: string;
  retryAfterMs?: number;
}

/** 无响应（`TypeError: Failed to fetch` 等）。 */
export const CODE_NETWORK = "YUNSHU_NETWORK_ERROR";

/** 明确可重试：稍后重发即可，用户无需介入。 */
const RETRY_CODES = new Set([
  "IDEMPOTENCY_IN_PROGRESS",
  "STORAGE_BUSY",
  "STORAGE_UNAVAILABLE",
  "YUNSHU_INTERNAL",
  "YUNSHU_TIMEOUT",
  CODE_NETWORK,
]);

/** 需要重新鉴权或换中枢。 */
const AUTH_CODES = new Set([
  "AUTH_INVALID",
  "AUTH_EXPIRED",
  "AUTH_REQUIRED",
  "UNAUTHORIZED",
  "DEVICE_REVOKED",
  "YUNSHU_DEVICE_REVOKED",
  "YUNSHU_HUB_MISMATCH",
]);

/** 幂等键冲突：需要用户在面板里决定如何处理。 */
const CONFLICT_CODES = new Set(["YUNSHU_IDEMPOTENCY_CONFLICT"]);

/** 永久拒绝：重试没有意义。 */
const REJECTED_CODES = new Set([
  "INVALID_ARGUMENT",
  "NOT_FOUND",
  "PERMISSION_DENIED",
  "DUPLICATE",
  "CURRENCY_MIXED",
  "REVISION_CONFLICT",
  "YUNSHU_QUEUE_FULL",
  "YUNSHU_OFFLINE_UNAVAILABLE",
  "YUNSHU_INVALID_ARGUMENT",
]);

const HAS_STATUS = (input: FailureInput): boolean =>
  typeof input.status === "number" && Number.isFinite(input.status);

/** 纯函数：把一次失败翻译成下一个状态。 */
export function classifyFailure(input: FailureInput): FailureDecision {
  const code = input.code?.trim() || "";
  const status = HAS_STATUS(input) ? (input.status as number) : undefined;

  if (code) {
    if (RETRY_CODES.has(code)) {
      return withRetry({ state: "retry_wait", code }, input);
    }
    if (CONFLICT_CODES.has(code)) return { state: "conflict", code };
    if (AUTH_CODES.has(code)) return { state: "blocked_auth", code };
    if (REJECTED_CODES.has(code)) return { state: "rejected", code };
  }

  // 4xx 里没有命中任何精确错误码时，按「请求本身有问题」处理，避免无限重试。
  if (status !== undefined) {
    if (status === 401) return { state: "blocked_auth", code: code || "AUTH_INVALID" };
    if (status === 403) {
      return code === "DEVICE_REVOKED"
        ? { state: "blocked_auth", code }
        : { state: "rejected", code: code || "PERMISSION_DENIED" };
    }
    if (status === 409) return { state: "conflict", code: code || "YUNSHU_IDEMPOTENCY_CONFLICT" };
    if (status === 429) return withRetry({ state: "retry_wait", code: code || "YUNSHU_RATE_LIMITED" }, input);
    if (status >= 500) return withRetry({ state: "retry_wait", code: code || "YUNSHU_INTERNAL" }, input);
    if (status >= 400) return { state: "rejected", code: code || "INVALID_ARGUMENT" };
  }

  // 无 code 也无 status：按网络错误重试。
  return withRetry({ state: "retry_wait", code: code || CODE_NETWORK }, input);
}

function withRetry(decision: FailureDecision, input: FailureInput): FailureDecision {
  return input.retryAfterMs !== undefined && Number.isFinite(input.retryAfterMs)
    ? { ...decision, retryAfterMs: Math.max(0, Math.trunc(input.retryAfterMs)) }
    : decision;
}

interface ErrorLike {
  code?: unknown;
  status?: unknown;
  message?: unknown;
  name?: unknown;
  retryAfterMs?: unknown;
}

/** 从 `mygo.callWith` 抛出的错误对象里提取错误码与 HTTP 状态。 */
export function classifyError(error: unknown): FailureDecision {
  const err = (error ?? {}) as ErrorLike;
  const code = typeof err.code === "string" ? err.code : undefined;
  const status = typeof err.status === "number" ? err.status : undefined;
  const retryAfterMs = typeof err.retryAfterMs === "number" ? err.retryAfterMs : undefined;
  const input: FailureInput = { code, status, retryAfterMs };
  // fetch 的失败是 TypeError（无 status / 无 code），必须当作网络错误而不是参数错误。
  if (code === undefined && status === undefined && err.name === "TypeError") {
    return { state: "retry_wait", code: CODE_NETWORK };
  }
  return classifyFailure(input);
}

/** 成功响应的读取结果。 */
export interface CommitPayload {
  entryId?: string;
  /** 服务端声明「这是一次幂等重放」，视为已入账。 */
  idempotentReplay: boolean;
}

const ENTRY_ID_KEYS = ["entry_id", "entryId", "EntryID"] as const;

/** 从 RPC 成功返回里读取入账凭据；`idempotent_replay:true` 同样算 `done`。 */
export function readCommitPayload(payload: unknown): CommitPayload {
  if (payload === null || typeof payload !== "object") return { idempotentReplay: false };
  const obj = payload as Record<string, unknown>;
  const replay =
    obj.idempotent_replay === true ||
    obj.idempotentReplay === true ||
    (typeof obj.status === "string" && obj.status === "replayed");
  for (const key of ENTRY_ID_KEYS) {
    const value = obj[key];
    if (typeof value === "string" && value.length > 0) {
      return { entryId: value, idempotentReplay: replay };
    }
  }
  const entry = obj.entry;
  if (entry && typeof entry === "object") {
    const nested = (entry as Record<string, unknown>).entry_id;
    if (typeof nested === "string" && nested.length > 0) {
      return { entryId: nested, idempotentReplay: replay };
    }
  }
  return { idempotentReplay: replay };
}
