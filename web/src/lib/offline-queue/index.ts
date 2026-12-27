import { useSyncExternalStore } from "react";
import {
  EVENT_PWA_AUTH_READY,
  EVENT_PWA_SESSION_CLEARED,
  EVENT_RPC_SUCCESS,
  getRpcBaseUrl,
  isNativeMyGo,
} from "../go-rpc";
import { invalidateQueryCache } from "../query-cache";
import { readCommitPayload } from "./classify";
import { createQueueCipher, isCryptoAvailable } from "./crypto";
import { OfflineQueueEngine, QueueFullError } from "./replayer";
import { isIndexedDbAvailable, IndexedDbQueueStore, requestPersistentStorage, wipeStore } from "./store-idb";
import {
  ERROR_OFFLINE_UNAVAILABLE,
  ERROR_QUEUE_FULL,
  type CaptureMethod,
  type CaptureOutcome,
  type QueueHint,
  type QueueItemView,
  type QueueRecordV1,
  type QueueStore,
  type QueueSummary,
  type SealedPayload,
  type WriteRequest,
} from "./types";

export * from "./types";
export { classifyError, classifyFailure, readCommitPayload } from "./classify";
export { QUEUE_KEY_ID, buildAad, createQueueCipher, isCryptoAvailable } from "./crypto";
export { OfflineQueueEngine, QueueFullError, computeBackoffMs } from "./replayer";
export { IndexedDbQueueStore, isIndexedDbAvailable, wipeStore } from "./store-idb";
export { MemoryQueueStore } from "./store-memory";

/** 默认等待服务端确认的竞速窗口。 */
export const DEFAULT_WAIT_MS = 2_500;

type ReasonUnavailable = NonNullable<QueueSummary["reasonUnavailable"]>;

