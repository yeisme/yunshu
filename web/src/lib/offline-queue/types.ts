/**
 * 云枢 PWA 离线记账队列（Lane 7）公共类型与常量。
 *
 * 设计约束（docs/design-mobile-sync-widgets-v2.md §4.2）：
 * - 金额一律 integer minor（`Number.isSafeInteger` 的整数分），未知值用 `null`/省略，绝不填 0。
 * - 明文 `WriteRequest`（金额、商户、备注、账户）只以 AES-GCM 密文落库；`hint` 是唯一的明文元数据，
 *   **禁止包含金额或商户**。
 * - 队列按 `hub_id` 隔离，重放前必须比对 `/v1/healthz.hub_id`。
 */

/** IndexedDB 数据库名。 */
export const OFFLINE_DB_NAME = "yunshu-offline-v1";

/** Schema 版本，写入 `meta.schema`。 */
export const OFFLINE_SCHEMA_VERSION = 1;

/** 队列上限：第 501 条拒绝入队。 */
export const OFFLINE_QUEUE_LIMIT = 500;

/** `sending` 超过该时长视为崩溃残留，启动时改回 `queued`。 */
export const SENDING_STALE_MS = 60_000;

/** 跨标签页重放锁名。 */
export const REPLAY_LOCK_NAME = "yunshu-offline-replay";

/** 无 Web Locks 时 IndexedDB 租约的 TTL。 */
export const REPLAY_LEASE_TTL_MS = 30_000;

/** 退避：2s · 2^n，最大 5min，加 ±20% 抖动。 */
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_MAX_MS = 300_000;

/** `done` 记录保留时长（另有「只保留最近 50 条」上限）。 */
export const DONE_RETENTION_MS = 24 * 60 * 60 * 1000;

/** `done` 记录保留条数。 */
export const DONE_RETENTION_COUNT = 50;

/** 队列已满。 */
export const ERROR_QUEUE_FULL = "YUNSHU_QUEUE_FULL";
/** 离线暂存不可用（非安全上下文 / 无 IndexedDB / 无 WebCrypto）。 */
export const ERROR_OFFLINE_UNAVAILABLE = "YUNSHU_OFFLINE_UNAVAILABLE";
/** 记录绑定的中枢与当前连接的中枢不一致。 */
export const ERROR_HUB_MISMATCH = "YUNSHU_HUB_MISMATCH";

/** 队列状态机全枚举（§4.2.3）。 */
export type QueueState =
  | "queued"
  | "sending"
  | "retry_wait"
  | "blocked_auth"
  | "conflict"
  | "rejected"
  | "done";

/** 全部状态值，供持久化校验与测试遍历使用。 */
export const QUEUE_STATES: readonly QueueState[] = [
  "queued",
  "sending",
  "retry_wait",
  "blocked_auth",
  "conflict",
  "rejected",
  "done",
];

/** 需要用户在面板中处理的状态。 */
export const ATTENTION_STATES: readonly QueueState[] = ["conflict", "rejected"];

/** 允许被重放调度器拾取的状态。 */
export const REPLAYABLE_STATES: readonly QueueState[] = ["queued", "retry_wait"];

/** 入队时可选的写方法（多后端同名且请求体一致）。 */
export type CaptureMethod = "Ledger.CreateEntry" | "Ledger.CreateEntryConfirmed";

/** 明文提示方向。 */
export type EntryDirection = "expense" | "income" | "refund";

/** 单笔分录的结算输入（金额同为整数分）。 */
export interface EntrySettlementInput {
  settlement_currency?: string;
  settlement_amount_minor?: number | null;
  fx_rate_micro?: number | null;
  [key: string]: unknown;
}

/**
 * 直接透传给 `globalThis.mygo.callWith(method, [req])` 的写入请求。
 *
 * 与 Go 侧 `app.WriteRequest` 同名同 JSON tag；字段集只保留离线队列实际需要的部分，
 * 其余由构建请求的表单层填充。金额字段一律整数分。
 */
