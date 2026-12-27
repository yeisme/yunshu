import { classifyError, readCommitPayload, type FailureDecision } from "./classify";
import type { QueueCipher } from "./crypto";
import {
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  DONE_RETENTION_COUNT,
  DONE_RETENTION_MS,
  ERROR_HUB_MISMATCH,
  OFFLINE_QUEUE_LIMIT,
  REPLAY_LEASE_TTL_MS,
  REPLAY_LOCK_NAME,
  SENDING_STALE_MS,
  type QueueItemView,
  type QueueRecordV1,
  type QueueState,
  type QueueStore,
  type QueueSummary,
  type ReplayLease,
} from "./types";

/** 出队失败：队列超过 500 条。 */
export class QueueFullError extends Error {
  readonly code = "YUNSHU_QUEUE_FULL";
  constructor() {
    super("离线暂存已满（500 笔），请联网同步后再记");
    this.name = "QueueFullError";
  }
}

/** 尚未进入终态的状态；只有这些状态需要等待「落定」。 */
const PENDING_STATES: readonly QueueState[] = ["queued", "sending", "retry_wait"];

/** 调度器可以拾取的状态。 */
const REPLAYABLE_STATES: readonly QueueState[] = ["queued", "retry_wait"];

const LEASE_OWNER = `tab-${Math.random().toString(36).slice(2, 10)}`;

export interface ReplayerOptions {
  store: QueueStore;
  cipher: QueueCipher;
  /** 唯一的外部副作用：`globalThis.mygo.callWith(method, args)`。 */
  callWith: (method: string, args: unknown[]) => Promise<unknown>;
  /** 会话可用性，由运行时探测后注入。 */
  available?: boolean;
  reasonUnavailable?: QueueSummary["reasonUnavailable"];
  now?: () => number;
  isOnline?: () => boolean;
  /** 退避抖动用的随机源，测试注入固定值。 */
  random?: () => number;
  /** 读取当前连接中枢的 `hub_id`（`/v1/healthz`）；不可得时返回 null。 */
  resolveHubId?: () => Promise<string | null>;
  /** 跨标签页互斥；未提供时使用 Web Locks，再退化为 IndexedDB 租约。 */
  withLock?: <T>(fn: () => Promise<T>) => Promise<T | undefined>;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  doneRetentionMs?: number;
  doneRetentionCount?: number;
  /** 每次至少有 1 笔成功落库后回调，用于刷新账本视图缓存。 */
  onCommitted?: (count: number) => void;
}

function defaultSchedule(fn: () => void, ms: number): unknown {
  return globalThis.setTimeout(fn, Math.max(0, ms));
}

function defaultCancel(handle: unknown): void {
  if (handle !== null && handle !== undefined) {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
  }
}

/** 跨标签页互斥：Web Locks 优先，不支持时用 `meta.lease` 租约（TTL 30s）。 */
async function defaultWithLock<T>(
  store: QueueStore,
  now: () => number,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (locks && typeof locks.request === "function") {
    return await new Promise<T | undefined>((resolve, reject) => {
      locks
        .request(REPLAY_LOCK_NAME, { ifAvailable: true }, async (lock) => {
          if (!lock) {
            resolve(undefined);
            return;
          }
          try {
            resolve(await fn());
          } catch (error) {
            reject(error);
          }
        })
        .catch(reject);
    });
  }

  const existing = await store.getMeta<ReplayLease>("lease");
  if (existing && existing.expires_at > now() && existing.owner !== LEASE_OWNER) {
    return undefined;
  }
  await store.setMeta("lease", {
    owner: LEASE_OWNER,
    expires_at: now() + REPLAY_LEASE_TTL_MS,
  } satisfies ReplayLease);
  try {
    return await fn();
  } finally {
    const lease = await store.getMeta<ReplayLease>("lease");
    if (lease && lease.owner === LEASE_OWNER) await store.deleteMeta("lease");
  }
}