interface SubmitRuntime {
  availability: () => { available: boolean; reasonUnavailable?: ReasonUnavailable };
  /** 返回 `callWith` 实现；无 RPC 通道时返回 null。 */
  callWith: () => ((method: string, args: unknown[]) => Promise<unknown>) | null;
  fetchHubId: () => Promise<string | null>;
  createStore: () => QueueStore;
  origin: () => string;
  now: () => number;
  isOnline: () => boolean;
  randomHex: (bytes: number) => string;
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  return [...buf].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function defaultFetchHubId(): Promise<string | null> {
  try {
    const response = await fetch(`${getRpcBaseUrl()}/v1/healthz`, {
      credentials: "include",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    const data = (await response.json().catch(() => null)) as { hub_id?: unknown } | null;
    return typeof data?.hub_id === "string" && data.hub_id ? data.hub_id : null;
  } catch {
    return null;
  }
}

function isSecureContextOk(): boolean {
  const scope = globalThis as {
    isSecureContext?: boolean;
    location?: { protocol?: string; hostname?: string };
  };
  if (scope.isSecureContext === true) return true;
  const location = scope.location;
  if (!location) return false;
  if (location.protocol === "https:") return true;
  const host = location.hostname ?? "";
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function mygoCallWith(): ((method: string, args: unknown[]) => Promise<unknown>) | null {
  const runtime = (globalThis as { mygo?: { callWith?: unknown } }).mygo;
  if (!runtime || typeof runtime.callWith !== "function") return null;
  return (method, args) =>
    (runtime.callWith as (m: string, a?: unknown[]) => Promise<unknown>)(method, args);
}

const defaultRuntime: SubmitRuntime = {
  availability: () => {
    if (isNativeMyGo()) return { available: false, reasonUnavailable: "native_runtime" };
    if (!isSecureContextOk()) return { available: false, reasonUnavailable: "insecure_context" };
    if (!isIndexedDbAvailable() || !isCryptoAvailable()) {
      return { available: false, reasonUnavailable: "no_indexeddb" };
    }
    return { available: true };
  },
  callWith: mygoCallWith,
  fetchHubId: defaultFetchHubId,
  createStore: () => new IndexedDbQueueStore(),
  origin: () => (typeof location === "undefined" ? "" : location.origin),
  now: () => Date.now(),
  isOnline: () => typeof navigator === "undefined" || navigator.onLine !== false,
  randomHex,
};

let runtime: SubmitRuntime = { ...defaultRuntime };
let engine: OfflineQueueEngine | null = null;
let enginePromise: Promise<OfflineQueueEngine | null> | null = null;
let cachedHubId: string | null = null;

const listeners = new Set<() => void>();
let engineUnsubscribe: (() => void) | null = null;

function unavailableSummary(reason?: ReasonUnavailable): QueueSummary {
  const summary: QueueSummary = {
    available: false,
    online: defaultRuntime.isOnline(),
    total: 0,
    queued: 0,
    sending: 0,
    retryWait: 0,
    blockedAuth: 0,
    needsAttention: 0,
  };
  if (reason) summary.reasonUnavailable = reason;
  return summary;
}

let snapshot: QueueSummary = unavailableSummary(defaultRuntime.availability().reasonUnavailable);

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function publish(): void {
  const detection = runtime.availability();
  if (!detection.available) {
    snapshot = unavailableSummary(detection.reasonUnavailable);
    notify();
    return;
  }
  snapshot = engine ? engine.getSummary() : unavailableSummary();
  notify();
}

async function ensureEngine(): Promise<OfflineQueueEngine | null> {
  if (engine) return engine;
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const detection = runtime.availability();
    if (!detection.available) {
      snapshot = unavailableSummary(detection.reasonUnavailable);
      notify();
      return null;
    }
    try {
      const store = runtime.createStore();
      await store.open();
      const cipher = await createQueueCipher(store, { now: runtime.now });
      const callWith = runtime.callWith();
      const built = new OfflineQueueEngine({
        store,
        cipher,
        callWith: (method, args) => {
          const call = callWith ?? runtime.callWith();
          if (!call) throw Object.assign(new Error("RPC 通道不可用"), { code: ERROR_OFFLINE_UNAVAILABLE });
          return call(method, args);
        },
        available: true,
        isOnline: runtime.isOnline,
        now: runtime.now,
        resolveHubId: () => resolveHubId(),
        onCommitted: () => {
          invalidateQueryCache();
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("yunshu:workspace-data-changed"));
          }
        },
      });
      await built.init();
      engine = built;
      engineUnsubscribe?.();
      engineUnsubscribe = built.subscribe(() => {
        snapshot = built.getSummary();
        notify();
      });
      snapshot = built.getSummary();
      notify();
      return built;
    } catch {
      enginePromise = null;
      snapshot = unavailableSummary("no_indexeddb");
      notify();
      return null;
    }
  })();
  return enginePromise;
}

/** 联网阶段主动拉取并持久化当前中枢的 `hub_id`，确保首次离线记账即可正常加密入队。 */
export async function primeHubId(explicitHubId?: string): Promise<string | null> {
  const candidate = explicitHubId?.trim() || (await runtime.fetchHubId());
  if (!candidate) return cachedHubId;
  cachedHubId = candidate;
  const active = await ensureEngine();
  if (active) {
    await active.store.setMeta("hub", { hub_id: candidate, bound_at: runtime.now() }).catch(() => undefined);
  }
  return candidate;
}

/** 读取（并缓存）当前连接中枢的 `hub_id`。 */
async function resolveHubId(): Promise<string | null> {
  if (cachedHubId) return cachedHubId;
  if (engine) {
    const stored = await engine.store.getMeta<{ hub_id?: string }>("hub");
    if (stored?.hub_id) {
      cachedHubId = stored.hub_id;
      return cachedHubId;
    }
  }
  const fetched = await runtime.fetchHubId();
  if (fetched) {
    cachedHubId = fetched;
    if (engine) {
      await engine.store.setMeta("hub", { hub_id: fetched, bound_at: runtime.now() }).catch(() => undefined);
    }
  }
  return fetched;
}

