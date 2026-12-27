import type { QueueRecordV1, QueueStore, SealedPayload } from "./types";

/** 密钥记录 id（§4.2.2 固定为 `qk1`）。 */
export const QUEUE_KEY_ID = "qk1";

const AAD_VERSION = "v1";
const GCM_IV_BYTES = 12;

/**
 * AAD 绑定 `hub_id|id|method|v1`：把密文钉死在「哪个中枢、哪条记录、哪个方法」上，
 * 防止把某条密文挪到另一条记录里重放或跨中枢复用。
 */
export function buildAad(hubId: string, id: string, method: string): string {
  return `${hubId}|${id}|${method}|${AAD_VERSION}`;
}

/** WebCrypto 是否可用（非安全上下文下 `crypto.subtle` 通常为 undefined）。 */
export function isCryptoAvailable(): boolean {
  try {
    return typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.subtle !== "undefined";
  } catch {
    return false;
  }
}

/** 队列加密器：唯一能解开队列密文的入口。 */
export interface QueueCipher {
  /** 用不可导出 AES-GCM-256 密钥加密一次明文负载。 */
  seal(input: { hubId: string; id: string; method: string; payload: unknown }): Promise<SealedPayload>;
  /** 解开一条记录；AAD 被篡改或密钥缺失都会抛错。 */
  open(record: QueueRecordV1): Promise<unknown>;
  /** 加密粉碎：删除密钥，之后任何残留密文都无法解开。 */
  destroy(): Promise<void>;
}

async function loadOrCreateKey(store: QueueStore, now: () => number): Promise<CryptoKey> {
  const existing = await store.getKey(QUEUE_KEY_ID);
  if (existing) return existing.key;
  if (!isCryptoAvailable()) throw new Error("YUNSHU_CRYPTO_UNAVAILABLE");
  const key = await globalThis.crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false, // extractable=false：密钥不可导出，无法被拷走
    ["encrypt", "decrypt"],
  );
  await store.putKey({ id: QUEUE_KEY_ID, key, created_at: now() });
  return key;
}

/**
 * 基于 WebCrypto AES-GCM 的队列加密器。
 *
 * 威胁模型如实说明：它能防住记录被直接读取、导出或拷贝，**不能**防住整机失陷或同源 XSS。
 */
export async function createQueueCipher(
  store: QueueStore,
  options: { now?: () => number } = {},
): Promise<QueueCipher> {
  const now = options.now ?? (() => Date.now());
  let key: CryptoKey | null = await loadOrCreateKey(store, now);
  const subtle = globalThis.crypto.subtle;
  const requireKey = (): CryptoKey => {
    if (!key) throw new Error("YUNSHU_QUEUE_KEY_MISSING");
    return key;
  };

  return {
    async seal({ hubId, id, method, payload }) {
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(GCM_IV_BYTES));
      const aad = buildAad(hubId, id, method);
      const encoded = new TextEncoder().encode(JSON.stringify(payload));
      const ct = await subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
        requireKey(),
        encoded,
      );
      return { iv, ct, aad };
    },

    async open(record) {
      const expected = buildAad(record.hub_id, record.id, record.method);
      if (record.aad !== expected) {
        throw new Error("YUNSHU_QUEUE_AAD_MISMATCH");
      }
      const plain = await subtle.decrypt(
        {
          name: "AES-GCM",
          iv: new Uint8Array(record.iv),
          additionalData: new TextEncoder().encode(record.aad),
        },
        requireKey(),
        record.ct,
      );
      return JSON.parse(new TextDecoder().decode(plain)) as unknown;
    },

    async destroy() {
      // 先丢掉内存里的密钥引用，再删除持久化密钥：之后本实例也解不开旧的密文。
      key = null;
      await store.deleteKeys();
    },
  };
}