/** 退避：2s · 2^n，最大 5min，加 ±20% 抖动；有 `Retry-After` 时以它为准。 */
export function computeBackoffMs(
  attempts: number,
  options: { retryAfterMs?: number | undefined; random?: () => number } = {},
): number {
  if (options.retryAfterMs !== undefined && Number.isFinite(options.retryAfterMs)) {
    return Math.max(0, Math.trunc(options.retryAfterMs));
  }
  const random = options.random ?? Math.random;
  const exp = Math.max(0, attempts - 1);
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** exp);
  const jitter = 1 + (random() * 2 - 1) * 0.2;
  return Math.max(BACKOFF_BASE_MS, Math.min(BACKOFF_MAX_MS, Math.round(base * jitter)));
}

/**
 * 离线队列引擎：持有内存视图 + 持久化，负责 FIFO 单条重放、退避调度、
 * 跨标签页互斥、崩溃恢复与状态条聚合。
 */
export class OfflineQueueEngine {
  private records = new Map<string, QueueRecordV1>();
  private listeners = new Set<() => void>();
  private waiters = new Map<string, Set<(record: QueueRecordV1 | null) => void>>();
  private summary: QueueSummary;
  private timer: unknown = null;
  private flushing: Promise<void> | null = null;
  private online: boolean;
  private initialized = false;
  private committedInRun = 0;
  private lastCommittedCount: number | undefined;
  private lastCommittedSeq = 0;

  private readonly now: () => number;
  private readonly random: () => number;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (handle: unknown) => void;
  private readonly doneRetentionMs: number;
  private readonly doneRetentionCount: number;

  constructor(private readonly opts: ReplayerOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.random = opts.random ?? Math.random;
    this.schedule = opts.schedule ?? defaultSchedule;
    this.cancel = opts.cancel ?? defaultCancel;
    this.doneRetentionMs = opts.doneRetentionMs ?? DONE_RETENTION_MS;
    this.doneRetentionCount = opts.doneRetentionCount ?? DONE_RETENTION_COUNT;
    this.online = opts.isOnline ? opts.isOnline() : defaultIsOnline();
    this.summary = this.buildSummary();
  }

  get store(): QueueStore {
    return this.opts.store;
  }

  get cipher(): QueueCipher {
    return this.opts.cipher;
  }

  /** 打开存储、恢复崩溃残留、清理过期 `done`，并调度下次重放。 */
  async init(): Promise<void> {
    if (this.initialized) return;
    await this.opts.store.open();
    const rows = await this.opts.store.all();
    this.records = new Map(rows.map((row) => [row.id, row]));
    await this.recoverStale();
    await this.pruneDone();
    this.initialized = true;
    this.emit();
    this.scheduleNext();
  }

  /** 崩溃恢复：`sending` 的租约期限已过（> 60s）说明上一个标签页已消失。 */
  async recoverStale(): Promise<number> {
    const now = this.now();
    let recovered = 0;
    for (const record of this.records.values()) {
      if (record.state !== "sending") continue;
      if (record.next_attempt_at > now) continue;
      record.state = "queued";
      record.next_attempt_at = now;
      await this.opts.store.put(record);
      recovered += 1;
    }
    if (recovered > 0) this.emit();
    return recovered;
  }

  /** 只保留 24h 内或最近 N 条 `done`。 */
  async pruneDone(): Promise<number> {
    const now = this.now();
    const done = [...this.records.values()]
      .filter((record) => record.state === "done")
      .sort((a, b) => b.created_at - a.created_at);
    const stale = done.filter((record, index) => index >= this.doneRetentionCount || now - record.created_at > this.doneRetentionMs);
    for (const record of stale) {
      this.records.delete(record.id);
      await this.opts.store.remove(record.id);
    }
    if (stale.length > 0) this.emit();
    return stale.length;
  }

  // ---- 订阅 -------------------------------------------------------------

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 稳定引用快照（`useSyncExternalStore` 要求同一状态返回同一对象）。 */
  getSummary(): QueueSummary {
    return this.summary;
  }