function deriveHint(req: WriteRequest): QueueHint {
  const direction =
    req.direction === "income" || req.direction === "refund" || req.direction === "expense"
      ? req.direction
      : req.is_refund
        ? "refund"
        : "expense";
  // 只保留方向 / 分类 / 账户：明文提示里绝不能出现金额或商户。
  const hint: QueueHint = { direction };
  if (typeof req.category_id === "string" && req.category_id) hint.category_id = req.category_id;
  if (typeof req.account_id === "string" && req.account_id) hint.account_id = req.account_id;
  return hint;
}

function invalidAmount(req: WriteRequest): boolean {
  if (req.amount_minor !== undefined && req.amount_minor !== null) {
    if (!Number.isSafeInteger(req.amount_minor)) return true;
  }
  const settlement = req.settlement?.settlement_amount_minor;
  if (settlement !== undefined && settlement !== null && !Number.isSafeInteger(settlement)) {
    return true;
  }
  return false;
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" && code ? code : "YUNSHU_INTERNAL";
}

function errorMessage(error: unknown): string {
  const message = (error as { message?: unknown })?.message;
  return typeof message === "string" && message ? message : "写入失败";
}

function isNetworkFailure(error: unknown): boolean {
  const shape = error as { name?: unknown; status?: unknown; code?: unknown };
  return shape?.status === undefined && shape?.code === undefined && shape?.name === "TypeError";
}

/** 直连发送（原生运行时 / 离线暂存不可用时使用）；原生运行时**绝不入队**。 */
async function directCapture(method: CaptureMethod, req: WriteRequest, unavailable: boolean): Promise<CaptureOutcome> {
  const call = runtime.callWith();
  if (!call) {
    return { kind: "rejected", code: ERROR_OFFLINE_UNAVAILABLE, message: "当前环境没有可用的写入通道" };
  }
  try {
    const result = await call(method, [req]);
    const commit = readCommitPayload(result);
    const outcome: CaptureOutcome = { kind: "committed", id: req.idempotency_key };
    if (commit.entryId) outcome.entry_id = commit.entryId;
    return outcome;
  } catch (error) {
    if (unavailable && isNetworkFailure(error)) {
      return {
        kind: "rejected",
        code: ERROR_OFFLINE_UNAVAILABLE,
        message: "离线暂存不可用，且当前网络请求失败；表单数据已保留，请恢复连接后重试",
      };
    }
    return { kind: "rejected", code: errorCode(error), message: errorMessage(error) };
  }
}

/**
 * 记一笔的统一写入口（§4.2.4）。
 *
 * - 原生 MyGo WebView：直接 RPC，绝不入队。
 * - 离线暂存不可用（非 HTTPS / 无 IndexedDB / 无 WebCrypto）：直连，网络错误返回
 *   `rejected(YUNSHU_OFFLINE_UNAVAILABLE)`，表单保留，不静默丢单。
 * - Web 可用：**outbox-first** —— 先加密落库，再与 `waitMs` 竞速。
 *   窗口内拿到结果返回 `committed`，否则返回 `queued(slow)`。
 */