export interface WriteRequest {
  idempotency_key: string;
  expected_revision?: number;
  actor_type?: string;
  actor_id?: string;
  entrypoint?: string;
  trace_id?: string;
  reason?: string;
  evidence_refs?: string[];
  occurred_at?: string;
  amount_minor?: number;
  currency?: string;
  direction?: EntryDirection | string;
  is_refund?: boolean;
  account_id?: string;
  category_id?: string | null;
  merchant_name?: string | null;
  note?: string | null;
  status?: string;
  pending_reason?: string;
  external_ref?: string | null;
  settlement?: EntrySettlementInput;
}

/** 明文提示：**禁止含金额或商户**，只允许分类 / 账户 / 方向。 */
export interface QueueHint {
  direction: EntryDirection;
  category_id?: string;
  account_id?: string;
}

/** `queue` store 的记录（§4.2.2）。`id` 恒等于 `idempotency_key`。 */
export interface QueueRecordV1 {
  id: string;
  v: 1;
  hub_id: string;
  profile_id: "default";
  origin: string;
  method: CaptureMethod;
  state: QueueState;
  attempts: number;
  next_attempt_at: number;
  created_at: number;
  captured_at: string;
  last_error_code?: string;
  last_error_at?: number;
  result_entry_id?: string;
  hint: QueueHint;
  iv: Uint8Array;
  ct: ArrayBuffer;
  aad: string;
}

/** AES-GCM 封包结果。 */
export interface SealedPayload {
  iv: Uint8Array;
  ct: ArrayBuffer;
  aad: string;
}

/** `keys` store 的一条记录。 */
export interface StoredKey {
  id: string;
  key: CryptoKey;
  created_at: number;
}

/** `meta` store 的键名。 */
export type MetaKey = "schema" | "hub" | "lease";

/** `meta.hub` 的值。 */
export interface HubBinding {
  hub_id: string;
  bound_at: number;
}

/** 跨标签页重放租约（无 Web Locks 时的退化实现）。 */
export interface ReplayLease {
  owner: string;
  expires_at: number;
}

/**
 * 存储层抽象：IndexedDB 与内存两种实现共用。
 * 只做纯粹的记录读写，不含加密、分类或调度逻辑。
 */
export interface QueueStore {
  readonly kind: "idb" | "memory";
  open(): Promise<void>;
  close(): Promise<void>;
  /** 任意状态（含 `done`）的记录总数。 */
  count(): Promise<number>;
  put(record: QueueRecordV1): Promise<void>;
  get(id: string): Promise<QueueRecordV1 | null>;
  /** 全部记录，按 `created_at` 升序（FIFO）。 */
  all(): Promise<QueueRecordV1[]>;
  remove(id: string): Promise<void>;
  clearRecords(): Promise<void>;
  getMeta<T = unknown>(key: MetaKey): Promise<T | null>;
  setMeta(key: MetaKey, value: unknown): Promise<void>;
  deleteMeta(key: MetaKey): Promise<void>;
  getKey(id: string): Promise<StoredKey | null>;
  putKey(entry: StoredKey): Promise<void>;
  /** 删除全部密钥（加密粉碎的第一步）。 */
  deleteKeys(): Promise<void>;
}

/** 一次性返回给「立即提交」调用方的结果。 */
export type CaptureOutcome =
  | { kind: "committed"; entry_id?: string; id: string }
  | { kind: "queued"; id: string; slow: boolean }
  | { kind: "rejected"; code: string; message: string };

/** 顶部状态条使用的聚合视图（§4.2.4）。 */
export interface QueueSummary {
  available: boolean;
  reasonUnavailable?: "insecure_context" | "no_indexeddb" | "native_runtime";
  online: boolean;
  total: number;
  queued: number;
  sending: number;
  retryWait: number;
  blockedAuth: number;
  needsAttention: number;
  nextRetryAt?: number;
  lastCommittedCount?: number;
  /** 每次回传批次递增的序号，确保连续单笔回传也能重新触发绿色完成提示。 */
  lastCommittedSeq?: number;
}

/** 处理面板使用的单条视图：**不含金额与商户**。 */
export interface QueueItemView {
  id: string;
  method: CaptureMethod;
  state: QueueState;
  attempts: number;
  created_at: number;
  captured_at: string;
  next_attempt_at: number;
  last_error_code?: string;
  result_entry_id?: string;
  hint: QueueHint;
}