  setOnline(online: boolean): void {
    if (this.online === online) return;
    this.online = online;
    this.emit();
    if (online) void this.flush();
  }

  /** 收到 `EVENT_PWA_AUTH_READY` 后把所有 `blocked_auth` 记录放回 `queued`。 */
  async onAuthReady(): Promise<number> {
    const now = this.now();
    let restored = 0;
    for (const record of this.records.values()) {
      if (record.state !== "blocked_auth") continue;
      record.state = "queued";
      record.attempts = 0;
      record.next_attempt_at = now;
      await this.opts.store.put(record);
      restored += 1;
    }
    if (restored > 0) {
      this.emit();
      void this.flush();
    }
    return restored;
  }

  // ---- 入队 / 处理 ------------------------------------------------------

  /** 加密后入队；超过 500 条抛 `QueueFullError`。 */
  async enqueue(record: QueueRecordV1): Promise<void> {
    if (this.records.size >= OFFLINE_QUEUE_LIMIT) throw new QueueFullError();
    this.records.set(record.id, record);
    await this.opts.store.put(record);
    this.emit();
    this.scheduleNext();
  }

  /** 丢弃一条记录。 */
  async discard(id: string): Promise<void> {
    await this.removeRecord(id);
  }

  /** 按需解密一条队列记录的 WriteRequest 负载（供「编辑后重试」预填表单）。 */
  async openRecordPayload(id: string): Promise<import("./types").WriteRequest | null> {
    const old = this.records.get(id);
    if (!old) return null;
    const payload = (await this.opts.cipher.open(old)) as { args?: unknown[] };
    const args = Array.isArray(payload?.args) ? payload.args : [];
    const first = args[0];
    if (!first || typeof first !== "object") return null;
    return first as import("./types").WriteRequest;
  }

  /**
   * 「编辑后重试」：解密负载、换新幂等键、重新加密入队，然后删除旧记录。
   * 新记录先落库成功，旧记录才会被删除，任何时刻都不会丢单（满 500 笔替换也允许）。
   */
  async retryWithNewKey(id: string, newId: string): Promise<string | null> {
    const old = this.records.get(id);
    if (!old || old.state === "done") return null;
    const payload = (await this.opts.cipher.open(old)) as { args?: unknown[] };
    const args = Array.isArray(payload?.args) ? payload.args : [];
    const first = args[0];
    const patched =
      first && typeof first === "object"
        ? { ...(first as Record<string, unknown>), idempotency_key: newId }
        : first;
    const sealed = await this.opts.cipher.seal({
      hubId: old.hub_id,
      id: newId,
      method: old.method,
      payload: { args: [patched, ...args.slice(1)] },
    });
    const now = this.now();
    const fresh: QueueRecordV1 = {
      ...old,
      id: newId,
      state: "queued",
      attempts: 0,
      created_at: now,
      next_attempt_at: now,
      iv: sealed.iv,
      ct: sealed.ct,
      aad: sealed.aad,
    };
    delete fresh.last_error_code;
    delete fresh.last_error_at;
    delete fresh.result_entry_id;
    // 替换已有记录时不触发 500 条上限误拒：先持久化新记录，再移除旧记录。
    this.records.set(fresh.id, fresh);
    await this.opts.store.put(fresh);
    await this.removeRecord(id);
    this.scheduleNext();
    return newId;
  }

  /** 用户点「立即重试」：把所有 `retry_wait` 的退避时间清零后立刻重放。 */
  async retryNow(): Promise<void> {
    const now = this.now();
    for (const record of this.records.values()) {
      if (record.state !== "retry_wait") continue;
      record.next_attempt_at = now;
      await this.opts.store.put(record);
    }
    this.emit();
    await this.flush();
  }

  /** 加密粉碎：先删密钥再删记录。 */
  async wipeAll(): Promise<void> {
    await this.opts.cipher.destroy();
    this.records.clear();
    await this.opts.store.clearRecords();
    await this.opts.store.deleteMeta("hub");
    this.emit();
  }