export async function submitCapture(
  method: CaptureMethod,
  req: WriteRequest,
  opts: { waitMs?: number } = {},
): Promise<CaptureOutcome> {
  if (invalidAmount(req)) {
    return { kind: "rejected", code: "INVALID_ARGUMENT", message: "金额必须是整数分（最小货币单位）" };
  }

  const detection = runtime.availability();
  if (detection.available === false) {
    return directCapture(method, req, true);
  }

  const waitMs = opts.waitMs ?? DEFAULT_WAIT_MS;
  const active = await ensureEngine();
  if (!active) return directCapture(method, req, true);

  const hubId = await resolveHubId();
  if (!hubId) {
    // 拿不到 hub_id 就无法做中枢隔离，退化为直连也不丢单。
    return directCapture(method, req, true);
  }

  const now = runtime.now();
  const id = req.idempotency_key?.trim() ? req.idempotency_key.trim() : `mqe_${runtime.randomHex(16)}`;
  const payload = { args: [req] };
  let sealed: SealedPayload;
  try {
    sealed = await createCipherSeal(active, hubId, id, method, payload);
  } catch {
    return directCapture(method, req, true);
  }

  const record: QueueRecordV1 = {
    id,
    v: 1,
    hub_id: hubId,
    profile_id: "default",
    origin: runtime.origin(),
    method,
    state: "queued",
    attempts: 0,
    next_attempt_at: now,
    created_at: now,
    captured_at: req.occurred_at ?? new Date(now).toISOString(),
    hint: deriveHint(req),
    iv: sealed.iv,
    ct: sealed.ct,
    aad: sealed.aad,
  };

  try {
    await active.enqueue(record);
  } catch (error) {
    if (error instanceof QueueFullError) {
      return { kind: "rejected", code: ERROR_QUEUE_FULL, message: error.message };
    }
    return directCapture(method, req, true);
  }

  await active.store.setMeta("hub", { hub_id: hubId, bound_at: now });
  void requestPersistentStorage();

  if (!runtime.isOnline()) {
    return { kind: "queued", id, slow: false };
  }

  const settled = active.whenSettled(id, waitMs);
  void active.flush();
  const record2 = await settled;
  return outcomeFor(record2, id);
}

/** 用引擎自己的加密器封包（复用同一把不可导出密钥，避免重复建钥）。 */
function createCipherSeal(
  active: OfflineQueueEngine,
  hubId: string,
  id: string,
  method: CaptureMethod,
  payload: unknown,
) {
  return active.cipher.seal({ hubId, id, method, payload });
}

function outcomeFor(record: QueueRecordV1 | null, id: string): CaptureOutcome {
  if (!record) return { kind: "queued", id, slow: true };
  switch (record.state) {
    case "done": {
      const outcome: CaptureOutcome = { kind: "committed", id };
      if (record.result_entry_id) outcome.entry_id = record.result_entry_id;
      return outcome;
    }
    case "rejected":
    case "conflict":
      return {
        kind: "rejected",
        code: record.last_error_code ?? "YUNSHU_INTERNAL",
        message: "该笔记录需要人工处理，请在离线队列面板中查看",
      };
    case "blocked_auth":
      return {
        kind: "rejected",
        code: record.last_error_code ?? "AUTH_INVALID",
        message: "需要重新连接后回传，记录已安全保存在本地",
      };
    default:
      return { kind: "queued", id, slow: true };
  }
}

/** 幂等：可重复调用；每次返回的清理函数只解除本次登记。 */
export function startReplayer(): () => void {
  startCount += 1;
  void bootstrapReplayer();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    startCount = Math.max(0, startCount - 1);
    if (startCount === 0) {
      detachGlobal?.();
      detachGlobal = null;
    }
  };
}

let startCount = 0;
let detachGlobal: (() => void) | null = null;

async function bootstrapReplayer(): Promise<void> {
  const active = await ensureEngine();
  if (!active || detachGlobal) return;
  const handleOnline = () => active.setOnline(true);
  const handleOffline = () => active.setOnline(false);
  const handleVisible = () => {
    if (typeof document === "undefined" || document.visibilityState !== "visible") return;
    active.setOnline(runtime.isOnline());
    void active.flush();
  };
  const handleAuthReady = () => {
    void primeHubId();
    void active.onAuthReady();
  };
  const handleRpcSuccess = () => {
    notifyRpcSuccess();
  };
  const handleSessionCleared = () => {
    void wipeAll();
  };
  globalThis.addEventListener?.("online", handleOnline);
  globalThis.addEventListener?.("offline", handleOffline);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisible);
  }
  if (typeof window !== "undefined") {
    window.addEventListener(EVENT_PWA_AUTH_READY, handleAuthReady);
    window.addEventListener(EVENT_RPC_SUCCESS, handleRpcSuccess);
    window.addEventListener(EVENT_PWA_SESSION_CLEARED, handleSessionCleared);
  }
  detachGlobal = () => {
    globalThis.removeEventListener?.("online", handleOnline);
    globalThis.removeEventListener?.("offline", handleOffline);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisible);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener(EVENT_PWA_AUTH_READY, handleAuthReady);
      window.removeEventListener(EVENT_RPC_SUCCESS, handleRpcSuccess);
      window.removeEventListener(EVENT_PWA_SESSION_CLEARED, handleSessionCleared);
    }
  };
  active.setOnline(runtime.isOnline());
  if (runtime.isOnline()) {
    void primeHubId();
  }
  void active.flush();
}

