import {
  OFFLINE_DB_NAME,
  OFFLINE_SCHEMA_VERSION,
  type HubBinding,
  type MetaKey,
  type QueueRecordV1,
  type QueueStore,
  type StoredKey,
} from "./types";

interface MetaRow {
  key: MetaKey;
  value: unknown;
}

/** 是否具备可用的 IndexedDB（隐私模式 / SSR / Bun 单测下为 false）。 */
export function isIndexedDbAvailable(): boolean {
  try {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  } catch {
    return false;
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/**
 * IndexedDB 实现：库名 `yunshu-offline-v1`，三张表按源隔离。
 *
 * - `meta`：`{key, value}`，存放 schema 版本、中枢绑定与重放租约。
 * - `keys`：`{id, key, created_at}`，AES-GCM 不可导出密钥。
 * - `queue`：`QueueRecordV1`，索引 `by_state` 与 `by_hub` 用于按状态批量读取。
 */
export class IndexedDbQueueStore implements QueueStore {
  readonly kind = "idb" as const;
  private db: IDBDatabase | null = null;
  private opening: Promise<IDBDatabase> | null = null;

  constructor(private readonly name: string = OFFLINE_DB_NAME) {}

  async open(): Promise<void> {
    if (this.db) return;
    await this.database();
  }

  async close(): Promise<void> {
    this.db?.close();
    this.db = null;
    this.opening = null;
  }

  private database(): Promise<IDBDatabase> {
    if (this.db) return Promise.resolve(this.db);
    if (this.opening) return this.opening;
    this.opening = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.name, OFFLINE_SCHEMA_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("keys")) {
          db.createObjectStore("keys", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("queue")) {
          const queue = db.createObjectStore("queue", { keyPath: "id" });
          queue.createIndex("by_state", ["state", "created_at"]);
          queue.createIndex("by_hub", ["hub_id", "state"]);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        this.db = db;
        this.opening = null;
        resolve(db);
      };
      req.onerror = () => {
        this.opening = null;
        reject(req.error ?? new Error("IndexedDB open failed"));
      };
      req.onblocked = () => {
        this.opening = null;
        reject(new Error("IndexedDB open blocked"));
      };
    });
    return this.opening;
  }

  private async store(names: string | string[], mode: IDBTransactionMode) {
    const db = await this.database();
    const tx = db.transaction(names, mode);
    const store = tx.objectStore(Array.isArray(names) ? names[0]! : names);
    return { tx, store };
  }

  async count(): Promise<number> {
    const { tx, store } = await this.store("queue", "readonly");
    const result = request(store.count());
    await txDone(tx).catch(() => undefined);
    return (await result) ?? 0;
  }

  async put(record: QueueRecordV1): Promise<void> {
    const { tx, store } = await this.store("queue", "readwrite");
    store.put(record);
    await txDone(tx);
  }

  async get(id: string): Promise<QueueRecordV1 | null> {
    const { tx, store } = await this.store("queue", "readonly");
    const result = await request<QueueRecordV1 | undefined>(store.get(id));
    await txDone(tx).catch(() => undefined);
    return result ?? null;
  }

  async all(): Promise<QueueRecordV1[]> {
    const { tx, store } = await this.store("queue", "readonly");
    const rows = await request<QueueRecordV1[]>(store.getAll());
    await txDone(tx).catch(() => undefined);
    return rows.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  }

  async remove(id: string): Promise<void> {
    const { tx, store } = await this.store("queue", "readwrite");
    store.delete(id);
    await txDone(tx);
  }

  async clearRecords(): Promise<void> {
    const { tx, store } = await this.store("queue", "readwrite");
    store.clear();
    await txDone(tx);
  }

  async getMeta<T = unknown>(key: MetaKey): Promise<T | null> {
    const { tx, store } = await this.store("meta", "readonly");
    const row = await request<MetaRow | undefined>(store.get(key));
    await txDone(tx).catch(() => undefined);
    return row === undefined ? null : (row.value as T);
  }

  async setMeta(key: MetaKey, value: unknown): Promise<void> {
    const { tx, store } = await this.store("meta", "readwrite");
    store.put({ key, value } satisfies MetaRow);
    await txDone(tx);
  }

  async deleteMeta(key: MetaKey): Promise<void> {
    const { tx, store } = await this.store("meta", "readwrite");
    store.delete(key);
    await txDone(tx);
  }

  async getKey(id: string): Promise<StoredKey | null> {
    const { tx, store } = await this.store("keys", "readonly");
    const row = await request<StoredKey | undefined>(store.get(id));
    await txDone(tx).catch(() => undefined);
    return row ?? null;
  }

  async putKey(entry: StoredKey): Promise<void> {
    const { tx, store } = await this.store("keys", "readwrite");
    store.put(entry);
    await txDone(tx);
  }

  async deleteKeys(): Promise<void> {
    const { tx, store } = await this.store("keys", "readwrite");
    store.clear();
    await txDone(tx);
  }
}

/**
 * 「断开或清空」的加密粉碎：先删密钥，再删全部记录。
 * 顺序不可颠倒——先删记录会让密文仍可被残留密钥解开。
 */
export async function wipeStore(store: QueueStore): Promise<void> {
  await store.deleteKeys();
  await store.deleteMeta("hub");
  await store.clearRecords();
}

/** 首次入队时请求持久化存储（浏览器可能拒绝，失败不阻塞）。 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === "undefined") return false;
    const storage = navigator.storage as StorageManager | undefined;
    if (!storage || typeof storage.persist !== "function") return false;
    if (typeof storage.persisted === "function" && (await storage.persisted())) return true;
    return await storage.persist();
  } catch {
    return false;
  }
}

/** 读取已缓存的中枢绑定。 */
export async function readHubBinding(store: QueueStore): Promise<HubBinding | null> {
  return store.getMeta<HubBinding>("hub");
}

/** 写入中枢绑定（入队首次拿到 `/v1/healthz.hub_id` 后调用）。 */
export async function writeHubBinding(store: QueueStore, hubId: string, now: number): Promise<void> {
  await store.setMeta("hub", { hub_id: hubId, bound_at: now } satisfies HubBinding);
}