  listItems(): QueueItemView[] {
    return [...this.records.values()]
      .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id))
      .map(toView);
  }

  getRecord(id: string): QueueRecordV1 | undefined {
    return this.records.get(id);
  }

  // ---- 重放 -------------------------------------------------------------

  /** 串行、FIFO、一次一条地清空可重放队列（已持锁；重复调用共享同一次 flush）。 */
  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = this.runFlush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async runFlush(): Promise<void> {
    if (!this.online) return;
    if (this.opts.available === false) return;

    await this.withLock(async () => {
      this.committedInRun = 0;
      for (let sent = 0; sent <= OFFLINE_QUEUE_LIMIT; sent += 1) {
        if (!this.online) break;
        const next = this.pick();
        if (!next) break;
        await this.sendOne(next);
      }
      if (this.committedInRun > 0) {
        this.lastCommittedCount = this.committedInRun;
        this.lastCommittedSeq += 1;
        this.emit();
        this.opts.onCommitted?.(this.committedInRun);
      }
    });
    this.scheduleNext();
  }

  private pick(): QueueRecordV1 | null {
    const now = this.now();
    let best: QueueRecordV1 | null = null;
    for (const record of this.records.values()) {
      if (!REPLAYABLE_STATES.includes(record.state)) continue;
      if (record.next_attempt_at > now) continue;
      if (!best || record.created_at < best.created_at) best = record;
    }
    return best;
  }

  private async sendOne(record: QueueRecordV1): Promise<void> {
    const now = this.now();
    record.state = "sending";
    record.attempts += 1;
    // 用 next_attempt_at 当作「发送租约截止时间」，崩溃后超过 60s 才允许别的标签页接管。
    record.next_attempt_at = now + SENDING_STALE_MS;
    await this.opts.store.put(record);
    this.emit();

    const currentHub = await this.resolveHubId();
    if (currentHub && record.hub_id && currentHub !== record.hub_id) {
      await this.applyFailure(record, { state: "blocked_auth", code: ERROR_HUB_MISMATCH });
      return;
    }

    let args: unknown[];
    try {
      const payload = (await this.opts.cipher.open(record)) as { args?: unknown[] };
      args = Array.isArray(payload?.args) ? payload.args : [];
    } catch {
      await this.applyFailure(record, { state: "rejected", code: "YUNSHU_QUEUE_UNREADABLE" });
      return;
    }

    try {
      const result = await this.opts.callWith(record.method, args);
      const commit = readCommitPayload(result);
      await this.markDone(record, commit.entryId);
    } catch (error) {
      await this.applyFailure(record, classifyError(error));
    }
  }

  private async resolveHubId(): Promise<string | null> {
    if (!this.opts.resolveHubId) return null;
    try {
      return await this.opts.resolveHubId();
    } catch {
      return null;
    }
  }

  private async markDone(record: QueueRecordV1, entryId: string | undefined): Promise<void> {
    record.state = "done";
    record.next_attempt_at = 0;
    if (entryId) record.result_entry_id = entryId;
    delete record.last_error_code;
    await this.opts.store.put(record);
    this.committedInRun += 1;
    this.emit();
    await this.pruneDone();
  }

  private async applyFailure(record: QueueRecordV1, decision: FailureDecision): Promise<void> {
    const now = this.now();
    record.state = decision.state;
    record.last_error_code = decision.code;
    record.last_error_at = now;
    record.next_attempt_at =
      decision.state === "retry_wait"
        ? now + computeBackoffMs(record.attempts, { retryAfterMs: decision.retryAfterMs, random: this.random })
        : 0;
    await this.opts.store.put(record);
    this.emit();
  }

  // ---- 内部 -------------------------------------------------------------

  private async withLock<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (this.opts.withLock) return this.opts.withLock(fn);
    return defaultWithLock(this.opts.store, this.now, fn);
  }

  private async removeRecord(id: string): Promise<void> {
    this.records.delete(id);
    await this.opts.store.remove(id);
    this.emit();
  }

  private scheduleNext(): void {
    if (this.timer !== null) {
      this.cancel(this.timer);
      this.timer = null;
    }
    if (!this.online || this.opts.available === false) return;
    const now = this.now();
    let earliest = Number.POSITIVE_INFINITY;
    for (const record of this.records.values()) {
      if (!REPLAYABLE_STATES.includes(record.state)) continue;
      if (record.next_attempt_at <= now) {
        earliest = now;
        break;
      }
      if (record.next_attempt_at < earliest) earliest = record.next_attempt_at;
    }
    if (!Number.isFinite(earliest)) return;
    this.timer = this.schedule(() => {
      this.timer = null;
      void this.flush();
    }, Math.max(0, earliest - now));
  }

  /** 通知订阅者、唤醒落定等待者、刷新聚合快照。 */
  private emit(): void {
    this.summary = this.buildSummary();
    for (const [id, set] of this.waiters) {
      const record = this.records.get(id);
      if (record && PENDING_STATES.includes(record.state)) continue;
      this.waiters.delete(id);
      for (const resolve of set) resolve(record ?? null);
    }
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * 等待某条记录离开 queued / sending / retry_wait；超时返回当前记录（可能仍是 pending）。
   * `submitCapture` 用它做 `waitMs` 竞速。
   */
  whenSettled(id: string, timeoutMs: number): Promise<QueueRecordV1 | null> {
    const record = this.records.get(id);
    if (!record) return Promise.resolve(null);
    if (!PENDING_STATES.includes(record.state)) return Promise.resolve(record);
    return new Promise<QueueRecordV1 | null>((resolve) => {
      let settled = false;
      const set = this.waiters.get(id) ?? new Set<(record: QueueRecordV1 | null) => void>();
      const finish = (value: QueueRecordV1 | null) => {
        if (settled) return;
        settled = true;
        this.cancel(timer);
        set.delete(finish);
        if (set.size === 0) this.waiters.delete(id);
        resolve(value);
      };
      set.add(finish);
      this.waiters.set(id, set);
      const timer = this.schedule(() => finish(this.records.get(id) ?? null), Math.max(0, timeoutMs));
    });
  }

  private buildSummary(): QueueSummary {
    let queued = 0;
    let sending = 0;
    let retryWait = 0;
    let blockedAuth = 0;
    let needsAttention = 0;
    let nextRetryAt: number | undefined;
    for (const record of this.records.values()) {
      switch (record.state) {
        case "queued":
          queued += 1;
          break;
        case "sending":
          sending += 1;
          break;
        case "retry_wait":
          retryWait += 1;
          if (nextRetryAt === undefined || record.next_attempt_at < nextRetryAt) {
            nextRetryAt = record.next_attempt_at;
          }
          break;
        case "blocked_auth":
          blockedAuth += 1;
          break;
        case "conflict":
        case "rejected":
          needsAttention += 1;
          break;
        default:
          break;
      }
    }
    const summary: QueueSummary = {
      available: this.opts.available !== false,
      online: this.online,
      total: this.records.size,
      queued,
      sending,
      retryWait,
      blockedAuth,
      needsAttention,
    };
    if (this.opts.reasonUnavailable) summary.reasonUnavailable = this.opts.reasonUnavailable;
    if (nextRetryAt !== undefined) summary.nextRetryAt = nextRetryAt;
    if (this.lastCommittedCount !== undefined) {
      summary.lastCommittedCount = this.lastCommittedCount;
      summary.lastCommittedSeq = this.lastCommittedSeq;
    }
    return summary;
  }
}

function defaultIsOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

function toView(record: QueueRecordV1): QueueItemView {
  const view: QueueItemView = {
    id: record.id,
    method: record.method,
    state: record.state,
    attempts: record.attempts,
    created_at: record.created_at,
    captured_at: record.captured_at,
    next_attempt_at: record.next_attempt_at,
    hint: { ...record.hint },
  };
  if (record.last_error_code) view.last_error_code = record.last_error_code;
  if (record.result_entry_id) view.result_entry_id = record.result_entry_id;
  return view;
}