/**
 * 「任意 RPC 成功之后」的重放触发点（§4.2.3）。
 * 由调用成功 RPC 的一方在拿到响应后顺手调用；没有队列时是空操作。
 */
export function notifyRpcSuccess(): void {
  if (!engine) return;
  void engine.flush();
}

/** 用户点「立即重试」。 */
export async function retryNow(): Promise<void> {
  const active = await ensureEngine();
  await active?.retryNow();
}

/** 处理面板用的明细（按需解密，视图层不含金额与商户）。 */
export async function listItems(): Promise<QueueItemView[]> {
  const active = await ensureEngine();
  return active?.listItems() ?? [];
}

/** 丢弃一条记录。 */
export async function discardItem(id: string): Promise<void> {
  const active = await ensureEngine();
  await active?.discard(id);
}

/** 加密粉碎：删除密钥后再删除全部记录，并重置引擎单例以便重新配对后生成新密钥。 */
export async function wipeAll(): Promise<void> {
  const active = engine;
  cachedHubId = null;
  engineUnsubscribe?.();
  engineUnsubscribe = null;
  detachGlobal?.();
  detachGlobal = null;
  engine = null;
  enginePromise = null;
  if (active) {
    await active.wipeAll();
    publish();
    return;
  }
  const store = runtime.createStore();
  await store.open();
  await wipeStore(store);
  publish();
}

/** 按需解密一条失败队列记录的原始写入载荷，供快捷记账表单预填编辑。 */
export async function openItemPayload(id: string): Promise<WriteRequest | null> {
  const active = await ensureEngine();
  if (!active) return null;
  try {
    return await active.openRecordPayload(id);
  } catch {
    return null;
  }
}

/** 「编辑后重试」：换新幂等键后重新入队，成功后删除旧记录。 */
export async function retryItemWithNewKey(id: string): Promise<string | null> {
  const active = await ensureEngine();
  if (!active) return null;
  return active.retryWithNewKey(id, `mqe_${runtime.randomHex(16)}`);
}

/** 给顶部状态条用的 React hook。 */
export function useOfflineQueueSummary(): QueueSummary {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      void bootstrapReplayer();
      return () => {
        listeners.delete(listener);
      };
    },
    () => snapshot,
    () => snapshot,
  );
}

/** 当前队列是否可用（供 UI 显示不可用原因）。 */
export function detectQueueAvailability(): { available: boolean; reasonUnavailable?: ReasonUnavailable } {
  return runtime.availability();
}

/** 测试注入点：只在单测中使用，生产不调用。 */
export function configureOfflineQueue(overrides: Partial<SubmitRuntime>): void {
  runtime = { ...runtime, ...overrides };
  publish();
}

/** 清空模块级单例（单测隔离用）。 */
export function resetOfflineQueueForTests(): void {
  engineUnsubscribe?.();
  engineUnsubscribe = null;
  detachGlobal?.();
  detachGlobal = null;
  engine = null;
  enginePromise = null;
  cachedHubId = null;
  startCount = 0;
  listeners.clear();
  runtime = { ...defaultRuntime };
  snapshot = unavailableSummary(defaultRuntime.availability().reasonUnavailable);
}

/** 只读快照（非 React 场景）。 */
export function getQueueSummary(): QueueSummary {
  return snapshot;
}
